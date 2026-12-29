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
  assert.deepEqual(moved, { type: 'fallback', provider: 'spare', model: 'spare-1', effort: null, from: { provider: 'main', model: 'main-1' }, reason: 'rate_limited' });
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

  // A request refused as it stands is not moved; a server error is, since D542.
  const other = scripted('main', 'main-1', [[errorEvent(new ProviderError('backend_error', 'HTTP 400'))]]);
  const spare3 = scripted('spare', 'spare-1', [said('x')]);
  const third = await agentWith(t, other, spare3);
  await collect(third.agent, ask(await third.conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(spare3.asked.length, 0, 'a 400 is not moved');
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

/* ---------- more than a rate limit (D542) ---------- */

import { fallbackReason } from '../src/routes/chat.js';
import { readFileSync as readPanelFile } from 'node:fs';

test('spent credit, a refused key or sign-in, and a server error move the turn too; a request refused as it stands does not (D542)', async (t) => {
  const err = (code, message = code, opts = {}) => errorEvent(new ProviderError(code, message, opts));
  const cases = [
    [err('credits_exhausted', 'no credit left'), 'out_of_credit'],
    [err('out_of_credit'), 'out_of_credit'],
    [err('key_refused', 'refused (HTTP 401)'), 'refused'],
    [err('unauthorized'), 'refused'],
    [err('forbidden'), 'refused'],
    [err('signin_expired'), 'refused'],
    [err('backend_error', 'Main: HTTP 503 down'), 'server_error'],
    [err('backend_error', 'Main: something', { retryable: true }), 'server_error'],
    [err('connection_failed', 'socket hang up'), 'server_error'],
  ];
  for (const [event, reason] of cases) {
    assert.equal(fallbackReason(event), reason, event.code);
    const main = scripted('main', 'main-1', [[event]]);
    const spare = scripted('spare', 'spare-1', [said('from the spare')]);
    const { agent, conversation, reply } = await agentWith(t, main, spare);
    const id = await conversation({ provider: 'spare', model: 'spare-1' });
    const events = await collect(agent, ask(id));
    assert.equal(spare.asked.length, 1, event.code);
    assert.equal(events.find((e) => e.type === 'fallback').reason, reason);
    assert.equal(events.some((e) => e.type === 'error'), false);
    assert.deepEqual((await reply(id)).fallback, { from: { provider: 'main', model: 'main-1' }, reason });
  }
  for (const event of [err('backend_error', 'Main: HTTP 400 bad request'), err('invalid_model'), err('model_unavailable'), err('aborted'), { type: 'text', text: 'x' }]) {
    assert.equal(fallbackReason(event), null, event.code ?? event.type);
  }
  // A thrown one, as the OpenAI-compatible adapter throws, the same way.
  const main = scripted('main', 'main-1', [[new ProviderError('key_refused', 'refused')]]);
  const spare = scripted('spare', 'spare-1', [said('ok')]);
  const { agent, conversation } = await agentWith(t, main, spare);
  const events = await collect(agent, ask(await conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(events.find((e) => e.type === 'fallback').reason, 'refused');
});

test('a 400 stays an error, with the fallback set (D542)', async (t) => {
  const main = scripted('main', 'main-1', [[errorEvent(new ProviderError('backend_error', 'Main: HTTP 400 too long'))]]);
  const spare = scripted('spare', 'spare-1', [said('x')]);
  const { agent, conversation } = await agentWith(t, main, spare);
  const events = await collect(agent, ask(await conversation({ provider: 'spare', model: 'spare-1' })));
  assert.equal(spare.asked.length, 0);
  assert.equal(events.find((e) => e.type === 'error').code, 'backend_error');
});

test('a saved reply may say any of the reasons, and the panel says each (D542)', async (t) => {
  const { call, conversation } = await agentWith(t, scripted('main', 'main-1', [said('a')]));
  const id = await conversation();
  const line = (reason) => ({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', fallback: { from: { provider: 'main', model: 'main-1' }, reason } }] });
  for (const reason of ['out_of_credit', 'refused', 'server_error']) assert.equal((await call('PATCH', `/sessions/${id}`, line(reason))).status, 200, reason);
  assert.equal((await call('PATCH', `/sessions/${id}`, line('bored'))).status, 400);

  const panelJs = readPanelFile(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('const FALLBACK_WHY = {');
  const why = new Function(`${panelJs.slice(at, panelJs.indexOf('};', at) + 2)}\nreturn FALLBACK_WHY;`)();
  assert.deepEqual(why, {
    rate_limited: 'was rate-limited',
    overloaded: 'was overloaded',
    out_of_credit: 'was out of credit',
    refused: 'refused the key or sign-in',
    server_error: 'had a server error',
  });
  assert.match(panelJs, /const why = FALLBACK_WHY\[fallback\.reason\] \?\? 'was rate-limited';/);
});

test('D667: Gemini\'s own parts go to another vendor\'s fallback as house blocks, its signature and thoughts left out', async (t) => {
  const { forAnotherVendor } = await import('../src/routes/chat.js');
  const geminiRound = [
    { type: 'tool_use', id: 'call_1', name: 'no_such_tool', input: {} },
    {
      type: 'done', stopReason: 'tool_use',
      content: [{ thought: true, text: 'thinking…' }, { functionCall: { name: 'no_such_tool', args: { a: 1 }, id: 'call_1' }, thoughtSignature: 'x'.repeat(500) }, { text: '' }],
    },
  ];
  const main = { ...scripted('main', 'main-1', [geminiRound, [gaveUp]]), type: 'gemini-key' };
  const spare = { ...scripted('spare', 'spare-1', [said('done on the spare')]), type: 'codex-key' };
  const { agent, conversation } = await agentWith(t, main, spare);
  const id = await conversation({ provider: 'spare', model: 'spare-1' });
  await collect(agent, ask(id));
  const sent = spare.asked[0].messages;
  assert.deepEqual(sent[1].content, [{ type: 'tool_use', id: 'call_1', name: 'no_such_tool', input: { a: 1 } }]);
  assert.equal(sent[2].content[0].tool_use_id, 'call_1');
  assert.equal(JSON.stringify(sent).includes('thoughtSignature'), false);

  // As a function: house blocks kept, Claude's thinking left out, nothing else touched.
  const kept = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }];
  assert.deepEqual(forAnotherVendor(kept), kept);
  assert.deepEqual(forAnotherVendor([{ role: 'assistant', content: [{ type: 'thinking', thinking: 'h', signature: 's' }, { type: 'text', text: 'yes' }] }])[0].content, [{ type: 'text', text: 'yes' }]);
});

test('D667: the rounds an adapter ran itself go to the fallback, so their tools are not run again', async (t) => {
  // An adapter with its own loop (an OpenAI key): it runs the call, hands its rounds back, then is overloaded.
  const own = {
    asked: [], name: 'main', type: 'codex-key', model: 'main-1', supportsTools: true,
    async *stream(request) {
      own.asked.push(request);
      const rounds = [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'fc1', name: 'current_time', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fc1', content: '{"now":"12:00"}' }] },
      ];
      request.keepRounds?.(() => rounds);
      yield errorEvent(new ProviderError('overloaded', 'Overloaded.'));
    },
  };
  const spare = { ...scripted('spare', 'spare-1', [said('It is noon.')]), type: 'gemini-key' };
  const { agent, conversation } = await agentWith(t, own, spare);
  const id = await conversation({ provider: 'spare', model: 'spare-1' });
  await collect(agent, ask(id));
  const sent = spare.asked[0].messages;
  assert.equal(sent.length, 3, 'the question, the call the adapter ran, and its result');
  assert.equal(sent[1].content[0].id, 'fc1');
  assert.equal(sent[2].content[0].tool_use_id, 'fc1');
});
