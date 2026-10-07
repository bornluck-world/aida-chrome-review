import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Open a terminal window that runs a command, and forget it (D289).
 *
 * For a command a person scheduled: it runs where they can see it, and the
 * agent does not follow it — no output captured, no exit code, nothing
 * waited for. The job is over the moment the window is open; the window is
 * the user's.
 *
 * After the command the window drops into the user's own shell rather than
 * exiting, so what the command printed stays on screen with a prompt under
 * it, and nothing is printed after it. Exiting is what made macOS's zsh print
 * "Saving session… copying shared history…" (its session-restore hook runs
 * on exit), and what makes a Linux terminal close and take the output with it.
 *
 *   - macOS: Terminal.app, by `open -a Terminal` on a `.command` file, which
 *     needs no Automation permission, unlike driving Terminal with `osascript`.
 *   - Linux: the first terminal found on the path.
 *   - Windows: `cmd /c start`, which opens a console window of its own for
 *     the shell — PowerShell with `-NoExit`, bash through the same wrapper.
 *     Not the shell spawned detached: Node starts a detached process with
 *     `DETACHED_PROCESS`, which is no console at all, so PowerShell ran with
 *     no window and exited at once — "Run now" showed nothing.
 */

/** POSIX single quotes: the only character that needs care is the quote itself. */
export function shQuote(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

/** The wrapper, as a POSIX `sh` script: the directory, the command, then the user's shell. */
export function wrapperScript({ bin, args, cwd }) {
  return [
    '#!/bin/sh',
    `cd ${shQuote(cwd)} || exit 1`,
    [bin, ...args].map(shQuote).join(' '),
    // Stay open as the user's own shell: no exit, so nothing after the output.
    'exec "${SHELL:-/bin/sh}"',
    '',
  ].join('\n');
}

/** Linux terminals in the order tried, with how each is told what to run. */
export const LINUX_TERMINALS = [
  ['x-terminal-emulator', (w) => ['-e', w]],
  ['gnome-terminal', (w) => ['--', w]],
  ['konsole', (w) => ['-e', w]],
  ['xfce4-terminal', (w) => ['-x', w]],
  ['kitty', (w) => [w]],
  ['alacritty', (w) => ['-e', w]],
  ['xterm', (w) => ['-e', w]],
];

/**
 * `cmd.exe`'s arguments for `start "AIDA" <bin> <args…>`, written out whole
 * and passed verbatim, so every part is in double quotes — the title has to
 * be, or `start` takes it for the program — and a path cmd would read `&` or
 * `^` in is not split. `/s` strips the outer pair `/c` is given. A Windows
 * path cannot hold `"`, so nothing inside needs escaping.
 */
export function startArgs(bin, args, title = 'AIDA') {
  const quoted = [bin, ...args].map((part) => `"${part}"`).join(' ');
  return ['/d', '/s', '/c', `"start "${title}" ${quoted}"`];
}

function onPath(name) {
  try {
    return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8', timeout: 3000 }).status === 0;
  } catch {
    return false;
  }
}

/**
 * How to open the window on this platform, or null when there is no terminal
 * to open — a Linux machine with no display, say. `found` is injectable so a
 * test can say what is installed. On Windows PowerShell runs the script
 * itself and needs no wrapper.
 */
export function terminalLaunch({ platform = process.platform, shellId, shellBin, scriptPath, wrapperPath, found = onPath, comspec = process.env.ComSpec }) {
  if (platform === 'win32') {
    const cmd = comspec || 'cmd.exe';
    if (shellId === 'powershell') {
      return {
        bin: cmd,
        args: startArgs(shellBin, ['-NoExit', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]),
        label: 'a PowerShell window',
        wrapped: false,
        verbatim: true,
      };
    }
    return { bin: cmd, args: startArgs(shellBin, [wrapperPath]), label: 'a console window', wrapped: true, verbatim: true };
  }
  if (platform === 'darwin') return { bin: 'open', args: ['-a', 'Terminal', wrapperPath], label: 'Terminal', wrapped: true };
  for (const [name, argsFor] of LINUX_TERMINALS) {
    if (found(name)) return { bin: name, args: argsFor(wrapperPath), label: name, wrapped: true };
  }
  return null;
}

/**
 * Open it. The same handle as the other runners — `{ pid, emitter, kill }` —
 * and one event: `exit`, as soon as the window has been launched, with
 * `exitCode: null` (nobody waits for the command) or `error` when it could
 * not be opened. `kill` does nothing: the window is the user's.
 */
export function runTerminalCommand({
  shell,
  bin = shell?.bin,
  cwd = process.cwd(),
  scriptPath,
  env = process.env,
  platform = process.platform,
  found = onPath,
  launch = spawn,
}) {
  const emitter = new EventEmitter();
  const started = Date.now();
  const end = (payload) => setImmediate(() => emitter.emit('event', {
    type: 'exit', exitCode: null, signal: null, ...payload, ms: Date.now() - started, truncated: false, killed: false,
  }));
  const handle = { pid: null, emitter, kill() {} };
  if (!scriptPath) {
    end({ error: 'a terminal window runs a saved script, and there is none' });
    return handle;
  }

  let wrapperPath = null;
  if (!(platform === 'win32' && shell?.id === 'powershell')) {
    const work = mkdtempSync(join(tmpdir(), 'aida-terminal-'));
    // `.command` is what Terminal.app opens and runs; elsewhere the name is moot.
    wrapperPath = join(work, platform === 'darwin' ? 'aida.command' : 'aida.sh');
    writeFileSync(wrapperPath, wrapperScript({ bin, args: shell.scriptArgs(scriptPath), cwd }), { mode: 0o700 });
    chmodSync(wrapperPath, 0o700);
  }

  const how = terminalLaunch({ platform, shellId: shell?.id, shellBin: bin, scriptPath, wrapperPath, found });
  if (!how) {
    end({ error: 'no terminal was found to open a window in' });
    return handle;
  }
  try {
    const child = launch(how.bin, how.args, {
      cwd, env, detached: true, stdio: 'ignore', windowsHide: false, ...(how.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    handle.pid = child.pid ?? null;
    let failed = false;
    child.on?.('error', (err) => {
      failed = true;
      end({ error: `could not open ${how.label}: ${err.message}` });
    });
    child.unref?.();
    // Launched once the spawn has had its chance to fail.
    setTimeout(() => { if (!failed) end({}); }, 50);
  } catch (err) {
    end({ error: `could not open ${how.label}: ${err.message}` });
  }
  return handle;
}
