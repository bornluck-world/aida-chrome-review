import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';

/**
 * PowerShell process runner.
 *
 * `spawn` with an argument array — never `exec`, never a shell string. The
 * command text is model- or user-supplied and is passed as a single argv
 * entry, so there is no second layer of shell parsing to escape out of.
 *
 * `-NoProfile`   keeps the user's profile scripts out of the execution path.
 * `-NonInteractive` makes a prompt fail fast instead of hanging forever.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 256 * 1024;

export function runCommand({
  bin,
  command,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT,
  env = process.env,
}) {
  const emitter = new EventEmitter();
  const started = Date.now();

  const child = spawn(bin, ['-NoProfile', '-NonInteractive', '-Command', command], {
    cwd,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let bytes = 0;
  let truncated = false;
  let killed = false;
  let settled = false;

  const timer = setTimeout(() => {
    killed = true;
    emitter.emit('event', { type: 'timeout', ms: timeoutMs });
    killTree(child.pid);
  }, timeoutMs);
  timer.unref?.();

  const onChunk = (streamName) => (chunk) => {
    if (truncated) return;
    const remaining = maxOutputBytes - bytes;
    if (remaining <= 0) {
      truncated = true;
      emitter.emit('event', { type: 'truncated', limit: maxOutputBytes });
      // Stop the process rather than discarding output forever — a runaway
      // loop should end, not silently burn CPU with nobody reading.
      killed = true;
      killTree(child.pid);
      return;
    }
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    bytes += slice.length;
    emitter.emit('event', { type: streamName, text: slice.toString('utf8') });
  };

  child.stdout.on('data', onChunk('stdout'));
  child.stderr.on('data', onChunk('stderr'));

  const settle = (payload) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    emitter.emit('event', { type: 'exit', ...payload, ms: Date.now() - started, truncated, killed });
  };

  child.on('error', (err) => {
    settle({ exitCode: null, signal: null, error: err.message });
  });
  child.on('close', (exitCode, signal) => {
    settle({ exitCode, signal });
  });

  return {
    pid: child.pid,
    emitter,
    kill() {
      killed = true;
      killTree(child.pid);
    },
  };
}

/**
 * Kill the whole process tree.
 *
 * PowerShell spawns children, and `child.kill()` only signals the shell
 * itself — leaving its children running and, on Windows, holding the pipes
 * open so 'close' never fires. `taskkill /T` is what actually stops the tree.
 */
export function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } catch {
      /* process already gone */
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export { DEFAULT_TIMEOUT_MS, DEFAULT_MAX_OUTPUT };
