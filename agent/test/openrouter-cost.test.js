import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { addUsage, billedOf, countedOf, newSpend } from '../src/chat/spend.js';
import { billedCost } from '../src/chat/cost.js';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * D634: a reply and a compaction through OpenRouter say what they cost. Not
 * from a price table: OpenRouter's `usage.cost` on every request is the
 * amount it billed, added up over the turn's requests (tool rounds and
 * continuations too) and over a compaction's parts.
 */

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≈ ${b}`);

/* ---------- the adapter ---------- */

function sse(chunks) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const delta = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });

async function run(provider, responses, args) {
  const real = globalThis.fetch;
  let call = 0;
  globalThis.fetch = async () => responses[Math.min(call++, responses.length - 1)]();
  try {
    const events = [];
    for await (const e of provider.stream(args)) events.push(e);
    return events;
  } finally {
    globalThis.fetch = real;
  }
}

const router = () => createOpenAICompatProvider({
  name: 'or-key',
  apiKey: 'sk-or-test',
  config: { baseUrl: 'https://openrouter.ai/api/v1', vendor: 'openrouter', model: 'm', models: [{ id: 'm', tools: true }] },
});
const tool = [{ name: 'run_powershell', description: 'run', input_schema: { type: 'object' } }];

test('the adapter adds up what OpenRouter billed over every request of a turn, BYOK upstream included', async () => {
  const events = await run(router(), [
    () => sse([
      delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_powershell', arguments: '{"command":"ls"}' } }] }),
      delta({}, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, cost: 0.0012 } },
    ]),
    () => sse([
      delta({ content: 'Done' }),
      delta({}, 'stop'),
      // On the user's own provider key, OpenRouter's fee plus the provider's bill.
      { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 30, cost: 0.0001, is_byok: true, cost_details: { upstream_inference_cost: 0.002 } } },
    ]),
  ], { messages: [{ role: 'user', content: 'run it' }], tools: tool, executeTool: async () => ({ content: 'out' }) });
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  near(done.usage.turnBilledUsd, 0.0012 + 0.0001 + 0.002);
  assert.equal(done.usage.turnBilledCalls, 2);
  assert.equal(done.usage.turnCalls, 2);
});

test('a request OpenRouter gave no cost for is not counted; another gateway\'s `cost` is not read', async () => {
  const none = await run(router(), [() => sse([delta({ content: 'hi' }), delta({}, 'stop'), { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }])], { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(none.at(-1).usage.turnBilledUsd, undefined);

  const other = createOpenAICompatProvider({ name: 'gw', apiKey: 'k', config: { baseUrl: 'https://gateway.example/v1', model: 'm' } });
  const events = await run(other, [() => sse([delta({ content: 'hi' }), delta({}, 'stop'), { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, cost: 5 } }])], { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(events.at(-1).usage.turnBilledUsd, undefined);
});

/* ---------- the count and the cost ---------- */

test('a count keeps the billed amount beside its tokens, and says when only some calls were billed', () => {
  const all = newSpend();
  addUsage(all, { prompt_tokens: 100, completion_tokens: 10, turnCalls: 2, turnBilledUsd: 0.003, turnBilledCalls: 2 });
  addUsage(all, { prompt_tokens: 50, completion_tokens: 5, turnBilledUsd: 0.001 });
  assert.deepEqual(billedOf(all), { usd: 0.004, partial: false });
  // The amount is not part of what is kept: the cost is.
  assert.equal(countedOf(all).billed, undefined);

  const some = newSpend();
  addUsage(some, { prompt_tokens: 100, completion_tokens: 10, turnCalls: 3, turnBilledUsd: 0.002, turnBilledCalls: 2 });
  assert.deepEqual(billedOf(some), { usd: 0.002, partial: true });

  const unsaid = newSpend();
  addUsage(unsaid, { prompt_tokens: 100, completion_tokens: 10 });
  assert.equal(billedOf(unsaid), null);

  assert.deepEqual(billedCost({ usd: 0.004, partial: false }, { model: 'm' }), { usd: 0.004, vendor: 'openrouter', model: 'm' });
  assert.deepEqual(billedCost({ usd: 0.002, partial: true }, { model: 'm' }), { usd: 0.002, vendor: 'openrouter', model: 'm', approx: true });
  assert.equal(billedCost(null), null);
});

/* ---------- through the agent ---------- */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1, default: provider,
    resolve: (name) => { if (name && name !== provider.name) throw new ProviderError('unknown_provider', 'no'); return provider; },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

test('a reply through OpenRouter carries what it billed on done and on the stored reply', async (t) => {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const model = 'openai/gpt-5.6-luna';
  withProvider(agent, {
    name: 'or-key', type: 'openrouter-key', model, supportsTools: false,
    async *stream() {
      yield { type: 'text', text: 'hi' };
      yield { type: 'done', stopReason: 'end_turn', usage: { prompt_tokens: 1_000, completion_tokens: 20, turnPrompt: 1_500, turnCompletion: 30, turnCalls: 2, turnBilledUsd: 0.0042, turnBilledCalls: 2 } };
    },
    async test() { return { ok: true }; },
  });
  const s = agent.ctx.sessions.create({ title: 'Cost' });
  const res = await agent.fetch('/chat', {
    method: 'POST', headers: auth(agent),
    body: JSON.stringify({ sessionId: s.id, messageId: 'm-r1', model, question: { id: 'm-q1', content: 'hi' }, messages: [{ role: 'user', content: 'hi' }] }),
  });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
  await agent.ctx.sessions.flushAll();
  const done = events.find((e) => e.type === 'done');
  assert.deepEqual(done.spend.cost, { usd: 0.0042, vendor: 'openrouter', model });
  const reply = agent.ctx.sessions.get(s.id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.spend.cost, done.spend.cost);
  // And a saved one passes the check a saved reply's cost gets.
  const saved = await agent.fetch(`/sessions/${s.id}`, {
    method: 'PATCH', headers: auth(agent),
    body: JSON.stringify({ messages: [{ id: 'm-1', role: 'assistant', content: 'x', spend: { in: 1, out: 1, cost: { usd: 0.0042, vendor: 'openrouter', model, approx: true } } }] }),
  });
  assert.equal(saved.status, 200);
  await saved.text();
});

test('a compaction through OpenRouter keeps what its parts were billed', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = 'openai/gpt-5.6-luna';
  withProvider(agent, {
    name: 'or-key', type: 'openrouter-key', model, supportsTools: false,
    models: [{ id: model, contextTokens: 20_000, maxOutputTokens: 2_500 }],
    async *stream() {
      yield { type: 'text', text: 'summary' };
      yield { type: 'done', stopReason: 'end_turn', usage: { prompt_tokens: 5_000, completion_tokens: 200, turnBilledUsd: 0.0031, turnBilledCalls: 1 } };
    },
    async test() { return { ok: true }; },
  });
  const s = agent.ctx.sessions.create({ title: 'Long' });
  const words = Array.from({ length: 1_000 }, () => 'word').join(' ');
  const messages = [];
  for (let k = 0; k < 4; k += 1) {
    messages.push({ id: `q-${k}`, role: 'user', content: `question ${k}` });
    messages.push({ id: `a-${k}`, role: 'assistant', content: `answer ${k}: ${words}`, spend: { in: 100, out: 10 } });
  }
  agent.ctx.sessions.update(s.id, { provider: 'or-key', model, messages });
  const res = await agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth(agent), body: '{}' });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const { spend } = agent.ctx.sessions.get(s.id).compactions[0];
  const parts = spend.rounds;
  assert.ok(parts >= 1);
  near(spend.cost.usd, Math.round(0.0031 * parts * 1e6) / 1e6);
  assert.equal(spend.cost.vendor, 'openrouter');
  assert.equal(spend.cost.model, model);
  assert.equal(spend.cost.approx, undefined);
});

/* ---------- the panel ---------- */

test('the panel says an OpenRouter cost is what it billed, and "at least" when not every call was', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('function costTitle(');
  const costTitle = new Function(`${panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2)}\nreturn costTitle;`)();
  assert.equal(costTitle({ usd: 0.0042, vendor: 'openrouter', model: 'm' }), 'This turn cost $0.004200, as OpenRouter billed it for m.');
  const partial = costTitle({ usd: 0.0042, vendor: 'openrouter', model: 'm', approx: true }, 'This compaction');
  assert.match(partial, /^This compaction cost \$0\.004200, as OpenRouter billed it for m\./);
  assert.match(partial, /At least: OpenRouter did not say the cost of every call/);
  assert.doesNotMatch(partial, /price|long-prompt/);
});
