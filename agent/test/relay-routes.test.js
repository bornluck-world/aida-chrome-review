import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';

test('POST /relay/open/:site opens only the selected site through the routed transport', async (t) => {
  const agent = await startTestAgent({ relay: { enabled: true } });
  t.after(() => agent.close());

  const calls = [];
  agent.ctx.relayTransport = {
    async call(method, params, options) {
      calls.push({ method, params, options });
      return { site: params.site, created: true };
    },
  };

  const response = await agent.fetch('/relay/open/claude', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { site: 'claude', created: true });
  assert.deepEqual(calls.map(({ method, params }) => ({ method, params })), [
    { method: 'webchat.open', params: { site: 'claude' } },
  ]);
});

test('model discovery and opening remain available while relay runs are disabled', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const calls = [];
  agent.ctx.relayTransport = {
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'webchat.sites') return [];
      return { site: params.site, created: true };
    },
  };

  const sitesResponse = await agent.fetch('/relay/sites', {
    headers: { authorization: `Bearer ${agent.token}` },
  });
  const openResponse = await agent.fetch('/relay/open/chatgpt', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(sitesResponse.status, 200);
  assert.deepEqual(await sitesResponse.json(), { sites: [] });
  assert.equal(openResponse.status, 200);
  assert.deepEqual(await openResponse.json(), { site: 'chatgpt', created: true });
  assert.deepEqual(calls.map((call) => call.method), ['webchat.sites', 'webchat.open']);
});

test('ping checks browser transport even while relay runs are disabled', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const response = await agent.fetch('/relay/ping', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'need_two_browsers');
});
