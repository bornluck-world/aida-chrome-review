import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { parseHeaders } from '../src/providers/endpoints.js';
import { headersFor, headerKeysOf, placeholdersIn } from '../src/providers/header-ids.js';
import {
  HEADER_KEYS, conversationIdsOf, renewableAllFor, routerSessionIdFor, trajectoryIdFor, promptCacheKeyFor, isUuid,
} from '../src/sessions/keys.js';
import { fitForModel } from '../src/routes/chat.js';

/**
 * D527: a custom header can carry the conversation's ids, as
 * `{{ conversation.<key> }}`, and a new conversation is made with its
 * OpenRouter `session_id`, the one such a header sends.
 */

function sse(chunks) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const delta = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });
const answer = () => sse([delta({ content: 'hi' }), delta({}, 'stop')]);

function withFetchReq(responses, fn) {
  const real = globalThis.fetch;
  const requests = [];
  let call = 0;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return responses[Math.min(call++, responses.length - 1)]();
  };
  return Promise.resolve(fn(requests)).finally(() => { globalThis.fetch = real; });
}

async function drain(iterator) {
  const out = [];
  for await (const e of iterator) out.push(e);
  return out;
}

const IDS = {
  id: 'c-muvnqsn5-9x30',
  routerSessionId: '0b8f6d1e-2c3a-4f5b-9d6e-7a8b9c0d1e2f',
  trajectoryId: '11111111-2222-4333-8444-555555555555',
  promptCacheKey: '01900000-0000-7000-8000-000000000000',
};

test('a value may hold {{ conversation.<key> }} for the four ids, with or without spaces, alone or in text; nothing else', () => {
  assert.deepEqual(HEADER_KEYS, ['id', 'routerSessionId', 'trajectoryId', 'promptCacheKey']);
  const ok = parseHeaders(JSON.stringify({
    headerA: 'xxxx',
    'X-Session-Id': '{{ conversation.routerSessionId }}',
    'X-Trajectory': '{{conversation.trajectoryId}}',
    'X-Cache': 'aida-{{  conversation.promptCacheKey }}-1',
    'X-Chat': '{{ conversation.id }}',
  }));
  assert.equal(ok['X-Session-Id'], '{{ conversation.routerSessionId }}', 'stored as typed, filled per request');
  assert.deepEqual(headerKeysOf(ok), ['id', 'routerSessionId', 'trajectoryId', 'promptCacheKey']);
  assert.deepEqual(headerKeysOf({ A: 'x' }), []);
  assert.deepEqual(headerKeysOf(null), []);

  for (const bad of ['{{ conversation.title }}', '{{ conversation.instruction }}', '{{ conversation.messages }}', '{{ routerSessionId }}', '{{ conversation.Id }}', '{{}}', 'a {{ conversation.id }} b {{ x }}']) {
    assert.throws(() => parseHeaders({ 'X-Session-Id': bad }), (err) => err.code === 'invalid_headers' && /is not a placeholder; use \{\{conversation\.<key>\}\} with one of id, routerSessionId, trajectoryId, promptCacheKey\./.test(err.message), bad);
  }
  assert.deepEqual(placeholdersIn('no braces'), { keys: [] });
  assert.deepEqual(placeholdersIn('{ conversation.id }'), { keys: [] }, 'single braces are text');
});

test('filled in per request; a header whose id is missing is left out, never sent empty or as braces', () => {
  const headers = { headerA: 'xxxx', 'X-Session-Id': '{{ conversation.routerSessionId }}', 'X-Both': '{{conversation.id}}/{{conversation.trajectoryId}}' };
  assert.deepEqual(headersFor(headers, IDS), { headerA: 'xxxx', 'X-Session-Id': IDS.routerSessionId, 'X-Both': `${IDS.id}/${IDS.trajectoryId}` });
  assert.deepEqual(headersFor(headers, null), { headerA: 'xxxx' }, 'no conversation: only the plain ones');
  assert.deepEqual(headersFor(headers, { ...IDS, trajectoryId: null }), { headerA: 'xxxx', 'X-Session-Id': IDS.routerSessionId }, 'one id missing drops that header only');
  assert.deepEqual(headersFor(headers, { ...IDS, routerSessionId: 'a\nb' }), { headerA: 'xxxx', 'X-Both': `${IDS.id}/${IDS.trajectoryId}` }, 'never a line break');
  assert.deepEqual(headersFor(null, IDS), {});

  // A conversation from before D527 sends its id where OpenRouter would.
  const old = { id: 'c-old00000-0000', trajectoryId: IDS.trajectoryId, promptCacheKey: IDS.promptCacheKey, title: 'secret plans' };
  assert.deepEqual(conversationIdsOf(old), { id: old.id, routerSessionId: old.id, trajectoryId: IDS.trajectoryId, promptCacheKey: IDS.promptCacheKey });
  assert.equal(conversationIdsOf({ ...old, routerSessionId: IDS.routerSessionId }).routerSessionId, IDS.routerSessionId);
  assert.equal(conversationIdsOf(null), null);
  assert.equal(conversationIdsOf({}), null);
});

test('a new conversation is made with its routerSessionId, from its id; an older one is not given one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'a' });
  const b = agent.ctx.sessions.create({ title: 'b' });
  const got = agent.ctx.sessions.get(a.id);
  assert.ok(isUuid(got.routerSessionId, 4));
  assert.equal(got.routerSessionId, routerSessionIdFor(a.id), 'the same from the same id, on any device');
  assert.notEqual(got.routerSessionId, trajectoryIdFor(a.id));
  assert.notEqual(got.routerSessionId, promptCacheKeyFor(a.id));
  assert.notEqual(agent.ctx.sessions.get(b.id).routerSessionId, got.routerSessionId, 'another conversation, another id');

  // One from before: no routerSessionId, and the next turn's ensureKeys gives it none.
  const old = agent.ctx.sessions.create({ title: 'old' });
  delete agent.ctx.sessions.get(old.id).routerSessionId;
  assert.equal(agent.ctx.sessions.ensureKeys(old.id).routerSessionId, undefined);
  assert.equal(conversationIdsOf(agent.ctx.sessions.get(old.id)).routerSessionId, old.id);
});

test('on the wire: the headers arrive with a turn, not with Test; OpenRouter\'s session_id is the header\'s value', async () => {
  const headers = { headerA: 'xxxx', 'X-Session-Id': '{{ conversation.routerSessionId }}' };
  const p = createOpenAICompatProvider({ name: 'ep', apiKey: 'k', config: { baseUrl: 'https://example.test/v1', model: 'm', headers } });
  assert.deepEqual(p.headerKeys, ['routerSessionId']);

  await withFetchReq([answer], async (reqs) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }], sessionId: IDS.id, conversationIds: IDS }));
    assert.equal(reqs[0].headers['x-session-id'], IDS.routerSessionId);
    assert.equal(reqs[0].headers.headera, 'xxxx');
  });
  await withFetchReq([answer], async (reqs) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }] }));
    assert.equal(reqs[0].headers['x-session-id'], undefined, 'no conversation, no header');
    assert.equal(reqs[0].headers.headera, 'xxxx');
  });
  await withFetchReq([() => new Response('{}', { status: 200 })], async (reqs) => {
    await p.test();
    assert.equal(reqs[0].headers['x-session-id'], undefined, 'Test is for no conversation');
  });

  // Every round of a turn's tool loop carries it.
  const tooled = createOpenAICompatProvider({ name: 'ep2', apiKey: 'k', config: { baseUrl: 'https://example.test/v1', model: 'm', headers, models: [{ id: 'm', tools: true }] } });
  const call = () => sse([delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'look', arguments: '{}' } }] }), delta({}, 'tool_calls')]);
  await withFetchReq([call, answer], async (reqs) => {
    await drain(tooled.stream({
      messages: [{ role: 'user', content: 'x' }],
      tools: [{ name: 'look', description: 'look', input_schema: { type: 'object' } }],
      executeTool: async () => ({ content: 'seen' }),
      sessionId: IDS.id,
      conversationIds: IDS,
    }));
    assert.equal(reqs.length, 2);
    assert.deepEqual(reqs.map((r) => r.headers['x-session-id']), [IDS.routerSessionId, IDS.routerSessionId]);
  });

  const or = createOpenAICompatProvider({ name: 'or', apiKey: 'k', config: { baseUrl: 'https://openrouter.ai/api/v1', vendor: 'openrouter', model: 'm', headers } });
  await withFetchReq([answer], async (reqs) => {
    await drain(or.stream({ messages: [{ role: 'user', content: 'x' }], sessionId: IDS.id, routerSessionId: IDS.routerSessionId, conversationIds: IDS }));
    assert.equal(reqs[0].body.session_id, IDS.routerSessionId);
    assert.equal(reqs[0].headers['x-session-id'], reqs[0].body.session_id, 'one id in both places');
  });
});

/** A model that keeps what each request was given. */
function recorder(name) {
  const seen = [];
  return {
    seen,
    name,
    type: 'openai-compat',
    model: `${name}-1`,
    models: [{ id: `${name}-1`, contextTokens: 50_000, maxOutputTokens: 2_000 }],
    contextTokens: 50_000,
    supportsTools: false,
    headerKeys: ['routerSessionId'],
    async *stream(args) {
      seen.push(args.conversationIds ?? null);
      yield { type: 'text', text: 'Summary.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', 'no');
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true }],
  };
}

test('a turn and a compaction hand the provider the conversation\'s ids', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const ep = recorder('ep');
  use(agent, ep);
  const s = agent.ctx.sessions.create({ title: 'x' });
  agent.ctx.sessions.update(s.id, { provider: 'ep', model: 'ep-1' });
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ sessionId: s.id, provider: 'ep', model: 'ep-1', messageId: 'r1', question: { id: 'q1', content: 'hi' }, messages: [{ role: 'user', content: 'hi' }] }),
  });
  await res.text();
  const want = conversationIdsOf(agent.ctx.sessions.get(s.id));
  assert.equal(want.routerSessionId, routerSessionIdFor(s.id));
  assert.deepEqual(ep.seen[0], want, 'the turn');

  // A compaction of it: a conversation too big for the window, fitted.
  const messages = [];
  for (let i = 0; i < 30; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i}`, at: 1_000 + i * 2 });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: 'word '.repeat(4_000), at: 1_001 + i * 2 });
  }
  agent.ctx.sessions.update(s.id, { messages });
  ep.seen.length = 0;
  await fitForModel(agent.ctx, agent.ctx.sessions.get(s.id), ep, 'ep-1');
  assert.ok(ep.seen.length >= 1, 'compacted');
  for (const ids of ep.seen) assert.deepEqual(ids, want, 'each part of the compaction');
});

test('Renew draws every id a provider\'s headers send, beside its type\'s; never `id`; none is refused', async (t) => {
  assert.deepEqual(renewableAllFor({ type: 'openai-compat', headerKeys: ['id', 'routerSessionId'] }), ['routerSessionId']);
  assert.deepEqual(renewableAllFor({ type: 'openai-compat', headerKeys: ['id'] }), []);
  assert.deepEqual(renewableAllFor({ type: 'codex', headerKeys: ['trajectoryId'] }), ['promptCacheKey', 'trajectoryId']);
  assert.deepEqual(renewableAllFor({ type: 'openai-compat', isOpenRouter: true, headerKeys: ['routerSessionId'] }), ['routerSessionId'], 'once');
  assert.deepEqual(renewableAllFor(null), []);

  const agent = await startTestAgent();
  t.after(() => agent.close());
  const kinds = {
    both: { type: 'openai-compat', headerKeys: ['id', 'trajectoryId', 'promptCacheKey'] },
    onlyId: { type: 'openai-compat', headerKeys: ['id'] },
  };
  agent.ctx.providers = {
    size: 2,
    resolve: (name) => {
      if (!kinds[name]) throw new ProviderError('unknown_provider', 'no');
      return { name, ...kinds[name] };
    },
    list: () => [],
  };
  const s = agent.ctx.sessions.create({ title: 'x' });
  const before = { ...agent.ctx.sessions.get(s.id) };
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const renew = (provider) => agent.fetch(`/sessions/${s.id}/renew`, { method: 'POST', headers: auth, body: JSON.stringify({ provider }) });

  const r = await renew('both');
  assert.equal(r.status, 200);
  const got = await r.json();
  assert.deepEqual(got.fields, ['trajectoryId', 'promptCacheKey']);
  assert.equal(got.renewed, 'trajectoryId', 'the first, as before');
  const now = agent.ctx.sessions.get(s.id);
  assert.equal(got.value, now.trajectoryId);
  assert.notEqual(now.trajectoryId, before.trajectoryId);
  assert.notEqual(now.promptCacheKey, before.promptCacheKey);
  assert.equal(now.routerSessionId, before.routerSessionId, 'one its headers do not send is kept');
  assert.equal(now.id, before.id);

  const none = await renew('onlyId');
  assert.equal(none.status, 409);
  assert.match((await none.json()).detail, /sends no conversation id/);
});

test('the panel: Renew offered for the ids an endpoint\'s headers send, the row says so, the form explains it', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const lift = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  };
  const at = panelJs.indexOf('const RENEWED_BY_TYPE = {');
  const head = panelJs.slice(at, panelJs.indexOf('let renewing', at));
  const make = (providerCache, selectedProvider) => new Function('providerCache', 'selectedProvider', `${head}\n${lift('renewFields')}\n${lift('renewWords')}\nreturn { renewFields, renewWords };`)(providerCache, selectedProvider);

  const ep = make([{ name: 'ep', type: 'openai-compat', headerKeys: ['id', 'routerSessionId', 'trajectoryId'] }], 'ep');
  assert.deepEqual(ep.renewFields(), ['routerSessionId', 'trajectoryId']);
  assert.match(ep.renewWords(ep.renewFields()), /new routerSessionId, trajectoryId: sent from the next turn, in its custom headers/);
  const plain = make([{ name: 'p', type: 'openai-compat' }], 'p');
  assert.deepEqual(plain.renewFields(), []);
  const idOnly = make([{ name: 'p', type: 'openai-compat', headerKeys: ['id'] }], 'p');
  assert.deepEqual(idOnly.renewFields(), [], 'the conversation id is not renewed');
  const or = make([{ name: 'or', type: 'openai-compat', openRouter: true }], 'or');
  assert.deepEqual(or.renewFields(), ['routerSessionId']);
  assert.match(or.renewWords(or.renewFields()), /new OpenRouter session id/, 'its own sentence, as before');
  // agy (D560): a new agy conversation, not a new id.
  const agy = make([{ name: 'agy', type: 'agy' }], 'agy');
  assert.deepEqual(agy.renewFields(), ['trajectoryId']);
  assert.match(agy.renewWords(agy.renewFields()), /^Start a new agy conversation from the next turn/);
  const ag = make([{ name: 'ag', type: 'antigravity' }], 'ag');
  assert.match(ag.renewWords(ag.renewFields()), /new trajectory id/, 'Antigravity\'s own, as before');

  assert.match(panelJs, /const ids = item\.headerKeys\?\.length \? 'sends conversation ids' : null;\n\s+state\.textContent = \['Endpoint', item\.endpoint\.host, headers, ids\]/);
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /<code>\{\{ conversation\.&lt;key&gt; \}\}<\/code> in a value sends this conversation's id: routerSessionId \(the one OpenRouter gets\), trajectoryId, promptCacheKey or id\./);

  const index = readFileSync(new URL('../src/providers/index.js', import.meta.url), 'utf8');
  assert.match(index, /\.\.\.\(p\.headerKeys\?\.length \? \{ headerKeys: p\.headerKeys \} : \{\}\),/);
});
