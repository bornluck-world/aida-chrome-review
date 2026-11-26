import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { log } from '../logger.js';

/**
 * Manage → Debugging Ports (D505): the apps `/electron/<port>` opens, kept in
 * `.aida/debugging-ports.json`, each a port alone or a port with the program
 * that serves it — which the agent can then start, or close and start again.
 *
 * Moved out of `config.json` (`electronPorts`, D503): a list the panel edits
 * is the agent's state, not a setting typed by hand, and the program paths in
 * it are this PC's.
 */

export const APPS_FILE = 'debugging-ports.json';
const FLAG = /^--remote-debugging-port=(\d{1,5})$/;
/** How long Start waits for the port to answer. */
export const START_WAIT_MS = 15_000;
/** How long Restart lets the app close itself before closing it by force. */
export const CLOSE_WAIT_MS = 10_000;

const file = (home) => join(home, APPS_FILE);

const portOf = (value) => {
  const n = /^\d{1,5}$/.test(String(value ?? '')) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
};

/** One saved entry, or null for anything malformed. */
function entryOf(raw) {
  const port = portOf(raw?.port);
  if (!port) return null;
  const path = typeof raw.path === 'string' && raw.path ? raw.path : null;
  const args = typeof raw.args === 'string' && raw.args ? raw.args : null;
  return { port, ...(path ? { path, args: args ?? `--remote-debugging-port=${port}` } : {}) };
}

export function readApps(home) {
  try {
    const data = JSON.parse(readFileSync(file(home), 'utf8'));
    const seen = new Set();
    return (Array.isArray(data?.apps) ? data.apps : []).map(entryOf).filter((e) => e && !seen.has(e.port) && seen.add(e.port));
  } catch {
    return [];
  }
}

export function writeApps(home, apps) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = file(home);
  const temp = `${target}.${randomBytes(6).toString('hex')}`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, apps: [...apps].sort((a, b) => a.port - b.port) }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, target);
  return readApps(home);
}

/**
 * `config.json`'s `electronPorts` (D503) into the file, as ports alone, and
 * the key out of `config.json`, its other keys as they were. Once: a config
 * with no such key is left alone.
 */
export function moveFromConfig({ home, configFile, ports }) {
  if (!Array.isArray(ports) || !configFile) return false;
  const had = readApps(home);
  const known = new Set(had.map((a) => a.port));
  const added = ports.map(portOf).filter((p) => p && !known.has(p) && known.add(p)).map((port) => ({ port }));
  if (added.length || !existsSync(file(home))) writeApps(home, [...had, ...added]);
  try {
    const current = JSON.parse(readFileSync(configFile, 'utf8'));
    if (current && Object.hasOwn(current, 'electronPorts')) {
      delete current.electronPorts;
      writeFileSync(configFile, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    }
  } catch (err) {
    log.warn('electron_ports_not_moved', { message: err?.message });
    return false;
  }
  log.info('electron_ports_moved', { ports: added.map((a) => a.port) });
  return true;
}

/**
 * Words as a program's arguments: split on spaces, a "quoted part" kept
 * whole and its quotes dropped. No shell ever reads them: they are handed to
 * the program as they are, so nothing in them can start a second command.
 */
export function splitArgs(text) {
  const out = [];
  let word = '';
  let quoted = null;
  let any = false;
  for (const ch of String(text ?? '')) {
    if (quoted) {
      if (ch === quoted) quoted = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quoted = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (word || any) out.push(word);
      word = '';
      any = false;
    } else {
      word += ch;
    }
  }
  if (word || any) out.push(word);
  return out;
}

export class EntryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * What the two boxes say, as an entry: `{ port, path?, args? }`.
 *
 * The second box is a port (`29222`) or the program's arguments, which must
 * name `--remote-debugging-port=<port>` once — the one thing that makes the
 * app answer there. The first, when filled, is the program: a full path to a
 * file on this PC. Without it the entry is a port alone: Open, no Start.
 */
export function parseEntry({ path = '', args = '' } = {}, { ownPort = null, taken = [] } = {}) {
  const text = String(args ?? '').trim();
  if (!text) throw new EntryError('invalid_args', 'Put a port, or arguments with --remote-debugging-port=<port>.');
  let port;
  let saved;
  if (/^\d+$/.test(text)) {
    port = portOf(text);
    saved = `--remote-debugging-port=${port}`;
  } else {
    const ports = [...new Set(splitArgs(text).map((w) => FLAG.exec(w)?.[1]).filter(Boolean))];
    if (!ports.length) throw new EntryError('no_debugging_port', 'The arguments have no --remote-debugging-port=<port>: without it the app answers on no port.');
    if (ports.length > 1) throw new EntryError('invalid_args', `The arguments name more than one port (${ports.join(', ')}).`);
    port = portOf(ports[0]);
    saved = text;
  }
  if (!port) throw new EntryError('invalid_port', 'A port is a whole number from 1 to 65535.');
  if (port === ownPort) throw new EntryError('invalid_port', `${port} is the agent's own port.`);
  if (taken.includes(port)) throw new EntryError('port_taken', `${port} is already added. Remove it first to change it.`);

  const program = String(path ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!program) return { port };
  if (!isAbsolute(program)) throw new EntryError('invalid_path', 'The path is the program\'s full path, e.g. C:\\Users\\…\\Antigravity.exe.');
  let info;
  try {
    info = statSync(program);
  } catch {
    throw new EntryError('invalid_path', `Nothing is at ${program}.`);
  }
  if (!info.isFile()) throw new EntryError('invalid_path', `${program} is not a program file.`);
  return { port, path: program, args: saved };
}

/**
 * Run the saved program with its arguments, on its own: no shell, its own
 * process group, not tied to the agent, so it keeps running after the agent
 * stops. Resolves once it has been started (or could not be).
 */
export function launch(app, { spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(app.path, splitArgs(app.args), {
        cwd: dirname(app.path), detached: true, stdio: 'ignore', windowsHide: false,
      });
    } catch (err) {
      reject(err);
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve({ pid: child.pid });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait for the port to answer as a debug port, up to `ms`. */
export async function waitForPort(port, probe, ms = START_WAIT_MS) {
  const until = Date.now() + ms;
  for (;;) {
    const got = await probe(port);
    if (got.ok) return got;
    if (Date.now() >= until) return got;
    await sleep(500);
  }
}

/* ---------- closing every copy of one program ---------- */

/**
 * Close every running copy of `path` (Restart): asked to close first, by
 * force whatever is left after `CLOSE_WAIT_MS`. Matched on the program's
 * exact path, so another app — or another copy of Node, the agent's own — is
 * never touched. Resolves `{ found, forced }`.
 */
export async function closeProgram(path, { platform = process.platform, waitMs = CLOSE_WAIT_MS } = {}) {
  if (platform === 'win32') return closeOnWindows(path, waitMs);
  return closeOnUnix(path, waitMs);
}

/**
 * Windows: PowerShell, with the path passed in the environment rather than in
 * the script, so nothing in it is read as code. Found by name first and only
 * then by path: reading every process's path is slow on a busy PC.
 * `CloseMainWindow` is what clicking the window's X does; an Electron app's
 * helper processes go with it.
 */
const CLOSE_SCRIPT = `
$p = $env:AIDA_CLOSE_PATH
$name = [IO.Path]::GetFileNameWithoutExtension($p)
$wait = [int]$env:AIDA_CLOSE_WAIT_MS
$mine = { @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -ieq $p) }) }
$found = (& $mine).Count
foreach ($x in (& $mine)) { try { [void]$x.CloseMainWindow() } catch {} }
$deadline = (Get-Date).AddMilliseconds($wait)
while ((Get-Date) -lt $deadline -and (& $mine).Count -gt 0) { Start-Sleep -Milliseconds 300 }
$left = & $mine
foreach ($x in $left) { try { Stop-Process -Id $x.Id -Force -ErrorAction Stop } catch {} }
Write-Output ("{0} {1}" -f $found, $left.Count)
`;

function closeOnWindows(path, waitMs) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', CLOSE_SCRIPT], {
      env: { ...process.env, AIDA_CLOSE_PATH: path, AIDA_CLOSE_WAIT_MS: String(waitMs) },
      windowsHide: true,
      timeout: waitMs + 60_000,
    }, (err, stdout) => {
      if (err) return reject(new Error(`Could not close it: ${err.message}`));
      const [found, forced] = String(stdout).trim().split(/\s+/).map(Number);
      return resolve({ found: found || 0, forced: forced || 0 });
    });
  });
}

/** Linux reads each process's program from /proc; macOS from `ps`. */
function pidsOf(path) {
  if (process.platform === 'linux') {
    const out = [];
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        if (readlinkSync(`/proc/${name}/exe`) === path) out.push(Number(name));
      } catch { /* gone, or not ours to read */ }
    }
    return Promise.resolve(out);
  }
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,comm='], { timeout: 10_000 }, (err, stdout) => {
      if (err) return resolve([]);
      return resolve(String(stdout).split('\n').map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
        .filter((m) => m && m[2].trim() === path).map((m) => Number(m[1])));
    });
  });
}

async function closeOnUnix(path, waitMs) {
  const found = (await pidsOf(path)).filter((pid) => pid !== process.pid);
  for (const pid of found) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
  const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  const until = Date.now() + waitMs;
  while (Date.now() < until && found.some(alive)) await sleep(300);
  const left = found.filter(alive);
  for (const pid of left) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  return { found: found.length, forced: left.length };
}

/** The program's file name, for a row with no app answering yet. */
export const programName = (path) => (path ? basename(path).replace(/\.exe$/i, '') : null);
