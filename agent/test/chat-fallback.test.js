import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent, ownWords } from './helpers.js';
import { ProviderError, errorEvent } from '../src/providers/base.js';
import { fallbackFor, rateLimited } from '../src/routes/chat.js';

/**
 * A conversation's text fallback (D385): at the first rate limit, before the
 * round has said anything, the rest of the turn runs on the fallback model,
 * once, and the reply says so.
 */

async function collect(agent, body) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.ok, true, `chat answered ${res.status}`);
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

/** A provider answering each call from `calls[n]`, a list of events; it records what it was asked. */
function scripted(name, model, calls) {
  const asked = [];
  return {
    asked,
    name,
    type: 'stub',
    model,
    supportsTools: true,
    async *stream(request) {
      asked.push(request);
      const script = calls[Math.min(asked.length - 1, calls.length - 1)];
      for (const event of script) {
        if (event instanceof Error) throw event;
        yield event;
      }
    },
  };
}

const said = (text) => [{ type: 'text', text }, { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text }] }];
const waiting = { type: 'rate_limited', waitMs: 60_000, attempt: 1 };
const gaveUp = errorEvent(new ProviderError('rate_limited', 'Rate limited for 3 hours.'));

async function agentWith(t, ...providers) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve(name) {
      const found = providers.find((p) => p.name === (name ?? providers[0].name));
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => providers.map((p) => ({ name: p.name, type: p.type, model: p.model, ok: true })),
    all: () => providers,
  };
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const conversation = async (fallback) => {
    const { body: session } = await call('POST', '/sessions', {});
    if (fallback !== undefined) assert.equal((await call('PATCH', `/sessions/${session.id}`, { fallback })).status, 200);
    return session.id;
  };
  const reply = async (id) => {
    await agent.ctx.sessions.flush(id);
    return (await call('GET', `/sessions/${id}`)).body.messages.findLast((m) => m.role === 'assistant');
  };
  return { agent, call, conversation, reply };
}

const ask = (sessionId, extra = {}) => ({ sessionId, messageId: 'm-reply', provider: 'main', model: 'main-1', effort: 'high', messages: [{ role: 'user', content: 'hi' }], ...extra });

test('a rate limit moves the turn to the fallback at once, and the reply says which model it moved from', async (t) => {
  const main = scripted('main', 'main-1', [[waiting, ...said('never')]]);
  const spare = scripted('spare', 'spare-1', [said('from the spare')]);
  const { agent, conversation, reply } = await agentWith(t, main, spare);
  const id = await conversation({ provider: 'spare', model: 'spare-1' });
  const events = await collect(agent, ask(id));

  assert.equal(main.asked.length, 1);
  assert.equal(spare.asked.length, 1, 'no wait on the limited model');
  assert.equal(spare.asked[0].model, 'spare-1');
  assert.equal(spare.asked[0].effort, undefined, 'the fallback runs at its own default rung');
  // The question, with the update in front of it left out (D462).
  assert.deepEqual(spare.asked[0].messages.map((m) => ({ ...m, content: ownWords(m.content) })), [{ role: 'user', content: 'hi' }]);
  const moved = events.find((e) => e.type === 'fallback');
  assert.deepEqual(moved, { type: 'fallback', provider: 'spare', model: 'spare-1', from: { provider: 'main', model: 'main-1' }, reason: 'rate_limited' });
  assert.equal(events.some((e) => e.type === 'rate_limited'), false, 'no countdown for a wait not taken');
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'from the spare');
  assert.equal(events.some((e) => e.type === 'error'), false);

  const stored = await reply(id);
  assert.equal(stored.content, 'from the spare');
  assert.deepEqual([stored.provider, stored.model, stored.effort], ['spare', 'spare-1', undefined]);
  assert.deepEqual(stored.fallback, { from: { provider: 'main', model: 'main-1' }, reason: 'rate_limited' });
  // A panel that comes back to the turn is told it too.
  const snap = agent.ctx.turns.list().find((x) => x.sessionId === id);
  assert.deepEqual([snap.provider, snap.model, snap.fallback?.from?.model], ['spare', 'spare-1', 'main-1']);
});

test('a limit given up on at once (an error, no wait) moves too; a later round goes on from where it was', async (t) => {
  const toolRound = [
    { type: 'tool_use', id: 'c1', name: 'no_such_tool', input: {} },
    { type: 'done', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'c1', name: 'no_such_tool', input: {} }] },
  ];
  const main = scripted('main', 'main-1', [toolRound, [gaveUp]]);
  const spare = scripted('spare', 'spare-1', [said('done on the spare')]);
  const { agent, conversation, reply } = await agentWith(t, main, spare);
  const id = await conversation({ provider: 'spare', model: 'spare-1' });
  const events = await collect(agent, ask(id));
  assert.equal(main.asked.length, 2);
  assert.equal(spare.asked[0].messages.length, 3, 'the question, the first round\'s call, and its result');
  assert.equal(spare.asked[0].messages[2].content[0].tool_use_id, 'c1');
  assert.equal(events.some((e) => e.type === 'error'), false);
  assert.equal((await reply(id)).fallback.from.model, 'main-1');
});

test('no fallback set, a round that has spoken, or a fallback limited too: the limit is said as before, once', async (t) => {
  const main = scripted('main', 'main-1', [[gaveUp]]);
  const spare = scripted('spare', 'spare-1', [[gaveUp]]);
  const { agent, conversation } = await agentWith(t, main, spare);

  const none = await collect(agent, ask(await conversation()));
  assert.equal(none.find((e) => e.type === 'error').code, 'rate_limited');
  assert.equal(spare.asked.length, 0);

  const both = await collect(agent, ask(await conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(spare.asked.length, 1, 'moved once, never back and forth');
  assert.equal(both.filter((e) => e.type === 'fallback').length, 1);
  assert.equal(both.find((e) => e.type === 'error').code, 'rate_limited');

  const spoke = scripted('main', 'main-1', [[{ type: 'text', text: 'half' }, gaveUp]]);
  const spare2 = scripted('spare', 'spare-1', [said('x')]);
  const second = await agentWith(t, spoke, spare2);
  const cut = await collect(second.agent, ask(await second.conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(spare2.asked.length, 0, 'what was said is not said again by another model');
  assert.equal(cut.find((e) => e.type === 'error').code, 'rate_limited');

  const other = scripted('main', 'main-1', [[errorEvent(new ProviderError('backend_error', 'HTTP 500'))]]);
  const spare3 = scripted('spare', 'spare-1', [said('x')]);
  const third = await agentWith(t, other, spare3);
  await collect(third.agent, ask(await third.conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(spare3.asked.length, 0, 'only a rate limit moves a turn');
});

test('the fallback is the conversation\'s while its provider offers it; a reply\'s fallback note is checked on save', async (t) => {
  const main = { name: 'main', models: [{ id: 'main-1' }] };
  const spare = { name: 'spare', models: [{ id: 'spare-1' }, { id: 'spare-2' }] };
  const ctx = { providers: { resolve: (n) => { const p = [main, spare].find((x) => x.name === n); if (!p) throw new Error('gone'); return p; } } };
  assert.equal(fallbackFor(ctx, { fallback: null }, main, 'main-1'), null);
  assert.deepEqual(fallbackFor(ctx, { fallback: { provider: 'spare', model: 'spare-2' } }, main, 'main-1'), { provider: spare, model: 'spare-2' });
  assert.equal(fallbackFor(ctx, { fallback: { provider: 'main', model: 'main-1' } }, main, 'main-1'), null, 'not itself');
  assert.equal(fallbackFor(ctx, { fallback: { provider: 'spare', model: 'spare-9' } }, main, 'main-1'), null, 'no longer offered');
  assert.equal(fallbackFor(ctx, { fallback: { provider: 'gone', model: 'x' } }, main, 'main-1'), null);
  assert.equal(rateLimited({ type: 'rate_limited' }), true);
  assert.equal(rateLimited({ type: 'error', code: 'rate_limited' }), true);
  assert.equal(rateLimited({ type: 'error', code: 'credits_exhausted' }), false);

  const { call, conversation } = await agentWith(t, scripted('main', 'main-1', [said('a')]));
  const id = await conversation();
  for (const bad of [{ fallback: 'spare' }, { fallback: { provider: 'spare' } }]) {
    assert.equal((await call('PATCH', `/sessions/${id}`, bad)).status, 400, JSON.stringify(bad));
  }
  await call('PATCH', `/sessions/${id}`, { fallback: { provider: 'spare', model: 'spare-1', note: 'x' } });
  assert.deepEqual((await call('GET', `/sessions/${id}`)).body.fallback, { provider: 'spare', model: 'spare-1' });
  await call('PATCH', `/sessions/${id}`, { fallback: null });
  assert.equal((await call('GET', `/sessions/${id}`)).body.fallback, null);
  const line = (fallback) => ({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', fallback }] });
  assert.equal((await call('PATCH', `/sessions/${id}`, line({ from: { provider: 'main', model: 'main-1' }, reason: 'rate_limited' }))).status, 200);
  assert.equal((await call('PATCH', `/sessions/${id}`, line({ from: { provider: 'main' }, reason: 'rate_limited' }))).status, 400);
  assert.equal((await call('PATCH', `/sessions/${id}`, line({ from: { provider: 'main', model: 'm' }, reason: 'slow' }))).status, 400);
  assert.equal((await call('PATCH', `/sessions/${id}`, line({ from: { provider: 'main', model: 'main-1' }, reason: 'overloaded' }))).status, 200, 'D457');
});

test('an overload given up on moves to the fallback too, yielded or thrown, and the reply says it was overloaded (D457)', async (t) => {
  // Not at the first wait, as a limit does: the provider's own 5 s, 10 s, 15 s
  // run first, and only the error that ends them moves the turn.
  const retrying = { type: 'retrying', kind: 'overloaded', status: null, waitMs: 1, attempt: 1 };
  const over = errorEvent(new ProviderError('overloaded', 'Main is overloaded, still after 4 tries.'));
  for (const script of [[retrying, over], [retrying, new ProviderError('overloaded', 'thrown, as the OpenAI-compatible adapter does')]]) {
    const main = scripted('main', 'main-1', [script]);
    const spare = scripted('spare', 'spare-1', [said('from the spare')]);
    const { agent, conversation, reply } = await agentWith(t, main, spare);
    const id = await conversation({ provider: 'spare', model: 'spare-1' });
    const events = await collect(agent, ask(id));
    assert.equal(spare.asked.length, 1);
    assert.ok(events.some((e) => e.type === 'retrying'), 'the provider\'s own wait is still shown');
    assert.equal(events.find((e) => e.type === 'fallback').reason, 'overloaded');
    assert.equal(events.some((e) => e.type === 'error'), false);
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'from the spare');
    assert.deepEqual((await reply(id)).fallback, { from: { provider: 'main', model: 'main-1' }, reason: 'overloaded' });
  }
});

test('an overload with no fallback set is said, once, whether yielded or thrown (D457)', async (t) => {
  for (const ending of [errorEvent(new ProviderError('overloaded', 'busy')), new ProviderError('overloaded', 'busy')]) {
    const main = scripted('main', 'main-1', [[ending]]);
    const { agent, conversation } = await agentWith(t, main);
    const events = await collect(agent, ask(await conversation()));
    const errors = events.filter((e) => e.type === 'error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'overloaded');
  }
});
