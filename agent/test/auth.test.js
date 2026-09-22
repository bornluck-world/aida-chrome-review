import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import { loadConfig } from '../src/config.js';
import { createContext } from '../src/server.js';
import { safeEqual } from '../src/token.js';

test('health is public and leaks nothing sensitive', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/health');
  assert.equal(res.status, 200);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.shellMode, 'off', 'execution must default to off (D4)');
  assert.equal(body.relayEnabled, false, 'manual agent startup keeps experimental relay runs off');

  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(agent.token), 'health must never echo the token');
  assert.ok(!serialized.includes(agent.code), 'health must never echo the pairing code');
});

test('protected route rejects a request with no token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/whoami');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'missing_bearer_token');
  assert.match(res.headers.get('www-authenticate') ?? '', /Bearer/);
});

test('protected route rejects a wrong token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/whoami', {
    headers: { authorization: 'Bearer not-the-real-token' },
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'invalid_token');
});

test('protected route accepts the real token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/whoami', {
    headers: { authorization: `Bearer ${agent.token}` },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

test('whoami names the machine, and health, which answers anyone, does not', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const me = await (await agent.fetch('/whoami', { headers: { authorization: `Bearer ${agent.token}` } })).json();
  assert.equal(me.machine, hostname());
  const health = await (await agent.fetch('/health')).json();
  assert.equal(health.machine, undefined);
});

test('token survives a restart against the same home', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-restart-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const first = createContext({ ...loadConfig({ home, configFile: join(home, 'config.json') }), home });
  const second = createContext({ ...loadConfig({ home, configFile: join(home, 'config.json') }), home });

  assert.equal(second.token, first.token, 'the bearer token must be stable across restarts');
  assert.notEqual(second.pairing.code, first.pairing.code, 'each start issues a fresh pairing code');
});

test('safeEqual is correct for equal, unequal, and differing-length inputs', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcdef'), false);
  assert.equal(safeEqual('abc', undefined), false);
});

test('a fresh install reports itself unpaired', async (t) => {
  // Regression: allowedOrigins() always contains the portal's loopback
  // aliases, so using it for the "am I paired?" check made a fresh install
  // look paired and withheld the pairing code entirely.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  assert.equal(agent.ctx.pairedOrigins().length, 0, 'nothing is paired yet');
  assert.ok(agent.ctx.allowedOrigins().length > 0, 'but portal origins are always allowed');

  const health = await (await agent.fetch('/health')).json();
  assert.equal(health.frontends, 0);
});

test('logger redacts secrets but not error codes', async () => {
  const { redact } = await import('../src/logger.js');

  // Error codes are the field you need when something fails; redacting them
  // turns every failure into "code":"[redacted]".
  assert.equal(redact({ code: 'browser_not_connected' }).code, 'browser_not_connected');
  assert.equal(redact({ pairingCode: 'ABCD1234' }).pairingCode, '[redacted]');
  assert.equal(redact({ token: 'sk-secret' }).token, '[redacted]');
  assert.equal(redact({ api_key: 'x' }).api_key, '[redacted]');
  assert.match(redact({ note: 'bearer sk-abcdefghij is the key' }).note, /\[redacted\]/);
});

test('a body larger than any default limit is accepted', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // A Flow reply carrying a long plan is one JSON body. Two limits used to sit
  // in its way: the 1mb this replaces, and — the trap — body-parser's own
  // 100kb, which applies whenever `limit` is *omitted* rather than set. So
  // "removing" the option would have made the agent stricter, not laxer.
  //
  // /bridge/response is the route a poll result actually arrives on. An
  // unmatched id settles nothing, so this exercises the parser without
  // side effects.
  const big = 'x'.repeat(3_000_000);
  const res = await agent.fetch('/bridge/response', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    body: JSON.stringify({ id: 'no-such-request', result: { text: big } }),
  });

  assert.equal(res.status, 200, 'a 413 here surfaces as an opaque bridge failure');
  assert.deepEqual(await res.json(), { ok: true, matched: false });
});
