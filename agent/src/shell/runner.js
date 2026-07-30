import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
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

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 256 * 1024;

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
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    : ['-NoProfile', '-NonInteractive', '-Command', command];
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

  const emitChunk = (chunk, streamName = 'stdout') => {
    if (!chunk.length || truncated) return;
    const remaining = maxOutputBytes - bytes;
    if (remaining <= 0) {
      truncateAndKill();
      return;
    }
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    bytes += slice.length;
    emitter.emit('event', { type: streamName, text: slice.toString('utf8') });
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
  const userArgs = scriptPath
    ? `@('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ${psLiteral(scriptPath)})`
    : `@('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ${psLiteral(encodedPowerShell(command))})`;
  const visibleScript = `
$ErrorActionPreference = 'Continue'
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
