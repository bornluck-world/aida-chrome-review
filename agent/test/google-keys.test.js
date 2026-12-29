import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import {
  cleanSecret, cleanVendor, maskKey, modelKind, fetchKeyModels, imageModelsOf, imageModelOf, tickedByUse, vendorOfKey,
  googleOutOfCredit, writeKey, publicKey, readKey, wireModelId,
} from '../src/providers/api-keys.js';
import { createAntigravityProvider, usesThinkingLevel, keyThinkingEfforts, stopDetailOf } from '../src/providers/antigravity.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { createRegistry } from '../src/providers/index.js';
import { setSelectedModels } from '../src/providers/selection.js';

/**
 * Google AI Studio keys on Model → Keys (D380): each a provider answered by
 * the Antigravity adapter at the public Gemini API, with a picture model
 * chosen on its card. Nothing here reaches Google: every call to it is
 * answered by `stubGoogle`, and every other call (the test agent's own) goes
 * through.
 */

// Made from pieces, so no line here reads as a real key to a secret scan.
const AI = 'AI' + 'za';
const CLASSIC = `${AI}${'S'.repeat(20)}${'0'.repeat(11)}abcd`;
const NEWER = `AQ.${'Ab8'}${'x'.repeat(40)}wxyz`;
const REAL_FETCH = globalThis.fetch;
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

const LISTED = [
  { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'], inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true },
  { name: 'models/gemini-2.5-flash-image', displayName: 'Nano Banana', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 32768, outputTokenLimit: 32768 },
  { name: 'models/gemini-3.1-flash-image', displayName: 'Nano Banana 2', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536, outputTokenLimit: 65536, thinking: true },
  { name: 'models/gemini-embedding-2', displayName: 'Gemini Embedding 2', supportedGenerationMethods: ['embedContent', 'countTokens'], inputTokenLimit: 8192, outputTokenLimit: 1 },
  { name: 'models/imagen-5', displayName: 'Imagen 5', supportedGenerationMethods: ['predict'] },
  { name: 'models/gemini-3.8-live', displayName: 'Gemini 3.8 Live', supportedGenerationMethods: ['bidiGenerateContent'] },
];
const PAGE_TWO = [
  { name: 'models/gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 8192, outputTokenLimit: 16384 },
  { name: 'models/lyria-3.5', displayName: 'Lyria 3.5', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-nano-banana-2.1', displayName: 'Nano Banana 2.1', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536, outputTokenLimit: 65536 },
  { name: 'models/gemma-4-31b-it', displayName: 'Gemma 4 31B IT', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 262144, outputTokenLimit: 32768, thinking: false },
];

const keyOf = (init) => new Headers(init.headers).get('x-goog-api-key');

/** Google as far as these tests need it: the two-page model list for a known key, a 400 for any other. */
function stubGoogle(t, answer = () => null) {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith('https://generativelanguage.googleapis.com/') && !href.startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    seen.push({ url: href, init });
    const custom = await answer(href, init, seen.length);
    if (custom) return custom;
    if (href.startsWith(`${GEMINI}/models?`)) {
      if (keyOf(init) !== CLASSIC && keyOf(init) !== NEWER) {
        return Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 });
      }
      return href.includes('pageToken=p2')
        ? Response.json({ models: PAGE_TWO })
        : Response.json({ models: LISTED, nextPageToken: 'p2' });
    }
    return Response.json({ error: { message: `unexpected ${href}` } }, { status: 500 });
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  return seen;
}

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-googlekeys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function storedModels() {
  const t = { after() {} };
  stubGoogle(t);
  const models = await fetchKeyModels(NEWER, { vendor: 'google' });
  globalThis.fetch = REAL_FETCH;
  return models;
}

async function googleKey(dir, extra = {}) {
  const models = await storedModels();
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: NEWER, addedAt: 1, checkedAt: 1, status: 'ok', models, ...extra }, { home: dir });
  return createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });
}

function sse(frames) {
  return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function drain(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}

/* ---------- the store ---------- */

test('a Google key is AIza… or AQ.…, and each vendor refuses the other\'s shape', () => {
  assert.equal(cleanSecret(` ${CLASSIC} `, 'google'), CLASSIC);
  assert.equal(cleanSecret(NEWER, 'google'), NEWER);
  assert.throws(() => cleanSecret(`sk-${'a'.repeat(30)}`, 'google'), { code: 'invalid_key', message: /AIza or AQ\./ });
  assert.throws(() => cleanSecret(CLASSIC, 'openai'), { code: 'invalid_key', message: /sk-/ });
  assert.throws(() => cleanSecret(`${AI} has spaces in it 0000`, 'google'), { code: 'invalid_key' });
  assert.equal(cleanVendor(undefined), 'openai');
  assert.equal(cleanVendor('google'), 'google');
  assert.throws(() => cleanVendor('anthropic'), { code: 'invalid_vendor' });
  assert.equal(maskKey(CLASSIC), `${AI}…abcd`);
  assert.equal(maskKey(NEWER), 'AQ.…wxyz');
  assert.equal(vendorOfKey({}), 'openai', 'a record from before D380 is OpenAI\'s');
  assert.equal(vendorOfKey({ vendor: 'google' }), 'google');
});

test('Google\'s list is read page by page with the key in a header, never the URL', async (t) => {
  const seen = stubGoogle(t);
  const models = await fetchKeyModels(NEWER, { vendor: 'google' });
  assert.equal(seen.length, 2);
  assert.ok(seen.every((s) => !s.url.includes(NEWER) && keyOf(s.init) === NEWER));
  assert.match(seen[1].url, /pageToken=p2/);
  assert.deepEqual(models.map((m) => m.id), [...LISTED, ...PAGE_TWO].map((m) => m.name.slice(7)));
  assert.deepEqual(models[0], {
    id: 'gemini-3.8-flash', created: null, name: 'Gemini 3.8 Flash', methods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true,
  });
  await assert.rejects(fetchKeyModels(`${AI}${'z'.repeat(35)}`, { vendor: 'google' }), { code: 'key_refused', message: /API key not valid/ });
});

test('what each Google model is for comes from the calls it takes and its name', async () => {
  const models = await storedModels();
  const kinds = Object.fromEntries(models.map((m) => [m.id, modelKind(m.id, { methods: m.methods, name: m.name })]));
  assert.deepEqual(kinds, {
    'gemini-3.8-flash': 'chat',
    'gemini-2.5-flash-image': 'image',
    'gemini-3.1-flash-image': 'image',
    'gemini-embedding-2': 'embedding',
    'imagen-5': 'image',
    'gemini-3.8-live': 'live',
    'gemini-3.8-flash-tts': 'speech',
    'lyria-3.5': 'music',
    'gemini-nano-banana-2.1': 'image',
    'gemma-4-31b-it': 'chat',
  });
  assert.equal(modelKind('aqa', { methods: ['generateAnswer'] }), 'other');
  assert.equal(modelKind('gpt-5.5'), 'chat', 'an OpenAI id is read as before');
});

test('a key draws with the first picture model ticked on it; ticks split into Chat, pictures and speech', async () => {
  const models = await storedModels();
  const google = { vendor: 'google', models };
  assert.deepEqual(imageModelsOf(google), ['gemini-2.5-flash-image', 'gemini-3.1-flash-image', 'gemini-nano-banana-2.1'], 'not Imagen, which is another call; a Nano Banana by its name');
  assert.equal(imageModelOf(google), null, 'nothing ticked, nothing to draw with (D385)');
  assert.equal(imageModelOf(google, ['gemini-3.8-flash']), null);
  assert.equal(imageModelOf(google, ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image']), 'gemini-3.1-flash-image', 'in the key\'s list order, not the order ticked');
  assert.equal(imageModelOf({ ...google, imageModel: 'gemini-2.5-flash-image' }, ['gemini-3.1-flash-image']), 'gemini-3.1-flash-image', 'a choice kept from the old card is not read');
  assert.equal(imageModelOf(google, ['imagen-5']), null, 'Imagen is ticked but nothing here calls it');
  assert.deepEqual(tickedByUse(google, ['gemini-3.8-flash-tts', 'gemini-3.1-flash-image', 'gemini-3.8-flash', 'imagen-5', 'gone-model']), {
    chat: ['gemini-3.8-flash', 'gone-model'],
    image: ['gemini-3.1-flash-image'],
    speech: ['gemini-3.8-flash-tts'],
  });
  assert.deepEqual(tickedByUse(null, ['gpt-5.5', 'gpt-image-2']), { chat: ['gpt-5.5'], image: [], speech: [] }, 'a key gone keeps its chat ticks by their names');
  const shown = publicKey({ id: 'google-studio', label: 'S', vendor: 'google', key: NEWER, models, imageModel: 'gemini-2.5-flash-image' }, { selected: [] });
  assert.equal(shown.vendor, 'google');
  assert.equal('imageModel' in shown || 'imageModels' in shown, false, 'the card has no picture picker (D385)');
  assert.equal(shown.models.find((m) => m.id === 'gemini-3.1-flash-image').name, 'Nano Banana 2');
  assert.equal(shown.models[0].contextTokens, 1048576);
  assert.equal(JSON.stringify(shown).includes(NEWER), false);
});

test('a billing refusal is told apart from a rate or daily quota', () => {
  assert.equal(googleOutOfCredit('Your prepayment credits are depleted. Please go to AI Studio to manage your billing.'), true);
  assert.equal(googleOutOfCredit('This API method requires billing to be enabled.'), true);
  assert.equal(googleOutOfCredit('Your project has exceeded its spending cap.'), true);
  assert.equal(googleOutOfCredit('Resource has been exhausted (e.g. check quota).'), false);
  assert.equal(googleOutOfCredit('You exceeded your current quota, please check your plan.'), false);
});

/* ---------- the routes ---------- */

async function agentIn(t) {
  const previous = process.env.AIDA_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'aida-googlekeys-agent-'));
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
  return { home: dir, call, providers, said };
}

test('a Google key is checked with Google, becomes a gemini-key provider, and its picture model is chosen from its list', async (t) => {
  stubGoogle(t);
  const { home: dir, call, providers, said } = await agentIn(t);
  const wrongShape = await call('POST', '/keys', { vendor: 'google', label: 'Studio', key: `sk-${'a'.repeat(30)}` });
  assert.equal(wrongShape.body.error, 'invalid_key');
  const refused = await call('POST', '/keys', { vendor: 'google', label: 'Studio', key: `${AI}${'z'.repeat(35)}` });
  assert.equal(refused.body.error, 'key_refused');

  const added = await call('POST', '/keys', { vendor: 'google', label: 'Studio', key: NEWER });
  assert.equal(added.status, 201);
  assert.equal(added.body.key.vendor, 'google');
  assert.equal(added.body.key.hint, 'AQ.…wxyz');
  assert.equal(added.body.key.models.length, 10);
  assert.equal(JSON.parse(readFileSync(join(dir, 'keys', 'google-studio.json'), 'utf8')).vendor, 'google');

  await call('PUT', '/keys/google-studio/models', { models: ['gemini-3.8-flash', 'gemini-3.1-flash-image', 'gemini-3.8-flash-tts'] });
  const row = (await providers()).find((p) => p.name === 'google-studio');
  assert.equal(row.type, 'gemini-key');
  assert.equal(row.label, 'Studio');
  assert.deepEqual(row.models, [{ id: 'gemini-3.8-flash', vendor: 'google', contextTokens: 1048576 }], 'a ticked picture or speech model is a Settings choice, not a Chat one (D385)');

  // The card's picture picker is gone (D385); a choice kept from it is dropped on the next change.
  writeKey({ ...readKey('google-studio', { home: dir }), imageModel: 'gemini-2.5-flash-image' }, { home: dir });
  const picker = await call('PUT', '/keys/google-studio', { imageModel: 'gemini-2.5-flash-image' });
  assert.equal(picker.status, 400);
  assert.match(picker.body.detail, /first picture model ticked on it, or the one a chat chooses in its Settings/);
  const fast = await call('PUT', '/keys/google-studio', { fast: true });
  assert.equal(fast.body.key.fast, true, 'Google has a priority tier too (D383)');
  assert.equal('imageModel' in readKey('google-studio', { home: dir }), false, 'the old choice is dropped');
  const logs = await call('PUT', '/keys/google-studio', { projectLogs: true });
  assert.equal(logs.body.key.projectLogs, true);
  assert.equal((await call('PUT', '/keys/google-studio', { projectLogs: 'yes' })).status, 400);

  const refetched = await call('POST', '/keys/google-studio/refetch');
  assert.equal(refetched.body.key.status, 'ok');
  assert.ok(said.every((text) => !text.includes(NEWER)), 'no answer carries the key');
});

/* ---------- the provider ---------- */

test('a turn goes to the public Gemini API with the key in a header, and none of the Antigravity envelope', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  setSelectedModels('google-studio', ['gemini-3.8-flash', 'gemma-4-31b-it'], { home: dir });
  const seen = stubGoogle(t, (url) => (url.includes(':streamGenerateContent') ? sse([
    { candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }] } }] },
    { candidates: [{ content: { role: 'model', parts: [{ text: 'hello' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 2, thoughtsTokenCount: 5, cachedContentTokenCount: 4 }, modelVersion: 'gemini-3.8-flash' },
  ]) : null));
  assert.equal(provider.type, 'gemini-key');
  assert.equal(provider.label, 'Studio');
  assert.deepEqual(provider.options, {
    efforts: [],
    byModel: { 'gemini-3.8-flash': { efforts: ['low', 'medium', 'high'], effort: 'high' } },
  }, 'the effort control on a model that takes a level; none on Gemma, which Google lists as not thinking');

  const events = await drain(provider.stream({
    model: 'gemini-3.8-flash', system: 'be brief', sessionId: 'conv-1', trajectoryId: 'traj-1',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'get_time', description: 'time', input_schema: { type: 'object', properties: {} } }],
  }));
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'hello');
  assert.equal(events.filter((e) => e.type === 'thinking').map((e) => e.text).join(''), 'thinking…');
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.usage.prompt_tokens, 12);
  assert.equal(done.usage.completion_tokens, 7);
  assert.equal(done.usage.cache_read_input_tokens, 4);

  const [req] = seen;
  assert.equal(req.url, `${GEMINI}/models/gemini-3.8-flash:streamGenerateContent?alt=sse`);
  assert.equal(keyOf(req.init), NEWER);
  const headers = new Headers(req.init.headers);
  assert.equal(headers.get('authorization'), null);
  assert.equal(headers.get('user-agent'), null);
  const body = JSON.parse(req.init.body);
  for (const field of ['project', 'model', 'userAgent', 'requestType', 'request', 'sessionId', 'labels']) {
    assert.equal(field in body, false, `${field} is the backend's, not the public API's`);
  }
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
  assert.equal(body.systemInstruction.parts[0].text, 'be brief');
  assert.equal(body.tools[0].functionDeclarations[0].name, 'get_time');
  assert.deepEqual(body.generationConfig.thinkingConfig, { includeThoughts: true }, 'Gemini 3 with no rung chosen: its own level');
  assert.equal(body.generationConfig.maxOutputTokens, 65536, 'the ceiling Google lists');

  await drain(provider.stream({ model: 'gemma-4-31b-it', messages: [{ role: 'user', content: 'hi' }] }));
  const gemma = JSON.parse(seen[1].init.body);
  assert.equal(gemma.generationConfig.thinkingConfig, undefined, 'a model Google lists as not thinking is not asked to');
  assert.equal(gemma.generationConfig.maxOutputTokens, 32768);

  const params = provider.describe({ model: 'gemini-3.8-flash' });
  assert.equal(params.labels, null);
  assert.match(params.billing, /Google key "Studio": the Cloud billing account linked to its project/);
  assert.equal(params.contextTokens, 1048576);
});

test('a tool call comes back as tool_use, and its signed part goes back as it came', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const call = { functionCall: { name: 'get_time', args: {} }, thoughtSignature: 'sig-abc' };
  const seen = stubGoogle(t, (url, init, n) => (n === 1
    ? sse([{ candidates: [{ content: { role: 'model', parts: [call] }, finishReason: 'STOP' }] }])
    : sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'It is noon.' }] }, finishReason: 'STOP' }] }])));
  const first = await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'time?' }], tools: [{ name: 'get_time', input_schema: { type: 'object' } }] }));
  const use = first.find((e) => e.type === 'tool_use');
  assert.equal(use.name, 'get_time');
  const done = first.at(-1);
  await drain(provider.stream({
    model: 'gemini-3.8-flash',
    tools: [{ name: 'get_time', input_schema: { type: 'object' } }],
    messages: [
      { role: 'user', content: 'time?' },
      { role: 'assistant', content: done.content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'noon' }] },
    ],
  }));
  const replay = JSON.parse(seen[1].init.body).contents;
  assert.deepEqual(replay[1], { role: 'model', parts: [call] }, 'the signature goes back untouched');
  assert.deepEqual(replay[2], { role: 'user', parts: [{ functionResponse: { name: 'get_time', response: { output: 'noon' } } }] });
});

test('a refused key and an empty billing account end the turn at once, each with the way out', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  let answer = 'key';
  const seen = stubGoogle(t, () => (answer === 'key'
    ? Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, { status: 400 })
    : Response.json({ error: { code: 429, message: 'Your prepayment credits are depleted. Please go to AI Studio to manage your billing.', status: 'RESOURCE_EXHAUSTED' } }, { status: 429 })));
  let events = await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(seen.length, 1, 'no retry');
  assert.equal(events.at(-1).code, 'key_refused');
  assert.match(events.at(-1).message, /Google key "Studio" was refused .*Model → Keys/);

  answer = 'billing';
  events = await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(seen.length, 2, 'not retried');
  assert.equal(events.at(-1).code, 'credits_exhausted');
  assert.match(events.at(-1).message, /AI Studio → Billing/);
});

test('a key that is gone, or with nothing ticked, says so rather than calling anything', async (t) => {
  const dir = home(t);
  const seen = stubGoogle(t);
  const gone = createAntigravityProvider({ name: 'google-gone', config: { home: dir, platform: true } });
  assert.equal(gone.connected, false);
  assert.equal((await drain(gone.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }))).at(-1).code, 'not_connected');
  const provider = await googleKey(dir);
  const none = await drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(none.at(-1).code, 'no_model_selected');
  assert.match(none.at(-1).message, /Model → Keys/);
  assert.equal(seen.filter((s) => s.url.includes(':stream')).length, 0);
});

test('a picture through a Google key: generateContent on the model a chat chose, references ahead of the words', async (t) => {
  const dir = home(t);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]).toString('base64');
  const provider = await googleKey(dir);
  const seen = stubGoogle(t, (url) => (url.includes(':generateContent')
    ? Response.json({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/png', data: png } }] } }], modelVersion: 'gemini-2.5-flash-image' })
    : null));
  await assert.rejects(provider.generateImage({ prompt: 'a fox' }), { code: 'no_image_model', message: /No picture model is ticked on Google key "Studio"/ });
  await assert.rejects(provider.generateImage({ prompt: 'a fox', model: 'imagen-5' }), { code: 'no_image_model', message: /does not list imagen-5/ });
  assert.equal(seen.filter((s) => s.url.includes(':generateContent')).length, 0, 'neither reached Google');
  const made = await provider.generateImage({ prompt: 'a fox', aspectRatio: '16:9', references: [{ path: '/x.jpg', mediaType: 'image/jpeg', data: 'AAAA' }], model: 'gemini-2.5-flash-image' });
  assert.equal(seen[0].url, `${GEMINI}/models/gemini-2.5-flash-image:generateContent`);
  assert.equal(keyOf(seen[0].init), NEWER);
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body, {
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }, { text: 'a fox' }] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } },
    store: false,
  });
  assert.equal(made.mediaType, 'image/png');
  assert.equal(made.model, 'gemini-2.5-flash-image');
  assert.deepEqual([...made.data], [0x89, 0x50, 0x4e, 0x47, 9]);
  // D411: the size as imageSize.
  await provider.generateImage({ prompt: 'big', aspectRatio: '8:1', resolution: '2K', model: 'gemini-2.5-flash-image' });
  assert.deepEqual(JSON.parse(seen.at(-1).init.body).generationConfig.imageConfig, { aspectRatio: '8:1', imageSize: '2K' });
});

test('a picture Google declines says why; one the billing cannot pay for is not tried twice', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  setSelectedModels('google-studio', ['gemini-3.1-flash-image'], { home: dir });
  let answer = 'declined';
  const seen = stubGoogle(t, (url) => {
    if (!url.includes(':generateContent')) return null;
    return answer === 'declined'
      ? Response.json({ candidates: [{ content: { parts: [] }, finishReason: 'IMAGE_SAFETY' }] })
      : Response.json({ error: { message: 'This API method requires billing to be enabled.' } }, { status: 403 });
  });
  await assert.rejects(provider.generateImage({ prompt: 'x' }), { code: 'image_failed', message: /IMAGE_SAFETY/ });
  answer = 'billing';
  await assert.rejects(provider.generateImage({ prompt: 'x' }), { code: 'credits_exhausted' });
  assert.equal(seen.filter((s) => s.url.includes(':generateContent')).length, 2);
});

test('an OpenAI key draws with its first ticked picture model, or the one a chat asks for', async (t) => {
  const dir = home(t);
  writeKey({ id: 'openai-o', label: 'O', key: `sk-${'p'.repeat(30)}`, models: [{ id: 'gpt-image-2' }, { id: 'gpt-image-1.5' }], imageModel: 'gpt-image-2' }, { home: dir });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  const seen = stubGoogle(t, () => Response.json({ data: [{ b64_json: png }], output_format: 'png' }));
  const provider = createCodexProvider({ name: 'openai-o', config: { home: dir, platform: true } });
  await assert.rejects(provider.generateImage({ prompt: 'x' }), { code: 'no_image_model', message: /No picture model is ticked on OpenAI key "O"/ });
  setSelectedModels('openai-o', ['gpt-image-1.5'], { home: dir });
  const made = await provider.generateImage({ prompt: 'x' });
  assert.equal(JSON.parse(seen[0].init.body).model, 'gpt-image-1.5');
  assert.equal(made.model, 'gpt-image-1.5');
  await provider.generateImage({ prompt: 'x', model: 'gpt-image-2' });
  assert.equal(JSON.parse(seen[1].init.body).model, 'gpt-image-2', 'a chat\'s choice, listed by the key');
  await assert.rejects(provider.generateImage({ prompt: 'x', model: 'dall-e-9' }), { code: 'no_image_model', message: /does not list dall-e-9/ });
  assert.equal(seen.length, 2);
  assert.deepEqual(provider.pictureModels(), ['gpt-image-1.5']);
  assert.deepEqual(provider.models, [], 'a picture model is not offered in Chat');
});

test('the registry builds each key by its vendor', async (t) => {
  const dir = home(t);
  await googleKey(dir);
  writeKey({ id: 'openai-o', label: 'O', key: `sk-${'p'.repeat(30)}`, models: [] }, { home: dir });
  const rows = createRegistry({ home: dir, providers: {} }).list();
  assert.deepEqual(rows.map((r) => [r.name, r.type, r.label]).sort(), [['google-studio', 'gemini-key', 'Studio'], ['openai-o', 'codex-key', 'O']]);
});

/* ---------- thinking level, model status, model id (D382) ---------- */

test('Gemini 3 and later take a level; 2.x, Gemma and the other families keep the budget', () => {
  const table = Object.fromEntries([
    'gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-4-argon', 'gemini-flash-latest',
    'gemini-pro-latest', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemma-4-31b-it', 'gemini-robotics-er-2-preview',
    'deep-research-preview-04-2026', 'gemini-omni-1.2-flash', 'antigravity-preview-latest',
  ].map((id) => [id, usesThinkingLevel(id)]));
  assert.deepEqual(table, {
    'gemini-3.8-flash': true, 'gemini-3-flash-preview': true, 'gemini-3.1-pro-preview': true, 'gemini-4-argon': true,
    'gemini-flash-latest': true, 'gemini-pro-latest': true, 'gemini-2.5-flash': false, 'gemini-2.5-pro': false,
    'gemma-4-31b-it': false, 'gemini-robotics-er-2-preview': false, 'deep-research-preview-04-2026': false,
    'gemini-omni-1.2-flash': false, 'antigravity-preview-latest': false,
  });
});

test('each model\'s rungs through a key are the ones Google lists for it (D532)', () => {
  const table = Object.fromEntries([
    'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-neon-preview', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash',
    'gemini-3.1-pro-preview', 'gemini-3.1-pro-preview-customtools', 'gemini-3-pro-preview', 'gemini-3.6-flash',
    'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-4-hydrogenx',
  ].map((id) => [id, keyThinkingEfforts(id).join(' ')]));
  assert.deepEqual(table, {
    'gemini-4-hydrogen': 'low medium high xhigh', 'gemini-4-neon': 'low medium high xhigh',
    'gemini-4-neon-preview': 'low medium high xhigh', 'gemini-4-carbon': 'low medium high', 'gemini-4-argon': 'low medium high',
    'gemini-3.8-flash': 'low medium high', 'gemini-3.1-pro-preview': 'low medium high',
    'gemini-3.1-pro-preview-customtools': 'low medium high', 'gemini-3-pro-preview': 'low high',
    'gemini-3.6-flash': 'minimal low medium high', 'gemini-3.5-flash-lite': 'minimal low medium high',
    'gemini-flash-latest': 'minimal low medium high', 'gemini-4-hydrogenx': 'low medium high',
  });
});

const REPLY = (extra = {}) => sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 }, ...extra }]);
const thinkingOf = (req) => JSON.parse(req.init.body).generationConfig.thinkingConfig;

test('the Chat rung is sent as thinkingLevel on Gemini 3, and a 2.x model keeps the dynamic budget', async (t) => {
  const dir = home(t);
  const models = await storedModels();
  models.push({ id: 'gemini-2.5-flash', created: null, methods: ['generateContent'], inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true });
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: NEWER, models }, { home: dir });
  const provider = createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });
  const seen = stubGoogle(t, (url) => (url.includes(':stream') ? REPLY() : null));
  const turn = (model, effort) => drain(provider.stream({ model, effort, messages: [{ role: 'user', content: 'hi' }] }));

  await turn('gemini-3.8-flash', 'low');
  assert.deepEqual(thinkingOf(seen[0]), { includeThoughts: true, thinkingLevel: 'LOW' });
  await turn('gemini-3.6-flash', 'minimal');
  assert.deepEqual(thinkingOf(seen[1]), { includeThoughts: true, thinkingLevel: 'MINIMAL' });
  await turn('gemini-3.8-flash', 'xhigh');
  assert.deepEqual(thinkingOf(seen[2]), { includeThoughts: true }, 'a rung with no level: the model\'s own');
  await turn('gemini-2.5-flash', 'high');
  assert.deepEqual(thinkingOf(seen[3]), { includeThoughts: true, thinkingBudget: -1 }, 'no level on 2.x, which the reference says is an error');
  // D532: xhigh where Google lists it; a rung the model does not take sends none.
  await turn('gemini-4-hydrogen', 'xhigh');
  assert.deepEqual(thinkingOf(seen[4]), { includeThoughts: true, thinkingLevel: 'XHIGH' });
  await turn('gemini-4-neon', 'xhigh');
  assert.deepEqual(thinkingOf(seen[5]), { includeThoughts: true, thinkingLevel: 'XHIGH' });
  await turn('gemini-4-carbon', 'xhigh');
  assert.deepEqual(thinkingOf(seen[6]), { includeThoughts: true }, 'not on Carbon');
  await turn('gemini-3.8-flash', 'minimal');
  assert.deepEqual(thinkingOf(seen[7]), { includeThoughts: true }, 'no minimal on 3.8 Flash');
  assert.equal(JSON.parse(seen[0].init.body).generationConfig.temperature, undefined, 'no temperature beside thinking');

  const p = provider.describe({ model: 'gemini-3.8-flash', effort: 'medium' });
  assert.equal(p.thinking, 'level MEDIUM · signed');
  assert.equal(p.effort, 'medium');
  assert.equal(provider.describe({ model: 'gemini-2.5-flash', effort: 'medium' }).effort, null, 'a budget model reports no rung');
  assert.equal(provider.describe({ model: 'gemini-3.8-flash' }).thinking, 'the model\'s own level · signed');
});

test('a level Google refuses for a model is sent again at once with the budget, and not asked for again', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const seen = stubGoogle(t, (url, init) => {
    if (!url.includes(':stream')) return null;
    const level = JSON.parse(init.body).generationConfig.thinkingConfig?.thinkingLevel;
    return level === 'MINIMAL'
      ? Response.json({ error: { code: 400, message: 'Thinking level MINIMAL is not supported for this model.', status: 'INVALID_ARGUMENT' } }, { status: 400 })
      : REPLY();
  });
  const turn = (effort) => drain(provider.stream({ model: 'gemini-3.6-flash', effort, messages: [{ role: 'user', content: 'hi' }] }));
  const events = await turn('minimal');
  assert.equal(events.some((e) => e.type === 'error'), false);
  assert.deepEqual([thinkingOf(seen[0]), thinkingOf(seen[1])], [
    { includeThoughts: true, thinkingLevel: 'MINIMAL' },
    { includeThoughts: true, thinkingBudget: -1 },
  ]);
  await turn('minimal');
  assert.deepEqual(thinkingOf(seen[2]), { includeThoughts: true, thinkingBudget: -1 }, 'remembered');
  await turn('high');
  assert.deepEqual(thinkingOf(seen[3]), { includeThoughts: true, thinkingLevel: 'HIGH' }, 'only that level');
  assert.equal(provider.describe({ model: 'gemini-3.6-flash', effort: 'minimal' }).thinking, 'budget dynamic · signed');
});

test('Google\'s word on a model\'s stage is kept on the key, shown on its card, and written only when it changes', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const status = { modelStage: 'LEGACY', retirementTime: '2026-12-01T00:00:00Z', message: 'Use gemini-3.8-flash.' };
  stubGoogle(t, (url) => (url.includes(':stream') ? REPLY({ modelStatus: status }) : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  const kept = readKey('google-studio', { home: dir }).modelStatus['gemini-3.8-flash'];
  assert.deepEqual({ ...kept, seenAt: typeof kept.seenAt }, { stage: 'LEGACY', retirementTime: '2026-12-01T00:00:00Z', message: 'Use gemini-3.8-flash.', seenAt: 'number' });
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(readKey('google-studio', { home: dir }).modelStatus['gemini-3.8-flash'].seenAt, kept.seenAt, 'the same word is not written again');
  const shown = publicKey(readKey('google-studio', { home: dir })).models.find((m) => m.id === 'gemini-3.8-flash');
  assert.deepEqual([shown.stage, shown.retires, shown.stageNote], ['legacy', '2026-12-01T00:00:00Z', 'Use gemini-3.8-flash.']);
  const stable = publicKey({ id: 'google-x', key: NEWER, models: [{ id: 'm' }], modelStatus: { m: { stage: 'STABLE' } } }).models[0];
  assert.equal('stage' in stable, false, 'stable says nothing');
});

test('a picture\'s reply says the stage too', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  setSelectedModels('google-studio', ['gemini-3.1-flash-image'], { home: dir });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  stubGoogle(t, (url) => (url.includes(':generateContent')
    ? Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }], modelStatus: { modelStage: 'PREVIEW' } })
    : null));
  await provider.generateImage({ prompt: 'x' });
  assert.equal(readKey('google-studio', { home: dir }).modelStatus['gemini-3.1-flash-image'].stage, 'PREVIEW');
});

test('a request names the model as Google\'s baseModelId where its list gives one', async (t) => {
  const dir = home(t);
  const models = (await storedModels()).map((m) => (m.id === 'gemini-3.8-flash' ? { ...m, baseModelId: 'gemini-3.8-flash-base' } : m));
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: NEWER, models }, { home: dir });
  const provider = createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });
  const seen = stubGoogle(t, (url) => (url.includes(':stream') ? REPLY() : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  await drain(provider.stream({ model: 'gemini-3.5-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(seen[0].url, `${GEMINI}/models/gemini-3.8-flash-base:streamGenerateContent?alt=sse`);
  assert.equal(seen[1].url, `${GEMINI}/models/gemini-3.5-flash:streamGenerateContent?alt=sse`);
  assert.equal(wireModelId({ models }, 'gone'), 'gone');
});

test('Google\'s baseModelId is kept from the list when it gives one', async (t) => {
  stubGoogle(t, (url) => (url.startsWith(`${GEMINI}/models?`)
    ? Response.json({ models: [{ name: 'models/gemini-x-latest', baseModelId: 'gemini-x', supportedGenerationMethods: ['generateContent'] }] })
    : null));
  const [m] = await fetchKeyModels(NEWER, { vendor: 'google' });
  assert.equal(m.baseModelId, 'gemini-x');
});


test('a second refusal in one request is said, never retried in a loop', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const seen = stubGoogle(t, (url) => (url.includes(':stream')
    ? Response.json({ error: { code: 400, message: 'Thinking level is not supported, nor is a budget.', status: 'INVALID_ARGUMENT' } }, { status: 400 })
    : null));
  const events = await drain(provider.stream({ model: 'gemini-3.8-flash', effort: 'low', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(events.at(-1).type, 'error');
  const sent = seen.filter((s) => s.url.includes(':stream')).map(thinkingOf);
  // The level once, then the budget, which the shared ladder retries as it
  // retries any refusal, and then the turn ends.
  assert.deepEqual(sent, [
    { includeThoughts: true, thinkingLevel: 'LOW' },
    { includeThoughts: true, thinkingBudget: -1 },
    { includeThoughts: true, thinkingBudget: -1 },
  ]);
});

test('a model the key lists but may no longer use ends the turn at once, and its card says unavailable', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  setSelectedModels('google-studio', ['gemini-3.1-flash-image'], { home: dir });
  const said = 'This model models/gemini-3.8-flash is no longer available to new users. Please update your code to use models/gemini-4-argon.';
  const seen = stubGoogle(t, (url) => (url.includes(':stream') || url.includes(':generateContent')
    ? Response.json({ error: { code: 404, message: said, status: 'NOT_FOUND' } }, { status: 404 })
    : null));
  const events = await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(seen.length, 1, 'not retried');
  assert.equal(events.at(-1).code, 'model_unavailable');
  assert.match(events.at(-1).message, /gemini-3\.8-flash is no longer available to this key — untick it on Model → Keys/);
  const shown = publicKey(readKey('google-studio', { home: dir })).models.find((m) => m.id === 'gemini-3.8-flash');
  assert.deepEqual([shown.stage, shown.stageNote], ['unavailable', said]);
  await assert.rejects(provider.generateImage({ prompt: 'x' }), { code: 'model_unavailable' });
  assert.equal(readKey('google-studio', { home: dir }).modelStatus['gemini-3.1-flash-image'].stage, 'UNAVAILABLE');
});

/* ---------- Fast, logging and why a reply ended (D383) ---------- */

test('Fast asks Google for priority on every turn, and the card learns when Google ran standard', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir, { fast: true });
  const seen = stubGoogle(t, (url) => (url.includes(':stream')
    ? new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream', 'x-gemini-service-tier': 'standard' } })
    : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.serviceTier, 'priority', 'lower case: Google refuses PRIORITY');
  const record = readKey('google-studio', { home: dir });
  assert.equal(record.lastServiceTier.ran, 'standard');
  assert.equal(publicKey(record).lastServiceTier, 'standard');
  const p = provider.describe({ model: 'gemini-3.8-flash' });
  assert.equal(p.serviceTier, 'priority');
  assert.match(p.serviceTierRate, /may run at standard/);
});

test('on the streaming call the tier that ran comes from the usage, which is where Google says it there', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir, { fast: true });
  stubGoogle(t, (url) => (url.includes(':stream')
    ? sse([{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, serviceTier: 'standard' } }])
    : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(readKey('google-studio', { home: dir }).lastServiceTier.ran, 'standard');
});

test('without Fast no tier is asked and none is kept', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const seen = stubGoogle(t, (url) => (url.includes(':stream')
    ? new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream', 'x-gemini-service-tier': 'standard' } })
    : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal('serviceTier' in JSON.parse(seen[0].init.body), false);
  assert.equal(readKey('google-studio', { home: dir }).lastServiceTier, undefined);
  assert.equal(provider.describe({ model: 'gemini-3.8-flash' }).serviceTier, null);
});

test('requests are kept out of AI Studio logs unless the key follows the project', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  const seen = stubGoogle(t, (url) => (url.includes(':stream') ? REPLY() : null));
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(JSON.parse(seen[0].init.body).store, false);
  assert.match(provider.describe({ model: 'gemini-3.8-flash' }).logs, /store: false/);
  writeKey({ ...readKey('google-studio', { home: dir }), projectLogs: true }, { home: dir });
  await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal('store' in JSON.parse(seen[1].init.body), false, 'the project decides');
  assert.match(provider.describe({ model: 'gemini-3.8-flash' }).logs, /project's own/);
});

test('a reply Google ended for a reason is said with that reason and its words', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  let frame;
  stubGoogle(t, (url) => (url.includes(':stream') ? sse([frame]) : null));
  const end = async (f) => { frame = f; return (await drain(provider.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'hi' }] }))).at(-1); };

  let done = await end({ candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL', finishMessage: 'Malformed function call: get_time(' }] });
  assert.equal(done.stopReason, 'other');
  assert.equal(done.stopDetail, 'Google stopped the reply (MALFORMED_FUNCTION_CALL): the model wrote a tool call that could not be read. Malformed function call: get_time(');
  done = await end({ candidates: [{ content: { parts: [{ text: 'my number is' }] }, finishReason: 'SPII' }] });
  assert.equal(done.stopReason, 'refusal');
  assert.match(done.stopDetail, /\(SPII\): it contained sensitive personal information\.$/);
  done = await end({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } });
  assert.equal(done.stopReason, 'refusal');
  assert.equal(done.stopDetail, 'Google blocked the message before answering (PROHIBITED_CONTENT): it was prohibited content.');
  done = await end({ candidates: [{ content: { parts: [{ text: 'fine' }] }, finishReason: 'STOP' }] });
  assert.equal(done.stopReason, 'end_turn');
  assert.equal('stopDetail' in done, false, 'an ordinary end says nothing');
});

test('every finish reason the reference lists ends as an ordinary end or with a sentence', () => {
  for (const reason of ['STOP', 'FINISH_REASON_UNSPECIFIED', 'MAX_TOKENS', 'CONTINUATION']) assert.equal(stopDetailOf(reason), null, reason);
  for (const reason of ['SAFETY', 'RECITATION', 'LANGUAGE', 'OTHER', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'MALFORMED_FUNCTION_CALL',
    'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_OTHER', 'NO_IMAGE', 'IMAGE_RECITATION', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS',
    'MISSING_THOUGHT_SIGNATURE', 'MALFORMED_RESPONSE']) {
    assert.match(stopDetailOf(reason), new RegExp(`^Google stopped the reply \\(${reason}\\): .+\\.$`), reason);
  }
});

test('several pictures through a Google key: candidateCount, a picture from each candidate; a model that refuses it says so (D437)', async (t) => {
  const dir = home(t);
  const provider = await googleKey(dir);
  setSelectedModels('google-studio', ['gemini-3.1-flash-image'], { home: dir });
  const pic = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]).toString('base64');
  let refuse = false;
  const seen = stubGoogle(t, (url, init) => {
    if (!url.includes(':generateContent')) return null;
    if (refuse) return Response.json({ error: { message: 'candidateCount must be 1 for this model.' } }, { status: 400 });
    const count = JSON.parse(init.body).generationConfig.candidateCount ?? 1;
    return Response.json({ candidates: Array.from({ length: count }, (_, i) => ({ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/png', data: pic(i) } }] } })) });
  });
  // It refuses several in one request (measured), so it is asked one a request from the start (D658); a model not known to, four.
  assert.equal(provider.picturesPerRequest(), 1);
  assert.equal(provider.picturesPerRequest('gemini-nano-banana-3'), 1, 'refused too (D663)');
  assert.equal(provider.picturesPerRequest('gemini-nano-banana-2.1'), 1, 'refused too (D664)');
  assert.equal(provider.picturesPerRequest('gemini-nano-banana-4'), 4, 'not seen yet');
  assert.equal(provider.picturesPerRequest('models/gemini-2.5-flash-image'), 1);
  const made = await provider.generateImage({ prompt: 'a fox', count: 3 });
  const body = JSON.parse(seen.at(-1).init.body);
  assert.equal(body.generationConfig.candidateCount, 3);
  assert.deepEqual([made.data[4], ...made.extra.map((p) => p.data[4])], [0, 1, 2]);
  await provider.generateImage({ prompt: 'a fox' });
  assert.equal(JSON.parse(seen.at(-1).init.body).generationConfig.candidateCount, undefined, 'one: as before');
  refuse = true;
  await assert.rejects(provider.generateImage({ prompt: 'a fox', count: 2 }), { code: 'count_unsupported', message: /makes one picture a request/ });
  await assert.rejects(provider.generateImage({ prompt: 'a fox' }), (err) => err.code !== 'count_unsupported', 'asked for one, the same words are a refusal like any other');
});
