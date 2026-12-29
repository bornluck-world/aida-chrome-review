import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import {
  cleanSecret, cleanVendor, fetchKeyModels, isKeyId, keyIdFrom, maskKey, openrouterKind, openrouterTickable, publicKey, tickableIds,
  writeKey, OPENROUTER_API,
} from '../src/providers/api-keys.js';
import { setSelectedModels } from '../src/providers/selection.js';
import { createOpenRouterKeyProvider } from '../src/providers/openrouter-key.js';
import { checkParams, imageTool, makeImage, pictureParams } from '../src/chat/images.js';
import { CUTOUT_PROMPT, OPENROUTER_RATIOS, imageFamily, openrouterSpec } from '../src/chat/image-params.js';
import { encodePng } from '../src/chat/cutout.js';

/**
 * An OpenRouter key on Model → Keys (D416): its list, what can be ticked,
 * its prices, chat through OpenRouter, and pictures through its Images API,
 * each model offered only what it lists.
 */

const SECRET = ['sk', 'or', 'v1', 'f'.repeat(40) + 'wxyz'].join('-');

/** OpenRouter's three answers, as its API shapes them. */
const LISTING = {
  key: { data: { label: 'sk-or-v1-f…xyz', limit: null, usage: 1.5, is_free_tier: false } },
  models: {
    data: [
      {
        id: 'acme/chat-1', name: 'Acme: Chat 1', created: 300, context_length: 128000,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        top_provider: { max_completion_tokens: 8192 },
        pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000002', input_cache_write: '0.0000025', web_search: '0.01' },
        supported_parameters: ['tools', 'reasoning'],
        endpoints: ['/api/v1/chat/completions', '/api/v1/responses'],
      },
      {
        id: 'acme/draw-1', name: 'Acme: Draw 1', created: 200, context_length: 4096,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
        pricing: { prompt: '0', completion: '0', image_output: '0.00003' },
        supported_parameters: [], endpoints: ['/api/v1/images'],
      },
      {
        id: 'acme/sketch-1', created: 150,
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
        pricing: { prompt: '0', completion: '0' }, endpoints: ['/api/v1/images'],
      },
      {
        id: 'acme/embed-1', created: 100, architecture: { input_modalities: ['text'], output_modalities: ['embeddings'] },
        pricing: { prompt: '0.0000001', completion: '0' }, endpoints: ['/api/v1/embeddings'],
      },
      {
        id: 'acme/judge-1', created: 50, architecture: { input_modalities: ['text'], output_modalities: ['decisions'] },
        pricing: { prompt: '0', completion: '0' }, endpoints: ['/api/alpha/decisions'],
      },
      {
        id: 'acme/batch-1', created: 40, architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        pricing: { prompt: '0.000001', completion: '0.000002' }, endpoints: ['/api/v1/batches'],
      },
    ],
  },
  images: {
    data: [
      {
        id: 'acme/draw-1',
        supported_parameters: {
          aspect_ratio: { type: 'enum', values: ['1:1', '16:9', 'auto'] },
          resolution: { type: 'enum', values: ['1K', '2K'] },
          quality: { type: 'enum', values: ['auto', 'high'] },
          output_format: { type: 'enum', values: ['png', 'jpeg', 'webp'] },
          output_compression: { type: 'range', min: 0, max: 100 },
          input_references: { type: 'range', min: 0, max: 4 },
          n: { type: 'range', min: 1, max: 4 },
        },
      },
      {
        id: 'acme/sketch-1',
        supported_parameters: {
          background: { type: 'enum', values: ['auto', 'transparent', 'opaque'] },
          input_references: { type: 'range', min: 0, max: 0 },
        },
      },
    ],
  },
};

/** A fetch that answers OpenRouter's three reads, and records each. */
function listingFetch({ keyStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, headers: opts.headers ?? {} });
    const path = String(url).slice(OPENROUTER_API.length);
    if (path === '/key') {
      return keyStatus === 200
        ? new Response(JSON.stringify(LISTING.key), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'No auth credentials found' } }), { status: keyStatus });
    }
    if (path === '/models?output_modalities=all') return new Response(JSON.stringify(LISTING.models), { status: 200 });
    if (path === '/images/models') return new Response(JSON.stringify(LISTING.images), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  return { calls, fetchImpl };
}

/** A key on disk, with its list and ticks, in a home of its own. */
async function keyOnDisk(t, ticks = ['acme/chat-1', 'acme/draw-1']) {
  const home = mkdtempSync(join(tmpdir(), 'aida-openrouter-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const models = await fetchKeyModels(SECRET, { vendor: 'openrouter', fetchImpl: listingFetch().fetchImpl });
  writeKey({ id: 'openrouter-main', label: 'Main', vendor: 'openrouter', key: SECRET, status: 'ok', checkedAt: Date.parse('2026-11-17T08:00:00Z'), models }, { home });
  setSelectedModels('openrouter-main', ticks, { home });
  return { home, provider: createOpenRouterKeyProvider({ name: 'openrouter-main', config: { home } }) };
}

/** Swap `globalThis.fetch` for one test. */
// The real one, kept once: a test that stubs several times in a row must not
// leave one of its stubs behind when its after-hooks run in order (D660).
const REAL_FETCH = globalThis.fetch;
function stubFetch(t, fn) {
  globalThis.fetch = fn;
  t.after(() => { globalThis.fetch = REAL_FETCH; });
}

test('an OpenRouter key: its vendor, its shape, its id and how it is masked (D416)', () => {
  assert.equal(cleanVendor('openrouter'), 'openrouter');
  assert.throws(() => cleanVendor('anthropic'), /openai, google or openrouter/);
  assert.equal(cleanSecret(` ${SECRET} `, 'openrouter'), SECRET);
  assert.throws(() => cleanSecret(`sk-proj-${'a'.repeat(30)}`, 'openrouter'), /starts with sk-or-/);
  assert.equal(maskKey(SECRET), 'sk-or-v1-…wxyz');
  assert.equal(keyIdFrom('Main', 'openrouter'), 'openrouter-main');
  assert.equal(isKeyId('openrouter-main'), true);
});

test('checking an OpenRouter key reads /key, then every model and the picture models\' parameters (D416)', async () => {
  const { calls, fetchImpl } = listingFetch();
  const models = await fetchKeyModels(SECRET, { vendor: 'openrouter', fetchImpl });
  assert.deepEqual(calls.map((c) => c.url), [
    'https://openrouter.ai/api/v1/key',
    'https://openrouter.ai/api/v1/models?output_modalities=all',
    'https://openrouter.ai/api/v1/images/models',
  ]);
  for (const c of calls) {
    assert.equal(c.headers.authorization, `Bearer ${SECRET}`);
    assert.equal(c.headers['X-Title'], 'AIDA', 'the app\'s name, nothing of the user\'s');
  }
  assert.deepEqual(models.map((m) => m.id), ['acme/chat-1', 'acme/draw-1', 'acme/sketch-1', 'acme/embed-1', 'acme/judge-1', 'acme/batch-1'], 'newest first');
  const [chat, draw, , , , batch] = models;
  assert.deepEqual(
    [chat.contextLength, chat.maxOutput, chat.input, chat.output, chat.chatEndpoint, chat.imageEndpoint, chat.params],
    [128000, 8192, ['text', 'image'], ['text'], true, false, ['tools', 'reasoning']],
  );
  assert.equal(chat.pricing.input_cache_write, '0.0000025');
  assert.deepEqual(draw.imageParams.resolution, { type: 'enum', values: ['1K', '2K'] });
  assert.equal(draw.imageEndpoint, true);
  assert.equal(batch.chatEndpoint, false);
  assert.equal(JSON.stringify(models).includes(SECRET), false);
});

test('a refused OpenRouter key is said, and its lists are not read (D416)', async () => {
  const { calls, fetchImpl } = listingFetch({ keyStatus: 401 });
  await assert.rejects(fetchKeyModels(SECRET, { vendor: 'openrouter', fetchImpl }), (err) => err.code === 'key_refused' && /OpenRouter refused the key \(HTTP 401\): No auth credentials found/.test(err.message));
  assert.equal(calls.length, 1);
});

test('what can be ticked: a picture model, or a text-only one that chats; every other model is listed with why not (D416)', async (t) => {
  const { home } = await keyOnDisk(t);
  const record = (await import('../src/providers/api-keys.js')).readKey('openrouter-main', { home });
  const kinds = Object.fromEntries(record.models.map((m) => [m.id, openrouterKind(m)]));
  assert.deepEqual(kinds, {
    'acme/chat-1': 'chat', 'acme/draw-1': 'image', 'acme/sketch-1': 'image', 'acme/embed-1': 'embedding', 'acme/judge-1': 'decisions', 'acme/batch-1': 'chat',
  });
  assert.deepEqual([...tickableIds(record)], ['acme/chat-1', 'acme/draw-1', 'acme/sketch-1']);
  assert.match(openrouterTickable(record.models[4]).why, /Its output is decisions: only a picture model or a text-only model can be ticked/);
  assert.match(openrouterTickable(record.models[5]).why, /only in batches/);

  const shown = publicKey(record, { selected: ['acme/chat-1'] });
  assert.equal(shown.vendor, 'openrouter');
  assert.equal(shown.hint, 'sk-or-v1-…wxyz');
  const byId = Object.fromEntries(shown.models.map((m) => [m.id, m]));
  assert.equal(byId['acme/chat-1'].tickable, undefined);
  assert.equal(byId['acme/embed-1'].tickable, false);
  assert.match(byId['acme/embed-1'].untickable, /Its output is embeddings/);
  assert.deepEqual([byId['acme/chat-1'].contextTokens, byId['acme/chat-1'].maxOutputTokens], [128000, 8192]);
  assert.deepEqual(shown.windows, { list: true, from: 'OpenRouter' });
  assert.deepEqual(shown.prices, { page: 'https://openrouter.ai/models', read: '2026-11-17', live: true });
});

test('an OpenRouter model\'s price is its own listing\'s: in, cached, cache write, out, picture out, per 1M (D416)', async (t) => {
  const { home } = await keyOnDisk(t);
  const record = (await import('../src/providers/api-keys.js')).readKey('openrouter-main', { home });
  const byId = Object.fromEntries(publicKey(record).models.map((m) => [m.id, m.price]));
  assert.deepEqual(byId['acme/chat-1'], { in: 2, cached: 0.2, cacheWrite: 2.5, out: 10, webSearch: 0.01 });
  assert.deepEqual(byId['acme/draw-1'], { in: 0, out: 0, pictureOut: 30, picture: true });
  assert.deepEqual(byId['acme/embed-1'], { in: 0.1, out: 0 });
});

test('Model → Keys adds an OpenRouter key, keeps only tickable ticks, and its models reach Chat and Settings (D416)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-openrouter-route-'));
  const agent = await startTestAgent({ home });
  t.after(async () => { await agent.close(); rmSync(home, { recursive: true, force: true }); });
  agent.ctx.fetchImpl = listingFetch().fetchImpl;
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const added = await call('POST', '/keys', { vendor: 'openrouter', label: 'Main', key: SECRET });
  assert.equal(added.status, 201);
  assert.equal(added.body.key.id, 'openrouter-main');
  assert.equal(added.body.key.models.length, 6);
  assert.equal(JSON.stringify(added.body).includes(SECRET), false, 'never the key');

  const ticked = await call('PUT', '/keys/openrouter-main/models', { models: ['acme/chat-1', 'acme/draw-1', 'acme/embed-1', 'acme/judge-1', 'acme/batch-1'] });
  assert.deepEqual(ticked.body.selected, ['acme/chat-1', 'acme/draw-1'], 'the untickable are dropped');

  const listed = (await call('GET', '/providers')).body.providers.find((p) => p.name === 'openrouter-main');
  assert.equal(listed.type, 'openrouter-key');
  assert.deepEqual(listed.models.map((m) => m.id), ['acme/chat-1'], 'a picture model is a Settings choice, not the picker\'s');

  const { body: session } = await call('POST', '/sessions', {});
  await call('PATCH', `/sessions/${session.id}`, { provider: 'openrouter-main', model: 'acme/chat-1' });
  const media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.deepEqual(media.choices.image, [{ provider: 'openrouter-main', label: 'Main', type: 'openrouter-key', model: 'acme/draw-1' }]);
  assert.equal(media.image.offered, true, 'Default: the key\'s first ticked picture model');
  assert.equal(media.image.model, 'acme/draw-1');
  assert.equal(media.imageParams.family, 'openrouter');
  assert.equal(media.imageParams.model, 'acme/draw-1');
  const resolution = media.imageParams.params.find((r) => r.name === 'resolution');
  assert.deepEqual(resolution.openrouter.values, ['1K', '2K'], 'the drawing model\'s own values');
});

test('chat through an OpenRouter key goes to OpenRouter with the key, the ticked model and the app\'s name (D416)', async (t) => {
  const { provider } = await keyOnDisk(t);
  assert.equal(provider.type, 'openrouter-key');
  assert.equal(provider.label, 'Main');
  assert.equal(provider.model, 'acme/chat-1');
  assert.equal(provider.contextTokens, 128000);
  assert.equal(provider.supportsTools, true);
  assert.deepEqual(provider.pictureModels(), ['acme/draw-1']);
  const sent = [];
  stubFetch(t, async (url, opts) => {
    sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    const chunks = [{ choices: [{ delta: { content: 'hello' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
    return new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  let text = '';
  for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], system: 'be brief', sessionId: 'c-1' })) {
    if (event.type === 'text') text += event.text;
  }
  assert.equal(text, 'hello');
  assert.equal(sent[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(sent[0].headers.authorization, `Bearer ${SECRET}`);
  assert.equal(sent[0].headers['x-title'], 'AIDA', 'lower-cased by the adapter (D377)');
  assert.equal(sent[0].body.model, 'acme/chat-1');
});

test('a picture through an OpenRouter key: POST /images with only what was asked, and its cost back (D416)', async (t) => {
  const { provider } = await keyOnDisk(t);
  const sent = [];
  stubFetch(t, async (url, opts) => {
    sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ created: 1, data: [{ b64_json: Buffer.from('PICTURE').toString('base64'), media_type: 'image/webp' }], usage: { cost: 0.03 } }), { status: 200 });
  });
  const made = await provider.generateImage({
    prompt: 'a red fox', aspectRatio: '16:9', resolution: '2K', quality: 'high', outputFormat: 'webp', compression: 70,
    references: [{ mediaType: 'image/png', data: 'AAAA', path: '/x.png' }],
  });
  assert.equal(sent[0].url, 'https://openrouter.ai/api/v1/images');
  assert.equal(sent[0].headers.authorization, `Bearer ${SECRET}`);
  assert.deepEqual(sent[0].body, {
    model: 'acme/draw-1', prompt: 'a red fox', n: 1, aspect_ratio: '16:9', resolution: '2K', quality: 'high', output_format: 'webp', output_compression: 70,
    input_references: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
  });
  assert.equal(made.data.toString(), 'PICTURE');
  assert.equal(made.mediaType, 'image/webp');
  assert.equal(made.model, 'acme/draw-1');
  assert.equal(made.cost, 0.03);

  await provider.generateImage({ prompt: 'an icon', transparent: true, model: 'acme/sketch-1' });
  assert.deepEqual(sent[1].body, { model: 'acme/sketch-1', prompt: 'an icon', n: 1, background: 'transparent' }, 'nothing it was not asked');
});

test('OpenRouter refusing a picture is said in its words: the key, the credit, or the picture (D416)', async (t) => {
  const { provider } = await keyOnDisk(t);
  for (const [status, code, words] of [[401, 'key_refused', /refused the key/], [402, 'out_of_credit', /out of credit/], [400, 'image_failed', /refused the picture \(HTTP 400\): bad ratio/]]) {
    stubFetch(t, async () => new Response(JSON.stringify({ error: { message: 'bad ratio' } }), { status }));
    await assert.rejects(provider.generateImage({ prompt: 'x' }), (err) => err.code === code && words.test(err.message), String(status));
  }
});

test('generate_image on an OpenRouter model offers only what that model lists, each with only its values (D416)', async (t) => {
  const { provider } = await keyOnDisk(t, ['acme/chat-1', 'acme/draw-1', 'acme/sketch-1']);
  assert.equal(imageFamily(provider), 'openrouter');
  const draw = imageTool(provider, { model: 'acme/draw-1' }).input_schema.properties;
  assert.deepEqual(Object.keys(draw), ['prompt', 'count', 'aspect_ratio', 'resolution', 'reference_images', 'transparent_background', 'quality', 'output_format', 'output_compression']);
  assert.deepEqual(draw.aspect_ratio.enum, ['1:1', '16:9'], '`auto` is the same as leaving it out');
  assert.deepEqual(draw.resolution.enum, ['1K', '2K']);
  assert.equal(draw.reference_images.maxItems, 4);
  assert.match(draw.transparent_background.description, /drawn on flat green and cut out/);
  assert.deepEqual(draw.quality.enum, ['auto', 'high']);

  const sketch = imageTool(provider, { model: 'acme/sketch-1' });
  assert.deepEqual(Object.keys(sketch.input_schema.properties), ['prompt', 'count', 'transparent_background']);
  assert.match(sketch.input_schema.properties.transparent_background.description, /^A transparent background, for a cutout or an icon\. PNG or WebP only\.$/);
  assert.match(sketch.description, /This image model takes no reference pictures/);
  assert.equal(imageTool(provider).input_schema.properties.resolution.enum.length, 2, 'no model named: the key\'s first ticked');
});

test('an OpenRouter call is checked against its model: a value it does not list is refused in words (D416)', async (t) => {
  const { provider } = await keyOnDisk(t, ['acme/chat-1', 'acme/draw-1', 'acme/sketch-1']);
  const draw = (input) => checkParams(provider, { prompt: 'x', ...input }, 'acme/draw-1');
  const sketch = (input) => checkParams(provider, { prompt: 'x', ...input }, 'acme/sketch-1');
  assert.equal(draw({ aspect_ratio: '4:3' }).refused, 'aspect_ratio is one of 1:1, 16:9.');
  assert.equal(draw({ resolution: '4K' }).refused, 'resolution is one of 1K, 2K.');
  assert.equal(sketch({ quality: 'high' }).refused, 'This image model takes no quality.');
  assert.equal(draw({ output_compression: 50 }).refused, 'output_compression is for jpeg or webp only; set output_format.');
  assert.equal(draw({ output_compression: 101, output_format: 'jpeg' }).refused, 'output_compression is a whole number from 0 to 100.');
  assert.equal(draw({ reference_images: ['a', 'b', 'c', 'd', 'e'] }).refused, 'This image model takes at most 4 reference pictures.');
  assert.equal(sketch({ reference_images: ['a'] }).refused, 'This image model takes no reference pictures.');
  const fine = draw({ aspect_ratio: '16:9', resolution: '2K', output_format: 'jpeg', output_compression: 60, transparent_background: true });
  assert.equal(fine.refused, undefined);
  assert.equal(fine.cutting, true, 'no background of its own: cut out');
  assert.equal(sketch({ transparent_background: true }).cutting, false, 'its own transparency');
});

test('a transparent picture from an OpenRouter model without one is drawn on green and cut out; its cost is said (D416)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-openrouter-cut-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const green = encodePng({ width: 4, height: 4, data: Buffer.from(Array.from({ length: 16 }, (_, i) => (i === 5 ? [200, 30, 30, 255] : [0, 255, 0, 255])).flat()) });
  const asked = [];
  const provider = {
    type: 'openrouter-key',
    pictureModels: () => ['acme/draw-1'],
    imageParamsOf: () => LISTING.images.data[0].supported_parameters,
    async generateImage(args) {
      asked.push(args);
      return { data: green, mediaType: 'image/png', model: 'acme/draw-1', cost: 0.03 };
    },
  };
  const { payload, note } = await makeImage({ provider, model: 'acme/draw-1', input: { prompt: 'a logo', transparent_background: true }, home });
  assert.equal(asked[0].prompt, `a logo\n\n${CUTOUT_PROMPT}`);
  assert.equal(asked[0].transparent, false, 'not asked of a model that lists no background');
  assert.equal(asked[0].model, 'acme/draw-1');
  assert.equal(payload.status, 'created');
  assert.equal(payload.transparent, 'emulated');
  assert.equal(payload.cost, 0.03);
  assert.match(note, /^Made a picture · acme\/draw-1 · cut out · \$0\.03 · [\d.]+ s$/);
});

test('Settings → Image: an OpenRouter column with the drawing model\'s values, the documented ones when none draws, none without a key (D416)', async (t) => {
  const { provider } = await keyOnDisk(t);
  const drawing = pictureParams({ offered: true, type: 'openrouter-key', imageProvider: provider, model: 'acme/draw-1' });
  assert.equal(drawing.family, 'openrouter');
  assert.equal(drawing.model, 'acme/draw-1');
  const cell = (info, name) => info.params.find((r) => r.name === name).openrouter;
  assert.deepEqual(cell(drawing, 'aspect_ratio').values, ['1:1', '16:9']);
  assert.deepEqual(cell(drawing, 'reference_images').values, ['up to 4']);
  assert.match(cell(drawing, 'transparent_background').note, /emulated/);
  assert.equal(cell(drawing, 'mask_image'), null);

  const elsewhere = pictureParams({ offered: true, type: 'codex-key', imageProvider: { type: 'codex-key' } }, { openrouterKeys: true });
  assert.equal(elsewhere.family, 'openai');
  assert.deepEqual(cell(elsewhere, 'aspect_ratio').values, OPENROUTER_RATIOS);
  assert.match(cell(elsewhere, 'aspect_ratio').note, /each model takes some/);

  const none = pictureParams({ offered: true, type: 'codex-key', imageProvider: { type: 'codex-key' } });
  assert.equal(none.params.some((r) => 'openrouter' in r), false, 'no OpenRouter key, no column');
  assert.deepEqual(openrouterSpec(null), { ratios: [], resolutions: [], qualities: [], formats: [], compression: null, transparent: 'emulated', maxReferences: 0, maxCount: 1 });
});

test('several pictures through OpenRouter: one request with n where the model lists it, every picture read back (D437)', async (t) => {
  const { provider } = await keyOnDisk(t);
  const sent = [];
  stubFetch(t, async (_url, opts) => {
    const body = JSON.parse(opts.body);
    sent.push(body);
    const data = Array.from({ length: body.n }, (_, i) => ({ b64_json: Buffer.from(`PICTURE ${i}`).toString('base64'), media_type: 'image/png' }));
    return new Response(JSON.stringify({ created: 1, data, usage: { cost: 0.08 } }), { status: 200 });
  });
  assert.equal(provider.picturesPerRequest('acme/draw-1'), 4, 'its own n');
  assert.equal(provider.picturesPerRequest('acme/sketch-1'), 1, 'no n listed: one at a time');
  const made = await provider.generateImage({ prompt: 'a fox', model: 'acme/draw-1', count: 3 });
  assert.equal(sent[0].n, 3);
  assert.equal(made.data.toString(), 'PICTURE 0');
  assert.deepEqual(made.extra.map((p) => p.data.toString()), ['PICTURE 1', 'PICTURE 2']);
  assert.equal(made.cost, 0.08, 'the request\'s cost, once');
  const one = await provider.generateImage({ prompt: 'a fox', model: 'acme/draw-1' });
  assert.equal(sent[1].n, 1);
  assert.equal(one.extra, undefined);
});

test('D660: an OpenRouter key\'s credit, as /key says it at each check, on its card', async (t) => {
  const { openrouterCredit } = await import('../src/providers/api-keys.js');
  assert.deepEqual(openrouterCredit({ data: { limit: 5, limit_remaining: 4.2, usage: 0.8 } }), { limit: 5, remaining: 4.2, usage: 0.8 });
  assert.deepEqual(openrouterCredit({ data: { limit: null, usage: 1.5 } }), { limit: null, remaining: null, usage: 1.5 });
  assert.equal(openrouterCredit({ data: { label: 'x' } }), null);
  assert.equal(openrouterCredit(null), null);

  const home = mkdtempSync(join(tmpdir(), 'aida-openrouter-credit-'));
  const agent = await startTestAgent({ home });
  t.after(async () => { await agent.close(); rmSync(home, { recursive: true, force: true }); });
  let keyInfo = { data: { label: 'x', limit: null, usage: 1.5 } };
  const listing = listingFetch().fetchImpl;
  agent.ctx.fetchImpl = async (url, opts) => (String(url).endsWith('/key') ? new Response(JSON.stringify(keyInfo), { status: 200 }) : listing(url, opts));
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const added = await call('POST', '/keys', { vendor: 'openrouter', label: 'Main', key: SECRET });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.deepEqual(added.body.key.credit, { limit: null, remaining: null, usage: 1.5 });
  keyInfo = { data: { limit: 1, limit_remaining: 0.25, usage: 2.25 } };
  const again = await call('POST', '/keys/openrouter-main/refetch');
  assert.deepEqual(again.body.key.credit, { limit: 1, remaining: 0.25, usage: 2.25 }, 'read again at Refetch');
  assert.deepEqual((await call('GET', '/keys')).body.keys[0].credit, { limit: 1, remaining: 0.25, usage: 2.25 }, 'kept on the record');

  // The card's words, the panel's own function.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('\nfunction keyCreditText(');
  const words = new Function(`${panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2)}; return keyCreditText;`)();
  assert.equal(words({ limit: 1, remaining: 0.25, usage: 2.25 }), '$0.25 left of its $1.00 limit · $2.25 used. Refetch reads it again.');
  assert.equal(words({ limit: null, remaining: null, usage: 1.5 }), 'No spending limit on this key · $1.50 used. Refetch reads it again.');
  assert.match(panelJs, /if \(openrouter && key\.credit\) \{[\s\S]{0,300}keyCreditText\(key\.credit, key\.checkedAt\)/);
});
