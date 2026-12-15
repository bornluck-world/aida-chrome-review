import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  geminiSpec, imageParamsTable, GEMINI_RATIOS, GEMINI_RATIOS_10, GEMINI_RESOLUTIONS, GEMINI_MAX_REFERENCES, CUTOUT_PROMPT,
} from '../src/chat/image-params.js';
import { imageTool, checkParams, makeImage, pictureParams, drawingModel } from '../src/chat/images.js';
import { encodePng } from '../src/chat/cutout.js';
import { writeKey, fetchKeyModels } from '../src/providers/api-keys.js';
import { createAntigravityProvider, KEY_IMAGE_TIMEOUT_MS, KEY_IMAGE_LARGE_TIMEOUT_MS } from '../src/providers/antigravity.js';
import { PRICE_TABLES } from '../src/providers/key-prices.js';

const GOOGLE = PRICE_TABLES.google;

/**
 * Each Gemini picture model's own shapes, sizes and transparency (D606), from
 * Google's image-generation page: the tool, its checks and Settings → Image
 * offer the drawing model's, and Nano Banana 3 draws a transparent background
 * itself, measured, where the rest are drawn on green and cut out.
 */

const REAL_FETCH = globalThis.fetch;
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
// Made from pieces, so no line here reads as a real key to a secret scan.
const KEY = `AQ.${'Ab8'}${'q'.repeat(40)}wxyz`;

/** A Google key that draws with `model`, and records what it was asked. */
function keyDrawing(model, { data } = {}) {
  const asked = [];
  return {
    asked,
    name: 'google-studio',
    type: 'gemini-key',
    supportsTools: true,
    pictureModels: () => [model],
    picturesPerRequest: () => 4,
    async generateImage(args) {
      asked.push(args);
      return { data: data ?? encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 0) }), mediaType: 'image/png', model };
    },
  };
}

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-gemini-models-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('each Gemini picture model has its own shapes, sizes and transparency; one not known has everything, as before', () => {
  const spec = (m) => { const s = geminiSpec(m); return [s.known, s.ratios.length, s.resolutions.join('/'), s.transparent]; };
  assert.deepEqual(spec('gemini-nano-banana-3'), [true, 14, '1K/2K/4K/8K', 'native']);
  assert.deepEqual(spec('gemini-nano-banana-2.1'), [true, 14, '1K/2K/4K', 'emulated']);
  assert.deepEqual(spec('gemini-3.1-flash-image'), [true, 14, '512/1K/2K/4K', 'emulated']);
  assert.deepEqual(spec('gemini-3.1-flash-image-preview'), [true, 14, '512/1K/2K/4K', 'emulated'], 'a preview id reads as its model');
  assert.deepEqual(spec('gemini-3-pro-image'), [true, 10, '1K/2K/4K', 'emulated']);
  assert.deepEqual(spec('nano-banana-pro-preview'), [true, 10, '1K/2K/4K', 'emulated']);
  assert.deepEqual(spec('models/gemini-2.5-flash-image'), [true, 10, '', 'emulated'], 'no sizes; a models/ prefix is read past');
  // Not Nano Banana 3: a later 3.x is not known yet.
  assert.deepEqual(spec('gemini-nano-banana-3.1'), [false, 14, '512/1K/2K/4K', 'emulated']);
  assert.deepEqual(spec('gemini-3.1-flash-lite-image'), [false, 14, '512/1K/2K/4K', 'emulated'], 'no table on the page for Lite');
  assert.deepEqual(spec(null), [false, 14, '512/1K/2K/4K', 'emulated']);
  assert.deepEqual(geminiSpec('gemini-3-pro-image').ratios, GEMINI_RATIOS_10);
  assert.ok(!GEMINI_RATIOS_10.some((r) => ['1:4', '4:1', '1:8', '8:1'].includes(r)), 'none narrower than 9:16 or wider than 21:9');
  assert.equal(GEMINI_MAX_REFERENCES, 14);
});

test('the tool offers the drawing model\'s values: the chat\'s choice, else the key\'s first ticked', () => {
  const props = (provider, model = null) => imageTool(provider, { model }).input_schema.properties;
  const nb3 = props(keyDrawing('gemini-nano-banana-3'));
  assert.deepEqual(nb3.resolution.enum, ['1K', '2K', '4K', '8K']);
  assert.match(nb3.resolution.description, /1K, 2K, 4K, 8K; 1K is the default\. Larger takes longer\./);
  assert.match(nb3.transparent_background.description, /drawn transparent by the image model itself/);
  assert.equal(nb3.reference_images.maxItems, 14);
  assert.deepEqual(nb3.aspect_ratio.enum, GEMINI_RATIOS);

  const pro = props(keyDrawing('gemini-nano-banana-3'), 'gemini-3-pro-image');
  assert.deepEqual(pro.aspect_ratio.enum, GEMINI_RATIOS_10, 'the chat\'s chosen model wins over the key\'s first');
  assert.deepEqual(pro.resolution.enum, ['1K', '2K', '4K']);
  assert.match(pro.transparent_background.description, /drawn on flat green and cut out/);

  assert.equal(props(keyDrawing('gemini-2.5-flash-image')).resolution, undefined, 'no sizes, no resolution');
  // A sign-in names its model on the server: everything Gemini takes, as before.
  const sub = props({ type: 'antigravity' });
  assert.deepEqual(sub.resolution.enum, GEMINI_RESOLUTIONS);
  assert.match(sub.resolution.description, /512 on Gemini 3\.1 Flash Image only/);
  assert.equal(drawingModel({ type: 'antigravity' }), null);
});

test('a value the drawing model does not take is refused, naming the model; transparency is cut out only where not native', () => {
  const pro = keyDrawing('gemini-3-pro-image');
  assert.match(checkParams(pro, { aspect_ratio: '1:4' }).refused, /aspect_ratio is one of 1:1, .*21:9 on gemini-3-pro-image\./);
  assert.match(checkParams(pro, { resolution: '8K' }).refused, /resolution is one of 1K, 2K, 4K on gemini-3-pro-image\./);
  assert.match(checkParams(keyDrawing('gemini-2.5-flash-image'), { resolution: '1K' }).refused, /takes no resolution on gemini-2\.5-flash-image: it draws one size for each shape/);
  assert.equal(checkParams(keyDrawing('gemini-nano-banana-3'), { resolution: '8K', aspect_ratio: '8:1' }).resolution, '8K');
  const refs = Array.from({ length: 15 }, (_, i) => `p${i}.png`);
  assert.match(checkParams(pro, { reference_images: refs }).refused, /At most 14 reference pictures on a Gemini image model/);

  assert.equal(checkParams(keyDrawing('gemini-nano-banana-3'), { transparent_background: true }).cutting, false);
  assert.equal(checkParams(keyDrawing('gemini-3.1-flash-image'), { transparent_background: true }).cutting, true);
  assert.equal(checkParams({ type: 'antigravity' }, { transparent_background: true }).cutting, true);
});

test('Nano Banana 3 is asked for the transparency itself: no green, no cut-out, said as native', async (t) => {
  const dir = home(t);
  const nb3 = keyDrawing('gemini-nano-banana-3');
  const made = await makeImage({ provider: nb3, home: dir, input: { prompt: 'an apple', transparent_background: true } });
  assert.equal(made.payload.status, 'created');
  assert.equal(nb3.asked[0].transparent, true);
  assert.equal(nb3.asked[0].prompt, 'an apple', 'no green-screen words');
  assert.equal(made.payload.transparent, 'native');
  assert.doesNotMatch(made.note, /cut out/);

  const flash = keyDrawing('gemini-3.1-flash-image');
  await makeImage({ provider: flash, home: dir, input: { prompt: 'an apple', transparent_background: true } });
  assert.equal(flash.asked[0].transparent, false);
  assert.ok(flash.asked[0].prompt.endsWith(CUTOUT_PROMPT), 'drawn on green, as before');
});

test('the key\'s request: imageConfig.background "transparent" when asked, 8K as imageSize, and a longer wait for 4K and 8K', async (t) => {
  const dir = home(t);
  const listed = [
    { name: 'models/gemini-nano-banana-3', displayName: 'Nano Banana 3', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536, outputTokenLimit: 65536 },
  ];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]).toString('base64');
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith(GEMINI)) return REAL_FETCH(url, init);
    seen.push({ url: href, body: init.body ? JSON.parse(init.body) : null });
    if (href.startsWith(`${GEMINI}/models?`)) return Response.json({ models: listed });
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }], modelVersion: 'gemini-nano-banana-3' });
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  const models = await fetchKeyModels(KEY, { vendor: 'google' });
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: KEY, addedAt: 1, checkedAt: 1, status: 'ok', models }, { home: dir });
  const provider = createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });

  await provider.generateImage({ prompt: 'an apple', transparent: true, resolution: '8K', model: 'gemini-nano-banana-3' });
  const call = seen.find((s) => s.url.endsWith(':generateContent'));
  assert.equal(call.url, `${GEMINI}/models/gemini-nano-banana-3:generateContent`);
  assert.deepEqual(call.body.generationConfig, { responseModalities: ['IMAGE'], imageConfig: { imageSize: '8K', background: 'transparent' } });
  await provider.generateImage({ prompt: 'an apple', model: 'gemini-nano-banana-3' });
  assert.deepEqual(seen.at(-1).body.generationConfig, { responseModalities: ['IMAGE'] }, 'not asked, not sent');

  assert.equal(KEY_IMAGE_TIMEOUT_MS, 120_000);
  assert.ok(KEY_IMAGE_LARGE_TIMEOUT_MS >= 300_000, 'Google: "300 seconds or higher" for 4K and 8K');
  const src = readFileSync(new URL('../src/providers/antigravity.js', import.meta.url), 'utf8');
  assert.match(src, /const waitMs = svg \|\| all \|\| resolution === '4K' \|\| resolution === '8K' \? KEY_IMAGE_LARGE_TIMEOUT_MS : KEY_IMAGE_TIMEOUT_MS;/);
});

test('Settings → Image: the Gemini column is the drawing model\'s, named; with none, every value and where each applies', () => {
  const row = (table, name) => table.find((r) => r.name === name).gemini;
  const nb3 = imageParamsTable(undefined, { geminiModel: 'gemini-nano-banana-3' });
  assert.deepEqual(row(nb3, 'resolution').values, ['1K', '2K', '4K', '8K']);
  assert.match(row(nb3, 'transparent_background').note, /^native on gemini-nano-banana-3; saved as PNG$/);
  assert.deepEqual(row(nb3, 'reference_images').values, ['up to 14']);
  const old = imageParamsTable(undefined, { geminiModel: 'gemini-2.5-flash-image' });
  assert.deepEqual(row(old, 'resolution'), { default: 'one size per shape', values: [], note: 'no sizes on gemini-2.5-flash-image' });
  assert.deepEqual(row(old, 'aspect_ratio').values, GEMINI_RATIOS_10);
  const any = imageParamsTable();
  assert.match(row(any, 'resolution').note, /8K on Nano Banana 3 only/);
  assert.match(row(any, 'transparent_background').note, /native on Nano Banana 3; elsewhere emulated/);

  const params = pictureParams({ offered: true, model: null, imageProvider: keyDrawing('gemini-nano-banana-3') });
  assert.equal(params.model, 'gemini-nano-banana-3');
  assert.deepEqual(row(params.params, 'resolution').values, ['1K', '2K', '4K', '8K']);
  const panel = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panel, /info\.family === 'gemini' && info\.model \? `Google key · \$\{info\.model\}`/);
});

test('Settings → Image: Format is png or jpeg on every Gemini model, svg too on Nano Banana 3 through a Google key (D644, D646)', () => {
  const format = (table) => table.find((r) => r.name === 'output_format').gemini;
  const key = pictureParams({ offered: true, model: null, imageProvider: keyDrawing('gemini-nano-banana-3') });
  assert.deepEqual(format(key.params).values, ['png', 'jpeg', 'svg']);
  assert.equal(format(key.params).default, 'jpeg', 'what it sends when none is asked, measured');
  assert.equal(format(key.params).note, 'asked of Google; PNG when transparent, as JPEG has none; svg on gemini-nano-banana-3: an SVG beside the PNG, nested groups,'
    + ' words kept as text; one picture a call, no mask, no transparent background; through a Google key only');
  const signIn = imageParamsTable(undefined, { geminiModel: 'gemini-nano-banana-3', svg: false });
  assert.deepEqual(format(signIn), {
    default: 'as returned', values: ['png', 'jpeg'],
    note: 'converted by the agent: a sign-in takes no format; PNG when transparent, as JPEG has none; JPEG from Antigravity; svg on gemini-nano-banana-3 through a Google key only, not a sign-in',
  });
  const other = pictureParams({ offered: true, model: null, imageProvider: keyDrawing('gemini-nano-banana-2.1') });
  assert.deepEqual(format(other.params), { default: 'jpeg', values: ['png', 'jpeg'], note: 'asked of Google; PNG when transparent, as JPEG has none' });
  const flash25 = pictureParams({ offered: true, model: null, imageProvider: keyDrawing('gemini-2.5-flash-image') });
  assert.equal(format(flash25.params).default, 'png');
  assert.match(format(flash25.params).note, /^jpeg on gemini-2\.5-flash-image converted by the agent: it sends PNG whatever is asked/);
  const any = format(imageParamsTable());
  assert.deepEqual([any.default, any.values], ['as returned', ['png', 'jpeg']]);
  assert.match(any.note, /JPEG from Antigravity; svg on Nano Banana 3 through a Google key only$/);
});

test('Nano Banana 3 is priced from the pricing page, 8K its own', () => {
  assert.deepEqual(GOOGLE['gemini-nano-banana-3'].perImage, { '1K': 0.0336, '2K': 0.0504, '4K': 0.113, '8K': 0.3402 });
  assert.deepEqual([GOOGLE['gemini-nano-banana-3'].in, GOOGLE['gemini-nano-banana-3'].textOut, GOOGLE['gemini-nano-banana-3'].out], [1.5, 7.5, 30]);
  // The pricing page's 4K for 2.1, checked against it (the image page's token table says less).
  assert.equal(GOOGLE['gemini-nano-banana-2.1'].perImage['4K'], 0.113);
});
