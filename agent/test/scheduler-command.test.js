import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { STATE } from '../src/shell/jobs.js';
import { sessionWorkdir } from '../src/sessions/workdir.js';
import { claim, unclaim } from '../src/chat/delegate.js';

/**
 * `kind: "command"` (D289, D321): run by the chosen shell in a window, with no
 * model and no approval asked, and written into the conversation as the
 * person's own line with a card that ends on the exit code. `ctx.jobs` is
 * replaced, so no window opens here; the fake records what it was asked.
 */

function fakeJobs({ decision = STATE.RUNNING, exitCode = 0, error = null, output = 'hi\n' } = {}) {
  const created = [];
  const started = [];
  const decided = [];
  const jobs = {
    created,
    started,
    decided,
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
    start(job) { job.state = STATE.RUNNING; started.push(job.id); },
    // The real signature: a job id, then who said what.
    decide(id, { approved, by }) {
      decided.push({ id, approved, by });
      const job = created.find((c) => c.job.id === id)?.job;
      if (approved && job) jobs.start(job);
      return true;
    },
    awaitCommandExit: async () => ({ exitCode, error, released: false, pid: null }),
    output: () => output,
  };
  return jobs;
}

async function commandKit(t, jobsOptions) {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.ctx.jobs = fakeJobs(jobsOptions);
  return { kit, provider, jobs: kit.ctx.jobs };
}

/** The conversation's lines once the command's own line has its ending. */
async function finishedLines(kit) {
  await kit.until(() => kit.ctx.sessions.get(kit.sessionId).messages.some((m) => m.tools?.[0]?.status));
  return kit.ctx.sessions.get(kit.sessionId).messages;
}

test('a command runs in the background, in the conversation directory, and is written as your line with its card (D321, D595)', async (t) => {
  const { kit, provider, jobs } = await commandKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', at: kit.clock.t + 2_500 });
  assert.equal(task.kind, 'command');
  kit.advance(3_000);
  await kit.drain();
  assert.equal(jobs.created.length, 1);
  const { options } = jobs.created[0];
  assert.equal(options.command, 'echo hi');
  assert.equal(options.origin, 'local');
  assert.equal(task.showWindow, false, 'no window unless ticked');
  assert.equal(options.visibleTerminal, false, 'no window');
  assert.equal(options.visiblePowerShell, false, 'not the model\'s PowerShell window either');
  assert.equal(options.untimed, true, 'no time limit: Stop on its card ends it');
  assert.equal(options.cwd, sessionWorkdir(kit.ctx.config, kit.sessionId));
  assert.equal(options.scriptDirectory, options.cwd);
  assert.equal(options.shell, null, 'the default shell when none is picked');
  assert.deepEqual(jobs.started, ['job-1'], 'allowed outright, so started');
  assert.equal(provider.asked.length, 0, 'no model');

  const lines = await finishedLines(kit);
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.deepEqual([line.role, line.content, line.scheduled], ['user', '', task.id]);
  const [run] = line.tools;
  assert.deepEqual([run.jobId, run.command, run.status, run.tone, run.output], ['job-1', 'echo hi', 'Exit 0', 'ok', 'hi\n']);
  assert.match(run.id, /^t-/);
  assert.equal(kit.scheduler.list(kit.sessionId)[0].lastError, null);
});

test('Show window ticked runs it in a window; kept on a change, a duplicate and a fire; only a command has it (D595)', async (t) => {
  const { kit, jobs } = await commandKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', showWindow: true, at: kit.clock.t + 60_500 });
  assert.equal(task.showWindow, true);
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(jobs.created[0].options.visibleTerminal, true, 'in a window');
  assert.equal(jobs.created[0].options.untimed, true);
  // Another change leaves it; a duplicate has it.
  assert.equal(kit.scheduler.update(task.id, { text: 'echo again' }).showWindow, true);
  assert.equal(kit.scheduler.copy(task.id).showWindow, true);
  // Unticked: back to the background.
  assert.equal(kit.scheduler.update(task.id, { showWindow: false }).showWindow, false);
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(jobs.created.at(-1).options.visibleTerminal, false);
  // Only true or false.
  for (const bad of ['yes', 1, null]) {
    assert.throws(() => kit.scheduler.update(task.id, { showWindow: bad }), (err) => err.code === 'invalid_show_window');
  }
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'x', showWindow: 'yes', at: kit.clock.t + 60_500 }), (err) => err.code === 'invalid_show_window');
  // A prompt, or a command made a prompt, has none.
  assert.equal(kit.scheduler.add({ sessionId: kit.sessionId, text: 'hi', showWindow: true, at: kit.clock.t + 60_500 }).showWindow, false);
  kit.scheduler.update(task.id, { showWindow: true });
  assert.equal(kit.scheduler.update(task.id, { kind: 'prompt' }).showWindow, false);
  // And made a command again, it starts unticked: the old tick is not kept under the prompt.
  assert.equal(kit.scheduler.update(task.id, { kind: 'command' }).showWindow, false);
});

test('a picked shell is used; one the machine does not have is refused', async (t) => {
  const { kit, jobs } = await commandKit(t);
  kit.ctx.shells = { found: { bash: { label: 'bash 5.2' }, powershell: { label: 'PowerShell 7' } }, ids: ['bash', 'powershell'], defaultId: 'bash' };
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'Get-Date', shell: 'powershell', at: kit.clock.t + 60_500 });
  assert.equal(task.shell, 'powershell');
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(jobs.created[0].options.shell, 'powershell');
  assert.equal((await finishedLines(kit))[0].tools[0].shell, 'powershell', 'the line keeps it, so Rerun asks for the same shell');
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'x', shell: 'fish', at: kit.clock.t + 60_500 }),
    (err) => err.code === 'unknown_shell' && /Shells here: bash, powershell/.test(err.message));
  assert.deepEqual(kit.scheduler.shells(), { options: [{ id: 'bash', label: 'bash 5.2' }, { id: 'powershell', label: 'PowerShell 7' }], defaultId: 'bash' });
  // A prompt carries no shell, whatever is sent.
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, text: 'hi', shell: 'powershell', at: kit.clock.t + 60_500 });
  assert.equal(prompt.shell, null);
});

test('under approve or the allowlist it is not asked: the task is the yes (D321)', async (t) => {
  const { kit, jobs } = await commandKit(t, { decision: STATE.AWAITING_APPROVAL });
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'rm -rf build', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.deepEqual(jobs.decided, [{ id: 'job-1', approved: true, by: 'task' }], 'decided at once, by the task');
  assert.deepEqual(jobs.started, ['job-1']);
  const row = kit.scheduler.list(kit.sessionId)[0];
  assert.deepEqual([row.approval, row.lastError], [null, null], 'no Allow on the row');
  assert.equal((await finishedLines(kit))[0].tools[0].status, 'Exit 0');
});

test('off in the shell settings, or a window that cannot open, is written on the task; an exit code is not', async (t) => {
  const off = await commandKit(t, { decision: STATE.DENIED });
  const a = off.kit.scheduler.add({ sessionId: off.kit.sessionId, kind: 'command', text: 'x', at: off.kit.clock.t + 60_500 });
  off.kit.scheduler.sendNow(a.id);
  await off.kit.drain();
  assert.match(off.kit.scheduler.list(off.kit.sessionId)[0].lastError, /turned off in the shell settings/);
  assert.equal(off.kit.ctx.sessions.get(off.kit.sessionId).messages.length, 0, 'refused: no line');

  const broken = await commandKit(t, { error: 'no terminal was found to open a window in', output: '' });
  const b = broken.kit.scheduler.add({ sessionId: broken.kit.sessionId, kind: 'command', text: 'x', at: broken.kit.clock.t + 60_500 });
  broken.kit.scheduler.sendNow(b.id);
  await broken.kit.drain();
  assert.match(broken.kit.scheduler.list(broken.kit.sessionId)[0].lastError, /could not run: no terminal was found/);
  const [brokenLine] = await finishedLines(broken.kit);
  assert.match(brokenLine.tools[0].status, /^Not run to the end: no terminal was found/);
  assert.equal(brokenLine.tools[0].tone, 'bad');

  // A command that ran and failed is the command's answer, on its card, not
  // the task's error.
  const nonzero = await commandKit(t, { exitCode: 3, output: 'boom\n' });
  const c = nonzero.kit.scheduler.add({ sessionId: nonzero.kit.sessionId, kind: 'command', text: 'false', at: nonzero.kit.clock.t + 60_500 });
  nonzero.kit.scheduler.sendNow(c.id);
  await nonzero.kit.drain();
  assert.equal(nonzero.kit.scheduler.list(nonzero.kit.sessionId)[0].lastError, null);
  const [run] = (await finishedLines(nonzero.kit))[0].tools;
  assert.deepEqual([run.status, run.tone, run.output], ['Exit 3', 'bad', 'boom\n']);
});

test('a command waits for a busy conversation, as a prompt does, so its line never lands mid-turn (D321)', async (t) => {
  const { kit, jobs } = await commandKit(t);
  // Busy from outside the scheduler: a subagent call, or a typed turn, holds it.
  claim(kit.ctx, kit.sessionId);
  const cmd = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo side', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(cmd.id);
  kit.scheduler.tick();
  await new Promise((r) => setTimeout(r, 20));
  kit.scheduler.tick();
  assert.equal(jobs.created.length, 0, 'not run while the conversation is held');
  assert.equal(kit.scheduler.list(kit.sessionId)[0].state, 'queued');
  unclaim(kit.ctx, kit.sessionId);
  kit.scheduler.tick();
  await kit.drain();
  assert.equal(jobs.created.length, 1, 'then runs');
  assert.equal((await finishedLines(kit)).length, 1);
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

test('a command the model switched on runs as the model\'s, and only while the shell mode still lets it (D479)', async (t) => {
  const { kit, jobs } = await commandKit(t);
  let verdict = { decision: 'allow', mode: 'auto', reason: 'auto_mode' };
  const asked = [];
  kit.ctx.policy = { decide: (command, origin) => { asked.push({ command, origin }); return verdict; } };
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', when: 'every', cron: '* * * * *', armedBy: { by: 'model', origin: 'hosted' } });
  assert.deepEqual(task.armedBy, { by: 'model', origin: 'hosted' });
  kit.advance(61_000);
  await kit.drain();
  assert.equal(jobs.created.length, 1);
  assert.equal(jobs.created[0].options.origin, 'hosted', 'the model\'s command, audited as one');
  assert.deepEqual(asked[0], { command: 'echo hi', origin: 'hosted' });

  // The mode tightened since: not run, no window, and said why.
  verdict = { decision: 'ask', mode: 'approve', reason: 'approve_mode' };
  kit.advance(60_000);
  await kit.drain();
  assert.equal(jobs.created.length, 1, 'nothing created');
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError, /the shell mode for its commands \(approve\) would ask before running it\. Turn it on yourself/);

  // Send now is the person's own yes: run as theirs.
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(jobs.created.length, 2);
  assert.equal(jobs.created[1].options.origin, 'local');

  // A job the policy still holds for approval is refused, never approved by the task.
  verdict = { decision: 'allow', mode: 'auto', reason: 'auto_mode' };
  const held = await commandKit(t, { decision: STATE.AWAITING_APPROVAL });
  held.kit.ctx.policy = { decide: () => verdict };
  held.kit.scheduler.add({ sessionId: held.kit.sessionId, kind: 'command', text: 'echo hi', at: held.kit.clock.t + 2_500, armedBy: { by: 'model', origin: 'hosted' } });
  held.kit.advance(3_000);
  await held.kit.drain();
  assert.deepEqual(held.jobs.decided.map((d) => [d.approved, d.by]), [[false, 'task']]);
});
