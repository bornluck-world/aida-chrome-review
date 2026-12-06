import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHELLS, PS_CAPTURE_PREAMBLE, PS_UTF8_PREAMBLE, psPath, visibleFor } from './shells.js';
import { runTerminalCommand } from './terminal.js';
import { createCapture, readNew } from './capture.js';
import { proxyEnv } from '../net/outgoing.js';

/**
 * Shell process runner.
 *
 * `spawn` with an argument array — never `exec`, never a shell string. The
 * command text is model- or user-supplied and is passed as a single argv
 * entry, so there is no second layer of shell parsing to escape out of.
 *
 * **Which shell is a parameter, not an assumption.** Everything that used to be
 * PowerShell-specific here — the profile flags, the encoding preamble, the
 * colour and width settings — now lives on the shell descriptor
 * ([shells.js](./shells.js)), and this file only knows that a shell can turn a
 * command into argv and may want some environment set. What is left is the part
 * that is genuinely the same for both: output capping, chunk decoding, the
 * timeout, and killing the tree.
 */

/** Fallback for `config.commandTimeoutMs`; kept equal to it so the two cannot disagree. */
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT = 256 * 1024;
/** How long after the shell exits its output may still drain before the job ends anyway. */
const PIPE_GRACE_MS = 500;

/**
 * Run a command, or a script that was materialized for it.
 *
 * @param {{
 *   shell?: object, bin?: string, command: string, cwd?: string,
 *   timeoutMs?: number, maxOutputBytes?: number, logPath?: string|null, env?: object,
 *   visible?: boolean, terminal?: boolean, scriptPath?: string|null,
 * }} options
 *
 * `terminal` opens a window on any platform (D289, `terminal.js`): for a
 * command a person scheduled, shown in the window and copied back as it runs
 * (D321). `visible` is the older, Windows-PowerShell-only window that
 * captures and holds, left exactly as it was.
 *
 * `shell` defaults to PowerShell so that a caller written before this existed —
 * and every test that passes a bare `bin` — keeps working unchanged.
 */
export function runCommand({
  shell = SHELLS.powershell,
  bin = shell?.bin,
  command,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT,
  // Where everything past the shown part goes (D389); null keeps only the shown part.
  logPath = null,
  env = process.env,
  visible = false,
  terminal = false,
  scriptPath = null,
  background = false,
}) {
  // Outgoing's proxy (D588) with "Also for commands it runs" ticked: added to
  // this command as it starts, never to the agent itself.
  env = proxyEnv('shell', env);
  // A visible console is a Windows PowerShell feature and says so, rather than
  // being silently ignored or silently attempted. `visibleFor` is two
  // conditions — the shell has such a runner, and this is the platform it was
  // written for — and a bash job simply runs hidden, which is what it would
  // have done anyway.
  if (terminal) return runTerminalCommand({ shell, bin, cwd, scriptPath, env, maxOutputBytes, logPath });
  // A background job runs hidden: the visible console is built to hold a
  // window open on "press Enter" after the command ends, and a server does not.
  if (!background && visibleFor(shell, visible)) {
    return runVisibleCommand({ bin, command, cwd, timeoutMs, maxOutputBytes, logPath, env, scriptPath });
  }

  const emitter = new EventEmitter();
  const started = Date.now();

  const args = scriptPath ? shell.scriptArgs(scriptPath) : shell.commandArgs(command);
  const child = spawn(bin, args, {
    cwd,
    // Whatever the shell needs set for its output to arrive readable. Empty for
    // PowerShell, which says all of it in a preamble instead, because a
    // PowerShell setting is a property of the session rather than of the
    // environment it was started in.
    env: Object.keys(shell.captureEnv ?? {}).length ? { ...env, ...shell.captureEnv } : env,
    windowsHide: true,
    // The child leads its own process group, so `kill(-pid)` reaches everything
    // it started rather than only the shell itself. Without this, killTree's
    // POSIX branch fails and falls through to killing one pid — which on a
    // shell means the children carry on, holding the pipes open, and `close`
    // never fires. `taskkill /T` is what does the same job on Windows, where
    // `detached` means a console rather than a process group and must not be
    // set. Note the child is deliberately never `unref`'d: it is the thing we
    // are waiting for.
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let killed = false;
  let settled = false;
  let held = null;
  // The first `maxOutputBytes` shown, the whole of it logged past that (D389).
  const capture = createCapture({ emit: (event) => emitter.emit('event', event), shownBytes: maxOutputBytes, logPath });

  // No timeout at all for a background job (D312): it was started to keep
  // running, and killing a dev server five minutes in is the bug, not a guard.
  const timer = timeoutMs ? setTimeout(() => {
    killed = true;
    emitter.emit('event', { type: 'timeout', ms: timeoutMs });
    killTree(child.pid);
  }, timeoutMs) : null;
  timer?.unref?.();

  // Decoded per stream in the capture, not per chunk: a pipe splits wherever it
  // likes, so a multi-byte character can straddle two chunks. Read once the
  // job has ended and dropped, never left unread: a server still writing into
  // a pipe nobody empties blocks once the pipe buffer is full. A command that
  // prints a great deal is no longer stopped for it (D389): what is past the
  // shown part goes to its log, and the timeout is what bounds a foreground
  // command.
  const onChunk = (streamName) => (chunk) => {
    if (settled) return;
    capture.write(chunk, streamName);
  };

  child.stdout.on('data', onChunk('stdout'));
  child.stderr.on('data', onChunk('stderr'));

  const settle = (payload) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    clearTimeout(held);
    capture.close();
    emitter.emit('event', { type: 'exit', ...payload, ms: Date.now() - started, ...capture.summary(), killed });
  };

  child.on('error', (err) => {
    settle({ exitCode: null, signal: null, error: err.message });
  });
  /*
   * The shell exiting is the command finishing (D312).
   *
   * `close` waits for the pipes as well as the process, and a pipe stays open
   * as long as anything holds it — including a server the command started with
   * `&`, which inherits stdout and stderr and keeps them for as long as it
   * runs. Waiting on `close` alone held the turn until the timeout, and the
   * timeout then killed the server the command had set out to start.
   *
   * So a short grace after `exit` for the last of the output to drain, and then
   * the job ends whether or not the pipes have. `lingering` tells the caller
   * something it started is still running.
   */
  child.on('exit', (exitCode, signal) => {
    held = setTimeout(() => settle({ exitCode, signal, lingering: true }), PIPE_GRACE_MS);
    held.unref?.();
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
 * Run a command in a separately visible Windows PowerShell console.
 *
 * The visible host launches a second, non-interactive PowerShell for the user
 * command. That preserves native exit codes (including an explicit `exit N`)
 * while the host mirrors formatted output to a UTF-8 file for AIDA. Once the
 * command has finished, the execution timeout is cleared and the host waits
 * for Enter. The job only exits after that window is closed, so Flow cannot
 * send the result while the user is still reading it.
 *
 * PowerShell-only, and not because nobody has got round to the other one: the
 * mechanism *is* `Start-Process -WindowStyle Normal` holding a console open on
 * a `Read-Host`. The equivalent elsewhere is driving Terminal.app or an X
 * terminal, which is a separate feature with its own failure modes rather than
 * a parameter on this one.
 */
function runVisibleCommand({
  bin,
  command,
  cwd,
  timeoutMs,
  maxOutputBytes,
  logPath = null,
  env,
  scriptPath,
}) {
  const emitter = new EventEmitter();
  const started = Date.now();
  const workingDirectory = cwd ?? process.cwd();
  const work = mkdtempSync(join(tmpdir(), 'aida-powershell-'));
  const outputPath = join(work, 'output.txt');
  const resultPath = join(work, 'result.txt');
  const { launcher } = createVisiblePowerShellScripts({
    bin,
    command,
    cwd: workingDirectory,
    outputPath,
    resultPath,
    scriptPath,
  });

  // The first process is hidden and exists only so Node has one PID for the
  // complete process tree. Start-Process creates the actual normal window.
  const child = spawn(bin, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', launcher], {
    cwd: workingDirectory,
    env,
    windowsHide: true,
    stdio: 'ignore',
  });

  let offset = 0;
  let killed = false;
  let settled = false;
  let commandFinished = false;
  let commandExitCode = null;

  // The file is read at a byte offset that lands wherever the writer happened
  // to flush; the capture's decoder holds a character split across two reads.
  // Nothing is stopped for its size any more (D389): the shown part is shown,
  // the rest logged.
  const capture = createCapture({ emit: (event) => emitter.emit('event', event), shownBytes: maxOutputBytes, logPath });

  // Only what the file gained since the last read, at its position: re-reading
  // the whole file every 75 ms stops working once output is unbounded.
  const readNewOutput = () => {
    for (;;) {
      const chunk = readNew(outputPath, offset);
      if (!chunk) return;
      offset += chunk.length;
      capture.write(chunk);
    }
  };

  const readResult = () => {
    if (commandFinished || !existsSync(resultPath)) return;
    let raw;
    try {
      raw = readFileSync(resultPath, 'utf8').trim();
    } catch {
      return;
    }
    if (!/^-?\d+$/.test(raw)) return;
    commandFinished = true;
    commandExitCode = Number.parseInt(raw, 10);
    clearTimeout(timer);
    readNewOutput();
    emitter.emit('event', { type: 'awaiting_close', exitCode: commandExitCode });
  };

  const poll = setInterval(() => {
    readNewOutput();
    readResult();
  }, 75);
  poll.unref?.();

  const timer = timeoutMs ? setTimeout(() => {
    killed = true;
    emitter.emit('event', { type: 'timeout', ms: timeoutMs });
    killTree(child.pid);
  }, timeoutMs) : null;
  timer?.unref?.();

  const settle = (payload) => {
    if (settled) return;
    settled = true;
    clearInterval(poll);
    clearTimeout(timer);
    readNewOutput();
    readResult();
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      // The per-job directory contains only transient output. A delayed
      // antivirus handle must not prevent the job's exit event.
    }
    capture.close();
    emitter.emit('event', {
      type: 'exit',
      ...payload,
      ms: Date.now() - started,
      ...capture.summary(),
      killed,
    });
  };

  child.on('error', (err) => {
    settle({ exitCode: null, signal: null, error: err.message });
  });
  child.on('close', (exitCode, signal) => {
    settle({
      exitCode: commandFinished ? commandExitCode : exitCode,
      signal,
    });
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

const psLiteral = psPath;
const encodedPowerShell = (script) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * Exported for structural tests. Both returned values are EncodedCommand
 * payloads; the user command is never interpolated into a command-line string.
 */
export function createVisiblePowerShellScripts({
  bin,
  command,
  cwd,
  outputPath,
  resultPath,
  scriptPath = null,
}) {
  // The inner process needs the same UTF-8 preamble as the hidden runner, for
  // the same reason: its stdout is a pipe into the host below, so .NET picks
  // the ANSI code page and mangles anything non-ASCII before the host can write
  // it to the output file.
  const inner = scriptPath
    ? `${PS_CAPTURE_PREAMBLE}\n& ${psLiteral(scriptPath)}\nexit $LASTEXITCODE`
    : `${PS_CAPTURE_PREAMBLE}\n${command}`;
  const userArgs = scriptPath
    ? `@('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ${psLiteral(encodedPowerShell(inner))})`
    : `@('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ${psLiteral(encodedPowerShell(inner))})`;
  const visibleScript = `
$ErrorActionPreference = 'Continue'
${PS_UTF8_PREAMBLE}
$utf8 = [Text.UTF8Encoding]::new($false)
$outputPath = ${psLiteral(outputPath)}
$resultPath = ${psLiteral(resultPath)}
$userArgs = ${userArgs}

Set-Location -LiteralPath ${psLiteral(cwd)}
& ${psLiteral(bin)} @userArgs *>&1 | ForEach-Object {
  $text = $_ | Out-String
  Write-Host -NoNewline $text
  [IO.File]::AppendAllText($outputPath, $text, $utf8)
}
$code = if ($null -eq $LASTEXITCODE) { if ($?) { 0 } else { 1 } } else { [int]$LASTEXITCODE }
[IO.File]::WriteAllText($resultPath, [string]$code, $utf8)
Write-Host ''
Write-Host "AIDA PowerShell finished with exit code $code."
[void](Read-Host 'Press Enter to close this window')
exit $code
`.trim();
  const visible = encodedPowerShell(visibleScript);
  const launcherScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $process = Start-Process -FilePath ${psLiteral(bin)} -ArgumentList @(
    '-NoLogo',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    ${psLiteral(visible)}
  ) -WorkingDirectory ${psLiteral(cwd)} -WindowStyle Normal -PassThru -Wait
  exit $process.ExitCode
} catch {
  [IO.File]::AppendAllText(
    ${psLiteral(outputPath)},
    ($_ | Out-String),
    [Text.UTF8Encoding]::new($false)
  )
  exit 1
}
`.trim();

  return {
    launcher: encodedPowerShell(launcherScript),
    visible,
  };
}

/**
 * Kill the whole process tree.
 *
 * A shell spawns children, and `child.kill()` only signals the shell itself —
 * leaving its children running and, on Windows, holding the pipes open so
 * 'close' never fires.
 *
 * Two mechanisms, one per platform. `taskkill /T` walks the Windows tree.
 * Elsewhere the negative pid signals the whole **process group**, which only
 * works because the runner spawns `detached` and the child therefore leads a
 * group of its own; without that the group is the agent's and a `-pid` would
 * mean something else entirely. The single-pid fallback below it is for a
 * child that has already gone.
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

export { DEFAULT_TIMEOUT_MS, DEFAULT_MAX_OUTPUT, PIPE_GRACE_MS };
