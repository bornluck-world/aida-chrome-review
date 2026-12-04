import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, fakeShells, ownWords, handedOver } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { workingFor } from '../src/chat/delegate.js';

/**
 * Queued agent tasks (D459): the parent queues work for its agents and does
 * not wait; each answer comes back to it as a turn of its own, one at a time,
 * in arrival order; the person's own queued messages go first.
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

const isSummary = (system) => String(system).startsWith('Summarise the conversation');
/** The last user line as the person or the queue wrote it: the record of the reply before (D456) left off. */
const lastUser = (messages) => {
  const m = messages.findLast((x) => x.role === 'user');
  if (!m) return '';
  const text = typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join('');
  // And the update in front of the words (D462).
  return ownWords(text.replace(/^\[record\][\s\S]*?\[\/record\]\s*/, ''));
};
const hasToolResult = (messages) => {
  const last = messages.at(-1);
  return Array.isArray(last?.content) && last.content.some((p) => p.type === 'tool_result');
};
// A result's own JSON, without what reached the turn after it (D478).
const resultsOf = (messages) => messages.at(-1).content.filter((p) => p.type === 'tool_result').map((p) => JSON.parse(p.content.split('\n\n(This reached the conversation while you worked.)')[0]));

/**
 * A child conversation's model, by name: each task can be held by `gates`
 * (one per task, in order), and every task's text is recorded.
 */
function child(name) {
  const seen = { tasks: [], live: 0, peak: 0, gates: [] };
  return {
    seen,
    name,
    type: 'stub',
    model: `${name}-1`,
    supportsTools: true,
    async *stream({ messages, system, signal }) {
      if (isSummary(system)) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      const index = seen.tasks.length;
      seen.tasks.push(lastUser(messages).split('\n')[0]);
      seen.live += 1;
      seen.peak = Math.max(seen.peak, seen.live);
      try {
        if (seen.gates[index]) await Promise.race([seen.gates[index].shut, new Promise((r) => signal?.addEventListener('abort', r))]);
        if (signal?.aborted) return;
        yield { type: 'text', text: `${name} result ${index + 1}` };
        yield { type: 'done', stopReason: 'end_turn' };
      } finally {
        seen.live -= 1;
      }
    },
    async test() { return { ok: true }; },
  };
}

/**
 * The parent: its first turn queues `plan` (a list of `[agent, task]`), and
 * every later turn records which answer it was handed, can run `onAnswer`
 * (which may queue more), and can be held by `holdAnswer`.
 */
function parent({ plan = [], onAnswer = null } = {}) {
  const seen = { answers: [], queued: [], prompts: [], holds: new Map() };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, workdir }) {
      const said = lastUser(messages);
      if (hasToolResult(messages)) {
        seen.queued.push(...resultsOf(messages));
        yield { type: 'text', text: 'carrying on' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      const answered = /^(#a\d) \("([^"]+)"\) answered the task you queued:/.exec(said);
      if (answered) {
        seen.answers.push(answered[2]);
        const hold = seen.holds.get(answered[2]);
        if (hold) await hold.shut;
        const more = onAnswer?.(answered[2], said, seen.answers.length) ?? [];
        if (more.length) {
          for (const [agentName, task] of more) {
            yield { type: 'tool_use', id: `c-${Math.random().toString(36).slice(2)}`, name: 'ask_agent', input: handedOver(workdir, { agent: agentName, task, queue: true }) };
          }
          yield { type: 'done', stopReason: 'tool_use' };
          return;
        }
        yield { type: 'text', text: `handled ${answered[2]}` };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      if (said === 'go') {
        for (const [agentName, task] of plan) {
          yield { type: 'tool_use', id: `c-${Math.random().toString(36).slice(2)}`, name: 'ask_agent', input: handedOver(workdir, { agent: agentName, task, queue: true }) };
        }
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      seen.prompts.push(said);
      yield { type: 'text', text: `you said ${said}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

async function ask(agent, sessionId, text, keep = null) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      // As a panel sends it: the conversation's own model.
      ...(agent.ctx.sessions.get(sessionId)?.provider ? { provider: agent.ctx.sessions.get(sessionId).provider, model: agent.ctx.sessions.get(sessionId).model } : {}),
      messageId: `m-${Math.random().toString(36).slice(2)}`,
      question: { id: `m-${Math.random().toString(36).slice(2)}`, content: text },
      messages: [{ role: 'user', content: text }],
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  if (keep) keep.push(body);
}

/** Planning (the parent) with A, B, C attached as #a1, #a2, #a3. */
async function setup(t, { plan, onAnswer, config = {}, top = {}, extra = undefined } = {}) {
  const agent = await startTestAgent({ ...top, agents: { idleCompactMs: 60_000, ...config } }, extra);
  t.after(() => agent.close());
  const p = parent({ plan, onAnswer });
  const kids = { A: child('A'), B: child('B'), C: child('C') };
  withProviders(agent, [p, kids.A, kids.B, kids.C]);
  const planning = agent.ctx.sessions.create({ title: 'Planning' });
  agent.ctx.sessions.update(planning.id, { provider: 'parent', model: 'p-1' });
  const ids = {};
  for (const name of ['A', 'B', 'C']) {
    const s = agent.ctx.sessions.create({ title: name });
    agent.ctx.sessions.update(s.id, { provider: name, model: `${name}-1` });
    ids[name] = s.id;
  }
  agent.ctx.sessions.update(planning.id, { agents: [{ id: ids.A }, { id: ids.B }, { id: ids.C }] });
  const view = () => agent.ctx.agentQueue.view(planning.id);
  const answerLines = () => agent.ctx.sessions.get(planning.id).messages.filter((m) => m.answer);
  return { agent, p, kids, planning, ids, view, answerLines };
}

test('the scenario: A long, B and C short; the parent never waits on A, and handles each answer in arrival order, one reaching a turn already running (D459, D478)', async (t) => {
  const followUp = gate();
  const { agent, p, kids, planning, ids, view, answerLines } = await setup(t, {
    plan: [['#a1', 'full market report'], ['#a2', 'check stock'], ['#a3', 'compare warranty']],
    // Resolving B, the parent sends B a follow-up.
    onAnswer: (who, _said, n) => (who === 'B' && n === 1 ? [['#a2', 'recheck the cheapest store']] : []),
  });
  kids.A.seen.gates[0] = gate();
  kids.C.seen.gates[0] = gate();
  p.seen.holds.set('B', followUp);

  // 1. The parent queues three tasks and its turn ends at once.
  await ask(agent, planning.id, 'go');
  assert.deepEqual(p.seen.queued.map((r) => r.status), ['queued', 'queued', 'queued']);
  assert.equal(p.seen.queued[1].position, 1);

  // 2. B finishes first; its answer starts a parent turn.
  await waitFor(() => p.seen.answers.length === 1);
  assert.deepEqual(p.seen.answers, ['B']);
  assert.equal(workingFor(agent.ctx, ids.B), null, 'B is free once its answer is handed over');

  // 3. C finishes while the parent is busy with B: its answer waits, and C is free.
  kids.C.seen.gates[0].open();
  await waitFor(() => view().answers === 1);
  assert.equal(p.seen.answers.length, 1, 'C waits for the parent');
  await waitFor(() => agent.ctx.agentQueue.counts(ids.C).queued === 0 && workingFor(agent.ctx, ids.C) === null);

  // 4. The parent's B turn queues a follow-up: C's answer, waiting, reaches
  // that turn at the end of the call's result (D478), and is handled there.
  followUp.open();
  await waitFor(() => view().answers === 0 && view().tasks.find((r) => r.title === 'C')?.state === 'handled');
  await agent.ctx.sessions.flushAll();
  const bTurn = agent.ctx.sessions.get(planning.id).messages.find((m) => m.role === 'assistant' && m.arrived);
  assert.deepEqual(bTurn.arrived.map((a) => [a.kind, a.title, a.sessionId]), [['answer', 'C', ids.C]]);
  // 5. B's follow-up answers, and gets its turn; A is still running throughout.
  await waitFor(() => p.seen.answers.length >= 2);
  assert.equal(p.seen.answers[1], 'B');
  assert.deepEqual(kids.B.seen.tasks, ['check stock', 'recheck the cheapest store']);
  assert.equal(kids.A.seen.live, 1, 'A never stopped');

  // 6. A, last.
  kids.A.seen.gates[0].open();
  await waitFor(() => p.seen.answers.length === 3);
  assert.deepEqual(p.seen.answers, ['B', 'B', 'A']);

  // Each answer sent on its own is a line of its own in the parent, marked as such.
  await agent.ctx.sessions.flushAll();
  const lines = answerLines();
  assert.deepEqual(lines.map((m) => m.answer.title), ['B', 'B', 'A']);
  assert.equal(lines[0].answer.sessionId, ids.B);
  assert.match(lines[0].content, /^#a2 \("B"\) answered the task you queued:\n> check stock\n\nB result 1$/);
  await waitFor(() => view().tasks.length === 0);
});

test('two parents share a child\'s queue: one task at a time, first in first out, each answer to its own asker (D459)', async (t) => {
  const { agent, p, kids, planning, ids } = await setup(t, { plan: [['#a2', 'one'], ['#a2', 'two']] });
  const other = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(other.id, { provider: 'parent', model: 'p-1', agents: [{ id: ids.B }] });
  kids.B.seen.gates[0] = gate();
  await ask(agent, planning.id, 'go');
  const third = agent.ctx.agentQueue.queueTask({ parentId: other.id, childId: ids.B, task: 'three' });
  assert.equal(third.position, 2, 'behind "two"; "one" is running');
  kids.B.seen.gates[0].open();
  await waitFor(() => kids.B.seen.tasks.length === 3);
  assert.deepEqual(kids.B.seen.tasks, ['one', 'two', 'three']);
  assert.equal(kids.B.seen.peak, 1, 'never two turns in B');
  await waitFor(() => agent.ctx.sessions.get(other.id).messages.some((m) => m.answer));
  const toOther = agent.ctx.sessions.get(other.id).messages.filter((m) => m.answer);
  assert.equal(toOther.length, 1);
  assert.match(toOther[0].content, /> three/);
  await waitFor(() => p.seen.answers.length >= 2);
});

test('a waiting ask_agent into a child with a queue joins the end of it (D459)', async (t) => {
  const { agent, kids, planning, ids } = await setup(t, { plan: [['#a2', 'queued first']] });
  kids.B.seen.gates[0] = gate();
  await ask(agent, planning.id, 'go');
  // Another conversation asks B and waits for the answer.
  const other = agent.ctx.sessions.create({ title: 'Budget' });
  const asker = {
    name: 'asker', type: 'stub', model: 'k-1', supportsTools: true, seen: {},
    async *stream({ messages, workdir }) {
      if (hasToolResult(messages)) {
        asker.seen.result = resultsOf(messages)[0];
        yield { type: 'text', text: 'ok' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      yield { type: 'tool_use', id: 'w-1', name: 'ask_agent', input: handedOver(workdir, { agent: '#a1', task: 'waiting call' }) };
      yield { type: 'done', stopReason: 'tool_use' };
    },
  };
  withProviders(agent, [...[...['parent', 'A', 'B', 'C']].map((n) => agent.ctx.providers.resolve(n)), asker]);
  agent.ctx.sessions.update(other.id, { provider: 'asker', model: 'k-1', agents: [{ id: ids.B }] });
  const stream = [];
  const waiting = ask(agent, other.id, 'ask b and wait', stream);
  await waitFor(() => agent.ctx.agentQueue.hasWork(ids.B) && kids.B.seen.tasks.length === 1);
  await wait(40);
  assert.equal(kids.B.seen.tasks.length, 1, 'it waits its turn rather than being told busy');
  kids.B.seen.gates[0].open();
  await waiting;
  assert.equal(asker.seen.result?.status, 'done', stream.join('').slice(0, 1500));
  assert.deepEqual(kids.B.seen.tasks, ['queued first', 'waiting call']);
});

test('the person\'s queued message goes before waiting answers (D459)', async (t) => {
  const holdC = gate();
  const { agent, p, kids, planning, view } = await setup(t, { plan: [['#a2', 'b task'], ['#a3', 'c task']] });
  kids.B.seen.gates[0] = gate();
  kids.C.seen.gates[0] = gate();
  p.seen.holds.set('B', holdC);
  await ask(agent, planning.id, 'go');
  kids.B.seen.gates[0].open();
  await waitFor(() => p.seen.answers.length === 1);
  // While the parent handles B: C answers, then the person queues a message.
  kids.C.seen.gates[0].open();
  await waitFor(() => view().answers === 1);
  const res = await agent.fetch(`/sessions/${planning.id}/queue`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ text: 'stop and summarise' }) });
  assert.equal(res.status, 201);
  assert.deepEqual(view().prompts.map((x) => x.text), ['stop and summarise']);
  holdC.open();
  await waitFor(() => p.seen.prompts.length === 1 && p.seen.answers.length === 2);
  const order = agent.ctx.sessions.get(planning.id).messages.filter((m) => m.role === 'user').map((m) => (m.answer ? `answer:${m.answer.title}` : m.content));
  assert.deepEqual(order.slice(-3), ['answer:B', 'stop and summarise', 'answer:C']);
});

test('a queued task\'s approval is asked in the child, not of the parent, and the card says so (D459)', async (t) => {
  const { agent, p, kids, planning, ids, view } = await setup(t, {
    plan: [['#a2', 'run something']],
    top: { shellMode: 'approve' },
    extra: { shells: fakeShells(['bash']) },
  });
  let asked = false;
  kids.B.stream = async function* stream({ system, messages }) {
    if (isSummary(system)) { yield { type: 'text', text: 's' }; yield { type: 'done', stopReason: 'end_turn' }; return; }
    if (!asked && !hasToolResult(messages)) {
      asked = true;
      yield { type: 'tool_use', id: 'r-1', name: 'run_shell', input: { command: 'echo hi', purpose: 'say hi' } };
      yield { type: 'done', stopReason: 'tool_use' };
      return;
    }
    yield { type: 'text', text: 'denied, so here is what I know' };
    yield { type: 'done', stopReason: 'end_turn' };
  };
  await ask(agent, planning.id, 'go');
  await waitFor(() => view().tasks[0]?.progress?.approval);
  assert.equal(view().tasks[0].progress.approval, 'echo hi', 'the card says what it waits on');
  const childTurn = agent.ctx.turns.list().find((x) => x.sessionId === ids.B && !['done', 'stopped', 'failed'].includes(x.state));
  // It waits in B, as a scheduled turn's does: B's own turn holds the question.
  assert.ok([...agent.ctx.turns.get(childTurn.id).runs.values()].some((r) => r.state === 'awaiting_approval'));
  assert.equal(agent.ctx.turns.get(childTurn.id).subscribers, 0, 'not mirrored to anyone');
  assert.ok(agent.ctx.turns.list().filter((x) => x.sessionId === planning.id).every((x) => ['done', 'stopped', 'failed'].includes(x.state)),
    'nothing is put to the parent');
  // Opening B is where it is answered.
  const back = await agent.fetch(`/chat/turns/${childTurn.id}/stream`, { headers: auth(agent) });
  await waitFor(() => agent.ctx.turns.get(childTurn.id).subscribers === 1);
  const run = [...agent.ctx.turns.get(childTurn.id).runs.values()].find((r) => r.state === 'awaiting_approval');
  const decided = await agent.fetch(`/exec/${run.jobId}/decision`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ approved: false }) });
  assert.equal(decided.status, 200);
  await back.body.cancel().catch(() => {});
  await waitFor(() => p.seen.answers.length === 1);
  assert.match(agent.ctx.sessions.get(planning.id).messages.find((m) => m.answer).content, /denied, so here is what I know/);
});

test('cancel stops a running task and it answers nothing (D459)', async (t) => {
  const { agent, p, kids, planning, view } = await setup(t, { plan: [['#a1', 'long'], ['#a2', 'short']] });
  kids.A.seen.gates[0] = gate();
  kids.B.seen.gates[0] = gate();
  await ask(agent, planning.id, 'go');
  await waitFor(() => kids.A.seen.live === 1 && kids.B.seen.live === 1);
  // Cancel A while it runs, and B while... B is let through.
  const res = await agent.fetch(`/sessions/${planning.id}/queue/cancel`, {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ taskId: view().tasks.find((r) => r.task === 'long').id }),
  });
  assert.deepEqual((await res.json()).cancelled, 1);
  await waitFor(() => kids.A.seen.live === 0);
  kids.B.seen.gates[0].open();
  await waitFor(() => p.seen.answers.length === 1);
  await wait(50);
  assert.deepEqual(p.seen.answers, ['B'], 'the cancelled task sent no answer');
});

test('a failed task still answers, with why; a deleted child answers that it is gone (D459)', async (t) => {
  const { agent, p, kids, planning, ids } = await setup(t, { plan: [['#a2', 'will fail']] });
  // eslint-disable-next-line require-yield
  kids.B.stream = async function* stream() { throw new ProviderError('upstream_failed', 'down'); };
  await ask(agent, planning.id, 'go');
  await waitFor(() => p.seen.answers.length === 1);
  const line = agent.ctx.sessions.get(planning.id).messages.find((m) => m.answer);
  assert.equal(line.answer.status, 'failed');
  assert.match(line.content, /It ended failed/);

  // A task waiting for a conversation that is then deleted answers that it is gone.
  kids.C.seen.gates[0] = gate();
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.C, task: 'running one' });
  await waitFor(() => kids.C.seen.live === 1);
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.C, task: 'waiting one' });
  agent.ctx.sessions.hide(ids.C);
  agent.ctx.agentQueue.wake();
  await waitFor(() => agent.ctx.sessions.get(planning.id).messages.some((m) => m.answer && /> waiting one/.test(m.content)));
  const gone = agent.ctx.sessions.get(planning.id).messages.find((m) => m.answer && /> waiting one/.test(m.content));
  assert.equal(gone.answer.status, 'missing');
  assert.match(gone.content, /no longer exists/);
  kids.C.seen.gates[0].open();
});

test('the queues are saved and come back after a restart; a task that was running goes first (D459)', async (t) => {
  const { agent, kids, planning, ids } = await setup(t, { plan: [['#a2', 'first'], ['#a2', 'second']] });
  kids.B.seen.gates[0] = gate();
  await ask(agent, planning.id, 'go');
  await waitFor(() => kids.B.seen.live === 1);
  await agent.ctx.agentQueue.flush();
  const { createAgentQueue } = await import('../src/chat/agent-queue.js');
  const again = createAgentQueue({ ...agent.ctx, agentQueue: null }, { runTurn: async () => {}, validate: () => null, every: null });
  const rows = again.view(planning.id).tasks;
  assert.deepEqual(rows.map((r) => [r.task, r.state]), [['first', 'waiting'], ['second', 'waiting']]);
  assert.equal(again.counts(ids.B).queued, 2);
  agent.ctx.agentQueue.cancel(planning.id);
});

test('the list carries the counts, and the card\'s view says where each task is (D459)', async (t) => {
  const { agent, kids, planning, ids, view } = await setup(t, { plan: [['#a2', 'x'], ['#a2', 'y']] });
  kids.B.seen.gates[0] = gate();
  await ask(agent, planning.id, 'go');
  await waitFor(() => kids.B.seen.live === 1);
  const res = await agent.fetch('/sessions', { headers: auth(agent) });
  const rows = (await res.json()).sessions;
  assert.equal(rows.find((x) => x.id === ids.B).queued, 1);
  const v = view();
  assert.deepEqual(v.tasks.map((r) => [r.agent, r.task, r.state, r.position ?? null]), [['#a2', 'x', 'running', null], ['#a2', 'y', 'waiting', 1]]);
  agent.ctx.agentQueue.cancel(planning.id);
});

test('an answer marker is the queue\'s to write: a caller cannot forge one, and a save checks it (D459)', async (t) => {
  const { agent, planning, ids } = await setup(t);
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId: planning.id,
      provider: 'parent',
      model: 'p-1',
      messageId: 'm-forge-1',
      question: { id: 'm-forge-2', content: 'hello', answer: { sessionId: ids.B, agent: '#a2', title: 'B' } },
      messages: [{ role: 'user', content: 'hello' }],
    }),
  });
  await res.text();
  await agent.ctx.sessions.flushAll();
  const written = agent.ctx.sessions.get(planning.id).messages.find((m) => m.id === 'm-forge-2');
  assert.ok(written);
  assert.equal(written.answer, undefined, 'dropped from what a caller sent');

  const save = (answer, role = 'user') => agent.fetch(`/sessions/${planning.id}`, {
    method: 'PATCH',
    headers: auth(agent),
    body: JSON.stringify({ messages: [{ id: 'm-s1', role, content: 'x', answer }] }),
  });
  assert.equal((await save({ sessionId: ids.B, agent: '#a2', title: 'B', taskId: 'q-x', status: 'done' })).status, 200);
  assert.equal((await save({ agent: '#a2' })).status, 400, 'needs the agent\'s conversation');
  assert.equal((await save({ sessionId: ids.B }, 'assistant')).status, 400, 'only on a question line');
  assert.equal((await save({ sessionId: ids.B, title: 'x'.repeat(300) })).status, 400);
});

test('an answer waits for the person\'s own turn; a queued task waits while its child runs a turn of its own, then runs (D459)', async (t) => {
  const { agent, p, kids, planning, ids } = await setup(t);
  // The person's own turn in the parent, held open.
  const mine = gate();
  const plainParent = p.stream;
  p.stream = async function* stream(args) {
    if (lastUser(args.messages) === 'a long question') await mine.shut;
    yield* plainParent.call(this, args);
  };
  const asking = ask(agent, planning.id, 'a long question');
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === planning.id && x.state === 'running'));
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.B, task: 'quick one' });
  await waitFor(() => agent.ctx.agentQueue.view(planning.id).answers === 1);
  await wait(40);
  assert.equal(p.seen.answers.length, 0, 'it waits for the person\'s turn to end');
  mine.open();
  await asking;
  await waitFor(() => p.seen.answers.length === 1);

  // The child busy with the person's own turn in it when its queued task comes up.
  const theirs = gate();
  const plainChild = kids.C.stream;
  kids.C.stream = async function* stream(args) {
    if (lastUser(args.messages) === 'typed into C') await theirs.shut;
    yield* plainChild.call(this, args);
  };
  const typing = ask(agent, ids.C, 'typed into C');
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === ids.C && x.state === 'running'));
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.C, task: 'after you' });
  await wait(40);
  assert.equal(agent.ctx.agentQueue.view(planning.id).tasks.find((r) => r.task === 'after you').state, 'waiting');
  theirs.open();
  await typing;
  await waitFor(() => p.seen.answers.length === 2);
  const line = agent.ctx.sessions.get(planning.id).messages.filter((m) => m.answer).at(-1);
  assert.equal(line.answer.status, 'done', 'it ran once C was free, rather than answering busy');
  assert.deepEqual(kids.C.seen.tasks.slice(-1), ['after you']);
});

test('a queued task that finds the running cap full waits for a slot instead of answering limit (D459)', async (t) => {
  const { agent, p, kids, planning, ids } = await setup(t, { config: { maxRunningOther: 1 } });
  kids.B.seen.gates[0] = gate();
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.B, task: 'holds the slot' });
  await waitFor(() => kids.B.seen.live === 1);
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.C, task: 'needs a slot' });
  await wait(60);
  assert.equal(kids.C.seen.tasks.length, 0, 'the cap holds');
  kids.B.seen.gates[0].open();
  await waitFor(() => p.seen.answers.length === 2);
  const statuses = agent.ctx.sessions.get(planning.id).messages.filter((m) => m.answer).map((m) => m.answer.status);
  assert.deepEqual(statuses, ['done', 'done'], 'neither answered limit');
});

test('a task queued into a queue a restart paused is told it waits for Resume (D475)', async (t) => {
  const { agent, p, planning } = await setup(t, { plan: [['#a2', 'b task']] });
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { createAgentQueue } = await import('../src/chat/agent-queue.js');
  const { runChatTurn, validateBody } = await import('../src/routes/chat.js');
  const { randomUUID } = await import('node:crypto');
  // Something was queued for Planning when the agent stopped.
  writeFileSync(join(agent.ctx.config.home, 'agent-queue.json'), JSON.stringify({
    tasks: [],
    inbox: { [planning.id]: [{ id: `q-${randomUUID()}`, kind: 'prompt', text: 'from before', at: 1 }] },
  }));
  agent.ctx.agentQueue = createAgentQueue(agent.ctx, { runTurn: (o) => runChatTurn(agent.ctx, o), validate: validateBody, every: null });
  await ask(agent, planning.id, 'go');
  await waitFor(() => p.seen.queued.length === 1);
  const [placed] = p.seen.queued;
  assert.equal(placed.status, 'queued');
  assert.equal(placed.paused, true);
  assert.match(placed.detail, /The queue is paused until the person resumes it/);
  assert.equal(agent.ctx.agentQueue.view(planning.id).tasks[0].state, 'waiting', 'and it does not start');
  agent.ctx.agentQueue.cancel(planning.id);
  await agent.ctx.agentQueue.flush();
});

/* ---------- Stop on the parent (D570) ---------- */

test('Stop on the parent stops its running agent tasks and pauses the rest; Resume carries on (D570)', async (t) => {
  const { agent, p, kids, planning, ids, view } = await setup(t, {
    plan: [['#a1', 'long'], ['#a1', 'second'], ['#a2', 'other'], ['#a3', 'quick']],
  });
  kids.A.seen.gates[0] = gate();
  kids.B.seen.gates[0] = gate();
  const handling = gate();
  p.seen.holds.set('C', handling);
  const stops = [];
  const stopFor = agent.ctx.agentQueue.stopFor;
  agent.ctx.agentQueue.stopFor = (id, o) => { stops.push([id, o?.by]); return stopFor(id, o); };

  await ask(agent, planning.id, 'go');
  // C answers; the parent's turn handling it is running when the person presses Stop.
  await waitFor(() => p.seen.answers.length === 1 && kids.A.seen.live === 1 && kids.B.seen.live === 1);
  const running = agent.ctx.turns.list().find((x) => x.sessionId === planning.id && x.state === 'running');
  assert.ok(running, 'the parent is mid-turn');
  agent.ctx.turns.stop(running.id, { by: 'socket' });
  handling.open();

  await waitFor(() => kids.A.seen.live === 0 && kids.B.seen.live === 0);
  assert.equal(view().paused?.reason, 'stopped');
  await wait(100);
  assert.deepEqual(kids.A.seen.tasks, ['long'], '"second" waits: not started');
  assert.deepEqual(p.seen.answers, ['C'], 'the stopped tasks\' answers wait too: no new turn');
  // Down the tree: each child's stopped turn stopped what it had queued, by its parent.
  assert.ok(stops.some(([id, by]) => id === ids.A && by === 'parent'));
  assert.ok(stops.some(([id, by]) => id === planning.id && by === 'socket'));

  // Resume: the waiting task starts, and the answers go to the parent.
  assert.equal(agent.ctx.agentQueue.resume(planning.id), true);
  await waitFor(() => kids.A.seen.tasks.includes('second'));
  // Answers waiting together go in as one turn (D478); handled rows are let go once nothing is pending.
  await waitFor(() => view().tasks.length === 0 && view().answers === 0);
  await agent.ctx.sessions.flushAll();
  const answers = agent.ctx.sessions.get(planning.id).messages.filter((m) => m.answer);
  const statuses = answers.flatMap((m) => [m.answer, ...(m.answer.more ?? [])]).map((x) => [x.title, x.status]);
  assert.deepEqual(statuses, [['C', 'done'], ['A', 'stopped'], ['B', 'stopped'], ['A', 'done']], 'C before Stop; the stopped two together after Resume; then "second"');
  assert.match(answers[1].content, /> long\n\nIt ended stopped\./);
  assert.equal(view().paused, null);
});

test('Stop on a conversation with no agent tasks pauses nothing (D570)', async (t) => {
  const { agent, planning, view } = await setup(t, { plan: [] });
  assert.deepEqual({ ...agent.ctx.agentQueue.stopFor(planning.id, { by: 'socket' }) }, { stopped: 0, paused: false });
  assert.equal(view().paused, null, 'the person\'s queued messages still go');
});

test('a stopped turn tells the hook its conversation and who stopped it; a turn already over does not (D570)', async () => {
  const { createTurns } = await import('../src/chat/turns.js');
  const told = [];
  const turns = createTurns({ onStop: (sessionId, o) => told.push([sessionId, o.by]) });
  const turn = turns.create({ sessionId: 'c-1', provider: 'p', model: 'm' });
  turns.stop(turn.id, { by: 'route' });
  turns.stop(turn.id, { by: 'route' });
  const loose = turns.create({ provider: 'p', model: 'm' });
  turns.stop(loose.id, { by: 'socket' });
  assert.deepEqual(told, [['c-1', 'route']]);
});

test('Stop with only waiting agent tasks pauses them, though none was running (D570)', async (t) => {
  const { agent, kids, planning, ids, view } = await setup(t, { plan: [] });
  const { claim, unclaim } = await import('../src/chat/delegate.js');
  // A is busy elsewhere, so the task waits.
  claim(agent.ctx, ids.A);
  agent.ctx.agentQueue.queueTask({ parentId: planning.id, childId: ids.A, task: 'later' });
  assert.deepEqual({ ...agent.ctx.agentQueue.stopFor(planning.id, { by: 'socket' }) }, { stopped: 0, paused: true });
  assert.equal(view().paused?.reason, 'stopped');
  unclaim(agent.ctx, ids.A);
  agent.ctx.agentQueue.wake();
  await wait(100);
  assert.deepEqual(kids.A.seen.tasks, [], 'A is free, and the task still waits for Resume');
  agent.ctx.agentQueue.resume(planning.id);
  await waitFor(() => kids.A.seen.tasks.includes('later'));
});
