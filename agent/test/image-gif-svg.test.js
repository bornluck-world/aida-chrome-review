import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkParams, imageTool, makeImage, pictureParams, SVG_REFUSED } from '../src/chat/images.js';
import { gifFrameSize, imageParamsTable, openaiFormats, OPENAI_SVG_AUTHOR } from '../src/chat/image-params.js';
import { writeKey } from '../src/providers/api-keys.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { readDownloads } from '../src/downloads.js';

/**
 * An animated GIF and an SVG from gpt-image-2.6 Sunburst and Flare through an
 * OpenAI key (D648), measured on a key 2026-12-15: a GIF's frames are drawn on
 * one sheet, so a frame is at most 960 px and fewer pixels the more frames;
 * an SVG needs `svg.model`, the text model that writes it, and comes back as
 * the SVG alone. Nothing here reaches OpenAI.
 */

const REAL_FETCH = globalThis.fetch;
// Made from pieces, so no line here reads as a real key to a secret scan.
const SK = 'sk-';
const SECRET = `${SK}proj-testkey-${'0'.repeat(24)}abcd`;
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0xc0, 0x03, 0xc0, 0x03, 0, 0, 0]), Buffer.from([0x3b])]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><circle cx="1" cy="1" r="1" fill="red"/></svg>');

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-gif-svg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An OpenAI key (or a sign-in) drawing with `model`, sending `data` as `mediaType`, recording what it was asked. */
function openaiDrawing(model, { type = 'codex-key', data = GIF, mediaType = 'image/gif' } = {}) {
  const asked = [];
  return {
    asked,
    name: 'openai-x',
    type,
    supportsTools: true,
    pictureModels: () => [model],
    picturesPerRequest: () => 4,
    async generateImage(args) {
      asked.push(args);
      return { data, mediaType, model };
    },
  };
}

test('a GIF frame fits OpenAI\'s frame sheet: at most 960 px, fewer pixels past 8 and 9 frames, the shape kept', () => {
  assert.equal(gifFrameSize(null, 2), '960x960', 'measured: drawn');
  assert.equal(gifFrameSize('16:9', 9), '960x544', 'measured: drawn');
  assert.equal(gifFrameSize('1:1', 9), '960x960');
  assert.equal(gifFrameSize('1:1', 16), '720x720', '960 square at 16 was refused (3840×3840, over the budget)');
  assert.equal(gifFrameSize('9:16', 4), '544x960');
  for (const frames of [2, 8, 9, 10, 16]) {
    for (const ratio of ['1:1', '16:9', '9:16', '21:9', '3:2']) {
      const [w, h] = gifFrameSize(ratio, frames).split('x').map(Number);
      const cells = frames <= 8 ? 8 : frames <= 9 ? 9 : 16;
      assert.ok(Math.max(w, h) <= 960 && w * h * cells <= 8_294_400 && w % 16 === 0 && h % 16 === 0, `${ratio} ${frames}: ${w}x${h}`);
    }
  }
});

test('the tool offers gif and svg, with the frames, on gpt-image-2.6 through an OpenAI key, and nowhere else', () => {
  const props = (provider) => imageTool(provider).input_schema.properties;
  for (const model of ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare']) {
    const p = props(openaiDrawing(model));
    assert.deepEqual(p.output_format.enum, ['png', 'jpeg', 'webp', 'gif', 'svg'], model);
    assert.deepEqual([p.frame_count.minimum, p.frame_count.maximum], [2, 16]);
    assert.equal(p.frame_duration_ms.minimum, 20);
    assert.match(p.output_format.description, new RegExp(`written as vector shapes by ${OPENAI_SVG_AUTHOR.replace('.', '\\.')}`));
  }
  const older = props(openaiDrawing('gpt-image-2.5-sunburst'));
  assert.deepEqual(older.output_format.enum, ['png', 'jpeg', 'webp']);
  assert.equal(older.frame_count, undefined);
  assert.deepEqual(props(openaiDrawing('gpt-image-2.6-sunburst', { type: 'codex' })).output_format.enum, ['png', 'jpeg', 'webp'], 'a sign-in: untried');
  assert.deepEqual(openaiFormats('gpt-image-2.6-flare', 'sign-in'), ['png', 'jpeg', 'webp']);
});

test('gif and svg are checked: one picture, no mask, no transparency, no compression; frames only with a GIF; svg from the prompt alone', async (t) => {
  const p26 = openaiDrawing('gpt-image-2.6-sunburst');
  const gif = checkParams(p26, { output_format: 'gif', frame_count: 12, frame_duration_ms: 120, aspect_ratio: '16:9' });
  assert.deepEqual([gif.outputFormat, gif.motion, gif.frames, gif.frameMs], ['gif', 'gif', 12, 120]);
  assert.equal(checkParams(p26, { output_format: 'svg' }).motion, 'svg');
  const refused = (input, provider = p26) => checkParams(provider, input).refused;
  assert.match(refused({ output_format: 'gif', transparent_background: true }), /^An animated GIF is drawn without a transparent background/);
  assert.match(refused({ output_format: 'svg', transparent_background: true }), /^An SVG is drawn without a transparent background/);
  // Left out and said, not refused (D666): a model that fills every field asked the same again.
  assert.deepEqual(checkParams(p26, { output_format: 'gif', output_compression: 50 }).ignored, ['output_compression: a GIF takes none']);
  const sized = checkParams(p26, { output_format: 'gif', resolution: '2K' });
  assert.deepEqual([sized.resolution, sized.ignored], [null, ['resolution: a GIF\'s frames are sized to fit OpenAI\'s frame sheet, up to 960 px']]);
  // Of reference pictures too since D668: the edits form takes svg[model].
  assert.equal(refused({ output_format: 'svg', reference_images: ['a.png'] }), undefined);
  assert.match(refused({ output_format: 'gif', frame_count: 17 }), /frame_count is a whole number from 2 to 16/);
  assert.match(refused({ output_format: 'gif', frame_duration_ms: 10 }), /at least 20/);
  assert.match(refused({ frame_count: 4 }), /^frame_count is for an animated GIF: set output_format to gif\.$/);
  assert.match(refused({ frame_count: 4, output_format: 'gif' }, openaiDrawing('gpt-image-2.5-flare')), /output_format is one of png, jpeg, webp/);
  assert.match(refused({ frame_count: 4 }, openaiDrawing('gpt-image-2.5-flare')), /on gpt-image-2\.6 through an OpenAI key/);
  assert.equal(refused({ output_format: 'svg' }, openaiDrawing('gpt-image-2.5-flare')), SVG_REFUSED);

  const dir = home(t);
  const many = await makeImage({ provider: p26, input: { prompt: 'x', output_format: 'gif', count: 2 }, home: dir });
  assert.match(many.payload.detail, /^An animated GIF is one picture a call/);
  const masked = await makeImage({ provider: p26, input: { prompt: 'x', output_format: 'svg', mask_image: 'm.png' }, home: dir });
  assert.match(masked.payload.detail, /^An SVG takes no mask/);
  assert.equal(p26.asked.length, 0, 'nothing asked of OpenAI');
});

test('a GIF is saved as one and the model told its frames; an SVG alone is saved as an svg download, not a picture to edit from', async (t) => {
  const dir = home(t);
  const p26 = openaiDrawing('gpt-image-2.6-sunburst');
  const gif = await makeImage({ provider: p26, input: { prompt: 'a ball bouncing', output_format: 'gif', frame_count: 6, frame_duration_ms: 80 }, home: dir });
  assert.deepEqual([p26.asked[0].outputFormat, p26.asked[0].frames, p26.asked[0].frameMs], ['gif', 6, 80]);
  assert.equal(gif.payload.mediaType, 'image/gif');
  assert.match(gif.payload.path, /\.gif$/);
  assert.deepEqual([gif.payload.width, gif.payload.height], [960, 960]);
  assert.match(gif.payload.detail, /It is an animated GIF of 6 frames, 80 ms each\./);
  assert.match(gif.payload.detail, /see it play in the chat.*call generate_image again with a new prompt\./);
  assert.equal(readDownloads(dir)[gif.image.stored].kind, 'image');

  const vector = openaiDrawing('gpt-image-2.6-flare', { data: SVG, mediaType: 'image/svg+xml' });
  const svg = await makeImage({ provider: vector, input: { prompt: 'an apple', output_format: 'svg' }, home: dir });
  assert.equal(svg.payload.mediaType, 'image/svg+xml');
  assert.match(svg.payload.path, /\.svg$/);
  assert.equal(readFileSync(svg.payload.path).equals(SVG), true);
  assert.equal(readDownloads(dir)[svg.image.stored].kind, 'svg', 'not listed in Manage → Image');
  assert.match(svg.payload.detail, /It cannot be a reference picture: to change it, call generate_image again with a new prompt\./);
  assert.doesNotMatch(svg.payload.detail, /animated GIF/);
});

test('through the key: a GIF\'s frame size and frames, an SVG\'s author model, sent; an SVG comes back typed as one', async (t) => {
  const dir = home(t);
  const seen = [];
  let answer = { data: [{ b64_json: GIF.toString('base64') }], output_format: 'gif', size: '960x544' };
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    seen.push({ url: href, body: JSON.parse(init.body) });
    return Response.json(answer);
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  writeKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: [{ id: 'gpt-image-2.6-sunburst', created: 1 }] }, { home: dir });
  const provider = createCodexProvider({ name: 'openai-x', config: { home: dir, platform: true } });

  const gif = await provider.generateImage({ prompt: 'a ball', model: 'gpt-image-2.6-sunburst', outputFormat: 'gif', aspectRatio: '16:9', frames: 9, frameMs: 120 });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/images/generations');
  assert.deepEqual(seen[0].body, {
    model: 'gpt-image-2.6-sunburst', prompt: 'a ball', size: '960x544', quality: 'auto', output_format: 'gif', background: 'opaque', frame_count: 9, frame_duration_ms: 120, n: 1,
  });
  assert.equal(gif.mediaType, 'image/gif');
  await provider.generateImage({ prompt: 'a ball', model: 'gpt-image-2.6-sunburst', outputFormat: 'gif' });
  assert.equal(seen[1].body.size, '960x960', 'nine frames unasked, square');
  assert.equal('frame_count' in seen[1].body, false, 'not asked, not sent');

  answer = { data: [{ b64_json: SVG.toString('base64') }], output_format: 'svg', size: '1024x1024' };
  const svg = await provider.generateImage({ prompt: 'an apple', model: 'gpt-image-2.6-sunburst', outputFormat: 'svg' });
  assert.deepEqual(seen[2].body.svg, { model: OPENAI_SVG_AUTHOR });
  assert.equal(seen[2].body.output_format, 'svg');
  assert.equal(seen[2].body.size, 'auto');
  assert.equal(svg.mediaType, 'image/svg+xml');
});

test('Settings → Image: OpenAI\'s Format cell — gif and svg on gpt-image-2.6 through a key; masks on a key, untried on a sign-in (D647, D648)', () => {
  const format = (route) => pictureParams({ offered: true, ...route }).params.find((r) => r.name === 'output_format').openai;
  const key = (model) => ({ imageProvider: { type: 'codex-key', pictureModels: () => [model] } });
  assert.deepEqual(format(key('gpt-image-2.5-flare')), {
    default: 'png', values: ['png', 'jpeg', 'webp'], note: 'transparent needs png or webp; a masked edit is saved as PNG',
  });
  const p26 = format(key('gpt-image-2.6-sunburst'));
  assert.deepEqual(p26.values, ['png', 'jpeg', 'webp', 'gif', 'svg']);
  assert.equal(p26.note, 'transparent needs png or webp; a masked edit is saved as PNG; gif: frame_count 2–16 (9), frame_duration_ms (200),'
    + ' frames up to 960 px; svg: the SVG alone, written by gpt-5.6-luna, from the prompt or of reference pictures; each one picture, no mask, no transparency, no compression');
  assert.deepEqual(format({ type: 'codex' }), {
    default: 'png', values: ['png', 'jpeg', 'webp'], note: 'transparent needs png or webp; sent to a Codex sign-in, untried there',
  });
  const any = imageParamsTable().find((r) => r.name === 'output_format').openai;
  assert.deepEqual(any.values, ['png', 'jpeg', 'webp']);
  assert.match(any.note, /gif and svg on gpt-image-2\.6 Sunburst and Flare through an OpenAI key \(gif: frame_count/);
});

test('D657: an OpenAI key\'s picture is costed by its tokens, an SVG with its author\'s, and the card says it', async (t) => {
  const dir = home(t);
  let answer = { data: [{ b64_json: GIF.toString('base64') }], output_format: 'png', usage: { input_tokens: 24, output_tokens: 1449 } };
  globalThis.fetch = async (url, init = {}) => (String(url).startsWith('https://api.openai.com/') ? Response.json(answer) : REAL_FETCH(url, init));
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  writeKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: [{ id: 'gpt-image-2.6-flare', created: 1 }] }, { home: dir });
  const provider = createCodexProvider({ name: 'openai-x', config: { home: dir, platform: true } });
  // As measured 2026-12-29: $0.0436 for a 1K picture at medium.
  assert.equal((await provider.generateImage({ prompt: 'an apple', model: 'gpt-image-2.6-flare' })).cost.toFixed(4), '0.0436');
  answer = { ...answer, data: [{ b64_json: SVG.toString('base64') }], output_format: 'svg', usage: { input_tokens: 90, output_tokens: 1758 }, svg_usage: { input_tokens: 1599, output_tokens: 2234 } };
  const svg = await provider.generateImage({ prompt: 'a boat', model: 'gpt-image-2.6-flare', outputFormat: 'svg' });
  assert.equal(svg.cost.toFixed(4), '0.0562', 'the picture $0.053 and its author $0.003');
  answer = { data: [{ b64_json: GIF.toString('base64') }], output_format: 'png' };
  assert.equal((await provider.generateImage({ prompt: 'x', model: 'gpt-image-2.6-flare' })).cost, null, 'no usage, no cost');

  const priced = openaiDrawing('gpt-image-2.6-flare', { data: GIF, mediaType: 'image/gif' });
  priced.generateImage = async () => ({ data: GIF, mediaType: 'image/gif', model: 'gpt-image-2.6-flare', cost: 0.0436 });
  const made = await makeImage({ provider: priced, model: 'gpt-image-2.6-flare', input: { prompt: 'a ball', output_format: 'gif' }, home: dir });
  assert.equal(made.payload.cost, 0.0436);
  assert.match(made.note, / · \$0\.04 · /);
});

test('D666: a model that fills in every field (GPT-5.6 Luna, as it called) gets its GIF and SVG, told what was left out', async (t) => {
  const dir = home(t);
  const p26 = openaiDrawing('gpt-image-2.6-flare');
  const all = { count: 1, aspect_ratio: '1:1', resolution: '1K', reference_images: [], transparent_background: false, quality: 'high', mask_image: '' };
  const gif = await makeImage({ provider: p26, home: dir, input: { prompt: 'a ball', ...all, output_format: 'gif', output_compression: 90, frame_count: 12, frame_duration_ms: 1205 } });
  assert.equal(gif.payload.status, 'created');
  assert.deepEqual([p26.asked[0].outputFormat, p26.asked[0].frames, p26.asked[0].frameMs, 'resolution' in p26.asked[0], 'compression' in p26.asked[0], 'mask' in p26.asked[0]], ['gif', 12, 1205, false, false, false]);
  assert.match(gif.payload.detail, /^Left out, as they cannot apply: output_compression: a GIF takes none; resolution: a GIF's frames are sized/);
  p26.generateImage = async (args) => { p26.asked.push(args); return { data: SVG, mediaType: 'image/svg+xml', model: 'gpt-image-2.6-flare' }; };
  const svg = await makeImage({ provider: p26, home: dir, input: { prompt: 'a boat', ...all, output_format: 'svg', output_compression: 100, frame_count: 2, frame_duration_ms: 200 } });
  assert.equal(svg.payload.status, 'created');
  assert.deepEqual([p26.asked[1].outputFormat, 'frames' in p26.asked[1], 'compression' in p26.asked[1]], ['svg', false, false]);
  assert.match(svg.payload.detail, /^Left out, as they cannot apply: frame_count and frame_duration_ms, which are for a GIF; output_compression: an SVG takes none\./);
  // Asked without a format, frames still mean a GIF was wanted: refused, as before.
  assert.match(checkParams(p26, { frame_count: 4 }).refused, /set output_format to gif/);
});

test('D668: an SVG of a picture through the key: the edits form carries svg[model] and svg[reasoning][effort]', async (t) => {
  const dir = home(t);
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    seen.push({ url: String(url), form: init.body instanceof FormData ? Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `(file ${v.type})`])) : null });
    return Response.json({ data: [{ b64_json: SVG.toString('base64') }], output_format: 'svg' });
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  writeKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: [{ id: 'gpt-image-2.6-flare', created: 1 }] }, { home: dir });
  const provider = createCodexProvider({ name: 'openai-x', config: { home: dir, platform: true } });
  const picture = { mediaType: 'image/png', data: Buffer.from('png').toString('base64') };
  const made = await provider.generateImage({ prompt: 'as an SVG', model: 'gpt-image-2.6-flare', outputFormat: 'svg', complexity: 'low', references: [picture] });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/images/edits');
  assert.deepEqual([seen[0].form['svg[model]'], seen[0].form['svg[reasoning][effort]'], seen[0].form.svg, seen[0].form['image[]']], [OPENAI_SVG_AUTHOR, 'low', undefined, '(file image/png)']);
  assert.equal(made.mediaType, 'image/svg+xml');
});
