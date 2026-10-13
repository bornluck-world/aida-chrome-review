import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { shQuote, wrapperScript, terminalLaunch, runTerminalCommand, startArgs, LINUX_TERMINALS } from '../src/shell/terminal.js';
import { SHELLS } from '../src/shell/shells.js';

/**
 * A command in a window the user can see, opened and forgotten (D289). The
 * wrapper is run for real here — by `sh`, standing in for the terminal, with
 * no input, so the shell it ends in reads end-of-input and leaves — and no
 * window ever opens.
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

test('opened and forgotten: exit comes once the window is up, not when the command ends', { skip: !posix && 'POSIX sh stands in for the terminal' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-term-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'run.sh');
  // Slower than the launch, so an exit that waited for it would come late.
  writeFileSync(script, 'sleep 0.4\npwd > where.txt\nexit 3\n');
  const seen = [];
  const started = Date.now();
  const end = await exitOf(runTerminalCommand({ shell: SHELLS.bash, bin: '/bin/sh', cwd: dir, scriptPath: script, platform: 'darwin', launch: headless(seen) }));
  assert.ok(Date.now() - started < 300, 'did not wait for the command');
  assert.deepEqual([end.exitCode, end.error], [null, undefined], 'no exit code: nobody is waiting for one');
  assert.deepEqual(seen[0].args.slice(0, 2), ['-a', 'Terminal']);
  assert.match(seen[0].args[2], /aida\.command$/);
  assert.equal(seen[0].options.detached, true);
  // The command still ran, in its directory.
  for (let i = 0; i < 40 && !existsSync(join(dir, 'where.txt')); i += 1) await wait(50);
  assert.equal(readFileSync(join(dir, 'where.txt'), 'utf8').trim().replace(/^\/private/, ''), dir.replace(/^\/private/, ''));
});

test('on Windows the window is opened by cmd start, its line passed verbatim, and PowerShell needs no wrapper', async () => {
  const seen = [];
  const launch = (bin, args, options) => {
    seen.push({ bin, args, options });
    const c = new EventEmitter();
    c.pid = 42;
    return c;
  };
  const end = await exitOf(runTerminalCommand({
    shell: { id: 'powershell', bin: 'powershell.exe', scriptArgs: (p) => ['-File', p] },
    scriptPath: 'C:\\w\\s.ps1', platform: 'win32', launch,
  }));
  assert.equal(end.error, undefined);
  assert.match(seen[0].bin, /cmd\.exe$/i);
  assert.match(seen[0].args.at(-1), /^"start "AIDA" "powershell\.exe" "-NoExit" .* "-File" "C:\\w\\s\.ps1""$/);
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
  assert.match(runner, /if \(terminal\) return runTerminalCommand\(\{ shell, bin, cwd, scriptPath, env \}\);\n(?:\s+\/\/.*\n)*\s+if \(!background && visibleFor\(shell, visible\)\) \{/);
  const jobs = readFileSync(new URL('../src/shell/jobs.js', import.meta.url), 'utf8');
  assert.match(jobs, /terminal: job\.visibleTerminal,/);
});
