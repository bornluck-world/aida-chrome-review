import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { imageTool, checkParams, makeImage, svgOffered, SVG_REFUSED } from '../src/chat/images.js';
import { encodePng } from '../src/chat/cutout.js';

/**
 * An SVG from `generate_image` (D644): Nano Banana 3 through a Google key
 * draws it beside its PNG (Google's `SVG_LAYERING`, as the drawboard asks,
 * D622). Nowhere else: OpenRouter lists no SVG for the model and passes no
 * Google option on, and a sign-in's backend is not known to take it.
 */

const PNG = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 0) });
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><g id="apple"><circle cx="1" cy="1" r="1"/></g></svg>');

/** A Google key drawing with `model`, recording what it was asked; with an SVG when asked for one. */
function keyDrawing(model, { type = 'gemini-key' } = {}) {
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
      return { data: PNG, mediaType: 'image/png', model, ...(args.svg ? { svg: SVG } : {}) };
    },
  };
}

/** An OpenRouter key drawing with Nano Banana 3, its parameters as OpenRouter lists them on 2026-12-15. */
function openrouterDrawing() {
  return {
    name: 'openrouter-x',
    type: 'openrouter-key',
    supportsTools: true,
    pictureModels: () => ['google/gemini-nano-banana-3'],
    imageParamsOf: () => ({
      resolution: { type: 'enum', values: ['1K', '2K', '4K', '8K'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
      background: { type: 'enum', values: ['auto', 'transparent', 'opaque'] },
      n: { type: 'range', min: 1, max: 1 },
      input_references: { type: 'range', min: 0, max: 14 },
    }),
    async generateImage() { throw new Error('not sent'); },
  };
}

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-image-svg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const props = (provider, model = null) => imageTool(provider, { model }).input_schema.properties;

test('the tool offers an SVG on Nano Banana 3 through a Google key, and nowhere else', () => {
  const nb3 = props(keyDrawing('gemini-nano-banana-3'));
  assert.deepEqual(nb3.output_format.enum, ['png', 'jpeg', 'svg']);
  assert.match(nb3.output_format.description, /nested groups with short readable ids, words kept as text/);
  assert.match(nb3.output_format.description, /One picture a call, no mask and no transparent background/);
  assert.equal(svgOffered(keyDrawing('gemini-nano-banana-3')), true);

  // png or jpeg elsewhere (D646), no svg.
  assert.deepEqual(props(keyDrawing('gemini-nano-banana-2.1')).output_format.enum, ['png', 'jpeg'], 'another Gemini model');
  assert.deepEqual(props(keyDrawing('gemini-nano-banana-3'), 'gemini-3-pro-image').output_format.enum, ['png', 'jpeg'], 'the chat chose another');
  assert.deepEqual(props(keyDrawing('gemini-nano-banana-3', { type: 'antigravity' })).output_format.enum, ['png', 'jpeg'], 'a sign-in');
  assert.deepEqual(props(openrouterDrawing()).output_format.enum, ['png', 'jpeg'], 'OpenRouter lists no format for it: converted');
  assert.equal(svgOffered(openrouterDrawing()), false);
});

test('svg is checked: on Nano Banana 3 it is the SVG flag, with no transparency; elsewhere it says where one can be had', () => {
  const nb3 = keyDrawing('gemini-nano-banana-3');
  const asked = checkParams(nb3, { prompt: 'x', output_format: 'svg' });
  assert.equal(asked.svg, true);
  assert.equal(asked.outputFormat, null, 'not sent to Google as a file type');
  const png = checkParams(nb3, { prompt: 'x', output_format: 'png' });
  assert.equal(png.svg, undefined);
  assert.equal(png.refused, undefined);
  assert.match(checkParams(nb3, { prompt: 'x', output_format: 'webp' }).refused, /output_format is png, jpeg or svg/);
  assert.match(checkParams(nb3, { prompt: 'x', output_format: 'svg', transparent_background: true }).refused, /without a transparent background/);

  assert.equal(checkParams(keyDrawing('gemini-nano-banana-2.1'), { prompt: 'x', output_format: 'svg' }).refused, SVG_REFUSED);
  assert.equal(checkParams(keyDrawing('gemini-nano-banana-3', { type: 'antigravity' }), { prompt: 'x', output_format: 'svg' }).refused, SVG_REFUSED);
  assert.equal(checkParams(openrouterDrawing(), { prompt: 'x', output_format: 'svg' }).refused, SVG_REFUSED);
  assert.match(SVG_REFUSED, /Nano Banana 3 makes one through a Google key, gpt-image-2\.6 Sunburst and Flare through an OpenAI key; through OpenRouter only its vector models \(Recraft's\) do/);
  assert.equal(checkParams(keyDrawing('gemini-nano-banana-2.1'), { prompt: 'x', output_format: 'png' }).convertTo, 'png', 'png on any Gemini model (D646)');
});

test('asked for, Google is asked for the SVG with the drawboard\'s words; both files are kept and said', async (t) => {
  const dir = home(t);
  const provider = keyDrawing('gemini-nano-banana-3');
  const result = await makeImage({ provider, input: { prompt: 'A red apple icon', output_format: 'svg', aspect_ratio: '1:1' }, home: dir });
  assert.equal(provider.asked.length, 1);
  const [args] = provider.asked;
  assert.equal(args.svg, true);
  assert.equal(args.outputFormat, undefined);
  assert.equal(args.transparent, false);
  assert.match(args.prompt, /^A red apple icon\n\nStructure the SVG as nested groups/);

  const { payload, image, note } = result;
  assert.equal(payload.status, 'created');
  assert.ok(payload.svg.endsWith('.svg'));
  assert.deepEqual(readFileSync(payload.svg), SVG, 'the SVG as it came');
  assert.ok(existsSync(payload.path), 'and its PNG');
  assert.match(payload.detail, /^Its SVG is .+\.svg, beside the PNG; the user can download it from the picture's card\./);
  assert.equal(image.svg, payload.svg);
  assert.ok(image.svgStored.endsWith('.svg'));
  assert.equal(image.svgName, 'a-red-apple-icon.svg');
  assert.match(note, /· SVG ·/);

  const plain = await makeImage({ provider, input: { prompt: 'A pear' }, home: dir });
  assert.equal(provider.asked[1].svg, undefined, 'a PNG alone unless asked');
  assert.equal(provider.asked[1].prompt, 'A pear');
  assert.equal(plain.payload.svg, undefined);
  assert.equal(plain.image.svgStored, undefined);
});

test('an SVG is one picture a call and takes no mask, refused before anything is sent', async (t) => {
  const dir = home(t);
  const provider = keyDrawing('gemini-nano-banana-3');
  const many = await makeImage({ provider, input: { prompt: 'x', output_format: 'svg', count: 2 }, home: dir });
  assert.equal(many.payload.status, 'refused');
  assert.match(many.payload.detail, /one picture a call/);
  const masked = await makeImage({ provider, input: { prompt: 'x', output_format: 'svg', reference_images: ['a.png'], mask_image: 'm.png' }, home: dir });
  assert.equal(masked.payload.status, 'refused');
  assert.match(masked.payload.detail, /An SVG takes no mask/);
  assert.equal(provider.asked.length, 0);
});

test('the drawboard\'s own SVG call is unchanged: its prompt is not wrapped twice', async (t) => {
  const dir = home(t);
  const provider = keyDrawing('gemini-nano-banana-3');
  await makeImage({ provider, input: { prompt: 'Already worded for an SVG' }, home: dir, svg: true });
  assert.equal(provider.asked[0].svg, true);
  assert.equal(provider.asked[0].prompt, 'Already worded for an SVG');
});
