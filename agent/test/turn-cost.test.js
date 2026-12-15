import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { turnCost, keyVendorOf } from '../src/chat/cost.js';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * D540: what a turn through an API key cost, from each call's prompt, cache
 * and reply times the key's price for the model on the day.
 */

const DAY = { now: Date.parse('2026-12-02T12:00:00Z') };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test('a call is priced part by part: fresh input, cache read, cache write, output', () => {
  // gpt-6.1-sol: $2 in, $0.10 cached, $10 out, $2.50 for a 30-minute write.
  const cost = turnCost({ rounds: 1, calls: [{ in: 100_000, read: 60_000, write: 10_000, out: 2_000 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  near(cost.usd, (30_000 * 2 + 60_000 * 0.1 + 10_000 * 2.5 + 2_000 * 10) / 1e6);
  assert.deepEqual({ ...cost, usd: 0 }, { usd: 0, vendor: 'openai', model: 'gpt-6.1-sol', tier: 'standard', read: '2026-12-15' });
  // Calls add up; a Google model has no write price, so a write is input.
  const two = turnCost({ rounds: 2, calls: [{ in: 1_000, out: 100 }, { in: 2_000, read: 1_000, write: 500, out: 50 }] }, { vendor: 'google', model: 'gemini-4-hydrogen', ...DAY });
  near(two.usd, (1_000 * 1.5 + 100 * 7.5 + 500 * 1.5 + 1_000 * 0.075 + 500 * 1.5 + 50 * 7.5) / 1e6);
});

test('past the long-prompt line, the long rates; Fast at the Fast rates, or standard where none is listed', () => {
  const long = turnCost({ rounds: 1, calls: [{ in: 300_000, out: 1_000 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  near(long.usd, (300_000 * 4 + 1_000 * 15) / 1e6);
  assert.equal(long.long, true);
  const under = turnCost({ rounds: 1, calls: [{ in: 272_000, out: 0 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  assert.equal(under.long, undefined, 'at the line is not past it');
  const fast = turnCost({ rounds: 1, calls: [{ in: 1_000, out: 1_000 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', fast: true, ...DAY });
  near(fast.usd, (1_000 * 4 + 1_000 * 20) / 1e6);
  assert.equal(fast.tier, 'fast');
  const fastLong = turnCost({ rounds: 1, calls: [{ in: 300_000, out: 0 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', fast: true, ...DAY });
  near(fastLong.usd, 300_000 * 8 / 1e6);
  const none = turnCost({ rounds: 1, calls: [{ in: 1_000, out: 1_000 }] }, { vendor: 'openai', model: 'gpt-5.4-nano', fast: true, ...DAY });
  assert.equal(none.tier, 'standard');
  assert.equal(none.noFastPrice, true);
});

test('counted together, or not all kept, the cost is about; with no calls, the totals', () => {
  // An adapter's own loop: 3 calls as one entry, judged long by the average.
  const loop = turnCost({ rounds: 3, calls: [{ in: 900_000, out: 300, n: 3 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  assert.equal(loop.approx, true);
  assert.equal(loop.long, true, '300,000 on average');
  near(loop.usd, (900_000 * 4 + 300 * 15) / 1e6);
  // 600,000 in three calls is 200,000 each: under the line, though the sum is past it.
  const short = turnCost({ rounds: 3, calls: [{ in: 600_000, out: 0, n: 3 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  assert.equal(short.long, undefined);
  near(short.usd, 600_000 * 2 / 1e6);
  const fewer = turnCost({ rounds: 5, calls: [{ in: 10, out: 1 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  assert.equal(fewer.approx, true, 'five rounds, one call kept');
  const totals = turnCost({ in: 1_000, out: 100, rounds: 1 }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY });
  near(totals.usd, (1_000 * 2 + 100 * 10) / 1e6);
  assert.equal(totals.approx, true);
  assert.equal(turnCost({ rounds: 1, calls: [{ in: 10, out: 1 }] }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY }).approx, undefined);
});

test('nothing to price: an unlisted model, a picture model, no counts, no vendor', () => {
  const calls = { rounds: 1, calls: [{ in: 10, out: 1 }] };
  assert.equal(turnCost(calls, { vendor: 'openai', model: 'gpt-made-up', ...DAY }), null);
  assert.equal(turnCost(calls, { vendor: 'openai', model: 'gpt-image-2', ...DAY }), null);
  assert.equal(turnCost({ rounds: 1 }, { vendor: 'openai', model: 'gpt-6.1-sol', ...DAY }), null);
  assert.equal(turnCost(calls, { vendor: null, model: 'gpt-6.1-sol' }), null);
  // An embedding model has no output price: a reply it cannot price is no cost.
  assert.equal(turnCost(calls, { vendor: 'google', model: 'gemini-embedding-2', ...DAY }), null);
  // A rerouted id is billed as the model it runs on.
  assert.equal(turnCost(calls, { vendor: 'google', model: 'gemini-2.5-flash', ...DAY }).model, 'gemini-3.5-flash-lite');
  assert.equal(keyVendorOf({ type: 'codex-key' }), 'openai');
  assert.equal(keyVendorOf({ type: 'gemini-key' }), 'google');
  assert.equal(keyVendorOf({ type: 'codex' }), null, 'a subscription is not priced');
  assert.equal(keyVendorOf({ type: 'openrouter-key' }), null);
});

/* ---------- through the agent ---------- */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

async function keyTurn(t, { type = 'codex-key', usage, model = 'gpt-6.1-sol' } = {}) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const provider = {
    name: 'openai-x', type, model, supportsTools: false,
    async *stream() {
      yield { type: 'text', text: 'hi' };
      yield { type: 'done', stopReason: 'end_turn', usage };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: provider,
    resolve: (name) => { if (name && name !== provider.name) throw new ProviderError('unknown_provider', 'no'); return provider; },
    list: () => [{ name: provider.name, type, model, ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create({ title: 'Cost' });
  const res = await agent.fetch('/chat', {
    method: 'POST', headers: auth(agent),
    body: JSON.stringify({ sessionId: s.id, messageId: 'm-r1', model, question: { id: 'm-q1', content: 'hi' }, messages: [{ role: 'user', content: 'hi' }] }),
  });
  const raw = await res.text();
  const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
  await agent.ctx.sessions.flushAll();
  return { agent, events, id: s.id };
}

test('a key\'s turn carries its cost on done and on the stored reply; a subscription\'s does not', async (t) => {
  const usage = { prompt_tokens: 10_000, cache_read_input_tokens: 4_000, completion_tokens: 500 };
  const { agent, events, id } = await keyTurn(t, { usage });
  const done = events.find((e) => e.type === 'done');
  assert.equal(done.spend.cost.vendor, 'openai');
  assert.equal(done.spend.cost.tier, 'standard');
  near(done.spend.cost.usd, (6_000 * 2 + 4_000 * 0.1 + 500 * 10) / 1e6);
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.spend.cost, done.spend.cost);

  const sub = await keyTurn(t, { type: 'codex', usage });
  assert.equal(sub.events.find((e) => e.type === 'done').spend.cost, undefined);
});

test('a saved reply\'s cost is checked like the rest of its spend', async (t) => {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Check' });
  const save = (cost) => agent.fetch(`/sessions/${s.id}`, {
    method: 'PATCH', headers: auth(agent),
    body: JSON.stringify({ messages: [{ id: 'm-1', role: 'assistant', content: 'x', spend: { in: 1, out: 1, cost } }] }),
  });
  assert.equal((await save({ usd: 0.01, vendor: 'openai', model: 'm', tier: 'fast', read: '2026-12-02', approx: true })).status, 200);
  for (const bad of [{ usd: -1 }, { usd: 'a' }, { usd: 1, tier: 'cheap' }, { usd: 1, long: 'yes' }, { usd: 1, extra: 1 }, [1], { usd: 1, model: 5 }]) {
    const res = await save(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    await res.text();
  }
});

/* ---------- the panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

test('the panel says a turn\'s cost after its time, explains it on hover, and sums the conversation\'s', () => {
  const h = new Function(`let messages = null; let compactions = []; let session = null;\n${lift('duration')}\n${lift('tookLabel')}\n${lift('costLabel')}\n${lift('costTitle')}\n${lift('drawTook')}\n${lift('movedTotals')}\n${lift('spendOf')}\n${lift('compactionsSpend')}\n${lift('conversationSpend')}\n${lift('conversationCost')}\nreturn { costLabel, costTitle, drawTook, conversationCost, own: (list, groups, s = null) => { messages = list; compactions = groups; session = s; return conversationCost(); }, tokens: (list, groups, s = null) => { messages = list; compactions = groups; session = s; return conversationSpend(); } };`)();
  assert.equal(h.costLabel({ usd: 0.001234 }), '$0.0012');
  assert.equal(h.costLabel({ usd: 0.0567 }), '$0.057');
  assert.equal(h.costLabel({ usd: 12.345, approx: true }), '~$12.35');
  assert.equal(h.costLabel(null), '');
  const node = {};
  h.drawTook(node, 65_000, null, { cost: { usd: 0.02, vendor: 'openai', model: 'gpt-6.1-sol', tier: 'standard', read: '2026-12-02' } });
  assert.equal(node.textContent, 'Took 1m 5s · $0.020');
  assert.equal(node.title, 'This turn cost $0.020000 at OpenAI’s standard price for gpt-6.1-sol, as read on 2026-12-02.');
  h.drawTook(node, 2_000, 'stopped', { in: 5 });
  assert.equal(node.textContent, 'Took 2s · stopped');
  assert.equal(node.title, '');
  const title = h.costTitle({ usd: 1, vendor: 'google', model: 'g', tier: 'fast', long: true, approx: true });
  assert.match(title, /Google’s Fast price for g\./);
  assert.match(title, /long rates/);
  assert.match(title, /counted together/);
  assert.match(title, /Google may run a Fast turn at standard/);
  assert.match(h.costTitle({ usd: 1, vendor: 'openai', model: 'm', tier: 'standard', noFastPrice: true }), /no Fast price is listed/);
  const sum = h.conversationCost([{ spend: { cost: { usd: 0.5 } } }, { spend: { in: 3 } }, { spend: { cost: { usd: 0.25, approx: true } } }, {}]);
  assert.deepEqual(sum, { usd: 0.75, approx: true });
  assert.equal(h.conversationCost([{ spend: { in: 1 } }]), null);
  // What moved to the `.jsonl` (D583) is still in the conversation's cost.
  const moved = [{ id: 'k-1', moved: { spend: { total: 3, cost: { usd: 0.5, approx: true } } } }];
  assert.deepEqual(h.own([{ spend: { cost: { usd: 0.25 } } }], moved), { usd: 0.75, approx: true });
  assert.deepEqual(h.own([], moved), { usd: 0.5, approx: true });
  // And what its compactions spent (D620): each record's calls, and those of
  // compactions that saved none (`compactSpend`), tokens and cost.
  const compacted = [{ id: 'k-2', covers: ['m1'], spend: { in: 1_000, out: 100, cost: { usd: 0.2 } } }, { id: 'k-3', covers: [], spend: { in: 50, out: 5 } }];
  const failed = { compactSpend: { in: 300, out: 0, times: 1, cost: { usd: 0.05 } } };
  assert.deepEqual(h.own([{ spend: { in: 10, out: 1, cost: { usd: 0.25 } } }], compacted, failed), { usd: 0.5 });
  assert.equal(h.tokens([{ spend: { in: 10, out: 1 } }], compacted, failed), 11 + 1_100 + 55 + 300);
  assert.deepEqual(h.own([], [{ id: 'k-4', spend: { in: 5 } }]), null, 'a subscription\'s compaction: tokens, no cost');
  assert.equal(h.tokens([], [{ id: 'k-4', spend: { in: 5 } }]), 5);
  assert.match(panelJs, /const cost = conversationCost\(\);/);
});
