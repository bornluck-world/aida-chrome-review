import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { createFlow, FLOW_STATE } from '../src/flow/flow.js';
import { fakeShells } from './helpers.js';

/**
 * Flow's fixtures are Windows ones — `C:\AIDA`, PowerShell commands, a visible
 * console — so the shell they describe is PowerShell, whatever machine the
 * suite is running on. Described rather than probed for the reason `fakeShells`
 * exists: a Flow test is about the loop, and it should pass identically on a
 * box with no PowerShell installed.
 */
const FLOW_SHELLS = fakeShells(['powershell']);

/**
 * The fixture's script root, and the same `join` the product uses.
 *
 * Written as a literal `C:\AIDA\...` until it was run on a Mac, where
 * `flowWorkdir` joins with `/` and the assertion compared a Windows separator
 * against a POSIX one. The path in the fixture is still a Windows one — nothing
 * touches the filesystem here, and keeping it is the point: a Flow run's
 * directory is derived, not parsed, so it must survive a root in either shape.
 */
const SCRIPT_ROOT = join('C:\\AIDA', 'aida-temp-script');
const workdir = (name) => join(SCRIPT_ROOT, name);

const waitFor = async (predicate, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for flow state');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function fakeTransport() {
  const calls = [];
  const polls = [];
  const hooks = { onPoll: null };
  return {
    calls,
    polls,
    hooks,
    async call(method, params, options) {
      calls.push({ method, params, options });
      if (method === 'webchat.bind') {
        return {
          tabId: 41,
          conversationId: 'conversation-1',
          before: { count: 1, text: 'old' },
        };
      }
      if (method === 'webchat.submit') {
        return {
          before: { count: 1, text: 'old' },
          conversationId: 'conversation-1',
        };
      }
      if (method === 'power.keepAwake') return { level: params?.level ?? null };
      if (method === 'webchat.poll') {
        const next = polls.shift() ?? {
          started: false,
          generating: false,
          text: '',
          before: params.before,
          conversationId: 'conversation-1',
        };
        // Lets a test act while a poll is in flight — the window a pause
        // actually arrives in, and the one the loop used to be blind to.
        hooks.onPoll?.(next);
        return next;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
}

function controlledJobs() {
  let resolveExit;
  const jobs = new Map();
  const created = [];
  return {
    created,
    create(options) {
      const { command, origin, mode } = options;
      created.push(options);
      const job = {
        id: `job-${created.length}`,
        command,
        origin,
        mode,
        state: 'running',
        exitCode: null,
        truncated: false,
        killed: false,
        events: new EventEmitter(),
        scriptPath: options.scriptDirectory
          ? `${options.scriptDirectory}\\${options.scriptName}.ps1`
          : null,
        scriptCreated: Boolean(options.scriptDirectory),
      };
      jobs.set(job.id, job);
      return job;
    },
    start() {},
    // Models the visible-window job: the *command* finishes first, and the
    // console lives on at its close prompt until `closeWindow()`.
    awaitCommandExit(job) {
      return new Promise((resolve) => {
        resolveExit = () => {
          job.commandExitCode = 0;
          job.commandFinishedAt = Date.now();
          job.awaitingWindowClose = true;
          resolve(job);
        };
      });
    },
    awaitExit(job) {
      return new Promise((resolve) => {
        resolveExit = () => {
          job.state = 'done';
          job.exitCode = 0;
          resolve(job);
        };
      });
    },
    finish() {
      resolveExit();
    },
    closeWindow(id) {
      const job = jobs.get(id);
      if (!job) return;
      job.awaitingWindowClose = false;
      job.state = 'done';
      job.exitCode = job.commandExitCode;
    },
    output: () => 'from powershell\n',
    get: (id) => jobs.get(id),
    kill(id) {
      const job = jobs.get(id);
      if (!job) return false;
      job.killed = true;
      return true;
    },
    pauseApproval: () => true,
    resumeApproval: () => true,
    awaitDecision: () => Promise.resolve(true),
  };
}

test('pause lets PowerShell finish, buffers the result, and Resume sends it', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: 'main' });

  const call = [
    '```aida_call',
    '{"id":"call-1","command":"Write-Output hello","purpose":"test"}',
    '```',
  ].join('\n');
  transport.polls.push(
    {
      started: true,
      generating: false,
      text: call,
      before: { count: 2, text: call },
      conversationId: 'conversation-1',
    },
    {
      started: true,
      generating: false,
      text: call,
      before: { count: 2, text: call },
      conversationId: 'conversation-1',
    },
  );

  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  // Per conversation, not one folder for all of Flow: two runs writing
  // `output.csv` used to overwrite each other with no clue but a nonsensical
  // result ([D98](../../SUMMARIZE.md#d98)).
  assert.equal(jobs.created[0].scriptDirectory, workdir('flow-chatgpt-conversation-1'));
  assert.equal(jobs.created[0].scriptName, 'call-1');
  flow.pause(run.id);
  assert.equal(run.state, FLOW_STATE.PAUSING);

  jobs.finish();
  await waitFor(() => run.state === FLOW_STATE.PAUSED && run.pendingResult);
  assert.equal(
    transport.calls.filter((entry) => entry.method === 'webchat.submit').length,
    1,
    'the setup prompt is the only submit before Resume',
  );

  await flow.resume(run.id);
  await waitFor(() =>
    transport.calls.filter((entry) => entry.method === 'webchat.submit').length === 2);
  const resultSubmit = transport.calls.filter((entry) => entry.method === 'webchat.submit')[1];
  assert.match(resultSubmit.params.prompt, /```aida_result/);
  assert.match(resultSubmit.params.prompt, /from powershell/);
  assert.equal(resultSubmit.params.focus, true);
  assert.equal(resultSubmit.options.instance, 'main');

  flow.stop(run.id);
  assert.equal(run.state, FLOW_STATE.STOPPED);
});

test('a finished command reports at once; its window stays open and blocks nothing', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: 'main' });

  const callFor = (id) => [
    '```aida_call',
    `{"id":"${id}","command":"Write-Output hello","purpose":"test"}`,
    '```',
  ].join('\n');
  const pollWith = (text) => ({
    started: true,
    generating: false,
    text,
    before: { count: 2, text },
    conversationId: 'conversation-1',
  });
  const submits = () => transport.calls.filter((entry) => entry.method === 'webchat.submit').length;

  transport.polls.push(pollWith(callFor('call-1')), pollWith(callFor('call-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);

  // The command exits. The console window is still on the desktop waiting to
  // be dismissed, and nothing below closes it.
  jobs.finish();
  await waitFor(() => submits() === 2);

  const first = jobs.get('job-1');
  assert.equal(first.awaitingWindowClose, true, 'the window is still open');
  assert.equal(first.state, 'running', 'the job has not ended - only its command has');
  const resultSubmit = transport.calls.filter((entry) => entry.method === 'webchat.submit')[1];
  assert.match(resultSubmit.params.prompt, /"status":"ok"/);
  assert.match(resultSubmit.params.prompt, /"exitCode":0/);

  // And the next call runs while that window is still sitting there.
  transport.polls.push(pollWith(callFor('call-2')), pollWith(callFor('call-2')));
  await waitFor(() => jobs.created.length === 2);
  assert.equal(jobs.created[1].scriptName, 'call-2');
  assert.equal(
    jobs.get('job-1').awaitingWindowClose,
    true,
    'the first window is still open while the second command runs',
  );

  flow.stop(run.id);
});

test('a pause between calls holds, and no PowerShell is spawned', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: 'main' });

  const callFor = (id) => [
    '```aida_call',
    `{"id":"${id}","command":"Write-Output hello","purpose":"test"}`,
    '```',
  ].join('\n');

  // The pause lands while a poll carrying a call is in flight. That is the
  // real sequence, and the one the loop could not see: it checked for a pause
  // only at the top of the iteration, then spent seconds awaiting the poll.
  // transition() then dragged the run out of PAUSED on its way to
  // CALL_DETECTED, so the guard below it never fired and PowerShell ran.
  // Pause on the *settling* poll — the tick the loop is about to consume the
  // message on. Pausing a tick earlier is caught by the check at the top of
  // the iteration and would prove nothing.
  let seen = 0;
  let pauseOnPoll = true;
  transport.hooks.onPoll = (next) => {
    if (!next.started || !pauseOnPoll) return;
    seen += 1;
    if (seen === 2) flow.pause(run.id);
  };
  const first = callFor('call-1');
  const pollWith = (text) => ({
    started: true,
    generating: false,
    text,
    before: { count: 2, text },
    conversationId: 'conversation-1',
  });
  transport.polls.push(pollWith(first), pollWith(first));

  await waitFor(() => transport.polls.length === 0);
  await new Promise((resolve) => setTimeout(resolve, 80)); // many poll intervals

  assert.equal(jobs.created.length, 0, 'a paused flow must not spawn PowerShell');
  assert.equal(run.state, FLOW_STATE.PAUSED, 'the pause must survive the poll that carried the call');
  assert.equal(
    transport.calls.filter((entry) => entry.method === 'webchat.submit').length,
    1,
    'nothing is sent back to ChatGPT while paused',
  );
  assert.equal(
    flow.snapshot(run).pendingCall,
    true,
    'the call is held for resume rather than dropped — ChatGPT will not send it again',
  );

  // Resume replays the held call. No further polls are pushed on purpose: the
  // call must come back from the run, not from re-reading the page.
  pauseOnPoll = false;
  await flow.resume(run.id);
  await waitFor(() => jobs.created.length === 1);
  assert.equal(jobs.created[0].scriptName, 'call-1');

  flow.stop(run.id);
  assert.equal(run.state, FLOW_STATE.STOPPED);
});

test('execution mode can be changed while paused, and applies on resume', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });
  assert.equal(run.mode, 'auto');

  flow.pause(run.id);
  await waitFor(() => run.state === FLOW_STATE.PAUSED);

  // Tightening mid-run is the case that matters: you paused because a call
  // looked wrong, and the useful next move is "carry on, but ask me first".
  await flow.resume(run.id, { mode: 'approve' });
  assert.equal(run.mode, 'approve');
  assert.ok(
    run.history.some((e) => e.type === 'mode_changed' && e.from === 'auto' && e.to === 'approve'),
    'the change is recorded, not silent',
  );

  // The new mode reaches the job, so the next call is gated.
  const call = [
    '```aida_call',
    '{"id":"call-1","command":"Write-Output hello","purpose":"test"}',
    '```',
  ].join('\n');
  const poll = {
    started: true, generating: false, text: call,
    before: { count: 2, text: call }, conversationId: 'conversation-1',
  };
  transport.polls.push(poll, poll);
  await waitFor(() => jobs.created.length === 1);
  assert.equal(jobs.created[0].mode, 'approve', 'the job is created under the new mode');

  flow.stop(run.id);
});

test('the PowerShell window setting can be changed while paused', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: '19222c', visiblePowerShell: true });
  assert.equal(run.visiblePowerShell, true);

  flow.pause(run.id);
  await waitFor(() => run.state === FLOW_STATE.PAUSED);

  // Rejected before it can be applied, and while the run is still paused —
  // resume() no-ops on a running run, so a later check would prove nothing.
  await assert.rejects(
    () => flow.resume(run.id, { visiblePowerShell: 'yes' }),
    (err) => err.code === 'invalid_visible_powershell',
  );
  assert.equal(run.visiblePowerShell, true, 'the rejected value is not applied');
  assert.equal(run.state, FLOW_STATE.PAUSED, 'and the run stays paused');

  await flow.resume(run.id, { visiblePowerShell: false });
  assert.equal(run.visiblePowerShell, false);
  assert.ok(
    run.history.some((e) => e.type === 'window_changed' && e.from === true && e.to === false),
    'the change is recorded, not silent',
  );

  const call = [
    '```aida_call',
    '{"id":"call-1","command":"Write-Output hello","purpose":"test"}',
    '```',
  ].join('\n');
  const poll = {
    started: true, generating: false, text: call,
    before: { count: 2, text: call }, conversationId: 'conversation-1',
  };
  transport.polls.push(poll, poll);
  await waitFor(() => jobs.created.length === 1);
  assert.equal(jobs.created[0].visiblePowerShell, false, 'the next job runs hidden');

  flow.stop(run.id);
});

test('a Flow call runs inside its script directory, not the repository root', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: SCRIPT_ROOT,
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
  });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  const call = [
    '```aida_call',
    '{"id":"call-1","command":"Set-Content out.txt hello","purpose":"test"}',
    '```',
  ].join('\n');
  const poll = {
    started: true, generating: false, text: call,
    before: { count: 2, text: call }, conversationId: 'conversation-1',
  };
  transport.polls.push(poll, poll);
  await waitFor(() => jobs.created.length === 1);

  // The setup prompt promises the model that a relative path lands in the
  // script directory. That is only true if the job actually runs there — and
  // the directory is this conversation's, not one shared by every run.
  assert.equal(jobs.created[0].cwd, workdir('flow-chatgpt-conversation-1'));

  flow.stop(run.id);
});

test('a paused run cannot use resume to escape the configured ceiling', async () => {
  const transport = fakeTransport();
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    // Ceiling is approve: the Flow UI may go stricter, never looser.
    config: { shellMode: 'approve', webShellMode: 'approve', flow: { pollIntervalMs: 5, quietMs: 1 } },
  });
  const run = await flow.start({ mode: 'approve', instance: '19222c' });
  flow.pause(run.id);
  await waitFor(() => run.state === FLOW_STATE.PAUSED);

  await assert.rejects(
    () => flow.resume(run.id, { mode: 'auto' }),
    (err) => err.code === 'flow_mode_not_allowed',
  );
  assert.equal(run.mode, 'approve', 'the rejected mode is not partially applied');
  assert.equal(run.state, FLOW_STATE.PAUSED, 'and the run stays paused');

  flow.stop(run.id);
});

test('a closed bound conversation pauses instead of failing the flow', async () => {
  const transport = fakeTransport();
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: 'c1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') {
      return { before: { count: 0, text: '' }, conversationId: 'c1' };
    }
    if (method === 'webchat.poll') {
      throw Object.assign(new Error('tab closed'), { code: 'tab_closed' });
    }
    throw new Error(method);
  };
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'approve',
      webShellMode: 'approve',
      flow: { pollIntervalMs: 5 },
    },
  });
  const run = await flow.start({ mode: 'approve' });
  await waitFor(() => run.state === FLOW_STATE.PAUSED);
  assert.equal(run.pauseReason, 'conversation_unavailable');
  assert.equal(run.error.code, 'tab_closed');
  flow.stop(run.id);
});

test('resume hands the extension the binding to steer back to', async () => {
  const transport = fakeTransport();
  let polls = 0;
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: 'c1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') {
      return { before: { count: 0, text: '' }, conversationId: 'c1' };
    }
    if (method === 'webchat.poll') {
      // Fail once so the run parks on conversation_unavailable, then behave,
      // so resume is exercised rather than immediately re-pausing.
      if (++polls === 1) throw Object.assign(new Error('gone'), { code: 'not_chatgpt_tab' });
      return { conversationId: 'c1', started: false, text: '' };
    }
    throw new Error(method);
  };
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'approve', webShellMode: 'approve', flow: { pollIntervalMs: 5 } },
  });

  const run = await flow.start({ mode: 'approve' });
  await waitFor(() => run.state === FLOW_STATE.PAUSED);
  await flow.resume(run.id);

  // Without these the extension can only look at whatever tab happens to be
  // active, which is what made the user reopen the conversation by hand.
  const rebind = transport.calls.filter((c) => c.method === 'webchat.bind').at(-1);
  assert.equal(rebind.params.tabId, 5);
  assert.equal(rebind.params.conversationId, 'c1');
  assert.equal(rebind.params.requireConversation, true);
  // The call now navigates and waits for a page load, so it cannot share the
  // 20s budget of a plain read.
  assert.ok(rebind.options.timeoutMs > 20_000, 'the rebind allows for a navigation');

  flow.stop(run.id);
});

test('Flow refuses a ChatGPT tab without a conversation id', async () => {
  const transport = fakeTransport();
  transport.call = async (method) => {
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: null, before: { count: 0, text: '' } };
    }
    throw new Error(`unexpected ${method}`);
  };
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'approve', webShellMode: 'approve' },
  });
  await assert.rejects(flow.start({ mode: 'approve' }), { code: 'conversation_required' });
  assert.deepEqual(flow.list(), []);
});

/**
 * Capture the agent's own log lines while still letting the test runner write.
 * Swallowing stdout entirely would take the TAP output with it.
 */
function captureLog() {
  const lines = [];
  const original = { out: process.stdout.write, err: process.stderr.write };
  const tap = (stream, chunk) => {
    const text = typeof chunk === 'string' ? chunk : chunk?.toString?.() ?? '';
    for (const line of text.split('\n')) {
      if (line.startsWith('{') && line.includes('flow_wire')) lines.push(JSON.parse(line));
    }
  };
  process.stdout.write = function write(chunk, ...rest) {
    tap(this, chunk);
    return original.out.call(process.stdout, chunk, ...rest);
  };
  process.stderr.write = function write(chunk, ...rest) {
    tap(this, chunk);
    return original.err.call(process.stderr, chunk, ...rest);
  };
  return {
    lines,
    restore() {
      process.stdout.write = original.out;
      process.stderr.write = original.err;
    },
  };
}

test('the wire log records both directions and drops unchanged polls', async (t) => {
  const transport = fakeTransport();
  // Three identical quiet polls, then one that has something to say.
  transport.polls.push(
    { started: false, generating: false, text: '', conversationId: 'conversation-1' },
    { started: false, generating: false, text: '', conversationId: 'conversation-1' },
    { started: false, generating: false, text: '', conversationId: 'conversation-1' },
    { started: true, generating: true, text: 'thinking', conversationId: 'conversation-1' },
  );

  const captured = captureLog();
  t.after(() => captured.restore());

  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'approve', webShellMode: 'approve', flow: { pollIntervalMs: 5 } },
  });
  const run = await flow.start({ mode: 'approve', instance: '19222c' });
  await waitFor(() => transport.calls.filter((c) => c.method === 'webchat.poll').length >= 4);
  flow.stop(run.id);
  captured.restore();

  // Scoped to this run's id. An earlier test's loop can still be draining a
  // poll when this one starts capturing, and counting its lines here would make
  // the poll-suppression assertion fail for a reason that has nothing to do
  // with suppression.
  const wire = captured.lines.filter((l) => l.msg === 'flow_wire' && l.run === run.id);

  // Both halves of the setup submit, so a run that dies mid-handshake can be
  // told apart from one whose prompt never left.
  const submitOut = wire.find((l) => l.method === 'webchat.submit' && l.dir === 'out');
  const submitIn = wire.find((l) => l.method === 'webchat.submit' && l.dir === 'in');
  assert.ok(submitOut, 'the outbound submit is logged');
  assert.ok(submitOut.chars > 0, 'with the size of what was sent, not its text');
  assert.ok(submitIn?.ok, 'and its reply');
  assert.equal(submitOut.run, run.id, 'tagged with the run, to match the extension log');
  assert.equal(submitOut.instance, '19222c');

  // The reason a wire log is bearable at a 1.5s poll: repeats are dropped.
  //
  // Asserted as a property rather than an exact count. The run keeps polling
  // until it is stopped, and every genuine *change* of shape is meant to log —
  // so a fixed ceiling here is a race against how many polls got in, which is
  // what made this test fail about one run in three.
  const pollCalls = transport.calls.filter((c) => c.method === 'webchat.poll').length;
  const pollLines = wire.filter((l) => l.method === 'webchat.poll');
  assert.ok(pollCalls >= 4, `the run must actually have polled, got ${pollCalls}`);
  assert.ok(
    pollLines.length < pollCalls,
    `identical polls must not each get a line: ${pollLines.length} lines for ${pollCalls} polls`,
  );
  assert.ok(
    pollLines.some((l) => l.generating === true),
    'but a poll that changes state must be logged',
  );

  // The actual invariant: no two *consecutive* logged polls describe the same
  // shape. A shape recurring later is a real transition and must be logged —
  // the run goes quiet again once the scripted polls run out — so counting all
  // lines of one shape is not the test, and asserting on it fails about a third
  // of the time for a reason that has nothing to do with suppression.
  const shape = (l) => `${l.started}/${l.generating}/${l.chars ?? 0}`;
  for (let i = 1; i < pollLines.length; i += 1) {
    assert.notEqual(
      shape(pollLines[i]),
      shape(pollLines[i - 1]),
      `two consecutive poll lines say the same thing: ${shape(pollLines[i])}`,
    );
  }

  // Nothing may carry the prompt or the reply itself.
  for (const line of wire) {
    assert.equal(line.prompt, undefined);
    assert.equal(line.text, undefined);
  }
});

/** Drive a run to the point where `text` has been consumed as an assistant reply. */
function pollWith(text) {
  return {
    started: true,
    generating: false,
    text,
    before: { count: 2, text },
    conversationId: 'conversation-1',
  };
}

const callBlock = (id, command = 'Get-ChildItem -Recurse') =>
  ['```aida_call', `{"id":"${id}","command":"${command}","purpose":"test"}`, '```'].join('\n');

const partRequest = (id, part) =>
  ['```aida_call', `{"id":"${id}","part":${part}}`, '```'].join('\n');

/**
 * A transport whose composer has a size limit, like a real one.
 *
 * Parting is no longer pre-emptive — a result is offered to the conversation
 * whole first, and only parted once the site actually refuses it. So a fake
 * that accepts everything can no longer reach the part chain at all, and a test
 * that wants to exercise paging has to model the thing that causes it.
 */
function refusingTransport(limit) {
  const transport = fakeTransport();
  const inner = transport.call;
  transport.call = async (method, params, options) => {
    // Results only. The setup prompt is nearly 5,000 characters and goes out
    // before any of this matters — refusing it would fail the start instead of
    // exercising the ladder.
    const isResult = method === 'webchat.submit' && params.prompt?.includes('aida_result');
    if (isResult && params.prompt.length > limit && !params.attachment) {
      transport.calls.push({ method, params, options });
      throw Object.assign(new Error('too long'), {
        code: 'send_rejected',
        chars: params.prompt.length,
      });
    }
    return inner(method, params, options);
  };
  return transport;
}

function partsFlow({ output, transport = fakeTransport(), maxChars = 100 } = {}) {
  const jobs = controlledJobs();
  jobs.output = () => output;
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flow: { pollIntervalMs: 5, quietMs: 1, resultMaxChars: maxChars },
    },
  });
  return { flow, jobs, transport };
}

const submits = (transport) =>
  transport.calls.filter((c) => c.method === 'webchat.submit').map((c) => c.params.prompt);

test('an oversized result is sent one part at a time, pulled by the model', async () => {
  // 3,500 characters at 1,000 per part = 4 parts. The folder-tree case in
  // miniature, sized so the whole result is over the composer's limit while a
  // single part is under it — which is the situation paging exists for.
  const output = 'T'.repeat(3_500);
  const transport = refusingTransport(2_000);
  const { flow, jobs } = partsFlow({ output, transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();

  // Only part 1 goes out. The rest wait to be asked for — that is the whole
  // point of pulling rather than pushing.
  await waitFor(() => submits(transport).some((p) => /part 1 of 4/i.test(p)));
  const first = submits(transport).find((p) => /part 1 of 4/i.test(p));
  assert.match(first, /NOT the whole output/);
  assert.equal(run.pendingParts.parts.length, 4);
  const settled = submits(transport).length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(submits(transport).length, settled, 'nothing is pushed unasked');

  // The model asks for part 2, then 3, then 4.
  for (const part of [2, 3, 4]) {
    transport.polls.push(pollWith(partRequest('tree-1', part)), pollWith(partRequest('tree-1', part)));
    await waitFor(() => submits(transport).some((p) => new RegExp(`part ${part} of 4`, 'i').test(p)));
  }

  // The last part closes the chain, so a later request cannot re-send it.
  assert.ok(submits(transport).some((p) => /final part/i.test(p)));
  assert.equal(run.pendingParts, null);

  flow.stop(run.id);
});

test('a part request for a chain that is gone is answered, not ignored', async () => {
  // Silence here is the failure the whole feature exists to remove: a model
  // that asks and hears nothing waits forever.
  const { flow, transport } = partsFlow({ output: 'small' });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(partRequest('never-ran', 2)), pollWith(partRequest('never-ran', 2)));
  await waitFor(() => submits(transport).length === 2);

  assert.match(submits(transport)[1], /"error":"unknown_part"/);
  assert.match(submits(transport)[1], /No parted result is waiting/);
  flow.stop(run.id);
});

/**
 * A transport whose composer refuses the first `busyTimes` submits.
 *
 * Models the failure this exists for: a page reporting itself busy when it is
 * not, usually a Stop control the site left mounted on a finished reply.
 */
function busyTransport(busyTimes) {
  const transport = fakeTransport();
  const inner = transport.call;
  let refused = 0;
  transport.reloads = 0;
  transport.call = async (method, params, options) => {
    if (method === 'webchat.reload') {
      transport.reloads += 1;
      return { ok: true, generating: false };
    }
    if (method === 'webchat.submit' && refused < busyTimes) {
      refused += 1;
      throw Object.assign(new Error('ChatGPT is still generating.'), { code: 'busy' });
    }
    return inner(method, params, options);
  };
  return transport;
}

test('a page that reports itself busy is reloaded once, and the run continues', async () => {
  // Retrying a submit is normally forbidden — one that already landed would
  // double-send. `busy` is the exception, and only because it is raised by a
  // pre-flight check: pageProbe and stillWriting both run before anything is
  // typed, so there is no message to duplicate.
  const transport = busyTransport(1);
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'auto', webShellMode: 'auto', flow: { pollIntervalMs: 5, quietMs: 1 } },
  });

  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  assert.equal(transport.reloads, 1, 'reloaded once');
  assert.equal(run.state, FLOW_STATE.WAITING_REPLY, 'and the run carried on');
  assert.ok(
    run.history.some((h) => h.type === 'busy_reload'),
    'the reload is in the history rather than being invisible',
  );
  flow.stop(run.id);
});

test('a page still busy after the reload fails by a different name', async () => {
  // Two failures mean different things: the first is usually a stuck control,
  // the second means the page really is working — or is broken in a way a
  // reload does not fix. Reporting both as `busy` would hide that.
  const transport = busyTransport(2);
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'auto', webShellMode: 'auto', flow: { pollIntervalMs: 5, quietMs: 1 } },
  });

  await assert.rejects(
    () => flow.start({ mode: 'auto', instance: '19222c' }),
    (err) => err.code === 'busy_after_reload',
  );
  assert.equal(transport.reloads, 1, 'reloaded once, not in a loop');
});

test('the plan survives a call that does not carry one', async () => {
  // A one-off command in the middle of a plan is legitimate, and the setup
  // prompt allows it. Reading the plan off `lastCall` would blank the panel
  // every time that happened, so the run holds it instead — an omitted list
  // means "no change", not "the plan is over".
  const { flow, jobs, transport } = partsFlow({ output: 'ok' });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  const withPlan = [
    '```aida_call',
    '{"id":"plan-1","command":"Get-Date","purpose":"p","toDoList":['
      + '{"task":"first","isDone":true},{"task":"second","isDone":false}]}',
    '```',
  ].join('\n');
  transport.polls.push(pollWith(withPlan), pollWith(withPlan));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => flow.snapshot(run).toDoList?.length === 2);

  // The next call carries no toDoList at all.
  transport.polls.push(pollWith(callBlock('bare-1')), pollWith(callBlock('bare-1')));
  await waitFor(() => run.lastCall?.id === 'bare-1');

  assert.deepEqual(flow.snapshot(run).toDoList, [
    { task: 'first', isDone: true },
    { task: 'second', isDone: false },
  ], 'the plan is still on screen after a call that omitted it');
  assert.equal(run.lastCall.toDoList, null, 'and the call itself carried none');
  flow.stop(run.id);
});

test('a new command drops the parts of the previous result', async () => {
  const transport = refusingTransport(2_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => run.pendingParts?.parts.length === 4);

  // The model moved on. Holding the old chain would let a later part request
  // re-send stale output as if it belonged to the new call.
  transport.polls.push(pollWith(callBlock('other-1')), pollWith(callBlock('other-1')));
  await waitFor(() => run.currentCall?.id === 'other-1');
  assert.equal(run.pendingParts, null);

  flow.stop(run.id);
});

test('a refused result is retried smaller, then sent without output — never hung', async () => {
  const transport = fakeTransport();
  const rejections = { count: 0 };
  const inner = transport.call.bind(transport);
  transport.call = async function call(method, params, options) {
    if (method === 'webchat.submit' && params.prompt.includes('aida_result')) {
      // Refuse the first two result messages, whatever size they are: the
      // composer's real limit is not something we can read.
      if (rejections.count++ < 2) {
        this.calls.push({ method, params, options });
        throw Object.assign(new Error('refused'), { code: 'send_rejected', chars: params.prompt.length });
      }
    }
    return inner(method, params, options);
  };

  const { flow, jobs } = partsFlow({ output: 'T'.repeat(350), transport });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });
  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();

  await waitFor(() => run.state === FLOW_STATE.WAITING_REPLY && run.lastResult);

  // Three rungs: the whole result, then part 1 of the chain, then the
  // no-output notice. The middle rung used to be the same result at half the
  // part size — dropped, because a file covers the case it was guessing at and
  // a shrinking loop against an unknown ceiling is a lot of turns to spend
  // learning the same thing twice. The run carries on rather than failing or
  // hanging, which is the property that matters here.
  assert.equal(rejections.count, 3);
  assert.notEqual(run.state, FLOW_STATE.FAILED);
  const last = submits(transport).at(-1);
  assert.match(last, /"error":"output_undeliverable"/);
  assert.match(last, /"outputChars":350/);
  assert.ok(run.history.some((e) => e.type === 'send_rejected'), 'the refusal is recorded');

  flow.stop(run.id);
});

/** A refusing transport whose bound site says it can take a file. */
function attachingTransport(limit) {
  const transport = refusingTransport(limit);
  const inner = transport.call;
  transport.call = async (method, params, options) => {
    const result = await inner(method, params, options);
    return method === 'webchat.bind' ? { ...result, label: 'ChatGPT', canAttach: true } : result;
  };
  return transport;
}

const attachmentsIn = (transport) =>
  transport.calls.filter((c) => c.method === 'webchat.submit' && c.params.attachment)
    .map((c) => c.params.attachment);

test('a result the conversation refuses is attached as a file, not paged', async () => {
  // The whole reason this rung exists. At 8,000 characters a 256KB output is 33
  // parts, so 33 messages from AIDA and 32 replies asking for the next one, all
  // inside the conversation the actual task is trying to use. One file replaces
  // the lot.
  const transport = attachingTransport(2_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => attachmentsIn(transport).length === 1);

  const [file] = attachmentsIn(transport);
  assert.equal(file.name, 'tree-1.txt');
  assert.equal(file.text.length, 3_500, 'the file carries the whole output, not a slice');

  // No chain, and the model is told plainly where the output is. A preview of
  // the output stays in the message so the reply is readable on its own.
  assert.equal(run.pendingParts, null, 'a file means there is nothing to page');
  const sent = submits(transport).at(-1);
  assert.match(sent, /ATTACHED to this one as tree-1\.txt/);
  assert.match(sent, /"outputChars":3500/);
  assert.match(sent, /Nothing was lost and nothing was truncated/);

  flow.stop(run.id);
});

test('an attachment the site will not take falls back to the part chain', async () => {
  // The fallback is the whole reason attaching is allowed to be attempted at
  // all. Losing the output because an upload failed would be a worse failure
  // than the chain this replaced.
  const transport = attachingTransport(2_000);
  const inner = transport.call;
  transport.call = async (method, params, options) => {
    if (method === 'webchat.submit' && params.attachment) {
      transport.calls.push({ method, params, options });
      throw Object.assign(new Error('nope'), { code: 'attach_failed', detail: 'attach_timeout' });
    }
    return inner(method, params, options);
  };
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => submits(transport).some((p) => /part 1 of 4/i.test(p)));

  assert.equal(run.pendingParts?.parts.length, 4, 'the chain is there to fall back to');
  assert.ok(
    run.history.some((e) => e.type === 'attach_failed' && e.reason === 'attach_timeout'),
    'and the reason is on the record rather than swallowed',
  );
  flow.stop(run.id);
});

test('a run with the option off pages instead of attaching', async () => {
  const transport = attachingTransport(2_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c', resultAsFile: false });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => submits(transport).some((p) => /part 1 of 4/i.test(p)));

  assert.deepEqual(attachmentsIn(transport), [], 'the switch is the switch');
  flow.stop(run.id);
});

test('a site that cannot take a file pages, whatever the option says', async () => {
  // DeepSeek and Gemini. The adapter answers this, not the setting — a second
  // list in the agent would be a second thing to forget to update.
  const transport = refusingTransport(2_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c', resultAsFile: true });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => submits(transport).some((p) => /part 1 of 4/i.test(p)));

  assert.equal(run.canAttach, false);
  assert.deepEqual(attachmentsIn(transport), []);
  flow.stop(run.id);
});

test('resultAsFile must be a boolean, like every other run switch', async () => {
  const { flow } = partsFlow({ output: 'ok' });
  await assert.rejects(
    flow.start({ mode: 'auto', instance: '19222c', resultAsFile: 'yes' }),
    (err) => err.code === 'invalid_result_as_file',
  );
});

test('a result that fits is sent whole, and never parted for the sake of it', async () => {
  // The change that removed the chains: parting used to happen at
  // `resultMaxChars` whether or not the conversation would have taken the whole
  // thing, and the composer's real limit is far larger than that guess.
  const transport = attachingTransport(100_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => run.state === FLOW_STATE.WAITING_REPLY && run.lastResult);

  const sent = submits(transport).at(-1);
  assert.doesNotMatch(sent, /part 1 of/i, 'nothing was parted');
  assert.match(sent, /T{3500}/, 'the whole output went in one message');
  assert.deepEqual(attachmentsIn(transport), [], 'and no file was needed');
  assert.equal(run.pendingParts, null);
  flow.stop(run.id);
});

test('a stray part request does not destroy the chain being pulled', async () => {
  // Rejection notices travel the same delivery path as results. Clearing the
  // chain there would let one confused message throw away output the model is
  // still legitimately paging through.
  const transport = refusingTransport(2_000);
  const { flow, jobs } = partsFlow({ output: 'T'.repeat(3_500), transport, maxChars: 1_000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('tree-1')), pollWith(callBlock('tree-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => run.pendingParts?.parts.length === 4);

  // A typo'd id, mid-chain.
  transport.polls.push(pollWith(partRequest('tree-l', 2)), pollWith(partRequest('tree-l', 2)));
  await waitFor(() => submits(transport).some((p) => p.includes('unknown_part')));
  assert.equal(run.pendingParts?.callId, 'tree-1', 'the real chain survives');

  // And it still serves the part that was actually asked for.
  transport.polls.push(pollWith(partRequest('tree-1', 2)), pollWith(partRequest('tree-1', 2)));
  await waitFor(() => submits(transport).some((p) => /part 2 of 4/i.test(p)));

  flow.stop(run.id);
});

test('the last request stays on screen after its result is delivered', async () => {
  const { flow, jobs, transport } = partsFlow({ output: 'done' });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('keep-1')), pollWith(callBlock('keep-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => run.state === FLOW_STATE.WAITING_REPLY);

  // currentCall is cleared on delivery — that is what blanked the card at
  // exactly the moment its output arrived, when you most want to read the two
  // together.
  assert.equal(run.currentCall, null);
  assert.equal(run.lastCall.id, 'keep-1');
  assert.equal(flow.snapshot(run).lastCall.id, 'keep-1', 'and it survives into the snapshot');

  flow.stop(run.id);
});

test('the event count keeps climbing past the retained history window', async () => {
  const transport = fakeTransport();
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    // A tiny window, so the trim happens after a handful of events rather than
    // a hundred.
    config: { shellMode: 'auto', webShellMode: 'auto', flow: { pollIntervalMs: 5, quietMs: 1, maxHistory: 3 } },
  });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  // Ordinary assistant replies each record one event.
  for (let i = 0; i < 6; i += 1) {
    transport.polls.push(pollWith(`just talking ${i}`), pollWith(`just talking ${i}`));
  }
  await waitFor(() => run.historyCount >= 7);

  const snap = flow.snapshot(run);
  // The retained list is capped — that part is intended.
  assert.equal(snap.history.length, 3);
  // The count is not. It pinned at the cap before, which froze the panel's
  // "N events" *and* its auto-scroll, since both watched the same number.
  assert.ok(snap.historyCount > snap.history.length, 'the total must outgrow the window');
  assert.equal(snap.historyCount, run.historyCount);

  flow.stop(run.id);
});

test('the model receives stripped output while the panel keeps the colour', async () => {
  const ESC = String.fromCharCode(27);
  const coloured = `${ESC}[32;1mMode  Name${ESC}[0m\n${ESC}[31;1mException: boom${ESC}[0m`;
  const { flow, jobs, transport } = partsFlow({ output: coloured, maxChars: 8000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('colour-1')), pollWith(callBlock('colour-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => submits(transport).length === 2);

  // Escapes are noise the model has to read around, and they eat into the
  // per-message budget for nothing.
  const sent = submits(transport)[1];
  assert.doesNotMatch(sent, new RegExp(ESC), 'no escape may reach ChatGPT');
  assert.match(sent, /Mode  Name/);
  assert.match(sent, /Exception: boom/);

  // The panel renders colour, so the run keeps the raw text for it.
  assert.ok(run.lastResult.output.includes(ESC), 'the panel still has its colour');

  flow.stop(run.id);
});

/**
 * Build a run whose polls fail on demand.
 *
 * `fail` returns a code to throw, or null to answer normally. Everything else
 * behaves, so the test is only ever exercising the read path.
 */
function flakyPollFlow({ fail, transientGraceMs }) {
  const transport = fakeTransport();
  let polls = 0;
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: 'c1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') {
      return { before: { count: 0, text: '' }, conversationId: 'c1' };
    }
    if (method === 'webchat.poll') {
      const code = fail(++polls);
      if (code) throw Object.assign(new Error('the browser is not answering'), { code });
      return { conversationId: 'c1', started: false, text: '' };
    }
    throw new Error(method);
  };
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'approve',
      webShellMode: 'approve',
      flow: { pollIntervalMs: 5, transientGraceMs },
    },
  });
  return { flow, transport };
}

const ofType = (run, type) => run.history.filter((entry) => entry.type === type);

test('a browser that stops answering for a moment is sat through, not parked', async () => {
  // The shape of an MV3 worker restart, which is the ordinary case on a long
  // run: the bridge is gone for a few seconds and comes back by itself. Parking
  // there means an unattended run stops for the rest of the night over a blip
  // that fixed itself in three seconds.
  const { flow } = flakyPollFlow({
    fail: (n) => (n <= 3 ? 'browser_not_connected' : null),
    transientGraceMs: 5_000,
  });
  const run = await flow.start({ mode: 'approve' });
  await waitFor(() => ofType(run, 'poll_recovered').length === 1);

  assert.equal(run.state, FLOW_STATE.WAITING_REPLY);
  assert.equal(run.pauseReason, null, 'a blip must not park the run');
  assert.equal(run.error, null);

  // One row per outage, not one per failing poll: `browser_not_connected`
  // fails instantly, so a minute of it is dozens of attempts and dozens of
  // identical rows would bury the run's real events.
  const degraded = ofType(run, 'poll_degraded');
  assert.equal(degraded.length, 1);
  assert.equal(degraded[0].code, 'browser_not_connected');

  flow.stop(run.id);
});

test('a browser that never comes back parks the run — it does not fail it', async () => {
  // The far end of the same window. Pausing is recoverable and keeps the
  // binding; failing is terminal, and the run would be unresumable over a tab
  // the user can fix in two seconds.
  const { flow } = flakyPollFlow({ fail: () => 'page_unreachable', transientGraceMs: 20 });
  const run = await flow.start({ mode: 'approve' });
  await waitFor(() => run.state === FLOW_STATE.PAUSED);

  assert.notEqual(run.state, FLOW_STATE.FAILED);
  assert.equal(run.pauseReason, 'conversation_unavailable');
  assert.equal(run.error.code, 'page_unreachable');
  // The pause names the outage, not just the last symptom of it.
  assert.match(run.error.message, /still failing after \d+ polls over \d+s/);

  // Resume must start a fresh window. Carried over, an exhausted one would
  // re-park on the very first poll and the retry it was resumed to make would
  // never happen — a second degraded row is what proves the counter reset.
  await flow.resume(run.id);
  await waitFor(() => ofType(run, 'poll_degraded').length === 2);

  flow.stop(run.id);
});

test('a failed submit parks at once — a send is never retried behind the user', async () => {
  // The boundary that makes the retry above safe. A poll is a read; a submit is
  // not, and repeating one that may already have landed puts the message in the
  // conversation twice (PLAN §16, "Peer receives the same prompt twice"). So
  // the grace window must not reach this path.
  const transport = fakeTransport();
  let sends = 0;
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: 'conversation-1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') {
      // The setup prompt lands; the result of the first call does not.
      if (++sends === 1) return { before: { count: 0, text: '' }, conversationId: 'conversation-1' };
      throw Object.assign(new Error('the browser did not respond in time'), { code: 'browser_timeout' });
    }
    if (method === 'webchat.poll') {
      return this.polls.shift() ?? {
        started: false,
        generating: false,
        text: '',
        conversationId: 'conversation-1',
      };
    }
    throw new Error(method);
  };
  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      // Generous on purpose: even with a full minute of grace available, the
      // submit must not take any of it.
      flow: { pollIntervalMs: 5, quietMs: 1, transientGraceMs: 60_000 },
    },
  });

  const run = await flow.start({ mode: 'auto', instance: '19222c' });
  transport.polls.push(pollWith(callBlock('send-1')), pollWith(callBlock('send-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();

  await waitFor(() => run.state === FLOW_STATE.PAUSED);
  assert.equal(run.pauseReason, 'conversation_unavailable');
  assert.equal(run.error.code, 'browser_timeout');
  assert.equal(sends, 2, 'the refused send must not be repeated');
  // Still buffered, so Resume delivers it once the browser is back.
  assert.ok(run.pendingResult, 'the result is kept for the resume');
  assert.equal(ofType(run, 'poll_degraded').length, 0, 'the grace window is for polls only');

  flow.stop(run.id);
});

test('a command stopped at the time limit is reported as a timeout, not a failure', async () => {
  // End to end from the job to the message: the model must be told the clock
  // ran out, or it debugs a script that was never wrong.
  const { flow, jobs, transport } = partsFlow({ output: 'Restoring packages...', maxChars: 8000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('build-1')), pollWith(callBlock('build-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);

  const job = jobs.created.length && jobs.get('job-1');
  job.timedOut = true;
  job.timeoutMs = 300_000;
  job.commandExitCode = 1;
  jobs.finish();

  await waitFor(() => submits(transport).length === 2);
  const sent = submits(transport)[1];
  assert.match(sent, /"error":"timeout"/, 'the payload names it');
  assert.match(sent, /"timeoutMs":300000/);
  assert.match(sent, /did NOT finish/, 'and so does the prose');
  assert.match(sent, /Do not re-send the same command/);

  // The panel reads this row rather than the exit code, for the same reason.
  const finished = run.history.find((entry) => entry.type === 'job_finished');
  assert.equal(finished.timedOut, true);

  flow.stop(run.id);
});

test('the clock restarts on a real state change and not on a repeated one', async () => {
  // Flow has no turn timeout on purpose, so "how long has this been like this"
  // is the only thing separating a run waiting on the user from a run that
  // broke. It has to measure the state it names.
  const { flow, jobs, transport } = partsFlow({ output: 'done' });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  const waiting = run.stateSince;
  assert.ok(waiting, 'a run knows when it entered its state');
  await new Promise((r) => setTimeout(r, 25));

  transport.polls.push(pollWith(callBlock('clock-1')), pollWith(callBlock('clock-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  assert.ok(run.stateSince > waiting, 'entering a new state restarts it');

  // PAUSING → PAUSED is reached from more than one caller, and several paths
  // re-assert the state they are already in. Restarting the clock there would
  // show an hour-old wait as two seconds old.
  jobs.finish();
  await waitFor(() => run.state === FLOW_STATE.WAITING_REPLY);
  const idle = run.stateSince;
  await new Promise((r) => setTimeout(r, 25));
  transport.polls.push(pollWith('just prose, no call'), pollWith('just prose, no call'));
  await waitFor(() => run.history.some((e) => e.type === 'assistant_message'));
  assert.equal(run.stateSince, idle, 'staying put must not look like arriving');

  assert.equal(flow.snapshot(run).stateSince, run.stateSince, 'and the panel is told');
  flow.stop(run.id);
});

/** A poll frame that looks like a finished-rendering assistant message. */
const settledPoll = (text) => ({
  started: true,
  generating: false,
  text,
  before: { count: 2, text },
  conversationId: 'conversation-1',
});

// The real shape: a long command whose JSON has not closed yet because the page
// is still writing it. Call 137 was 20,660 characters of valid command refused
// as "cut off" for exactly this reason.
const HALF_CALL = 'aida_call\n{"id":"big-1","command":"Set-Content page.html \'<div>aaaa';
const WHOLE_CALL = 'aida_call\n{"id":"big-1","command":"Set-Content page.html x","purpose":"write"}';

test('a call still being written is waited out, not refused as truncated', async () => {
  const { flow, transport } = partsFlow({ output: 'ok', maxChars: 8000 });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });

  // Six polls of the same half-written payload. Under the ordinary 1.2s window
  // this settles on the second one and answers "your reply hit its own length
  // limit" about a command that was still arriving.
  for (let i = 0; i < 6; i += 1) transport.polls.push(settledPoll(HALF_CALL));
  await waitFor(() => run.history.some((e) => e.type === 'call_incomplete'));
  await waitFor(() => transport.polls.length === 0);

  assert.equal(submits(transport).length, 1, 'only the setup prompt — nothing was refused');
  assert.equal(
    run.history.filter((e) => e.type === 'call_incomplete').length, 1,
    'held once per candidate, not once per poll',
  );
  assert.equal(run.history.filter((e) => e.type === 'protocol_error').length, 0);

  // The rest arrives and the call runs as if nothing had happened.
  transport.polls.push(settledPoll(WHOLE_CALL), settledPoll(WHOLE_CALL));
  await waitFor(() => run.currentCall?.id === 'big-1');
  assert.equal(run.state, FLOW_STATE.RUNNING);

  flow.stop(run.id);
});

test('a refusal re-reads the message before it buries it', async () => {
  // Sending a refusal re-baselines the run past everything on screen, so a
  // message that grew after being settled becomes unreachable — valid, present
  // in the transcript, and permanently behind the baseline. That is how call
  // 137 disappeared: refused, then buried by its own refusal.
  const transport = fakeTransport();
  let polls = 0;
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 5, conversationId: 'conversation-1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') {
      return { before: { count: 0, text: '' }, conversationId: 'conversation-1' };
    }
    if (method === 'webchat.poll') {
      // Settle on the half-written payload, then finish writing it before the
      // refusal can go out.
      polls += 1;
      return settledPoll(polls <= 2 ? HALF_CALL : WHOLE_CALL);
    }
    throw new Error(method);
  };

  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      // Deliberately impatient, to force the settle this guards against.
      flow: { pollIntervalMs: 5, quietMs: 1, incompleteQuietMs: 1 },
    },
  });

  const run = await flow.start({ mode: 'auto', instance: '19222c' });
  await waitFor(() => run.currentCall?.id === 'big-1');

  assert.equal(jobs.created.length, 1, 'the completed call runs');
  assert.equal(jobs.created[0].command, 'Set-Content page.html x');
  assert.ok(run.history.some((e) => e.type === 'reread'), 'and says it looked again');
  // The refusal must never have been sent: only the setup prompt went out.
  assert.equal(submits(transport).length, 1);
  assert.equal(run.history.filter((e) => e.type === 'protocol_error').length, 0);

  flow.stop(run.id);
});

const powerCalls = (transport) =>
  transport.calls.filter((c) => c.method === 'power.keepAwake').map((c) => c.params.level);

test('a run holds the machine awake and lets go when it ends', async () => {
  // Scoped to the run, never to the agent: a localhost service that may sit
  // idle for days is no reason for a machine to refuse to sleep.
  const { flow, transport } = partsFlow({ output: 'ok' });
  const run = await flow.start({ mode: 'auto', instance: '19222c', keepAwake: true });
  await waitFor(() => powerCalls(transport).length === 1);

  // `system` only. `display` would keep the screen lit as well, and whether
  // Chrome throttles a hidden tab enough to break a turn is not yet measured.
  assert.deepEqual(powerCalls(transport), ['system']);
  assert.equal(flow.snapshot(run).keepAwake, true);
  assert.ok(run.history.some((e) => e.type === 'keep_awake'));

  flow.stop(run.id);
  await waitFor(() => powerCalls(transport).length === 2);
  assert.deepEqual(powerCalls(transport), ['system', null], 'stopping lets the machine sleep');
});

test('a run that did not ask never touches the machine', async () => {
  const { flow, transport } = partsFlow({ output: 'ok' });
  const run = await flow.start({ mode: 'auto', instance: '19222c' });
  await new Promise((r) => setTimeout(r, 40));

  assert.deepEqual(powerCalls(transport), [], 'off unless asked for');
  flow.stop(run.id);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(powerCalls(transport), []);
});

test('a browser that will not hold the machine awake does not fail the run', async () => {
  // The worst case is that the machine sleeps, which is what happens today
  // anyway. Failing a working run over it would be trading a real outcome for
  // a hypothetical one.
  const transport = fakeTransport();
  const inner = transport.call.bind(transport);
  transport.call = async function call(method, params, options) {
    if (method === 'power.keepAwake') {
      this.calls.push({ method, params, options });
      throw Object.assign(new Error('no power permission'), { code: 'power_unavailable' });
    }
    return inner(method, params, options);
  };

  const jobs = controlledJobs();
  const flow = createFlow({
    transport,
    jobs,
    shells: FLOW_SHELLS,
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flow: { pollIntervalMs: 5, quietMs: 1, keepAwakeRefreshMs: 10 },
    },
  });

  const run = await flow.start({ mode: 'auto', instance: '19222c', keepAwake: true });
  await waitFor(() => run.history.some((e) => e.type === 'keep_awake_unavailable'));

  // The run carries on doing its actual job.
  transport.polls.push(pollWith(callBlock('awake-1')), pollWith(callBlock('awake-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  assert.notEqual(run.state, FLOW_STATE.FAILED);

  // And it stops asking. Retrying every minute for the length of a run would
  // bury the log to no purpose — the browser said no once.
  const asked = powerCalls(transport).length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(powerCalls(transport).length, asked, 'a refusal is not retried forever');

  flow.stop(run.id);
});

test('keepAwake must be a boolean, like every other run switch', async () => {
  const { flow } = partsFlow({ output: 'ok' });
  await assert.rejects(
    flow.start({ mode: 'auto', instance: '19222c', keepAwake: 'yes' }),
    (err) => err.code === 'invalid_keep_awake',
  );
});

const sitesUsed = (transport) =>
  [...new Set(transport.calls.filter((c) => c.params?.site).map((c) => c.params.site))];

test('every wire call carries the run own site, not a hardcoded one', async () => {
  const { flow, jobs, transport } = partsFlow({ output: 'ok' });
  const run = await flow.start({ site: 'deepseek', mode: 'auto', instance: '19222c' });

  transport.polls.push(pollWith(callBlock('ds-1')), pollWith(callBlock('ds-1')));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  jobs.finish();
  await waitFor(() => submits(transport).length === 2);

  // bind, submit and poll all have to agree, or the run binds one tab and
  // drives another.
  assert.deepEqual(sitesUsed(transport), ['deepseek']);
  assert.equal(flow.snapshot(run).site, 'deepseek');
  flow.stop(run.id);
});

test('the setup prompt greets the site it is actually attached to', async () => {
  const transport = fakeTransport();
  transport.call = async function call(method, params, options) {
    this.calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      // The label comes off the page, so the agent keeps no site table of its
      // own to drift.
      return { site: 'deepseek', label: 'DeepSeek', tabId: 5, conversationId: 'c1', before: { count: 0, text: '' } };
    }
    if (method === 'webchat.submit') return { before: { count: 0, text: '' }, conversationId: 'c1' };
    if (method === 'power.keepAwake') return { level: params?.level ?? null };
    return { started: false, generating: false, text: '', conversationId: 'c1' };
  };
  const flow = createFlow({
    transport,
    jobs: controlledJobs(),
    shells: FLOW_SHELLS,
    config: { shellMode: 'auto', webShellMode: 'auto', flow: { pollIntervalMs: 5 } },
  });

  const run = await flow.start({ site: 'deepseek', mode: 'auto' });
  const setup = transport.calls.find((c) => c.method === 'webchat.submit').params.prompt;
  assert.match(setup, /attached to this DeepSeek conversation/);
  assert.doesNotMatch(setup, /attached to this ChatGPT/);
  flow.stop(run.id);
});

test('a Gemini run is driven end to end as Gemini, and reads the shape Gemini renders', async () => {
  const transport = fakeTransport();
  const inner = transport.call;
  // The label rides back from the page rather than from a table in the agent,
  // and it is what selects the call form.
  transport.call = async (method, params, options) => {
    const result = await inner(method, params, options);
    return method === 'webchat.bind' ? { ...result, label: 'Gemini' } : result;
  };
  const { flow, jobs } = partsFlow({ output: 'ok', transport });
  const run = await flow.start({ site: 'gemini', mode: 'auto', instance: '19222c' });

  // Verbatim off the live page: marker as prose, payload in a block that Gemini
  // labels "JSON". Both halves are load-bearing — the marker cannot go in the
  // block (the tag is replaced) and the JSON cannot come out of it (prose is
  // markdown-processed, which rewrote a pipe to U+2223 in a real command).
  const call = 'aida_call\n\nJSON\n{"id":"gem-1","command":"Get-ChildItem | Select-Object -First 2","purpose":"p"}\n';
  transport.polls.push(pollWith(call), pollWith(call));
  await waitFor(() => run.state === FLOW_STATE.RUNNING);
  assert.equal(jobs.created[0].command, 'Get-ChildItem | Select-Object -First 2', 'the pipe survives');
  jobs.finish();
  await waitFor(() => submits(transport).length === 2);

  assert.deepEqual(sitesUsed(transport), ['gemini']);
  assert.equal(flow.snapshot(run).site, 'gemini');

  const setup = submits(transport)[0];
  assert.match(setup, /attached to this Gemini conversation/);
  assert.match(setup, /aida_call\n```json\n\{"id":"unique-call-id"/);
  flow.stop(run.id);
});

test('Flow refuses a site it has never been driven against', async () => {
  // Enforced in the agent, not only greyed out in the panel: a wrong-settled
  // turn here runs a command on this machine rather than relaying some text.
  const { flow } = partsFlow({ output: 'ok' });
  for (const site of ['claude', 'kimi', 'grok', 'perplexity', 'nonsense']) {
    await assert.rejects(
      flow.start({ site, mode: 'auto', instance: '19222c' }),
      (err) => err.code === 'invalid_flow_site',
      `${site} must be refused until it is proven`,
    );
  }
  assert.deepEqual(flow.list(), [], 'a refused site leaves no run behind');
});

test('a second run is refused whatever site it names', async () => {
  // One at a time. Two models issuing commands into one script directory, one
  // approval queue and one PowerShell host is a different feature.
  const { flow } = partsFlow({ output: 'ok' });
  const run = await flow.start({ site: 'chatgpt', mode: 'auto', instance: '19222c' });
  await assert.rejects(
    flow.start({ site: 'deepseek', mode: 'auto', instance: '19222c' }),
    (err) => err.code === 'flow_already_active',
  );
  flow.stop(run.id);
});
