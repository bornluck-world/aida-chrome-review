import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';

const auth = (agent) => ({
  authorization: `Bearer ${agent.token}`,
  'content-type': 'application/json',
});

const waitFor = async (read, predicate, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for Flow');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('Flow routes bind, pause, resume, and stop through the named extension', async (t) => {
  const agent = await startTestAgent(
    {
      shellMode: 'approve',
      webShellMode: 'approve',
      flow: { pollIntervalMs: 1_000 },
    },
    { powershell: { bin: 'pwsh', major: 7 } },
  );
  t.after(() => agent.close());

  const calls = [];
  agent.ctx.bridge.call = async (method, params, options) => {
    calls.push({ method, params, options });
    if (method === 'webchat.bind') {
      return { tabId: 9, conversationId: 'flow-c1', before: { count: 2, text: 'before' } };
    }
    if (method === 'webchat.submit') {
      return { conversationId: 'flow-c1', before: { count: 2, text: 'before' } };
    }
    if (method === 'webchat.poll') {
      return {
        conversationId: 'flow-c1',
        started: false,
        generating: false,
        text: '',
        before: params.before,
      };
    }
    throw new Error(method);
  };

  const startedResponse = await agent.fetch('/flow/start', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ mode: 'approve', instance: 'main', visiblePowerShell: true }),
  });
  assert.equal(startedResponse.status, 201);
  const started = await startedResponse.json();
  assert.equal(started.state, 'waiting_reply');
  assert.equal(started.instance, 'main');
  assert.equal(started.visiblePowerShell, true);
  // Under the configured root, and named for this conversation rather than
  // being the root itself — two runs must not share a workspace.
  assert.match(started.scriptDirectory, new RegExp(`^${agent.ctx.config.flowScriptDirectory.replace(/[\\\\]/g, '\\\\$&')}`));
  assert.match(started.scriptDirectory, /flow-chatgpt-/);
  assert.deepEqual(calls.slice(0, 2).map((call) => call.method), ['webchat.bind', 'webchat.submit']);
  assert.equal(calls[0].params.requireConversation, true);
  assert.equal(calls[0].options.instance, 'main');
  assert.equal(calls[1].params.focus, true);

  const paused = await agent.fetch(`/flow/${started.id}/pause`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
  assert.equal((await paused.json()).state, 'paused');

  const resumed = await agent.fetch(`/flow/${started.id}/resume`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
  assert.equal((await resumed.json()).state, 'waiting_reply');

  const stopped = await agent.fetch(`/flow/${started.id}/stop`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
  const stoppedBody = await stopped.json();
  assert.equal(stoppedBody.state, 'stopped');
  assert.ok(stoppedBody.endedAt);
});

test('Flow auto is rejected when either configured ceiling is approve', async (t) => {
  const agent = await startTestAgent(
    { shellMode: 'auto', webShellMode: 'approve' },
    { powershell: { bin: 'pwsh', major: 7 } },
  );
  t.after(() => agent.close());

  const response = await agent.fetch('/flow/start', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ mode: 'auto' }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'flow_mode_not_allowed');
});

test('pausing a Flow freezes its approval until Resume', async (t) => {
  const agent = await startTestAgent(
    {
      shellMode: 'approve',
      webShellMode: 'approve',
      flow: { pollIntervalMs: 5, quietMs: 1 },
    },
    { powershell: { bin: 'pwsh', major: 7 } },
  );
  t.after(() => agent.close());

  const callText = '```aida_call\n{"id":"approval-1","command":"Write-Output held"}\n```';
  const polls = [
    {
      conversationId: 'c1',
      started: true,
      generating: false,
      text: callText,
      before: { count: 2, text: callText },
    },
    {
      conversationId: 'c1',
      started: true,
      generating: false,
      text: callText,
      before: { count: 2, text: callText },
    },
  ];
  const submits = [];
  agent.ctx.bridge.call = async (method, params) => {
    if (method === 'webchat.bind') {
      return { tabId: 7, conversationId: 'c1', before: { count: 1, text: 'before' } };
    }
    if (method === 'webchat.submit') {
      submits.push(params.prompt);
      return { conversationId: 'c1', before: { count: 1, text: 'before' } };
    }
    if (method === 'webchat.poll') {
      return polls.shift() ?? {
        conversationId: 'c1',
        started: false,
        generating: false,
        text: '',
        before: params.before,
      };
    }
    throw new Error(method);
  };

  const startResponse = await agent.fetch('/flow/start', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ mode: 'approve' }),
  });
  const started = await startResponse.json();
  const read = async () => {
    const response = await agent.fetch(`/flow/${started.id}`, { headers: auth(agent) });
    return response.json();
  };
  await waitFor(read, (run) => run.state === 'awaiting_approval');

  await agent.fetch(`/flow/${started.id}/pause`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
  const heldDecision = await agent.fetch(`/flow/${started.id}/decision`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ approved: false }),
  });
  assert.equal(heldDecision.status, 409, 'a paused approval must not be actionable');

  await agent.fetch(`/flow/${started.id}/resume`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
  const denied = await agent.fetch(`/flow/${started.id}/decision`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ approved: false }),
  });
  assert.equal(denied.status, 200);
  await waitFor(
    async () => submits.length,
    (count) => count === 2,
  );
  assert.match(submits[1], /"status":"denied"/);

  await agent.fetch(`/flow/${started.id}/stop`, {
    method: 'POST',
    headers: auth(agent),
    body: '{}',
  });
});
