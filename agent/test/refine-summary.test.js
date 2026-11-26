import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { wireMessages } from '../src/chat/wire.js';
import { namesSummary } from '../src/chat/memory-tools.js';

/**
 * Refine on the summary (D484): `update_memory` rewrites `#smf1` in a turn
 * whose message, or a steer taken in it (D478), names it; in any other turn
 * the summary stays Compact's.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

/** A conversation on a stub whose turns `script(n)` writes, with a summary already written. */
async function conversation(t, script) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  let n = 0;
  const provider = {
    name: 'p', type: 'stub', model: 'p-1', supportsTools: true,
    async *stream() {
      n += 1;
      yield* script(n);
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: 'p', type: 'stub', model: 'p-1', ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create({ title: 'Trip' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1', autoTasks: false, shortMemory: 'we planned a trip to Lisbon' });
  const ask = async (text) => {
    const question = { id: `m-q${randomUUID().slice(0, 8)}`, role: 'user', content: text };
    const session = agent.ctx.sessions.get(s.id);
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ sessionId: s.id, messageId: `m-r${randomUUID().slice(0, 8)}`, system: 'You help.', question: { id: question.id, content: text }, messages: wireMessages({ ...session, messages: [...session.messages, question] }) }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    await agent.ctx.sessions.flush(s.id);
    const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
    return events.filter((e) => e.type === 'tool_finished').map((e) => JSON.parse(e.output));
  };
  return { agent, id: s.id, ask };
}

const rewrite = function* (id = 'tu-1') {
  const input = { id: '#smf1', text: 'Lisbon in May, by train' };
  yield { type: 'tool_use', id, name: 'update_memory', input };
  yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id, name: 'update_memory', input }] };
};
const answer = function* () {
  yield { type: 'text', text: 'ok' };
  yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text: 'ok' }] };
};

test('the summary is rewritten in a turn whose message names it, and only then (D484)', async (t) => {
  const { agent, id, ask } = await conversation(t, function* (n) {
    if (n % 2) yield* rewrite(`tu-${n}`);
    else yield* answer();
  });
  const [refused] = await ask('make the summary shorter');
  assert.equal(refused.status, 'refused');
  assert.match(refused.detail, /^#smf1 is the summary Compact writes; it is rewritten only when the user asks \(Refine in the Memory tab\)\.$/);
  assert.equal(agent.ctx.sessions.get(id).shortMemory, 'we planned a trip to Lisbon');

  const [done] = await ask('Refine memory #smf1:\n> we planned a trip to Lisbon\n\nsay when and how');
  assert.deepEqual([done.status, done.id, done.scope], ['updated', '#smf1', 'short']);
  assert.equal(agent.ctx.sessions.get(id).shortMemory, 'Lisbon in May, by train');
  assert.equal(agent.ctx.sessions.memoryLists(id).short[0].text, 'Lisbon in May, by train', 'the Memory tab\'s first line');
  // A message in blocks, as one with a picture is sent.
  agent.ctx.sessions.update(id, { shortMemory: 'before' });
  const [again] = await ask([{ type: 'text', text: 'Refine memory #smf1:\n> before' }, { type: 'text', text: 'shorter' }]);
  assert.equal(again.status, 'updated');
  assert.equal(agent.ctx.sessions.get(id).shortMemory, 'Lisbon in May, by train');
});

test('a steer that names the summary, taken in the turn, lets that turn rewrite it (D478, D484)', async (t) => {
  let id = null;
  let agentRef = null;
  const { agent, id: sid, ask } = await conversation(t, function* (n) {
    if (n === 1) {
      agentRef.ctx.agentQueue.queuePrompt(id, 'and refine smf1 while you are at it', { steer: true });
      const input = {};
      yield { type: 'tool_use', id: 'tu-0', name: 'list_memory', input };
      yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'tu-0', name: 'list_memory', input }] };
      return;
    }
    if (n === 2) {
      yield* rewrite();
      return;
    }
    yield* answer();
  });
  id = sid;
  agentRef = agent;
  const [, done] = await ask('look at my memory');
  assert.equal(done.status, 'updated');
  assert.equal(agent.ctx.sessions.get(id).shortMemory, 'Lisbon in May, by train');
});

test('what names the summary: #smf1 or smf1, any case; never #smf10 or a word that ends in it', () => {
  for (const said of ['Refine memory #smf1:\n> x', 'refine smf1', 'fix SMF1.', '(#smf1)']) assert.equal(namesSummary(said), true, said);
  for (const said of ['refine #smf10', 'asmf1', '#lmf1', '', null]) assert.equal(namesSummary(said), false, String(said));
});
