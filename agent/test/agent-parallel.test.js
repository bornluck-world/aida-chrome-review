import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, handedOver } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { runToolRound, queueInTurn, runsAlongside } from '../src/chat/tool-round.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { agentLimits, runningBucket } from '../src/chat/delegate.js';

/**
 * A round's agent calls run together; everything else still runs in turn.
 *
 * Every dispatch road awaited each call before starting the next, so a model
 * that asked three subagents in one round waited for the sum of their times.
 * Two subagents are separate conversations that cannot see each other's work,
 * so nothing was bought by the wait. Commands keep their order: they depend on
 * each other, and an approval card is a question for a person.
 */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 3_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition never held');
    await wait(5);
  }
}

/** A tool runner that records how many of each kind were running at once. */
function tracked(delays) {
  const live = { agent: 0, other: 0 };
  const peak = { agent: 0, other: 0 };
  const order = [];
  const run = async (call) => {
    const kind = runsAlongside(call.name) ? 'agent' : 'other';
    live[kind] += 1;
    peak[kind] = Math.max(peak[kind], live[kind]);
    order.push(`start ${call.input.id}`);
    await wait(delays[call.input.id] ?? 10);
    order.push(`end ${call.input.id}`);
    live[kind] -= 1;
    return { content: `result ${call.input.id}` };
  };
  return { run, peak, order };
}

test('agent calls in a round overlap, commands do not, and results keep the order asked', async () => {
  const { run, peak } = tracked({ a1: 80, s1: 20, a2: 80, s2: 20 });
  const calls = [
    { name: 'ask_agent', input: { id: 'a1' } },
    { name: 'run_shell', input: { id: 's1' } },
    { name: 'ask_agent', input: { id: 'a2' } },
    { name: 'run_shell', input: { id: 's2' } },
  ];
  const results = await runToolRound(calls, run);

  // Counted, not timed: a wall-clock bound is a statement about how busy the
  // machine is, and under the full suite it failed by a millisecond.
  assert.equal(peak.agent, 2, 'both subagents were running at the same moment');
  assert.equal(peak.other, 1, 'two commands never ran at once');
  assert.deepEqual(results.map((r) => r.result.content), ['result a1', 'result s1', 'result a2', 'result s2'],
    'in the order the model asked, not the order they finished');
});

test('a call answered without running keeps its place and runs nothing', async () => {
  const { run, order } = tracked({});
  const results = await runToolRound([
    { name: 'run_shell', input: { id: 's1' } },
    { name: 'run_shell', ready: { content: 'Arguments were not valid JSON' } },
    { name: 'run_shell', input: { id: 's2' } },
  ], run);
  assert.deepEqual(results.map((r) => r.result.content), ['result s1', 'Arguments were not valid JSON', 'result s2']);
  assert.deepEqual(order, ['start s1', 'end s1', 'start s2', 'end s2']);
});

test('a stopped turn starts nothing new, and what had started is still waited for', async () => {
  const none = await runToolRound([{ name: 'ask_agent', input: { id: 'a1' } }], async () => assert.fail('ran'), {
    stopped: () => true,
  });
  assert.deepEqual(none, [null], 'stopped before the round: nothing at all');

  let stopped = false;
  const { run, order } = tracked({ a1: 60, s1: 10, s2: 10 });
  const results = await runToolRound([
    { name: 'ask_agent', input: { id: 'a1' } },
    { name: 'run_shell', input: { id: 's1' } },
    { name: 'run_shell', input: { id: 's2' } },
  ], async (call) => {
    const out = await run(call);
    if (call.input.id === 's1') stopped = true;
    return out;
  }, { stopped: () => stopped });

  assert.equal(results[0].result.content, 'result a1', 'the agent call that had started was finished');
  assert.equal(results[1].result.content, 'result s1');
  assert.equal(results[2], null, 'the next command was never started');
  assert.ok(!order.includes('start s2'));
});

test('a failure is thrown only once every call that started has finished', async () => {
  let agentDone = false;
  await assert.rejects(runToolRound([
    { name: 'ask_agent', input: { id: 'a1' } },
    { name: 'run_shell', input: { id: 's1' } },
  ], async (call) => {
    if (call.name === 'run_shell') throw new Error('shell broke');
    await wait(40);
    agentDone = true;
    return { content: 'ok' };
  }), /shell broke/);
  assert.equal(agentDone, true, 'no subagent is left running after its round was given up');

  // The case `Promise.all` gets wrong: one agent call fails fast while its
  // sibling is still running. `all` rejects at once and abandons the sibling.
  let slowDone = false;
  await assert.rejects(runToolRound([
    { name: 'ask_agent', input: { id: 'fast' } },
    { name: 'ask_agent', input: { id: 'slow' } },
  ], async (call) => {
    if (call.input.id === 'fast') throw new Error('fast broke');
    await wait(40);
    slowDone = true;
    return { content: 'ok' };
  }), /fast broke/);
  assert.equal(slowDone, true, 'the slow sibling finished before the failure was reported');
});

test('a local model\'s commands queue in arrival order, and its agent calls do not wait', async () => {
  // node-llama-cpp starts every handler as soon as its call is parsed, so this
  // runtime was the one road where commands already overlapped.
  const { run, peak, order } = tracked({ s1: 40, s2: 10, a1: 40, a2: 40 });
  const queued = queueInTurn(run);
  await Promise.all([
    queued({ name: 'run_shell', input: { id: 's1' } }),
    queued({ name: 'ask_agent', input: { id: 'a1' } }),
    queued({ name: 'run_shell', input: { id: 's2' } }),
    queued({ name: 'ask_agent', input: { id: 'a2' } }),
  ]);
  assert.equal(peak.other, 1, 'two commands never ran at once');
  assert.equal(peak.agent, 2, 'agent calls ran alongside');
  assert.ok(order.indexOf('end s1') < order.indexOf('start s2'), 's2 waited for s1');
  assert.ok(order.indexOf('start a1') < order.indexOf('end s1'), 'a1 did not wait for s1');

  // A failed command does not jam the queue for the ones after it.
  const failing = queueInTurn(async (call) => {
    if (call.input.id === 'bad') throw new Error('no');
    return { content: call.input.id };
  });
  const first = failing({ name: 'run_shell', input: { id: 'bad' } });
  const second = failing({ name: 'run_shell', input: { id: 'good' } });
  await assert.rejects(first, /no/);
  assert.equal((await second).content, 'good');
});

/* ---------- through the real /chat route ---------- */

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

/** A parent that asks every named agent in one round, then reports what came back. */
function askingParent(calls) {
  const seen = { results: null };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, workdir }) {
      const last = messages.at(-1);
      const parts = Array.isArray(last?.content) ? last.content.filter((p) => p.type === 'tool_result') : [];
      if (parts.length === 0) {
        for (const [i, call] of calls.entries()) yield { type: 'tool_use', id: `call-${i}`, name: 'ask_agent', input: handedOver(workdir, call) };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      seen.results = parts.map((p) => ({ id: p.tool_use_id, ...JSON.parse(p.content) }));
      yield { type: 'text', text: 'heard' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** One provider shared by every child, which records how many ran at once. */
function slowChildren(ms = 120) {
  const live = { now: 0, peak: 0 };
  return {
    live,
    name: 'child',
    type: 'stub',
    model: 'c-1',
    supportsTools: true,
    async *stream({ system, signal }) {
      // The summary written after each task (D365) is not a child turn, and
      // the cap is about turns: answered at once, and not counted.
      if (String(system).startsWith('Summarise the conversation')) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      live.now += 1;
      live.peak = Math.max(live.peak, live.now);
      try {
        await wait(ms);
        if (signal?.aborted) return;
        // The first line is the conversation's own instruction; skills are
        // appended after it, and are not what this is checking.
        yield { type: 'text', text: `answer from ${String(system).split('\n')[0]}` };
        yield { type: 'done', stopReason: 'end_turn' };
      } finally {
        live.now -= 1;
      }
    },
    async test() { return { ok: true }; },
  };
}

function conversations(agent, titles) {
  const parent = agent.ctx.sessions.create({ title: 'Planning' });
  const children = titles.map((title) => {
    const c = agent.ctx.sessions.create({ title });
    agent.ctx.sessions.update(c.id, { provider: 'child', model: 'c-1', instruction: title });
    return c;
  });
  agent.ctx.sessions.update(parent.id, { agents: children.map((c) => ({ id: c.id })) });
  return parent;
}

async function ask(agent, sessionId, provider = null) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      ...(provider ? { provider } : {}),
      messageId: `m-${Math.random().toString(36).slice(2)}`,
      question: { id: `m-${Math.random().toString(36).slice(2)}`, content: 'go' },
      messages: [{ role: 'user', content: 'go' }],
    }),
  });
  assert.equal(res.status, 200);
  return res.text();
}

test('two conversations asked in one round answer at the same time, in the order asked', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const children = slowChildren(120);
  const parent = askingParent([
    { agent: '#a1', task: 'prices' },
    { agent: '#a2', task: 'psu' },
  ]);
  withProviders(agent, [parent, children]);
  const a = conversations(agent, ['Price Scout', 'Hardware Check']);

  await ask(agent, a.id);

  assert.equal(children.live.peak, 2, 'both children were running at once');
  assert.deepEqual(parent.seen.results.map((r) => [r.id, r.status, r.reply]), [
    ['call-0', 'done', 'answer from Price Scout'],
    ['call-1', 'done', 'answer from Hardware Check'],
  ]);
});

test('the same conversation named twice in one round runs one after the other: the second waits for the first and its summary (D444)', async (t) => {
  // Both calls passed the "is it free" check before either had started a turn,
  // which would have run two turns in one conversation at once. Since D444
  // the second is this parent's own, so it waits rather than being refused.
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  const children = slowChildren(60);
  const parent = askingParent([
    { agent: '#a1', task: 'first' },
    { agent: '#a1', task: 'second' },
  ]);
  withProviders(agent, [parent, children]);
  const a = conversations(agent, ['Price Scout']);

  const stream = await ask(agent, a.id);
  assert.equal(children.live.peak, 1, 'one turn in that conversation, never two');
  assert.deepEqual(parent.seen.results.map((r) => r.status), ['done', 'done']);
  const childId = agent.ctx.sessions.get(a.id).agents[0].id;
  await waitFor(() => (agent.ctx.sessions.get(childId).compactions ?? []).length === 2);
  assert.match(stream, /"phase":"queued"/, 'the second said it was waiting for the task');
  assert.match(stream, /"phase":"settling"/, 'and then for the summary');
});

test('while its own parent waits for a slot to take it again, another conversation waits in line behind it (D444, D528)', async (t) => {
  // The parent is first: let go after its summary with that parent still
  // waiting, the hold is kept until the parent takes it again. Here the
  // parent's next call waits for a slot its own sibling holds, and a call
  // from another conversation, on a bucket with room, arrives in between.
  const agent = await startTestAgent({ agents: { maxRunningOther: 1, idleCompactMs: 0 } });
  t.after(() => agent.close());
  const order = [];
  const children = {
    name: 'child',
    type: 'stub',
    model: 'c-1',
    supportsTools: true,
    async *stream({ system, signal, messages }) {
      if (!String(system).startsWith('Summarise the conversation')) {
        const asked = messages?.at(-1)?.content;
        const said = typeof asked === 'string' ? asked : JSON.stringify(asked ?? '');
        const task = ['first', 'second', 'from elsewhere'].find((x) => said.startsWith(x));
        if (task) order.push(task);
        await wait(String(system).startsWith('Slow') ? 400 : 20);
        if (signal?.aborted) return;
      }
      yield { type: 'text', text: 'answer' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  // A subscription's own bucket, so the other conversation is not held back
  // by the cap and reaches the hold.
  const sub = { ...children, name: 'sub', type: 'codex' };
  const parent = askingParent([
    { agent: '#a1', task: 'first' },
    { agent: '#a2', task: 'slow' },
    { agent: '#a1', task: 'second' },
  ]);
  const other = { ...askingParent([{ agent: '#a1', task: 'from elsewhere' }]), name: 'other-parent' };
  withProviders(agent, [parent, children, sub, other]);
  const a = conversations(agent, ['Price Scout', 'Slow Check']);
  const scoutId = agent.ctx.sessions.get(a.id).agents[0].id;
  const c = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(c.id, { provider: 'other-parent', model: 'p-1', agents: [{ id: scoutId, provider: 'sub', model: 'c-1' }] });

  const first = ask(agent, a.id);
  await waitFor(() => (agent.ctx.sessions.get(scoutId).compactions ?? []).length === 1);
  // Not refused (D528): it waits in the child's line, behind the parent that holds it.
  const elsewhere = ask(agent, c.id, 'other-parent');
  await first;
  assert.deepEqual(parent.seen.results.map((r) => r.status), ['done', 'done', 'done'], 'its own parent took it again');
  await elsewhere;
  assert.equal(other.seen.results[0].status, 'done', 'and then it ran');
  assert.deepEqual(order, ['first', 'second', 'from elsewhere'], 'after the holding parent\'s task, not before');
});

test('a round asking more than the cap waits for its own siblings instead of refusing itself', async (t) => {
  // Against a cap of two, the third used to be answered `limit` — by calls
  // from its own round that would be done a moment later.
  const agent = await startTestAgent({ agents: { maxRunningOther: 2 } });
  t.after(() => agent.close());
  const children = slowChildren(60);
  const parent = askingParent([
    { agent: '#a1', task: 'a' },
    { agent: '#a2', task: 'b' },
    { agent: '#a3', task: 'c' },
  ]);
  withProviders(agent, [parent, children]);
  const a = conversations(agent, ['One', 'Two', 'Three']);

  await ask(agent, a.id);
  assert.deepEqual(parent.seen.results.map((r) => r.status), ['done', 'done', 'done']);
  assert.equal(children.live.peak, 2, 'never more than the cap at once');
});

/* ---------- through a real adapter that runs its own calls ---------- */

function sse(chunks) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const delta = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });

test('an API model\'s agent calls overlap too, and its tool messages keep the order asked', async () => {
  const real = globalThis.fetch;
  const sent = [];
  let n = 0;
  const replies = [
    () => sse([
      delta({ tool_calls: [
        { index: 0, id: 'a', function: { name: 'ask_agent', arguments: '{"id":"a1"}' } },
        { index: 1, id: 'b', function: { name: 'run_shell', arguments: '{"id":"s1"}' } },
        { index: 2, id: 'c', function: { name: 'ask_agent', arguments: '{"id":"a2"}' } },
      ] }),
      delta({}, 'tool_calls'),
    ]),
    () => sse([delta({ content: 'done' }), delta({}, 'stop')]),
  ];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return replies[Math.min(n++, replies.length - 1)]();
  };
  try {
    const { run, peak } = tracked({ a1: 60, s1: 10, a2: 60 });
    const p = createOpenAICompatProvider({
      name: 'test', apiKey: 'k', config: { baseUrl: 'https://example.test/v1', model: 'm', models: [{ id: 'm', tools: true }] },
    });
    for await (const _ of p.stream({
      messages: [{ role: 'user', content: 'go' }],
      tools: ['ask_agent', 'run_shell'].map((name) => ({ name, description: name, input_schema: { type: 'object' } })),
      executeTool: run,
    })) { /* drain */ }

    assert.equal(peak.agent, 2);
    const tools = sent[1].messages.filter((m) => m.role === 'tool');
    assert.deepEqual(tools.map((m) => [m.tool_call_id, m.content]), [
      ['a', 'result a1'], ['b', 'result s1'], ['c', 'result a2'],
    ]);
  } finally {
    globalThis.fetch = real;
  }
});

/* ---------- D414: up to 32 agents, 4 at once per subscription account ---------- */

/** Slow children answering as one provider, counted on their own. */
function slowAs(name, type, ms = 80) {
  const p = slowChildren(ms);
  return Object.assign(p, { name, type, label: 'Codex' });
}

/** A parent with children on the providers named, in that order. */
function conversationsOn(agent, providers) {
  const parent = agent.ctx.sessions.create({ title: 'Planning' });
  const children = providers.map((provider, i) => {
    const c = agent.ctx.sessions.create({ title: `Child ${i + 1}` });
    agent.ctx.sessions.update(c.id, { provider, model: 'c-1', instruction: `Child ${i + 1}` });
    return c;
  });
  agent.ctx.sessions.update(parent.id, { agents: children.map((c) => ({ id: c.id })) });
  return parent;
}

test('the limits: 32 attached, 4 running per subscription account, the rest up to the attached count (D414)', () => {
  const idle = 600_000; // D458: ten minutes idle, then the summary
  assert.deepEqual(agentLimits({}), { maxAttached: 32, maxRunning: 4, maxRunningOther: 32, idleCompactMs: idle });
  assert.deepEqual(agentLimits({ agents: { maxAttached: 12 } }), { maxAttached: 12, maxRunning: 4, maxRunningOther: 12, idleCompactMs: idle });
  assert.deepEqual(agentLimits({ agents: { maxRunning: 2, maxRunningOther: 5 } }), { maxAttached: 32, maxRunning: 2, maxRunningOther: 5, idleCompactMs: idle });
  assert.equal(agentLimits({ agents: { idleCompactMs: 0 } }).idleCompactMs, 0, 'zero: right after every task');
  assert.equal(agentLimits({ agents: { idleCompactMs: -5 } }).idleCompactMs, idle);
  const limits = agentLimits({});
  assert.deepEqual(runningBucket({ name: 'codex', type: 'codex', label: 'Codex' }, limits), { key: 'sub:codex', cap: 4, said: 'Codex #m1' });
  assert.deepEqual(runningBucket({ name: 'codex-2', type: 'codex', label: 'Codex' }, limits), { key: 'sub:codex-2', cap: 4, said: 'Codex #m2' });
  assert.equal(runningBucket({ name: 'claude-3', type: 'claude' }, limits).key, 'sub:claude-3');
  for (const type of ['codex-key', 'gemini-key', 'openai-compat', 'local', 'stub']) {
    assert.deepEqual(runningBucket({ name: 'x', type }, limits), { key: 'other', cap: 32, said: 'models other than a subscription' }, type);
  }
});

test('each subscription account runs its own few at once: #m1 and #m2 each to the cap, together past it (D414)', async (t) => {
  const agent = await startTestAgent({ agents: { maxRunning: 2 } });
  t.after(() => agent.close());
  const m1 = slowAs('codex', 'codex');
  const m2 = slowAs('codex-2', 'codex');
  const parent = askingParent([1, 2, 3, 4, 5].map((n) => ({ agent: `#a${n}`, task: `t${n}` })));
  withProviders(agent, [parent, m1, m2]);
  const a = conversationsOn(agent, ['codex', 'codex', 'codex', 'codex-2', 'codex-2']);

  // Both accounts' calls overlap, so the peak together is read while they run.
  let together = 0;
  const watch = setInterval(() => { together = Math.max(together, m1.live.now + m2.live.now); }, 2);
  await ask(agent, a.id);
  clearInterval(watch);
  assert.deepEqual(parent.seen.results.map((r) => r.status), ['done', 'done', 'done', 'done', 'done'], 'the third on #m1 waited for its siblings');
  assert.equal(m1.live.peak, 2, '#m1 never past its cap');
  assert.equal(m2.live.peak, 2, '#m2 has its own');
  assert.equal(together, 4, 'not one cap for every call, as before');
});

test('a full account refuses a call from another conversation, naming the account (D414)', async (t) => {
  const agent = await startTestAgent({ agents: { maxRunning: 1 } });
  t.after(() => agent.close());
  const m1 = slowAs('codex', 'codex', 300);
  const first = askingParent([{ agent: '#a1', task: 'long' }]);
  withProviders(agent, [first, m1]);
  const one = conversationsOn(agent, ['codex']);
  const two = conversationsOn(agent, ['codex']);
  const asking = ask(agent, one.id);
  for (let i = 0; i < 100 && m1.live.now === 0; i += 1) await wait(5);
  await ask(agent, two.id);
  const refused = first.seen.results[0];
  assert.equal(refused.status, 'limit');
  assert.match(refused.detail, /1 subagents are already running on Codex #m1; at most 1 run there at once/);
  await asking;
});

test('models other than a subscription are not held to an account\'s 4: six run at once (D414)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const children = slowChildren(80);
  const parent = askingParent([1, 2, 3, 4, 5, 6].map((n) => ({ agent: `#a${n}`, task: `t${n}` })));
  withProviders(agent, [parent, children]);
  const a = conversations(agent, ['One', 'Two', 'Three', 'Four', 'Five', 'Six']);
  await ask(agent, a.id);
  assert.deepEqual(parent.seen.results.map((r) => r.status), Array(6).fill('done'));
  assert.equal(children.live.peak, 6);
});
