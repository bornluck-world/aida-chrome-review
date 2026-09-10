import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { statSync } from 'node:fs';
import {
  commandScriptName, flowScriptPath, materializePowerShellScript, materializeScript,
} from '../src/shell/scripts.js';
import { createJobs } from '../src/shell/jobs.js';
import { SHELLS } from '../src/shell/shells.js';
import { fakeShells } from './helpers.js';

test('Flow script paths stay in the configured directory and sanitize call ids', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-flow-scripts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  // Built from local parts, deliberately: the name is written on the local
  // clock, so a UTC literal here would assert a different string in every
  // timezone the repository is checked out in.
  const path = flowScriptPath(
    directory,
    'call:with/windows?characters',
    '12345678-abcd-ef00-1122-334455667788',
    new Date(2026, 6, 30, 12, 34, 56),
  );

  assert.equal(
    basename(path),
    '20260730-123456-call_with_windows_characters-12345678.ps1',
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
    shells: fakeShells(['powershell'], 'aida-powershell-binary-that-does-not-exist'),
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


test('a bash script gets a shebang, no BOM, and an executable mode', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-bash-script-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'call.sh');

  materializeScript(path, 'echo "héllo"\nexit 7', SHELLS.bash);
  const content = readFileSync(path, 'utf8');

  // A BOM before `#!` means the kernel never sees a shebang, and the file stops
  // being runnable on its own — which is the whole reason these are kept.
  assert.notEqual(content.charCodeAt(0), 0xFEFF);
  assert.match(content, /^#!\/usr\/bin\/env bash\n/);
  assert.match(content, /echo "héllo"/);
  // Executable, so the file the user is invited to inspect is one they can run.
  //
  // Where an execute bit exists. Windows has none — it decides by extension and
  // runs a `.sh` through the interpreter named on the command line — and
  // `chmodSync` there only toggles the read-only attribute, so the file lands
  // at `0o666` and asserting `0o755` fails on a machine where nothing is wrong.
  // Skipped rather than loosened to `& 0o111`, which would pass vacuously on
  // every platform ([D191](../../SUMMARIZE.md#d191)).
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o755);
});

test('a script that brings its own shebang is not given a second one', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-bash-shebang-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'own.sh');

  materializeScript(path, '#!/bin/sh\necho hi', SHELLS.bash);
  const content = readFileSync(path, 'utf8');

  // Two shebangs means the second one is a comment and the interpreter is not
  // the one the model asked for. A model that writes `#!/bin/sh` deliberately
  // has said something, and prepending over it would silently overrule it.
  assert.equal(content, '#!/bin/sh\necho hi');
  assert.equal(content.match(/#!/g).length, 1);
});

test('the extension names the shell, because a filename is a claim about contents', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-ext-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const at = new Date('2026-07-30T12:34:56Z');

  assert.match(basename(flowScriptPath(directory, 'c', 'j', at, SHELLS.bash)), /\.sh$/);
  assert.match(basename(flowScriptPath(directory, 'c', 'j', at, SHELLS.powershell)), /\.ps1$/);
  // The default is PowerShell, so a caller written before there were two shells
  // keeps writing the file it always wrote.
  assert.match(basename(flowScriptPath(directory, 'c', 'j', at)), /\.ps1$/);
});

test('a job on a machine with no shell fails before it writes anything', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aida-noshell-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const jobs = createJobs({
    config: { workingDir: directory, visiblePowerShell: false, commandTimeoutMs: 1_000, maxOutputBytes: 4_096 },
    policy: { decide: () => ({ decision: 'allow', mode: 'auto', reason: 'test' }) },
    audit: { requested() {}, finished() {} },
    shells: { found: {}, ids: [], defaultId: null, get: () => null, list: () => [] },
  });

  const job = jobs.create({ command: 'echo hi', origin: 'web', mode: 'auto', scriptDirectory: directory, scriptName: 'x' });
  jobs.start(job);

  assert.equal(job.state, 'failed');
  // The stable code to branch on; `error` is that plus the prose a model reads.
  assert.equal(job.errorCode, 'shell_not_found');
  assert.match(job.error, /no supported shell/);
  // The order matters: a file materialized for a shell that is not there is a
  // script on disk for a call that never ran, which reads as a call that did.
  assert.equal(job.scriptCreated, false);
  assert.equal(existsSync(job.scriptPath), false);
});

test('a job naming a shell the machine does not have says which one', (t) => {
  const jobs = createJobs({
    config: { visiblePowerShell: false, commandTimeoutMs: 1_000, maxOutputBytes: 4_096 },
    policy: { decide: () => ({ decision: 'allow', mode: 'auto', reason: 'test' }) },
    audit: { requested() {}, finished() {} },
    shells: fakeShells(['bash']),
  });

  const job = jobs.create({ command: 'Get-Date', shell: 'powershell', origin: 'local', mode: 'auto' });
  jobs.start(job);

  // A stable code to branch on, and prose that names the shell that was asked
  // for rather than reporting that some unspecified shell is missing. Silently
  // substituting bash would run a PowerShell command through it and report a
  // shell error as a command error.
  assert.equal(job.errorCode, 'shell_not_found');
  assert.match(job.error, /powershell is not installed/);
});

test('a chat command is named after its round and its purpose', () => {
  // Chat has no call id to use as Flow does, so the stem fell back to the job
  // id — which is also the suffix. The name was 84 characters carrying one
  // UUID twice and nothing about the command. `purpose` is already required
  // reading, since the approval card shows it.
  assert.equal(
    commandScriptName({ round: 2, purpose: "Get today's date from the machine." }),
    'r02-get-todays-date-from-machine',
  );
  // Apostrophes are removed rather than split on, or `today's` grows a word
  // that is one letter of punctuation.
  assert.ok(!commandScriptName({ round: 1, purpose: "today's" }).includes('-s'));
  // Sorted by round, so a directory reads as the sequence of the turn.
  assert.match(commandScriptName({ round: 9, purpose: 'x list' }), /^r09-/);
  assert.match(commandScriptName({ round: 11, purpose: 'x list' }), /^r11-/);
  // A round with nothing said about it is still a round.
  assert.equal(commandScriptName({ round: 3 }), 'r03');
  // And nothing at all leaves the caller its own fallback rather than a name
  // that is a prefix with nothing after it.
  assert.equal(commandScriptName({}), null);
  assert.equal(commandScriptName({ purpose: '  ' }), null);
});

test('a script is stamped on the clock the reader is using', () => {
  // `toISOString()` is UTC: a command run at 05:27 named itself 2126 the
  // previous day, a date and eight hours off from the stamp the panel puts
  // beside the same turn. A filename is read by a person.
  const local = new Date(2026, 11, 31, 23, 59, 59);
  const name = basename(flowScriptPath(join('C:', 'x'), 'call', 'jobjobjob', local));
  assert.match(name, /^20261231-235959-/);
});
