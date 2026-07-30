import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createFlow, FLOW_STATE } from '../src/flow/flow.js';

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
  return {
    calls,
    polls,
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
      if (method === 'webchat.poll') {
        return polls.shift() ?? {
          started: false,
          generating: false,
          text: '',
          before: params.before,
          conversationId: 'conversation-1',
        };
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
        id: 'job-1',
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
    config: {
      shellMode: 'auto',
      webShellMode: 'auto',
      flowScriptDirectory: 'C:\\AIDA\\aida-temp-script',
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
  assert.equal(jobs.created[0].scriptDirectory, 'C:\\AIDA\\aida-temp-script');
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
    config: { shellMode: 'approve', webShellMode: 'approve' },
  });
  await assert.rejects(flow.start({ mode: 'approve' }), { code: 'conversation_required' });
  assert.deepEqual(flow.list(), []);
});
