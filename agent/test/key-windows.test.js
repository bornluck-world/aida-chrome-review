import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openaiWindow, keyBudget, KEY_BUDGET_FALLBACK, WINDOW_TABLE, WINDOWS_PAGE, WINDOWS_READ } from '../src/providers/key-windows.js';
import { publicKey, writeKey } from '../src/providers/api-keys.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { setSelectedModels } from '../src/providers/selection.js';

/**
 * A key's models with their context window and output ceiling (D387): from
 * Google's own list, and from OpenAI's model pages, which its API does not say.
 */

const KEY = ['sk', 'proj', 'windowtest'.repeat(3)].join('-');

test('an OpenAI model\'s window is its page\'s, by the id it prints or a dated snapshot of it', () => {
  assert.deepEqual(openaiWindow('gpt-5.5'), { context: 1_050_000, output: 128_000 });
  assert.deepEqual(openaiWindow('gpt-6-astra'), { context: 1_050_000, output: 128_000, input: 922_000 });
  // Read again on 2 Dec 2026 (D534): GPT-6.2 added, a 922K input limit on every GPT-6 and GPT-5.6.
  for (const id of ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) {
    assert.deepEqual(openaiWindow(id), { context: 1_050_000, output: 128_000, input: 922_000 }, id);
  }
  assert.deepEqual(openaiWindow('gpt-audio-1.5'), { context: 128_000, output: 16_384 });
  assert.equal(WINDOWS_READ, '2026-12-15', 'read again on 15 Dec (D642): GPT-6.3 Astra added');
  assert.deepEqual(openaiWindow('gpt-5.4-mini-2026-03-17'), { context: 400_000, output: 128_000, input: 272_000 });
  assert.equal(openaiWindow('gpt-5-pro'), null, 'shut down on 11 Dec, taken out (D642)');
  assert.equal(openaiWindow('gpt-5.4-2026-03-05').context, 1_050_000, 'gpt-5.4, not gpt-5.4-mini');
  for (const id of ['gpt-5-search-api', 'gpt-5.4-minix', 'gpt-5.4-mini-2026-03', 'gpt-4o-2024', 'gpt-image-2', 'text-embedding-3-small', 'constructor', undefined]) {
    assert.equal(openaiWindow(id), null, String(id));
  }
});

test('every row is a sane window: output and any input limit inside it', () => {
  for (const [id, row] of Object.entries(WINDOW_TABLE)) {
    assert.ok(Number.isInteger(row.context) && row.context > 0, id);
    assert.ok(Number.isInteger(row.output) && row.output > 0 && row.output <= row.context, id);
    if (row.input) assert.ok(row.input < row.context, id);
  }
});

test('a key\'s card has each model\'s window: Google\'s list for a Google key, the pages for an OpenAI key', () => {
  const openai = publicKey({
    id: 'openai-x', label: 'X', vendor: 'openai', key: KEY,
    models: [{ id: 'gpt-5.4-mini' }, { id: 'gpt-5.5-2026-04-23' }, { id: 'gpt-image-2' }],
  });
  assert.deepEqual(openai.models.map((m) => [m.contextTokens, m.maxOutputTokens, m.maxInputTokens]), [
    [400_000, 128_000, 272_000],
    [1_050_000, 128_000, undefined],
    [undefined, undefined, undefined],
  ]);
  assert.deepEqual(openai.windows, { page: WINDOWS_PAGE, read: WINDOWS_READ });
  const google = publicKey({
    id: 'google-x', label: 'G', vendor: 'google', key: 'k',
    models: [{ id: 'gemini-3.8-flash', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536 }, { id: 'aqa' }],
  });
  assert.deepEqual([google.models[0].contextTokens, google.models[0].maxOutputTokens], [1_048_576, 65_536]);
  assert.equal('contextTokens' in google.models[1], false);
  assert.deepEqual(google.windows, { list: true, from: 'Google' }, 'whose list, said since OpenRouter has one too (D416)');
  // A Google model's window is never looked up in OpenAI's table.
  const named = publicKey({ id: 'google-y', label: 'G', vendor: 'google', key: 'k', models: [{ id: 'gpt-5.5' }] });
  assert.equal('contextTokens' in named.models[0], false);
});

test('a turn through an OpenAI key budgets by its model\'s page, no more than the long-prompt line where the price doubles (D541)', (t) => {
  // A long-prompt price: capped at 272K, whatever the window.
  assert.equal(keyBudget('gpt-6.1-sol'), 272_000, 'a 1,050,000 window, 922K in');
  assert.equal(keyBudget('gpt-5.5'), 272_000);
  assert.equal(keyBudget('gpt-6.2-astra-2026-11-20'), 272_000, 'a snapshot as its model');
  // None: the most a request may be.
  assert.equal(keyBudget('gpt-4.1'), 1_047_576);
  assert.equal(keyBudget('gpt-5.2'), 400_000);
  assert.equal(keyBudget('gpt-5.4-mini'), 272_000, 'its input limit');
  assert.equal(keyBudget('gpt-4o'), 128_000);
  assert.equal(keyBudget('o3'), null, 'shut down on 11 Dec (D642)');
  assert.equal(keyBudget('gpt-made-up'), null);
  assert.equal(KEY_BUDGET_FALLBACK, 128_000);

  const dir = mkdtempSync(join(tmpdir(), 'aida-keywindows-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: KEY, models: [{ id: 'gpt-5.5' }, { id: 'gpt-4.1' }, { id: 'gpt-made-up' }] }, { home: dir });
  setSelectedModels('openai-x', ['gpt-5.5', 'gpt-4.1', 'gpt-made-up'], { home: dir });
  const provider = createCodexProvider({ name: 'openai-x', config: { home: dir, platform: true } });
  assert.equal(provider.contextTokens, 272_000, 'the first ticked, gpt-5.5');
  assert.deepEqual(provider.models, [
    { id: 'gpt-5.5', vendor: 'openai', contextTokens: 272_000 },
    { id: 'gpt-4.1', vendor: 'openai', contextTokens: 1_047_576 },
    { id: 'gpt-made-up', vendor: 'openai', contextTokens: 128_000 },
  ]);
  // The card says it too.
  const card = publicKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: KEY, models: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-4o' }] });
  assert.deepEqual(card.models.map((m) => m.budgetTokens), [272_000, 128_000]);
});
