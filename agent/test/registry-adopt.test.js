import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { saveSub, setSubModels } from '../src/subs/store.js';
import { createRegistry } from '../src/providers/index.js';

/**
 * An account record copied into `.aida/subs/` by hand (D495) is offered in the
 * model picker once the Live mark is pressed, without a restart; one deleted
 * there by hand stops being offered.
 *
 * The user's home is an empty folder for this whole file, so nothing here can
 * read a CLI's real sign-in.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-adopt-user-'));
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
  const home = mkdtempSync(join(tmpdir(), 'aida-adopt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A record with a live access token, so nothing asks a provider for one. */
const record = (n) => ({ refreshToken: `r-${n}`, accessToken: `a-${n}`, expiresAt: Date.now() + 3_600_000, email: `${n}@example.com` });
const names = (registry) => registry.list().map((p) => p.name);

test('an account whose record arrives after start is built, with its ticks as its models', (t) => {
  const home = tempHome(t);
  const registry = createRegistry({ home, providers: { claude: {} } });
  assert.ok(!names(registry).includes('claude-2'), 'not there before the file is');

  // As a copy from another PC lands: a record with its ticks already in it.
  saveSub('claude-2', record('two'), { home });
  setSubModels('claude-2', ['claude-opus-5-5', 'claude-sonnet-5-5'], { home });
  assert.ok(!names(registry).includes('claude-2'), 'and nothing picks it up by itself');

  assert.deepEqual(registry.adoptAccounts(), { added: ['claude-2'], dropped: [] });
  const two = registry.list().find((p) => p.name === 'claude-2');
  assert.ok(two, 'offered now');
  assert.equal(two.handle, '#m2');
  assert.equal(two.connected, true);
  assert.deepEqual(two.models.map((m) => m?.id ?? m), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  // In account order, straight after its type.
  assert.deepEqual(names(registry).filter((n) => n.startsWith('claude')), ['claude', 'claude-2']);

  // Ticks changed in the file afterwards show on the next read, unrebuilt.
  setSubModels('claude-2', ['claude-haiku-5-5'], { home });
  assert.deepEqual(registry.list().find((p) => p.name === 'claude-2').models.map((m) => m?.id ?? m), ['claude-haiku-5-5']);

  // A second look finds nothing new, and does not rebuild what is there.
  const built = registry.resolve('claude-2');
  assert.deepEqual(registry.adoptAccounts(), { added: [], dropped: [] });
  assert.equal(registry.resolve('claude-2'), built);
});

test('an account whose record file is gone is dropped; #m1 and a record that will not parse are kept', (t) => {
  const home = tempHome(t);
  for (const id of ['claude', 'claude-2', 'codex-2', 'codex-3']) saveSub(id, record(id), { home });
  const registry = createRegistry({ home, providers: { claude: {}, codex: {} } });
  assert.ok(['claude-2', 'codex-2', 'codex-3'].every((n) => names(registry).includes(n)));

  rmSync(join(home, 'subs', 'claude-2.json'));
  rmSync(join(home, 'subs', 'claude.json'));
  // Half-written, as a copy in progress might be: still a file, so still offered.
  writeFileSync(join(home, 'subs', 'codex-3.json'), '{"refreshTo');

  assert.deepEqual(registry.adoptAccounts(), { added: [], dropped: ['claude-2'] });
  assert.ok(!names(registry).includes('claude-2'));
  assert.ok(names(registry).includes('claude'), '#m1 is configured, not adopted');
  assert.ok(names(registry).includes('codex-2'));
  assert.ok(names(registry).includes('codex-3'));
});

test('a record with no token is not taken in, and a provider that is not an account is never dropped', (t) => {
  const home = tempHome(t);
  const registry = createRegistry({ home, providers: { claude: {}, other: { type: 'local', model: 'x' } } });
  saveSub('claude-2', record('two'), { home });
  writeFileSync(join(home, 'subs', 'claude-3.json'), JSON.stringify({ models: ['claude-opus-5-5'] }));

  assert.deepEqual(registry.adoptAccounts(), { added: ['claude-2'], dropped: [] });
  assert.ok(!names(registry).includes('claude-3'));
  assert.ok(names(registry).includes('other'));
});

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, method = 'POST') => {
    const res = await agent.fetch(path, { method, headers: auth });
    return { status: res.status, body: await res.json() };
  };
  return { agent, home: agent.ctx.config.home, call };
}

test('POST /providers/rescan offers a copied account and names it by handle; /providers then lists it', async (t) => {
  const { home, call } = await withAgent(t);
  saveSub('codex-2', record('two'), { home });
  setSubModels('codex-2', ['gpt-6-luna'], { home });

  const before = await call('/providers', 'GET');
  assert.ok(!before.body.providers.some((p) => p.name === 'codex-2'));

  const res = await call('/providers/rescan');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { added: [{ id: 'codex-2', handle: '#m2' }], dropped: [] });

  const listed = (await call('/providers', 'GET')).body.providers.find((p) => p.name === 'codex-2');
  assert.ok(listed, 'in the list the picker is drawn from');
  assert.deepEqual(listed.models.map((m) => m?.id ?? m), ['gpt-6-luna']);

  // Nothing new on a second press.
  assert.deepEqual((await call('/providers/rescan')).body, { added: [], dropped: [] });
});

test('a dropped account loses its cached token too, so a record copied back is read afresh', async (t) => {
  const { agent, home, call } = await withAgent(t);
  saveSub('codex-2', record('two'), { home });
  await call('/providers/rescan');
  rmSync(join(home, 'subs', 'codex-2.json'));

  const forgotten = [];
  const real = agent.ctx.subs.get.bind(agent.ctx.subs);
  t.mock.method(agent.ctx.subs, 'get', (id) => {
    const sub = real(id);
    return id === 'codex-2' ? { ...sub, auth: { ...sub.auth, forgetAccess: (opts) => forgotten.push(opts) } } : sub;
  });

  const res = await call('/providers/rescan');
  assert.deepEqual(res.body, { added: [], dropped: [{ id: 'codex-2', handle: '#m2' }] });
  assert.deepEqual(forgotten, [{ home, account: 'codex-2' }]);
  assert.ok(!(await call('/providers', 'GET')).body.providers.some((p) => p.name === 'codex-2'));
});
