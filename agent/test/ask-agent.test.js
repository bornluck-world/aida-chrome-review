import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, fakeShells, handedOver } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { saveSub, setSubEnabled } from '../src/subs/store.js';
import { REPLY_FILE_CHARS, finalAnswer, waitsInCircle } from '../src/chat/delegate.js';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A conversation asked by another as a subagent (chat/delegate.js), driven
 * through the real `/chat` route with stub providers: the parent's model calls
 * `ask_agent`, the child conversation runs a turn of its own, and the answer
 * comes back as the tool result.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 3_000) {
  const end = Date.now() + ms;
  while (!check()) {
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

/** The tool result the parent's model was handed, parsed. */
function toolResultOf(messages) {
  const last = messages.at(-1);
  const part = Array.isArray(last?.content) ? last.content.find((p) => p.type === 'tool_result') : null;
  return part ? JSON.parse(part.content) : null;
}

/**
 * The parent: round one asks a subagent, round two answers from what came back.
 * The `tool_use` road — the loop in `runChatTurn` executes the call.
 */
function parentProvider({ call, contextTokens = null }) {
  const seen = { rounds: [], result: null };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    ...(contextTokens ? { contextTokens } : {}),
    async *stream({ messages, tools, signal, workdir }) {
      seen.rounds.push({ tools: tools ?? [] });
      const result = toolResultOf(messages);
      if (!result) {
        yield { type: 'tool_use', id: 'call-1', name: 'ask_agent', input: handedOver(workdir, call) };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      seen.result = result;
      if (signal?.aborted) return;
      yield { type: 'text', text: `parent heard: ${result.status}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** The same parent on the other road: the adapter runs the call itself. */
function executingParent({ call }) {
  const seen = { result: null, tools: [] };
  return {
    seen,
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ tools, executeTool, workdir }) {
      seen.tools = tools ?? [];
      const ran = await executeTool({ name: 'ask_agent', input: handedOver(workdir, call) });
      seen.result = JSON.parse(ran.content);
      yield { type: 'text', text: 'done' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function childProvider({ name = 'child', reply = 'child answer', everyMs = 5, chunks = null, before = null } = {}) {
  const calls = [];
  const summaries = [];
  return {
    calls,
    summaries,
    name,
    type: 'stub',
    model: 'c-1',
    supportsTools: true,
    async *stream({ messages, system, tools, model, signal }) {
      // The summary written after each task (D365): kept apart, so `calls`
      // stays the child's turns.
      if (String(system).startsWith('Summarise the conversation')) {
        summaries.push({ messages, system, model });
        yield { type: 'text', text: `summary by ${name}` };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      calls.push({ messages, system, tools: (tools ?? []).map((t) => t.name), model });
      if (before) {
        for await (const event of before({ messages, signal })) yield event;
        if (signal?.aborted) return;
      }
      for (const text of chunks ?? [reply]) {
        if (signal?.aborted) return;
        yield { type: 'text', text };
        await wait(everyMs);
      }
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** Ask the parent, and read its whole stream. */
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
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()));
      }
    }
  }
  return events;
}

/** Two conversations: A, which asks, and B, bound to the child provider. */
function twoConversations(agent, { attach = {}, child = {} } = {}) {
  const a = agent.ctx.sessions.create({ title: 'Planning' });
  const b = agent.ctx.sessions.create({ title: 'Price Scout' });
  agent.ctx.sessions.update(b.id, {
    provider: 'child',
    model: 'c-1',
    instruction: 'You are B. Find prices.',
    messages: [
      { id: 'm-b1', role: 'user', content: 'hi' },
      { id: 'm-b2', role: 'assistant', content: 'hello' },
    ],
    ...child,
  });
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id, ...attach }] });
  return { a: agent.ctx.sessions.get(a.id), b: agent.ctx.sessions.get(b.id) };
}

test('a parent asks an attached conversation, which answers in its own conversation with its own model', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'cheapest laptop?' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  const events = await ask(agent, a.id);

  // Offered, by the name its title gives it.
  const offered = parent.seen.rounds[0].tools.find((tool) => tool.name === 'ask_agent');
  assert.ok(offered, 'the parent is offered ask_agent');
  assert.deepEqual(offered.input_schema.properties.agent.enum, ['#a1']);
  assert.match(offered.description, /Price Scout/);

  // The child ran as itself: its instruction, its history, its model.
  assert.equal(child.calls.length, 1);
  const call = child.calls[0];
  assert.equal(call.model, 'c-1');
  assert.match(call.system, /^You are B\. Find prices\./);
  assert.deepEqual(call.messages.slice(0, 2), [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]);
  assert.match(call.messages.at(-1).content, /^cheapest laptop\?\n\nRead the handover first with read_handover \(id "a1-\d{8}-\d{6}"\): it holds everything this task needs\. Read every part\.\n\n\(Asked by/, 'the task, then where the handover is (D525)');
  assert.ok(call.tools.includes('read_handover'), 'the child is offered read_handover (D525)');
  assert.equal(call.messages.at(-1).content.replace(/\n\nRead the handover first[^\n]*/, ''), 'cheapest laptop?\n\n(Asked by another of the user\'s conversations, "Planning". '
    + 'Do the task, then end with a short answer for it: the result, not how you got there. '
    + 'Your answer reaches it when you finish. To tell it something it needs before then, use tell_parent; '
    + 'don\'t post to it any other way.)', 'the framing, whole (D485, D487)');
  assert.ok(call.tools.includes('tell_parent'), 'a turn working on a task may send its asker a note (D487)');
  assert.ok(!call.tools.includes('ask_agent'), 'depth one: the child is never offered ask_agent');

  // The answer came back as the tool result.
  assert.equal(parent.seen.result.status, 'done');
  assert.equal(parent.seen.result.reply, 'child answer');
  assert.equal(parent.seen.result.conversation.id, b.id);
  assert.ok(events.some((e) => e.type === 'agent_progress' && e.phase === 'started'));

  // Written in the child, marked as asked by the parent.
  await agent.ctx.sessions.flushAll();
  const stored = agent.ctx.sessions.get(b.id).messages;
  const question = stored.find((m) => m.role === 'user' && m.content.startsWith('cheapest laptop?\n\nRead the handover first'));
  assert.deepEqual(question.from, { sessionId: a.id, title: 'Planning' });
  const answer = stored.at(-1);
  assert.equal(answer.role, 'assistant');
  assert.equal(answer.content, 'child answer');
  assert.equal(answer.model, 'c-1');

  // And recorded in the parent as a run with who answered.
  const run = agent.ctx.sessions.get(a.id).messages.at(-1).tools?.[0];
  assert.equal(run.agent.name, '#a1');
  assert.equal(run.agent.sessionId, b.id);
  assert.equal(run.status, 'Agent: done');
  assert.equal(run.output, 'child answer');
});

test('a model chosen on the attachment answers, and the conversation keeps its own binding', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  const other = childProvider({ name: 'other', reply: 'other answer' });
  withProviders(agent, [parent, child, other]);
  const { b } = twoConversations(agent, { attach: { provider: 'other', model: 'o-9' } });

  await ask(agent, agent.ctx.sessions.list().find((s) => s.title === 'Planning').id);

  assert.equal(child.calls.length, 0, 'the conversation\'s own model was not used');
  assert.equal(other.calls[0].model, 'o-9');
  assert.equal(parent.seen.result.reply, 'other answer');
  const after = agent.ctx.sessions.get(b.id);
  assert.equal(after.provider, 'child');
  assert.equal(after.model, 'c-1');
  await agent.ctx.sessions.flushAll();
  assert.equal(after.messages.at(-1).model, 'o-9', 'the reply says which model wrote it');
});

/** A child that records the rung and cache length each round was sent with. */
function tunedProvider(name, { cacheTtls = null } = {}) {
  const calls = [];
  return {
    calls,
    name,
    type: 'stub',
    model: `${name}-1`,
    supportsTools: true,
    ...(cacheTtls ? { options: { cacheTtls } } : {}),
    async *stream({ model, effort, cacheTtl }) {
      calls.push({ model, effort: effort ?? null, cacheTtl: cacheTtl ?? null });
      yield { type: 'text', text: 'tuned' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

test("a model chosen on the attachment answers at the row's rung and cache length, not the conversation's", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const claude = tunedProvider('claude', { cacheTtls: ['5m', '1h'] });
  withProviders(agent, [parent, claude]);
  // The conversation itself is on Claude at `low` with the hour, the default
  // (D604); the row picks another Claude model at `max` with five minutes.
  const { a } = twoConversations(agent, {
    child: { provider: 'claude', model: 'own', effort: 'low', cacheTtl: null },
    attach: { provider: 'claude', model: 'c-9', effort: 'max', cacheTtl: '5m' },
  });
  await ask(agent, a.id);
  assert.deepEqual(claude.calls[0], { model: 'c-9', effort: 'max', cacheTtl: null });
});

test("a row on its own model keeps the conversation's rung and cache length", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const claude = tunedProvider('claude', { cacheTtls: ['5m', '1h'] });
  withProviders(agent, [parent, claude]);
  const { a } = twoConversations(agent, { child: { provider: 'claude', model: 'own', effort: 'low', cacheTtl: '5m' } });
  await ask(agent, a.id);
  assert.deepEqual(claude.calls[0], { model: 'own', effort: 'low', cacheTtl: null });
});

test("a row's chosen model with no rung or cache set sends no rung and the hour, the default (D604), whatever the conversation has", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const claude = tunedProvider('claude', { cacheTtls: ['5m', '1h'] });
  withProviders(agent, [parent, claude]);
  const { a } = twoConversations(agent, {
    child: { provider: 'claude', model: 'own', effort: 'low', cacheTtl: '5m' },
    attach: { provider: 'claude', model: 'c-9' },
  });
  await ask(agent, a.id);
  assert.deepEqual(claude.calls[0], { model: 'c-9', effort: null, cacheTtl: '1h' });
});

test('a conversation running a turn of its own is waited for in its line, shown in the asker\'s Queue, then asked; so is one being compacted (D528, D577)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  const callRunning = () => agent.ctx.turns.list().some((x) => x.sessionId === a.id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null));

  // Its own turn (D577; was `busy` at once): the call waits in its line.
  const running = agent.ctx.turns.create({ sessionId: b.id, provider: 'child', model: 'c-1' });
  const turnWait = ask(agent, a.id);
  await waitFor(callRunning);
  await wait(50);
  assert.equal(child.calls.length, 0, 'not asked while its own turn runs');
  const rows = agent.ctx.agentQueue.view(a.id).tasks;
  assert.deepEqual(rows.map((r) => ({ agent: r.agent, task: r.task, state: r.state, call: r.call, position: r.position })),
    [{ agent: '#a1', task: 'go', state: 'waiting', call: true, position: 1 }], 'the asker\'s Queue lists the waiting call');
  const res = await agent.fetch(`/sessions/${a.id}/queue`, { headers: { authorization: `Bearer ${agent.token}` } });
  assert.equal((await res.json()).tasks[0]?.call, true, 'and so does the route the panel reads');
  agent.ctx.turns.finish(running, 'done');
  agent.ctx.agentQueue.wake();
  const turnEvents = await turnWait;
  assert.equal(turnEvents.find((e) => e.type === 'agent_progress' && e.phase === 'in_queue')?.reason, 'turn', 'the card said why it waited');
  assert.equal(parent.seen.result.status, 'done', 'and then it answers');
  assert.equal(child.calls.length, 1);
  assert.deepEqual(agent.ctx.agentQueue.view(a.id).tasks, [], 'answered, the row is gone');
  // Never counted as a queued task on the agent's badge.
  assert.equal(agent.ctx.agentQueue.counts(b.id).queued, 0);
});

test('a conversation being compacted is waited for in its line, then asked (D528)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  // Being compacted (D528): the call waits in its line, and goes once that is done.
  const key = agent.ctx.compactions.start('k-1', { sessionId: b.id });
  const waiting = ask(agent, a.id);
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === a.id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null)));
  await wait(50);
  assert.equal(child.calls.length, 0, 'not asked while it is compacted');
  agent.ctx.compactions.done(key);
  agent.ctx.agentQueue.wake();
  const events = await waiting;
  const lined = events.find((e) => e.type === 'agent_progress' && e.phase === 'in_queue');
  assert.equal(lined?.reason, 'compacting', 'the card said why it waited');
  assert.equal(parent.seen.result.status, 'done', 'and then it answers');
  assert.equal(child.calls.length, 1);
});

test('a name nobody attached is missing, and a conversation with no model says so', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const child = childProvider();

  const nobody = parentProvider({ call: { agent: 'nope', task: 'go' } });
  withProviders(agent, [nobody, child]);
  const { a } = twoConversations(agent);
  await ask(agent, a.id);
  assert.equal(nobody.seen.result.status, 'missing');
  assert.deepEqual(nobody.seen.result.attached, ['#a1']);

  const unbound = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [unbound, child]);
  const second = twoConversations(agent, { child: { provider: null, model: null } });
  await ask(agent, second.a.id);
  assert.equal(unbound.seen.result.status, 'no_model');
  assert.equal(child.calls.length, 0);
});

test('an agent on a switched-off account answers nothing, and says why (D550)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  saveSub('codex-2', { refreshToken: 'r', accessToken: 'a', expiresAt: Date.now() + 3_600_000 }, { home });
  setSubEnabled('codex-2', false, { home });
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider({ name: 'codex-2' });
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent, { child: { provider: 'codex-2' } });
  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'no_model');
  assert.match(parent.seen.result.detail, /switched off on its card/);
  assert.equal(child.calls.length, 0, 'not asked');
});

test('a child is never offered more than its parent: no shell for the child of a parent without one', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  assert.ok(child.calls[0].tools.includes('run_shell'), 'a parent with the shell lets its child have it');

  agent.ctx.sessions.update(a.id, { tools: [] });
  await ask(agent, a.id);
  assert.ok(!child.calls[1].tools.includes('run_shell'), 'and a parent without it does not');
});

test('a child with agents of its own is still not offered ask_agent', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  const c = agent.ctx.sessions.create({ title: 'Third' });
  agent.ctx.sessions.update(b.id, { agents: [{ id: c.id }] });

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'done');
  assert.ok(!child.calls[0].tools.includes('ask_agent'));
});

test('the adapter that runs its own calls reaches the subagent the same way', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = executingParent({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  assert.ok(parent.seen.tools.some((tool) => tool.name === 'ask_agent'));
  assert.equal(parent.seen.result.status, 'done');
  assert.equal(parent.seen.result.reply, 'child answer');
});

test('a long reply comes back whole, with no cut and no file', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const long = `${'x'.repeat(20_000)}the end`;
  const child = childProvider({ reply: long });
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  assert.equal(parent.seen.result.reply, long, 'every character, past the old 8,000 (D341)');
  assert.equal(parent.seen.result.replyFile, undefined);
});

test('a reply past what the record keeps is also saved whole as a .md file, and the record says where', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'write it all\ndown' } });
  const huge = `start ${'word '.repeat(REPLY_FILE_CHARS / 5)}the end`;
  const child = childProvider({ reply: huge });
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  const result = parent.seen.result;
  assert.equal(result.reply, huge, 'the model still gets it whole');
  const file = result.replyFile;
  assert.ok(file.startsWith(join(agent.ctx.config.flowScriptDirectory, `conversation-${a.id}`, 'agent-replies')), file);
  assert.match(file, /-a1-[0-9a-f]{8}\.md$/);
  const text = readFileSync(file, 'utf8');
  assert.ok(text.endsWith(`${huge}\n`));
  assert.match(text, /^# Reply from #a1 \(Price Scout\)\n/);
  assert.match(text, /- Task: write it all down\n/);
  // Windows has no owner-only mode bits to read back (D191).
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);

  await agent.ctx.sessions.flushAll();
  const run = agent.ctx.sessions.get(a.id).messages.at(-1).tools?.[0];
  assert.equal(run.output, `${huge}\n\n[The whole reply is saved at ${file}]`, 'the record keeps it whole (D343), and points at the file');
});

test('only the final answer comes back, not what the child said between its commands', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  let round = 0;
  const child = {
    name: 'child',
    type: 'stub',
    model: 'c-1',
    supportsTools: true,
    async *stream() {
      round += 1;
      if (round === 1) {
        yield { type: 'text', text: 'Let me look that up first. ' };
        yield { type: 'tool_use', id: 'c-1', name: 'run_shell', input: { command: 'echo hi', purpose: 'look' } };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', text: 'The answer ' };
      yield { type: 'text', text: 'is 42.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'done');
  assert.equal(parent.seen.result.reply, 'The answer is 42.', 'D342');
  await agent.ctx.sessions.flushAll();
  assert.match(JSON.stringify(agent.ctx.sessions.get(b.id).messages), /Let me look that up first/, 'the rest stays in the child');
});

test('finalAnswer takes the last block that says something', () => {
  assert.equal(finalAnswer('thinking. done.', []), 'thinking. done.');
  assert.equal(finalAnswer('one two', [4]), 'two');
  assert.equal(finalAnswer('said this', [9]), 'said this', 'a turn that ended on a command answers with what came before');
  assert.equal(finalAnswer('a  b   ', [2, 4]), 'b');
  assert.equal(finalAnswer('', [0]), '');
});

test('a reply bigger than the room left is cut to fit, saved whole, and says where and how much', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'all of it' }, contextTokens: 12_000 });
  const huge = `start ${Array.from({ length: 6_000 }, (_, i) => `w${i}`).join(' ')} the end`;
  const child = childProvider({ reply: huge });
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  const result = parent.seen.result;
  assert.equal(result.status, 'done');
  assert.equal(result.replyCut, true);
  assert.ok(result.context.replyTokens > result.context.roomTokens / 2, JSON.stringify(result.context));
  assert.ok(result.context.roomTokens < 12_000);
  assert.ok(result.reply.length < huge.length);
  assert.ok(result.reply.startsWith('start w0'));
  assert.ok(result.reply.endsWith('the end'));
  assert.match(result.reply, /characters not kept/);
  assert.equal(readFileSync(result.replyFile, 'utf8').endsWith(`${huge}\n`), true, 'the file has all of it');
  assert.match(result.detail, /room for about [\d,]+/);
  assert.ok(result.detail.includes(result.replyFile));
});

test('a reply that fits says how big it was and how much room there was', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, childProvider()]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  const { context, replyCut, replyFile } = parent.seen.result;
  assert.ok(context.replyTokens > 0 && context.roomTokens > 100_000, JSON.stringify(context));
  assert.equal(replyCut, undefined);
  assert.equal(replyFile, undefined);
});

test('a name nobody attached says how to get one: add_agent when the model may add, the Agents tab when not', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a9', task: 'go' } });
  withProviders(agent, [parent, childProvider()]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'missing');
  assert.match(parent.seen.result.detail, /Agents tab/);

  agent.ctx.sessions.update(a.id, { autoAgents: true });
  parent.seen.result = null;
  await ask(agent, a.id);
  assert.match(parent.seen.result.detail, /create it with add_agent/);
});

test('stopping the parent stops the child', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider({ chunks: Array.from({ length: 200 }, () => 'slow '), everyMs: 20 });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  const asking = ask(agent, a.id);
  let childTurn = null;
  for (let i = 0; i < 100 && !childTurn; i += 1) {
    childTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === b.id && turn.state === 'running');
    if (!childTurn) await wait(10);
  }
  assert.ok(childTurn, 'the child started');
  const parentTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === a.id);
  await agent.fetch(`/chat/turns/${parentTurn.id}/stop`, { method: 'POST', headers: auth(agent) });
  await asking;

  assert.equal(agent.ctx.turns.get(childTurn.id).state, 'stopped');
});

test('stopping the child alone hands the parent "stopped" and lets it carry on', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider({ chunks: Array.from({ length: 200 }, () => 'slow '), everyMs: 20 });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  const asking = ask(agent, a.id);
  // Stopped once it has said something: a turn is listed as running before its
  // first word, and a stop in between leaves nothing to hand back. Under load
  // that gap was wide enough to hit (CHECKLIST, D336, D339).
  let childTurn = null;
  for (let i = 0; i < 300 && !childTurn; i += 1) {
    childTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === b.id && turn.state === 'running' && turn.text.length > 0);
    if (!childTurn) await wait(10);
  }
  assert.ok(childTurn, 'the child started and wrote');
  await agent.fetch(`/chat/turns/${childTurn.id}/stop`, { method: 'POST', headers: auth(agent) });
  const events = await asking;

  assert.equal(parent.seen.result.status, 'stopped');
  assert.match(parent.seen.result.reply, /^slow/);
  assert.ok(events.some((e) => e.type === 'text' && /parent heard: stopped/.test(e.text)));
});

test('a child stopped before its first word hands the parent "stopped" with an empty reply', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  // Silent until it is stopped, so the stop is sure to come first.
  const child = childProvider({ chunks: ['late'], before: async function* ({ signal }) {
    while (!signal?.aborted) await wait(10);
  } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  const asking = ask(agent, a.id);
  let childTurn = null;
  for (let i = 0; i < 300 && !childTurn; i += 1) {
    childTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === b.id && turn.state === 'running');
    if (!childTurn) await wait(10);
  }
  assert.ok(childTurn, 'the child started');
  await agent.fetch(`/chat/turns/${childTurn.id}/stop`, { method: 'POST', headers: auth(agent) });
  const events = await asking;

  assert.equal(parent.seen.result.status, 'stopped');
  assert.equal(parent.seen.result.reply, '');
  assert.ok(events.some((e) => e.type === 'text' && /parent heard: stopped/.test(e.text)), 'and the parent carries on');
});

test('no more than maxRunningOther children at once on models other than a subscription; the next one is told so', async (t) => {
  const agent = await startTestAgent({ agents: { maxRunningOther: 1 } });
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const child = childProvider({ chunks: Array.from({ length: 30 }, () => 'slow '), everyMs: 10 });
  withProviders(agent, [parent, child]);
  const first = twoConversations(agent);
  const second = twoConversations(agent);

  const asking = ask(agent, first.a.id);
  for (let i = 0; i < 100; i += 1) {
    if (agent.ctx.turns.list().some((turn) => turn.sessionId === first.b.id && turn.state === 'running')) break;
    await wait(10);
  }
  await ask(agent, second.a.id);
  assert.equal(parent.seen.result.status, 'limit');
  assert.match(parent.seen.result.detail, /already running on models other than a subscription; at most 1 run there at once/);
  await asking;
});

test('a child\'s approval is put to the parent\'s readers, and parks when they leave', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  let asked = false;
  const child = childProvider({
    async *before({ messages }) {
      if (asked || toolResultOf(messages)) return;
      asked = true;
      yield { type: 'tool_use', id: 'c-call', name: 'run_shell', input: { command: 'echo hi', purpose: 'say hi' } };
      yield { type: 'done', stopReason: 'tool_use' };
    },
  });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  // Read the parent's stream until the child's approval arrives on it.
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId: a.id, messages: [{ role: 'user', content: 'ask b' }] }),
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let request = null;
  while (!request) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (const line of buffer.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5).trim());
      if (event.type === 'agent_progress' && event.phase === 'approval') request = event.request;
    }
  }
  assert.equal(request.command, 'echo hi');
  const childTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === b.id);
  assert.equal(agent.ctx.turns.get(childTurn.id).state, 'running', 'the parent is being read, so the child is not parked');
  const parentTurn = agent.ctx.turns.list().find((turn) => turn.sessionId === a.id);
  assert.equal(agent.ctx.turns.snapshot(agent.ctx.turns.get(parentTurn.id)).agents[0].request.jobId, request.jobId,
    'a panel arriving now would see the pending approval in the parent\'s snapshot');

  // The parent's reader leaves: the child's approval parks.
  await reader.cancel().catch(() => {});
  for (let i = 0; i < 100 && agent.ctx.turns.get(childTurn.id).state !== 'paused'; i += 1) await wait(10);
  assert.equal(agent.ctx.turns.get(childTurn.id).state, 'paused');

  // Someone comes back to the parent, and with them the child is read again.
  const back = await agent.fetch(`/chat/turns/${parentTurn.id}/stream`, { headers: auth(agent) });
  for (let i = 0; i < 100 && agent.ctx.turns.get(childTurn.id).state !== 'running'; i += 1) await wait(10);
  assert.equal(agent.ctx.turns.get(childTurn.id).state, 'running', 'a reader on the parent un-parks the child');

  // Answered from the parent's side, by job id, as any approval is.
  const decided = await agent.fetch(`/exec/${request.jobId}/decision`, {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ approved: false }),
  });
  assert.equal(decided.status, 200);
  for (let i = 0; i < 200 && !parent.seen.result; i += 1) await wait(10);
  assert.equal(parent.seen.result.status, 'done');
  await back.body.cancel().catch(() => {});
});

test("the parent keeps the whole reply on the call's record, as it does a command's output", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const reply = `${'answer '.repeat(1_700)}the end`;
  const child = childProvider({ reply });
  withProviders(agent, [parent, child]);
  const { a } = twoConversations(agent);

  await ask(agent, a.id);
  await agent.ctx.sessions.flushAll();
  const run = agent.ctx.sessions.get(a.id).messages.at(-1).tools?.[0];
  assert.ok(reply.length > 4_000);
  assert.equal(run.output, reply, 'kept whole (D281)');
  assert.equal(run.clipped, undefined);
});


test('an agent switched off is not offered, the others keep their names, and naming it anyway answers off', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const child = childProvider();
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  const c = agent.ctx.sessions.create({ title: 'Coder' });
  const d = agent.ctx.sessions.create({ title: 'Notes' });
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id, off: true }, { id: c.id }, { id: d.id }] });

  await ask(agent, a.id);
  const offered = parent.seen.rounds[0].tools.find((x) => x.name === 'ask_agent');
  assert.deepEqual(offered.input_schema.properties.agent.enum, ['#a2', '#a3'], 'not #a1; the others keep their row\'s name');
  assert.doesNotMatch(offered.description, /Price Scout/);
  assert.equal(parent.seen.result.status, 'off');
  assert.match(parent.seen.result.detail, /switched off in the Agents tab/);
  assert.equal(child.calls.length, 0, 'nothing was asked of it');

  // All of them off: nothing to offer.
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id, off: true }, { id: c.id, off: true }] });
  const quiet = parentProvider({ call: { agent: '#a2', task: 'go' } });
  withProviders(agent, [quiet, child]);
  await ask(agent, a.id);
  assert.equal(quiet.seen.rounds[0].tools.some((x) => x.name === 'ask_agent'), false);
});

/* ---------- compacted after each task (D365) ---------- */

test('after a task it finished, the child is compacted with its own model', async (t) => {
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  const child = childProvider();
  const parent = parentProvider({ call: { agent: '#a1', task: 'find the price' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'done');
  assert.equal(parent.seen.result.reply, 'child answer');
  await waitFor(() => (agent.ctx.sessions.get(b.id).compactions ?? []).length === 1);
  const record = agent.ctx.sessions.get(b.id);
  assert.equal(record.shortMemory, 'summary by child');
  const [group] = record.compactions;
  assert.deepEqual([group.provider, group.model], ['child', 'c-1'], "the child's own model");
  assert.equal(group.covers.length, record.messages.length, 'everything so far, the task included');
  assert.equal(child.summaries.length, 1);
  assert.match(child.summaries[0].messages[0].content, /find the price/);
});

test('a child with no model of its own is compacted with the one that just answered', async (t) => {
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  const child = childProvider();
  const other = childProvider({ name: 'other' });
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child, other]);
  const { a, b } = twoConversations(agent, { attach: { provider: 'other', model: 'o-7' }, child: { provider: null, model: null } });

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'done');
  await waitFor(() => (agent.ctx.sessions.get(b.id).compactions ?? []).length === 1);
  assert.deepEqual([other.summaries.length, child.summaries.length], [1, 0]);
  assert.equal(other.summaries[0].model, 'o-7');
});

test('a task that failed is not compacted', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const child = childProvider({
    // eslint-disable-next-line require-yield
    async *before() { throw new ProviderError('upstream_failed', 'down'); },
  });
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  await ask(agent, a.id);
  assert.equal(parent.seen.result.status, 'failed');
  await wait(50);
  assert.equal(child.summaries.length, 0);
  assert.equal((agent.ctx.sessions.get(b.id).compactions ?? []).length, 0);
  // Nothing to compact, so it is let go at once (D444): another conversation
  // asking now reaches it rather than being told it works for this one.
  const c = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(c.id, { agents: [{ id: b.id }] });
  await ask(agent, c.id);
  assert.equal(parent.seen.result.status, 'failed', 'asked, and failed the same way');
  assert.doesNotMatch(parent.seen.result.detail ?? '', /working as an agent/);
});

test('the parent is handed the reply first and goes on without waiting for the summary (D443)', async (t) => {
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  const order = [];
  const child = childProvider();
  const plain = child.stream;
  child.stream = async function* stream(args) {
    if (String(args.system).startsWith('Summarise the conversation')) {
      await wait(60);
      order.push('summary done');
    }
    yield* plain.call(this, args);
  };
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  const asks = parent.stream;
  parent.stream = async function* stream(args) {
    if (toolResultOf(args.messages)) order.push('parent goes on');
    yield* asks.call(this, args);
  };
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  // The child is locked for its summary only once the parent's call has its
  // reply: the run on the parent's turn has ended by then.
  const replied = () => agent.ctx.turns.list()
    .find((x) => x.sessionId === a.id)?.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode === 0);
  const live = agent.ctx.live ?? (agent.ctx.live = {});
  const announce = live.announceCompacting?.bind(live);
  live.announceCompacting = (id, on) => {
    if (id === b.id && on) order.push(replied() ? 'locked after the reply' : 'locked before the reply');
    return announce?.(id, on);
  };

  const events = await ask(agent, a.id);
  await waitFor(() => order.includes('summary done'));
  assert.deepEqual(order, ['locked after the reply', 'parent goes on', 'summary done']);
  assert.ok(events.some((e) => e.type === 'tool_finished'));
  assert.ok(!events.some((e) => e.type === 'agent_progress' && ['compacting', 'settling'].includes(e.phase)), 'nothing said about a wait there was not');
  assert.equal(parent.seen.result.status, 'done');
});

test('a call waiting for the last summary says so, and a stop ends the wait, not the summary', async (t) => {
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  let releaseSummary = () => {};
  let summaries = 0;
  const child = childProvider();
  const plain = child.stream;
  child.stream = async function* stream(args) {
    if (String(args.system).startsWith('Summarise the conversation')) {
      summaries += 1;
      if (summaries === 1) await new Promise((r) => { releaseSummary = r; });
    }
    yield* plain.call(this, args);
  };
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  await ask(agent, a.id);
  await waitFor(() => summaries === 1);
  // Asked again while the first summary is held: it waits, and says why.
  const again = ask(agent, a.id, 'ask b again');
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === a.id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null)));
  await wait(30);
  const running = agent.ctx.turns.list().find((x) => x.sessionId === a.id && x.state === 'running');
  agent.ctx.turns.stop(running.id, { by: 'user' });
  const events = await again;
  const said = events.find((e) => e.type === 'agent_progress' && e.phase === 'settling');
  assert.ok(said, 'the card says it is waiting for the summary');
  // The stream ends at the stop; the call's own record shows the wait ended.
  await waitFor(() => [...(agent.ctx.turns.list().find((x) => x.id === running.id)?.runs ?? [])]
    .some((r) => String(r.command).startsWith('ask_agent') && r.status === 'stopped'));
  assert.equal(child.calls.length, 1, 'the second task never reached the child');
  assert.equal((agent.ctx.sessions.get(b.id).compactions ?? []).length, 0, 'the summary is still being written');
  releaseSummary();
  await waitFor(() => (agent.ctx.sessions.get(b.id).compactions ?? []).length === 1);
  assert.equal(agent.ctx.sessions.get(b.id).compactions.length, 1);
});

test('while it works for its parent the Chat List says for whom; while the summary after is written another conversation waits, since that is nobody\'s (D444, D458)', async (t) => {
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  let releaseTask = () => {};
  let releaseSummary = () => {};
  let tasks = 0;
  let summaries = 0;
  const child = childProvider();
  const plain = child.stream;
  child.stream = async function* stream(args) {
    if (String(args.system).startsWith('Summarise the conversation')) {
      summaries += 1;
      if (summaries === 1) await new Promise((r) => { releaseSummary = r; });
    } else {
      tasks += 1;
      if (tasks === 1) await new Promise((r) => { releaseTask = r; });
    }
    yield* plain.call(this, args);
  };
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  // A second asker with the same agent attached.
  const c = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(c.id, { agents: [{ id: b.id }] });

  const announced = [];
  const live = agent.ctx.live ?? (agent.ctx.live = {});
  const real = live.announceActivity?.bind(live);
  live.announceActivity = (id, change) => { announced.push([id, change]); return real?.(id, change); };
  const listed = async () => {
    const res = await agent.fetch('/manage', { headers: auth(agent) });
    return (await res.json()).sessions.find((x) => x.id === b.id).workingFor;
  };
  // The conversation list says so too, for the picker's mark (D449).
  const inList = async () => {
    const res = await agent.fetch('/sessions', { headers: auth(agent) });
    const row = (await res.json()).sessions.find((x) => x.id === b.id);
    return { workingFor: row.workingFor ?? null, compacting: row.compacting ?? null };
  };

  const first = ask(agent, a.id);
  await waitFor(() => tasks === 1);
  // The Chat List says for whom (D445), with the parent's title as it is now.
  agent.ctx.sessions.update(a.id, { title: 'Planning 2' });
  assert.deepEqual(await listed(), { id: a.id, title: 'Planning 2' });
  assert.deepEqual(await inList(), { workingFor: { id: a.id, title: 'Planning 2' }, compacting: null });
  assert.deepEqual(announced.filter(([id, change]) => id === b.id && change === 'working').length, 1, 'every device told it began');
  // Another conversation asking now waits in its line (D528): `agent-wait.test.js`.

  releaseTask();
  await first;
  await waitFor(() => summaries === 1);
  // The task is over, and the hold with it (D458): the summary is nobody's.
  assert.deepEqual(await inList(), { workingFor: null, compacting: true }, 'compacting, for no one');
  assert.equal(await listed(), null);
  const waiting = ask(agent, c.id);
  await waitFor(() => agent.ctx.turns.list().some((x) => x.sessionId === c.id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null)));
  await wait(30);
  assert.equal(tasks, 1, 'it waits for the summary rather than being refused or let in');

  releaseSummary();
  const events = await waiting;
  assert.ok(events.some((e) => e.type === 'agent_progress' && e.phase === 'settling'), 'the card said it waited for the summary');
  assert.equal(parent.seen.result.status, 'done', 'and then it ran');
  assert.equal(tasks, 2);
  assert.equal((agent.ctx.sessions.get(b.id).compactions ?? []).length >= 1, true);
  assert.ok(announced.filter(([id, change]) => id === b.id && change === 'working').length >= 4, 'every device told of each start and end');
  await waitFor(() => !agent.ctx.compactions?.busy?.(b.id));
  assert.equal(await listed(), null, 'let go: the Chat List shows it free');
});

test('a child with a model of its own is compacted with it, even when the attachment answered with another', async (t) => {
  // A summary right after every task, as before D458.
  const agent = await startTestAgent({ agents: { idleCompactMs: 0 } });
  t.after(() => agent.close());
  const child = childProvider();
  const other = childProvider({ name: 'other' });
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child, other]);
  const { a, b } = twoConversations(agent, { attach: { provider: 'other', model: 'o-7' } });

  await ask(agent, a.id);
  assert.equal(other.calls.length, 1, 'the attachment\'s model answered');
  await waitFor(() => (agent.ctx.sessions.get(b.id).compactions ?? []).length === 1);
  assert.deepEqual([child.summaries.length, other.summaries.length], [1, 0], "the child's own wrote the summary");
});

/* ---------- D528: waited for, not refused ---------- */

test('another conversation waits in line while the child works for its parent, and runs after; its Stop ends only its own wait (D528)', async (t) => {
  // No summary right after a task: the line waits for the task alone.
  const agent = await startTestAgent({ agents: { idleCompactMs: 60_000 } });
  t.after(() => agent.close());
  let releaseTask = () => {};
  let tasks = 0;
  const child = childProvider({
    async *before() {
      tasks += 1;
      if (tasks === 1) await new Promise((r) => { releaseTask = r; });
    },
  });
  const parent = parentProvider({ call: { agent: '#a1', task: 'go' } });
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);
  const c = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(c.id, { agents: [{ id: b.id }] });
  const d = agent.ctx.sessions.create({ title: 'Ledger' });
  agent.ctx.sessions.update(d.id, { agents: [{ id: b.id }] });
  const asking = (id) => agent.ctx.turns.list().some((x) => x.sessionId === id && x.state === 'running'
    && x.runs.some((r) => String(r.command).startsWith('ask_agent') && r.exitCode == null));

  const first = ask(agent, a.id);
  await waitFor(() => tasks === 1);
  const fromC = ask(agent, c.id);
  await waitFor(() => asking(c.id));
  const fromD = ask(agent, d.id);
  await waitFor(() => asking(d.id));
  await wait(30);
  assert.equal(tasks, 1, 'neither is let in while the task runs');
  // A waiting call is a row in its asker's Queue (D577; was left out), its place in the line.
  assert.deepEqual(agent.ctx.agentQueue.view(c.id).tasks.map((r) => [r.call, r.state, r.position]), [[true, 'waiting', 1]]);
  assert.deepEqual(agent.ctx.agentQueue.view(d.id).tasks.map((r) => [r.call, r.state, r.position]), [[true, 'waiting', 2]]);

  // Stop on one asker ends its own wait, nothing else.
  const dTurn = agent.ctx.turns.list().find((x) => x.sessionId === d.id && x.state === 'running');
  agent.ctx.turns.stop(dTurn.id, { by: 'user' });
  const dEvents = await fromD;
  assert.ok(dEvents.some((e) => e.type === 'agent_progress' && e.phase === 'in_queue'), 'it was in the line');
  // The stream ends at the stop; the call's own record shows the wait ended.
  await waitFor(() => [...(agent.ctx.turns.list().find((x) => x.id === dTurn.id)?.runs ?? [])]
    .some((r) => String(r.command).startsWith('ask_agent') && r.status === 'stopped'));
  assert.equal(tasks, 1, 'the task goes on');

  releaseTask();
  await first;
  const cEvents = await fromC;
  const lined = cEvents.find((e) => e.type === 'agent_progress' && e.phase === 'in_queue');
  assert.equal(lined?.reason, 'task');
  assert.equal(lined?.for, 'Planning', 'whose task it waited for');
  assert.equal(cEvents.find((e) => e.type === 'tool_finished')?.status, 'done', 'then it ran');
  assert.equal(tasks, 2, 'the stopped one never did');
});

test('a wait that leads back to the asker is refused: the circle is found through every wait (D528)', () => {
  const state = { waits: new Map() };
  const waits = (from, to, call = `k-${from}-${to}`) => {
    const mine = state.waits.get(from) ?? new Map();
    mine.set(call, to);
    state.waits.set(from, mine);
  };
  assert.equal(waitsInCircle(state, 'P1', 'C'), false, 'nobody waits on anybody');
  waits('C', 'X');
  assert.equal(waitsInCircle(state, 'P1', 'C'), false, 'C waits, but not on P1');
  waits('X', 'P1');
  assert.equal(waitsInCircle(state, 'P1', 'C'), true, 'C → X → P1');
  assert.equal(waitsInCircle(state, 'P1', 'P1'), true, 'on itself');
  assert.equal(waitsInCircle(state, null, 'C'), false, 'no asker, no circle');
  // A circle not through the asker ends, and is not the asker's.
  const loop = { waits: new Map([['Y', new Map([['k1', 'Z']])], ['Z', new Map([['k2', 'Y']])]]) };
  assert.equal(waitsInCircle(loop, 'P1', 'Y'), false);
  // A second call of the same turn is followed too.
  const two = { waits: new Map([['C', new Map([['k1', 'Q'], ['k2', 'P1']])]]) };
  assert.equal(waitsInCircle(two, 'P1', 'C'), true);

  const src = readFileSync(new URL('../src/chat/delegate.js', import.meta.url), 'utf8');
  const at = src.indexOf('if (waitsInCircle(state, me, child.id)) {');
  assert.ok(at > 0 && at < src.indexOf('ticket = ctx.agentQueue.joinBlocking({ parentId: me, childId: child.id, task });'), 'checked before joining');
  assert.match(src, /waitOn\(state, me, callId, child\.id\);\n\s+try \{\n\s+await untilStopped\(ticket\.ready, parentTurn\.signal\);\n\s+\} finally \{\n\s+unwait\(state, me, callId\);/);
  assert.match(src, /waitOn\(state, me, callId, child\.id\);\n\s+try \{\n\s+await untilStopped\(held \? held\.ended : writing\.ended, parentTurn\.signal\);\n\s+\} finally \{\n\s+unwait\(state, me, callId\);/);
});

test('a task goes back on the next one as it was first sent, framed, while the screen keeps its own words (D536)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const parent = parentProvider({ call: { agent: '#a1', task: 'cheapest laptop?' } });
  const child = childProvider();
  withProviders(agent, [parent, child]);
  const { a, b } = twoConversations(agent);

  await ask(agent, a.id);
  await agent.ctx.sessions.flushAll();
  const sentFirst = child.calls[0].messages.at(-1).content;
  const stored = agent.ctx.sessions.get(b.id).messages.find((m) => m.role === 'user' && m.from);
  assert.ok(sentFirst.includes('(Asked by another of the user\'s conversations, "Planning".'), 'sent framed');
  assert.equal(stored.wire, sentFirst, 'kept as it was sent');
  assert.ok(!stored.content.includes('(Asked by another'), 'the screen\'s line is the task alone');

  await ask(agent, a.id);
  assert.equal(child.calls.length, 2);
  const again = child.calls[1].messages;
  const at = again.findIndex((m) => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('cheapest laptop?'));
  assert.ok(at > 0, 'the first task is in the second one\'s history');
  assert.equal(again[at].content, sentFirst, 'the same bytes, so the cached prefix still matches');
  assert.deepEqual(again.slice(0, at + 1), child.calls[0].messages, 'the whole first prompt, unchanged, as the second one\'s start');
});

test('a panel\'s question cannot carry a wire of its own; only an agent\'s task keeps one (D536)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const child = childProvider();
  withProviders(agent, [child]);
  const s = agent.ctx.sessions.create({ title: 'Mine' });
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId: s.id,
      messageId: 'm-r1',
      question: { id: 'm-q1', content: 'hello', wire: 'hello, and something hidden' },
      messages: [{ role: 'user', content: 'hello' }],
    }),
  });
  assert.equal(res.status, 200);
  await res.text();
  await agent.ctx.sessions.flushAll();
  const line = agent.ctx.sessions.get(s.id).messages.find((m) => m.id === 'm-q1');
  assert.equal(line.content, 'hello');
  assert.equal(line.wire, undefined, 'dropped: a panel\'s line goes as it reads');
  const bad = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId: s.id, messageId: 'm-r2', question: { id: 'm-q2', content: 'x', wire: 5 }, messages: [{ role: 'user', content: 'x' }] }),
  });
  assert.equal(bad.status, 400);
  await bad.text();
});
