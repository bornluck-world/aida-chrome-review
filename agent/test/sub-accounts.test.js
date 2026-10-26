import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readSub, saveSub, setSubModels, subSelection } from '../src/subs/store.js';
import {
  accountType, accountNumber, accountHandle, extraAccounts, nextAccount, sameAccountAs, beginSignIn, takeSignIn,
} from '../src/subs/accounts.js';
import { createRegistry } from '../src/providers/index.js';
import { createClaudeSubProvider } from '../src/providers/claude.js';
import { accessToken, forgetAccess } from '../src/subs/antigravity/auth.js';

/**
 * More than one account per subscription (D344): `#m1` is the type as it
 * always was, `#m2` on are `<type>-N` with records, tokens and ticks of their
 * own, signed in through Add account.
 *
 * The user's home is an empty folder for this whole file, so a read of the
 * first account never copies a CLI's real sign-in in.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-accounts-user-'));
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
  const home = mkdtempSync(join(tmpdir(), 'aida-accounts-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/**
 * Google, stubbed: the token endpoint answers each refresh token with its own
 * access token, userinfo answers `email`, and anything else fails. The agent's
 * own loopback calls go through untouched.
 */
function stubGoogle(t, { email }) {
  const real = globalThis.fetch;
  const seen = { email };
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1')) return real(target, init);
    if (url.includes('oauth2.googleapis.com/token') || url.includes('/token')) {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const refresh = body.get('refresh_token');
      return new Response(JSON.stringify({
        access_token: refresh ? `access-for-${refresh}` : 'access-new',
        refresh_token: refresh ?? `refresh-${seen.email}`,
        expires_in: 3600,
      }), { status: 200 });
    }
    if (url.includes('userinfo')) return new Response(JSON.stringify({ email: seen.email }), { status: 200 });
    return new Response('{}', { status: 500 });
  });
  return seen;
}

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, method = 'GET', json = undefined) => {
    const res = await agent.fetch(path, json === undefined
      ? { method, headers: auth }
      : { method, headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(json) });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* the callback answers a page */ }
    return { status: res.status, body };
  };
  return { agent, home, call };
}

test('accounts are numbered within their type, and #m1 is the type itself', (t) => {
  const home = tempHome(t);
  assert.equal(accountType('claude-2'), 'claude');
  assert.equal(accountType('claude'), 'claude');
  assert.equal(accountNumber('codex-9'), 9);
  assert.equal(accountNumber('codex'), 1);
  assert.equal(accountHandle('antigravity-3'), '#m3');
  assert.equal(accountHandle('claude'), '#m1');
  assert.equal(accountType('claude-1'), 'claude-1', 'there is no claude-1: the first is claude');
  assert.equal(accountType('claude-10'), 'claude-10', 'nor a tenth');

  assert.equal(nextAccount('claude', { home }), 'claude-2');
  saveSub('claude-2', { refreshToken: 'r2', email: 'two@example.com' }, { home });
  saveSub('claude-4', { refreshToken: 'r4', email: 'four@example.com' }, { home });
  saveSub('codex-2', { refreshToken: 'c2' }, { home });
  assert.deepEqual(extraAccounts('claude', { home }), ['claude-2', 'claude-4'], 'its own type only, in order');
  assert.equal(nextAccount('claude', { home }), 'claude-3', 'the lowest free number');
  for (let n = 3; n <= 9; n += 1) saveSub(`claude-${n}`, { refreshToken: `r${n}` }, { home });
  assert.equal(nextAccount('claude', { home }), null, 'nine at most');

  saveSub('claude', { refreshToken: 'r1', email: 'One@Example.com' }, { home });
  assert.equal(sameAccountAs('claude-3', 'one@example.com', { home }), 'claude', 'an address, any case');
  assert.equal(sameAccountAs('claude-2', 'two@example.com', { home }), null, 'not itself');
  assert.equal(sameAccountAs('codex-2', 'one@example.com', { home }), null, 'not another type');
  assert.equal(sameAccountAs('claude-3', null, { home }), null, 'no address, nothing to compare');
});

test('a sign-in in flight is held per type, used once, and lapses', () => {
  let now = 1_000;
  beginSignIn('codex', 'codex-2', { now: () => now });
  assert.equal(takeSignIn('codex', { now: () => now }), 'codex-2');
  assert.equal(takeSignIn('codex', { now: () => now }), 'codex', 'used once: the next is the first account');
  beginSignIn('codex', 'codex-3', { now: () => now });
  now += 11 * 60_000;
  assert.equal(takeSignIn('codex', { now: () => now }), 'codex', 'ten minutes, as a consent page is waited on');
});

test('Add account signs a second Google account into #m2, a provider of its own beside #m1', async (t) => {
  const { agent, home, call } = await withAgent(t);
  saveSub('antigravity', { refreshToken: 'r-one', email: 'one@example.com' }, { home });
  const google = stubGoogle(t, { email: 'two@example.com' });

  const added = await call('/subs/antigravity/accounts', 'POST');
  assert.equal(added.status, 200);
  assert.equal(added.body.account, 'antigravity-2');
  assert.equal(added.body.handle, '#m2');
  assert.equal(new URL(added.body.authUrl).searchParams.get('prompt'), 'consent select_account', 'Google shows its account chooser');

  const done = await call('/subs/antigravity/callback?code=the-code');
  assert.equal(done.status, 200);
  assert.match(done.body, /Signed in to Google Antigravity IDE #m2/);
  assert.equal(readSub('antigravity-2', { home }).email, 'two@example.com');
  assert.equal(readSub('antigravity', { home }).email, 'one@example.com', '#m1 is untouched');
  assert.equal(readSub('antigravity', { home }).refreshToken, 'r-one');

  const subs = (await call('/subs')).body.subs.filter((s) => s.type === 'antigravity');
  assert.deepEqual(subs.map((s) => [s.id, s.handle, s.accounts, s.email]), [
    ['antigravity', '#m1', 2, 'one@example.com'],
    ['antigravity-2', '#m2', 2, 'two@example.com'],
  ]);

  const providers = (await call('/providers')).body.providers.map((p) => p.name);
  assert.equal(providers.indexOf('antigravity-2'), providers.indexOf('antigravity') + 1, 'listed right after #m1');
  const second = agent.ctx.providers.list().find((p) => p.name === 'antigravity-2');
  assert.equal(second.type, 'antigravity');
  assert.equal(second.handle, '#m2');
  assert.equal(second.connected, true);
  assert.equal(google.email, 'two@example.com');
});

test('one person is one account: the same address again is refused, and the slot left as it was', async (t) => {
  const { agent, home, call } = await withAgent(t);
  saveSub('antigravity', { refreshToken: 'r-one', email: 'one@example.com' }, { home });
  saveSub('antigravity-2', { refreshToken: 'r-two', email: 'two@example.com' }, { home });
  agent.ctx.providers.reload('antigravity-2');
  stubGoogle(t, { email: 'ONE@example.com' });

  // A new slot: nothing is written.
  assert.equal((await call('/subs/antigravity/accounts', 'POST')).body.account, 'antigravity-3');
  const refused = await call('/subs/antigravity/callback?code=c');
  assert.equal(refused.status, 400);
  assert.match(refused.body, /already Google Antigravity IDE #m1/);
  assert.equal(existsSync(join(home, 'subs', 'antigravity-3.json')), false);
  assert.ok(!agent.ctx.providers.list().some((p) => p.name === 'antigravity-3'));

  // An existing slot signed in again as #m1's person: #m2 keeps its own.
  assert.equal((await call('/subs/antigravity-2/login', 'POST')).status, 200);
  assert.equal((await call('/subs/antigravity/callback?code=c')).status, 400);
  const kept = readSub('antigravity-2', { home });
  assert.equal(kept.email, 'two@example.com');
  assert.equal(kept.refreshToken, 'r-two');
});

test('a callback with no Add account in flight is the first account, as before', async (t) => {
  const { home, call } = await withAgent(t);
  stubGoogle(t, { email: 'solo@example.com' });
  assert.equal((await call('/subs/antigravity/login', 'POST')).status, 200);
  assert.equal((await call('/subs/antigravity/callback?code=c')).status, 200);
  assert.equal(readSub('antigravity', { home }).email, 'solo@example.com');
  assert.deepEqual(extraAccounts('antigravity', { home }), []);
});

test('signing #m2 out removes it, and its provider leaves the picker', async (t) => {
  const { agent, home, call } = await withAgent(t);
  saveSub('claude', { refreshToken: 'r1', email: 'one@example.com' }, { home });
  saveSub('claude-2', { refreshToken: 'r2', email: 'two@example.com' }, { home });
  agent.ctx.providers.reload('claude-2');
  assert.ok(agent.ctx.providers.resolve('claude-2'));

  assert.equal((await call('/subs/claude-2/logout', 'POST')).status, 200);
  assert.equal(existsSync(join(home, 'subs', 'claude-2.json')), false);
  assert.equal(existsSync(join(home, 'subs', 'claude-2.disconnected')), false, 'no marker: it has no CLI file to hold off');
  assert.throws(() => agent.ctx.providers.resolve('claude-2'), /claude-2/);
  assert.ok(!(await call('/subs')).body.subs.some((s) => s.id === 'claude-2'));
  assert.equal(readSub('claude', { home }).email, 'one@example.com', '#m1 stays signed in');
});

test('an account that is not there is added, not signed into; and nine is the most', async (t) => {
  const { home, call } = await withAgent(t);
  const missing = await call('/subs/claude-4/login', 'POST');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'unknown_account');
  assert.match(missing.body.detail, /#m4/);
  assert.equal((await call('/subs/claude-2/accounts', 'POST')).status, 404, 'accounts are added to a type, not to an account');

  for (let n = 2; n <= 9; n += 1) saveSub(`claude-${n}`, { refreshToken: `r${n}` }, { home });
  const full = await call('/subs/claude/accounts', 'POST');
  assert.equal(full.status, 409);
  assert.equal(full.body.error, 'too_many_accounts');
});

test('each account keeps its own ticks, its own token and its own Refetch rule', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('antigravity', { refreshToken: 'r-one', email: 'one@example.com' }, { home });
  saveSub('antigravity-2', { refreshToken: 'r-two', email: 'two@example.com' }, { home });
  stubGoogle(t, { email: 'x@example.com' });

  setSubModels('antigravity', ['gemini-3.8-flash-high'], { home });
  assert.equal((await call('/subs/antigravity-2/models', 'PUT', { models: ['claude-opus-5-5-high'] })).status, 200);
  assert.deepEqual(subSelection('antigravity', { home }), ['gemini-3.8-flash-high']);
  assert.deepEqual(subSelection('antigravity-2', { home }), ['claude-opus-5-5-high']);

  forgetAccess({ home, account: 'antigravity' });
  forgetAccess({ home, account: 'antigravity-2' });
  assert.equal(await accessToken({ home }), 'access-for-r-one');
  assert.equal(await accessToken({ home, account: 'antigravity-2' }), 'access-for-r-two', 'not the cached one of #m1');
  assert.equal(await accessToken({ home }), 'access-for-r-one');

  saveSub('claude-2', { refreshToken: 'r2' }, { home });
  const refetch = await call('/subs/claude-2/refetch', 'POST');
  assert.equal(refetch.status, 400, 'a CLI holds one sign-in, and it is #m1’s');
  assert.equal((await call('/subs')).body.subs.find((s) => s.id === 'claude-2').cliFile, null);
});

test('a provider of #m2 reads #m2: connected, ticks and model list', (t) => {
  const home = tempHome(t);
  saveSub('claude-2', { refreshToken: 'r2', email: 'two@example.com' }, { home });
  setSubModels('claude-2', ['claude-opus-5'], { home });
  const second = createClaudeSubProvider({ name: 'claude-2', config: { account: 'claude-2', home } });
  const first = createClaudeSubProvider({ name: 'claude', config: { home } });
  assert.equal(second.connected, true);
  assert.equal(first.connected, false, '#m1 was never signed in here');
  assert.deepEqual(second.models.map((m) => m.id), ['claude-opus-5']);
});

test('the registry builds every signed-in account at start, from its type’s entry', (t) => {
  const home = tempHome(t);
  saveSub('codex-2', { refreshToken: 'c2', email: 'two@example.com' }, { home });
  saveSub('codex-3', { refreshToken: 'c3', email: 'three@example.com' }, { home });
  const registry = createRegistry({ home, providers: { codex: { model: 'gpt-5.6-luna' }, other: { type: 'local', model: 'x' } } });
  const names = registry.list().map((p) => p.name);
  assert.deepEqual(names.slice(names.indexOf('codex'), names.indexOf('codex') + 3), ['codex', 'codex-2', 'codex-3']);
  const third = registry.resolve('codex-3');
  assert.equal(third.type, 'codex');
  assert.equal(third.connected, true);
  assert.deepEqual(registry.list().filter((p) => p.type === 'codex').map((p) => p.handle), ['#m1', '#m2', '#m3']);
  assert.ok(readFileSync(join(home, 'subs', 'codex-2.json'), 'utf8'));
});

test('Codex and Claude hold a token per account, from each account’s own record', async (t) => {
  const home = tempHome(t);
  const codex = await import('../src/subs/codex/auth.js');
  const claude = await import('../src/subs/claude/auth.js');

  saveSub('codex', { refreshToken: 'cr1', accessToken: 'codex-one' }, { home });
  saveSub('codex-2', { refreshToken: 'cr2', accessToken: 'codex-two' }, { home });
  assert.equal(await codex.accessToken({ home }), 'codex-one');
  assert.equal(await codex.accessToken({ home, account: 'codex-2' }), 'codex-two');
  assert.equal(await codex.accessToken({ home }), 'codex-one', 'the second did not replace the first in the cache');

  // An address already read with this credential, so nothing asks Anthropic.
  const later = Date.now() + 3_600_000;
  const record = (refreshToken, accessToken) => ({
    refreshToken, accessToken, expiresAt: later, email: `${accessToken}@example.com`, emailFrom: claude.emailFingerprint(refreshToken),
  });
  saveSub('claude', record('lr1', 'claude-one'), { home });
  saveSub('claude-2', record('lr2', 'claude-two'), { home });
  assert.equal(await claude.accessToken({ home }), 'claude-one');
  assert.equal(await claude.accessToken({ home, account: 'claude-2' }), 'claude-two');

  claude.forgetAccess({ home, account: 'claude-2' });
  saveSub('claude-2', record('lr3', 'claude-three'), { home });
  assert.equal(await claude.accessToken({ home, account: 'claude-2' }), 'claude-three', 'forgetting #m2 re-reads #m2');
  assert.equal(await claude.accessToken({ home }), 'claude-one', 'and leaves #m1 as it was');
  codex.forgetAccess({ home, account: 'codex' });
  codex.forgetAccess({ home, account: 'codex-2' });
  claude.forgetAccess({ home, account: 'claude' });
  claude.forgetAccess({ home, account: 'claude-2' });
});
