import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * cloudflared, found and run for Manage → MCP's tunnels (D613). AIDA never
 * downloads or installs it: when it is missing, the tab shows the line that
 * installs it, to run by hand.
 */

export function installHint(platform = process.platform) {
  if (platform === 'win32') return { command: 'winget install --id Cloudflare.cloudflared', shell: 'PowerShell' };
  if (platform === 'darwin') return { command: 'brew install cloudflared', shell: 'Terminal' };
  return { command: null, url: 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/' };
}

/** On PATH first, then where its installers put it. `null` when nowhere. */
export function findCloudflared({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const name = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const sep = platform === 'win32' ? ';' : delimiter;
  const onPath = String(env.PATH ?? env.Path ?? '').split(sep).filter(Boolean).map((dir) => join(dir.replace(/^"|"$/g, ''), name));
  const usual = platform === 'win32'
    ? [
        env['ProgramFiles(x86)'] && join(env['ProgramFiles(x86)'], 'cloudflared', name),
        env.ProgramFiles && join(env.ProgramFiles, 'cloudflared', name),
        env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', name),
      ]
    : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
  for (const candidate of [...onPath, ...usual].filter(Boolean)) {
    try {
      if (exists(candidate)) return candidate;
    } catch { /* unreadable: not this one */ }
  }
  return null;
}

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const CONNECTED = /Registered tunnel connection|Connection [0-9a-f-]+ registered/i;
const TAIL = 20;

/** Every process started here, so none outlives the agent. */
const live = new Set();
let exitHooked = false;
function track(child) {
  live.add(child);
  child.once('exit', () => live.delete(child));
  if (!exitHooked) {
    exitHooked = true;
    process.once('exit', () => {
      for (const c of live) {
        try { c.kill(); } catch { /* already gone */ }
      }
    });
  }
}

/**
 * One tunnel: `quick` (a trycloudflare.com address, no account) or `named`
 * (your own, from its token; the token goes in through `TUNNEL_TOKEN`, not
 * the command line, where any process could read it).
 *
 * `onState({ state, url, error, lines })` is called as it moves:
 * starting → on, or → error. The quick address is read off its output; a
 * named tunnel is on at its first registered connection.
 */
export function runTunnel({
  bin,
  kind,
  port,
  token = null,
  onState = () => {},
  spawn = nodeSpawn,
  connectMs = 30_000,
}) {
  const args = kind === 'quick'
    ? ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]
    : ['tunnel', '--no-autoupdate', 'run'];
  const env = { ...process.env };
  if (kind === 'named') env.TUNNEL_TOKEN = token;
  else delete env.TUNNEL_TOKEN;

  const lines = [];
  let state = 'starting';
  let url = null;
  let stopping = false;
  // Already said: a timeout or a failed start, which the exit that follows
  // must not turn back into a plain "off".
  let ended = false;
  const say = (next, extra = {}) => {
    state = next;
    onState({ state, url, lines: [...lines], ...extra });
  };

  let child;
  try {
    child = spawn(bin, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    queueMicrotask(() => say('error', { error: `cloudflared could not start: ${err?.message ?? err}` }));
    return { stop: () => {}, get state() { return 'error'; } };
  }
  track(child);

  const timer = setTimeout(() => {
    if (state !== 'starting') return;
    ended = true;
    try { child.kill(); } catch { /* gone */ }
    say('error', { error: `cloudflared did not connect in ${Math.round(connectMs / 1000)} s.` });
  }, connectMs);
  timer.unref?.();

  const read = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      lines.push(text);
      if (lines.length > TAIL) lines.shift();
      if (state !== 'starting') continue;
      if (kind === 'quick') {
        const found = text.match(QUICK_URL);
        if (found && !/api\.trycloudflare\.com/i.test(found[0])) url = found[0];
      }
      if (CONNECTED.test(text) && (kind === 'named' || url)) {
        clearTimeout(timer);
        say('on');
      }
    }
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  child.on('error', (err) => {
    clearTimeout(timer);
    if (stopping || ended) return;
    ended = true;
    say('error', { error: `cloudflared could not start: ${err?.message ?? err}` });
  });
  child.on('exit', (code) => {
    clearTimeout(timer);
    if (ended) return;
    if (stopping) {
      say('off');
      return;
    }
    say('error', { error: `cloudflared stopped${code === null ? '' : ` (exit ${code})`}. Its last lines are below.` });
  });

  return {
    stop() {
      stopping = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* gone */ }
    },
    get state() { return state; },
  };
}
