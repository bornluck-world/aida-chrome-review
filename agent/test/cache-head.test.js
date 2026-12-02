import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { wireMessages, insertUpdate, RECORD_OPEN, RECORD_CLOSE } from '../src/chat/wire.js';
import { UPDATE_OPEN } from '../src/chat/head.js';

/**
 * The cached head (D462): from one reset to the next, every request is the
 * one before it with something added at the end.
 *
 * A reset is a compaction, a tick (the tools offered, the skills, an agent
 * attached or removed) or another model. Memory, the instruction, the
 * schedule, the time — what used to sit in the system text or the tools'
 * descriptions and moved every turn — reach the model as an update in front of
 * the next question, kept on that line.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

/** A model that answers each turn in one round and keeps what every call carried, as sent. */
function recorder() {
  const calls = [];
  return {
    calls,
    name: 'p',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system, tools }) {
      calls.push(JSON.parse(JSON.stringify({ system, tools: tools ?? [], messages })));
      yield { type: 'text', text: `answer ${calls.length}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

async function setup(t) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const model = recorder();
  agent.ctx.providers = {
    size: 1,
    default: model,
    resolve: (name) => {
      if (name && name !== model.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return model;
    },
    list: () => [{ name: model.name, type: model.type, model: model.model, ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create({ title: 'Head' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });
  let n = 0;
  /** One turn, sent the way the panel sends it: the stored lines, then the question. */
  const ask = async (text, { system = 'You help.' } = {}) => {
    n += 1;
    const question = { id: `m-q${n}`, role: 'user', content: text };
    const session = agent.ctx.sessions.get(s.id);
    const messages = wireMessages({ ...session, messages: [...session.messages, question] });
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ sessionId: s.id, messageId: `m-r${n}`, system, question: { id: question.id, content: text }, messages }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
    await agent.ctx.sessions.flush(s.id);
    return events;
  };
  return { agent, model, id: s.id, ask };
}

/** Request `b` is request `a` with something added at its end. */
function grows(a, b, label) {
  assert.equal(JSON.stringify(b.tools), JSON.stringify(a.tools), `${label}: the same tools, byte for byte`);
  assert.equal(b.system, a.system, `${label}: the same system text`);
  assert.ok(b.messages.length > a.messages.length, `${label}: more lines`);
  for (const [i, line] of a.messages.entries()) {
    assert.deepEqual(b.messages[i], line, `${label}: line ${i} sent again as it was`);
  }
}

test('memory, the instruction, the schedule and the time change, and every request only grows', async (t) => {
  const { agent, model, id, ask } = await setup(t);

  const first = await ask('hello');
  // No clock anywhere (D465): not in the system text, not on the line. The
  // first line of a run has nothing to be told, and is marked as told.
  assert.doesNotMatch(JSON.stringify(model.calls[0]), /Local time now/);
  const update = first.find((e) => e.type === 'update');
  assert.equal(update.messageId, 'm-q1');
  assert.equal(update.text, '');
  assert.equal(agent.ctx.sessions.get(id).messages.find((m) => m.id === 'm-q1').update, '', 'kept on the line, empty');
  assert.equal(model.calls[0].messages.at(-1).content, 'hello', 'the words alone');

  // What used to change the system text or the tools between two turns.
  agent.ctx.sessions.addLong({ text: 'The user keeps photos in D:/pics.' });
  agent.ctx.scheduler.add({ sessionId: id, text: 'check the inbox', when: 'at', at: Date.now() + 3_600_000 });
  await ask('second', { system: 'You help, briefly.' });
  grows(model.calls[0], model.calls[1], 'after a memory, a task and an instruction');

  const told = model.calls[1].messages.at(-1).content;
  assert.match(told, /Now — memory:[\s\S]*D:\/pics/);
  assert.match(told, /Now — instruction:\nYou help, briefly\./);
  assert.match(told, /Now — the schedule_task tool[\s\S]*check the inbox/);
  assert.match(told, /second$/);

  // Nothing new: the update is the time alone, and the request still grows.
  await ask('third', { system: 'You help, briefly.' });
  grows(model.calls[1], model.calls[2], 'with nothing changed');
  assert.doesNotMatch(model.calls[2].messages.at(-1).content, /Now — /, 'each change is told once');
});

test('a tick and a compaction start a new head; the next turn grows from it', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  await ask('one');
  await ask('two');
  grows(model.calls[0], model.calls[1], 'before the tick');

  // A tick: scheduling switched off takes its tools away.
  agent.ctx.sessions.update(id, { autoTasks: false });
  await ask('three');
  assert.notEqual(JSON.stringify(model.calls[2].tools), JSON.stringify(model.calls[1].tools), 'a tick resets the tools');
  await ask('four');
  grows(model.calls[2], model.calls[3], 'after the tick');

  // A compaction: the first lines are covered by a summary.
  const covered = agent.ctx.sessions.get(id).messages.slice(0, 4).map((m) => m.id);
  agent.ctx.sessions.update(id, { shortMemory: 'They said one to four.', compactions: [{ id: 'g-1', covers: covered, summary: 'They said one to four.' }] });
  await ask('five');
  assert.notEqual(model.calls[4].system, model.calls[3].system, 'a compaction resets the system text');
  assert.match(model.calls[4].system, /They said one to four\./);
  await ask('six');
  grows(model.calls[4], model.calls[5], 'after the compaction');
});

test('a retry sends the update its question was first sent with', async (t) => {
  const { agent, model, id } = await setup(t);
  const send = async (system) => {
    const session = agent.ctx.sessions.get(id);
    const asked = session.messages.find((m) => m.id === 'm-x');
    const question = asked ?? { id: 'm-x', role: 'user', content: 'again' };
    const messages = wireMessages({ ...session, messages: [...session.messages.filter((m) => m.role === 'user' && m.id !== 'm-x'), question] });
    await (await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ sessionId: id, messageId: 'm-y', system, question: { id: 'm-x', content: 'again' }, messages }),
    })).text();
  };
  await send('A');
  agent.ctx.sessions.addLong({ text: 'Something new.' });
  await send('B');
  const [a, b] = model.calls.map((c) => c.messages.at(-1).content);
  assert.equal(b, a, 'the same line, update and all');
  assert.doesNotMatch(b, /Something new/);
});

test('the update goes after the records leading a line and before its words, as a stored one is sent', () => {
  const update = `${UPDATE_OPEN}\n\nLocal time now: x\n[/update]`;
  // Built before the update was known, then given it…
  const built = wireMessages({ messages: [
    { id: 'a', role: 'assistant', content: 'ok', tools: [{ command: 'ls', status: 'Exit 0' }] },
    { id: 'q', role: 'user', content: 'next' },
  ] }).at(-1).content;
  assert.ok(built.startsWith(RECORD_OPEN) && built.includes(RECORD_CLOSE));
  // …is the line the next turn sends with it stored.
  const stored = wireMessages({ messages: [
    { id: 'a', role: 'assistant', content: 'ok', tools: [{ command: 'ls', status: 'Exit 0' }] },
    { id: 'q', role: 'user', content: 'next', update },
  ] }).at(-1).content;
  assert.equal(insertUpdate(built, update), stored);
  assert.equal(insertUpdate('just words', update), `${update}\n\njust words`);
  const picture = [{ type: 'image', mediaType: 'image/png', data: 'AA' }];
  assert.deepEqual(insertUpdate(picture, update), [{ type: 'text', text: update }, ...picture]);
  assert.deepEqual(
    wireMessages({ messages: [{ id: 'q', role: 'user', content: picture, update }] }).at(-1).content,
    insertUpdate(picture, update),
  );
});

test('the store keeps a line\'s update and the head; a panel can write neither away', async (t) => {
  const { agent, id, ask } = await setup(t);
  await ask('hello');
  agent.ctx.sessions.addLong({ text: 'Something to tell.' });
  await ask('two');
  const before = agent.ctx.sessions.get(id);
  const kept = before.messages.find((m) => m.id === 'm-q2').update;
  assert.match(kept, /Something to tell/);
  // A panel saving the line as it drew it, without the update.
  const lines = before.messages.map(({ update: _u, ...m }) => m);
  const res = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: lines }) });
  assert.equal(res.status, 200);
  assert.equal(agent.ctx.sessions.get(id).messages.find((m) => m.id === 'm-q2').update, kept);
  // The head is the agent's: never written by a save, never sent to a panel.
  const forged = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ head: { key: 'x' } }) });
  assert.equal(forged.status, 400);
  const read = await (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();
  assert.equal(read.head, undefined);
  assert.equal(read.messages.find((m) => m.id === 'm-q2').update, kept, 'the update is the panel\'s to send');
  const bad = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [{ id: 'm-z', role: 'assistant', content: 'x', update: 'no' }] }) });
  assert.equal(bad.status, 400, 'an update only on a user line');
});

test('the panel keeps a line\'s update: from the turn, on reopen, and shows the next one in Overview', async () => {
  const { readFileSync } = await import('node:fs');
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /case 'update': \{\n\s+const asked = messages\.find\(\(m\) => m\.id === event\.messageId && m\.role === 'user'\);/);
  assert.match(panelJs, /\.\.\.\(m\.role === 'user' && typeof m\.update === 'string' && m\.update \? \{ update: m\.update \} : \{\}\),/, 'kept on load');
  assert.match(panelJs, /const lead = \[\.\.\.pending, \.\.\.\(typeof m\.update === 'string' && m\.update && !stale \? \[m\.update\] : \[\]\)\];/, 'sent after the records');
  assert.match(panelJs, /if \(lastPreview\.update\) blocks\.push\(\['update · in front of your next message', lastPreview\.update\]\);/);
});

test('a turn that ran a tool is sent back as its rounds: the next turn grows from its last call (D463)', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  // The first turn makes one call and then answers, as Claude does: each
  // round's blocks on its `done`.
  const calls = model.calls;
  let n = 0;
  model.stream = async function* ({ messages, system, tools }) {
    calls.push(JSON.parse(JSON.stringify({ system, tools: tools ?? [], messages })));
    n += 1;
    if (n === 1) {
      const blocks = [
        { type: 'thinking', thinking: 'check memory', signature: 'sig-1' },
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} },
      ];
      yield { type: 'text', text: 'Looking.' };
      yield { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} };
      yield { type: 'done', stopReason: 'tool_use', content: blocks };
      return;
    }
    yield { type: 'text', text: `answer ${n}` };
    yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text: `answer ${n}` }] };
  };
  const first = await ask('what do you remember?');
  const done = first.find((e) => e.type === 'done');
  assert.equal(done.sent.length, 3, 'the call, its result, the answer');
  assert.deepEqual(done.sent[0].content[0], { type: 'thinking', thinking: 'check memory', signature: 'sig-1' });
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.sent, done.sent, 'kept with the reply');

  const second = await ask('and now?');
  assert.equal(second.find((e) => e.type === 'error')?.message, undefined, 'the next turn is accepted');
  // calls[1] is the first turn's last call; calls[2] the next turn's first.
  grows(calls[1], calls[2], 'the next turn after a tool round');
  assert.equal(calls[2].messages.length, calls[1].messages.length + 2, 'its answer, then the question');

  // A panel saving the reply without its rounds does not take them away.
  const lines = agent.ctx.sessions.get(id).messages.map(({ sent: _s, ...m }) => m);
  const res = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: lines }) });
  assert.equal(res.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(id).messages.find((m) => m.id === reply.id).sent, done.sent);
});

test('sentOf closes a call the turn stopped before answering, and leaves pictures out', async () => {
  const { sentOf, STOPPED_RESULT, PICTURES_NOT_AGAIN } = await import('../src/chat/wire.js');
  const sent = sentOf([
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'show_files', input: {} }, { type: 'tool_use', id: 'b', name: 'run_shell', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'shown', images: [{ mediaType: 'image/png', data: 'AAAA' }] }] },
  ], null, 'Stopped there.');
  assert.deepEqual(sent[1].content, [
    { type: 'tool_result', tool_use_id: 'a', content: `shown\n\n${PICTURES_NOT_AGAIN}` },
    { type: 'tool_result', tool_use_id: 'b', content: STOPPED_RESULT, is_error: true },
  ]);
  assert.deepEqual(sent[2], { role: 'assistant', content: [{ type: 'text', text: 'Stopped there.' }] });
  assert.equal(sentOf([], null, 'x'), null, 'a turn with no tool round keeps nothing');
});

test('a round an adapter gave no blocks for keeps nothing: the reply goes back as its words (D463)', async () => {
  const { sentOf } = await import('../src/chat/wire.js');
  assert.equal(sentOf([
    { role: 'assistant', content: [] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'x' }] },
  ], null, 'done'), null);
});

test('the panel keeps a reply\'s rounds: from its done, saved with it, on reopen, and sends them back (D463)', async () => {
  const { readFileSync } = await import('node:fs');
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /if \(Array\.isArray\(event\.sent\)\) turnSent = event\.sent;/);
  assert.match(panelJs, /\.\.\.\(turnSent \? \{ sent: turnSent \} : \{\}\),/, 'saved with the reply');
  assert.match(panelJs, /\.\.\.\(m\.role === 'assistant' && Array\.isArray\(m\.sent\) && m\.sent\.length \? \{ sent: m\.sent \} : \{\}\),/, 'kept on load');
  assert.match(panelJs, /function forWire\(list, \{ thinking = false, binding = wireBinding\(\), ends = null, owners = null, applied = [^}]*\} = \{\}\)/, 'to the conversation\'s own model');
});

test('the rung is held as the run started it until a compaction (D464)', async (t) => {
  const { agent, model, id } = await setup(t);
  const efforts = [];
  const stream = model.stream;
  model.stream = async function* (args) {
    efforts.push(args.effort ?? null);
    yield* stream.call(model, args);
  };
  let n = 0;
  const send = async (effort) => {
    n += 1;
    const session = agent.ctx.sessions.get(id);
    const question = { id: `m-e${n}`, role: 'user', content: `q${n}` };
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ sessionId: id, messageId: `m-f${n}`, effort, question: { id: question.id, content: question.content }, messages: wireMessages({ ...session, messages: [...session.messages, question] }) }),
    });
    await res.text();
    await agent.ctx.sessions.flush(id);
  };
  await send('low');
  await send('high');
  assert.deepEqual(efforts, ['low', 'low'], 'held at the rung the run started on');
  // The panel is told, and Overview says so.
  const read = await (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();
  assert.equal(read.cacheRun.effort, 'low');
  assert.equal(read.cacheRun.turns, 2);
  const preview = await (await agent.fetch('/chat/preview', { method: 'POST', headers: auth(agent), body: JSON.stringify({ provider: 'p', sessionId: id }) })).json();
  assert.equal(preview.cacheRun.effort, 'low');
  // A compaction starts a new run, on the rung now chosen.
  const covered = agent.ctx.sessions.get(id).messages.map((m) => m.id);
  agent.ctx.sessions.update(id, { shortMemory: 'Earlier.', compactions: [{ id: 'g-1', covers: covered, summary: 'Earlier.' }] });
  await send('high');
  assert.equal(efforts.at(-1), 'high');
});

test('a collapsed run is described on the wire from the next compaction on (D464)', () => {
  const reply = { id: 'm-2', role: 'assistant', content: 'built', tools: [{ id: 'r1', jobId: 'j1', command: 'npm run build', status: 'Exit 0', output: 'lots of output', compactId: 'g-run' }] };
  const lines = [{ id: 'm-1', role: 'user', content: 'build it' }, reply, { id: 'm-3', role: 'user', content: 'ok?' }];
  const described = { id: 'g-run', kind: 'runs', summary: 'Built fine.', runs: ['r1'] };
  // Collapsed after the last compaction: the run goes as it was first sent.
  const before = wireMessages({ messages: lines, compactions: [described] });
  assert.match(before.at(-1).content, /lots of output/);
  assert.doesNotMatch(before.at(-1).content, /Built fine/);
  // Once a compaction follows it, the description stands in for the output.
  const after = wireMessages({ messages: [...lines, { id: 'm-4', role: 'user', content: 'more' }], compactions: [described, { id: 'g-c', covers: ['m-1'], summary: 'x' }] });
  assert.match(JSON.stringify(after), /Built fine/);
});

test('the panel holds the rung while the run lasts and Overview names the run (D464)', async () => {
  const { readFileSync } = await import('node:fs');
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /const held = heldRun\(\);\n\s+const run = held && session\.provider === provider && session\.model === model \? held : null;/);
  // Free since D471: a rung chosen is held until Apply, not refused.
  assert.match(panelJs, /select\.disabled = disabled;/);
  assert.match(panelJs, /cache run: since \$\{new Date\(run\.since\)\.toLocaleString\(\)\}/);
  assert.match(panelJs, /const covering = compactions\.reduce/, 'collapse waits for a compaction in the panel too');
});

test('a full window shrinks only this turn\'s results; earlier turns\' stay as sent (D466)', async () => {
  const { compactHouseTools } = await import('../src/chat/compact-tools.js');
  const big = 'x'.repeat(40_000);
  const earlier = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: big }] };
  const conversation = [
    { role: 'user', content: 'q1' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'old', name: 'run_shell', input: {} }] },
    earlier,
    { role: 'assistant', content: [{ type: 'text', text: 'a1' }] },
    { role: 'user', content: 'q2' },
    ...['n1', 'n2', 'n3'].flatMap((id) => [
      { role: 'assistant', content: [{ type: 'tool_use', id, name: 'run_shell', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: big }] },
    ]),
  ];
  const shrunk = compactHouseTools(conversation, { contextLimit: 30_000, from: 5 });
  assert.ok(shrunk.compacted > 0, 'past half the window, this turn\'s older results shrink');
  assert.equal(earlier.content[0].content, big, 'the earlier turn\'s result is as it was sent');
});

/** Stop the turn running in `sessionId`, from inside a model's stream. */
function stopRunning(agent, sessionId) {
  const running = agent.ctx.turns.list().find((t) => t.sessionId === sessionId && !t.finishedAt);
  assert.ok(running, 'a turn is running');
  agent.ctx.turns.stop(running.id);
}

test('a turn you stop keeps the rounds that finished, as sent, and the next turn grows from them (D537)', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  const calls = model.calls;
  let n = 0;
  model.stream = async function* ({ messages, system, tools, signal }) {
    calls.push(JSON.parse(JSON.stringify({ system, tools: tools ?? [], messages })));
    n += 1;
    if (n === 1) {
      yield { type: 'text', text: 'Looking.' };
      yield { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} };
      yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} }] };
      return;
    }
    if (n === 2) {
      // The second round: some words, then Stop.
      yield { type: 'text', text: 'Half an ans' };
      stopRunning(agent, id);
      await new Promise((r) => (signal?.aborted ? r() : signal?.addEventListener('abort', r, { once: true })));
      return;
    }
    yield { type: 'text', text: `answer ${n}` };
    yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text: `answer ${n}` }] };
  };
  const first = await ask('what do you remember?');
  assert.equal(first.find((e) => e.type === 'done'), undefined, 'stopped: no last done');
  const kept = first.find((e) => e.type === 'kept');
  assert.ok(kept, 'the rounds are said on the stream');
  assert.equal(kept.sent.length, 3, 'the call, its result, the words since');
  assert.deepEqual(kept.sent[0], { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} }] });
  assert.equal(kept.sent[1].content[0].tool_use_id, 'tu-1');
  assert.deepEqual(kept.sent[2], { role: 'assistant', content: [{ type: 'text', text: 'Half an ans' }] });
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.sent, kept.sent, 'kept with the reply');

  const second = await ask('and now?');
  assert.equal(second.find((e) => e.type === 'error')?.message, undefined);
  const next = calls.at(-1).messages;
  const at = next.findIndex((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use'));
  assert.ok(at > 0, 'the stopped turn goes back as its rounds, not prose');
  assert.deepEqual(next.slice(at, at + 3).map((m) => m.role), ['assistant', 'user', 'assistant']);
});

test('a turn stopped before any round finished keeps nothing; one that ended keeps its done\'s (D537)', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  model.stream = async function* ({ signal }) {
    yield { type: 'text', text: 'Thinking out lou' };
    stopRunning(agent, id);
    await new Promise((r) => (signal?.aborted ? r() : signal?.addEventListener('abort', r, { once: true })));
  };
  const events = await ask('hi');
  assert.equal(events.find((e) => e.type === 'kept'), undefined, 'no round, nothing kept: it goes back as its words');
  assert.equal(agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant')?.sent, undefined);
});

test('an adapter that runs its own rounds hands them over, and a stop keeps the finished ones (D537)', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  model.stream = async function* ({ executeTool, keepRounds, signal }) {
    const items = [];
    keepRounds(() => items.map((x) => x));
    yield { type: 'text', text: 'Checking.' };
    const ran = await executeTool({ name: 'list_memory', input: {} });
    items.push({ role: 'assistant', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'c-1', name: 'list_memory', input: {} }] });
    items.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c-1', content: ran.content }] });
    // The next round's call is cut before it comes back.
    items.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'c-2', name: 'list_memory', input: {} }] });
    yield { type: 'text', text: 'And ' };
    stopRunning(agent, id);
    await new Promise((r) => (signal?.aborted ? r() : signal?.addEventListener('abort', r, { once: true })));
  };
  const events = await ask('remember?');
  const kept = events.find((e) => e.type === 'kept');
  assert.ok(kept);
  assert.deepEqual(kept.sent.map((m) => m.role), ['assistant', 'user', 'assistant'], 'the cut call left out');
  assert.equal(kept.sent[1].content[0].tool_use_id, 'c-1');
  assert.deepEqual(kept.sent[2], { role: 'assistant', content: [{ type: 'text', text: 'And ' }] }, 'the words since the tool ran');
});

test('sentOf leaves out a round cut before any call came back (D537)', async () => {
  const { sentOf } = await import('../src/chat/wire.js');
  const call = { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'run_shell', input: {} }] };
  const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] };
  assert.equal(sentOf([call], null, 'w'), null);
  assert.deepEqual(sentOf([call, result, { role: 'assistant', content: [{ type: 'tool_use', id: 'y', name: 'run_shell', input: {} }] }], null, 'w').map((m) => m.role), ['assistant', 'user', 'assistant']);
});

test('the panel and the scribe take a stopped turn\'s rounds from `kept` (D537)', async () => {
  const { readFileSync } = await import('node:fs');
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /case 'kept':\n[^\n]*\n\s+if \(Array\.isArray\(event\.sent\)\) turnSent = event\.sent;\n\s+break;\n\s+case 'ended': \{/);
});

test('a Stop that lands after the last done leaves the done\'s rounds as they are (D537)', async (t) => {
  const { agent, model, id, ask } = await setup(t);
  let n = 0;
  model.stream = async function* () {
    n += 1;
    if (n === 1) {
      yield { type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} };
      yield { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'tu-1', name: 'list_memory', input: {} }] };
      return;
    }
    yield { type: 'text', text: 'All done.' };
    yield { type: 'done', stopReason: 'end_turn', content: [{ type: 'thinking', thinking: 'sure', signature: 's' }, { type: 'text', text: 'All done.' }] };
    stopRunning(agent, id);
  };
  const events = await ask('remember?');
  const done = events.find((e) => e.type === 'done' && e.sent);
  assert.ok(done);
  assert.equal(events.find((e) => e.type === 'kept'), undefined, 'nothing more to keep');
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.sent, done.sent, 'the done\'s, with its reasoning');
});
