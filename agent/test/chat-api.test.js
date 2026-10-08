import test from 'node:test';
import assert from 'node:assert/strict';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { setPassword, passwordStatus, FAILURES_BEFORE_LOCK } from '../src/web/password.js';
import { claim, unclaim } from '../src/chat/delegate.js';
import { remoteGuard } from '../src/middleware/remote.js';
import { startTestAgent } from './helpers.js';

/**
 * The chat API (D293): `GET /api/conversation-list` and
 * `POST /api/<chat-id>/conversation`, on the aida password or the agent's
 * bearer token (D311).
 */

const PASSWORD = 'correct horse battery';

async function apiKit(t, { password = PASSWORD, providers } = {}) {
  const kit = await schedulerAgent(providers ? { providers } : {});
  t.after(() => kit.close());
  if (password) setPassword(kit.ctx.config.home, password);
  const call = async (path, { method = 'GET', body, pass = PASSWORD, headers = {} } = {}) => {
    const res = await kit.agent.fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(pass ? { 'x-aida-password': pass } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const send = (id, message, options = {}) => call(`/api/${id}/conversation`, { method: 'POST', body: { message }, ...options });
  return { kit, call, send };
}

test('nothing answers until the aida password is set', async (t) => {
  const { kit, call, send } = await apiKit(t, { password: null });
  const list = await call('/api/conversation-list', { pass: 'anything at all' });
  assert.equal(list.status, 503);
  assert.equal(list.body.error, 'password_not_set');
  assert.equal((await send(kit.sessionId, 'hi', { pass: 'anything at all' })).status, 503);
  assert.equal(kit.replies().length, 0);
});

test('no password, a wrong one, then the same lock as the web panel', async (t) => {
  const { kit, call } = await apiKit(t);
  const none = await call('/api/conversation-list', { pass: null });
  assert.deepEqual([none.status, none.body.error], [401, 'password_required']);
  assert.equal(passwordStatus(kit.ctx.config.home).failures, 0, 'a missing password is not a guess');

  const wrong = await call('/api/conversation-list', { pass: 'nope' });
  assert.deepEqual([wrong.status, wrong.body.error, wrong.body.remaining], [401, 'invalid_password', FAILURES_BEFORE_LOCK - 1]);
  // The right one forgets the failure, as the login does.
  assert.equal((await call('/api/conversation-list')).status, 200);
  assert.equal(passwordStatus(kit.ctx.config.home).failures, 0);

  for (let i = 0; i < FAILURES_BEFORE_LOCK - 1; i += 1) assert.equal((await call('/api/conversation-list', { pass: `x${i}` })).status, 401);
  const locked = await call('/api/conversation-list', { pass: 'last guess' });
  assert.deepEqual([locked.status, locked.body.error], [403, 'login_locked']);
  const after = await call('/api/conversation-list');
  assert.deepEqual([after.status, after.body.error], [403, 'login_locked'], 'locked for the right password too');
  assert.equal(passwordStatus(kit.ctx.config.home).locked, true, 'the web panel is locked with it');
});

test('the bearer token is a key of its own: no password needed, a wrong one 401 without the lock, and it wins over a password (D311)', async (t) => {
  const { kit, call, send } = await apiKit(t, { password: null });
  const bearer = (token) => ({ authorization: `Bearer ${token}` });
  // No password set at all, and the token still answers.
  const list = await call('/api/conversation-list', { pass: null, headers: bearer(kit.agent.token) });
  assert.equal(list.status, 200);
  assert.ok(list.body.conversations.some((c) => c.id === kit.sessionId));
  const sent = await send(kit.sessionId, 'by token', { pass: null, headers: bearer(kit.agent.token) });
  assert.deepEqual([sent.status, sent.body.reply], [200, 're: by token']);

  setPassword(kit.ctx.config.home, PASSWORD);
  for (let i = 0; i < FAILURES_BEFORE_LOCK + 1; i += 1) {
    const wrong = await call('/api/conversation-list', { pass: null, headers: bearer('not-the-token') });
    assert.deepEqual([wrong.status, wrong.body.error], [401, 'invalid_token']);
  }
  assert.equal(passwordStatus(kit.ctx.config.home).failures, 0, 'a wrong token never counts toward the lock');
  assert.equal(passwordStatus(kit.ctx.config.home).locked, false);

  // Both sent: the token decides, and the password beside it is not checked.
  const both = await call('/api/conversation-list', { pass: 'a wrong password', headers: bearer(kit.agent.token) });
  assert.equal(both.status, 200);
  assert.equal(passwordStatus(kit.ctx.config.home).failures, 0, 'the ignored password was not counted');
  const badToken = await call('/api/conversation-list', { pass: PASSWORD, headers: bearer('nope') });
  assert.equal(badToken.status, 401, 'a wrong token is not rescued by a right password');
});

test('the list: every visible conversation, newest first, without transcripts', async (t) => {
  const { kit, call } = await apiKit(t);
  const other = kit.conversation('Second');
  kit.ctx.sessions.update(other, { title: 'Second' });
  const hidden = kit.conversation('Hidden');
  kit.ctx.sessions.hide(hidden);
  const { status, body } = await call('/api/conversation-list');
  assert.equal(status, 200);
  const ids = body.conversations.map((c) => c.id);
  assert.ok(ids.includes(kit.sessionId) && ids.includes(other));
  assert.ok(!ids.includes(hidden), 'a hidden conversation is not listed');
  const row = body.conversations.find((c) => c.id === kit.sessionId);
  assert.deepEqual(Object.keys(row).sort(), ['createdAt', 'id', 'messageCount', 'model', 'provider', 'title', 'updatedAt']);
  assert.deepEqual([row.title, row.provider, row.model], ['Scheduled', 'stub', 's-1']);
});

test('a message is sent like a typed one, written into the conversation, and its reply comes back', async (t) => {
  const { kit, send } = await apiKit(t);
  const { status, body } = await send(kit.sessionId, 'what time is it');
  assert.equal(status, 200);
  assert.equal(body.status, 'done');
  assert.equal(body.reply, 're: what time is it');
  assert.deepEqual(body.conversation, { id: kit.sessionId, title: 'Scheduled' });
  assert.deepEqual([body.provider, body.model], ['stub', 's-1']);
  assert.match(body.turnId, /\S/);
  assert.deepEqual(kit.asked().map((m) => m.content), ['what time is it']);
  assert.equal(kit.replies().at(-1).content, 're: what time is it');
  // The next one carries the transcript, as a panel's would.
  await send(kit.sessionId, 'and now');
  assert.equal(kit.asked().length, 2);
});

test('refused: a bad id, an unknown one, an empty message, no model, a busy conversation', async (t) => {
  const provider = stubProvider();
  const { kit, send } = await apiKit(t, { providers: [provider] });
  const bad = await send('not-a-session', 'hi');
  assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_conversation_id']);
  const unknown = await send('c-zzzz-zzzz', 'hi');
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'conversation_not_found']);
  assert.equal((await send(kit.sessionId, 'x', { pass: 'wrong' })).status, 401, 'the password before anything');
  assert.equal(passwordStatus(kit.ctx.config.home).failures, 1);
  assert.equal((await send(kit.sessionId, '   ')).body.error, 'invalid_request');
  assert.equal((await send(kit.sessionId, 42)).body.error, 'invalid_request');

  const unbound = kit.conversation('No model', null);
  const noModel = await send(unbound, 'hi');
  assert.deepEqual([noModel.status, noModel.body.error], [409, 'no_model']);

  // Busy with a turn of its own: said at once, not queued.
  provider.hold();
  const first = send(kit.sessionId, 'slow');
  await kit.until(() => kit.ctx.turns.list().some((x) => x.sessionId === kit.sessionId && x.state === 'running'));
  const busy = await send(kit.sessionId, 'meanwhile');
  assert.deepEqual([busy.status, busy.body.error], [409, 'busy']);
  provider.release();
  assert.equal((await first).body.reply, 're: slow');

  // Held by a scheduled task or a subagent call.
  claim(kit.ctx, kit.sessionId);
  assert.equal((await send(kit.sessionId, 'held')).body.error, 'busy');
  unclaim(kit.ctx, kit.sessionId);
  assert.equal((await send(kit.sessionId, 'free')).status, 200);
  assert.deepEqual(kit.asked().map((m) => m.content), ['slow', 'free'], 'nothing refused was written');
});

test('the API holds the conversation while it runs, so a scheduled task waits for it', async (t) => {
  const provider = stubProvider();
  const { kit, send } = await apiKit(t, { providers: [provider] });
  provider.hold();
  const pending = send(kit.sessionId, 'first');
  await kit.until(() => kit.ctx.turns.list().some((x) => x.sessionId === kit.sessionId && x.state === 'running'));
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'scheduled', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  assert.equal(kit.scheduler.list(kit.sessionId)[0].state, 'queued');
  provider.release();
  await pending;
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['first', 'scheduled']);
});

test('from the network: /api answers to its password or the token, without a web session; the token nowhere else', () => {
  const ctx = { web: { authenticate: () => null } };
  const guard = remoteGuard(ctx, { peerAddress: () => '100.64.0.9' });
  const run = (req) => {
    let out = 'next';
    const res = { status: (code) => ({ json: (b) => { out = [code, b.error]; } }) };
    guard({ method: 'GET', get: (h) => req.headers?.[h] ?? undefined, ...req }, res, () => {});
    return out;
  };
  assert.equal(run({ path: '/api/conversation-list' }), 'next');
  assert.equal(run({ method: 'POST', path: '/api/s-1/conversation' }), 'next');
  assert.deepEqual(run({ path: '/sessions' }), [401, 'sign_in_required'], 'the rest still needs a session');
  // The one place a token is taken from the network (D311): the route checks it.
  assert.equal(run({ path: '/api/conversation-list', headers: { authorization: 'Bearer x' } }), 'next');
  assert.deepEqual(run({ path: '/sessions', headers: { authorization: 'Bearer x' } }), [403, 'token_not_accepted_remotely']);
  assert.deepEqual(run({ path: '/apix', headers: { authorization: 'Bearer x' } }), [403, 'token_not_accepted_remotely'], 'only under /api/');
});

test('end to end from a network address: the token lists the conversations, and still opens nothing else', async (t) => {
  const agent = await startTestAgent({}, { peerAddress: (req) => req.get('x-test-peer') ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  agent.ctx.sessions.create({ title: 'over tailscale' });
  const remote = { 'x-test-peer': '100.64.0.9', authorization: `Bearer ${agent.token}` };
  const list = await agent.fetch('/api/conversation-list', { headers: remote });
  assert.equal(list.status, 200);
  assert.ok((await list.json()).conversations.some((c) => c.title === 'over tailscale'));
  const elsewhere = await agent.fetch('/sessions', { headers: remote });
  assert.equal(elsewhere.status, 403);
  assert.equal((await elsewhere.json()).error, 'token_not_accepted_remotely');
});
