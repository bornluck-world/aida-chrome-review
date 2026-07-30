import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { flowScriptPath, materializePowerShellScript } from '../src/shell/scripts.js';
import { createJobs } from '../src/shell/jobs.js';

test('Flow script paths stay in the configured directory and sanitize call ids', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-flow-scripts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = flowScriptPath(
    directory,
    'call:with/windows?characters',
    '12345678-abcd-ef00-1122-334455667788',
    new Date('2026-07-30T12:34:56Z'),
  );

  assert.equal(
    basename(path),
    '20260730123456-call_with_windows_characters-12345678abcd.ps1',
  );
  assert.equal(path.startsWith(directory), true);
});

test('materialized Flow scripts preserve the exact command after a UTF-8 BOM', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-flow-script-write-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'nested', 'call.ps1');
  const command = 'Write-Output "héllo"\r\nexit 7';

  materializePowerShellScript(path, command);

  const content = readFileSync(path, 'utf8');
  assert.equal(content.charCodeAt(0), 0xFEFF);
  assert.equal(content.slice(1), command);
});

test('a Flow job writes its script only when execution starts', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-flow-job-script-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const audit = { requested() {}, finished() {} };
  const jobs = createJobs({
    config: {
      workingDir: directory,
      visiblePowerShell: false,
      commandTimeoutMs: 1_000,
      maxOutputBytes: 4_096,
    },
    policy: {
      decide: () => ({ decision: 'allow', mode: 'auto', reason: 'test' }),
    },
    audit,
    powershell: { bin: 'aida-powershell-binary-that-does-not-exist' },
  });
  const job = jobs.create({
    command: 'Write-Output persisted',
    origin: 'web',
    mode: 'auto',
    scriptDirectory: directory,
    scriptName: 'persist-call',
  });

  assert.equal(existsSync(job.scriptPath), false);
  jobs.start(job);
  assert.equal(existsSync(job.scriptPath), true);
  assert.equal(job.scriptCreated, true);
  assert.equal(readFileSync(job.scriptPath, 'utf8').slice(1), 'Write-Output persisted');
  await jobs.awaitExit(job);
});
