import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { compactEffortFor } from '../src/routes/chat.js';

/**
 * Settings → Compact's Effort (D596): the rung a conversation's summary is
 * written at. Default is this chat's own effort while the Compact model is on
 * Default, and the chosen model's lowest once one is chosen; a rung picked is
 * sent when the writing model offers it.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const isSummary = (system) => String(system ?? '').startsWith('Summarise the conversation');

/** A stub provider that records the rung each summary was asked at. */
function stub(name, models, options) {
  const seen = { efforts: [] };
  return {
    seen,
    name,
    type: 'stub',
    model: models[0].id,
    models,
    options,
    supportsTools: true,
    async *stream({ system, effort }) {
      if (isSummary(system)) seen.efforts.push(effort);
      yield { type: 'text', text: 'summary' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function withProviders(agent, ...list) {
  const byName = new Map(list.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: list.length,
    default: list[0],
    resolve: (name) => {
      if (!name) return list[0];
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => list.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
}

function conversation(agent, fields = {}) {
  const s = agent.ctx.sessions.create({ title: 'Trip notes' });
  const messages = [];
  for (let i = 0; i < 3; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i}` });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: `answer ${i}` });
  }
  agent.ctx.sessions.update(s.id, { provider: 'own', model: 'own-1', messages, ...fields });
  return s;
}

const patch = (agent, id, body) => agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });
const compact = (agent, id) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ id: 'c-1', provider: 'own', model: 'own-1' }) });

async function setUp(t, fields) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = stub('own', [{ id: 'own-1', contextTokens: 128_000 }], { efforts: ['low', 'medium', 'high'], effort: 'medium' });
  // Rungs by model, as a key states them; the provider's own list is another model's.
  const other = stub('other', [{ id: 'other-a', contextTokens: 200_000 }], { efforts: ['none'], byModel: { 'other-a': { efforts: ['medium', 'high', 'max'] } } });
  withProviders(agent, own, other);
  return { agent, own, other, s: conversation(agent, fields) };
}

test('saved by PATCH, checked, cleared with null; another Compact model starts it over (D596)', async (t) => {
  const { agent, s } = await setUp(t);
  for (const bad of [3, '', 'Very High', 'x'.repeat(17)]) {
    const res = await patch(agent, s.id, { compactEffort: bad });
    assert.equal(res.status, 400, String(bad));
    assert.match((await res.json()).detail, /compactEffort must be null or a rung/);
  }
  assert.equal((await patch(agent, s.id, { compactEffort: 'high' })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).compactEffort, 'high');
  const read = await (await agent.fetch(`/sessions/${s.id}`, { headers: auth(agent) })).json();
  assert.equal(read.compactEffort, 'high', 'read back for the panel');
  // Another model, alone: back to Default. With a rung sent along, that rung.
  await patch(agent, s.id, { compactModel: { provider: 'other', model: 'other-a' } });
  assert.equal(agent.ctx.sessions.get(s.id).compactEffort, null);
  await patch(agent, s.id, { compactModel: null, compactEffort: 'low' });
  assert.equal(agent.ctx.sessions.get(s.id).compactEffort, 'low');
  assert.equal((await patch(agent, s.id, { compactEffort: null })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).compactEffort, null);
});

test('Default model, Default effort: this chat\'s own effort (D596)', async (t) => {
  const { agent, own, s } = await setUp(t, { effort: 'high' });
  assert.equal((await compact(agent, s.id)).status, 200);
  assert.deepEqual(own.seen.efforts, ['high']);
});

test('Default model, no effort chosen in the chat: the model\'s own standing rung, not the lowest (D596)', async (t) => {
  const { agent, own, s } = await setUp(t);
  assert.equal((await compact(agent, s.id)).status, 200);
  assert.deepEqual(own.seen.efforts, [undefined], 'nothing sent: the model\'s own');
});

test('a model chosen, Default effort: its own lowest rung, from its own list (D596)', async (t) => {
  const { agent, own, other, s } = await setUp(t, { effort: 'high', compactModel: { provider: 'other', model: 'other-a' } });
  assert.equal((await compact(agent, s.id)).status, 200);
  assert.deepEqual(own.seen.efforts, []);
  assert.deepEqual(other.seen.efforts, ['medium'], 'other-a\'s lowest, not the provider list\'s none');
});

test('a rung picked is sent where the writer offers it; one it does not falls back to Default (D596)', async (t) => {
  const { agent, own, other, s } = await setUp(t, { effort: 'low', compactModel: { provider: 'other', model: 'other-a' }, compactEffort: 'max' });
  assert.equal((await compact(agent, s.id)).status, 200);
  assert.deepEqual(other.seen.efforts, ['max']);
  // On Default, `max` is not own-1's: this chat's effort instead.
  agent.ctx.sessions.update(s.id, { compactModel: null });
  agent.ctx.sessions.update(s.id, { compactEffort: 'max' });
  assert.equal((await compact(agent, s.id)).status, 409, 'nothing new to compact yet');
  const fresh = conversation(agent, { effort: 'low', compactEffort: 'max' });
  assert.equal((await compact(agent, fresh.id)).status, 200);
  assert.deepEqual(own.seen.efforts, ['low']);
});

test('compactEffortFor, case by case (D596)', () => {
  const p = { name: 'p', options: { efforts: ['low', 'high'], byModel: { big: { efforts: ['medium', 'xhigh'] } } } };
  const s = (fields) => ({ provider: 'p', effort: 'high', ...fields });
  assert.equal(compactEffortFor(s({ compactEffort: 'xhigh' }), p, 'big'), 'xhigh', 'picked and offered');
  assert.equal(compactEffortFor(s({ compactEffort: 'xhigh' }), p, 'small'), 'high', 'not offered: the chat\'s');
  assert.equal(compactEffortFor(s({}), p, 'small', { chosen: true }), undefined, 'chosen: its lowest');
  assert.equal(compactEffortFor(s({}), p, 'small'), 'high', 'the chat\'s');
  assert.equal(compactEffortFor(s({ provider: 'q' }), p, 'small'), null, 'another provider: the model\'s own');
  assert.equal(compactEffortFor(s({ effort: 'none' }), p, 'small'), null, 'none is no rung');
  // A model that lists no rungs: the panel's `none` is not sent as one.
  assert.equal(compactEffortFor(s({ effort: 'none' }), { name: 'p' }, 'small'), null);
  assert.equal(compactEffortFor(s({ effort: 'high' }), { name: 'p' }, 'small'), 'high', 'a rung it does not list is the chat\'s, as a turn sends it');
  assert.equal(compactEffortFor(s({}), p, 'big'), null, 'the chat\'s rung not offered on this model: its own');
});
