import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { API_CATALOG, refreshApiCatalog, EFFORT_ORDER } from '../src/providers/api-catalog.js';

/**
 * The output cap is a separate number from the context window.
 *
 * Every OpenRouter model here declared none, so `max_tokens` fell through to a
 * flat 4,096 — on models with a million-token window and a real cap of
 * 128,000. A reply longer than that was cut off mid-sentence, and the only
 * sign was a `stopReason`.
 */
const hosted = () => Object.values(API_CATALOG).flatMap((preset) => preset.models ?? []);

test('every hosted model states what it will write, not only what it will read', () => {
  for (const model of hosted()) {
    assert.ok(Number.isInteger(model.maxOutputTokens) && model.maxOutputTokens > 0,
      `${model.id} has no maxOutputTokens, so it would fall through to 4,096`);
    // The cap is a fraction of the window, never the same number. A catalogue
    // that copied the window into it would be worse than the flat default.
    assert.ok(model.maxOutputTokens < model.contextTokens, `${model.id}`);
  }
});

test('a raised cap arrives from the vendor without an edit here', async () => {
  const before = API_CATALOG.openrouter.models[0].maxOutputTokens;
  const raised = before + 1_000;
  const { updated } = await refreshApiCatalog({
    fetchImpl: async () => new Response(JSON.stringify({
      data: API_CATALOG.openrouter.models.map((m) => ({
        id: m.id,
        top_provider: { max_completion_tokens: m === API_CATALOG.openrouter.models[0] ? raised : m.maxOutputTokens },
      })),
    }), { status: 200 }),
  });

  assert.deepEqual(updated, [{ id: API_CATALOG.openrouter.models[0].id, was: before, now: raised }]);
  assert.equal(API_CATALOG.openrouter.models[0].maxOutputTokens, raised);
  API_CATALOG.openrouter.models[0].maxOutputTokens = before;
});

test('a vendor that answers with nothing useful leaves the measured value alone', async () => {
  // Absent is not zero. `max_completion_tokens` is optional on their side and
  // null for some routes, and a null read as a cap would be a model that can
  // emit nothing at all.
  const before = hosted().map((m) => m.maxOutputTokens);
  for (const body of ['{"data":[]}', '{"data":[{"id":"openai/gpt-5.6-luna","top_provider":{}}]}',
    '{"data":[{"id":"openai/gpt-5.6-luna","top_provider":{"max_completion_tokens":null}}]}',
    '{"data":[{"id":"openai/gpt-5.6-luna","top_provider":{"max_completion_tokens":0}}]}']) {
    const { updated } = await refreshApiCatalog({ fetchImpl: async () => new Response(body, { status: 200 }) });
    assert.deepEqual(updated, [], body);
  }
  assert.deepEqual(hosted().map((m) => m.maxOutputTokens), before);
});

test('a refresh that cannot run is a log line, never a startup failure', async () => {
  // It refines numbers that already exist. An agent that will not start
  // because a public listing was unreachable would be a worse trade than a
  // cap that is a week out of date.
  const before = hosted().map((m) => m.maxOutputTokens);
  const said = [];
  for (const fetchImpl of [
    async () => { throw new Error('getaddrinfo ENOTFOUND'); },
    async () => new Response('nope', { status: 503 }),
    async () => new Response('not json', { status: 200 }),
  ]) {
    const answer = await refreshApiCatalog({ fetchImpl, log: { info: (...a) => said.push(a) } });
    assert.deepEqual(answer.updated, []);
    assert.ok(answer.why, 'it says why');
  }
  assert.equal(said.length, 3, 'and says so once each');
  assert.deepEqual(hosted().map((m) => m.maxOutputTokens), before);
});

test('no key is spent on the listing', () => {
  const src = readFileSync(new URL('../src/providers/api-catalog.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export async function refreshApiCatalog'));
  assert.ok(!/authorization|apiKey|Bearer/i.test(fn), 'the models listing is public');
});

test('the OpenRouter shortlist says what each model can see and do', () => {
  // Read from `input_modalities` and `supported_parameters` in that vendor's
  // own listing, which is what the comment above the list promises. Fields a
  // caller branches on, so an absent one is a wrong answer and not a missing
  // one: the panel hides the attach control on a model that cannot see.
  for (const model of API_CATALOG.openrouter.models) {
    assert.equal(typeof model.images, 'boolean', `${model.id} does not say whether it can see`);
    assert.equal(typeof model.tools, 'boolean', `${model.id} does not say whether it can call a tool`);
  }
});

test('every OpenRouter model says its price, window, output cap and when it was priced (D608)', () => {
  for (const model of API_CATALOG.openrouter.models) {
    assert.ok(Number.isFinite(model.pricePerM?.in) && Number.isFinite(model.pricePerM?.out), `${model.id} has no price`);
    assert.match(model.pricedAt ?? '', /^\d{4}-\d{2}-\d{2}$/, `${model.id} does not say when it was priced`);
    assert.ok(Number.isInteger(model.contextTokens) && model.contextTokens > 0, `${model.id} has no window`);
    assert.ok(Number.isInteger(model.maxOutputTokens) && model.maxOutputTokens > 0, `${model.id} has no output cap`);
    assert.equal(typeof model.label, 'string', `${model.id} has no label`);
  }
  assert.equal(API_CATALOG.openrouter.model, 'deepseek/deepseek-v4.1-flash-1017', 'the default stays DeepSeek V4.1 Flash 1017 (D608)');
});

test('an effort ladder is cheapest-first, and its default is a rung on it', () => {
  // A preset may offer no ladder at all — a provider that says nothing about
  // reasoning has nothing sent for it. One that does has to be ordered, or
  // `lowestEffort` does not mean what it says; and a default the model does not
  // offer is [D77]'s failure, where the dropdown finds nothing to select and
  // shows its first option instead.
  for (const model of hosted().filter((m) => m.efforts)) {
    assert.ok(Array.isArray(model.efforts) && model.efforts.length > 0, `${model.id}`);
    const order = model.efforts.map((rung) => EFFORT_ORDER.indexOf(rung));
    assert.ok(!order.includes(-1), `${model.id} names a rung the ladder does not have`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${model.id} lists its rungs out of order`);
    assert.ok(
      model.efforts.includes(model.defaultEffort),
      `${model.id} defaults to ${model.defaultEffort}, which is not one of its rungs`,
    );
  }
});
