import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readSub, saveSub, setSubModels, subEnabled, setSubEnabled, swapSubs } from '../src/subs/store.js';

/**
 * D496: any account can be switched off on its card, and is then not offered
 * in the model pickers; and Add account says which `#mN` it adds next.
 *
 * The user's home is an empty folder for this whole file, so nothing here can
 * read a CLI's real sign-in.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-enabled-user-'));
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
  const home = mkdtempSync(join(tmpdir(), 'aida-enabled-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A record with a live access token, so nothing asks a provider for one. */
const record = (n) => ({ refreshToken: `r-${n}`, accessToken: `a-${n}`, expiresAt: Date.now() + 3_600_000, email: `${n}@example.com` });
const raw = (home, id) => JSON.parse(readFileSync(join(home, 'subs', `${id}.json`), 'utf8'));

test('an account is enabled until switched off, and the flag is kept in its own record', (t) => {
  const home = tempHome(t);
  saveSub('claude-2', record('two'), { home });
  assert.equal(subEnabled('claude-2', { home }), true, 'a record written before D496 has no flag');
  assert.ok(!('disabled' in raw(home, 'claude-2')));

  assert.equal(setSubEnabled('claude-2', false, { home }), false);
  assert.equal(raw(home, 'claude-2').disabled, true);
  assert.equal(subEnabled('claude-2', { home }), false);
  assert.equal(raw(home, 'claude-2').refreshToken, 'r-two', 'nothing else in the record changes');

  // Signing in again keeps it: it is a choice about the account, not the token.
  saveSub('claude-2', { ...record('two'), refreshToken: 'r-two-again' }, { home });
  assert.equal(subEnabled('claude-2', { home }), false);

  assert.equal(setSubEnabled('claude-2', true, { home }), true);
  assert.ok(!('disabled' in raw(home, 'claude-2')), 'removed, not written as false');
  assert.equal(subEnabled('claude-2', { home }), true);

  assert.equal(setSubEnabled('claude-3', false, { home }), null, 'no record, nothing to keep it in');
  assert.equal(readSub('claude-3', { home }), null);
  assert.equal(subEnabled('claude-3', { home }), true);
});

test('Swap moves the flag with the account it belongs to', (t) => {
  const home = tempHome(t);
  saveSub('codex', record('one'), { home });
  saveSub('codex-2', record('two'), { home });
  setSubEnabled('codex-2', false, { home });
  swapSubs('codex', 'codex-2', { home });
  assert.equal(subEnabled('codex', { home }), false);
  assert.equal(readSub('codex', { home }).email, 'two@example.com');
  assert.equal(subEnabled('codex-2', { home }), true);
});

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const call = async (path, method = 'GET', body) => {
    const res = await agent.fetch(path, { method, headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  return { agent, home: agent.ctx.config.home, call };
}

const subsOf = async (call) => (await call('/subs')).body.subs;
const entry = (subs, id) => subs.find((s) => s.id === id);

test('/subs says which #mN Add account adds next, on the first account only, and null when full', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('claude', record('one'), { home });
  assert.deepEqual(entry(await subsOf(call), 'claude').next, { id: 'claude-2', handle: '#m2' });
  // Signed out, #m1 still says what would come next; the panel greys it.
  assert.deepEqual(entry(await subsOf(call), 'codex').next, { id: 'codex-2', handle: '#m2' });

  saveSub('claude-2', record('two'), { home });
  saveSub('claude-3', record('three'), { home });
  let subs = await subsOf(call);
  assert.deepEqual(entry(subs, 'claude').next, { id: 'claude-4', handle: '#m4' });
  assert.ok(!('next' in entry(subs, 'claude-2')), 'an account past the first adds nothing');

  // The lowest free number: a removed #m2 is filled first.
  rmSync(join(home, 'subs', 'claude-2.json'));
  assert.deepEqual(entry(await subsOf(call), 'claude').next, { id: 'claude-2', handle: '#m2' });

  for (let n = 2; n <= 9; n += 1) saveSub(`claude-${n}`, record(`n${n}`), { home });
  assert.equal(entry(await subsOf(call), 'claude').next, null);
});

test('PUT /subs/:id/enabled switches an account off and on; /subs and /providers both say so', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('codex', record('one'), { home });
  saveSub('codex-2', record('two'), { home });
  setSubModels('codex-2', ['gpt-6-luna'], { home });
  await call('/providers/rescan', 'POST');

  let subs = await subsOf(call);
  assert.equal(entry(subs, 'codex-2').enabled, true);
  assert.equal(entry(subs, 'codex').enabled, true);

  const off = await call('/subs/codex-2/enabled', 'PUT', { enabled: false });
  assert.deepEqual(off, { status: 200, body: { enabled: false } });
  subs = await subsOf(call);
  assert.equal(entry(subs, 'codex-2').enabled, false);
  assert.equal(entry(subs, 'codex-2').connected, true, 'still signed in');

  let providers = (await call('/providers')).body.providers;
  assert.equal(providers.find((p) => p.name === 'codex-2').enabled, false);
  assert.equal(providers.find((p) => p.name === 'codex').enabled, true);
  assert.deepEqual(providers.find((p) => p.name === 'codex-2').models.map((m) => m?.id ?? m), ['gpt-6-luna'], 'still built, models and all: a chat on it goes on');
  assert.ok(providers.filter((p) => p.type === 'local').every((p) => !('enabled' in p)), 'only accounts carry it');

  // #m1 too.
  assert.equal((await call('/subs/codex/enabled', 'PUT', { enabled: false })).body.enabled, false);
  assert.equal((await call('/subs/codex-2/enabled', 'PUT', { enabled: true })).body.enabled, true);
  providers = (await call('/providers')).body.providers;
  assert.equal(providers.find((p) => p.name === 'codex').enabled, false);
  assert.equal(providers.find((p) => p.name === 'codex-2').enabled, true);
});

test('the enabled route refuses a bad body, an account with no record and an unknown subscription', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('claude', record('one'), { home });

  const bad = await call('/subs/claude/enabled', 'PUT', { enabled: 'no' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_request');
  assert.equal(subEnabled('claude', { home }), true);

  const none = await call('/subs/claude-2/enabled', 'PUT', { enabled: false });
  assert.equal(none.status, 409);
  assert.equal(none.body.error, 'not_connected');
  assert.match(none.body.detail, /#m2 is not signed in/);
  assert.equal(readSub('claude-2', { home }), null, 'no record made for it');

  const unknown = await call('/subs/nope/enabled', 'PUT', { enabled: false });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'unknown_subscription');
});

test('Antigravity accounts start off; a choice made on one is written out and kept (D510)', (t) => {
  const home = tempHome(t);
  saveSub('antigravity-cli-2', record('two'), { home });
  assert.equal(subEnabled('antigravity-cli-2', { home, byDefault: false }), false, 'no flag reads the default');
  assert.equal(subEnabled('antigravity-cli-2', { home }), true, 'and the default is on unless said');

  assert.equal(setSubEnabled('antigravity-cli-2', true, { home, byDefault: false }), true);
  assert.equal(raw(home, 'antigravity-cli-2').disabled, false, 'written as false, so the default does not undo it');
  assert.equal(subEnabled('antigravity-cli-2', { home, byDefault: false }), true);
  saveSub('antigravity-cli-2', { ...record('two'), refreshToken: 'r-two-again' }, { home });
  assert.equal(subEnabled('antigravity-cli-2', { home, byDefault: false }), true, 'kept across a sign-in');

  assert.equal(setSubEnabled('antigravity-cli-2', false, { home, byDefault: false }), false);
  assert.equal(raw(home, 'antigravity-cli-2').disabled, true);
  assert.equal(subEnabled('antigravity-cli-2', { home, byDefault: true }), false, 'an explicit flag wins over either default');
  assert.equal(subEnabled('antigravity-3', { home, byDefault: false }), false, 'no record reads the default too');
});

test('/subs and /providers say the Antigravity IDE and CLI are off until ticked; Codex and Claude are on (D510)', async (t) => {
  const { home, call } = await withAgent(t);
  for (const id of ['antigravity', 'antigravity-cli', 'antigravity-2', 'codex', 'claude']) saveSub(id, record(id), { home });
  await call('/providers/rescan', 'POST');

  let subs = await subsOf(call);
  for (const id of ['antigravity', 'antigravity-cli', 'antigravity-2']) assert.equal(entry(subs, id).enabled, false, id);
  for (const id of ['codex', 'claude']) assert.equal(entry(subs, id).enabled, true, id);
  let providers = (await call('/providers')).body.providers;
  const enabledOf = (name) => providers.find((p) => p.name === name).enabled;
  for (const id of ['antigravity', 'antigravity-cli', 'antigravity-2']) assert.equal(enabledOf(id), false, id);
  for (const id of ['codex', 'claude']) assert.equal(enabledOf(id), true, id);

  // Ticked on its card: written out, and on everywhere.
  assert.deepEqual((await call('/subs/antigravity-2/enabled', 'PUT', { enabled: true })).body, { enabled: true });
  assert.equal(raw(home, 'antigravity-2').disabled, false);
  assert.equal(entry(await subsOf(call), 'antigravity-2').enabled, true);
  providers = (await call('/providers')).body.providers;
  assert.equal(enabledOf('antigravity-2'), true);
  assert.equal(enabledOf('antigravity'), false, 'only the one ticked');

  // Codex keeps D496's shape: unticked then ticked leaves no flag.
  await call('/subs/codex/enabled', 'PUT', { enabled: false });
  await call('/subs/codex/enabled', 'PUT', { enabled: true });
  assert.ok(!('disabled' in raw(home, 'codex')));

  // A signed-out Antigravity card reads off as well; Codex's on.
  rmSync(join(home, 'subs', 'antigravity-cli.json'));
  subs = await subsOf(call);
  assert.equal(entry(subs, 'antigravity-cli').enabled, false);
});

test('every Antigravity account carries the appeal form; Codex and Claude carry none (D510)', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('antigravity-cli', record('one'), { home });
  saveSub('antigravity-cli-2', record('two'), { home });
  const subs = await subsOf(call);
  for (const id of ['antigravity', 'antigravity-cli', 'antigravity-cli-2']) {
    assert.equal(entry(subs, id).appealUrl, 'https://forms.gle/hGzM9MEUv2azZsrb9', id);
  }
  for (const id of ['codex', 'claude']) assert.ok(!('appealUrl' in entry(subs, id)), id);
});
