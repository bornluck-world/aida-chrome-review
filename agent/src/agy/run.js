import { spawn, spawnSync } from 'node:child_process';

import { log } from '../logger.js';
import { agyError, commandFor } from './cli.js';
import { findAgy } from './find.js';

/**
 * One `agy` turn, streamed (D514).
 *
 * The message goes in on stdin, never on the command line: Windows caps a
 * command line at 32,767 characters and an opening message with a recap can
 * be far longer. So `--input-format stream-json --output-format stream-json`,
 * one `{"event":"user","message":{"content":…}}` line, stdin closed — `agy`
 * runs the turn, writes a `result`, and exits (measured with `--conversation`
 * and `--agent`, 2026-12-02).
 *
 * Every line `agy` writes is handed on as it comes, parsed. Stop ends the
 * whole tree: `agy` starts its own language server and the MCP servers it is
 * given, and on Windows killing the parent alone leaves them running.
 *
 * At most `config.agy.maxRuns` (3) at once across the agent: each is a large
 * process with a server of its own, and scheduled tasks and agents can start
 * several together. The rest wait their turn.
 */

export const DEFAULT_MAX_RUNS = 3;

let running = 0;
const waiting = [];

/** Take a run slot, waiting while `max` are taken. Answers the release. */
export async function takeSlot(max = DEFAULT_MAX_RUNS, { signal, onWait } = {}) {
  if (running >= max) {
    onWait?.(running);
    await new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      waiting.push(entry);
      signal?.addEventListener('abort', () => {
        const i = waiting.indexOf(entry);
        if (i >= 0) waiting.splice(i, 1);
        reject(agyError('aborted', 'Stopped while waiting for a free agy run.'));
      }, { once: true });
    });
  }
  running += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    running -= 1;
    const next = waiting.shift();
    if (next) next.resolve();
  };
}

/** How many runs hold a slot now (for tests and the log). */
export const runsInFlight = () => running;

/** End `child` and everything it started. */
export function killTree(child, { platform = process.platform, run = spawnSync } = {}) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (platform === 'win32') run('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
}

/**
 * Start `agy` with `args` in `cwd`, write `message` on stdin, and yield each
 * stdout line parsed (`{ line }` for one that is not JSON). Ends with
 * `{ exit: { code, stderr } }`. Throws `agy_not_found` with no `agy`.
 */
export async function* streamAgy(args, { config = {}, cwd, env, message, signal, find = findAgy } = {}) {
  const found = find({ config });
  if (!found) throw agyError('agy_not_found', 'Google Antigravity CLI (agy) is not installed on this machine.');
  const { file, pre } = commandFor(found.path);
  const child = spawn(file, [...pre, ...args], {
    cwd,
    env: env ?? process.env,
    windowsHide: true,
    // Its own process group elsewhere, so a Stop can end the tree.
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const queue = [];
  let wake = null;
  const push = (item) => { queue.push(item); wake?.(); wake = null; };
  let buf = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!raw) continue;
      try { push({ event: JSON.parse(raw) }); } catch { push({ line: raw }); }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { if (stderr.length < 64_000) stderr += chunk; });
  child.on('error', (err) => push({ exit: { code: null, stderr: `${stderr}\n${err.message}` } }));
  child.on('close', (code) => {
    const rest = buf.trim();
    if (rest) { try { push({ event: JSON.parse(rest) }); } catch { push({ line: rest }); } }
    push({ exit: { code, stderr } });
  });
  const onAbort = () => killTree(child);
  signal?.addEventListener('abort', onAbort, { once: true });
  child.stdin.on('error', () => { /* agy closed its stdin first: its own error follows on stdout */ });
  child.stdin.end(`${JSON.stringify({ event: 'user', message: { content: message } })}\n`);
  try {
    for (;;) {
      if (!queue.length) await new Promise((resolve) => { wake = resolve; });
      const item = queue.shift();
      yield item;
      if (item.exit) return;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (child.exitCode === null) {
      log.info('agy_run_ended_early', { pid: child.pid });
      killTree(child);
    }
  }
}
