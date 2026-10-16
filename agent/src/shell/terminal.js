import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { PS_UTF8_PREAMBLE, psPath } from './shells.js';

/**
 * Open a terminal window that runs a command (D289), and read what it prints
 * (D321).
 *
 * For a command a person scheduled: it runs where they can see it. D289 then
 * forgot it — no output, no exit code. It is now followed as well: the window
 * shows everything as it comes, and the same lines are copied to a file the
 * agent reads, with the exit code written to a second file once the command
 * ends. So the job ends when the *command* does, with its output and code,
 * and the conversation can show it as a card. The window stays the user's,
 * open after the command, and `kill` still does nothing to it.
 *
 * The copy is a pipe (`tee`, or PowerShell's `ForEach-Object`), so a program
 * that draws colour or a progress bar only on a terminal draws it plainly.
 * Typing into the window still reaches the command: only its output is piped.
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

/**
 * The wrapper, as a POSIX `sh` script: the directory, the command, then the
 * user's shell.
 *
 * With `outputPath` and `resultPath`, the command's output is also copied to
 * the one, and its exit code written to the other **after** the pipe has
 * closed — so by the time the code is there, `tee` has written the last line.
 * Written beside and then renamed, so it is never read half-written.
 */
export function wrapperScript({ bin, args, cwd, outputPath = null, resultPath = null }) {
  const run = [bin, ...args].map(shQuote).join(' ');
  const part = resultPath ? `${resultPath}.part` : null;
  return [
    '#!/bin/sh',
    `cd ${shQuote(cwd)} || exit 1`,
    ...(outputPath && resultPath
      ? [
        `{ ${run}; echo $? > ${shQuote(part)}; } 2>&1 | tee ${shQuote(outputPath)}`,
        `mv ${shQuote(part)} ${shQuote(resultPath)}`,
      ]
      : [run]),
    // Stay open as the user's own shell: no exit, so nothing after the output.
    'exec "${SHELL:-/bin/sh}"',
    '',
  ].join('\n');
}

/**
 * The same for Windows PowerShell, which runs the script in a second
 * PowerShell and copies each piece of its output to the window and the file,
 * as the older visible console does (`runner.js`). Its window is opened with
 * `-NoExit`, so it stays at a prompt afterwards.
 */
export function powershellWrapper({ bin, scriptPath, cwd, outputPath, resultPath }) {
  return [
    PS_UTF8_PREAMBLE,
    '$utf8 = [Text.UTF8Encoding]::new($false)',
    `Set-Location -LiteralPath ${psPath(cwd)}`,
    `& ${psPath(bin)} -NoLogo -NoProfile -ExecutionPolicy Bypass -File ${psPath(scriptPath)} *>&1 | ForEach-Object {`,
    '  $text = $_ | Out-String',
    '  Write-Host -NoNewline $text',
    `  [IO.File]::AppendAllText(${psPath(outputPath)}, $text, $utf8)`,
    '}',
    '$code = if ($null -eq $LASTEXITCODE) { if ($?) { 0 } else { 1 } } else { [int]$LASTEXITCODE }',
    `[IO.File]::WriteAllText(${psPath(`${resultPath}.part`)}, [string]$code, $utf8)`,
    `Move-Item -Force -LiteralPath ${psPath(`${resultPath}.part`)} -Destination ${psPath(resultPath)}`,
    '',
  ].join('\r\n');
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
 * test can say what is installed. On Windows PowerShell opens its own `.ps1`
 * wrapper when there is one (the copy, D321), or the script itself.
 */
export function terminalLaunch({ platform = process.platform, shellId, shellBin, scriptPath, wrapperPath, found = onPath, comspec = process.env.ComSpec }) {
  if (platform === 'win32') {
    const cmd = comspec || 'cmd.exe';
    if (shellId === 'powershell') {
      return {
        bin: cmd,
        args: startArgs(shellBin, ['-NoExit', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapperPath ?? scriptPath]),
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

/** How often the copied output and the exit code are looked for. */
export const TERMINAL_POLL_MS = 100;
/**
 * When to stop looking. A command that never ends — a server — or a window
 * closed before its command finished writes no exit code, and a day is past
 * any scheduled command worth waiting on.
 */
export const TERMINAL_GIVE_UP_MS = 24 * 60 * 60_000;

/**
 * Open it. The same handle as the other runners — `{ pid, emitter, kill }`.
 *
 * Its events: `stdout` with what the command prints, as the window shows it,
 * up to `maxOutputBytes`; then `exit` with the command's exit code once it
 * ends (D321), or with `error` when the window could not be opened. `kill`
 * does nothing: the window is the user's.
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
  maxOutputBytes = 1_000_000,
  pollMs = TERMINAL_POLL_MS,
  giveUpMs = TERMINAL_GIVE_UP_MS,
}) {
  const emitter = new EventEmitter();
  const started = Date.now();
  let ended = false;
  let truncated = false;
  let work = null;
  let poll = null;
  const end = (payload) => {
    if (ended) return;
    ended = true;
    clearInterval(poll);
    setImmediate(() => {
      emitter.emit('event', {
        type: 'exit', exitCode: null, signal: null, ...payload, ms: Date.now() - started, truncated, killed: false,
      });
      if (work) rmSync(work, { recursive: true, force: true });
    });
  };
  const handle = { pid: null, emitter, kill() {} };
  if (!scriptPath) {
    end({ error: 'a terminal window runs a saved script, and there is none' });
    return handle;
  }

  work = mkdtempSync(join(tmpdir(), 'aida-terminal-'));
  const outputPath = join(work, 'output.txt');
  const resultPath = join(work, 'result.txt');
  let wrapperPath;
  if (platform === 'win32' && shell?.id === 'powershell') {
    // A BOM, or Windows PowerShell 5.1 reads a non-ASCII path in it as ANSI.
    wrapperPath = join(work, 'aida.ps1');
    writeFileSync(wrapperPath, `\ufeff${powershellWrapper({ bin, scriptPath, cwd, outputPath, resultPath })}`);
  } else {
    // `.command` is what Terminal.app opens and runs; elsewhere the name is moot.
    wrapperPath = join(work, platform === 'darwin' ? 'aida.command' : 'aida.sh');
    writeFileSync(wrapperPath, wrapperScript({ bin, args: shell.scriptArgs(scriptPath), cwd, outputPath, resultPath }), { mode: 0o700 });
    chmodSync(wrapperPath, 0o700);
  }

  const how = terminalLaunch({ platform, shellId: shell?.id, shellBin: bin, scriptPath, wrapperPath, found });
  if (!how) {
    end({ error: 'no terminal was found to open a window in' });
    return handle;
  }

  // Read at a byte offset, which can land inside a character.
  const decoder = new StringDecoder('utf8');
  let offset = 0;
  let bytes = 0;
  const readOutput = () => {
    if (truncated || !existsSync(outputPath)) return;
    let size;
    try {
      size = statSync(outputPath).size;
    } catch {
      return;
    }
    if (size <= offset) return;
    let chunk;
    try {
      chunk = readFileSync(outputPath).subarray(offset);
    } catch {
      return;
    }
    offset += chunk.length;
    const room = maxOutputBytes - bytes;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    bytes += kept.length;
    const text = decoder.write(kept);
    if (text) emitter.emit('event', { type: 'stdout', text });
    // The window goes on showing it all; only the copy stops.
    if (kept.length < chunk.length) {
      truncated = true;
      emitter.emit('event', { type: 'truncated', limit: maxOutputBytes });
    }
  };
  const readResult = () => {
    if (!existsSync(resultPath)) return;
    let raw;
    try {
      raw = readFileSync(resultPath, 'utf8').replace(/^\ufeff/, '').trim();
    } catch {
      return;
    }
    readOutput();
    end(/^-?\d+$/.test(raw) ? { exitCode: Number.parseInt(raw, 10) } : { error: `the window reported no exit code (${raw.slice(0, 40)})` });
  };

  try {
    const child = launch(how.bin, how.args, {
      cwd, env, detached: true, stdio: 'ignore', windowsHide: false, ...(how.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    handle.pid = child.pid ?? null;
    child.on?.('error', (err) => end({ error: `could not open ${how.label}: ${err.message}` }));
    child.unref?.();
    poll = setInterval(() => {
      if (ended) return;
      readOutput();
      readResult();
      if (!ended && Date.now() - started > giveUpMs) end({ error: 'no exit code came back from the window' });
    }, pollMs);
    poll.unref?.();
  } catch (err) {
    end({ error: `could not open ${how.label}: ${err.message}` });
  }
  return handle;
}
