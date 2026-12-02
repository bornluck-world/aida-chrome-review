import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent, ownWords, handOverEvents } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { recordOf, noteText, arrivalsText } from '../src/chat/wire.js';
import { HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { claim, unclaim } from '../src/chat/delegate.js';
import { TELL_PARENT_TOOL, NOTES_PER_TASK, NOTE_MAX, createTellParent, tellParentTool } from '../src/chat/tell-parent.js';

/**
 * `tell_parent` (D487): a conversation working on another's task sends it a
 * note. A running turn of the asker takes it at its next round; an idle one
 * is not woken, and the note goes in with the task's answer.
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
const gate = () => {
  let open;
  const shut = new Promise((r) => { open = r; });
  return { shut, open };
};
const isSummary = (system) => String(system).startsWith('Summarise the conversation');
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((p) => p.text ?? (typeof p.content === 'string' ? p.content : '')).join(''));
const lastUser = (messages) => ownWords(textOf(messages.findLast((x) => x.role === 'user')).replace(/^\[record\][\s\S]*?\[\/record\]\s*/, ''));
const hasToolResult = (messages) => Array.isArray(messages.at(-1)?.content) && messages.at(-1).content.some((p) => p.type === 'tool_result');
const lastResult = (messages) => messages.at(-1).content.find((p) => p.type === 'tool_result').content;

/** An agent whose task sends `note` first (when given), then answers once `hold` opens. */
function agentModel(name, { note = null } = {}) {
  const seen = { tools: [], results: [], hold: null };
  return {
    seen,
    name,
    type: 'stub',
    model: `${name}-1`,
    supportsTools: true,
    async *stream({ messages, system, tools, signal }) {
      if (isSummary(system)) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.tools.push((tools ?? []).map((t) => t.name));
      if (note && !hasToolResult(messages)) {
        const input = { text: note };
        yield { type: 'tool_use', id: `n-${seen.tools.length}`, name: TELL_PARENT_TOOL, input };
        yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id: `n-${seen.tools.length}`, name: TELL_PARENT_TOOL, input }] };
        return;
      }
      if (hasToolResult(messages)) seen.results.push(JSON.parse(lastResult(messages)));
      if (seen.hold) await Promise.race([seen.hold.shut, new Promise((r) => signal?.addEventListener('abort', r))]);
      yield { type: 'text', text: `${name} result` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** The asker: `script(n, messages)` writes its n-th request; every request is kept. */
function askerModel(script) {
  const seen = { calls: [], tools: [] };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system, tools, workdir }) {
      if (isSummary(system)) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.calls.push(messages);
      seen.tools.push((tools ?? []).map((t) => t.name));
      yield* handOverEvents(workdir, script(seen.calls.length, messages));
    },
    async test() { return { ok: true }; },
  };
}

const say = function* (text) {
  yield { type: 'text', text };
  yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text }] };
};
const use = function* (name, input, id = `c-${Math.random().toString(36).slice(2)}`) {
  yield { type: 'tool_use', id, name, input };
  yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] };
};

async function setup(t, { script, note = 'the cache is the cause' }) {
  const agent = await startTestAgent({ agents: { idleCompactMs: 60_000 } });
  t.after(() => agent.close());
  const asker = askerModel(script);
  const b = agentModel('B', { note });
  const a = agentModel('A');
  const providers = [asker, b, a];
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: asker,
    resolve: (name) => {
      if (!name) return asker;
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => providers.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
  const planning = agent.ctx.sessions.create({ title: 'Planning' });
  agent.ctx.sessions.update(planning.id, { provider: 'parent', model: 'p-1' });
  const ids = {};
  for (const name of ['A', 'B']) {
    const s = agent.ctx.sessions.create({ title: name });
    agent.ctx.sessions.update(s.id, { provider: name, model: `${name}-1` });
    ids[name] = s.id;
  }
  agent.ctx.sessions.update(planning.id, { agents: [{ id: ids.A }, { id: ids.B }] });
  const ask = async (text) => {
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({
        sessionId: planning.id, provider: 'parent', model: 'p-1',
        messageId: `m-${Math.random().toString(36).slice(2)}`,
        question: { id: `m-${Math.random().toString(36).slice(2)}`, content: text },
        messages: [{ role: 'user', content: text }],
      }),
    });
    assert.equal(res.status, 200);
    await res.text();
  };
  const view = () => agent.ctx.agentQueue.view(planning.id);
  const notes = () => view().line.filter((i) => i.kind === 'note');
  return { agent, asker, a, b, planning, ids, ask, view, notes };
}

test('the asker idle: a note waits for its task, is never a turn of its own, and goes in with the answer (D487)', async (t) => {
  const { agent, asker, b, planning, ids, ask, view, notes } = await setup(t, {
    script: function* (n, messages) {
      if (n === 1) { yield* use('ask_agent', { agent: '#a2', task: 'fix the totals', queue: true }); return; }
      yield* say(hasToolResult(messages) ? 'queued it' : 'read it');
    },
  });
  b.seen.hold = gate();
  await ask('go');
  assert.equal(asker.seen.calls.length, 2, 'the turn that queued it is over');

  // B sends its note while it works: it waits in the line, from #a2, not You.
  await waitFor(() => notes().length === 1);
  const [waiting] = notes();
  assert.equal(waiting.kind, 'note');
  assert.deepEqual([waiting.text, waiting.agent, waiting.title, waiting.childId, waiting.waits], ['the cache is the cause', '#a2', 'B', ids.B, true]);
  assert.equal(waiting.taskId, view().tasks.find((r) => r.childId === ids.B).id);
  assert.deepEqual(b.seen.results[0], { status: 'sent', detail: 'It reads it at its next step, or with your answer. Go on with the task.', left: NOTES_PER_TASK - 1 });
  await wait(150);
  assert.equal(asker.seen.calls.length, 2, 'the asker is not woken by a note');

  // Only offered to the turn working on the task.
  assert.ok(b.seen.tools[0].includes(TELL_PARENT_TOOL));
  assert.ok(asker.seen.tools.every((names) => !names.includes(TELL_PARENT_TOOL)));

  // The answer comes: one turn, the note first, then the answer.
  b.seen.hold.open();
  await waitFor(() => asker.seen.calls.length === 3);
  const said = lastUser(asker.seen.calls[2]);
  assert.match(said, /^An agent answered a task you queued, with a note sent while working\.\n\n#a2 \("B"\) says, while it works on a task you gave it:\nthe cache is the cause\n\n---\n\n#a2 \("B"\) answered the task you queued:\n> fix the totals\n\nB result$/);
  await agent.ctx.sessions.flushAll();
  const line = agent.ctx.sessions.get(planning.id).messages.findLast((m) => m.answer);
  assert.deepEqual([line.answer.agent, line.answer.notes, line.answer.kind], ['#a2', 1, undefined]);
  await waitFor(() => notes().length === 0 && view().answers === 0);
});

test('the asker running: its next round takes the note, said as the agent\'s, kept on the reply and in its record (D487)', async (t) => {
  let ctxRef = null;
  let planningId = null;
  const { agent, asker, b, planning, ids, ask, notes } = await setup(t, {
    script: async function* (n, messages) {
      if (n === 1) { yield* use('ask_agent', { agent: '#a2', task: 'fix the totals', queue: true }); return; }
      if (n === 2) {
        // Still working when the note comes.
        await waitFor(() => ctxRef.agentQueue.view(planningId).line.some((i) => i.kind === 'note'));
        yield* use('list_memory', {});
        return;
      }
      if (n === 3) { yield* say('noted'); return; }
      yield* say(`turn ${n}`);
    },
  });
  ctxRef = agent.ctx;
  planningId = planning.id;
  b.seen.hold = gate();
  await ask('go');
  const result = lastResult(asker.seen.calls[2]);
  assert.ok(result.endsWith('\n\n(This reached the conversation while you worked.)\n\n#a2 ("B") says, while it works on a task you gave it:\nthe cache is the cause'), result);
  assert.equal(notes().length, 0, 'taken, though its task still runs');
  await agent.ctx.sessions.flushAll();
  const reply = agent.ctx.sessions.get(planning.id).messages.findLast((m) => m.role === 'assistant');
  assert.deepEqual(reply.arrived.map((a) => [a.kind, a.agent, a.title, a.sessionId, a.text, a.round]), [['note', '#a2', 'B', ids.B, 'the cache is the cause', 2]]);
  assert.match(recordOf(reply), /\[note\] #a2 sent this while working on its task, at round 2:\nthe cache is the cause\n\[\/note\]/);

  // Its answer later is a turn of its own, with no note left to carry.
  b.seen.hold.open();
  await waitFor(() => asker.seen.calls.length === 4);
  assert.match(lastUser(asker.seen.calls[3]), /^#a2 \("B"\) answered the task you queued:/);
  await agent.ctx.sessions.flushAll();
  assert.equal(agent.ctx.sessions.get(planning.id).messages.findLast((m) => m.answer).answer.notes, undefined);
});

test('a waiting call\'s note left over is dropped; a cancelled task takes its notes; × takes one back; no asker, no note (D487)', async (t) => {
  const { agent, asker, a, planning, ids, notes } = await setup(t, { script: function* () { yield* say('hi'); }, note: null });
  const queue = agent.ctx.agentQueue;
  // From a waiting call whose turn is over (no task): dropped, nobody woken.
  queue.queueNote(planning.id, { text: 'left over', childId: ids.B });
  await waitFor(() => notes().length === 0 && !agent.ctx.agentQueue.view(planning.id).line.length);
  await wait(100);
  assert.equal(asker.seen.calls.length, 0);

  // A queued task's note goes with the task when it is cancelled.
  a.seen.hold = gate();
  const placed = queue.queueTask({ parentId: planning.id, childId: ids.A, task: 'slow one' });
  const taskId = placed.id ?? queue.view(planning.id).tasks[0].id;
  await waitFor(() => queue.view(planning.id).tasks.some((r) => r.state === 'running'));
  queue.queueNote(planning.id, { text: 'about the slow one', childId: ids.A, taskId });
  const second = queue.queueNote(planning.id, { text: 'another', childId: ids.A, taskId });
  assert.equal(notes().length, 2);
  assert.equal(queue.removeItem(planning.id, second.id), true, '× takes a note back');
  assert.deepEqual(notes().map((i) => i.text), ['about the slow one']);
  queue.cancel(planning.id, taskId);
  assert.equal(notes().length, 0);
  a.seen.hold.open();
  assert.equal(queue.queueNote('c-gone', { text: 'x', childId: ids.A }), null);
  await wait(50);
  assert.equal(asker.seen.calls.length, 0);
});

test('a note moves up to its answer when it comes, so nothing between sends it alone; one whose task is gone goes alone, as notes (D487)', async (t) => {
  const { agent, asker, a, planning, ids, view } = await setup(t, { script: function* () { yield* say('read'); }, note: null });
  const queue = agent.ctx.agentQueue;
  // The asker busy: nothing is sent while the line forms.
  claim(agent.ctx, planning.id);
  a.seen.hold = gate();
  queue.queueTask({ parentId: planning.id, childId: ids.A, task: 'slow one' });
  await waitFor(() => view().tasks.some((r) => r.state === 'running'));
  const taskId = view().tasks[0].id;
  queue.queueNote(planning.id, { text: 'halfway', childId: ids.A, taskId });
  queue.queueScheduled({ sessionId: planning.id, taskId: 't-x', kind: 'prompt', text: 'daily report', firedAt: Date.now() });
  assert.deepEqual(view().line.map((i) => i.kind), ['note', 'scheduled']);
  a.seen.hold.open();
  await waitFor(() => view().line.some((i) => i.kind === 'answer'));
  assert.deepEqual(view().line.map((i) => i.kind), ['scheduled', 'note', 'answer'], 'the note beside its answer');
  queue.cancel(planning.id);
  queue.removeItem(planning.id, view().line[0].id);

  // A note whose task is no longer there (pruned) goes, alone, marked as notes.
  queue.queueNote(planning.id, { text: 'orphan', childId: ids.A, taskId: 'q-00000000-0000-4000-8000-000000000000' });
  unclaim(agent.ctx, planning.id);
  queue.resume?.(planning.id);
  await waitFor(() => asker.seen.calls.length === 1);
  assert.equal(lastUser(asker.seen.calls[0]), 'A note from agents working on tasks you queued.\n\n#a1 ("A") says, while it works on a task you gave it:\norphan');
  await agent.ctx.sessions.flushAll();
  const line = agent.ctx.sessions.get(planning.id).messages.findLast((m) => m.answer);
  assert.deepEqual([line.answer.agent, line.answer.kind, line.answer.notes, line.answer.sessionId], ['#a1', 'notes', 1, ids.A]);
});

test('tell_parent: only for a turn on a task; refused when empty, too long or past the limit; queued with its task (D487)', async () => {
  assert.ok(HOUSE_TOOLS.has(TELL_PARENT_TOOL));
  const tool = tellParentTool();
  assert.equal(tool.name, 'tell_parent');
  assert.deepEqual(tool.input_schema.required, ['text']);
  assert.match(tool.description, /Your final answer reaches it anyway when you finish, so do not use this for progress reports/);
  assert.equal(NOTES_PER_TASK, 5);
  assert.equal(NOTE_MAX, 1_000);
  const call = (_name, _input, fn) => fn((payload, note) => ({ payload, note }));
  const queued = [];
  const ctx = {
    sessions: { get: (id) => (id === 'c-p' ? { title: 'Planning' } : null) },
    agentQueue: { queueNote: (parentId, note) => { queued.push([parentId, note]); return { id: 'q-1' }; } },
  };
  const off = createTellParent(ctx, { sessionId: 'c-b', delegated: null, call });
  assert.match((await off({ text: 'x' })).payload.detail, /not working on another conversation's task/);
  const tell = createTellParent(ctx, { sessionId: 'c-b', delegated: { parentId: 'c-p', taskId: 'q-9' }, call });
  assert.match((await tell({ text: '   ' })).payload.detail, /empty/);
  assert.match((await tell({})).payload.detail, /empty/);
  assert.match((await tell({ text: 'x'.repeat(NOTE_MAX + 1) })).payload.detail, /at most 1000 characters/);
  assert.equal((await tell({ text: 'x'.repeat(NOTE_MAX) })).payload.status, 'sent');
  const first = await tell({ text: '  found it  ' });
  assert.equal(first.note, 'Told “Planning” · found it');
  assert.deepEqual(queued[1], ['c-p', { text: 'found it', childId: 'c-b', taskId: 'q-9' }]);
  for (let i = 0; i < 3; i += 1) assert.equal((await tell({ text: `n${i}` })).payload.status, 'sent');
  assert.match((await tell({ text: 'one more' })).payload.detail, /At most 5 notes a task/);
  assert.equal(queued.length, 5);
  // A waiting call's note: no task.
  const waiting = createTellParent(ctx, { sessionId: 'c-b', delegated: { parentId: 'c-p' }, call });
  await waiting({ text: 'y' });
  assert.equal(queued.at(-1)[1].taskId, null);
  // The asker gone.
  const gone = createTellParent({ ...ctx, agentQueue: { queueNote: () => null } }, { sessionId: 'c-b', delegated: { parentId: 'c-x' }, call });
  assert.match((await gone({ text: 'y' })).payload.detail, /is gone/);
});

test('how a note reads to the asker, alone and among answers (D487)', () => {
  assert.equal(noteText({ agent: '#a2', title: 'B', text: 'hi' }), '#a2 ("B") says, while it works on a task you gave it:\nhi');
  assert.equal(noteText({ text: 'hi' }), 'An agent says, while it works on a task you gave it:\nhi');
  assert.equal(
    arrivalsText([{ kind: 'answer', text: 'ANSWER' }, { kind: 'steer', text: 'S' }, { kind: 'note', agent: '#a1', text: 'N' }]),
    '(This reached the conversation while you worked.)\n\nThe user says, while you work:\nS\n\nANSWER\n\n#a1 says, while it works on a task you gave it:\nN',
    'the person first, then the agents in the order they came',
  );
});
