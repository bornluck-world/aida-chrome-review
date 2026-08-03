import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVisiblePowerShellScripts, runCommand } from '../src/shell/runner.js';
import { resolvePowerShell } from '../src/shell/resolve.js';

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
