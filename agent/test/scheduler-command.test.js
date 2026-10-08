import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { STATE } from '../src/shell/jobs.js';
import { sessionWorkdir } from '../src/sessions/workdir.js';
import { claim, unclaim } from '../src/chat/delegate.js';

/**
 * `kind: "command"` (D289): run by the chosen shell in a window, under the
 * shell approval settings, with no model and nothing written to the
 * conversation. `ctx.jobs` is replaced, so no window opens here; the fake
 * records what it was asked and plays the decision the test sets.
 */

function fakeJobs({ decision = STATE.RUNNING, exitCode = 0, error = null } = {}) {
  const created = [];
  const started = [];
  let answer = null;
  const jobs = {
    created,
    started,
    create(options) {
      const job = {
        id: `job-${created.length + 1}`,
        state: decision,
        reason: decision === STATE.DENIED ? 'execution_disabled' : null,
        error: decision === STATE.FAILED ? 'shell_not_found' : null,
        shellId: options.shell ?? 'bash',
        shellLabel: options.shell === 'powershell' ? 'PowerShell 7' : 'bash 5.2',
        buffer: [],
        events: new EventEmitter(),
      };
      created.push({ options, job });
      return job;
    },
    start(job) { started.push(job.id); },
    awaitDecision(job) {
      return new Promise((resolve) => {
        answer = (approved, by = 'user') => {
          job.buffer.push({ type: approved ? 'approved' : 'denied', by });
          if (approved) jobs.start(job);
          resolve(approved);
        };
      });
    },
    decide(approved, by) { answer?.(approved, by); },
    awaitCommandExit: async () => ({ exitCode, error }),
  };
  return jobs;
}

async function commandKit(t, jobsOptions) {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.ctx.jobs = fakeJobs(jobsOptions);
  // Recorded, never a real caffeinate: a test must not hold the screen on.
  const held = new Map();
  kit.ctx.awake = { held, hold: (who, level) => { held.set(who, level); }, release: (who) => { held.delete(who); } };
  return { kit, provider, jobs: kit.ctx.jobs, held };
}

test('a command runs in a window, in the conversation directory, as the user would run it; no model, no transcript', async (t) => {
  const { kit, provider, jobs } = await commandKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', at: kit.clock.t + 2_500 });
  assert.equal(task.kind, 'command');
  kit.advance(3_000);
  await kit.drain();
  assert.equal(jobs.created.length, 1);
  const { options } = jobs.created[0];
  assert.equal(options.command, 'echo hi');
  assert.equal(options.origin, 'local', "the user's own shell setting decides");
  assert.equal(options.visibleTerminal, true, 'in a window');
  assert.equal(options.cwd, sessionWorkdir(kit.ctx.config, kit.sessionId));
  assert.equal(options.scriptDirectory, options.cwd);
  assert.equal(options.shell, null, 'the default shell when none is picked');
  assert.deepEqual(jobs.started, ['job-1'], 'allowed outright, so started');
  assert.equal(provider.asked.length, 0, 'no model');
  assert.equal(kit.ctx.sessions.get(kit.sessionId).messages.length, 0, 'nothing written to the conversation');
  assert.equal(kit.scheduler.list(kit.sessionId)[0].lastError, null);
});

test('a picked shell is used; one the machine does not have is refused', async (t) => {
  const { kit, jobs } = await commandKit(t);
  kit.ctx.shells = { found: { bash: { label: 'bash 5.2' }, powershell: { label: 'PowerShell 7' } }, ids: ['bash', 'powershell'], defaultId: 'bash' };
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'Get-Date', shell: 'powershell', at: kit.clock.t + 60_500 });
  assert.equal(task.shell, 'powershell');
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(jobs.created[0].options.shell, 'powershell');
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'x', shell: 'fish', at: kit.clock.t + 60_500 }),
    (err) => err.code === 'unknown_shell' && /Shells here: bash, powershell/.test(err.message));
  assert.deepEqual(kit.scheduler.shells(), { options: [{ id: 'bash', label: 'bash 5.2' }, { id: 'powershell', label: 'PowerShell 7' }], defaultId: 'bash' });
  // A prompt carries no shell, whatever is sent.
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, text: 'hi', shell: 'powershell', at: kit.clock.t + 60_500 });
  assert.equal(prompt.shell, null);
});

test('under approve, the row carries the job to Allow; allowed, it runs', async (t) => {
  const { kit, jobs } = await commandKit(t, { decision: STATE.AWAITING_APPROVAL });
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'rm -rf build', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.until(() => kit.scheduler.list(kit.sessionId)[0].approval);
  const waiting = kit.scheduler.list(kit.sessionId)[0];
  assert.deepEqual(waiting.approval, { jobId: 'job-1', command: 'rm -rf build', shell: 'bash', shellLabel: 'bash 5.2' });
  assert.equal(waiting.state, 'running');
  assert.deepEqual(jobs.started, [], 'nothing runs before the answer');
  jobs.decide(true);
  await kit.drain();
  assert.deepEqual(jobs.started, ['job-1']);
  const after = kit.scheduler.list(kit.sessionId)[0];
  assert.deepEqual([after.approval, after.lastError], [null, null]);
});

test('the screen stays on while the Allow waits, and not after (D302)', async (t) => {
  const { kit, jobs, held } = await commandKit(t, { decision: STATE.AWAITING_APPROVAL });
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'ls', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.until(() => kit.scheduler.list(kit.sessionId)[0].approval);
  assert.deepEqual([...held.values()], ['display']);
  assert.match([...held.keys()][0], new RegExp(`^task:${task.id}:job-1$`));
  jobs.decide(false);
  await kit.drain();
  assert.equal(held.size, 0, 'given back once answered, either way');
});

test('denied, or unanswered in time, it does not run, and the chip says which', async (t) => {
  const { kit, jobs } = await commandKit(t, { decision: STATE.AWAITING_APPROVAL });
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'x', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.until(() => kit.scheduler.list(kit.sessionId)[0].approval);
  jobs.decide(false);
  await kit.drain();
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError, /approval was denied/);

  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.until(() => kit.scheduler.list(kit.sessionId)[0].approval);
  jobs.decide(false, 'timeout');
  await kit.drain();
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError, /nobody answered/);
  assert.deepEqual(jobs.started, []);
});

test('off in the shell settings, or a window that cannot open, is written on the task; an exit code is not', async (t) => {
  const off = await commandKit(t, { decision: STATE.DENIED });
  const a = off.kit.scheduler.add({ sessionId: off.kit.sessionId, kind: 'command', text: 'x', at: off.kit.clock.t + 60_500 });
  off.kit.scheduler.sendNow(a.id);
  await off.kit.drain();
  assert.match(off.kit.scheduler.list(off.kit.sessionId)[0].lastError, /turned off in the shell settings/);

  // A window that could not open is written down; how the command ends is not
  // known — fire and forget — so an exit code is never an error here.
  const broken = await commandKit(t, { error: 'no terminal was found to open a window in' });
  const b = broken.kit.scheduler.add({ sessionId: broken.kit.sessionId, kind: 'command', text: 'x', at: broken.kit.clock.t + 60_500 });
  broken.kit.scheduler.sendNow(b.id);
  await broken.kit.drain();
  assert.match(broken.kit.scheduler.list(broken.kit.sessionId)[0].lastError, /could not run: no terminal was found/);

  const nonzero = await commandKit(t, { exitCode: 3 });
  const c = nonzero.kit.scheduler.add({ sessionId: nonzero.kit.sessionId, kind: 'command', text: 'false', at: nonzero.kit.clock.t + 60_500 });
  nonzero.kit.scheduler.sendNow(c.id);
  await nonzero.kit.drain();
  assert.equal(nonzero.kit.scheduler.list(nonzero.kit.sessionId)[0].lastError, null);
});

test('a command does not wait for a busy conversation: it never touches the transcript', async (t) => {
  const { kit, jobs } = await commandKit(t);
  // Busy from outside the scheduler: a subagent call, or a typed turn, holds it.
  claim(kit.ctx, kit.sessionId);
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, text: 'waits', at: kit.clock.t + 60_500 });
  const cmd = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo side', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(cmd.id);
  kit.scheduler.tick();
  await kit.until(() => jobs.created.length === 1);
  kit.scheduler.sendNow(prompt.id);
  kit.scheduler.tick();
  await new Promise((r) => setTimeout(r, 20));
  kit.scheduler.tick();
  assert.equal(kit.scheduler.list(kit.sessionId).find((x) => x.id === prompt.id).state, 'queued', 'a prompt still waits');
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(kit.replies().length, 1, 'then sends');
});

test('a command can be switched to a prompt and back, and copies keep the kind and the shell', async (t) => {
  const { kit } = await commandKit(t);
  kit.ctx.shells = { found: { bash: { label: 'bash' }, powershell: { label: 'PowerShell' } }, ids: ['bash', 'powershell'], defaultId: 'bash' };
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'ls', shell: 'powershell', when: 'every', cron: '0 9 * * 1-5' });
  const copy = kit.scheduler.copy(task.id);
  assert.deepEqual([copy.kind, copy.text, copy.shell, copy.when, copy.cron], ['command', 'ls', 'powershell', 'every', '0 9 * * 1-5']);
  const prompt = kit.scheduler.update(task.id, { kind: 'prompt' });
  assert.deepEqual([prompt.kind, prompt.shell], ['prompt', null], 'a prompt has no shell');
  assert.throws(() => kit.scheduler.update(task.id, { kind: 'script' }), (err) => err.code === 'invalid_kind');
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: '  ', at: kit.clock.t + 60_500 }),
    (err) => err.code === 'empty_command');
});
