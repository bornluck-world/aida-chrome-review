import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mergeCatalog, loadCatalog } from '../src/subs/catalog.js';
import { saveSub, readSub, subLimits, subCatalog, setSubLimits, setSubCatalog, hasSubSelection, importCliCredentials } from '../src/subs/store.js';

/*
 * A throwaway user home for the whole file. `readSub` builds a record from a
 * CLI's credential file under `os.homedir()` when `.aida` has none, and
 * without this it would find the developer's own and copy it into a temp dir.
 */
const made = [];
const tempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
let prior;
let userHome;
before(() => {
  prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  userHome = tempDir('aida-catalog-user-');
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
});
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/**
 * Refresh fetches the backend's model list and merges it into the file (D314):
 * the backend decides which models there are and what each holds, a model
 * added by hand stays, and when the backend cannot be reached the last list
 * it gave stands in for the hand-kept one.
 */

const answer = (models) => ({
  models,
  limits: Object.fromEntries(models.map((m) => [m, { contextTokens: 1000, fast: true }])),
});

test('the backend decides: new models in, retired ones out, listed ones take its values', () => {
  const saved = { old: { contextTokens: 1 }, kept: { contextTokens: 2 }, hand: { contextTokens: 3 } };
  const merged = mergeCatalog(saved, ['old', 'kept'], answer(['kept', 'fresh']));
  assert.deepEqual(merged.models, ['kept', 'fresh', 'hand']);
  assert.deepEqual(merged.limits, {
    kept: { contextTokens: 1000, fast: true },
    fresh: { contextTokens: 1000, fast: true },
    hand: { contextTokens: 3 },
  });
  assert.deepEqual(merged.added, ['fresh']);
  assert.deepEqual(merged.retired, ['old']);
});

test('a file with no catalog yet was the backend\'s, so whatever it no longer lists is retired', () => {
  const merged = mergeCatalog({ a: {}, b: {} }, null, answer(['b', 'c']));
  assert.deepEqual(merged.models, ['b', 'c']);
  assert.deepEqual([merged.added, merged.retired], [['c'], ['a']]);
});

test('a first answer is not news', () => {
  const merged = mergeCatalog(null, null, answer(['a', 'b']));
  assert.deepEqual([merged.models, merged.added, merged.retired], [['a', 'b'], [], []]);
});

function sub(reply) {
  const calls = [];
  return { calls, api: { fetchModels: async (token) => { calls.push(token); return reply(); } } };
}

test('loadCatalog saves the merge and the catalog in one go', async () => {
  const home = tempDir('aida-catalog-');
  saveSub('codex', { refreshToken: 'r' }, { home });
  const ctx = { config: { home } };
  let reply = answer(['gpt-6-luna', 'gpt-6.1-sol']);
  const codex = sub(() => reply);

  const first = await loadCatalog(ctx, 'codex', codex, 'tok');
  assert.equal(first.source, 'backend');
  assert.deepEqual(subCatalog('codex', { home }).models, ['gpt-6-luna', 'gpt-6.1-sol']);
  assert.ok(Number.isFinite(subCatalog('codex', { home }).at));
  assert.deepEqual(Object.keys(subLimits('codex', null, { home })), ['gpt-6-luna', 'gpt-6.1-sol']);

  setSubLimits('codex', { ...subLimits('codex', null, { home }), mine: { contextTokens: 5 } }, { home });
  reply = answer(['gpt-6.1-sol', 'gpt-7']);
  const second = await loadCatalog(ctx, 'codex', codex, 'tok');
  assert.deepEqual(second.models, ['gpt-6.1-sol', 'gpt-7', 'mine']);
  assert.deepEqual([second.added, second.retired], [['gpt-7'], ['gpt-6-luna']]);
  assert.deepEqual(Object.keys(subLimits('codex', null, { home })), ['gpt-6.1-sol', 'gpt-7', 'mine']);
  assert.deepEqual(subCatalog('codex', { home }).models, ['gpt-6.1-sol', 'gpt-7'], 'the hand-added model is not the backend\'s');
  assert.deepEqual(codex.calls, ['tok', 'tok']);
});

test('the backend unreachable: the last list it gave is shown, and nothing is saved', async () => {
  const home = tempDir('aida-catalog-');
  saveSub('codex', { refreshToken: 'r' }, { home });
  const ctx = { config: { home } };
  const builtin = { models: ['gpt-5.6-sol'], limits: { 'gpt-5.6-sol': { contextTokens: 1 } }, fallback: true };

  // Never had an answer: the hand-kept list is all there is.
  const never = await loadCatalog(ctx, 'codex', sub(() => builtin), null);
  assert.deepEqual([never.models, never.source, never.fallback], [['gpt-5.6-sol'], 'builtin', true]);
  assert.equal(subLimits('codex', null, { home }), null, 'a fallback is never saved (D307)');
  assert.equal(subCatalog('codex', { home }), null);

  setSubCatalog('codex', { catalog: ['gpt-6-luna'], limits: { 'gpt-6-luna': { contextTokens: 9, fast: true } } }, { home });
  const later = await loadCatalog(ctx, 'codex', sub(() => builtin), null);
  assert.deepEqual([later.models, later.source, later.fallback], [['gpt-6-luna'], 'saved', true]);
  assert.deepEqual(later.limits, { 'gpt-6-luna': { contextTokens: 9, fast: true } }, 'Fast survives');
  assert.deepEqual(subLimits('codex', null, { home }), later.limits, 'and the file is untouched');

  // An empty answer counts as no answer.
  const empty = await loadCatalog(ctx, 'codex', sub(() => ({ models: [], limits: {} })), 'tok');
  assert.equal(empty.source, 'saved');
});

test('a record made from a CLI\'s credential file carries no model list and no ticks', () => {
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  writeFileSync(join(userHome, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'r-fake', access_token: 'a-fake' } }));
  mkdirSync(join(userHome, '.claude'), { recursive: true });
  writeFileSync(join(userHome, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'r-fake' } }));
  for (const id of ['codex', 'claude']) {
    const home = tempDir('aida-catalog-');
    // Only Refetch makes one: reading a subscription copies nothing in.
    assert.equal(readSub(id, { home }), null, `${id}: no record until Refetch`);
    importCliCredentials(id, { home });
    const record = readSub(id, { home });
    assert.equal(record.refreshToken, 'r-fake', `${id} was made from the file`);
    assert.equal(record.models, undefined, `${id}: nothing ticked before the backend has been asked`);
    assert.equal(record.limits, undefined, `${id}: no hand-written list saved as the backend's`);
    assert.equal(hasSubSelection(id, { home }), false);
  }
});
