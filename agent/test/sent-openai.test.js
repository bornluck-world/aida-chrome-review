import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { saveSub } from '../src/subs/store.js';
import { wireMessages, sentOf, PICTURES_NOT_AGAIN } from '../src/chat/wire.js';
import {
  roundsFromChat, roundsFromResponses, chatMessagesOf, responsesItemsOf, isRoundLine,
} from '../src/providers/openai-rounds.js';
import { compactOpenAiTools, compactResponsesTools } from '../src/chat/compact-tools.js';

/**
 * Codex and the OpenAI-compatible adapter hand back their rounds (D477).
 *
 * Both run their own tool loops, so the route never saw a round of theirs and
 * kept none: the next turn sent the reply as its words and a record, which
 * matched nothing sent, and the cache was written again from there. Now the
 * next turn's first request is the last request of the turn before, item for
 * item, with the answer and the new question after it.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

function sse(events) {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** The vendor's URL answered from a script; the agent's own requests go through. */
function vendor(t, match, replies) {
  const real = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (!match(String(url))) return real(url, init);
    bodies.push(JSON.parse(init.body));
    return replies[Math.min(bodies.length, replies.length) - 1](bodies.length);
  };
  t.after(() => { globalThis.fetch = real; });
  return bodies;
}

/** A throwaway `.aida` and user home: a Codex sign-in reads the real CLI's credentials too. */
function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-d477-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-d477-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  });
  return home;
}

/** A conversation on `provider`, asked the way the panel asks: the stored lines, then the question. */
async function conversation(t, provider, model) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model, ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create({ title: 'Rounds' });
  agent.ctx.sessions.update(s.id, { provider: provider.name, model, autoTasks: false });
  let n = 0;
  const ask = async (text) => {
    n += 1;
    const question = { id: `m-q${n}`, role: 'user', content: text };
    const session = agent.ctx.sessions.get(s.id);
    const messages = wireMessages({ ...session, messages: [...session.messages, question] });
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ sessionId: s.id, messageId: `m-r${n}`, provider: provider.name, model, system: 'You help.', question: { id: question.id, content: text }, messages }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    const events = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
    const failed = events.find((e) => e.type === 'error');
    assert.equal(failed, undefined, JSON.stringify(failed));
    await agent.ctx.sessions.flush(s.id);
    return events;
  };
  return { agent, id: s.id, ask };
}

/** Request `b` starts with everything request `a` sent, as it was, under `key`. */
function grows(a, b, key, label) {
  assert.equal(JSON.stringify(b.tools), JSON.stringify(a.tools), `${label}: the same tools`);
  assert.ok(b[key].length > a[key].length, `${label}: more`);
  for (const [i, line] of a[key].entries()) assert.deepEqual(b[key][i], line, `${label}: ${key}[${i}] sent again as it was`);
}

/* ---------- OpenAI-compatible ---------- */

const chunk = (delta, finish = null) => ({ choices: [{ delta, finish_reason: finish }] });

test('OpenAI-compatible: the next turn starts with the last request of the one before, arguments as the model wrote them (D477)', async (t) => {
  const provider = createOpenAICompatProvider({
    name: 'oc',
    apiKey: 'k',
    config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true }, { id: 'm2', tools: true }] },
  });
  // Spacing JSON.stringify would not write, which a replay from `input` would lose.
  const args = '{ }';
  const bodies = vendor(t, (u) => u.startsWith('https://compat.test'), [
    () => sse([chunk({ content: 'Looking.', tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_memory', arguments: args } }] }), chunk({}, 'tool_calls')]),
    () => sse([chunk({ content: 'Nothing yet.' }), chunk({}, 'stop')]),
    () => sse([chunk({ content: 'Still nothing.' }), chunk({}, 'stop')]),
  ]);
  const { agent, id, ask } = await conversation(t, provider, 'm');

  const first = await ask('what do you remember?');
  const done = first.find((e) => e.type === 'done');
  assert.equal(done.rounds, undefined, 'the rounds are kept, not sent on to the panel');
  assert.deepEqual(done.content, [{ type: 'text', text: 'Nothing yet.' }], 'the last request\'s words, not the whole turn\'s');
  assert.equal(done.sent.length, 3, 'the call, its result, the answer');
  assert.deepEqual(done.sent[0].content, [
    { type: 'text', text: 'Looking.' },
    { type: 'tool_use', id: 'call_1', name: 'list_memory', input: {}, arguments: args },
  ]);
  assert.equal(done.sent[1].content[0].tool_use_id, 'call_1');
  assert.deepEqual(done.sent[2], { role: 'assistant', content: [{ type: 'text', text: 'Nothing yet.' }] });
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.sent, done.sent, 'kept with the reply');

  await ask('and now?');
  assert.equal(bodies.length, 3);
  grows(bodies[1], bodies[2], 'messages', 'the next turn after a tool round');
  const after = bodies[2].messages.slice(bodies[1].messages.length);
  assert.deepEqual(after[0], { role: 'assistant', content: 'Nothing yet.' }, 'then the answer');
  assert.equal(after.length, 2, 'then the question');
  assert.equal(bodies[2].messages.find((m) => m.tool_calls)?.tool_calls[0].function.arguments, args, 'byte for byte');
});

test('OpenAI-compatible: another model gets the reply as its words and record, not the rounds (D477)', async (t) => {
  const provider = createOpenAICompatProvider({
    name: 'oc',
    apiKey: 'k',
    config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true }, { id: 'm2', tools: true }] },
  });
  const { agent, id } = await conversation(t, provider, 'm');
  const session = agent.ctx.sessions;
  // A reply on `m` and its rounds, as the route keeps them.
  const kept = sentOf(
    [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'list_memory', input: {}, arguments: '{}' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'none' }] },
    ],
    [{ type: 'text', text: 'Nothing yet.' }],
    '',
  );
  const lines = [
    { id: 'm-1', role: 'user', content: 'what do you remember?' },
    { id: 'm-2', role: 'assistant', content: 'Nothing yet.', provider: 'oc', model: 'm', sent: kept },
    { id: 'm-3', role: 'user', content: 'and now?' },
  ];
  const onM = wireMessages({ ...session.get(id), provider: 'oc', model: 'm', messages: lines });
  assert.ok(onM.some(isRoundLine), 'to its own model, the rounds');
  const onM2 = wireMessages({ ...session.get(id), provider: 'oc', model: 'm2', messages: lines });
  assert.equal(onM2.some(isRoundLine), false, 'to another, the words');
});

test('OpenAI-compatible: pictures a result showed are kept as the note, and a reply cut at the cap keeps its pieces (D477)', async (t) => {
  const provider = createOpenAICompatProvider({
    name: 'oc',
    apiKey: 'k',
    config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true, images: true }] },
  });
  vendor(t, (u) => u.startsWith('https://compat.test'), [
    () => sse([chunk({ tool_calls: [{ index: 0, id: 'call_p', function: { name: 'show', arguments: '{"path":"a.png"}' } }] }), chunk({}, 'tool_calls')]),
    () => sse([chunk({ content: 'Half' }), chunk({}, 'length')]),
    () => sse([chunk({ content: ' and the rest.' }), chunk({}, 'stop')]),
  ]);
  let done = null;
  for await (const event of provider.stream({
    messages: [{ role: 'user', content: 'look' }],
    tools: [{ name: 'show', description: 'Show.', input_schema: { type: 'object' } }],
    executeTool: async () => ({ content: 'shown', images: [{ path: 'a.png', mediaType: 'image/png', data: 'AAAA' }] }),
  })) if (event.type === 'done') done = event;
  assert.equal(done.rounds.length, 4, 'the call, its result; the cut reply and the ask to carry on');
  assert.deepEqual(done.rounds[1].content[0].images, [{ path: 'a.png', mediaType: 'image/png', data: 'AAAA' }], 'beside its result');
  assert.equal(done.rounds.some((l) => JSON.stringify(l.content).includes('image_url')), false, 'the message that carried them left out');
  assert.equal(done.rounds[2].content, 'Half', 'as sent: a string');
  assert.equal(done.rounds[3].role, 'user');
  assert.deepEqual(done.content, [{ type: 'text', text: ' and the rest.' }]);
  const kept = sentOf(done.rounds, done.content, '');
  assert.deepEqual(chatMessagesOf(kept[1]), [{ role: 'tool', tool_call_id: 'call_p', content: `shown\n\n${PICTURES_NOT_AGAIN}` }]);
});

/* ---------- Codex ---------- */

function codexSignedIn(t, record = {}) {
  const home = isolated(t);
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-luna'],
    limits: { 'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 64_000 } },
    ...record,
  }, { home });
  return createCodexProvider({ config: { home } });
}

const completed = { type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 } } };

test('Codex: the next turn starts with the last request of the one before, its item and call ids kept (D477)', async (t) => {
  const codex = codexSignedIn(t);
  const args = '{"a" : 1}';
  const call = { type: 'function_call', id: 'fc_9', call_id: 'c_9', name: 'list_memory', arguments: args };
  const bodies = vendor(t, (u) => u.startsWith('https://chatgpt.com'), [
    () => sse([{ type: 'response.output_text.delta', delta: 'Looking.' }, { type: 'response.output_item.added', item: call }, { type: 'response.output_item.done', item: call }, completed]),
    () => sse([{ type: 'response.output_text.delta', delta: 'Nothing yet.' }, completed]),
    () => sse([{ type: 'response.output_text.delta', delta: 'Still nothing.' }, completed]),
  ]);
  const { ask } = await conversation(t, codex, 'gpt-6-luna');

  const first = await ask('what do you remember?');
  const done = first.find((e) => e.type === 'done');
  assert.equal(done.rounds, undefined);
  assert.deepEqual(done.sent[0].content, [{ type: 'tool_use', id: 'c_9', name: 'list_memory', input: { a: 1 }, arguments: args, itemId: 'fc_9' }]);
  assert.deepEqual(done.sent.at(-1), { role: 'assistant', content: [{ type: 'text', text: 'Nothing yet.' }] }, 'the last request\'s words');

  await ask('and now?');
  grows(bodies[1], bodies[2], 'input', 'the next turn after a tool round');
  const after = bodies[2].input.slice(bodies[1].input.length);
  assert.deepEqual(after[0], { role: 'assistant', content: 'Nothing yet.' }, 'the answer as a string, not input_text');
  assert.equal(after.length, 2);
});

test('Codex on an API key: the same, on Chat Completions (D477)', async (t) => {
  const codex = codexSignedIn(t, { accessToken: undefined, apiKey: ['sk', 'fixture'].join('-') });
  const bodies = vendor(t, (u) => u.startsWith('https://api.openai.com'), [
    () => sse([chunk({ tool_calls: [{ index: 0, id: 'call_k', function: { name: 'list_memory', arguments: '{ }' } }] }), chunk({}, 'tool_calls')]),
    () => sse([chunk({ content: 'Nothing yet.' }), chunk({}, 'stop')]),
    () => sse([chunk({ content: 'Still nothing.' }), chunk({}, 'stop')]),
  ]);
  const { ask } = await conversation(t, codex, 'gpt-6-luna');
  const done = (await ask('what do you remember?')).find((e) => e.type === 'done');
  assert.equal(done.sent.length, 3);
  await ask('and now?');
  grows(bodies[1], bodies[2], 'messages', 'the next turn after a tool round');
  assert.deepEqual(bodies[2].messages[bodies[1].messages.length], { role: 'assistant', content: 'Nothing yet.' }, 'words, not JSON');
});

/* ---------- the shapes ---------- */

test('kept rounds go back as the messages and items they were sent as, both dialects (D477)', () => {
  const chat = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'x', arguments: '{"n":1}' } }, { id: 'b', type: 'function', function: { name: 'y', arguments: '' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'one' },
    { role: 'tool', tool_call_id: 'b', content: 'two' },
  ];
  const rounds = roundsFromChat(chat);
  assert.equal(rounds.length, 2, 'one assistant line, one line of results');
  assert.deepEqual([...chatMessagesOf(rounds[0]), ...chatMessagesOf(rounds[1])], chat);

  const items = [
    { id: 'fc_1', type: 'function_call', call_id: 'c1', name: 'x', arguments: '{}' },
    { type: 'function_call_output', call_id: 'c1', output: 'one' },
    { type: 'function_call', call_id: 'c2', name: 'y', arguments: '{"q":2}' },
    { type: 'function_call_output', call_id: 'c2', output: 'two' },
  ];
  const kept = roundsFromResponses(items);
  assert.equal(kept.length, 4, 'in the order they went');
  assert.deepEqual(kept.flatMap(responsesItemsOf), items);
  assert.equal(isRoundLine({ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }), false);
});

test('the adapters\' own shrinking leaves earlier turns\' results as they were sent (D477)', () => {
  const long = 'line of output '.repeat(2_000);
  const conversation = [
    { role: 'tool', tool_call_id: 'old', content: long },
    ...Array.from({ length: 8 }, (_, i) => ({ role: 'tool', tool_call_id: `n${i}`, content: long })),
  ];
  compactOpenAiTools(conversation, { keep: 2, budget: 100, from: 1 });
  assert.equal(conversation[0].content, long, 'the earlier turn\'s');
  assert.notEqual(conversation[1].content, long, 'this turn\'s oldest shrinks');
  const items = [
    { type: 'function_call_output', call_id: 'old', output: long },
    ...Array.from({ length: 8 }, (_, i) => ({ type: 'function_call_output', call_id: `n${i}`, output: long })),
  ];
  compactResponsesTools(items, { keep: 2, budget: 100, from: 1 });
  assert.equal(items[0].output, long);
  assert.notEqual(items[1].output, long);
});

test('a turn with no round of its own hands back nothing more on its done (D477)', async (t) => {
  const provider = createOpenAICompatProvider({ name: 'oc', apiKey: 'k', config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true }] } });
  vendor(t, (u) => u.startsWith('https://compat.test'), [() => sse([chunk({ content: 'Hi.' }), chunk({}, 'stop')])]);
  let done = null;
  for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'x', description: 'X.', input_schema: { type: 'object' } }], executeTool: async () => ({ content: '' }) })) {
    if (event.type === 'done') done = event;
  }
  assert.equal('rounds' in done, false);
  assert.equal('content' in done, false, 'the reply goes back as its words, as before');
});

test('OpenAI-compatible: an earlier turn\'s results are not shrunk by this turn\'s run (D477)', async (t) => {
  const provider = createOpenAICompatProvider({ name: 'oc', apiKey: 'k', config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true }] } });
  const long = 'line of output '.repeat(200);
  const round = (n) => () => sse([chunk({ tool_calls: [{ index: 0, id: `call_${n}`, function: { name: 'x', arguments: `{"n":${n}}` } }] }), chunk({}, 'tool_calls')]);
  // Eight rounds of this turn: three old enough to shrink, the five newest kept whole.
  const bodies = vendor(t, (u) => u.startsWith('https://compat.test'), [...[1, 2, 3, 4, 5, 6, 7, 8].map(round), () => sse([chunk({ content: 'Done.' }), chunk({}, 'stop')])]);
  const kept = sentOf([
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_0', name: 'x', input: {}, arguments: '{}' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_0', content: long }] },
  ], [{ type: 'text', text: 'First.' }], '');
  for await (const event of provider.stream({
    messages: [{ role: 'user', content: 'go' }, ...kept, { role: 'user', content: 'again' }],
    tools: [{ name: 'x', description: 'X.', input_schema: { type: 'object' } }],
    executeTool: async () => ({ content: long }),
  })) void event;
  const last = bodies.at(-1).messages.filter((m) => m.role === 'tool');
  assert.equal(last.length, 9);
  assert.equal(last[0].content, long, 'the earlier turn\'s, as it was sent');
  assert.notEqual(last[1].content, long, 'this turn\'s oldest shrink');
});

test('Codex: a result\'s pictures are kept beside it, the message that carried them left out; an earlier turn\'s outputs are not shrunk (D477)', async (t) => {
  const codex = codexSignedIn(t, { limits: { 'gpt-6-luna': { contextTokens: 4_000, maxOutputTokens: 1_000 } } });
  const long = 'line of output '.repeat(700);
  const call = (n) => ({ type: 'function_call', id: `fc_${n}`, call_id: `c_${n}`, name: 'x', arguments: `{"n":${n}}` });
  const round = (n) => () => sse([{ type: 'response.output_item.added', item: call(n) }, { type: 'response.output_item.done', item: call(n) }, completed]);
  const bodies = vendor(t, (u) => u.startsWith('https://chatgpt.com'), [round(1), round(2), round(3), round(4), () => sse([{ type: 'response.output_text.delta', delta: 'Seen.' }, completed])]);
  const kept = sentOf([
    { role: 'assistant', content: [{ type: 'tool_use', id: 'c_0', name: 'x', input: {}, arguments: '{}', itemId: 'fc_0' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c_0', content: long }] },
  ], [{ type: 'text', text: 'First.' }], '');
  let n = 0;
  let done = null;
  for await (const event of codex.stream({
    model: 'gpt-6-luna',
    messages: [{ role: 'user', content: 'go' }, ...kept, { role: 'user', content: 'look' }],
    tools: [{ name: 'x', description: 'X.', input_schema: { type: 'object', properties: {} } }],
    executeTool: async () => {
      n += 1;
      return n === 1 ? { content: 'shown', images: [{ path: 'a.png', mediaType: 'image/png', data: 'AAAA' }] } : { content: long };
    },
  })) if (event.type === 'done') done = event;
  assert.deepEqual(done.rounds[1].content[0].images, [{ path: 'a.png', mediaType: 'image/png', data: 'AAAA' }]);
  assert.equal(done.rounds.some((l) => JSON.stringify(l.content).includes('input_image')), false);
  const outputs = bodies.at(-1).input.filter((i) => i.type === 'function_call_output');
  assert.equal(outputs[0].output, long, 'the earlier turn\'s, as it was sent');
  assert.equal(outputs[0].call_id, 'c_0');
  assert.match(outputs[2].output, /characters not kept/, 'this turn\'s older ones shrink');
});

/* ---------- a turn you stop (D537) ---------- */

/**
 * The vendor answers the first request in full, and the second with some
 * words, then nothing until the request is aborted; `stop` is called once
 * those words are on their way.
 */
function stalls(t, match, first, words, stop) {
  const real = globalThis.fetch;
  const bodies = [];
  const enc = new TextEncoder();
  globalThis.fetch = async (url, init) => {
    if (!match(String(url))) return real(url, init);
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return first();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(`data: ${JSON.stringify(words)}\n\n`));
        init.signal?.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        setTimeout(stop, 40);
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  t.after(() => { globalThis.fetch = real; });
  return bodies;
}

async function askStopped(agent, id, ask) {
  const events = await ask('what do you remember?');
  await new Promise((r) => setTimeout(r, 60));
  await agent.ctx.sessions.flush(id);
  return events;
}

const stopIn = (box) => () => {
  const running = box.agent.ctx.turns.list().find((x) => x.sessionId === box.id && !x.finishedAt);
  if (running) box.agent.ctx.turns.stop(running.id);
};

test('Codex: a turn stopped in its second request keeps the first request\'s round, as sent (D537)', async (t) => {
  const codex = codexSignedIn(t);
  const call = { type: 'function_call', id: 'fc_1', call_id: 'c_1', name: 'list_memory', arguments: '{}' };
  const box = {};
  stalls(t, (u) => u.startsWith('https://chatgpt.com'),
    () => sse([{ type: 'response.output_item.added', item: call }, { type: 'response.output_item.done', item: call }, completed]),
    { type: 'response.output_text.delta', delta: 'Half an ans' }, stopIn(box));
  const { agent, id, ask } = await conversation(t, codex, 'gpt-6-luna');
  Object.assign(box, { agent, id });
  const events = await askStopped(agent, id, ask);
  const kept = events.find((e) => e.type === 'kept');
  assert.ok(kept, 'said before the stream closed');
  assert.deepEqual(kept.sent[0].content, [{ type: 'tool_use', id: 'c_1', name: 'list_memory', input: {}, arguments: '{}', itemId: 'fc_1' }]);
  assert.equal(kept.sent[1].content[0].tool_use_id, 'c_1');
  assert.deepEqual(kept.sent.at(-1), { role: 'assistant', content: [{ type: 'text', text: 'Half an ans' }] });
  const reply = agent.ctx.sessions.get(id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.sent, kept.sent, 'kept with the reply');
});

test('OpenAI-compatible: the same (D537)', async (t) => {
  const provider = createOpenAICompatProvider({
    name: 'oc',
    apiKey: 'k',
    config: { baseUrl: 'https://compat.test/v1', model: 'm', models: [{ id: 'm', tools: true }] },
  });
  const box = {};
  stalls(t, (u) => u.startsWith('https://compat.test'),
    () => sse([chunk({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_memory', arguments: '{}' } }] }), chunk({}, 'tool_calls')]),
    chunk({ content: 'Half an ans' }), stopIn(box));
  const { agent, id, ask } = await conversation(t, provider, 'm');
  Object.assign(box, { agent, id });
  const events = await askStopped(agent, id, ask);
  const kept = events.find((e) => e.type === 'kept');
  assert.ok(kept);
  assert.deepEqual(kept.sent.map((m) => m.role), ['assistant', 'user', 'assistant']);
  assert.equal(kept.sent[0].content.find((b) => b.type === 'tool_use').id, 'call_1');
  assert.deepEqual(kept.sent.at(-1), { role: 'assistant', content: [{ type: 'text', text: 'Half an ans' }] });
});
