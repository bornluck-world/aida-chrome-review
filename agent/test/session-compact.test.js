import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { saveSub, setSubEnabled } from '../src/subs/store.js';

/**
 * Compacting a stored conversation on the agent (D353): the Chat List's
 * Compact, which opens nothing. The agent builds the transcript from the
 * record, as the panel would send it, and writes the compaction record the
 * panel would have written.
 */

/** A summariser that records what it is sent, and can be held until the test lets it go. */
function summariser({ hold = false } = {}) {
  let release = () => {};
  const held = hold ? new Promise((r) => { release = r; }) : Promise.resolve();
  const seen = [];
  let n = 0;
  return {
    seen,
    release: () => release(),
    provider: {
      name: 'sum',
      type: 'stub',
      model: 'sum-1',
      supportsTools: false,
      async *stream({ messages, system, signal, model }) {
        seen.push({ messages, system, model });
        await Promise.race([held, new Promise((r) => signal?.addEventListener('abort', r, { once: true }))]);
        if (signal?.aborted) return;
        n += 1;
        yield { type: 'text', text: `summary ${n}` };
        yield { type: 'done', stopReason: 'end_turn' };
      },
      async test() { return { ok: true }; },
    },
  };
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
const compact = (agent, id, body = {}) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

function conversation(agent, { provider = 'sum', model = 'sum-1' } = {}) {
  const s = agent.ctx.sessions.create({ title: 'Trip' });
  agent.ctx.sessions.update(s.id, {
    provider,
    model,
    messages: [
      { id: 'm-1', role: 'user', content: 'find flights' },
      { id: 'm-2', role: 'assistant', content: 'found three', thinking: 'compare the prices', tools: [{ id: 't-1', jobId: 'j1', command: 'search', status: 'Exit 0', output: 'LHR 420' }] },
      { id: 'm-3', role: 'assistant', content: '' },
    ],
  });
  return s;
}

test('a stored conversation is compacted where it is: the record gains the summary, and the room is told', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  const s = conversation(agent);
  const told = [];
  agent.ctx.live.announce = (id, at, writer) => { told.push({ id, at, writer }); return 1; };
  const activity = [];
  agent.ctx.live.announceActivity = (id, change) => { activity.push([id, change]); return 1; };

  const first = await compact(agent, s.id, { id: 'c-list-1' });
  assert.equal(first.status, 200);
  assert.equal(first.body.replaced, 3, 'every line not yet summarised, the empty one included, as the panel covers it');

  // What the summariser read: the lines as the panel sends a compaction,
  // reasoning and evidence included, and no empty assistant line.
  const transcript = seen[0].messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  assert.match(transcript, /find flights/);
  assert.match(transcript, /\[reasoning\]\ncompare the prices\n\[\/reasoning\]/);
  assert.match(transcript, /\[ran\] search[\s\S]*LHR 420/);

  const record = agent.ctx.sessions.get(s.id);
  assert.equal(record.compactions.length, 1);
  const [group] = record.compactions;
  assert.match(group.id, /^k-[0-9a-f-]{36}$/);
  assert.deepEqual(group.covers, ['m-1', 'm-2', 'm-3']);
  assert.equal(group.previous, null, 'the first compaction of this conversation');
  assert.equal(group.summary, 'summary 1');
  assert.deepEqual([group.provider, group.model], ['sum', 'sum-1']);
  assert.ok(Number.isFinite(group.at));
  assert.equal(record.shortMemory, 'summary 1', 'the summary is its short-term memory, as when the panel compacts');
  assert.deepEqual(told, [{ id: s.id, at: record.at, writer: null }], 'every panel with it open reads it again');
  assert.deepEqual(activity.sort(), [[s.id, 'compact'], [s.id, 'compact'], [s.id, 'memory']],
    'the Chat List dot, on and off; and the Memory views, whose first short-term line is the summary (D399)');

  // Nothing new: refused, with no model call.
  const again = await compact(agent, s.id);
  assert.deepEqual([again.status, again.body.error], [409, 'nothing_to_compact']);
  assert.equal(seen.length, 1);

  // A new line: the next summary carries the last one forward and names it.
  agent.ctx.sessions.writeMessage(s.id, { id: 'm-4', role: 'user', content: 'book the cheapest' });
  const second = await compact(agent, s.id);
  assert.equal(second.status, 200);
  assert.equal(second.body.replaced, 1);
  assert.match(seen[1].messages.map((m) => m.content).join('\n') + seen[1].system, /summary 1/);
  const after = agent.ctx.sessions.get(s.id);
  assert.deepEqual(after.compactions.map((g) => g.covers), [['m-1', 'm-2', 'm-3'], ['m-4']]);
  assert.equal(after.compactions[1].previous, group.id);
  assert.equal(after.shortMemory, 'summary 2');
});

test('it is refused, as an answer, when it cannot run', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);

  assert.equal((await compact(agent, 'not-an-id')).status, 400);
  assert.equal((await compact(agent, 'c-nothere-0000')).status, 404);

  const unbound = conversation(agent, { provider: null, model: null });
  assert.deepEqual(Object.values(await compact(agent, unbound.id)).map((v) => v.error ?? v), [409, 'no_model']);

  const s = conversation(agent);
  const list = agent.ctx.turns.list;
  agent.ctx.turns.list = () => [{ sessionId: s.id, state: 'running' }];
  assert.deepEqual(Object.values(await compact(agent, s.id)).map((v) => v.error ?? v), [409, 'turn_running']);
  agent.ctx.turns.list = list;

  const held = agent.ctx.compactions.start('c-other', { sessionId: s.id });
  assert.deepEqual(Object.values(await compact(agent, s.id)).map((v) => v.error ?? v), [409, 'compacting']);
  agent.ctx.compactions.done(held);

  assert.equal(seen.length, 0, 'no model was asked for any of them');
  assert.equal(agent.ctx.sessions.get(s.id).compactions.length, 0);
});

test('a model on a switched-off account writes no summary (D549), the locked Antigravity included', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const { provider, seen } = summariser();
  provider.name = 'codex-2';
  withProvider(agent, provider);
  saveSub('codex-2', { refreshToken: 'r', accessToken: 'a', expiresAt: Date.now() + 3_600_000 }, { home });
  setSubEnabled('codex-2', false, { home });
  const s = conversation(agent, { provider: 'codex-2', model: 'sum-1' });

  const off = await compact(agent, s.id);
  assert.equal(off.status, 409);
  assert.equal(off.body.error, 'account_disabled');
  assert.match(off.body.detail, /switched off/);
  // And when the panel names it, as its Compact does (D489).
  assert.equal((await compact(agent, s.id, { provider: 'codex-2', model: 'sum-1' })).body.error, 'account_disabled');
  assert.equal(seen.length, 0, 'the model was not asked');
  assert.equal(agent.ctx.sessions.get(s.id).compactions.length, 0);

  setSubEnabled('codex-2', true, { home });
  assert.equal((await compact(agent, s.id)).status, 200, 'enabled again, it writes one');

  // Locked off (D511): no record says so, and it is still refused.
  provider.name = 'antigravity-cli';
  const locked = conversation(agent, { provider: 'antigravity-cli', model: 'sum-1' });
  assert.equal((await compact(agent, locked.id)).body.error, 'account_disabled');
});

test('a compaction run here is stopped by its conversation, and leaves the record as it was', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ hold: true });
  withProvider(agent, provider);
  const s = conversation(agent);

  const running = compact(agent, s.id, { id: 'c-list-2' });
  for (let i = 0; i < 100 && !agent.ctx.compactions.busy(s.id); i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(agent.ctx.compactions.busy(s.id), true, 'locked while it runs');
  assert.equal(seen.length, 1);

  const stop = await agent.fetch('/chat/compact/stop', { method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: s.id }) });
  assert.equal((await stop.json()).stopped, true);
  const ended = await running;
  assert.equal(ended.body.error, 'compact_stopped');
  assert.equal(agent.ctx.compactions.busy(s.id), false);
  const record = agent.ctx.sessions.get(s.id);
  assert.deepEqual([record.compactions.length, record.shortMemory ?? ''], [0, '']);
});

test("the summary is written with the conversation's model, and the record names that model, not the provider's current one", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  // The provider points at sum-1 for everyone; this conversation chose sum-2.
  const s = conversation(agent, { model: 'sum-2' });

  const listed = await compact(agent, s.id);
  assert.equal(listed.status, 200);
  assert.equal(seen[0].model, 'sum-2', 'asked of the conversation\'s model');
  assert.deepEqual([listed.body.compaction.provider, listed.body.compaction.model], ['sum', 'sum-2']);
  assert.equal(agent.ctx.sessions.get(s.id).compactions[0].model, 'sum-2');

  // The panel's Compact: it sends the model and writes the record from the answer.
  const panel = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ provider: 'sum', model: 'sum-2', messages: [{ role: 'user', content: 'hello' }] }),
  }).then((r) => r.json());
  assert.equal(seen[1].model, 'sum-2');
  assert.equal(panel.model, 'sum-2');

  // Naming none: the provider's current model, and the record says so.
  const unnamed = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ provider: 'sum', messages: [{ role: 'user', content: 'hello' }] }),
  }).then((r) => r.json());
  assert.equal(unnamed.model, 'sum-1');
});

test('the panel\'s Compact (D489): the model it names writes the summary, the agent saves it, and nobody need be waiting', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen, release } = summariser({ hold: true });
  withProvider(agent, provider);
  const s = conversation(agent, { model: 'sum-1' });

  // Asked as the panel asks, and nobody reads the answer: a panel closed meanwhile.
  agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ id: 'c-panel', provider: 'sum', model: 'sum-2' }) }).catch(() => {});
  for (let i = 0; i < 200 && seen.length < 1; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen[0].model, 'sum-2', 'the model the panel shows, not the stored one');
  release();
  for (let i = 0; i < 200 && !(agent.ctx.sessions.get(s.id).compactions ?? []).length; i += 1) await new Promise((r) => setTimeout(r, 10));
  const record = agent.ctx.sessions.get(s.id);
  assert.equal(record.compactions.length, 1, 'saved by the agent');
  assert.deepEqual([record.compactions[0].model, record.compactions[0].summary, record.shortMemory], ['sum-2', 'summary 1', 'summary 1']);

  // Answered with the record and its stamp.
  agent.ctx.sessions.update(s.id, { messages: [...record.messages, { id: 'm-4', role: 'user', content: 'and hotels' }] });
  const again = summariser();
  withProvider(agent, again.provider);
  const res = await compact(agent, s.id, { id: 'c-two', provider: 'sum' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.compaction.id, agent.ctx.sessions.get(s.id).compactions[1].id);
  assert.equal(res.body.at, agent.ctx.sessions.get(s.id).at);
  assert.equal(res.body.compaction.model, 'sum-1', 'a provider with no model: the provider\'s own');

  for (const [body, detail] of [
    [{ provider: '' }, 'provider must be a provider name'],
    [{ provider: 7 }, 'provider must be a provider name'],
    [{ model: 'sum-2' }, 'model must be a model name, with its provider'],
    [{ provider: 'sum', model: '' }, 'model must be a model name, with its provider'],
  ]) {
    const bad = await compact(agent, s.id, body);
    assert.deepEqual([bad.status, bad.body.detail], [400, detail], JSON.stringify(body));
  }
  agent.ctx.sessions.update(s.id, { messages: [...agent.ctx.sessions.get(s.id).messages, { id: 'm-5', role: 'user', content: 'and cars' }] });
  const unknown = await compact(agent, s.id, { provider: 'nope' });
  assert.deepEqual([unknown.status, unknown.body.error], [400, 'unknown_provider']);
});
