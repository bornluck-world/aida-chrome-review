import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { shQuote, wrapperScript, powershellWrapper, terminalLaunch, runTerminalCommand, startArgs, LINUX_TERMINALS } from '../src/shell/terminal.js';
import { SHELLS } from '../src/shell/shells.js';

/*
 * Hold Node open for this file. The window's poll timer is unref'd, as it should be in
 * the agent, where the server keeps Node running; here nothing else would, and
 * Node ends the file mid-test ("the event loop has already resolved"),
 * cancelling every test after it.
 */
const keepAlive = setInterval(() => {}, 1 << 30);
after(() => clearInterval(keepAlive));

/**
 * A command in a window the user can see (D289), with what it prints copied
 * back and its exit code read once it ends (D321). The wrapper is run for real
 * here — by `sh`, standing in for the terminal, with no input, so the shell it
 * ends in reads end-of-input and leaves — and no window ever opens.
 */

const posix = process.platform !== 'win32';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('quoting survives the one character single quotes cannot hold', () => {
  assert.equal(shQuote("it's"), `'it'\\''s'`);
  assert.equal(shQuote('$(rm -rf /)'), `'$(rm -rf /)'`);
});

test('the wrapper: the directory, the script in its shell, then the user\'s own shell — never an exit, never a wait', () => {
  const text = wrapperScript({ bin: '/bin/bash', args: ['--noprofile', '--norc', '/w/s.sh'], cwd: "/w/it's" });
  assert.deepEqual(text.split('\n'), [
    '#!/bin/sh',
    `cd '/w/it'\\''s' || exit 1`,
    `'/bin/bash' '--noprofile' '--norc' '/w/s.sh'`,
    'exec "${SHELL:-/bin/sh}"',
    '',
  ]);
  // What made macOS print "Saving session…": exiting, or holding for Enter first.
  assert.doesNotMatch(text, /read |Press Enter|\nexit/);
});

test('the copying wrapper: shown and copied by tee, the exit code written after the pipe closes, whole (D321)', () => {
  const text = wrapperScript({ bin: '/bin/bash', args: ['/w/s.sh'], cwd: '/w', outputPath: "/t/o'ut.txt", resultPath: '/t/result.txt' });
  assert.deepEqual(text.split('\n'), [
    '#!/bin/sh',
    "cd '/w' || exit 1",
    `{ '/bin/bash' '/w/s.sh'; echo $? > '/t/result.txt.part'; } 2>&1 | tee '/t/o'\\''ut.txt'`,
    "mv '/t/result.txt.part' '/t/result.txt'",
    'exec "${SHELL:-/bin/sh}"',
    '',
  ]);
  const ps = powershellWrapper({ bin: 'powershell.exe', scriptPath: "C:\\w\\it's.ps1", cwd: 'C:\\w', outputPath: 'C:\\t\\o.txt', resultPath: 'C:\\t\\r.txt' });
  assert.match(ps, /& 'powershell\.exe' -NoLogo -NoProfile -ExecutionPolicy Bypass -File 'C:\\w\\it''s\.ps1' \*>&1 \| ForEach-Object \{/);
  assert.match(ps, /Write-Host -NoNewline \$text/, 'still shown in the window');
  assert.match(ps, /AppendAllText\('C:\\t\\o\.txt', \$text, \$utf8\)/);
  assert.match(ps, /Move-Item -Force -LiteralPath 'C:\\t\\r\.txt\.part' -Destination 'C:\\t\\r\.txt'/);
});

test('which window: Terminal.app by a .command file, the first Linux terminal found, a console on Windows', () => {
  assert.deepEqual(terminalLaunch({ platform: 'darwin', wrapperPath: '/t/aida.command' }), { bin: 'open', args: ['-a', 'Terminal', '/t/aida.command'], label: 'Terminal', wrapped: true });
  // Through `cmd /c start`: a detached spawn gets no console on Windows, so the window never showed.
  assert.deepEqual(terminalLaunch({ platform: 'win32', shellId: 'powershell', shellBin: 'pwsh.exe', scriptPath: 'C:\\w\\s.ps1', comspec: 'C:\\Windows\\system32\\cmd.exe' }), {
    bin: 'C:\\Windows\\system32\\cmd.exe',
    args: ['/d', '/s', '/c', '"start "AIDA" "pwsh.exe" "-NoExit" "-NoLogo" "-NoProfile" "-ExecutionPolicy" "Bypass" "-File" "C:\\w\\s.ps1""'],
    label: 'a PowerShell window',
    wrapped: false,
    verbatim: true,
  });
  assert.deepEqual(terminalLaunch({ platform: 'win32', shellId: 'bash', shellBin: 'bash.exe', wrapperPath: 'C:\\t\\aida.sh', comspec: '' }),
    { bin: 'cmd.exe', args: ['/d', '/s', '/c', '"start "AIDA" "bash.exe" "C:\\t\\aida.sh""'], label: 'a console window', wrapped: true, verbatim: true });
  assert.deepEqual(startArgs('C:\\Program Files\\a&b\\x.exe', []), ['/d', '/s', '/c', '"start "AIDA" "C:\\Program Files\\a&b\\x.exe""'],
    'every part quoted, so a space or & in a path stays in it');
  const linux = (have) => terminalLaunch({ platform: 'linux', wrapperPath: '/t/aida.sh', found: (n) => have.includes(n) });
  assert.deepEqual(linux(['xterm', 'konsole']), { bin: 'konsole', args: ['-e', '/t/aida.sh'], label: 'konsole', wrapped: true }, 'in the order tried');
  assert.deepEqual(linux(['gnome-terminal']).args, ['--', '/t/aida.sh']);
  assert.equal(linux([]), null, 'no terminal, no window');
  assert.equal(LINUX_TERMINALS[0][0], 'x-terminal-emulator', "the desktop's own choice first");
});

/** A launch that runs the wrapper with sh, as the terminal would, minus the window. */
function headless(seen) {
  return (bin, args, options) => {
    seen.push({ bin, args, options });
    return spawn('sh', [args.at(-1)], { stdio: 'ignore', detached: true });
  };
}

const exitOf = (handle) => new Promise((resolve) => handle.emitter.on('event', (e) => { if (e.type === 'exit') resolve(e); }));

test('followed: what the window shows comes back, and exit is the command\'s own code (D321)', { skip: !posix && 'POSIX sh stands in for the terminal' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-term-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'run.sh');
  writeFileSync(script, 'echo first\nsleep 0.3\necho second >&2\npwd\nexit 3\n');
  const seen = [];
  const handle = runTerminalCommand({ shell: SHELLS.bash, bin: '/bin/sh', cwd: dir, scriptPath: script, platform: 'darwin', launch: headless(seen), pollMs: 20 });
  let printed = '';
  handle.emitter.on('event', (e) => { if (e.type === 'stdout') printed += e.text; });
  const started = Date.now();
  const end = await exitOf(handle);
  assert.ok(Date.now() - started >= 250, 'waited for the command, not the window');
  assert.deepEqual([end.exitCode, end.error], [3, undefined]);
  assert.deepEqual(seen[0].args.slice(0, 2), ['-a', 'Terminal']);
  assert.match(seen[0].args[2], /aida\.command$/);
  assert.equal(seen[0].options.detached, true);
  // Both streams, in order, and the command ran in its directory.
  const lines = printed.trim().split('\n');
  assert.deepEqual(lines.slice(0, 2), ['first', 'second']);
  assert.equal(lines[2].replace(/^\/private/, ''), dir.replace(/^\/private/, ''));
});

test('the copy stops at the output cap; the window goes on (D321)', { skip: !posix && 'POSIX sh stands in for the terminal' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-term-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'run.sh');
  writeFileSync(script, 'printf "%0200d" 0\nexit 0\n');
  const handle = runTerminalCommand({ shell: SHELLS.bash, bin: '/bin/sh', cwd: dir, scriptPath: script, platform: 'linux', found: (n) => n === 'xterm', launch: headless([]), pollMs: 20, maxOutputBytes: 50 });
  let printed = '';
  let cut = false;
  handle.emitter.on('event', (e) => { if (e.type === 'stdout') printed += e.text; if (e.type === 'truncated') cut = true; });
  const end = await exitOf(handle);
  assert.equal(printed.length, 50);
  assert.equal(cut, true);
  assert.deepEqual([end.exitCode, end.truncated], [0, true]);
});

test('on Windows the window is opened by cmd start, its line passed verbatim, and PowerShell opens its copying wrapper', async () => {
  const seen = [];
  const launch = (bin, args, options) => {
    seen.push({ bin, args, options });
    const c = new EventEmitter();
    c.pid = 42;
    return c;
  };
  // A window that never reports back: given up on, quickly here.
  const end = await exitOf(runTerminalCommand({
    shell: { id: 'powershell', bin: 'powershell.exe', scriptArgs: (p) => ['-File', p] },
    scriptPath: 'C:\\w\\s.ps1', platform: 'win32', launch, pollMs: 10, giveUpMs: 30,
  }));
  assert.match(end.error, /no exit code came back/);
  assert.match(seen[0].bin, /cmd\.exe$/i);
  assert.match(seen[0].args.at(-1), /^"start "AIDA" "powershell\.exe" "-NoExit" .* "-File" ".*aida\.ps1""$/);
  assert.deepEqual([seen[0].options.windowsVerbatimArguments, seen[0].options.windowsHide, seen[0].options.detached], [true, false, true]);
});

test('a window that cannot open, no terminal, or no script is an exit with the reason, never a throw', async () => {
  const broken = runTerminalCommand({
    shell: SHELLS.bash, bin: '/bin/sh', scriptPath: '/x.sh', platform: 'darwin',
    launch: () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('ENOENT'))); return c; },
  });
  assert.match((await exitOf(broken)).error, /could not open Terminal: ENOENT/);
  const none = runTerminalCommand({ shell: SHELLS.bash, bin: '/bin/sh', scriptPath: '/x.sh', platform: 'linux', found: () => false });
  assert.match((await exitOf(none)).error, /no terminal was found/);
  const noScript = runTerminalCommand({ shell: SHELLS.bash, bin: '/bin/sh', scriptPath: null });
  assert.match((await exitOf(noScript)).error, /saved script/);
});

test('the runner sends every terminal job here first — Windows PowerShell too — and leaves the old visible console alone', () => {
  const runner = readFileSync(new URL('../src/shell/runner.js', import.meta.url), 'utf8');
  assert.match(runner, /if \(terminal\) return runTerminalCommand\(\{ shell, bin, cwd, scriptPath, env, maxOutputBytes, logPath \}\);\n(?:\s+\/\/.*\n)*\s+if \(!background && visibleFor\(shell, visible\)\) \{/);
  const jobs = readFileSync(new URL('../src/shell/jobs.js', import.meta.url), 'utf8');
  assert.match(jobs, /terminal: job\.visibleTerminal,/);
});
