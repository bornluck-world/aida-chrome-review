import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { compactStoredSession } from '../src/routes/chat.js';
import { claim, unclaim, isClaimed } from '../src/chat/delegate.js';

/**
 * What the queue sends is compacted to fit first, and waits for a compaction
 * (D490): the panel's Send hands a message that needs fitting to the queue,
 * so the panel may close and it still goes, into its own conversation.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 4_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition never held');
    await wait(5);
  }
}
const isSummary = (system) => String(system ?? '').startsWith('Summarise the conversation');
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''));

/** A model with a stated window; summaries can be held by `hold`. */
function model({ window = 1_000_000 } = {}) {
  const seen = { summaries: 0, turns: [] };
  let release = null;
  const provider = {
    seen,
    name: 'own',
    type: 'stub',
    model: 'own-1',
    models: [{ id: 'own-1', contextTokens: window }],
    supportsTools: true,
    hold: () => { const held = new Promise((r) => { release = r; }); provider.held = held; },
    release: () => { release?.(); provider.held = null; },
    async *stream({ messages, system, signal }) {
      if (isSummary(system)) {
        seen.summaries += 1;
        if (provider.held) await Promise.race([provider.held, new Promise((r) => signal?.addEventListener('abort', r))]);
        yield { type: 'text', text: 'the summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.turns.push(messages.map(textOf));
      yield { type: 'text', text: 'answered' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  return provider;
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

function conversation(agent, { turns = 4, chars = 40 } = {}) {
  const s = agent.ctx.sessions.create({ title: 'Long' });
  const messages = [];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i} ${'q'.repeat(chars)}` });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: `answer ${i} ${'a'.repeat(chars)}` });
  }
  agent.ctx.sessions.update(s.id, { provider: 'own', model: 'own-1', messages });
  return s;
}

const queue = (agent, id, text) => agent.fetch(`/sessions/${id}/queue`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ text }) });

test('a queued message that no longer fits is compacted first, then sent on the summary (D490)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // About 8 × 3,000 characters, some 6,000 tokens, past 70% of a 4,000-token window.
  const own = model({ window: 4_000 });
  withProvider(agent, own);
  const s = conversation(agent, { turns: 4, chars: 3_000 });
  assert.equal((await queue(agent, s.id, 'and now?')).status, 201);
  await waitFor(() => own.seen.turns.length === 1);
  assert.ok(own.seen.summaries >= 1, 'compacted first');
  const record = agent.ctx.sessions.get(s.id);
  assert.equal(record.compactions.length, 1);
  assert.equal(record.shortMemory, 'the summary');
  const sent = own.seen.turns[0];
  assert.ok(!sent.some((line) => line.includes('question 0')), 'the lines it stands for are not sent');
  assert.match(sent.at(-1), /and now\?/);
  await waitFor(() => !agent.ctx.agentQueue.view(s.id).sending);

  // One that fits is sent as it is.
  const roomy = model();
  withProvider(agent, roomy);
  const small = conversation(agent, { turns: 1 });
  assert.equal((await queue(agent, small.id, 'short')).status, 201);
  await waitFor(() => roomy.seen.turns.length === 1);
  assert.equal(roomy.seen.summaries, 0);
  assert.equal((agent.ctx.sessions.get(small.id).compactions ?? []).length, 0);
});

test('the queue waits while its conversation is compacted, and sends when the compaction ends (D490)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = conversation(agent, { turns: 2 });
  own.hold();
  const compacting = agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ id: 'c-1' }) });
  await waitFor(() => agent.ctx.compactions.busy(s.id));
  assert.equal((await queue(agent, s.id, 'after the summary')).status, 201);
  await wait(50);
  assert.equal(own.seen.turns.length, 0, 'not sent under the compaction');
  assert.equal(agent.ctx.agentQueue.view(s.id).prompts.length, 1, 'still waiting');
  assert.ok(!agent.ctx.agentQueue.view(s.id).sending, 'in the queue, where × still takes it back, not taken to be sent');
  assert.equal(isClaimed(agent.ctx, s.id), false, 'and the conversation is not held for it');
  own.release();
  await compacting;
  await waitFor(() => own.seen.turns.length === 1);
  assert.ok(!own.seen.turns[0].some((line) => line.includes('question 0')), 'sent on the summary');
  assert.match(own.seen.turns[0].at(-1), /after the summary/);
});

test('a compaction under the caller\'s own hold runs; under anybody else\'s it is refused (D490)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, model());
  const s = conversation(agent, { turns: 2 });
  claim(agent.ctx, s.id);
  try {
    const refused = await compactStoredSession(agent.ctx, s.id, {});
    assert.deepEqual([refused.ok, refused.error], [false, 'turn_running']);
    const done = await compactStoredSession(agent.ctx, s.id, { held: true });
    assert.equal(done.ok, true);
  } finally {
    unclaim(agent.ctx, s.id);
  }
});
