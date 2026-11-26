import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { startTestAgent } from './helpers.js';
import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { ProviderError } from '../src/providers/base.js';
import { claim } from '../src/chat/delegate.js';
import { createAgentQueue } from '../src/chat/agent-queue.js';
import { wireMessages, recordOf, arrivalsText, clipArrival, ARRIVAL_KEPT } from '../src/chat/wire.js';

/**
 * Steer, and answers into a running turn (D478).
 *
 * A steer is the person's message for the turn that is running: taken at its
 * next round, at the end of that round's tool result, or sent as its own turn
 * when no round comes. An agent's answer waiting for the conversation is
 * taken the same way. Answers left waiting when it is free go as one turn.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const qid = () => `q-${randomUUID()}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 5_000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await wait(10);
  }
}
const lastText = (messages) => {
  const m = messages.at(-1);
  return typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? p.content ?? '').join('');
};

/** A conversation on a stub whose turns `script(n, messages)` writes. */
async function conversation(t, script) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const calls = [];
  const provider = {
    name: 'p', type: 'stub', model: 'p-1', supportsTools: true,
    async *stream({ messages }) {
      calls.push(JSON.parse(JSON.stringify(messages)));
      yield* script(calls.length, messages);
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
  const s = agent.ctx.sessions.create({ title: 'Parent' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1', autoTasks: false });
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
    return raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
  };
  return { agent, id: s.id, calls, ask };
}

const toolRound = function* () {
  yield { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} };
  yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} }] };
};
const answer = function* (text = 'ok') {
  yield { type: 'text', text };
  yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text }] };
};

test('a steer is taken at the running turn\'s next round, at the end of its tool result, shown and kept with the reply (D478)', async (t) => {
  let other = null;
  const { agent, id, calls, ask } = await conversation(t, function* (n) {
    if (n === 1) {
      // Typed while the turn runs: a steer, a message for later, and a steer
      // into another conversation, which this turn never takes.
      agent.ctx.agentQueue.queuePrompt(id, 'use the cached one', { steer: true });
      agent.ctx.agentQueue.queuePrompt(id, 'then write it up');
      agent.ctx.agentQueue.queuePrompt(other, 'not for this turn', { steer: true });
      yield* toolRound();
      return;
    }
    yield* answer(`answer ${n}`);
  });
  other = agent.ctx.sessions.create({ title: 'Other' }).id;
  claim(agent.ctx, other);

  const events = await ask('go');
  const result = calls[1].at(-1).content.find((b) => b.type === 'tool_result');
  assert.ok(result.content.endsWith('\n\n(This reached the conversation while you worked.)\n\nThe user says, while you work:\nuse the cached one'), result.content);
  assert.doesNotMatch(result.content, /not for this turn|then write it up/);
  const arrived = events.find((e) => e.type === 'arrived');
  assert.deepEqual([arrived.kind, arrived.text, arrived.round], ['steer', 'use the cached one', 1]);
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.arrived.map((a) => [a.kind, a.text, a.round]), [['steer', 'use the cached one', 1]]);
  assert.ok(Number.isFinite(reply.arrived[0].at));
  assert.match(recordOf(reply), /\[steer\] The user said this while the reply was being worked on, at round 1:\nuse the cached one\n\[\/steer\]/, 'a compaction reads it');

  // The queued message gets its own turn after, as before; the other steer stays where it is.
  await waitFor(() => calls.length === 3);
  assert.match(lastText(calls[2]), /then write it up$/);
  assert.deepEqual(agent.ctx.agentQueue.view(other).line.map((i) => [i.text, i.steer]), [['not for this turn', true]]);

  // A panel saving the reply without them does not take them away.
  await agent.ctx.sessions.flush(id);
  const lines = agent.ctx.sessions.get(id).messages.map(({ arrived: _a, ...m }) => m);
  const res = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: lines }) });
  assert.equal(res.status, 200);
  assert.equal(agent.ctx.sessions.get(id).messages.find((m) => m.id === reply.id).arrived.length, 1);
});

test('a steer no round took is sent as its own turn once the turn ends (D478)', async (t) => {
  const { agent, id, calls, ask } = await conversation(t, function* (n) {
    if (n === 1) agent.ctx.agentQueue.queuePrompt(id, 'shorter, please', { steer: true });
    yield* answer(`answer ${n}`);
  });
  const events = await ask('go');
  assert.equal(events.some((e) => e.type === 'arrived'), false);
  await waitFor(() => calls.length === 2);
  assert.match(lastText(calls[1]), /shorter, please$/);
  assert.equal(agent.ctx.agentQueue.view(id).line.length, 0);
});

test('the queue route takes a steer, and only true or false (D478)', async (t) => {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Q' });
  claim(agent.ctx, s.id);
  const post = (body) => agent.fetch(`/sessions/${s.id}/queue`, { method: 'POST', headers: auth(agent), body: JSON.stringify(body) });
  const ok = await post({ text: 'steer it', steer: true });
  assert.equal(ok.status, 201);
  assert.deepEqual((await ok.json()).queue.line.map((i) => [i.text, i.steer ?? false]), [['steer it', true]]);
  assert.equal((await post({ text: 'x', steer: 'yes' })).status, 400);
  const plain = await (await post({ text: 'later' })).json();
  assert.equal(plain.item.steer, undefined);
});

/* ---------- the queue on its own ---------- */

/** A queue built from a file, as at a start: tasks answered, and a line. */
async function fromFile(t, line, answered) {
  const kit = await schedulerAgent({ providers: [stubProvider()] });
  const parentId = kit.sessionId;
  const childId = kit.conversation('Child');
  const tasks = answered.map((taskId, i) => ({ id: taskId, parentId, childId, task: `task ${i + 1}`, state: 'answered', status: 'done', queuedAt: i + 1 }));
  writeFileSync(join(kit.ctx.config.home, 'agent-queue.json'), JSON.stringify({ tasks, inbox: { [parentId]: line(childId, parentId) } }));
  const turns = [];
  let finish = null;
  const queue = createAgentQueue(kit.ctx, {
    runTurn: (options) => {
      turns.push(options);
      return new Promise((r) => { finish = r; });
    },
    validate: () => null,
    every: null,
  });
  // Its last save first, then the home goes.
  t.after(async () => {
    queue.stop();
    finish?.();
    await wait(20);
    await queue.flush();
    await kit.close();
  });
  return { kit, queue, parentId, childId, turns, finish: () => finish?.() };
}

const answerItem = (taskId, childId, n) => ({ id: qid(), kind: 'answer', taskId, childId, agent: `#a${n}`, title: `Agent ${n}`, task: `task ${n}`, status: 'done', reply: `reply ${n}`, at: 10 + n });

test('a turn takes the steers and answers in line order, the rest left; nothing while a restart holds it (D478)', async (t) => {
  const [t1, t2] = [qid(), qid()];
  const scheduled = { id: qid(), kind: 'scheduled', entry: { taskId: 't-x', kind: 'prompt', text: 'daily', how: 'scheduled', firedAt: 3 }, at: 3 };
  const { queue, parentId } = await fromFile(t, (childId, parentId) => [
    { id: qid(), kind: 'prompt', text: 'later', at: 1 },
    { id: qid(), kind: 'prompt', text: 'steer now', steer: true, at: 2 },
    answerItem(t1, childId, 1),
    { ...scheduled, entry: { ...scheduled.entry, sessionId: parentId } },
    answerItem(t2, childId, 2),
  ], [t1, t2]);
  assert.deepEqual(queue.takeForTurn(parentId), [], 'held by the restart');
  queue.resume(parentId);
  queue.stop();
  const taken = queue.takeForTurn(parentId);
  assert.deepEqual(taken.map((a) => [a.kind, a.kind === 'steer' ? a.text : a.agent]), [['steer', 'steer now'], ['answer', '#a1'], ['answer', '#a2']]);
  assert.match(taken[1].text, /^#a1 \("Agent 1"\) answered the task you queued:\n> task 1\n\nreply 1$/);
  assert.deepEqual(queue.view(parentId).line.map((i) => i.kind), ['prompt', 'scheduled'], 'a message for later and a fire stay');
  assert.deepEqual(queue.view(parentId).tasks, [], 'handled, and with no task pending, put away as any handled one is');
  assert.deepEqual(queue.takeForTurn(parentId), [], 'once');
  assert.deepEqual(queue.takeForTurn('c-nobody'), []);
});

test('answers waiting when the conversation is free go in together, as one turn (D478)', async (t) => {
  const ids = [qid(), qid(), qid(), qid()];
  const { queue, parentId, turns, finish } = await fromFile(t, (childId) => [
    answerItem(ids[0], childId, 1),
    answerItem(ids[1], childId, 2),
    answerItem(ids[2], childId, 3),
    { id: qid(), kind: 'prompt', text: 'mine', at: 5 },
    answerItem(ids[3], childId, 4),
  ].filter((i, n) => n !== 3), ids);
  queue.resume(parentId);
  queue.pump();
  await waitFor(() => turns.length === 1);
  const [turn] = turns;
  const said = lastText(turn.body.messages);
  assert.match(said, /^4 agents answered tasks you queued\.\n\n#a1 \("Agent 1"\) answered/);
  for (const n of [1, 2, 3, 4]) assert.match(said, new RegExp(`reply ${n}`));
  assert.equal(said.split('\n\n---\n\n').length, 4);
  assert.equal(turn.answer.agent, '#a1');
  assert.deepEqual(turn.answer.more.map((a) => a.agent), ['#a2', '#a3', '#a4']);
  const view = queue.view(parentId);
  assert.deepEqual(view.sending.taskIds, ids, 'all four being handled');
  assert.equal(view.line.length, 0);
  finish();
  await waitFor(() => queue.view(parentId).tasks.every((r) => r.state === 'handled') || queue.view(parentId).tasks.length === 0);
  assert.equal(turns.length, 1, 'one turn');
});

test('a single answer still goes as before; one behind a message waits for it (D478)', async (t) => {
  const [a1, a2] = [qid(), qid()];
  const { queue, parentId, turns, finish } = await fromFile(t, (childId) => [
    answerItem(a1, childId, 1),
    { id: qid(), kind: 'prompt', text: 'mine', at: 5 },
    answerItem(a2, childId, 2),
  ], [a1, a2]);
  queue.resume(parentId);
  queue.pump();
  await waitFor(() => turns.length === 1);
  assert.match(lastText(turns[0].body.messages), /^#a1 \("Agent 1"\) answered the task you queued:/);
  assert.equal(turns[0].answer.more, undefined);
  assert.equal(queue.view(parentId).sending.taskIds, undefined);
  finish();
  await waitFor(() => turns.length === 2);
  assert.match(lastText(turns[1].body.messages), /mine$/);
  finish();
});

/* ---------- the words ---------- */

test('what the model reads, and what a reply keeps of an answer (D478)', () => {
  assert.equal(
    arrivalsText([{ kind: 'answer', text: 'A answered.' }, { kind: 'steer', text: 'stop' }]),
    '(This reached the conversation while you worked.)\n\nThe user says, while you work:\nstop\n\nA answered.',
    'steers first, then answers',
  );
  const long = 'x'.repeat(ARRIVAL_KEPT + 10);
  assert.equal(clipArrival(long), `${'x'.repeat(ARRIVAL_KEPT)}\n… 10 characters not kept here`);
  assert.equal(clipArrival('short'), 'short');
  assert.match(recordOf({ role: 'assistant', arrived: [{ kind: 'answer', text: 'A said', round: 3 }] }), /\[answer\] Reached the reply at round 3:\nA said\n\[\/answer\]/);
  assert.equal(recordOf({ role: 'assistant' }), '');
});

test('a reply\'s arrivals and a batch\'s answers are checked when saved (D478)', async (t) => {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Saved' });
  const save = (messages) => agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages }) });
  const other = agent.ctx.sessions.create({ title: 'Child' }).id;
  assert.equal((await save([{ id: 'm-1', role: 'assistant', content: 'x', arrived: [{ kind: 'steer', text: 'hi', round: 1, at: 5 }] }])).status, 200);
  assert.equal((await save([{ id: 'm-1', role: 'user', content: 'x', arrived: [{ kind: 'steer', text: 'hi' }] }])).status, 400, 'on a reply only');
  assert.equal((await save([{ id: 'm-1', role: 'assistant', content: 'x', arrived: [{ kind: 'reply', text: 'hi' }] }])).status, 400);
  // An agent's note (D487).
  assert.equal((await save([{ id: 'm-1', role: 'assistant', content: 'x', arrived: [{ kind: 'note', text: 'hi', agent: '#a2', sessionId: other }] }])).status, 200);
  assert.equal((await save([{ id: 'm-1', role: 'assistant', content: 'x', arrived: [{ kind: 'steer' }] }])).status, 400);
  assert.equal((await save([{ id: 'm-1', role: 'assistant', content: 'x', arrived: [{ kind: 'steer', text: 'hi', round: 'one' }] }])).status, 400);
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, agent: '#a1', more: [{ sessionId: other, agent: '#a2' }] } }])).status, 200);
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, more: [{ agent: '#a2' }] } }])).status, 400);
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, more: 'two' } }])).status, 400);
  // Notes with it, or a turn of notes alone (D487).
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, notes: 2 } }])).status, 200);
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, notes: 1, kind: 'notes' } }])).status, 200);
  for (const notes of [0, 1.5, '2', 1_001]) assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, notes } }])).status, 400, String(notes));
  assert.equal((await save([{ id: 'm-2', role: 'user', content: 'x', answer: { sessionId: other, kind: 'answers' } }])).status, 400);
});

test('a turn stopped during a call takes nothing: the steer stays for a turn that reads it (D478)', async (t) => {
  const { agent, id, calls, ask } = await conversation(t, function* (n) {
    if (n === 1) { yield* toolRound(); return; }
    yield* answer(`answer ${n}`);
  });
  // While the call runs: a steer is typed, and Stop is pressed.
  const lists = agent.ctx.sessions.memoryLists.bind(agent.ctx.sessions);
  agent.ctx.sessions.memoryLists = (sessionId) => {
    agent.ctx.agentQueue.queuePrompt(id, 'too late for this one', { steer: true });
    const live = agent.ctx.turns.list().find((x) => x.sessionId === id && !x.finishedAt);
    if (live) agent.ctx.turns.stop(live.id);
    return lists(sessionId);
  };
  const events = await ask('go');
  assert.equal(events.some((e) => e.type === 'arrived'), false);
  agent.ctx.sessions.memoryLists = lists;
  await waitFor(() => calls.length === 2);
  assert.match(lastText(calls[1]), /too late for this one$/, 'sent as its own turn');
});

test('a panel picking up the turn gets what reached it, and a reply rewritten keeps it (D478)', async (t) => {
  let snap = null;
  const { agent, id, ask } = await conversation(t, function* (n) {
    if (n === 1) {
      agent.ctx.agentQueue.queuePrompt(id, 'steered', { steer: true });
      yield* toolRound();
      return;
    }
    snap = agent.ctx.turns.list().find((x) => x.sessionId === id && !x.finishedAt);
    yield* answer('done');
  });
  await ask('go');
  assert.deepEqual(snap.arrived.map((a) => [a.kind, a.text]), [['steer', 'steered']], 'in the snapshot, mid-turn');
  // The agent writing the reply again without it, as a resumed turn's record would.
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  const { arrived: _a, ...bare } = reply;
  agent.ctx.sessions.writeMessage(id, { ...bare, content: 'done, again' });
  assert.equal(agent.ctx.sessions.get(id).messages.find((m) => m.id === reply.id).arrived.length, 1);
});

test('a long answer reaches the model whole and is kept clipped with the reply (D478)', async (t) => {
  const long = `#a2 ("B") answered the task you queued:\n> big\n\n${'y'.repeat(ARRIVAL_KEPT + 50)}`;
  const { agent, id, calls, ask } = await conversation(t, function* (n) {
    if (n === 1) { yield* toolRound(); return; }
    yield* answer('ok');
  });
  // The line hands this turn one answer, once.
  let handed = false;
  agent.ctx.agentQueue.takeForTurn = (sessionId) => {
    if (handed || sessionId !== id) return [];
    handed = true;
    return [{ kind: 'answer', id: qid(), text: long, agent: '#a2', title: 'B', sessionId: 'c-b', status: 'done' }];
  };
  await ask('go');
  const result = calls[1].at(-1).content.find((b) => b.type === 'tool_result');
  assert.ok(result.content.endsWith(long), 'whole, to the model');
  const kept = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant').arrived[0];
  assert.equal(kept.text, clipArrival(long));
  assert.ok(kept.text.length < long.length);
  assert.deepEqual([kept.agent, kept.title, kept.sessionId, kept.round], ['#a2', 'B', 'c-b', 1]);
});

test('a panel saving a reply without what reached it does not take it away, with no rounds kept beside it (D478)', async (t) => {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Kept' });
  agent.ctx.sessions.writeMessage(s.id, { id: 'm-r', role: 'assistant', content: 'done', arrived: [{ kind: 'steer', text: 'hi', round: 2, at: 5 }] });
  await agent.ctx.sessions.flush(s.id);
  const res = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [{ id: 'm-r', role: 'assistant', content: 'done' }] }) });
  assert.equal(res.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(s.id).messages[0].arrived, [{ kind: 'steer', text: 'hi', round: 2, at: 5 }]);
});
