import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkParams, imageTool, makeImage, pictureParams, imageTypeOf } from '../src/chat/images.js';
import { GEMINI_FORMATS, imageParamsTable, openrouterGemini, openrouterSpec } from '../src/chat/image-params.js';
import { convertPicture, JPEG_QUALITY } from '../src/chat/convert.js';
import { encodePng, decodePng } from '../src/chat/cutout.js';
import { decodePicture } from '../src/chat/mask-paste.js';
import { writeKey, fetchKeyModels } from '../src/providers/api-keys.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';

/**
 * PNG or JPEG on every Gemini picture model (D646): asked of Google through a
 * key (`responseFormat.image.mimeType`), and converted by the agent where it is
 * not followed — Gemini 2.5 Flash Image sends PNG whatever is asked, a sign-in
 * takes no format, and OpenRouter lists none for a Gemini model.
 */

const REAL_FETCH = globalThis.fetch;
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
// Made from pieces, so no line here reads as a real key to a secret scan.
const KEY = `AQ.${'Ab8'}${'q'.repeat(40)}wxyz`;

/** A 16×16 picture: a red left half, a blue right half, opaque. */
function halves() {
  const data = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < 256; i += 1) {
    const left = i % 16 < 8;
    data.set(left ? [220, 30, 30, 255] : [30, 30, 220, 255], i * 4);
  }
  return { width: 16, height: 16, data };
}
const PNG = encodePng(halves());
const JPEG = convertPicture(PNG, 'image/png', 'jpeg').data;

const pixel = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
const near = (a, b, by = 24) => a.every((v, i) => Math.abs(v - b[i]) <= by);

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-image-formats-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A Google key (or a sign-in) drawing with `model`, sending `data` whatever it is asked, and recording what it was asked. */
function geminiDrawing(model, { type = 'gemini-key', data = PNG } = {}) {
  const asked = [];
  return {
    asked,
    name: 'google-studio',
    type,
    supportsTools: true,
    pictureModels: () => [model],
    picturesPerRequest: () => 4,
    async generateImage(args) {
      asked.push(args);
      return { data, mediaType: imageTypeOf(data), model };
    },
  };
}

/** An OpenRouter key drawing with `model`, its parameters as OpenRouter lists a Gemini model's on 2026-12-15: no format. */
function openrouterDrawing(model = 'google/gemini-nano-banana-3', { data = JPEG, params = null } = {}) {
  const asked = [];
  return {
    asked,
    name: 'openrouter-x',
    type: 'openrouter-key',
    supportsTools: true,
    pictureModels: () => [model],
    imageParamsOf: () => params ?? ({
      resolution: { type: 'enum', values: ['1K', '2K', '4K', '8K'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
      background: { type: 'enum', values: ['auto', 'transparent', 'opaque'] },
      n: { type: 'range', min: 1, max: 1 },
      input_references: { type: 'range', min: 0, max: 14 },
    }),
    async generateImage(args) {
      asked.push(args);
      return { data, mediaType: imageTypeOf(data), model };
    },
  };
}

test('a picture is converted to the format asked: PNG to JPEG at quality 92, JPEG to PNG from its pixels', () => {
  assert.equal(JPEG_QUALITY, 92);
  assert.equal(imageTypeOf(JPEG), 'image/jpeg');
  const fromJpeg = decodePicture(JPEG, 'image/jpeg');
  assert.deepEqual([fromJpeg.width, fromJpeg.height], [16, 16]);
  assert.ok(near(pixel(fromJpeg, 2, 8), [220, 30, 30, 255]), `red stays red: ${pixel(fromJpeg, 2, 8)}`);
  assert.ok(near(pixel(fromJpeg, 13, 8), [30, 30, 220, 255]), `blue stays blue: ${pixel(fromJpeg, 13, 8)}`);

  const back = convertPicture(JPEG, 'image/jpeg', 'png');
  assert.deepEqual([back.mediaType, back.converted], ['image/png', true]);
  assert.deepEqual(decodePng(back.data).data, fromJpeg.data, 'the JPEG\'s pixels, losslessly');

  assert.deepEqual(convertPicture(PNG, 'image/png', 'png'), { data: PNG, mediaType: 'image/png', converted: false }, 'already so: untouched');
  assert.equal(convertPicture(PNG, 'image/png', null).converted, false);
  assert.match(convertPicture(Buffer.from('nope'), 'image/webp', 'png').failed, /image\/webp is not read here/);

  // Transparency is laid on white, as a JPEG has none.
  const clear = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 0) });
  const flat = decodePicture(convertPicture(clear, 'image/png', 'jpeg').data, 'image/jpeg');
  assert.ok(near(pixel(flat, 4, 4), [255, 255, 255, 255], 4), `white, not black: ${pixel(flat, 4, 4)}`);
});

test('the tool offers png or jpeg on every Gemini model and route; jpeg with a transparent background is refused', () => {
  assert.deepEqual(GEMINI_FORMATS, ['png', 'jpeg']);
  const formats = (provider) => imageTool(provider).input_schema.properties.output_format?.enum;
  for (const model of ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image', 'gemini-2.5-flash-image']) {
    assert.deepEqual(formats(geminiDrawing(model)), ['png', 'jpeg'], model);
  }
  assert.deepEqual(formats(geminiDrawing('gemini-nano-banana-3')), ['png', 'jpeg', 'svg'], 'svg on Nano Banana 3 through a key (D644)');
  assert.deepEqual(formats(geminiDrawing('gemini-3.1-flash-image', { type: 'antigravity' })), ['png', 'jpeg'], 'a sign-in');
  assert.match(imageTool(geminiDrawing('gemini-3-pro-image')).input_schema.properties.output_format.description, /no transparent background in a JPEG/);

  const key = geminiDrawing('gemini-3-pro-image');
  assert.deepEqual([checkParams(key, { output_format: 'jpeg' }).outputFormat, checkParams(key, { output_format: 'jpeg' }).convertTo], ['jpeg', 'jpeg']);
  assert.equal(checkParams(key, {}).convertTo, undefined, 'not asked: as returned');
  assert.match(checkParams(key, { output_format: 'jpeg', transparent_background: true }).refused, /^JPEG has no transparency/);
  assert.equal(checkParams(key, { output_format: 'png', transparent_background: true }).refused, undefined);
  assert.match(checkParams(key, { output_format: 'webp' }).refused, /^output_format is png or jpeg\.$/);
  assert.match(checkParams(key, { output_format: 'jpeg', output_compression: 80 }).refused, /takes no output_compression/, 'no compression on Gemini');
});

test('through a Google key, the format is asked of Google as responseFormat.image.mimeType; not with an SVG, not unasked', async (t) => {
  const dir = home(t);
  const listed = [
    { name: 'models/gemini-3.1-flash-image', displayName: 'Nano Banana 2', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536, outputTokenLimit: 65536 },
  ];
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith(GEMINI)) return REAL_FETCH(url, init);
    seen.push({ url: href, body: init.body ? JSON.parse(init.body) : null });
    if (href.startsWith(`${GEMINI}/models?`)) return Response.json({ models: listed });
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/jpeg', data: JPEG.toString('base64') } }] } }] });
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  const models = await fetchKeyModels(KEY, { vendor: 'google' });
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: KEY, addedAt: 1, checkedAt: 1, status: 'ok', models }, { home: dir });
  const provider = createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });
  const sent = () => seen.at(-1).body.generationConfig;

  await provider.generateImage({ prompt: 'an apple', model: 'gemini-3.1-flash-image', outputFormat: 'png' });
  assert.deepEqual(sent(), { responseModalities: ['IMAGE'], responseFormat: { image: { mimeType: 'IMAGE_PNG' } } });
  await provider.generateImage({ prompt: 'an apple', model: 'gemini-3.1-flash-image', outputFormat: 'jpeg', aspectRatio: '1:1' });
  assert.deepEqual(sent(), { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1' }, responseFormat: { image: { mimeType: 'IMAGE_JPEG' } } });
  await provider.generateImage({ prompt: 'an apple', model: 'gemini-3.1-flash-image' });
  assert.deepEqual(sent(), { responseModalities: ['IMAGE'] }, 'not asked, not sent');
  // The stub sends no SVG, so this one is refused afterwards: what was sent is what counts.
  await provider.generateImage({ prompt: 'an apple', model: 'gemini-3.1-flash-image', outputFormat: 'png', svg: true }).catch(() => {});
  assert.equal(sent().responseFormat, undefined, 'an SVG\'s answer is left as Google sends it');
});

test('what comes back in another format is saved as asked, and the model is told; what matches is untouched', async (t) => {
  const dir = home(t);
  // Gemini 2.5 Flash Image sends a PNG whatever is asked (measured).
  const flash25 = geminiDrawing('gemini-2.5-flash-image', { data: PNG });
  const jpeg = await makeImage({ provider: flash25, input: { prompt: 'a red and blue square', output_format: 'jpeg' }, home: dir });
  assert.equal(flash25.asked[0].outputFormat, 'jpeg', 'asked of Google all the same');
  assert.equal(jpeg.payload.status, 'created');
  assert.equal(jpeg.payload.mediaType, 'image/jpeg');
  assert.match(jpeg.payload.path, /\.jpg$/);
  assert.equal(imageTypeOf(readFileSync(jpeg.payload.path)), 'image/jpeg');
  assert.match(jpeg.payload.detail, /The image model sent a PNG; the agent saved it as a JPEG\./);
  assert.deepEqual([jpeg.payload.width, jpeg.payload.height], [16, 16]);

  // A sign-in sends JPEG and takes no format.
  const signIn = geminiDrawing('gemini-3.1-flash-image', { type: 'antigravity', data: JPEG });
  const png = await makeImage({ provider: signIn, input: { prompt: 'a red and blue square', output_format: 'png' }, home: dir });
  assert.equal(png.payload.mediaType, 'image/png');
  assert.match(png.payload.path, /\.png$/);
  assert.match(png.payload.detail, /The image model sent a JPEG; the agent saved it as a PNG\./);

  const same = await makeImage({ provider: geminiDrawing('gemini-3-pro-image', { data: JPEG }), input: { prompt: 'x', output_format: 'jpeg' }, home: dir });
  assert.equal(same.payload.mediaType, 'image/jpeg');
  assert.equal(readFileSync(same.payload.path).equals(JPEG), true, 'the bytes Google sent');
  assert.doesNotMatch(same.payload.detail, /the agent saved it/);

  const several = await makeImage({ provider: geminiDrawing('gemini-2.5-flash-image', { data: PNG }), input: { prompt: 'x', output_format: 'jpeg', count: 2 }, home: dir });
  assert.deepEqual(several.payload.pictures.map((p) => p.mediaType), ['image/jpeg', 'image/jpeg']);
  assert.equal(several.payload.detail.match(/the agent saved it as a JPEG/g).length, 1, 'said once');
});

test('OpenRouter: a Gemini model, which lists no format, is offered png or jpeg, not sent the format, and converted', async (t) => {
  assert.equal(openrouterGemini('google/gemini-3-pro-image'), true);
  assert.equal(openrouterGemini('acme/sketch-1'), false);
  const nb3 = openrouterDrawing();
  assert.deepEqual(imageTool(nb3).input_schema.properties.output_format.enum, ['png', 'jpeg']);
  const asked = checkParams(nb3, { output_format: 'png' });
  assert.deepEqual([asked.outputFormat, asked.convertTo], [null, 'png'], 'not sent: OpenRouter lists no format for it');
  assert.match(checkParams(nb3, { output_format: 'jpeg', transparent_background: true }).refused, /^JPEG has no transparency/);
  assert.match(checkParams(nb3, { output_format: 'webp' }).refused, /^output_format is one of png, jpeg\.$/);

  // Another model that lists none takes none, as before.
  const other = openrouterDrawing('acme/sketch-1', { params: { n: { type: 'range', min: 1, max: 1 } } });
  assert.equal(imageTool(other).input_schema.properties.output_format, undefined);
  assert.match(checkParams(other, { output_format: 'png' }).refused, /takes no output_format/);

  const dir = home(t);
  const made = await makeImage({ provider: nb3, input: { prompt: 'x', output_format: 'png' }, home: dir });
  assert.equal(nb3.asked[0].outputFormat, undefined, 'not sent');
  assert.equal(made.payload.mediaType, 'image/png');
  assert.match(made.payload.detail, /sent a JPEG; the agent saved it as a PNG/);
});

test('Settings → Image: OpenRouter\'s Format cell for a Gemini model says png or jpeg, converted', () => {
  const format = (params) => params.find((r) => r.name === 'output_format').openrouter;
  const route = { offered: true, model: 'google/gemini-3-pro-image', imageProvider: openrouterDrawing('google/gemini-3-pro-image') };
  assert.deepEqual(format(pictureParams(route).params), {
    default: 'model’s choice', values: ['png', 'jpeg'], note: 'converted by the agent: OpenRouter lists no format for this model',
  });
  assert.equal(format(imageParamsTable({ ...openrouterSpec({}), convertFormats: false })), null, 'another model listing none: none');
});

test('Settings → Image: OpenAI\'s Format cell by route and model — masks on a key, untried on a sign-in, gif and svg on 2.6 (D647)', () => {
  const format = (route) => pictureParams({ offered: true, ...route }).params.find((r) => r.name === 'output_format').openai;
  const key = (model) => ({ imageProvider: { type: 'codex-key', pictureModels: () => [model] } });
  assert.deepEqual(format(key('gpt-image-2.5-flare')), {
    default: 'png', values: ['png', 'jpeg', 'webp'], note: 'transparent needs png or webp; a masked edit is saved as PNG',
  });
  assert.equal(format(key('gpt-image-2.6-sunburst')).note,
    'transparent needs png or webp; a masked edit is saved as PNG; gif and svg on gpt-image-2.6-sunburst through OpenAI\'s preview access: not offered yet');
  assert.match(format(key('gpt-image-2.6-flare')).note, /gif and svg on gpt-image-2\.6-flare/);
  assert.equal(format({ type: 'codex' }).note, 'transparent needs png or webp; sent to a Codex sign-in, untried there');
  assert.match(imageParamsTable().find((r) => r.name === 'output_format').openai.note, /gif and svg on gpt-image-2\.6 Sunburst and Flare/);
  // The tool still offers the three: gif and svg are not offered yet.
  assert.deepEqual(imageTool({ type: 'codex-key', pictureModels: () => ['gpt-image-2.6-sunburst'] }).input_schema.properties.output_format.enum, ['png', 'jpeg', 'webp']);
});
