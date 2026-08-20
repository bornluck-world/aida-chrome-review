import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVisiblePowerShellScripts, runCommand } from '../src/shell/runner.js';
import { resolvePowerShell, resolveShells } from '../src/shell/resolve.js';
import { SHELLS } from '../src/shell/shells.js';
import { materializeScript } from '../src/shell/scripts.js';
import { stripAnsi } from '../src/shell/ansi.js';

const decode = (value) => Buffer.from(value, 'base64').toString('utf16le');

test('visible PowerShell uses encoded arguments, captures output, and pauses for close', () => {
  const command = "Write-Output 'hello'; exit 7";
  const scripts = createVisiblePowerShellScripts({
    bin: 'powershell.exe',
    command,
    cwd: "C:\\AIDA's work",
    outputPath: 'C:\\Temp\\output.txt',
    resultPath: 'C:\\Temp\\result.txt',
  });

  const launcher = decode(scripts.launcher);
  const visible = decode(scripts.visible);

  assert.match(launcher, /Start-Process/);
  assert.match(launcher, /-WindowStyle Normal/);
  assert.doesNotMatch(launcher, /Write-Output/);
  assert.match(visible, /AppendAllText/);
  assert.match(visible, /WriteAllText/);
  assert.match(visible, /Press Enter to close this window/);
  assert.doesNotMatch(visible, /Write-Output 'hello'/);
  assert.match(visible, /C:\\AIDA''s work/);
});

/** The inner `-EncodedCommand` the visible host launches for the user's work. */
const innerCommand = (visible) => decode(visible.match(/-EncodedCommand',\s*'([A-Za-z0-9+/=]+)'/)[1]);

test('visible PowerShell runs a materialized Flow script through the UTF-8 preamble', () => {
  const scripts = createVisiblePowerShellScripts({
    bin: 'powershell.exe',
    command: 'must not be encoded',
    cwd: 'C:\\AIDA',
    outputPath: 'C:\\Temp\\output.txt',
    resultPath: 'C:\\Temp\\result.txt',
    scriptPath: "C:\\AIDA\\aida-temp-script\\call's-script.ps1",
  });
  const visible = decode(scripts.visible);
  const inner = innerCommand(visible);

  // The script is invoked rather than passed to -File, because the preamble has
  // to run first and cannot go inside the file — `param()` and `#Requires` must
  // be a script's first statement.
  assert.match(inner, /OutputEncoding/);
  assert.match(inner, /& 'C:\\AIDA\\aida-temp-script\\call''s-script\.ps1'/);

  // `-File` flattens an explicit `exit N` to 1 unless the code is propagated.
  assert.match(inner, /exit \$LASTEXITCODE/);

  // The command text still never appears anywhere: the file is what runs.
  assert.doesNotMatch(visible, /must not be encoded/);
  assert.doesNotMatch(inner, /must not be encoded/);
});

test('the visible host and its child both set UTF-8 output', () => {
  const scripts = createVisiblePowerShellScripts({
    bin: 'powershell.exe',
    command: "Write-Output 'héllo'",
    cwd: 'C:\\AIDA',
    outputPath: 'C:\\Temp\\output.txt',
    resultPath: 'C:\\Temp\\result.txt',
  });
  const visible = decode(scripts.visible);

  // Both halves matter. The child encodes what it writes to the pipe; the host
  // decodes that pipe before appending to the output file, so either one left
  // on the ANSI code page mangles the result.
  assert.match(visible, /\[Console\]::OutputEncoding/);
  assert.match(innerCommand(visible), /\[Console\]::OutputEncoding/);
});

/**
 * The structural tests above prove the preamble is *present*. These prove it
 * works, which is a different claim: the failure being fixed was invisible to
 * every structural check and only showed up as mangled characters at runtime.
 */
const SAMPLE = '中文字 · café · Ωmega · 🚀 · ┌─┐';

const collect = (options) => new Promise((resolve) => {
  let out = '';
  const handle = runCommand({ timeoutMs: 30_000, ...options });
  handle.emitter.on('event', (event) => {
    if (event.type === 'stdout' || event.type === 'stderr') out += event.text;
    if (event.type === 'exit') resolve({ out: out.trim(), exitCode: event.exitCode });
  });
});

test('non-ASCII output survives the round trip', async (t) => {
  const ps = resolvePowerShell();
  if (!ps) return t.skip('no PowerShell on this machine');

  // Before the preamble this returned "??? � caf� � ?? � �Ŀ": characters the
  // ANSI code page could not represent were replaced with literal "?" by the
  // child, so no amount of decoding on our side could have recovered them.
  const { out } = await collect({ bin: ps.bin, command: `Write-Output '${SAMPLE}'` });
  assert.equal(out, SAMPLE);
});

test('a materialized script keeps both its characters and its exit code', async (t) => {
  const ps = resolvePowerShell();
  if (!ps) return t.skip('no PowerShell on this machine');

  const dir = mkdtempSync(join(tmpdir(), 'aida-runner-enc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scriptPath = join(dir, 'call.ps1');
  writeFileSync(scriptPath, `﻿Write-Output '${SAMPLE}'\nexit 7\n`, 'utf8');

  const { out, exitCode } = await collect({ bin: ps.bin, command: 'unused', scriptPath });
  assert.equal(out, SAMPLE);
  // The reason the invocation propagates $LASTEXITCODE: without it an explicit
  // `exit 7` arrives as 1, and Flow reports every such call as an error.
  assert.equal(exitCode, 7);
});

test('a multi-byte character split across chunks is not corrupted', async (t) => {
  const ps = resolvePowerShell();
  if (!ps) return t.skip('no PowerShell on this machine');

  // Long enough that the pipe splits it, which is what made this fail at
  // random: a per-chunk toString cuts a 3-byte character in half.
  const { out } = await collect({
    bin: ps.bin,
    command: "-join (1..4000 | ForEach-Object { '中' })",
  });
  assert.equal(out.length, 4000);
  assert.equal(out.replaceAll('中', ''), '', 'no replacement characters');
});

/** ESC [ … m — the SGR colour sequences PowerShell 7 writes by default. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

test('colour is captured rather than suppressed at the source', async (t) => {
  const ps = resolvePowerShell();
  if (!ps || (ps.major ?? 0) < 7) return t.skip('PowerShell 7+ renders no colour to suppress');

  // The runner deliberately asks for ANSI. Turning it off here with PlainText
  // is simpler and was the first fix, but colour cannot be recovered once the
  // source has dropped it — and the panel can render it. Stripping happens at
  // the edges that cannot: the aida_result the model reads (flow.test.js) and
  // the spilled output file.
  const failed = await collect({ bin: ps.bin, command: "Write-Output 'before'; throw 'boom'" });

  assert.ok((failed.out.match(ANSI) ?? []).length > 0, 'error text should still carry colour');
  // The text itself is intact either way — colour must never replace content.
  assert.match(failed.out, /boom/);
  assert.match(stripAnsi(failed.out), /boom/);
});

test('a wide table is not wrapped into a second header block', async (t) => {
  const ps = resolvePowerShell();
  if (!ps) return t.skip('no PowerShell on this machine');

  // Without a console PowerShell assumes 120 columns and folds the trailing
  // columns onto another header — `pageMenuOpened` split into `pageMenuOp` and
  // `ened`, which is far harder to read than a long line, since the panel and
  // the model both soft-wrap anyway.
  const { out } = await collect({
    bin: ps.bin,
    command: "[pscustomobject]@{ locale='zh-CN'; viewport='desktop'; bootStatus='ready';"
      + " displayTheme='instafeel'; instafeelPageCount=18; instafeelCurrentPage='collaborator-pa05';"
      + " pa05Fit='contain'; preservedAfterReturn=2; pageMenuOpened=$true } | Format-Table",
  });

  // Stripped first: the header now carries colour, and an assertion on the raw
  // text would be testing where the escapes happen to fall rather than the
  // wrapping this is about.
  const rows = stripAnsi(out).split('\n').filter((line) => line.trim());
  assert.equal(rows.length, 3, `header, rule and one data row; got ${rows.length}`);
  assert.match(rows[0], /pageMenuOpened/, 'the last column header must be intact');
});

/* ---------- bash ---------- */

/**
 * The behavioural half, for the shell this repository did not used to have.
 *
 * Structural assertions on a descriptor are cheap and prove almost nothing —
 * they are satisfied by the code written to satisfy them. These drive the real
 * runner against a real bash and check what came back, which is the only way to
 * know that the flags, the environment and the process group are right.
 */
const bashOrSkip = (t) => {
  const found = resolveShells();
  if (!found.found.bash) {
    t.skip('no bash on this machine');
    return null;
  }
  return found.get('bash');
};

test('bash output survives the round trip, and the exit code with it', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  const { out, exitCode } = await collect({
    shell: bash,
    bin: bash.bin,
    command: `printf '%s' '${SAMPLE}'; exit 3`,
  });
  assert.equal(out, SAMPLE);
  // Bash does not transcode — it hands the command's bytes to the pipe — so
  // this is really a test that nothing on *our* side mangles them.
  assert.equal(exitCode, 3);
});

test('a multi-byte character split across chunks is not corrupted in bash either', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  // Long enough that the pipe splits it, which is what made this fail at random
  // for PowerShell: a per-chunk toString cuts a 3-byte character in half.
  const { out } = await collect({
    shell: bash,
    bin: bash.bin,
    command: 'for i in $(seq 1 4000); do printf %s "中"; done',
  });
  assert.equal(out.length, 4000);
  assert.equal(out.replaceAll('中', ''), '', 'no replacement characters');
});

test('a bash script runs as the file that was approved, and keeps its exit code', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  const dir = mkdtempSync(join(tmpdir(), 'aida-runner-bash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scriptPath = join(dir, 'call.sh');
  // Written through the real materializer, so the shebang and the absence of a
  // BOM are part of what is under test: a BOM before `#!` is what stops the
  // file being runnable on its own.
  materializeScript(scriptPath, `printf '%s' '${SAMPLE}'\nexit 7\n`, SHELLS.bash);

  const { out, exitCode } = await collect({ shell: bash, bin: bash.bin, command: 'unused', scriptPath });
  assert.equal(out, SAMPLE);
  assert.equal(exitCode, 7);
});

test('bash runs with no profile, so a command does not inherit somebody\'s dotfiles', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  // `--noprofile --norc` is `-NoProfile`: what runs is the command, not the
  // command plus whatever their `.bashrc` does. Measured by asking bash itself
  // rather than by reading the argv we passed — the flag is only interesting
  // because of its effect.
  const { out } = await collect({
    shell: bash,
    bin: bash.bin,
    command: 'shopt -q login_shell && echo login || echo not-login; echo "rc=${BASH_ENV:-unset}"',
  });
  assert.match(out, /not-login/);
});

test('a command that reads stdin fails fast instead of hanging', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  // There is no `-NonInteractive` to pass to bash and none is needed: the
  // runner gives the child no stdin at all, so a read gets EOF immediately.
  // That is the same guarantee arrived at from the other end, and it is the one
  // that stops an unattended run waiting forever on a prompt nobody can answer.
  const started = Date.now();
  const { out } = await collect({
    shell: bash,
    bin: bash.bin,
    command: 'if read -r line; then echo "got:$line"; else echo eof; fi',
    timeoutMs: 10_000,
  });
  assert.match(out, /eof/);
  assert.ok(Date.now() - started < 5_000, 'it returned rather than waiting out the timeout');
});

test('killing a bash job takes its children with it', async (t) => {
  const bash = bashOrSkip(t);
  if (!bash) return;

  // The reason the runner spawns `detached` on POSIX. Without a process group
  // of its own, `kill(-pid)` has nothing to signal and the fallback kills only
  // the shell — leaving the child holding the pipes open, so `close` never
  // fires and the job never settles.
  const dir = mkdtempSync(join(tmpdir(), 'aida-runner-kill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'still-alive');

  const done = new Promise((resolve) => {
    const handle = runCommand({
      shell: bash,
      bin: bash.bin,
      // A grandchild that would write the marker a second from now.
      command: `( sleep 1; printf x > '${marker}' ) & echo started; wait`,
      timeoutMs: 20_000,
    });
    handle.emitter.on('event', (event) => {
      if (event.type === 'stdout' && event.text.includes('started')) handle.kill();
      if (event.type === 'exit') resolve(event);
    });
  });

  const exit = await done;
  assert.equal(exit.killed, true);
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(existsSync(marker), false, 'the grandchild was killed with the group, not left running');
});
