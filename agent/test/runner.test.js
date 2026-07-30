import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisiblePowerShellScripts } from '../src/shell/runner.js';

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

test('visible PowerShell executes a materialized Flow script with -File', () => {
  const scripts = createVisiblePowerShellScripts({
    bin: 'powershell.exe',
    command: 'must not be encoded',
    cwd: 'C:\\AIDA',
    outputPath: 'C:\\Temp\\output.txt',
    resultPath: 'C:\\Temp\\result.txt',
    scriptPath: "C:\\AIDA\\aida-temp-script\\call's-script.ps1",
  });
  const visible = decode(scripts.visible);

  assert.match(visible, /'-File'/);
  assert.match(visible, /call''s-script\.ps1/);
  assert.doesNotMatch(visible, /must not be encoded/);
});
