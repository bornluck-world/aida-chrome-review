import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, handedOver } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { summaryState, workingFor, claim, unclaim } from '../src/chat/delegate.js';

/**
 * A subagent's summary after a task (D458): right away when its window
 * reached 70%, otherwise after it sits idle for `agents.idleCompactMs` (ten
 * minutes; short here). Any turn in it cancels the countdown. The child
 * belongs to its parent only while that task runs; a summary is nobody's,
 * every caller waits for it, and no one can stop it.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition never held');
    await wait(5);
  }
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

const isSummary = (system) => String(system).startsWith('Summarise the conversation');

/** Asks #a1 once per turn, then says what came back. */
function parentProvider(name = 'parent') {
  return {
    name,
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, workdir }) {
      const last = messages.at(-1);
      const answered = Array.isArray(last?.content) && last.content.some((p) => p.type === 'tool_result');
      if (!answered) {
        yield { type: 'tool_use', id: `call-${Math.random().toString(36).slice(2)}`, name: 'ask_agent', input: handedOver(workdir, { agent: '#a1', task: 'go' }) };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', text: 'heard' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/**
 * The child: counts its tasks, how many run at once, and its summaries, each
 * of which can be held until `release()`. `usage` rides on each task's `done`.
 */
function childProvider({ contextTokens = null, usage = null } = {}) {
  const seen = { tasks: 0, live: 0, peak: 0, summaries: 0, gate: null };
  return {
    seen,
    hold() { seen.gate = Promise.withResolvers(); },
    release() { seen.gate?.resolve(); seen.gate = null; },
    name: 'child',
    type: 'stub',
    model: 'c-1',
    supportsTools: true,
    ...(contextTokens ? { contextTokens } : {}),
    async *stream({ system }) {
      if (isSummary(system)) {
        seen.summaries += 1;
        if (seen.gate) await seen.gate.promise;
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.tasks += 1;
      seen.live += 1;
      seen.peak = Math.max(seen.peak, seen.live);
      await wait(15);
      seen.live -= 1;
      yield { type: 'text', text: 'answer' };
      yield { type: 'done', stopReason: 'end_turn', ...(usage ? { usage } : {}) };
    },
    async test() { return { ok: true }; },
  };
}

async function ask(agent, sessionId, text = 'ask b') {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      messageId: `m-${Math.random().toString(36).slice(2)}`,
      question: { id: `m-${Math.random().toString(36).slice(2)}`, content: text },
      messages: [{ role: 'user', content: text }],
    }),
  });
  assert.equal(res.status, 200);
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()));
    }
  }
  return events;
}
const statusOf = (events) => events.find((e) => e.type === 'tool_finished')?.status ?? null;

/** A (Planning) and C (Budget) both have B (Price Scout) as #a1. */
function conversations(agent) {
  const a = agent.ctx.sessions.create({ title: 'Planning' });
  const b = agent.ctx.sessions.create({ title: 'Price Scout' });
  const c = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(b.id, {
    provider: 'child',
    model: 'c-1',
    messages: [{ id: 'm-b1', role: 'user', content: 'hi' }, { id: 'm-b2', role: 'assistant', content: 'hello' }],
  });
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id }] });
  agent.ctx.sessions.update(c.id, { provider: 'parent-2', model: 'p-1', agents: [{ id: b.id }] });
  return { a, b, c };
}

async function setup(t, { idleCompactMs = 150, child = {} } = {}) {
  const agent = await startTestAgent({ agents: { idleCompactMs } });
  t.after(() => agent.close());
  const kid = childProvider(child);
  withProviders(agent, [parentProvider(), kid, parentProvider('parent-2')]);
  const { a, b, c } = conversations(agent);
  const compactions = () => (agent.ctx.sessions.get(b.id).compactions ?? []).length;
  const listed = async () => {
    const res = await agent.fetch('/sessions', { headers: auth(agent) });
    return (await res.json()).sessions.find((x) => x.id === b.id);
  };
  return { agent, kid, a, b, c, compactions, listed };
}

test('below 70%, a finished task starts the idle countdown, and its end writes the summary (D458)', async (t) => {
  const { agent, kid, a, b, compactions, listed } = await setup(t, { idleCompactMs: 200 });
  const announced = [];
  const live = agent.ctx.live ?? (agent.ctx.live = {});
  const real = live.announceActivity?.bind(live);
  live.announceActivity = (id, change) => { announced.push([id, change]); return real?.(id, change); };

  assert.equal(statusOf(await ask(agent, a.id)), 'done');
  assert.equal(workingFor(agent.ctx, b.id), null, 'the hold ended with the task');
  const counting = summaryState(agent.ctx, b.id);
  assert.ok(counting?.compactAt > Date.now(), 'counting down');
  assert.equal(kid.seen.summaries, 0, 'no summary yet');
  const row = await listed();
  assert.ok(row.compactInMs > 0 && row.compactInMs <= 200, 'the list says how long is left');
  assert.equal(row.idleCompacting, undefined);
  // And so does Manage (D476).
  const counted = (await (await agent.fetch('/manage', { headers: auth(agent) })).json()).sessions.find((x) => x.id === b.id);
  assert.ok(counted.compactInMs > 0 && counted.compactInMs <= 200, 'Manage says how long is left');

  kid.hold();
  await waitFor(() => kid.seen.summaries === 1);
  assert.deepEqual(summaryState(agent.ctx, b.id), { summary: 'idle' });
  const writing = await listed();
  assert.equal(writing.idleCompacting, true);
  assert.equal(writing.compactInMs, undefined);
  const manage = await (await agent.fetch('/manage', { headers: auth(agent) })).json();
  assert.equal(manage.sessions.find((x) => x.id === b.id).idleCompacting, true);
  assert.equal(manage.sessions.find((x) => x.id === b.id).compactInMs, undefined, 'no countdown while it is written');
  kid.release();
  await waitFor(() => compactions() === 1);
  await waitFor(() => summaryState(agent.ctx, b.id) === null);
  assert.ok(announced.filter(([id, change]) => id === b.id && change === 'working').length >= 4, 'each start and end told to every device');
});

test('at 70% or more, the summary is written right after the task, with no countdown (D458)', async (t) => {
  const { agent, kid, a, b, compactions } = await setup(t, {
    idleCompactMs: 60_000,
    child: { contextTokens: 1_000, usage: { prompt_tokens: 690, completion_tokens: 20 } },
  });
  await ask(agent, a.id);
  await waitFor(() => compactions() === 1);
  assert.equal(kid.seen.summaries, 1);
  // Saved a step before its state is let go; no countdown is left behind.
  await waitFor(() => summaryState(agent.ctx, b.id) === null);
});

test('just below 70%, the countdown, not the summary', async (t) => {
  const { agent, kid, a, b } = await setup(t, {
    idleCompactMs: 60_000,
    child: { contextTokens: 1_000, usage: { prompt_tokens: 680, completion_tokens: 10 } },
  });
  await ask(agent, a.id);
  await wait(40);
  assert.equal(kid.seen.summaries, 0);
  assert.ok(summaryState(agent.ctx, b.id)?.compactAt);
});

test('asking again within the countdown cancels it: the child keeps its context, and a new one starts (D458)', async (t) => {
  const { agent, kid, a, b, compactions } = await setup(t, { idleCompactMs: 250 });
  await ask(agent, a.id);
  const first = summaryState(agent.ctx, b.id).compactAt;
  await wait(120);
  await ask(agent, a.id);
  await wait(170);
  assert.equal(kid.seen.summaries, 0, 'the first countdown never ran out');
  assert.ok(summaryState(agent.ctx, b.id).compactAt > first, 'a fresh one from the second task');
  await waitFor(() => compactions() === 1);
  assert.equal(kid.seen.summaries, 1);
});

test('another parent, the person, or any turn in the child cancels its countdown (D458)', async (t) => {
  const { agent, kid, a, b, c } = await setup(t, { idleCompactMs: 200 });
  await ask(agent, a.id);
  assert.ok(summaryState(agent.ctx, b.id)?.compactAt);
  // Another parent: it runs, and the countdown starts again from its task.
  assert.equal(statusOf(await ask(agent, c.id)), 'done', 'a free child runs for anyone');
  assert.ok(summaryState(agent.ctx, b.id)?.compactAt);

  // The person, typing in the child itself.
  await ask(agent, b.id, 'hello yourself');
  assert.equal(summaryState(agent.ctx, b.id), null, 'gone at once');
  const manage = await (await agent.fetch('/manage', { headers: auth(agent) })).json();
  assert.equal(manage.sessions.find((x) => x.id === b.id).compactInMs, undefined, 'and from Manage (D476)');
  await wait(260);
  assert.equal(kid.seen.summaries, 0, 'and nothing started after the person\'s own turn');
});

test('during the summary both parents wait, one then runs, the other finds that task, and never two at once (D458)', async (t) => {
  const { agent, kid, a, b, c, compactions } = await setup(t, { idleCompactMs: 60 });
  await ask(agent, a.id);
  kid.hold();
  await waitFor(() => kid.seen.summaries === 1);

  const fromA = ask(agent, a.id);
  const fromC = ask(agent, c.id);
  await waitFor(() => ['a', 'c'].every((k) => agent.ctx.turns.list().some((x) => x.sessionId === (k === 'a' ? a.id : c.id)
    && x.state === 'running' && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null))));
  await wait(30);
  assert.equal(kid.seen.tasks, 1, 'neither got in while the summary was written');

  kid.release();
  const [ea, ec] = await Promise.all([fromA, fromC]);
  for (const events of [ea, ec]) {
    assert.ok(events.some((e) => e.type === 'agent_progress' && e.phase === 'idle_compacting'), 'each card said what it waited for');
  }
  const statuses = [statusOf(ea), statusOf(ec)].sort();
  assert.deepEqual(statuses, ['busy', 'done'], 'one ran; the other found it working for the first');
  assert.equal(kid.seen.peak, 1, 'one turn in the child at a time');
  assert.equal(compactions(), 1, 'the summary was written');
});

test('a stop ends a parent\'s wait for the idle summary, never the summary (D458)', async (t) => {
  const { agent, kid, a, b, compactions } = await setup(t, { idleCompactMs: 60 });
  await ask(agent, a.id);
  kid.hold();
  await waitFor(() => kid.seen.summaries === 1);
  const again = ask(agent, a.id);
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === a.id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null)));
  await wait(20);
  const running = agent.ctx.turns.list().find((x) => x.sessionId === a.id && x.state === 'running');
  agent.ctx.turns.stop(running.id, { by: 'user' });
  await again;
  assert.equal(kid.seen.tasks, 1, 'the second task never started');
  assert.equal(compactions(), 0, 'the summary is still being written');
  kid.release();
  await waitFor(() => compactions() === 1);
  // The summary is saved a step before its state is let go.
  await waitFor(() => summaryState(agent.ctx, b.id) === null);
});

test('a child busy when its countdown runs out is left alone; a failed task starts none (D458)', async (t) => {
  const { agent, kid, a, b } = await setup(t, { idleCompactMs: 80 });
  const states = [];
  const live = agent.ctx.live ?? (agent.ctx.live = {});
  const real = live.announceActivity?.bind(live);
  live.announceActivity = (id, change) => { if (id === b.id) states.push(summaryState(agent.ctx, b.id)); return real?.(id, change); };
  await ask(agent, a.id);
  // Held by something else when the time comes, as a scheduled task holds it.
  assert.equal(claim(agent.ctx, b.id), true);
  await wait(140);
  unclaim(agent.ctx, b.id);
  assert.equal(summaryState(agent.ctx, b.id), null, 'the countdown is spent');
  assert.ok(!states.some((x) => x?.summary), 'no summary was even begun under the hold');
  await wait(100);
  assert.equal(kid.seen.summaries, 0, 'skipped, not deferred');

  const failing = await setup(t, { idleCompactMs: 50 });
  failing.kid.stream = async function* stream() { throw new ProviderError('upstream_failed', 'down'); };
  assert.equal(statusOf(await ask(failing.agent, failing.a.id)), 'failed');
  assert.equal(summaryState(failing.agent.ctx, failing.b.id), null, 'no countdown after a failed task');
});

test('zero writes the summary right after every task, as before (D458)', async (t) => {
  const { agent, kid, a, b, compactions } = await setup(t, { idleCompactMs: 0 });
  await ask(agent, a.id);
  await waitFor(() => compactions() === 1);
  assert.equal(kid.seen.summaries, 1);
  await waitFor(() => summaryState(agent.ctx, b.id) === null);
});

test('while its task runs the child is its parent\'s: another parent waits in its line until the task ends (D444, D458, D528)', async (t) => {
  const { agent, kid, a, b, c } = await setup(t, { idleCompactMs: 60_000 });
  const slow = kid.stream;
  let release;
  const gate = new Promise((r) => { release = r; });
  kid.stream = async function* stream(args) {
    if (!isSummary(args.system)) await gate;
    yield* slow.call(this, args);
  };
  const first = ask(agent, a.id);
  await waitFor(() => workingFor(agent.ctx, b.id) !== null);
  // Not refused (D528): it waits, and runs once the task is over.
  const waiting = ask(agent, c.id);
  await wait(50);
  assert.equal(workingFor(agent.ctx, b.id)?.id, a.id, 'still its parent\'s');
  release();
  await first;
  const events = await waiting;
  assert.equal(events.find((e) => e.type === 'agent_progress' && e.phase === 'in_queue')?.reason, 'task');
  assert.equal(statusOf(events), 'done');
  assert.equal(workingFor(agent.ctx, b.id), null);
});
