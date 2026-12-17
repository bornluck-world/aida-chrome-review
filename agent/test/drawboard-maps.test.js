import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { applyChange, cleanBoard, readBoardSync, readOps, readTray } from '../src/boards.js';
import {
  MAPS, mapPrompt, namedColours, nearestRatio, objectNames, placeBack, preparePicture, prices, segmentsPrompt, splitNames, splitPrompt,
} from '../src/chat/board-maps.js';
import { MAKES, makePrompt, makeRefused, wordsRead } from '../src/chat/board-makes.js';
import { decodePng, encodePng } from '../src/chat/cutout.js';
import { geminiSpec } from '../src/chat/image-params.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { fetchKeyModels, writeKey } from '../src/providers/api-keys.js';
import { pictureCost } from '../src/providers/key-prices.js';

/**
 * Nano Banana 3 on the drawboard (D622): what is asked of it, a layer's shape
 * kept on the way there and back, and the jobs that keep its maps, layers and
 * SVGs. A stand-in answers; nothing is sent to Google.
 */

const BOARD = 'c-mwm902m5-6y1e';
const NB3 = 'gemini-nano-banana-3';
const json = { 'content-type': 'application/json' };

/** A picture of one colour, or of what `at(x, y)` says. */
function png(w, h, at = () => [10, 120, 200, 255]) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) data.set(at(x, y), (y * w + x) * 4);
  return encodePng({ width: w, height: h, data });
}
const pixel = (p, x, y) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

/* ---------- what is asked ---------- */

test('the maps and SVGs are Nano Banana 3’s alone', () => {
  const spec = (m) => [geminiSpec(m).maps, geminiSpec(m).svg];
  assert.deepEqual(spec(NB3), [true, true]);
  assert.deepEqual(spec('gemini-nano-banana-3-preview'), [true, true]);
  for (const m of ['gemini-nano-banana-3.1', 'gemini-nano-banana-2.1', 'gemini-3-pro-image', null]) assert.deepEqual(spec(m), [false, false], String(m));
});

test('objects the user names are asked for in set colours, so each colour found has a name', () => {
  assert.deepEqual(objectNames('lantern, Bicycle,, lantern ; plant   pots'), ['lantern', 'Bicycle', 'plant pots']);
  assert.equal(objectNames(Array.from({ length: 40 }, (_, i) => `o${i}`)).length, 12);
  const words = segmentsPrompt(['lantern', 'the bicycle']);
  assert.match(words, /The lantern is pure red \(255,0,0\)\. The bicycle is pure green \(0,255,0\)\./);
  assert.match(words, /Every other separate object is a distinct solid color of its own\. Buildings, ground and sky are solid black\./);
  assert.deepEqual(namedColours(['lantern', 'bicycle']), [{ name: 'lantern', color: [255, 0, 0] }, { name: 'bicycle', color: [0, 255, 0] }]);
  const parts = segmentsPrompt([], { part: true, of: 'Bicycle' });
  assert.match(parts, /^Segment the parts of this bicycle, each in a distinct solid color/);
  assert.doesNotMatch(parts, /Buildings/);
  for (const m of MAPS) assert.ok(mapPrompt(m, { names: [] }).length > 100, m);
  assert.throws(() => mapPrompt('colour'));
});

test('a split: the background first, the objects named in order, 3 to 6 of them', () => {
  assert.match(splitPrompt([]), /into 3 to 6 separate full-canvas registered layers: first the clean, fully inpainted background/);
  assert.match(splitPrompt(['cat', 'the dog']), /into 3 separate .*\(1\) the clean.*\(2\) the cat, .*\(3\) the dog,/);
  assert.match(splitPrompt(['cat']), /into 3 separate .*\(3\) everything else/);
  assert.match(splitPrompt(['a', 'b', 'c', 'd', 'e', 'f', 'g']), /into 6 separate/);
  assert.deepEqual(splitNames(['cat'], 3), ['Background', 'cat', 'Object 2']);
});

test('a layer’s shape is kept: padded to the nearest ratio Google draws, and the answer cut back to it', () => {
  assert.equal(nearestRatio(1344, 756), '16:9');
  assert.equal(nearestRatio(600, 400), '3:2');
  assert.equal(nearestRatio(100, 900), '1:8');
  // 200 × 130 is nearest 3:2: two thirds of a pixel off; padded in height.
  const p = preparePicture(png(200, 130), 'image/png');
  assert.equal(p.ratio, '3:2');
  assert.deepEqual(p.sent, { width: 200, height: 133 });
  // The answer, twice the size: the same part of it is the layer.
  const answer = png(400, 266, (x, y) => (y >= 2 && y < 262 ? [255, 0, 0, 255] : [0, 0, 0, 255]));
  const back = placeBack(answer, 'image/png', p.box);
  assert.deepEqual([back.width, back.height], [400, 260]);
  const read = decodePng(back.data);
  assert.deepEqual(pixel(read, 5, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(read, 5, 259), [255, 0, 0, 255]);
  // Near enough a ratio: sent as it is, no bands.
  assert.deepEqual(preparePicture(png(1344 / 4, 756 / 4), 'image/png').box, { x: 0, y: 0, w: 1, h: 1 });
  // What is see-through goes on a plain background, never as a transparent picture.
  const clear = preparePicture(png(20, 20, (x) => (x < 10 ? [0, 0, 0, 255] : [9, 9, 9, 0])), 'image/png');
  assert.equal(clear.clear, true);
  const sent = decodePng(clear.data);
  assert.deepEqual([pixel(sent, 2, 2), pixel(sent, 15, 2)], [[0, 0, 0, 255], [255, 255, 255, 255]]);
  // One larger than a map could use is sent smaller.
  assert.equal(preparePicture(png(4096, 16), 'image/png').box.w, 1);
  assert.ok(preparePicture(png(4096, 4096 / 8), 'image/png').sent.width <= 2048);
});

test('what it cost, by the tokens Google counted; about what it will, before', () => {
  // The split measured in the test: 1,241 in, 6 pictures, 2,429 of thinking.
  const usage = { promptTokenCount: 1241, candidatesTokenCount: 6720, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 6720 }], thoughtsTokenCount: 2429 };
  assert.equal(pictureCost(NB3, usage).toFixed(3), '0.222');
  // Its words are charged as words: the poster's SVG.
  const svg = { promptTokenCount: 128, candidatesTokenCount: 8631, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 2240 }], thoughtsTokenCount: 21943 };
  assert.equal(pictureCost(NB3, svg).toFixed(2), '0.28');
  assert.equal(pictureCost('gemini-nothing', usage), null);
  assert.equal(pictureCost(NB3, null), null);
  assert.equal(pictureCost(NB3, {}), null);
  assert.deepEqual(prices('1K'), { map: 0.05, split: 0.22, edit: 0.05, read: 0.01, svg: [0.13, 0.28] });
  assert.ok(prices('2K').map > 0.06);
});

/* ---------- the provider ---------- */

test('the key’s request: an SVG beside its PNG, every picture of a split, the thinking level, the cost', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-nb3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
  // Made from pieces, so no line here reads as a real key to a secret scan.
  const KEY = `AQ.${'Ab8'}${'q'.repeat(40)}wxyz`;
  const b64 = (v) => Buffer.from(v).toString('base64');
  let parts = [];
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith(GEMINI)) return real(url, init);
    if (href.startsWith(`${GEMINI}/models?`)) {
      return Response.json({ models: [{ name: `models/${NB3}`, displayName: 'Nano Banana 3', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 65536, outputTokenLimit: 65536 }] });
    }
    seen.push(JSON.parse(init.body));
    return Response.json({
      candidates: [{ content: { parts } }], modelVersion: NB3,
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1120, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }], thoughtsTokenCount: 200 },
    });
  };
  t.after(() => { globalThis.fetch = real; });
  const models = await fetchKeyModels(KEY, { vendor: 'google' });
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: KEY, addedAt: 1, checkedAt: 1, status: 'ok', models }, { home: dir });
  const provider = createAntigravityProvider({ name: 'google-studio', config: { home: dir, platform: true } });

  parts = [
    { thoughtSignature: 'x', toolCall: {} }, { toolResponse: {} },
    { inlineData: { mimeType: 'image/svg+xml', data: b64('<svg/>') } }, { inlineData: { mimeType: 'image/png', data: b64(png(2, 2)) } },
  ];
  const svg = await provider.generateImage({ prompt: 'a poster', model: NB3, svg: true, aspectRatio: '3:4', resolution: '1K', thinking: 'medium' });
  assert.deepEqual(seen.at(-1).generationConfig, {
    responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '3:4', imageSize: '1K', task: 'SVG_LAYERING' }, thinkingConfig: { thinkingLevel: 'medium' },
  });
  assert.equal(seen.at(-1).store, false);
  assert.equal(svg.svg.toString(), '<svg/>');
  assert.equal(svg.mediaType, 'image/png', 'its PNG is the picture');
  assert.equal(svg.cost.toFixed(4), (0.0015 + 0.0015 + 0.0336).toFixed(4));

  // No SVG in the answer is a failure, said, not a picture passed off as one.
  parts = parts.slice(3);
  await assert.rejects(provider.generateImage({ prompt: 'a poster', model: NB3, svg: true }), /a picture and no SVG/);

  // A split: six pictures in one answer, in order, a thinking one left out.
  parts = [
    { thought: true, inlineData: { mimeType: 'image/png', data: b64('thinking') } },
    ...[0, 1, 2].map((i) => ({ inlineData: { mimeType: i ? 'image/png' : 'image/jpeg', data: b64(`layer ${i}`) } })),
  ];
  const split = await provider.generateImage({ prompt: 'split', model: NB3, all: true });
  assert.deepEqual(split.pictures.map((p) => p.data.toString()), ['layer 0', 'layer 1', 'layer 2']);
  assert.equal(split.data.toString(), 'layer 0');

  // A picture read (D628): words asked for, and words back.
  parts = [{ thought: true, text: 'hm' }, { text: '["A"]' }];
  const read = await provider.generateImage({ prompt: 'read', model: NB3, words: true, thinking: 'minimal', aspectRatio: '1:1' });
  assert.deepEqual(seen.at(-1).generationConfig, { responseModalities: ['TEXT'], thinkingConfig: { thinkingLevel: 'minimal' } });
  assert.equal(read.text, '["A"]');
  assert.ok(read.cost > 0 && read.cost < 0.02);
  parts = [{ inlineData: { mimeType: 'image/png', data: b64('one') } }];

  // Asked as before, it answers as before.
  const plain = await provider.generateImage({ prompt: 'an apple', model: NB3 });
  assert.deepEqual(seen.at(-1).generationConfig, { responseModalities: ['IMAGE'] });
  assert.equal(plain.pictures, undefined);
  assert.equal(plain.svg, undefined);
});

/* ---------- the jobs ---------- */

/** An agent with a board of one picture, its pixels saved, and a key that draws with Nano Banana 3 as `answer` says. */
async function boardWith(t, answer, { w = 160, h = 90 } = {}) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const asked = [];
  const key = {
    name: 'google-studio', label: 'Studio', type: 'gemini-key', supportsTools: true,
    pictureModels: () => ['gemini-3-pro-image', NB3], picturesPerRequest: () => 4,
    async generateImage(args) {
      asked.push(args);
      return answer(args, asked.length);
    },
  };
  agent.ctx.providers = { all: () => [key], resolve: (n) => (n === key.name ? key : null) };
  const headers = { authorization: `Bearer ${agent.token}` };
  const call = async (path, { method = 'GET', body, raw } = {}) => {
    const res = await agent.fetch(`/boards/${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? json : {}), ...(raw ? { 'content-type': 'image/png' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : raw,
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    let data = bytes;
    try { data = JSON.parse(bytes.toString()); } catch { /* a file */ }
    return { status: res.status, body: data, headers: res.headers };
  };
  await call(BOARD, { method: 'PUT', body: { width: w, height: h, layers: [{ id: 'l001', kind: 'image', name: 'Street', w, h }], opsSeen: 0 } });
  await call(`${BOARD}/layers/l001`, { method: 'PUT', raw: png(w, h) });
  const job = async (body) => {
    const res = await call(`${BOARD}/jobs`, { method: 'POST', body: { layer: 'l001', ...body } });
    if (res.status !== 202) return res;
    await agent.ctx.boardJobs.ended(BOARD, res.body.job.id);
    return { status: 202, body: (await call(`${BOARD}/jobs/${res.body.job.id}`)).body };
  };
  return { agent, home: agent.ctx.config.home, asked, call, job };
}

const what = (args) => (/metric depth/.test(args.prompt) ? 'depth' : /normal map/.test(args.prompt) ? 'normals' : /^Segment/.test(args.prompt) ? 'segments' : /objects to take away/.test(args.prompt) ? 'background' : 'other');
const drawn = (args) => ({ data: png(160, 90, () => ({ depth: [255, 0, 0, 255], normals: [128, 128, 255, 255], segments: [0, 255, 0, 255] }[what(args)] ?? [1, 2, 3, 255])), mediaType: 'image/png', cost: 0.05, model: NB3 });

test('all five maps: each once, in the order each needs, kept on the board and named on their picture', async (t) => {
  const { home, asked, call, job } = await boardWith(t, drawn);
  const offered = (await call('drawers')).body;
  assert.deepEqual(offered.drawers.map(({ provider, label, model }) => ({ provider, label, model })), [{ provider: 'google-studio', label: 'Studio', model: NB3 }], 'only the model that makes maps');
  assert.equal(offered.prices['1K'].map, 0.05);

  const { body } = await job({ kind: 'maps', maps: MAPS, objects: 'lantern' });
  assert.equal(body.job.state, 'done');
  assert.deepEqual(body.job.steps.map((s) => [s.name, s.state]), MAPS.map((m) => [m, 'done']));
  assert.equal(body.job.cost, 0.25);
  assert.equal(asked.length, 5);
  for (const a of asked) {
    assert.equal(a.aspectRatio, '16:9');
    assert.equal(a.resolution, '1K');
    assert.equal(a.thinking, 'medium');
    assert.equal(a.model, NB3);
  }
  const kinds = asked.map(what);
  assert.ok(kinds.indexOf('background') > kinds.indexOf('segments'), 'the background waits for what to take away');
  assert.equal(asked.find((a) => what(a) === 'background').references.length, 2, 'the picture and its segments');
  assert.equal(asked.filter((a) => what(a) === 'depth').length, 2, 'the background’s own depth is the fifth');

  const board = readBoardSync(BOARD, home);
  const maps = board.layers[0].maps;
  assert.deepEqual(Object.keys(maps), MAPS);
  assert.deepEqual([maps.depth.w, maps.depth.h, maps.depth.size, maps.depth.edits], [160, 90, '1K', 0]);
  assert.deepEqual(maps.segments.names, [{ name: 'lantern', color: [255, 0, 0] }]);
  assert.equal(readOps(BOARD, home).ops.filter((o) => o.op === 'maps').length, 5, 'an open page takes each');
  const got = await call(`${BOARD}/maps/l001/depth`);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.deepEqual(pixel(decodePng(got.body), 3, 3), [255, 0, 0, 255]);
  assert.equal((await call(`${BOARD}/maps/l002/depth`)).status, 404);
  assert.equal((await call(`${BOARD}/maps/l001/colour`)).status, 400);
});

test('some made, some not: those made are kept, what needed the lost one is said, nothing is asked twice', async (t) => {
  const { home, asked, job } = await boardWith(t, (args) => {
    if (what(args) === 'segments') throw new Error('Google said no');
    return drawn(args);
  });
  const { body } = await job({ kind: 'maps', maps: MAPS });
  assert.equal(body.job.state, 'done');
  const steps = Object.fromEntries(body.job.steps.map((s) => [s.name, [s.state, s.why]]));
  assert.deepEqual(steps.depth, ['done', undefined]);
  assert.deepEqual(steps.segments, ['failed', 'Google said no']);
  assert.match(steps.background[1], /needs the Segments map/);
  assert.match(steps['background-depth'][1], /needs the Background/);
  assert.equal(asked.length, 3);
  assert.deepEqual(Object.keys(readBoardSync(BOARD, home).layers[0].maps), ['depth', 'normals']);
});

test('refused before anything is spent: no key, no pixels, a map that has nothing to be made from, a picture not there', async (t) => {
  const { agent, asked, job } = await boardWith(t, drawn);
  const refused = async (body, code) => {
    const r = await job(body);
    assert.equal(r.body.error, code, JSON.stringify(r.body));
  };
  await refused({ kind: 'paint' }, 'invalid_request');
  await refused({ kind: 'maps', maps: [] }, 'invalid_request');
  await refused({ kind: 'maps', maps: ['depth', 'colour'] }, 'invalid_request');
  await refused({ kind: 'maps', maps: ['depth'], size: '9K' }, 'invalid_request');
  await refused({ kind: 'maps', maps: ['background'] }, 'needs_segments');
  await refused({ kind: 'maps', maps: ['background-depth'] }, 'needs_background');
  await refused({ kind: 'maps', maps: ['depth'], layer: 'l009' }, 'no_layer');
  await refused({ kind: 'svg' }, 'no_prompt');
  await refused({ kind: 'edit', prompt: ' ' }, 'no_prompt');
  await refused({ kind: 'maps', maps: ['depth'], provider: 'gone' }, 'no_drawer');
  agent.ctx.providers = { all: () => [], resolve: () => null };
  await refused({ kind: 'maps', maps: ['depth'] }, 'no_drawer');
  assert.equal(asked.length, 0);
});

test('stopped: nothing more is asked for, and one running is not started twice', async (t) => {
  let release;
  const { asked, call } = await boardWith(t, (args) => new Promise((resolve, reject) => {
    release = () => resolve(drawn(args));
    args.signal.addEventListener('abort', () => reject(Object.assign(new Error('Stopped.'), { code: 'aborted' })));
  }));
  const start = await call(`${BOARD}/jobs`, { method: 'POST', body: { kind: 'maps', layer: 'l001', maps: ['segments', 'background'] } });
  const again = await call(`${BOARD}/jobs`, { method: 'POST', body: { kind: 'maps', layer: 'l001', maps: ['depth'] } });
  assert.deepEqual([again.status, again.body.error], [409, 'busy']);
  const id = start.body.job.id;
  assert.equal((await call(`${BOARD}/jobs`)).body.jobs[0].state, 'running');
  await call(`${BOARD}/jobs/${id}`, { method: 'DELETE' });
  for (let i = 0; i < 50 && (await call(`${BOARD}/jobs/${id}`)).body.job.state === 'running'; i += 1) await new Promise((r) => { setTimeout(r, 10); });
  const end = (await call(`${BOARD}/jobs/${id}`)).body.job;
  assert.equal(end.state, 'stopped');
  assert.deepEqual(end.steps.map((s) => s.state), ['stopped', 'stopped']);
  assert.equal(asked.length, 1);
  assert.ok(release);
});

test('Google’s own split: every layer kept in order, named, on the picture’s own place', async (t) => {
  const { home, asked, call, job } = await boardWith(t, () => ({
    data: png(160, 90), mediaType: 'image/png', cost: 0.22, model: NB3,
    pictures: [0, 1, 2].map((i) => ({ data: png(320, 180, () => [i * 10, 0, 0, i ? 128 : 255]), mediaType: 'image/png' })),
  }));
  const { body } = await job({ kind: 'split', objects: 'lantern' });
  assert.equal(asked[0].all, true);
  assert.deepEqual(body.job.files.map((f) => [f.name, f.label, f.width]), [['0.png', 'Background', 320], ['1.png', 'lantern', 320], ['2.png', 'Object 2', 320]]);
  const got = await call(`${BOARD}/jobs/${body.job.id}/files/1.png`);
  assert.deepEqual(pixel(decodePng(got.body), 9, 9), [10, 0, 0, 128], 'its transparency kept');
  assert.equal((await call(`${BOARD}/jobs/${body.job.id}/files/9.png`)).status, 404);
  // Each part in Made too, under Layers (D631): the split's cost once, on the first.
  const tray = readTray(BOARD, home).pictures;
  assert.deepEqual(tray.map((p) => [p.section, p.part, p.cost, p.width]), [['Split', 'Background', 0.22, 320], ['Split', 'lantern', null, 320], ['Split', 'Object 2', null, 320]]);
  assert.match(tray[1].name, /^split-lantern/);
  const part = await call(`${BOARD}/tray/${tray[1].n}/picture`);
  assert.deepEqual(pixel(decodePng(part.body), 9, 9), [10, 0, 0, 128], 'the part as the layer is');
  // One picture back is not a split.
  const one = await boardWith(t, () => ({ data: png(16, 9), mediaType: 'image/png', pictures: [{ data: png(16, 9), mediaType: 'image/png' }] }));
  const bad = (await one.job({ kind: 'split' })).body.job;
  assert.equal(bad.state, 'failed');
  assert.match(bad.steps[0].why, /one picture back, not layers/);
  assert.equal(readTray(BOARD, one.home).pictures.length, 0, 'nothing kept of it');
});

test('a part Keep my pixels cut out: into Made under Layers, as Google\'s are; only a PNG with a name (D633)', async (t) => {
  const { home, call } = await boardWith(t, () => { throw new Error('nothing is asked'); });
  const kept = await call(`${BOARD}/tray/parts?part=${encodeURIComponent('Clay jar')}&of=l001`, { method: 'POST', raw: png(40, 30, () => [9, 8, 7, 128]) });
  assert.equal(kept.status, 201);
  const [p] = readTray(BOARD, home).pictures;
  assert.deepEqual([p.section, p.part, p.way, p.width, p.height, p.cost, p.references], ['Split', 'Clay jar', 'keep', 40, 30, null, ['l001']]);
  assert.match(p.name, /^split-clay-jar/);
  const got = await call(`${BOARD}/tray/${p.n}/picture`);
  assert.deepEqual(pixel(decodePng(got.body), 3, 3), [9, 8, 7, 128], 'as it was cut');
  assert.equal((await call(`${BOARD}/tray/parts?part=Jar`, { method: 'POST', raw: Buffer.from('not a png at all, not at all, no') })).status, 415);
  assert.equal((await call(`${BOARD}/tray/parts?part=`, { method: 'POST', raw: png(4, 4) })).status, 400);
  assert.equal((await call(`${BOARD}/tray/parts?part=Jar&of=..%2Fx`, { method: 'POST', raw: png(4, 4) })).status, 400);
  assert.equal(readTray(BOARD, home).pictures.length, 1, 'nothing else kept');
});

test('an SVG: kept as it came and served shut in, its PNG in the Tray and Downloads', async (t) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const { home, asked, call, job } = await boardWith(t, () => ({ data: png(30, 40), mediaType: 'image/png', svg: Buffer.from(svg), cost: 0.2, model: NB3 }));
  const { body } = await job({ kind: 'svg', prompt: 'A poster', ratio: '3:4' });
  assert.equal(body.job.state, 'done');
  assert.equal(asked[0].svg, true);
  assert.equal(asked[0].aspectRatio, '3:4');
  assert.match(asked[0].prompt, /^A poster\n\n.*keep how it looks/);
  const file = await call(`${BOARD}/jobs/${body.job.id}/files/picture.svg`);
  assert.equal(file.body.toString(), svg);
  for (const path of [`${BOARD}/jobs/${body.job.id}/files/picture.svg`, `${BOARD}/tray/1/svg`]) {
    const got = await call(path);
    assert.equal(got.status, 200, path);
    assert.equal(got.headers.get('content-type'), 'image/svg+xml');
    assert.match(got.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  }
  const [tray] = readTray(BOARD, home).pictures;
  assert.deepEqual([tray.mediaType, tray.section, tray.cost, tray.width], ['image/png', 'Make SVG', 0.2, 30]);
  assert.ok(existsSync(tray.svg));
  assert.equal(readFileSync(tray.svg, 'utf8'), svg);
});

test('a layer edited alone: on a plain background, transparent again as it comes back', async (t) => {
  const { asked, call, job } = await boardWith(t, () => ({ data: png(160, 90, () => [200, 0, 0, 100]), mediaType: 'image/png', cost: 0.05, model: NB3 }));
  await call(`${BOARD}/input/l001`, { method: 'PUT', raw: png(160, 90, (x) => [0, 0, 0, x < 80 ? 255 : 0]) });
  const { body } = await job({ kind: 'edit', prompt: 'Paint it red', input: true });
  assert.equal(asked[0].transparent, true);
  assert.match(asked[0].prompt, /^Paint it red\n\nChange only what is asked/);
  const got = await call(`${BOARD}/jobs/${body.job.id}/files/0.png`);
  assert.deepEqual(pixel(decodePng(got.body), 1, 1), [200, 0, 0, 100]);
  assert.equal((await call(`${BOARD}/input/..%2Fboard`, { method: 'PUT', raw: png(2, 2) })).status, 400);
});

test('a map dropped in, and one taken off; a board keeps what it says of them', async (t) => {
  const { home, call } = await boardWith(t, drawn);
  const put = await call(`${BOARD}/maps/l001/normals`, { method: 'PUT', raw: png(16, 9) });
  assert.deepEqual([put.status, put.body.width, put.body.height], [200, 16, 9]);
  assert.equal((await call(`${BOARD}/maps/l001/normals`, { method: 'PUT', raw: Buffer.from('not a picture at all, no') })).status, 415);
  assert.ok(existsSync(join(home, 'drawboards', BOARD, 'maps', 'l001-normals.png')));

  const board = cleanBoard({ width: 4, height: 4, layers: [{ id: 'l001', kind: 'image', edits: 3, maps: { depth: { w: 4, h: 4, at: 5, size: '1K', edits: 2 }, colour: { w: 1 }, normals: { w: 4, h: 4, dropped: true } } }] });
  assert.deepEqual(board.layers[0].maps, { depth: { w: 4, h: 4, at: 5, edits: 2, size: '1K' }, normals: { w: 4, h: 4, at: 0, edits: 0, dropped: true } });
  assert.equal(board.layers[0].edits, 3);
  const off = applyChange(board, { op: 'maps', id: 'l001', maps: { depth: null } });
  assert.deepEqual(Object.keys(off.board.layers[0].maps), ['normals']);
  const masked = cleanBoard({ width: 4, height: 4, layers: [{ id: 'l001', kind: 'mask' }] });
  assert.throws(() => applyChange(masked, { op: 'maps', id: 'l001', maps: { depth: { w: 1, h: 1 } } }), /not a picture/);
});

/* ---------- Create (D628) ---------- */

test('what Create asks for: each thing in its own words, with what the page sent checked', () => {
  const ask = (what, words, o, each) => makePrompt(what, words, o, each);
  assert.match(ask('fill', 'more street'), /plain grey parts are empty[\s\S]*What is there: more street$/);
  assert.match(ask('sketch', '', { style: 'clay', follow: 90 }), /made of clay[\s\S]*Follow its lines closely/);
  assert.match(ask('sketch', '', { style: '__proto__', follow: 10 }), /realistic photograph[\s\S]*as an idea only/);
  assert.match(ask('map', '', { colours: [{ hex: '#FF00FF', name: 'plant  pot' }, { hex: 'red', name: 'x' }] }), /#ff00ff is plant pot\. Make/);
  assert.match(ask('edit', '', { pairs: [{ from: 'OPEN', to: 'SHUT' }, { from: 'Sale', to: '' }, { from: 'same', to: 'same' }] }), /Where it says "OPEN", write "SHUT" instead\. Take out the words "Sale"/);
  assert.match(ask('translate', 'the logo', {}, 'Bahasa Melayu'), /into Bahasa Melayu[\s\S]*Leave these as they are: the logo$/);
  assert.match(ask('light', '', { time: 'night', weather: 'rain', guide: true }), /It is night[\s\S]*It is raining[\s\S]*Image 2 is a rough guide to the light alone/);
  assert.doesNotMatch(ask('light', '', { time: 'night' }), /Image 2/);
  assert.match(ask('glass', '', { object: 'the Vase', material: 'mirror', bend: 90 }), /Make the Vase, shown in white in image 2, out of a polished mirror\. It reflects[^.]*strongly bent/);
  assert.match(ask('shadow', '', { soft: 5, strength: 95 }), /the thing marked in white[\s\S]*crisp, deep shadow/);
  for (const what of Object.keys(MAKES)) assert.ok(ask(what, 'x', { text: 'x' }, 'x').length > 80, what);
  assert.match(makeRefused('words', { text: ' ' }), /which words/);
  assert.match(makeRefused('edit', { pairs: [{ from: '', to: 'x' }] }), /which words/);
  assert.match(makeRefused('translate', {}), /language/);
  assert.match(makeRefused('map', { colours: 'x' }), /colour/);
  assert.match(makeRefused('constructor'), /what is one of/);
  assert.equal(makeRefused('light', {}), null);
  assert.deepEqual(wordsRead('```json\n["A", 2, " B  c "]\n```'), ['A', 'B c']);
  assert.deepEqual(wordsRead('none'), []);
});

test('Create: one picture for each wanted, cut to the one sent, in Made by its name', async (t) => {
  const { home, asked, call, job } = await boardWith(t, (args, n) => {
    if (args.words) return { text: '["RUE"]', cost: 0.001 };
    if (n === 2) throw new Error('Google is busy.');
    return { data: png(160, 90, () => [200, 0, 0, 255]), mediaType: 'image/png', cost: 0.05, model: NB3 };
  });
  // Nothing is asked for before its pictures are there, or with settings it cannot use.
  assert.equal((await job({ kind: 'make', what: 'light', layer: null })).status, 409);
  assert.equal((await job({ kind: 'make', what: 'words', opts: {} })).status, 400);
  assert.equal((await job({ kind: 'make', what: 'sticker', layer: null })).status, 400);
  assert.equal((await job({ kind: 'read', layer: null })).status, 400);
  assert.equal(asked.length, 0);
  await call(`${BOARD}/input/board`, { method: 'PUT', raw: png(160, 90) });
  await call(`${BOARD}/input/board-mask`, { method: 'PUT', raw: png(160, 90) });
  const three = (await job({ kind: 'make', what: 'translate', layer: null, opts: { languages: ['中文', 'Français', 'Français', 'தமிழ்'] } })).body.job;
  assert.equal(asked.length, 3);
  assert.equal(three.state, 'done');
  assert.deepEqual(three.files.map((f) => f.label), ['中文', 'தமிழ்'], 'what failed is left out, the rest kept');
  assert.match(three.steps[1].why, /busy/);
  assert.equal(three.cost, 0.1);
  assert.deepEqual(readTray(BOARD, home).pictures.map((p) => [p.section, p.cost]), [['Translate', 0.05], ['Translate', 0.05]]);
  const fill = (await job({ kind: 'make', what: 'fill', layer: null, size: '2K', prompt: 'sea' })).body.job;
  assert.deepEqual([asked.at(-1).references.length, asked.at(-1).aspectRatio, asked.at(-1).resolution], [2, '16:9', '2K']);
  assert.deepEqual(fill.files.map((f) => [f.name, f.width, f.height]), [['0.png', 160, 90]]);
  const read = (await job({ kind: 'read', layer: null, input: true })).body.job;
  assert.deepEqual(read.words, ['RUE']);
  assert.equal(asked.at(-1).thinking, 'minimal');
  const drawnOne = (await job({ kind: 'make', what: 'sticker', layer: null, prompt: 'a cat', count: 9 })).body.job;
  assert.equal(drawnOne.steps.length, 4, 'four at most');
  assert.deepEqual([asked.at(-1).transparent, asked.at(-1).references.length, asked.at(-1).aspectRatio], [true, 0, '1:1']);
});
