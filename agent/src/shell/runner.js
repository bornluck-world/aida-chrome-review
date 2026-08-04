import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

/** Fallback for `config.commandTimeoutMs`; kept equal to it so the two cannot disagree. */
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT = 256 * 1024;

/**
 * Make the child emit UTF-8.
 *
 * .NET defaults `Console.OutputEncoding` to the machine's ANSI/OEM code page
 * when stdout is **redirected**, which is always the case here — so PowerShell
 * encodes its output for a console nobody is looking at. Measured on both hosts
 * before this existed: `中文字 · café · 🚀` came back as `??? � caf� � ??`.
 *
 * Note the two failure modes are not the same. `café` survived as mangled bytes
 * and could in principle be re-decoded; `中文字` came back as literal `?` — the
 * encoder replaced what it could not represent, destroying the characters
 * before Node ever saw them. That is why this has to be fixed *in the child*
 * and cannot be patched by decoding differently on our side.
 *
 * `$OutputEncoding` is the separate setting governing what PowerShell sends
 * *to* native commands, and it is what makes `cmd /c echo …` round-trip too.
 *
 * Wrapped in try/catch because assigning `[Console]::OutputEncoding` can throw
 * when there is no console handle at all, and a shell that cannot set its
 * encoding must still run the command.
 */
const UTF8_PREAMBLE =
  'try { $OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }';

/**
 * Everything a shell whose output AIDA *captures* needs set.
 *
 * Beyond encoding, two things make captured output unreadable:
 *
 * `ANSI` keeps PowerShell 7's colour on. It would be simpler to turn it off
 * here with `PlainText`, and that is what this did first — but colour is
 * genuinely useful in the panel, which can render it, and once suppressed at
 * the source it cannot be recovered. So it is captured and stripped at the
 * edges that cannot use it: the `aida_result` the model reads, and the spilled
 * output file. Guarded because `$PSStyle` does not exist before 7.2, where
 * there is no colour to ask for anyway.
 *
 * The buffer width stops `Format-Table` wrapping at the 120 columns PowerShell
 * assumes when there is no console. A wide table wrapped its trailing columns
 * onto a second header block — `pageMenuOpened` split into `pageMenuOp` and
 * `ened` — which is worse than a long line, because the panel and the model
 * both wrap soft anyway. This is not applied to the visible host, whose console
 * is a real window someone is looking at.
 */
const CAPTURE_PREAMBLE = [
  UTF8_PREAMBLE,
  "try { if ($PSStyle) { $PSStyle.OutputRendering = 'ANSI' } } catch { }",
  'try { $Host.UI.RawUI.BufferSize = [Management.Automation.Host.Size]::new(500, 50) } catch { }',
].join('\n');

/** Single-quoted PowerShell literal — the only safe way to embed a path. */
const psPath = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * Run a materialized script with the encoding preamble in front of it.
 *
 * `-File` cannot be used once a preamble is needed, and the preamble cannot go
 * *inside* the script: `param()`, `#Requires` and `[CmdletBinding()]` must be
 * the first statement in a file, so prepending would break any script that uses
 * them — and the file is meant to be exactly what the user approved.
 *
 * `exit $LASTEXITCODE` restores what `-File` does for a script that calls
 * `exit N`; without it an explicit exit code is flattened to 1. The one place
 * this differs from `-File` is a script whose last statement is a *native*
 * command that failed: `-File` reports 0 and this reports the native code.
 * That is the more useful answer — Flow derives ok/error from the exit code,
 * and a step whose last command failed is not a step that succeeded.
 */
const scriptInvocation = (scriptPath) =>
  `${CAPTURE_PREAMBLE}\n& ${psPath(scriptPath)}\nexit $LASTEXITCODE`;

export function runCommand({
  bin,
  command,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT,
  env = process.env,
  visible = false,
  scriptPath = null,
}) {
  if (visible && process.platform === 'win32') {
    return runVisibleCommand({ bin, command, cwd, timeoutMs, maxOutputBytes, env, scriptPath });
  }

  const emitter = new EventEmitter();
  const started = Date.now();

  const args = scriptPath
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', scriptInvocation(scriptPath)]
    : ['-NoProfile', '-NonInteractive', '-Command', `${CAPTURE_PREAMBLE}\n${command}`];
  const child = spawn(bin, args, {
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

  // One decoder per stream, not a per-chunk `toString`. A pipe splits wherever
  // it likes, so a multi-byte character can straddle two chunks — decoding each
  // in isolation turns exactly those characters into U+FFFD, at random, only on
  // output large enough to be chunked. The decoder holds the partial sequence
  // until the rest of it arrives.
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };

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
    const text = decoders[streamName].write(slice);
    if (text) emitter.emit('event', { type: streamName, text });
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
 * Run a command in a separately visible Windows PowerShell console.
 *
 * The visible host launches a second, non-interactive PowerShell for the user
 * command. That preserves native exit codes (including an explicit `exit N`)
 * while the host mirrors formatted output to a UTF-8 file for AIDA. Once the
 * command has finished, the execution timeout is cleared and the host waits
 * for Enter. The job only exits after that window is closed, so Flow cannot
 * send the result while the user is still reading it.
 */
function runVisibleCommand({
  bin,
  command,
  cwd,
  timeoutMs,
  maxOutputBytes,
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

  let bytes = 0;
  let offset = 0;
  let truncated = false;
  let killed = false;
  let settled = false;
  let commandFinished = false;
  let commandExitCode = null;

  // Same reason as the piped runner: the file is read at a byte offset that
  // lands wherever the writer happened to flush, so a multi-byte character can
  // straddle two reads.
  const decoder = new StringDecoder('utf8');

  const emitChunk = (chunk, streamName = 'stdout') => {
    if (!chunk.length || truncated) return;
    const remaining = maxOutputBytes - bytes;
    if (remaining <= 0) {
      truncateAndKill();
      return;
    }
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    bytes += slice.length;
    const text = decoder.write(slice);
    if (text) emitter.emit('event', { type: streamName, text });
    if (slice.length < chunk.length) truncateAndKill();
  };

  const truncateAndKill = () => {
    if (truncated) return;
    truncated = true;
    emitter.emit('event', { type: 'truncated', limit: maxOutputBytes });
    killed = true;
    killTree(child.pid);
  };

  const readNewOutput = () => {
    if (!existsSync(outputPath)) return;
    let size;
    try {
      size = statSync(outputPath).size;
    } catch {
      return;
    }
    if (size <= offset) return;
    let content;
    try {
      content = readFileSync(outputPath);
    } catch {
      return;
    }
    const chunk = content.subarray(offset);
    offset = content.length;
    emitChunk(chunk);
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

  const timer = setTimeout(() => {
    killed = true;
    emitter.emit('event', { type: 'timeout', ms: timeoutMs });
    killTree(child.pid);
  }, timeoutMs);
  timer.unref?.();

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
    emitter.emit('event', {
      type: 'exit',
      ...payload,
      ms: Date.now() - started,
      truncated,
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

const psLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;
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
  const userArgs = scriptPath
    ? `@('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ${psLiteral(encodedPowerShell(scriptInvocation(scriptPath)))})`
    : `@('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ${psLiteral(encodedPowerShell(`${CAPTURE_PREAMBLE}\n${command}`))})`;
  const visibleScript = `
$ErrorActionPreference = 'Continue'
${UTF8_PREAMBLE}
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
