import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { agentReads, listAgentsTool } from '../src/chat/delegate.js';
import { DEFAULT_INSTRUCTION } from '../src/chat/default-instruction.js';

/**
 * `list_agents` (D446): the parent's model reads the agents `ask_agent`
 * offers in full — instruction, memory, whether each is free — to choose one.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

function withProviders(agent, providers) {
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve: (name) => {
      if (!name) return providers[0];
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => providers.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
}

/** A parent whose first round calls `list_agents` with `input`, and whose second ends. */
function listingParent(input = {}) {
  const seen = { tools: [], result: null };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, tools }) {
      const last = messages.at(-1);
      const part = Array.isArray(last?.content) ? last.content.find((p) => p.type === 'tool_result') : null;
      if (!part) {
        seen.tools = tools ?? [];
        yield { type: 'tool_use', id: 'call-1', name: 'list_agents', input };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      seen.result = JSON.parse(part.content);
      yield { type: 'text', text: 'chose' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

const child = { name: 'child', type: 'stub', model: 'c-1', supportsTools: true, async *stream() {}, async test() { return { ok: true }; } };

async function ask(agent, sessionId) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      messageId: 'm-1',
      question: { id: 'm-q', content: 'which agent?' },
      messages: [{ role: 'user', content: 'which agent?' }],
    }),
  });
  assert.equal(res.status, 200);
  await res.text();
}

/** A parent with three agents: one with an instruction and memory, one on the default, one switched off. */
function threeAgents(agent) {
  const s = agent.ctx.sessions;
  const a = s.create({ title: 'Planning' });
  const b = s.create({ title: 'Price Scout' });
  const c = s.create({ title: 'Notes' });
  const d = s.create({ title: 'Hidden' });
  s.update(b.id, { provider: 'child', model: 'c-1', instruction: 'You are B. Find prices.\nAlways in euros.', shortMemory: 'Compared three laptops last week.' });
  s.addShort(b.id, { text: 'The user likes ThinkPads.' });
  s.update(a.id, { agents: [{ id: b.id }, { id: c.id }, { id: d.id, off: true }] });
  return { a: s.get(a.id), b: s.get(b.id), c: s.get(c.id), d: s.get(d.id) };
}

test('the parent reads each agent whole: instruction, memory and whether it is free, not its model', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = listingParent();
  withProviders(agent, [parent, child]);
  const { a } = threeAgents(agent);

  await ask(agent, a.id);

  // Offered beside ask_agent, which points to it; only the agents switched on.
  const offered = parent.seen.tools.find((x) => x.name === 'list_agents');
  assert.ok(offered, 'list_agents is offered');
  assert.deepEqual(offered.input_schema.properties.agents.items.enum, ['#a1', '#a2']);
  assert.match(parent.seen.tools.find((x) => x.name === 'ask_agent').description, /list_agents reads each one's whole instruction and memory/);

  const { status, count, agents } = parent.seen.result;
  assert.equal(status, 'listed');
  assert.equal(count, 2);
  const [scout, notes] = agents;
  assert.equal(scout.agent, '#a1');
  assert.equal(scout.title, 'Price Scout');
  // Not the model (D447).
  assert.deepEqual(Object.keys(scout), ['agent', 'title', 'state', 'instruction', 'memory', 'sharedMemory']);
  assert.doesNotMatch(offered.description, /model/);
  assert.equal(scout.state, 'free');
  // The whole instruction, not the first line ask_agent's description shows.
  assert.equal(scout.instruction, 'You are B. Find prices.\nAlways in euros.');
  assert.match(scout.memory, /^Compared three laptops last week\.\n- #smf2 The user likes ThinkPads\.$/);
  assert.equal(scout.sharedMemory, 'the same as yours');

  assert.equal(notes.agent, '#a2');
  assert.equal(notes.instruction, `(none of its own; the default) ${DEFAULT_INSTRUCTION.trim()}`);
  assert.equal(notes.memory, '(none)');
  assert.equal(notes.model, undefined);
});

test('`agents` reads only those; shared memory shows where it differs; a turn of its own is busy', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProviders(agent, [listingParent(), child]);
  const s = agent.ctx.sessions;
  const { a, c } = threeAgents(agent);

  // Only #a2.
  assert.deepEqual(agentReads(agent.ctx, a, ['#a2']).map((x) => x.agent), ['#a2']);
  // The switched-off one is never read.
  assert.deepEqual(agentReads(agent.ctx, a, ['#a3']), []);

  // A long-term line the parent leaves out but the agent keeps.
  const { fragment } = s.addLong({ text: 'Prices in euros.' });
  s.update(a.id, { longOff: [fragment.id] });
  const [scout] = agentReads(agent.ctx, s.get(a.id), ['#a1']);
  assert.match(scout.sharedMemory, /#lmf2 Prices in euros\./);

  // A turn of its own running: busy.
  agent.ctx.turns.list = () => [{ sessionId: c.id, state: 'running' }];
  const [, notes] = agentReads(agent.ctx, s.get(a.id));
  assert.equal(notes.state, 'busy: running a turn of its own; asking now waits in its queue');
});

test('a long instruction and memory come back whole, uncut (D447)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions;
  const { a, b } = threeAgents(agent);
  const long = 'x'.repeat(50_000);
  s.update(b.id, { instruction: long, shortMemory: `y${long}` });
  const [scout] = agentReads(agent.ctx, s.get(a.id), ['#a1']);
  assert.equal(scout.instruction, long);
  assert.ok(scout.memory.startsWith(`y${long}`), 'the memory is whole');
  assert.ok(!scout.memory.includes('more characters'));
});

test('not offered to a child turn, a model without tools, or a conversation with no agent on', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions;
  const { a, b, c } = threeAgents(agent);
  const tools = { supportsTools: true };
  assert.ok(listAgentsTool(agent.ctx, a, { provider: tools }));
  assert.equal(listAgentsTool(agent.ctx, a, { provider: tools, delegated: true }), null);
  assert.equal(listAgentsTool(agent.ctx, a, { provider: { supportsTools: false } }), null);
  s.update(a.id, { agents: [{ id: b.id, off: true }, { id: c.id, off: true }] });
  assert.equal(listAgentsTool(agent.ctx, s.get(a.id), { provider: tools }), null);
});
