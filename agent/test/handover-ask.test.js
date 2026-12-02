import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { sessionWorkdir } from '../src/sessions/workdir.js';
import { PART_CHARS, saveHandover } from '../src/chat/handover.js';
import { AGY_PART_CHARS } from '../src/agy/fit.js';
import { createHouseCalls } from '../src/chat/house-tools.js';
import { reachShown, shownRecord } from '../src/chat/show.js';

/**
 * D525: every `ask_agent` goes through a handover. The parent's model writes
 * it with `write_handover` (a `.md` in its folder, shown in its turn as a
 * file card), then calls `ask_agent` with its id; the child reads it with
 * `read_handover`, or has it in its message when its model calls no tools.
 */
const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const resultsOf = (messages) => {
  const last = messages.at(-1);
  return Array.isArray(last?.content) ? last.content.filter((p) => p.type === 'tool_result').map((p) => JSON.parse(p.content)) : [];
};
const rawResults = (messages) => {
  const last = messages.at(-1);
  const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b === 'string' ? b : b?.text ?? text(b?.content))).join('') : '');
  return Array.isArray(last?.content) ? last.content.filter((p) => p.type === 'tool_result').map((p) => text(p.content)) : [];
};

/** A parent that runs `rounds` of tool calls in turn; a round may be a function of the last results. */
function parentModel(rounds) {
  const seen = { tools: [], defs: [], results: [] };
  let round = 0;
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, tools }) {
      if (String(messages.at(-1)?.content ?? '').startsWith('Summarise')) { yield { type: 'text', text: 's' }; yield { type: 'done', stopReason: 'end_turn' }; return; }
      seen.tools.push((tools ?? []).map((t) => t.name));
      seen.defs.push(tools ?? []);
      if (round > 0) seen.results.push(resultsOf(messages));
      const next = rounds[round];
      round += 1;
      const calls = typeof next === 'function' ? next(seen.results.at(-1) ?? []) : next;
      if (!calls) { yield { type: 'text', text: 'done' }; yield { type: 'done', stopReason: 'end_turn' }; return; }
      for (const [i, call] of calls.entries()) yield { type: 'tool_use', id: `c-${round}-${i}`, name: call.name, input: call.input };
      yield { type: 'done', stopReason: 'tool_use' };
    },
    async test() { return { ok: true }; },
  };
}

/** A child that reads its handover (when it can) and answers with what it read. */
function childModel({ name = 'child', tools: calls = true, reads = [{ part: 1 }] } = {}) {
  const seen = { calls: [], read: [] };
  return {
    seen,
    name,
    type: 'stub',
    model: 'c-1',
    supportsTools: calls,
    async *stream({ messages, system, tools }) {
      if (String(system).startsWith('Summarise the conversation')) { yield { type: 'text', text: 'summary' }; yield { type: 'done', stopReason: 'end_turn' }; return; }
      seen.calls.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      const results = rawResults(messages);
      if (results.length) seen.read.push(...results);
      const step = seen.calls.length - 1;
      const asked = typeof messages.at(-1)?.content === 'string' ? messages.at(-1).content : '';
      const id = /read_handover \(id "([^"]+)"\)/.exec(messages.find((m) => typeof m.content === 'string' && m.content.includes('read_handover (id'))?.content ?? '')?.[1];
      if (calls && id && step < reads.length) {
        yield { type: 'tool_use', id: `r-${step}`, name: 'read_handover', input: { id: reads[step].id ?? id, part: reads[step].part } };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', text: `child read: ${seen.read.join(' || ') || asked}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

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

async function ask(agent, sessionId, text = 'go') {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId, messageId: `m-${Math.random().toString(36).slice(2)}`, question: { id: `m-${Math.random().toString(36).slice(2)}`, content: text }, messages: [{ role: 'user', content: text }] }),
  });
  assert.equal(res.status, 200);
  return (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
}

/** A parent conversation with two agents attached: #a1 and #a2. */
function family(agent, { childProvider = 'child' } = {}) {
  const a = agent.ctx.sessions.create({ title: 'Planning' });
  const b = agent.ctx.sessions.create({ title: 'Price Scout' });
  const c = agent.ctx.sessions.create({ title: 'Writer' });
  agent.ctx.sessions.update(b.id, { provider: childProvider, model: 'c-1' });
  agent.ctx.sessions.update(c.id, { provider: childProvider, model: 'c-1' });
  agent.ctx.sessions.update(a.id, { provider: 'parent', model: 'p-1', agents: [{ id: b.id }, { id: c.id }] });
  return { a, b, c, dir: sessionWorkdir(agent.ctx.config, a.id) };
}

const SPEC = '# Goal\nFind the cheapest 14-inch laptop.\n\n## Rules\n- Budget: 900 EUR\n- Code word: HERON-7\n';

test('ask_agent needs a handover: without one it is refused and the child never runs; write_handover is offered beside it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentModel([[{ name: 'ask_agent', input: { agent: '#a1', task: 'find a laptop' } }]]);
  const child = childModel();
  withProviders(agent, [parent, child]);
  const { a } = family(agent);
  await ask(agent, a.id);

  const [refused] = parent.seen.results[0];
  assert.equal(refused.status, 'refused');
  assert.match(refused.detail, /^Write the handover first with write_handover/);
  assert.equal(child.seen.calls.length, 0, 'the child never ran');

  const defs = parent.seen.defs[0];
  const askDef = defs.find((d) => d.name === 'ask_agent');
  assert.deepEqual(askDef.input_schema.required, ['agent', 'task', 'handover']);
  const write = defs.find((d) => d.name === 'write_handover');
  assert.ok(write, 'write_handover is offered where ask_agent is');
  assert.deepEqual(write.input_schema.properties.agent.enum, ['#a1', '#a2']);
  assert.deepEqual(write.input_schema.required, ['agent', 'markdown']);
});

test('write_handover keeps the .md in the parent folder and shows it as a file card; the child reads it with read_handover', async (t) => {
  // No shell on this machine, so show_files is not offered: the card shows anyway.
  const agent = await startTestAgent({}, { powershell: false });
  t.after(() => agent.close());
  const parent = parentModel([
    [{ name: 'write_handover', input: { agent: '#a1', markdown: SPEC } }],
    ([written]) => [{ name: 'ask_agent', input: { agent: '#a1', task: 'Find the laptop the handover describes.', handover: written.handover } }],
  ]);
  const child = childModel();
  withProviders(agent, [parent, child]);
  const { a, b, dir } = family(agent);
  const events = await ask(agent, a.id);

  const [written] = parent.seen.results[0];
  assert.equal(written.status, 'written');
  assert.match(written.handover, /^a1-\d{8}-\d{6}$/);
  assert.equal(written.path, join(dir, 'handover', `${written.handover}.md`));
  assert.equal(readFileSync(written.path, 'utf8'), SPEC.trim() + '\n');
  assert.match(written.detail, /^Now call ask_agent with agent "#a1", handover "a1-/);

  // Shown in the parent's turn, as show_files shows a file — whatever the
  // Tools tab says about show_files.
  const card = events.find((e) => e.type === 'tool_finished' && e.shown?.files?.length);
  assert.ok(card, 'a file card in the turn');
  assert.equal(card.shown.files[0].path, written.path);
  assert.equal(card.shown.files[0].kind, 'text');
  assert.match(card.note, /^Handover for #a1 · \d+ characters$/);
  assert.ok(!parent.seen.tools[0].includes('show_files'), 'show_files is off for this parent');
  const reached = await reachShown(card.shown.files[0], agent.ctx.config.home);
  assert.ok(reached.real, 'served, though the conversation folders are in AIDA\'s own folder here');

  // The child: told where it is, offered read_handover, and read it.
  const [first] = child.seen.calls;
  assert.match(first.messages.at(-1).content, /^Find the laptop the handover describes\.\n\nRead the handover first with read_handover \(id "a1-\d{8}-\d{6}"\)/);
  assert.ok(first.tools.includes('read_handover'));
  assert.equal(child.seen.read.length, 1);
  assert.match(child.seen.read[0], /^\[handover a1-\d{8}-\d{6} · part 1 of 1 · /);
  assert.ok(child.seen.read[0].includes('Code word: HERON-7'));
  const [answered] = parent.seen.results[1];
  assert.equal(answered.status, 'done');
  assert.match(answered.reply, /HERON-7/, 'the answer used what only the handover said');

  // The child's record has the task and the pointer, not the whole handover.
  await agent.ctx.sessions.flushAll();
  const line = agent.ctx.sessions.get(b.id).messages.find((m) => m.role === 'user' && String(m.content).startsWith('Find the laptop'));
  assert.ok(line && !line.content.includes('HERON-7'));
});

test('a handover for another agent, one that does not exist, and reading another id are refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentModel([
    [{ name: 'write_handover', input: { agent: '#a2', markdown: SPEC } }, { name: 'write_handover', input: { agent: '#a1', markdown: '' } }, { name: 'write_handover', input: { agent: '#a9', markdown: SPEC } }],
    ([forA2]) => [
      { name: 'ask_agent', input: { agent: '#a1', task: 'go', handover: forA2.handover } },
      { name: 'ask_agent', input: { agent: '#a1', task: 'go', handover: 'a1-20260101-000000' } },
      { name: 'ask_agent', input: { agent: '#a1', task: 'go', handover: '../../keys/x' } },
    ],
  ]);
  const child = childModel();
  withProviders(agent, [parent, child]);
  const { a } = family(agent);
  await ask(agent, a.id);

  const [forA2, empty, nobody] = parent.seen.results[0];
  assert.equal(forA2.status, 'written');
  assert.equal(empty.status, 'refused');
  assert.match(empty.detail, /`markdown` is empty/);
  assert.equal(nobody.status, 'refused');
  const [other, missing, unsafe] = parent.seen.results[1];
  assert.equal(other.status, 'refused');
  assert.match(other.detail, /was written for another agent/);
  assert.equal(missing.status, 'refused');
  assert.match(missing.detail, /No handover "a1-20260101-000000"/);
  assert.equal(unsafe.status, 'refused');
  assert.equal(child.seen.calls.length, 0);

  // In the child, only the handover it was given.
  const turn = { emit() {} };
  const dir = sessionWorkdir(agent.ctx.config, a.id);
  saveHandover(dir, { id: 'a1-x', text: 'given' });
  saveHandover(dir, { id: 'a2-y', text: 'not given' });
  const house = createHouseCalls(agent.ctx, { turn, sessionId: a.id, provider: { type: 'stub' }, delegated: { handover: { dir, id: 'a1-x' } } });
  const wrong = await house.run('read_handover', { id: 'a2-y' });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content, /id "a1-x"/);
  assert.match((await house.run('read_handover', { id: 'a1-x' })).content, /given/);

  // Servable at once, before the turn is saved: the panel asks for the
  // card's bytes the moment the call ends.
  const parentHouse = createHouseCalls(agent.ctx, { turn, sessionId: a.id, provider: { type: 'stub' } });
  const written = JSON.parse((await parentHouse.run('write_handover', { agent: '#a1', markdown: 'mid-turn' })).content);
  assert.equal(written.status, 'written');
  assert.equal(shownRecord(agent.ctx, a.id, written.path)?.path, written.path);
});

test('a child whose model calls no tools has the handover in its message; an agy child reads 9,000 characters a part', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentModel([
    [{ name: 'write_handover', input: { agent: '#a1', markdown: SPEC } }],
    ([written]) => [{ name: 'ask_agent', input: { agent: '#a1', task: 'Answer from the handover.', handover: written.handover } }],
  ]);
  const plain = childModel({ name: 'plain', tools: false });
  withProviders(agent, [parent, plain]);
  const { a } = family(agent, { childProvider: 'plain' });
  await ask(agent, a.id);
  const [first] = plain.seen.calls;
  assert.ok(!first.tools.includes('read_handover'));
  const said = first.messages.at(-1).content;
  assert.match(said, /^Answer from the handover\.\n\nThe handover, everything this task needs:\n\n# Goal/);
  assert.ok(said.includes('Code word: HERON-7'));

  // Parts: an agy model sees an MCP result to ~10,000 characters (D524).
  const dir = sessionWorkdir(agent.ctx.config, a.id);
  const long = Array.from({ length: 4_000 }, (_, i) => `line ${i} of the spec`).join('\n');
  saveHandover(dir, { id: 'a1-long', text: long });
  const turn = { emit() {} };
  const partOf = async (type) => (await createHouseCalls(agent.ctx, { turn, sessionId: a.id, provider: { type }, delegated: { handover: { dir, id: 'a1-long' } } }).run('read_handover', { id: 'a1-long', part: 1 })).content;
  const agyPart = await partOf('agy');
  assert.match(agyPart, /· part 1 of \d+ ·/);
  assert.ok(agyPart.length <= AGY_PART_CHARS + 300, `agy: ${agyPart.length}`);
  const otherPart = await partOf('codex');
  assert.match(otherPart, /· part 1 of 1 ·/, `up to ${PART_CHARS} for another model`);
});

test('a queued task keeps its handover and its child reads it when it runs', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentModel([
    [{ name: 'write_handover', input: { agent: '#a1', markdown: SPEC } }],
    ([written]) => [{ name: 'ask_agent', input: { agent: '#a1', task: 'Queued: find it.', handover: written.handover, queue: true } }],
  ]);
  const child = childModel();
  withProviders(agent, [parent, child]);
  const { a } = family(agent);
  await ask(agent, a.id);
  const [queued] = parent.seen.results[1];
  assert.equal(queued.status, 'queued');
  const end = Date.now() + 5_000;
  while (child.seen.read.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.ok(child.seen.read[0]?.includes('Code word: HERON-7'), 'read when it ran');
  const files = readdirSync(join(sessionWorkdir(agent.ctx.config, a.id), 'handover'));
  assert.equal(files.length, 1);
});

test("agy's tool guide says to write the handover before ask_agent, only where both are offered", async () => {
  const { toolsGuide } = await import('../src/agy/tools.js');
  const tool = (name) => ({ name, input_schema: { type: 'object', properties: {} } });
  const line = "Before every ask_agent call, call write_handover for that agent first, and pass the id it returns as ask_agent's handover.";
  assert.ok(toolsGuide([tool('ask_agent'), tool('write_handover')]).endsWith(`\n${line}`));
  assert.ok(!toolsGuide([tool('add_memory')]).includes('write_handover'));
});
