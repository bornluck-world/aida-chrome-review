import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import {
  keyIdFrom, maskKey, modelKind, cleanSecret, cleanKeyLabel, writeKey, readKey, listKeys, publicKey,
  fetchKeyModels, outOfCredit, isKeyId,
} from '../src/providers/api-keys.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { createRegistry } from '../src/providers/index.js';
import { setSelectedModels } from '../src/providers/selection.js';
import { imageTool } from '../src/chat/images.js';

/**
 * Model → Keys (D379): OpenAI Platform keys, each a provider answered by the
 * Codex adapter at `api.openai.com/v1`. Nothing here reaches OpenAI: every
 * call to it is answered by `stubOpenAi`, and every other call (the test
 * agent's own) goes through.
 */

// Made from pieces, so no line here reads as a real key to a secret scan.
const SK = 'sk-';
const SECRET = `${SK}proj-testkey-${'0'.repeat(24)}abcd`;
const OTHER = `${SK}proj-testkey-${'1'.repeat(24)}wxyz`;
const WRONG = `${SK}wrong-${'0'.repeat(20)}`;
const REAL_FETCH = globalThis.fetch;
const MODELS = [
  { id: 'gpt-5.4-mini', created: 100 },
  { id: 'gpt-5.5', created: 300 },
  { id: 'text-embedding-3-small', created: 50 },
  { id: 'gpt-image-2', created: 200 },
];

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-apikeys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * OpenAI as far as these tests need it. `answer(url, init)` returns a
 * Response for an OpenAI call, or null for the default: the model list for a
 * known key, a 401 for any other.
 */
function stubOpenAi(t, answer = () => null) {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    seen.push({ url: href, init });
    const custom = await answer(href, init, seen.length);
    if (custom) return custom;
    const auth = new Headers(init.headers).get('authorization');
    if (href.endsWith('/v1/models')) {
      if (auth === `Bearer ${SECRET}` || auth === `Bearer ${OTHER}`) {
        return Response.json({ object: 'list', data: MODELS.map((m) => ({ ...m, object: 'model', owned_by: 'openai' })) });
      }
      return Response.json({ error: { message: 'Incorrect API key provided.', code: 'invalid_api_key' } }, { status: 401 });
    }
    return Response.json({ error: { message: `unexpected ${href}` } }, { status: 500 });
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  return seen;
}

function sse(events) {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const REPLY = [
  { type: 'response.output_text.delta', delta: 'hello' },
  { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 4 } } } },
];

async function drain(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}

function keyed(dir, { id = 'openai-personal', label = 'Personal', key = SECRET, fast = false } = {}) {
  writeKey({ id, label, vendor: 'openai', key, addedAt: 1, checkedAt: 1, status: 'ok', fast, models: MODELS }, { home: dir });
  return createCodexProvider({ name: id, config: { home: dir, platform: true } });
}

/* ---------- the store ---------- */

test('a key\'s id is key- and its name\'s slug, numbered past one taken', () => {
  assert.equal(keyIdFrom('Personal'), 'openai-personal');
  assert.equal(keyIdFrom('Work Org (prod)', 'openai'), 'openai-work-org-prod');
  assert.equal(keyIdFrom('Studio', 'google'), 'google-studio');
  assert.equal(keyIdFrom('Personal', 'openai', new Set(['openai-personal'])), 'openai-personal-2');
  assert.equal(keyIdFrom('Personal', 'openai', new Set(['openai-personal', 'openai-personal-2'])), 'openai-personal-3');
  assert.equal(keyIdFrom('Personal', 'google', new Set(['openai-personal'])), 'google-personal', 'another vendor\'s is not taken');
  assert.equal(keyIdFrom('日本'), 'openai-key-2');
  assert.ok(isKeyId(keyIdFrom('x'.repeat(80))));
  assert.ok(isKeyId(keyIdFrom('x'.repeat(80), 'google')));
  assert.equal(isKeyId('../token'), false);
  assert.equal(isKeyId('codex'), false);
  assert.equal(isKeyId('key-personal'), false, 'the old shape is gone');
  assert.equal(isKeyId('openrouter'), false, 'a provider\'s plain key file in the same folder is not a key record');
});

test('a key is shown by its last four characters and never in full', () => {
  assert.equal(maskKey(SECRET), 'sk-proj-…abcd');
  assert.equal(maskKey(`${SK}abcdefghijklmnop1234`), 'sk-…1234');
  assert.equal(maskKey(`${SK}svcacct-abcdefghijklmnop1234`), 'sk-svcacct-…1234', 'a service account says so');
  assert.equal(maskKey(`${SK}admin-abcdefghijklmnop1234`), 'sk-admin-…1234');
  assert.equal(maskKey(`${SK}other-abcdefghijklmnop1234`), 'sk-…1234', 'an unknown kind is not shown');
  assert.equal(maskKey('short'), '…');
  const shown = publicKey({ id: 'openai-a', label: 'A', key: SECRET, models: MODELS }, { selected: ['gpt-5.5'] });
  assert.equal(JSON.stringify(shown).includes(SECRET), false);
  assert.equal(JSON.stringify(shown).includes(SECRET.slice(0, -4)), false);
  assert.deepEqual(shown.selected, ['gpt-5.5']);
  assert.deepEqual(shown.models.map((m) => m.kind), ['chat', 'chat', 'embedding', 'image']);
});

test('every model is listed with a kind that is a hint', () => {
  const kinds = Object.fromEntries([
    'gpt-5.5', 'o3', 'chatgpt-4o-latest', 'text-embedding-3-large', 'omni-moderation-latest', 'whisper-1',
    'gpt-4o-transcribe', 'tts-1-hd', 'gpt-realtime', 'gpt-audio', 'gpt-image-2', 'dall-e-3', 'sora-2',
    'gpt-4o-search-preview', 'davinci-002', 'something-else',
  ].map((id) => [id, modelKind(id)]));
  assert.deepEqual(kinds, {
    'gpt-5.5': 'chat', o3: 'chat', 'chatgpt-4o-latest': 'chat', 'text-embedding-3-large': 'embedding',
    'omni-moderation-latest': 'moderation', 'whisper-1': 'transcribe', 'gpt-4o-transcribe': 'transcribe',
    'tts-1-hd': 'speech', 'gpt-realtime': 'realtime', 'gpt-audio': 'audio', 'gpt-image-2': 'image',
    'dall-e-3': 'image', 'sora-2': 'video', 'gpt-4o-search-preview': 'search', 'davinci-002': 'legacy',
    'something-else': 'other',
  });
});

test('a name and a key are checked as typed', () => {
  assert.equal(cleanKeyLabel('  Personal  '), 'Personal');
  assert.throws(() => cleanKeyLabel(''), { code: 'invalid_label' });
  assert.throws(() => cleanKeyLabel('a'.repeat(61)), { code: 'invalid_label' });
  assert.throws(() => cleanKeyLabel('two\nlines'), { code: 'invalid_label' });
  assert.equal(cleanSecret(`  ${SECRET}\n`), SECRET);
  assert.throws(() => cleanSecret(''), { code: 'invalid_key' });
  assert.throws(() => cleanSecret('sk-has space-000000000000'), { code: 'invalid_key' });
  assert.throws(() => cleanSecret('pk-000000000000000000000000'), { code: 'invalid_key' });
  assert.throws(() => cleanSecret('sk-short'), { code: 'invalid_key' });
});

test('a key file is the owner\'s alone, and the list keeps the order keys were added in', (t) => {
  const dir = home(t);
  writeKey({ id: 'openai-b', label: 'B', key: OTHER, addedAt: 2 }, { home: dir });
  writeKey({ id: 'openai-a', label: 'A', key: SECRET, addedAt: 1 }, { home: dir });
  writeFileSync(join(dir, 'keys', 'junk.json'), '{nonsense');
  writeFileSync(join(dir, 'keys', 'openai-c.json'), JSON.stringify({ id: 'openai-other', key: 'x' }));
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(dir, 'keys', 'openai-a.json')).mode & 0o777, 0o600);
  }
  assert.deepEqual(listKeys({ home: dir }).map((r) => r.id), ['openai-a', 'openai-b']);
  assert.equal(readKey('openai-c', { home: dir }), null, 'a file whose id is not its name is not a key');
  assert.equal(readKey('../token', { home: dir }), null);
});

test('the model list is OpenAI\'s, newest first, and a refused key says so', async (t) => {
  const seen = stubOpenAi(t);
  const models = await fetchKeyModels(SECRET);
  assert.deepEqual(models.map((m) => m.id), ['gpt-5.5', 'gpt-image-2', 'gpt-5.4-mini', 'text-embedding-3-small']);
  assert.equal(new Headers(seen[0].init.headers).get('authorization'), `Bearer ${SECRET}`);
  await assert.rejects(fetchKeyModels(WRONG), { code: 'key_refused', message: /Incorrect API key/ });
});

test('running out of credit is told apart from a rate limit', () => {
  assert.equal(outOfCredit('{"error":{"code":"insufficient_quota"}}'), true);
  assert.equal(outOfCredit('{"error":{"code":"credit_balance_exhausted"}}'), true);
  assert.equal(outOfCredit('{"error":{"code":"rate_limit_exceeded"}}'), false);
});

/* ---------- the routes ---------- */

async function agentIn(t) {
  const previous = process.env.AIDA_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'aida-apikeys-agent-'));
  process.env.AIDA_HOME = dir;
  const agent = await startTestAgent({ home: dir });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const said = [];
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    said.push(text);
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const providers = async () => (await call('GET', '/providers')).body.providers;
  return { agent, home: dir, call, providers, said };
}

test('a key is checked, kept 0600, listed by its last four, and offered once a model is ticked', async (t) => {
  stubOpenAi(t);
  const { home: dir, call, providers, said } = await agentIn(t);

  const added = await call('POST', '/keys', { label: 'Personal', key: SECRET });
  assert.equal(added.status, 201);
  assert.equal(added.body.key.id, 'openai-personal');
  assert.equal(added.body.key.hint, 'sk-proj-…abcd');
  assert.deepEqual(added.body.key.selected, [], 'nothing ticked until you tick it');
  const file = join(dir, 'keys', 'openai-personal.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).key, SECRET);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);

  let row = (await providers()).find((p) => p.name === 'openai-personal');
  assert.equal(row.type, 'codex-key');
  assert.equal(row.label, 'Personal');
  assert.equal(row.connected, true);
  assert.equal(row.models, undefined, 'no model in the picker yet');

  const ticked = await call('PUT', '/keys/openai-personal/models', { models: ['gpt-5.5', 'text-embedding-3-small', 'not-listed'] });
  assert.deepEqual(ticked.body.selected, ['gpt-5.5', 'text-embedding-3-small'], 'only models the key lists');
  row = (await providers()).find((p) => p.name === 'openai-personal');
  assert.deepEqual(row.models.map((m) => m.id), ['gpt-5.5', 'text-embedding-3-small']);
  assert.deepEqual(row.selected, ['gpt-5.5', 'text-embedding-3-small']);

  const listed = await call('GET', '/keys');
  assert.equal(listed.body.keys.length, 1);
  assert.equal(listed.body.keys[0].models.length, 4);
  assert.ok(said.every((text) => !text.includes(SECRET)), 'no answer carries the key');
});

test('a refused key is not kept; a second name or the same key twice is refused', async (t) => {
  stubOpenAi(t);
  const { home: dir, call } = await agentIn(t);
  const refused = await call('POST', '/keys', { label: 'Bad', key: WRONG });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'key_refused');
  assert.equal(existsSync(join(dir, 'keys', 'openai-bad.json')), false);

  assert.equal((await call('POST', '/keys', { label: 'Personal', key: SECRET })).status, 201);
  const sameName = await call('POST', '/keys', { label: 'personal', key: OTHER });
  assert.equal(sameName.status, 409);
  assert.equal(sameName.body.error, 'label_taken');
  const sameKey = await call('POST', '/keys', { label: 'Again', key: SECRET });
  assert.equal(sameKey.body.error, 'key_exists');
  const second = await call('POST', '/keys', { label: 'Work', key: OTHER });
  assert.equal(second.body.key.id, 'openai-work');
  assert.equal((await call('POST', '/keys', { label: 'x', key: 'nope' })).body.error, 'invalid_key');
});

test('a key is renamed, switched to Fast, and replaced only by one OpenAI accepts', async (t) => {
  stubOpenAi(t);
  const { home: dir, call, providers } = await agentIn(t);
  await call('POST', '/keys', { label: 'Personal', key: SECRET });
  await call('PUT', '/keys/openai-personal/models', { models: ['gpt-5.5'] });

  const renamed = await call('PUT', '/keys/openai-personal', { label: 'Pro credits' });
  assert.equal(renamed.body.key.id, 'openai-personal', 'the id stays');
  assert.equal(renamed.body.key.label, 'Pro credits');
  assert.equal((await providers()).find((p) => p.name === 'openai-personal').label, 'Pro credits');

  const fast = await call('PUT', '/keys/openai-personal', { fast: true });
  assert.equal(fast.body.key.fast, true);
  const logs = await call('PUT', '/keys/openai-personal', { projectLogs: true });
  assert.equal(logs.status, 400, 'AI Studio logging is a Google key\'s switch (D383)');
  assert.equal((await call('PUT', '/keys/openai-personal', { fast: 'yes' })).status, 400);

  const bad = await call('PUT', '/keys/openai-personal', { key: WRONG });
  assert.equal(bad.status, 400);
  assert.equal(readKey('openai-personal', { home: dir }).key, SECRET, 'the old key is kept');
  const replaced = await call('PUT', '/keys/openai-personal', { key: OTHER });
  assert.equal(replaced.body.key.hint, 'sk-proj-…wxyz');
  assert.deepEqual(replaced.body.key.selected, ['gpt-5.5'], 'ticks survive a new key');
});

test('a refetch the key fails is shown on its card; Remove takes the key, its ticks and its provider', async (t) => {
  let refuse = false;
  stubOpenAi(t, (url) => (refuse && url.endsWith('/v1/models')
    ? Response.json({ error: { message: 'This key was revoked.' } }, { status: 401 })
    : null));
  const { home: dir, call, providers } = await agentIn(t);
  await call('POST', '/keys', { label: 'Personal', key: SECRET });
  await call('PUT', '/keys/openai-personal/models', { models: ['gpt-5.5'] });

  refuse = true;
  const refetched = await call('POST', '/keys/openai-personal/refetch');
  assert.equal(refetched.status, 200);
  assert.equal(refetched.body.key.status, 'refused');
  assert.match(refetched.body.key.detail, /revoked/);
  assert.equal(refetched.body.key.models.length, 4, 'the last list is kept');

  const removed = await call('DELETE', '/keys/openai-personal');
  assert.equal(removed.body.removed, 'openai-personal');
  assert.equal(existsSync(join(dir, 'keys', 'openai-personal.json')), false);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8'))['openai-personal'].models, []);
  assert.equal((await providers()).some((p) => p.name === 'openai-personal'), false);
  assert.equal((await call('DELETE', '/keys/openai-personal')).status, 404);
});

/* ---------- the provider ---------- */

test('a turn goes to the platform Responses endpoint with the key, and nothing of a ChatGPT sign-in', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t, (url) => (url.endsWith('/v1/responses') ? sse(REPLY) : null));
  const provider = keyed(dir);
  setSelectedModels('openai-personal', ['gpt-5.5'], { home: dir });
  assert.equal(provider.type, 'codex-key');
  assert.equal(provider.label, 'Personal');
  assert.deepEqual(provider.models, [{ id: 'gpt-5.5', vendor: 'openai', contextTokens: 272_000 }], 'budgeted by its page (D541)');

  const events = await drain(provider.stream({
    messages: [{ role: 'user', content: 'hi' }], system: 'be brief', model: 'gpt-5.5', effort: 'low', sessionId: 'conv-1',
  }));
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'hello');
  assert.equal(events.at(-1).type, 'done');
  const [req] = seen;
  assert.equal(req.url, 'https://api.openai.com/v1/responses');
  const headers = new Headers(req.init.headers);
  assert.equal(headers.get('authorization'), `Bearer ${SECRET}`);
  assert.equal(headers.get('chatgpt-account-id'), null);
  assert.equal(headers.get('user-agent'), null, 'no subscription client is named');
  const body = JSON.parse(req.init.body);
  assert.equal(body.model, 'gpt-5.5');
  assert.equal(body.store, false);
  assert.deepEqual(body.reasoning, { effort: 'low', summary: 'auto' });
  assert.ok(body.prompt_cache_key);
  assert.equal(body.service_tier, undefined);
  const params = provider.describe({ model: 'gpt-5.5' });
  assert.match(params.billing, /OpenAI key "Personal": its API organization's credits/);
  assert.equal(params.serviceTier, null);
});

test('Fast on a key sends priority on every turn, whatever the turn asks', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t, () => sse(REPLY));
  const provider = keyed(dir, { fast: true });
  setSelectedModels('openai-personal', ['gpt-5.5'], { home: dir });
  // A Codex sign-in on the same machine that offers Fast on this model: a
  // key reads nothing of it.
  mkdirSync(join(dir, 'subs'), { recursive: true });
  writeFileSync(join(dir, 'subs', 'codex.json'), JSON.stringify({ accessToken: 'x', limits: { 'gpt-5.5': { fast: true, contextTokens: 999 } } }));
  await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.5' }));
  assert.equal(JSON.parse(seen[0].init.body).service_tier, 'priority');
  assert.equal(provider.describe({ model: 'gpt-5.5' }).serviceTier, 'priority');
  assert.equal(provider.describe({ model: 'gpt-5.5' }).serviceTierRate, 'platform priority price');
  assert.deepEqual(provider.options.fastModels, [], 'not the Chat dropdown\'s switch');
  assert.notEqual(provider.contextTokens, 999, 'nor the sign-in\'s limits');
});

test('every ticked model on a key offers the rungs, and the one chosen is sent (D587)', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t, () => sse(REPLY));
  const provider = keyed(dir);
  setSelectedModels('openai-personal', ['gpt-5.5', 'gpt-5.4-mini'], { home: dir });
  assert.equal(provider.model, 'gpt-5.5');
  const { options } = provider;
  assert.deepEqual(Object.keys(options.byModel), ['gpt-5.5', 'gpt-5.4-mini'], 'each ticked model, not the first alone');
  for (const id of ['gpt-5.5', 'gpt-5.4-mini']) {
    assert.deepEqual(options.byModel[id].efforts, options.efforts);
    assert.equal(options.byModel[id].effort, options.effort, 'the key\'s one default');
  }

  // The panel's own reading of them: the control is on for the second model too.
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = js.indexOf('function effortOptionsFor(');
  const read = new Function(`${js.match(/^const SUB_TYPES = .*$/m)[0]}\n${js.slice(at, js.indexOf('\n}\n', at) + 2)}; return effortOptionsFor;`)();
  const item = { name: 'openai-personal', type: provider.type, model: provider.model, options };
  const second = read([item], 'openai-personal', 'gpt-5.4-mini');
  assert.equal(second.disabled, false);
  assert.ok(second.efforts.includes('low'));

  await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.4-mini', effort: 'low' }));
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, 'gpt-5.4-mini');
  assert.deepEqual(body.reasoning, { effort: 'low', summary: 'auto' });
});

test('an unverified organization is asked again without reasoning summaries, and not asked for them again', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t, (url, init, n) => (n === 1
    ? Response.json({ error: { message: 'Your organization must be verified to generate reasoning summaries.' } }, { status: 400 })
    : sse(REPLY)));
  const provider = keyed(dir);
  const events = await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.5', effort: 'high' }));
  assert.equal(events.some((e) => e.type === 'error'), false);
  assert.deepEqual(JSON.parse(seen[0].init.body).reasoning, { effort: 'high', summary: 'auto' });
  assert.deepEqual(JSON.parse(seen[1].init.body).reasoning, { effort: 'high' });
  await drain(provider.stream({ messages: [{ role: 'user', content: 'again' }], model: 'gpt-5.5', effort: 'high' }));
  assert.deepEqual(JSON.parse(seen[2].init.body).reasoning, { effort: 'high' });
  assert.match(provider.describe({ model: 'gpt-5.5', effort: 'high' }).thinking, /no summary/);
});

test('a refused key and spent credit end the turn at once, each with the way out', async (t) => {
  const dir = home(t);
  let status = 401;
  const seen = stubOpenAi(t, () => (status === 401
    ? Response.json({ error: { message: 'Incorrect API key provided.' } }, { status: 401 })
    : Response.json({ error: { message: 'You exceeded your current quota.', code: 'insufficient_quota' } }, { status: 429, headers: { 'retry-after': '1' } })));
  const provider = keyed(dir);
  let events = await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.5' }));
  assert.equal(seen.length, 1, 'no retry, no token refresh');
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).code, 'key_refused');
  assert.match(events.at(-1).message, /replace it on Model → Keys/);

  status = 429;
  events = await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.5' }));
  assert.equal(seen.length, 2, 'spent credit is not retried');
  assert.equal(events.at(-1).code, 'credits_exhausted');
  assert.match(events.at(-1).message, /Credit grants/);
});

test('a key that is gone says so rather than calling anything', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t);
  const provider = createCodexProvider({ name: 'openai-gone', config: { home: dir, platform: true } });
  assert.equal(provider.connected, false);
  const events = await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.5' }));
  assert.equal(events.at(-1).code, 'not_connected');
  assert.equal(seen.length, 0);
});

test('a picture through a key: generations as JSON, edits as multipart, both billed to the key', async (t) => {
  const dir = home(t);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  const seen = stubOpenAi(t, () => Response.json({ data: [{ b64_json: png }], output_format: 'png', size: '1536x1024' }));
  const provider = keyed(dir, { fast: true });
  setSelectedModels('openai-personal', ['gpt-image-2'], { home: dir });

  const made = await provider.generateImage({ prompt: 'a red fox', aspectRatio: '16:9', transparent: true });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/images/generations');
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body, { model: 'gpt-image-2', prompt: 'a red fox', size: '1536x1024', quality: 'auto', background: 'transparent', n: 1 });
  assert.equal(new Headers(seen[0].init.headers).get('authorization'), `Bearer ${SECRET}`);
  assert.equal(made.mediaType, 'image/png');
  assert.equal(made.model, 'gpt-image-2');

  await provider.generateImage({ prompt: 'make it blue', references: [{ path: '/x.png', mediaType: 'image/png', data: png }] });
  assert.equal(seen[1].url, 'https://api.openai.com/v1/images/edits');
  assert.ok(seen[1].init.body instanceof FormData);
  assert.equal(new Headers(seen[1].init.headers).get('content-type'), null, 'fetch writes the boundary');
  assert.equal(seen[1].init.body.get('prompt'), 'make it blue');
  assert.equal(seen[1].init.body.getAll('image[]').length, 1);
  assert.equal(seen[1].init.body.get('image[]').type, 'image/png');
  assert.equal(seen[1].init.body.get('mask'), null, 'no mask unless asked');

  // D410: a mask rides the edit as its own part.
  const mask = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]).toString('base64');
  await provider.generateImage({ prompt: 'a hat', references: [{ path: '/x.png', mediaType: 'image/png', data: png }], mask: { mediaType: 'image/png', data: mask } });
  assert.equal(seen[2].url, 'https://api.openai.com/v1/images/edits');
  const sent = seen[2].init.body.get('mask');
  assert.equal(sent.type, 'image/png');
  assert.equal(sent.name, 'mask.png');
  assert.equal(Buffer.from(await sent.arrayBuffer()).toString('base64'), mask);
  await assert.rejects(provider.generateImage({ prompt: 'a hat', mask: { mediaType: 'image/png', data: mask } }), /needs a picture to edit/);
  assert.equal(seen.length, 3, 'a mask with nothing to edit is not sent');

  // D411: the size from a resolution, and the asked fields, in JSON and in the form.
  await provider.generateImage({ prompt: 'wide', aspectRatio: '21:9', resolution: '2K', quality: 'low', outputFormat: 'jpeg', compression: 60 });
  assert.deepEqual(JSON.parse(seen[3].init.body), {
    model: 'gpt-image-2', prompt: 'wide', size: '2048x880', quality: 'low', output_format: 'jpeg', output_compression: 60, background: 'opaque', n: 1,
  });
  await provider.generateImage({ prompt: 'edit', references: [{ path: '/x.png', mediaType: 'image/png', data: png }], resolution: '4K', outputFormat: 'webp' });
  assert.equal(seen[4].init.body.get('size'), '2880x2880');
  assert.equal(seen[4].init.body.get('output_format'), 'webp');
});

test('a picture the organization cannot pay for is said as that, and not tried twice', async (t) => {
  const dir = home(t);
  const seen = stubOpenAi(t, () => Response.json({ error: { code: 'insufficient_quota', message: 'quota' } }, { status: 429 }));
  const provider = keyed(dir);
  setSelectedModels('openai-personal', ['gpt-image-2'], { home: dir });
  await assert.rejects(provider.generateImage({ prompt: 'x' }), { code: 'credits_exhausted' });
  assert.equal(seen.length, 1);
  assert.ok(imageTool(provider).input_schema.properties.transparent_background, 'a key has transparency');
});

/* ---------- the registry ---------- */

test('every key on disk is a provider at start, with its name; one removed is forgotten', (t) => {
  const dir = home(t);
  keyed(dir, { id: 'openai-a', label: 'A' });
  keyed(dir, { id: 'openai-b', label: 'B', key: OTHER });
  setSelectedModels('openai-a', ['gpt-5.5'], { home: dir });
  const registry = createRegistry({ home: dir, providers: {} });
  const rows = registry.list();
  assert.deepEqual(rows.map((r) => [r.name, r.type, r.label]), [['openai-a', 'codex-key', 'A'], ['openai-b', 'codex-key', 'B']]);
  assert.deepEqual(rows[0].models, [{ id: 'gpt-5.5', vendor: 'openai', contextTokens: 272_000 }]);
  assert.ok(rows.every((r) => !JSON.stringify(r).includes(SECRET)));
  rmSync(join(dir, 'keys', 'openai-b.json'));
  registry.forget('openai-b');
  assert.deepEqual(registry.list().map((r) => r.name), ['openai-a']);
  mkdirSync(join(dir, 'keys'), { recursive: true });
});

/* ---------- where keys live (D381) ---------- */

test('a key lives in .aida/keys as <vendor>-<name>.json, beside the plain key files, and neither is the other', (t) => {
  const dir = home(t);
  mkdirSync(join(dir, 'keys'), { recursive: true });
  writeFileSync(join(dir, 'keys', 'openrouter'), 'not-a-record\n');
  writeFileSync(join(dir, 'keys', 'openai-personal'), 'an endpoint\'s plain key\n');
  writeKey({ id: 'openai-personal', label: 'Personal', key: SECRET, addedAt: 1 }, { home: dir });
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: OTHER, addedAt: 2 }, { home: dir });
  assert.ok(existsSync(join(dir, 'keys', 'openai-personal.json')));
  assert.ok(existsSync(join(dir, 'keys', 'google-studio.json')));
  assert.equal(readFileSync(join(dir, 'keys', 'openai-personal'), 'utf8'), 'an endpoint\'s plain key\n', 'the plain file is left alone');
  assert.deepEqual(listKeys({ home: dir }).map((r) => r.id), ['openai-personal', 'google-studio']);
  assert.equal(existsSync(join(dir, 'apikeys')), false);
});

test('an endpoint may not take a key\'s id, so a provider name is never both', async (t) => {
  stubOpenAi(t);
  const { call } = await agentIn(t);
  assert.equal((await call('POST', '/keys', { label: 'Gateway', key: SECRET })).body.key.id, 'openai-gateway');
  const added = await call('POST', '/endpoints', { label: 'openai gateway', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', key: 'k' });
  assert.equal(added.status, 200);
  assert.equal(added.body.name, 'openai-gateway-2', 'numbered past the key that holds it');
});

test('several pictures through an OpenAI key: n in one request, on generations and edits, every picture read back (D437)', async (t) => {
  const dir = home(t);
  const pic = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]).toString('base64');
  const seen = stubOpenAi(t, (_url, init) => {
    const n = init.body instanceof FormData ? Number(init.body.get('n') ?? 1) : JSON.parse(init.body).n;
    return Response.json({ data: Array.from({ length: n }, (_, i) => ({ b64_json: pic(i) })), output_format: 'png', size: '1024x1024' });
  });
  const provider = keyed(dir);
  setSelectedModels('openai-personal', ['gpt-image-2'], { home: dir });
  assert.equal(provider.picturesPerRequest(), 10, 'the Images API\'s n');
  const made = await provider.generateImage({ prompt: 'a fox', count: 4 });
  assert.equal(JSON.parse(seen[0].init.body).n, 4);
  assert.deepEqual([made.data[4], ...made.extra.map((p) => p.data[4])], [0, 1, 2, 3]);
  assert.ok(made.extra.every((p) => p.mediaType === 'image/png'));
  const edited = await provider.generateImage({ prompt: 'bluer', count: 2, references: [{ path: '/x.png', mediaType: 'image/png', data: pic(9) }] });
  assert.equal(seen[1].init.body.get('n'), '2');
  assert.equal(edited.extra.length, 1);
  await provider.generateImage({ prompt: 'bluer', references: [{ path: '/x.png', mediaType: 'image/png', data: pic(9) }] });
  assert.equal(seen[2].init.body.get('n'), null, 'one: the edit as before');
  assert.equal(createCodexProvider({ name: 'codex', config: { home: dir } }).picturesPerRequest, undefined, 'a sign-in makes one');
});
