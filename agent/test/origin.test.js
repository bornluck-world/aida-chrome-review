import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, EXT_ORIGIN, OTHER_EXT_ORIGIN } from './helpers.js';

const WEB_ORIGIN = 'https://evil.example';

async function pair(agent, origin = EXT_ORIGIN) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ code: agent.code }),
  });
  return res;
}

test('a web page origin is rejected even with a valid token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const res = await agent.fetch('/whoami', {
    headers: { authorization: `Bearer ${agent.token}`, origin: WEB_ORIGIN },
  });

  assert.equal(res.status, 403, 'a random web page must not reach the agent');
  assert.equal((await res.json()).error, 'origin_not_allowed');
});

test('an unpaired extension origin is rejected after pairing closes', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent, EXT_ORIGIN);

  const res = await agent.fetch('/whoami', {
    headers: { authorization: `Bearer ${agent.token}`, origin: OTHER_EXT_ORIGIN },
  });
  assert.equal(res.status, 403, 'pairing pins one extension, it does not open the door to all');
});

test('the paired origin is accepted', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const res = await agent.fetch('/whoami', {
    headers: { authorization: `Bearer ${agent.token}`, origin: EXT_ORIGIN },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).origin, EXT_ORIGIN);
});

test('no Origin header is allowed — non-browser clients still need the token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const ok = await agent.fetch('/whoami', {
    headers: { authorization: `Bearer ${agent.token}` },
  });
  assert.equal(ok.status, 200, 'curl and MCP stdio clients send no Origin');

  const denied = await agent.fetch('/whoami');
  assert.equal(denied.status, 401, 'but they are still gated by the token');
});

test('pairing: correct code from an extension origin returns the token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await pair(agent);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).token, agent.token);
});

test('pairing: wrong code is rejected and does not burn the window', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const bad = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: 'WRONGCODE' }),
  });
  assert.equal(bad.status, 403);

  const good = await pair(agent);
  assert.equal(good.status, 200, 'a typo must not lock the user out');
});

test('pairing: the code is single-use', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  assert.equal((await pair(agent)).status, 200);
  const second = await pair(agent, OTHER_EXT_ORIGIN);
  assert.equal(second.status, 410);
  assert.equal((await second.json()).error, 'pairing_used');
});

test('pairing: a web page cannot pair even with the right code', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: WEB_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 403);
});

test('pairing: an expired window is refused', async (t) => {
  const agent = await startTestAgent({ pairingWindowMinutes: 0 });
  t.after(() => agent.close());

  // The context was built with the default window; force expiry directly.
  agent.ctx.pairing.consume('x', Date.now() + 60 * 60_000);
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 410);
});
