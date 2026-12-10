import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { addCounted, addUsage, compactionsSpend, countedOf, newSpend } from '../src/chat/spend.js';
import { turnCost } from '../src/chat/cost.js';
import { spentOf } from '../src/routes/manage.js';

/**
 * What a compaction spends (D620): AIDA's summary is a model call of its
 * own, so each call's usage, as its provider reported it, is added up over
 * every part, priced for a key with the model that wrote it, and kept on
 * the record; a compaction that saved no record keeps it on the
 * conversation (`compactSpend`). A call cut off before its provider said
 * anything is not counted, and nothing is guessed.
 */

const words = (n) => Array.from({ length: n }, () => 'word').join(' ');

/** A summariser whose every call reports `usage(n)`; `fail(n)`, `empty(n)` and `hold(n)` as their names say. */
function summariser({ type = 'stub', model = 'sum-1', usage = (n) => ({ prompt_tokens: 1_000 * n, completion_tokens: 10 * n }), fail = () => false, empty = () => false, hold = () => false } = {}) {
  const seen = [];
  const provider = {
    name: 'sum',
    type,
    model,
    supportsTools: false,
    models: [{ id: model, contextTokens: 20_000, maxOutputTokens: 2_500 }],
    async *stream({ messages, signal }) {
      seen.push(messages[0].content);
      const n = seen.length;
      if (hold(n)) {
        await new Promise((r) => signal?.addEventListener('abort', r, { once: true }));
        return;
      }
      if (fail(n)) {
        yield { type: 'error', code: 'backend_error', message: 'sum-1: overloaded' };
        yield { type: 'done', stopReason: 'error', usage: usage(n) };
        return;
      }
      if (!empty(n)) yield { type: 'text', text: `summary ${n}` };
      yield { type: 'done', stopReason: 'end_turn', usage: usage(n) };
    },
    async test() { return { ok: true }; },
  };
  return { provider, seen };
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const compact = (agent, id) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: '{}' })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

function conversation(agent, turns, size, model = 'sum-1') {
  const s = agent.ctx.sessions.create({ title: 'Long' });
  const messages = [];
  for (let k = 0; k < turns; k += 1) {
    messages.push({ id: `q-${k}`, role: 'user', content: `question ${k}` });
    messages.push({ id: `a-${k}`, role: 'assistant', content: `answer ${k}: ${words(size)}`, spend: { in: 100, out: 10 } });
  }
  agent.ctx.sessions.update(s.id, { provider: 'sum', model, messages });
  return s;
}

/* ---------- the count ---------- */

test('D620: a count is the turn\'s count: each usage added, null when nothing was reported, two counts as one', () => {
  const spend = newSpend();
  assert.equal(countedOf(spend), null, 'nothing reported, nothing counted');
  addUsage(spend, null);
  addUsage(spend, { prompt_tokens: 1_000, completion_tokens: 20, cache_read_input_tokens: 400 });
  addUsage(spend, { turnCalls: 3, turnPrompt: 900, turnCompletion: 30, prompt_tokens: 400 });
  assert.deepEqual(countedOf(spend), {
    in: 1_900, out: 50, moved: 0, rounds: 4,
    calls: [{ in: 1_000, read: 400, out: 20 }, { in: 900, out: 30, n: 3, last: 400 }],
  });
  const a = { in: 10, out: 1, moved: 0, rounds: 1, times: 1, cost: { usd: 0.1 } };
  const b = { in: 5, out: 2, moved: 0, rounds: 2, times: 1, cost: { usd: 0.2, approx: true } };
  assert.deepEqual(addCounted(a, b), { in: 15, out: 3, moved: 0, rounds: 3, times: 2, cost: { usd: 0.3, approx: true } });
  assert.equal(addCounted(null, b), b);
  assert.deepEqual(compactionsSpend({
    compactions: [{ id: 'k-1', spend: { in: 100, out: 5, cost: { usd: 0.5 } } }, { id: 'k-2' }, { id: 'k-3', spend: { moved: 70 } }],
    compactSpend: { in: 20, out: 0, times: 1 },
  }), { in: 120, out: 5, total: 195, cost: { usd: 0.5 } });
  assert.deepEqual(compactionsSpend({}), { in: 0, out: 0, total: 0 });
});

/* ---------- through Compact ---------- */

test('D620: a compaction in parts keeps every part\'s calls on its record, as the provider reported them', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  const s = conversation(agent, 8, 6_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(seen.length, 4);
  const group = agent.ctx.sessions.get(s.id).compactions[0];
  assert.deepEqual(group.spend, {
    in: 1_000 + 2_000 + 3_000 + 4_000, out: 10 + 20 + 30 + 40, moved: 0, rounds: 4,
    calls: [{ in: 1_000, out: 10 }, { in: 2_000, out: 20 }, { in: 3_000, out: 30 }, { in: 4_000, out: 40 }],
  }, 'a subscription or local model: tokens, no cost');
  assert.deepEqual(res.body.compaction.spend, group.spend, 'the answer carries it, for the panel');
  // Manage's total counts it beside the replies.
  const spent = spentOf(agent.ctx.sessions.get(s.id));
  assert.equal(spent.total, 8 * 110 + 10_100);
  assert.equal(spent.compacted, 10_100);
  assert.equal(spent.replies, 8, 'replies are still replies');
});

test('D620: through a key it is priced, with the model that wrote it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider } = summariser({ type: 'codex-key', model: 'gpt-6.1-sol', usage: () => ({ prompt_tokens: 50_000, completion_tokens: 2_000, cache_read_input_tokens: 0 }) });
  withProvider(agent, provider);
  const s = conversation(agent, 4, 1_000, 'gpt-6.1-sol');
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { cost, ...counted } = agent.ctx.sessions.get(s.id).compactions[0].spend;
  assert.deepEqual(counted, { in: 50_000, out: 2_000, moved: 0, rounds: 1, calls: [{ in: 50_000, read: 0, out: 2_000 }] });
  const expected = turnCost(counted, { vendor: 'openai', model: 'gpt-6.1-sol' });
  assert.ok(expected?.usd > 0);
  assert.deepEqual(cost, expected);
});

test('D620: a part that fails is billed too: the kept parts\' record carries it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ fail: (n) => n === 3 });
  withProvider(agent, provider);
  const s = conversation(agent, 8, 6_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.incomplete?.error, 'backend_error', 'kept in part');
  assert.equal(seen.length, 3);
  const group = agent.ctx.sessions.get(s.id).compactions[0];
  assert.equal(group.parts, 2);
  assert.equal(group.spend.in, 6_000, 'both parts done and the one that failed');
  assert.equal(group.spend.rounds, 3);
  assert.equal(agent.ctx.sessions.get(s.id).compactSpend, undefined, 'on the record, not twice');
});

test('D620: a compaction that saves nothing keeps what was reported on the conversation; a cut-off call counts nothing', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  let empty = true;
  let hold = false;
  const { provider } = summariser({ empty: () => empty, hold: () => hold, usage: () => ({ prompt_tokens: 700, completion_tokens: 3 }) });
  withProvider(agent, provider);
  const s = conversation(agent, 2, 100);
  const before = agent.ctx.sessions.get(s.id).at;

  // Answered with nothing: billed, and reported.
  const first = await compact(agent, s.id);
  assert.equal(first.status, 502, JSON.stringify(first.body));
  assert.equal(agent.ctx.sessions.get(s.id).compactions.length, 0);
  assert.deepEqual(agent.ctx.sessions.get(s.id).compactSpend, { in: 700, out: 3, moved: 0, rounds: 1, times: 1 });
  assert.notEqual(agent.ctx.sessions.get(s.id).at, before, 'the devices redraw the total');
  await compact(agent, s.id);
  assert.deepEqual(agent.ctx.sessions.get(s.id).compactSpend, { in: 1_400, out: 6, moved: 0, rounds: 2, times: 2 });
  assert.equal(spentOf(agent.ctx.sessions.get(s.id)).compacted, 1_406);

  // Stopped before the provider said anything: nothing is guessed.
  empty = false;
  hold = true;
  const id = 'stop-me';
  const running = agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ id }) }).then((r) => r.json());
  for (let i = 0; i < 50 && !agent.ctx.compactions.busy(s.id); i += 1) await new Promise((r) => setTimeout(r, 10));
  const stop = await agent.fetch('/chat/compact/stop', { method: 'POST', headers: auth(agent), body: JSON.stringify({ id }) });
  await stop.text();
  const stopped = await running;
  assert.equal(stopped.error, 'compact_stopped', JSON.stringify(stopped));
  assert.deepEqual(agent.ctx.sessions.get(s.id).compactSpend, { in: 1_400, out: 6, moved: 0, rounds: 2, times: 2 }, 'unchanged');

  // The agent's alone: a save cannot set it.
  const save = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ compactSpend: { in: 0 } }) });
  assert.equal(save.status, 400);
  assert.match((await save.json()).detail, /compactSpend is the agent's own/);
});
