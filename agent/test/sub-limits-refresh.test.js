import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { saveSub, subLimits } from '../src/subs/store.js';
import { createLimitsRefresher, REFRESH_EVERY_MS } from '../src/subs/refresh.js';
import { createCodexProvider } from '../src/providers/codex.js';

/**
 * A subscription's saved model list fetched again when a ticked model has no
 * entry in it (D307): `gpt-6-luna` ticked, missing from the list, and so
 * offered with no Fast switch until the Subs tab happened to be opened.
 */

function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-limits-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-limits-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  });
  return home;
}

const STALE = { 'gpt-6-astra': { contextTokens: 272_000, maxOutputTokens: 128_000, fast: true } };
const FRESH = {
  'gpt-6-astra': { contextTokens: 272_000, maxOutputTokens: 128_000, fast: true },
  'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 128_000, fast: true },
  'gpt-6.1-sol': { contextTokens: 272_000, maxOutputTokens: 128_000, fast: true },
};

function kit(t, { reply = { models: Object.keys(FRESH), limits: FRESH }, limits = STALE } = {}) {
  const home = isolated(t);
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-astra', 'gpt-6-luna', 'gpt-6.1-sol'],
    limits,
  }, { home });
  const clock = { t: 1_000_000 };
  const fetched = [];
  const sub = {
    built: true,
    auth: { accessToken: async () => 'tok' },
    api: { fetchModels: async (token) => { fetched.push(token); return reply; } },
  };
  const ctx = {
    config: { home },
    subs: { get: (id) => (id === 'codex' ? sub : null), list: () => [{ id: 'codex', built: true, connected: true }, { id: 'claude', built: true, connected: false }] },
  };
  const refresher = createLimitsRefresher(ctx, { now: () => clock.t });
  return { home, clock, fetched, refresher };
}

test('a ticked model with no saved entry has the list fetched again, and Fast follows', async (t) => {
  const { home, fetched, refresher } = kit(t);
  const before = createCodexProvider({ config: { home } });
  assert.deepEqual(before.options.fastModels, ['gpt-6-astra'], 'the bug: luna and sol have no switch');
  assert.deepEqual(refresher.missing('codex'), ['gpt-6-luna', 'gpt-6.1-sol']);
  await refresher.check();
  assert.deepEqual(fetched, ['tok'], 'fetched once, with the subscription\'s token');
  assert.equal(subLimits('codex', 'gpt-6-luna', { home }).fast, true);
  assert.deepEqual(createCodexProvider({ config: { home } }).options.fastModels, ['gpt-6-astra', 'gpt-6-luna', 'gpt-6.1-sol']);
  assert.deepEqual(refresher.missing('codex'), []);
});

test('nothing missing, nothing fetched; and a failed fetch is not tried again for ten minutes', async (t) => {
  const whole = kit(t, { limits: FRESH });
  await whole.refresher.check();
  assert.deepEqual(whole.fetched, [], 'a complete list is left alone');

  const stuck = kit(t, { reply: { models: ['gpt-6-astra'], limits: STALE } });
  await stuck.refresher.check();
  assert.equal(stuck.fetched.length, 1);
  await stuck.refresher.check();
  stuck.clock.t += REFRESH_EVERY_MS - 1;
  await stuck.refresher.check();
  assert.equal(stuck.fetched.length, 1, 'still missing, but not asked again inside the window');
  stuck.clock.t += 1;
  await stuck.refresher.check();
  assert.equal(stuck.fetched.length, 2, 'asked again once the window has passed');
});

test('the hand-kept fallback is never saved: it would take Fast from every model', async (t) => {
  const { home, fetched, refresher } = kit(t, { reply: { models: ['gpt-6-luna'], limits: { 'gpt-6-luna': { contextTokens: 1 } }, fallback: true } });
  await refresher.check();
  assert.equal(fetched.length, 1);
  assert.deepEqual(subLimits('codex', null, { home }), STALE, 'what the backend last said stays');
  for (const file of ['../src/subs/codex/api.js', '../src/subs/claude/api.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    // A 401 rides on the same line (`unauthorized`), so match the mark, not the line's end.
    assert.match(src, /return \{ models, limits, fallback: true[ ,]/, `${file} marks its fallback`);
  }
  // Every road to the list goes through the one merge, which saves nothing on
  // a fallback (D314; tested in sub-catalog.test.js).
  const routes = readFileSync(new URL('../src/routes/subs.js', import.meta.url), 'utf8');
  assert.doesNotMatch(routes, /setSubLimits|fetchModels\(/, 'the routes never save or fetch a list themselves');
  assert.match(routes, /await loadCatalog\(ctx, req\.params\.id, sub, token\)/);
  assert.match(routes, /available \?\? await loadCatalog\(ctx, id, sub, token\)/);
});

test('asked at startup and on every providers read, without waiting', () => {
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(index, /ctx\.scheduler\.start\(\);\n[^\n]*\n  ctx\.subLimits\.check\(\);/);
  const providers = readFileSync(new URL('../src/routes/providers.js', import.meta.url), 'utf8');
  assert.match(providers, /router\.get\('\/providers', async \(req, res\) => \{[^]{0,300}?\n    ctx\.subLimits\?\.check\(\);/);
});
