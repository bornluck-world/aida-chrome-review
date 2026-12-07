import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJobs } from '../src/shell/jobs.js';
import { fakeShells } from './helpers.js';

/**
 * D595: a scheduled command runs in the background unless its task says
 * Show window, and has no time limit there, as it had none in a window: Stop
 * on its card ends it. Every other command keeps the limit.
 */

const skip = { skip: process.platform === 'win32' ? 'bash here stands for a POSIX shell' : false };

function registry(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aida-untimed-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return createJobs({
    config: { workingDir: directory, visiblePowerShell: false, commandTimeoutMs: 1_000, maxOutputBytes: 4_096 },
    policy: { decide: () => ({ decision: 'allow', mode: 'auto', reason: 'test' }) },
    audit: { requested() {}, finished() {} },
    shells: fakeShells(['bash'], '/bin/bash'),
  });
}

test('untimed: past the time limit it runs on, to its own end', skip, async (t) => {
  const jobs = registry(t);
  const job = jobs.create({ command: 'sleep 1.6; echo done', untimed: true });
  assert.equal(job.untimed, true);
  jobs.start(job);
  const done = await jobs.awaitCommandExit(job);
  assert.equal(done.timedOut, false);
  assert.equal(done.exitCode, 0);
});

test('without it the time limit still stops a command', skip, async (t) => {
  const jobs = registry(t);
  const job = jobs.create({ command: 'sleep 5' });
  assert.equal(job.untimed, false);
  jobs.start(job);
  const done = await jobs.awaitCommandExit(job);
  assert.equal(done.timedOut, true);
});
