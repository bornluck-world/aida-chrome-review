import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readSub, saveSub, setSubModels, subSelection, setSubEffort, swapSubs } from '../src/subs/store.js';
import * as claude from '../src/subs/claude/auth.js';
import * as codex from '../src/subs/codex/auth.js';

/**
 * Swap (D491): an account past the first changes places with `#m1`, its whole
 * record going with it, so the account Refetch copies into can be any of them.
 *
 * The user's home is an empty folder for this whole file, so nothing here can
 * read a CLI's real sign-in.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-swap-user-'));
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-swap-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, method = 'POST') => {
    const res = await agent.fetch(path, { method, headers: auth });
    return { status: res.status, body: await res.json() };
  };
  return { agent, home, call };
}

/** A Claude record whose address was already read with its credential, so nothing asks Anthropic. */
const later = () => Date.now() + 3_600_000;
const claudeRecord = (refreshToken, accessToken, email) => ({
  refreshToken, accessToken, expiresAt: later(), email, emailFrom: claude.emailFingerprint(refreshToken),
});

const raw = (home, id) => readFileSync(join(home, 'subs', `${id}.json`), 'utf8');

test('Swap exchanges the whole of #m2 with #m1: tokens, address, ticks and effort', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('claude', claudeRecord('r-one', 'a-one', 'one@example.com'), { home });
  saveSub('claude-2', claudeRecord('r-two', 'a-two', 'two@example.com'), { home });
  setSubModels('claude', ['claude-opus-5-5'], { home });
  setSubModels('claude-2', ['claude-sonnet-5-5', 'claude-haiku-5-5'], { home });
  setSubEffort('claude-2', 'low', { home });
  const before = { one: raw(home, 'claude'), two: raw(home, 'claude-2') };

  // Each token cached as it was, so a swap that forgot them would be seen.
  assert.equal(await claude.accessToken({ home }), 'a-one');
  assert.equal(await claude.accessToken({ home, account: 'claude-2' }), 'a-two');

  const res = await call('/subs/claude-2/swap');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.swapped, ['claude', 'claude-2']);
  assert.equal(res.body.first.email, 'two@example.com');
  assert.equal(res.body.second.email, 'one@example.com');

  assert.equal(raw(home, 'claude'), before.two, 'moved as written, byte for byte');
  assert.equal(raw(home, 'claude-2'), before.one);
  assert.deepEqual(subSelection('claude', { home }), ['claude-sonnet-5-5', 'claude-haiku-5-5']);
  assert.deepEqual(subSelection('claude-2', { home }), ['claude-opus-5-5']);
  assert.equal(readSub('claude', { home }).effort, 'low');
  assert.equal(readSub('claude-2', { home }).effort, undefined);

  assert.equal(await claude.accessToken({ home }), 'a-two', '#m1 asks with the person it holds now');
  assert.equal(await claude.accessToken({ home, account: 'claude-2' }), 'a-one');

  for (const id of ['claude', 'claude-2']) {
    assert.equal(statSync(join(home, 'subs', `${id}.json`)).mode & 0o777, 0o600);
  }
  assert.deepEqual(readdirSync(join(home, 'subs')).filter((f) => f.endsWith('.swap')), [], 'nothing left beside them');

  // And back: a second Swap undoes the first.
  assert.equal((await call('/subs/claude-2/swap')).status, 200);
  assert.equal(raw(home, 'claude'), before.one);
  assert.equal(raw(home, 'claude-2'), before.two);
  claude.forgetAccess({ home, account: 'claude' });
  claude.forgetAccess({ home, account: 'claude-2' });
});

test('Swap is only from an account past the first, onto a signed-in #m1', async (t) => {
  const { home, call } = await withAgent(t);
  const first = await call('/subs/claude/swap');
  assert.equal(first.status, 400);
  assert.equal(first.body.error, 'not_extra_account');
  assert.match(first.body.detail, /press Swap on another account/);

  assert.equal((await call('/subs/nothing/swap')).body.error, 'unknown_subscription');
  const missing = await call('/subs/claude-3/swap');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'unknown_account');
  assert.match(missing.body.detail, /#m3/);

  saveSub('codex-2', { refreshToken: 'c2', email: 'two@example.com' }, { home });
  const alone = await call('/subs/codex-2/swap');
  assert.equal(alone.status, 409);
  assert.equal(alone.body.error, 'not_connected');
  assert.match(alone.body.detail, /#m1 is not signed in/);
  assert.equal(existsSync(join(home, 'subs', 'codex.json')), false, 'nothing was moved into the empty #m1');
  assert.equal(readSub('codex-2', { home }).email, 'two@example.com');
});

test('Swap waits for neither account: a turn running on either refuses it', async (t) => {
  const { agent, home, call } = await withAgent(t);
  saveSub('codex', { refreshToken: 'c1', email: 'one@example.com' }, { home });
  saveSub('codex-3', { refreshToken: 'c3', email: 'three@example.com' }, { home });
  const before = { one: raw(home, 'codex'), three: raw(home, 'codex-3') };
  let turns = [];
  t.mock.method(agent.ctx.turns, 'list', () => turns);

  for (const account of ['codex', 'codex-3']) {
    turns = [{ provider: account, state: 'running' }];
    const busy = await call('/subs/codex-3/swap');
    assert.equal(busy.status, 409, account);
    assert.equal(busy.body.error, 'account_busy');
    assert.match(busy.body.detail, new RegExp(account === 'codex' ? '#m1' : '#m3'));
  }
  assert.equal(raw(home, 'codex'), before.one);
  assert.equal(raw(home, 'codex-3'), before.three);

  // Another account's turn, and one that has ended, are no reason.
  turns = [{ provider: 'codex-2', state: 'running' }, { provider: 'codex', state: 'done' }, { provider: 'codex-3', state: 'stopped' }, { provider: 'codex', state: 'failed' }];
  assert.equal((await call('/subs/codex-3/swap')).status, 200);
  assert.equal(raw(home, 'codex'), before.three);
});

/** A token endpoint that answers only when let go, so a refresh is in flight for as long as a test wants. */
function holdRefresh(t) {
  const real = globalThis.fetch;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1')) return real(target, init);
    await gate;
    return new Response(JSON.stringify({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 }), { status: 200 });
  });
  return () => release();
}

test('a token refresh on the way refuses Swap, so its write cannot land on the other account', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('claude', claudeRecord('r-one', 'a-one', 'one@example.com'), { home });
  saveSub('claude-2', { ...claudeRecord('r-two', 'a-two', 'two@example.com'), expiresAt: Date.now() - 1 }, { home });
  claude.forgetAccess({ home, account: 'claude-2' });
  const release = holdRefresh(t);

  const refreshing = claude.accessToken({ home, account: 'claude-2' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(claude.writePending({ home, account: 'claude-2' }), true);
  assert.equal(claude.writePending({ home, account: 'claude' }), false, 'per account');
  assert.equal(claude.writePending({ home: `${home}-other`, account: 'claude-2' }), false, 'and per home');
  const busy = await call('/subs/claude-2/swap');
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, 'account_busy');
  assert.match(busy.body.detail, /#m2 is answering or renewing its sign-in/);

  release();
  assert.equal(await refreshing, 'fresh');
  assert.equal(claude.writePending({ home, account: 'claude-2' }), false);
  assert.equal(readSub('claude-2', { home }).refreshToken, 'rotated', 'the refresh wrote where it read');
  assert.equal(readSub('claude', { home }).refreshToken, 'r-one');
  assert.equal((await call('/subs/claude-2/swap')).status, 200);
  assert.equal(readSub('claude', { home }).refreshToken, 'rotated');
  claude.forgetAccess({ home, account: 'claude' });
  claude.forgetAccess({ home, account: 'claude-2' });
});

test('Claude learning an address in the background counts as a write on the way', async (t) => {
  const home = tempHome(t);
  // A good token whose address was read with another credential: it is asked again, in the background.
  saveSub('claude-2', { refreshToken: 'r-two', accessToken: 'a-two', expiresAt: later(), email: 'old@example.com', emailFrom: 'stale' }, { home });
  claude.forgetAccess({ home, account: 'claude-2' });
  const release = holdRefresh(t);
  assert.equal(await claude.accessToken({ home, account: 'claude-2' }), 'a-two');
  assert.equal(claude.writePending({ home, account: 'claude-2' }), true);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(claude.writePending({ home, account: 'claude-2' }), false);
  claude.forgetAccess({ home, account: 'claude-2' });
});

test('Codex says when a refresh is writing its record', async (t) => {
  const home = tempHome(t);
  saveSub('codex-2', { refreshToken: 'c2', accessToken: 'not-a-jwt', email: 'two@example.com' }, { home });
  codex.forgetAccess({ home, account: 'codex-2' });
  const release = holdRefresh(t);
  const refreshing = codex.accessToken({ home, account: 'codex-2', forceRefresh: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(codex.writePending({ home, account: 'codex-2' }), true);
  assert.equal(codex.writePending({ home, account: 'codex' }), false);
  release();
  assert.equal(await refreshing, 'fresh');
  assert.equal(codex.writePending({ home, account: 'codex-2' }), false);
  codex.forgetAccess({ home, account: 'codex-2' });
});

test('a swap that fails part way leaves both accounts as they were', (t) => {
  const home = tempHome(t);
  saveSub('codex', { refreshToken: 'c1', email: 'one@example.com' }, { home });
  saveSub('codex-2', { refreshToken: 'c2', email: 'two@example.com' }, { home });
  const before = { one: raw(home, 'codex'), two: raw(home, 'codex-2') };
  const leftovers = () => readdirSync(join(home, 'subs')).filter((f) => f.endsWith('.swap'));

  // The first rename fails: nothing has moved.
  assert.throws(() => swapSubs('codex', 'codex-2', { home, deps: { rename: () => { throw new Error('disk full'); } } }), /disk full/);
  assert.equal(raw(home, 'codex'), before.one);
  assert.equal(raw(home, 'codex-2'), before.two);
  assert.deepEqual(leftovers(), []);

  // The second fails after the first went: the first is put back.
  let n = 0;
  const second = (from, to) => { n += 1; if (n === 2) throw new Error('gone'); renameSync(from, to); };
  assert.throws(() => swapSubs('codex', 'codex-2', { home, deps: { rename: second } }), /gone/);
  assert.equal(raw(home, 'codex'), before.one);
  assert.equal(raw(home, 'codex-2'), before.two);
  assert.deepEqual(leftovers(), []);

  assert.throws(() => swapSubs('codex', 'codex', { home }), (err) => err.code === 'bad_swap');
  assert.throws(() => swapSubs('codex', '../x', { home }), (err) => err.code === 'bad_swap');
  assert.throws(() => swapSubs('codex', 'codex-5', { home }), (err) => err.code === 'ENOENT', 'a record that is not there');
  assert.equal(raw(home, 'codex'), before.one);
});

test('a swap the files refuse is a 500 that says both are as they were', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('antigravity', { refreshToken: 'g1', email: 'one@example.com' }, { home });
  saveSub('antigravity-2', { refreshToken: 'g2', email: 'two@example.com' }, { home });
  // Unreadable as a record but still a sign-in: a directory where the swap writes its temporary file.
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(home, 'subs', 'antigravity.json.swap'));
  const res = await call('/subs/antigravity-2/swap');
  assert.equal(res.status, 500);
  assert.equal(res.body.error, 'swap_failed');
  assert.match(res.body.detail, /Both accounts are as they were\.$/);
  assert.equal(readSub('antigravity', { home }).email, 'one@example.com');
  assert.equal(readSub('antigravity-2', { home }).email, 'two@example.com');
});
