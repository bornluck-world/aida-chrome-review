import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import { startTestAgent, EXT_ORIGIN, OTHER_EXT_ORIGIN } from './helpers.js';

/**
 * The handshake, which is the only genuinely new security surface here.
 *
 * An `upgrade` event never reaches Express, so `remoteGuard`, `originGuard`
 * and `requireAuth` do not run on it. Everything below asserts that the
 * replacements are there, and that two of them are *stricter* than the rules
 * they stand in for — because a WebSocket is not subject to CORS, so the
 * server refusing is the only thing that refuses.
 */

/** Introduce an extension to the agent, which is what pins its origin. */
async function pair(agent, origin = EXT_ORIGIN) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 200, 'the test agent should pair');
}

/** Open a socket and report how it went, without leaving one behind. */
function connect(url, { origin, protocols = [], headers = {} } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, protocols, { origin, headers });
    const done = (outcome) => {
      try {
        ws.close();
      } catch { /* already gone */ }
      resolve(outcome);
    };
    ws.on('open', () => done({ ok: true, protocol: ws.protocol }));
    ws.on('unexpected-response', (_req, res) => done({ ok: false, status: res.statusCode, why: res.headers['x-aida-error'] }));
    ws.on('error', (err) => done({ ok: false, error: err?.message }));
  });
}

test('a paired origin with the token is let in, and the subprotocol is echoed', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const out = await connect(agent.wsUrl, {
    origin: EXT_ORIGIN,
    protocols: [`aida.bearer.${agent.token}`],
  });
  assert.equal(out.ok, true, `expected the handshake to succeed, got ${JSON.stringify(out)}`);
  // The browser fails the connection if the server does not name the
  // subprotocol it accepted, so this is load-bearing rather than cosmetic.
  assert.equal(out.protocol, `aida.bearer.${agent.token}`);
});

test('a handshake with no Origin is refused, where an HTTP request with none is not', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  // The same credential over HTTP, with no Origin, is fine — `originGuard`
  // passes a header-less caller because curl and MCP are still token-gated.
  const overHttp = await agent.fetch('/chat/turns', {
    headers: { authorization: `Bearer ${agent.token}` },
  });
  assert.equal(overHttp.status, 200, 'the HTTP rule is the permissive one');

  // A browser always sends Origin on a handshake, so an absent one here is
  // not a CLI — it is something that chose not to say.
  const out = await connect(agent.wsUrl, { protocols: [`aida.bearer.${agent.token}`] });
  assert.equal(out.ok, false);
  assert.equal(out.why, 'origin_missing');
});

test('an origin this agent is not paired with is refused, token or no token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  for (const origin of [OTHER_EXT_ORIGIN, 'https://evil.test', 'null']) {
    const out = await connect(agent.wsUrl, { origin, protocols: [`aida.bearer.${agent.token}`] });
    assert.equal(out.ok, false, `${origin} must not connect`);
    assert.equal(out.why, 'origin_not_allowed', `${origin} was refused for the wrong reason`);
  }
});

test('a wrong token, and no credential at all, are both refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const wrong = await connect(agent.wsUrl, {
    origin: EXT_ORIGIN,
    protocols: ['aida.bearer.not-the-token'],
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.why, 'invalid_token');

  // No subprotocol and no cookie: there is nothing to check.
  const none = await connect(agent.wsUrl, { origin: EXT_ORIGIN });
  assert.equal(none.ok, false);
  assert.equal(none.why, 'sign_in_required');
  assert.equal(none.status, 401, 'no credential is a 401; a bad one is a 403');
});

test('a token is refused from another machine, as it is over HTTP', async (t) => {
  // The socket decides on the address, so the test describes one — the same
  // seam `remoteGuard` takes.
  // The socket decides on the address, so the test describes one — the same
  // seam `remoteGuard` takes. Flipped after pairing, because pairing is itself
  // refused from another machine and this test is about the handshake.
  let elsewhere = false;
  const agent = await startTestAgent({}, {
    peerAddress: () => (elsewhere ? '100.70.1.2' : '127.0.0.1'),
  });
  t.after(() => agent.close());
  await pair(agent);
  elsewhere = true;

  const out = await connect(agent.wsUrl, {
    origin: EXT_ORIGIN,
    protocols: [`aida.bearer.${agent.token}`],
  });
  assert.equal(out.ok, false);
  assert.equal(out.why, 'token_not_accepted_remotely');
});

test('only the chat path upgrades', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const out = await connect(agent.wsUrl.replace('/ws/chat', '/ws/anything'), {
    origin: EXT_ORIGIN,
    protocols: [`aida.bearer.${agent.token}`],
  });
  assert.equal(out.ok, false);
  assert.equal(out.status, 404);
});

test('the handshake decision is the same one whatever opens the socket', async (t) => {
  // `admit` is exposed because it *is* the security rule; asserting it
  // directly says what the refusal was, where a socket only says it closed.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const ask = (headers, address = '127.0.0.1') =>
    agent.ctx.live.admit({ headers, socket: { remoteAddress: address } });

  assert.equal(ask({ origin: EXT_ORIGIN, 'sec-websocket-protocol': `aida.bearer.${agent.token}` }).ok, true);
  assert.equal(ask({ 'sec-websocket-protocol': `aida.bearer.${agent.token}` }).error, 'origin_missing');
  assert.equal(ask({ origin: EXT_ORIGIN }).error, 'sign_in_required');
  assert.equal(ask({ origin: 'https://evil.test', 'sec-websocket-protocol': `aida.bearer.${agent.token}` }).error,
    'origin_not_allowed');

  // A list, because `Sec-WebSocket-Protocol` is one and a client may offer
  // more than it needs.
  const many = ask({
    origin: EXT_ORIGIN,
    'sec-websocket-protocol': `json, aida.bearer.${agent.token}`,
  });
  assert.equal(many.ok, true);
  assert.equal(many.protocol, `aida.bearer.${agent.token}`);
});

test('same-origin is accepted without being on the allowlist, as it is over HTTP', async (t) => {
  // The web panel is served from the agent's own address — a Tailscale IP, a
  // MagicDNS name — and those are not pairable origins.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const host = new URL(agent.base).host;
  const verdict = agent.ctx.live.admit({
    headers: {
      host,
      origin: `http://${host}`,
      'sec-websocket-protocol': `aida.bearer.${agent.token}`,
    },
    socket: { remoteAddress: '127.0.0.1' },
  });
  assert.equal(verdict.ok, true);
});
