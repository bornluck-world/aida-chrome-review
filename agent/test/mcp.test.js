import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { createBridge } from '../src/mcp/bridge.js';
import { peerProfile } from '../src/mcp/server.js';

/* ---------- capability scoping (§12.4, D7) ---------- */

test('browser tools are off by default for MCP peers', () => {
  const profile = peerProfile({ mcp: {} }, 'claude');
  assert.equal(profile.browserTools, false,
    'one Chrome, one cookie jar — browser access must be opt-in per peer');
  assert.equal(profile.shell, true);
});

test('a peer profile can grant browser tools to one client without granting them to all', () => {
  const config = { mcp: { browserTools: false, peers: { claude: { browserTools: true } } } };
  assert.equal(peerProfile(config, 'claude').browserTools, true);
  assert.equal(peerProfile(config, 'codex').browserTools, false);
  assert.equal(peerProfile(config, undefined).browserTools, false, 'an unnamed peer gets the defaults');
});

test('a peer profile can withhold shell from one client', () => {
  const config = { mcp: { shell: true, peers: { codex: { shell: false } } } };
  assert.equal(peerProfile(config, 'codex').shell, false);
  assert.equal(peerProfile(config, 'claude').shell, true);
});

/* ---------- bridge: never hang (§12.3) ---------- */

test('bridge fails fast when nothing is connected', async () => {
  const bridge = createBridge();
  assert.equal(bridge.connected, false);

  await assert.rejects(
    () => bridge.call('page.content'),
    (err) => {
      assert.equal(err.code, 'browser_not_connected');
      return true;
    },
    'a browser tool with no browser must fail immediately, not block the caller\'s turn',
  );
});

test('bridge resolves when the extension answers', async () => {
  const bridge = createBridge();
  const sent = [];
  bridge.attach({ send: (msg) => { sent.push(msg); return true; } });

  const pending = bridge.call('tabs.list');
  await new Promise((r) => setImmediate(r));

  assert.equal(sent.length, 1);
  bridge.settle({ id: sent[0].id, result: [{ id: 1, title: 'x' }] });
  assert.deepEqual(await pending, [{ id: 1, title: 'x' }]);
});

test('bridge surfaces an extension-side error as an error, not a hang', async () => {
  const bridge = createBridge();
  const sent = [];
  bridge.attach({ send: (msg) => { sent.push(msg); return true; } });

  const pending = bridge.call('page.content');
  await new Promise((r) => setImmediate(r));
  bridge.settle({ id: sent[0].id, error: { code: 'restricted_page', message: 'cannot read chrome: pages' } });

  await assert.rejects(() => pending, (err) => err.code === 'restricted_page');
});

test('bridge times out rather than blocking forever', async () => {
  const bridge = createBridge();
  bridge.attach({ send: () => true }); // connected, but never replies

  await assert.rejects(
    () => bridge.call('page.content', {}, { timeoutMs: 60 }),
    (err) => err.code === 'browser_timeout',
  );
  assert.equal(bridge.pendingCount, 0, 'a timed-out request must not leak');
});

test('a late reply after a timeout is dropped', async () => {
  const bridge = createBridge();
  const sent = [];
  bridge.attach({ send: (msg) => { sent.push(msg); return true; } });

  await assert.rejects(() => bridge.call('page.content', {}, { timeoutMs: 40 }));
  assert.equal(bridge.settle({ id: sent[0].id, result: {} }), false);
});

test('detaching leaves no connected clients', () => {
  const bridge = createBridge();
  const detach = bridge.attach({ send: () => true });
  assert.equal(bridge.connected, true);
  detach();
  assert.equal(bridge.connected, false);
});

/* ---------- HTTP transport gating ---------- */

test('the MCP HTTP endpoint is disabled by default', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(res.status, 404, 'enabling the agent must not enable MCP over HTTP');
});

test('the MCP HTTP endpoint requires a token even when enabled', async (t) => {
  const agent = await startTestAgent({ mcp: { enabled: true } });
  t.after(() => agent.close());

  const res = await agent.fetch('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(res.status, 401, 'there is no anonymous MCP access');
});

/* ---------- bridge routes ---------- */

test('bridge endpoints require a token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  assert.equal((await agent.fetch('/bridge/stream')).status, 401);
  assert.equal(
    (await agent.fetch('/bridge/response', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'x' }),
    })).status,
    401,
  );
});
