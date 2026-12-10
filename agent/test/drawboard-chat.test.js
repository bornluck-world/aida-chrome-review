import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  ackOps, addOp, addToTray, boardSummary, cleanBoard, readOps, readTray, removeFromTray, saveBoard, saveSend, sendFiles,
} from '../src/boards.js';
import {
  BOARD_PLACE_TOOL, BOARD_TICK_TOOL, boardContextText, boardImageTool, boardTools, lastUserText, makeBoardImages, placeOnBoard, tickOnBoard,
} from '../src/chat/board.js';
import { generatorRows } from '../src/chat/board-tools.js';
import { houseTools, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { encodePng } from '../src/chat/cutout.js';

/**
 * A conversation's drawboard, as its turns see it (D441): the context it adds
 * to each turn, `generate_image` drawing with every Generator section at once,
 * masks native or as guides, the Tray, `board_place` and `board_tick`, and the
 * store's guards for what the model and the page each write.
 */

const ID = 'c-board1-abcd';

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-board-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A W×H PNG, opaque, or transparent where `hole(x, y)`. */
function png(w, h, { hole = () => false, rgb = [200, 50, 50] } = {}) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      data.set([...rgb, hole(x, y) ? 0 : 255], i);
    }
  }
  return encodePng({ width: w, height: h, data });
}

function fakeKey(name, type = 'codex-key') {
  const asked = [];
  return {
    asked,
    name,
    label: `Key ${name}`,
    type,
    supportsTools: true,
    picturesPerRequest: () => 10,
    pictureModels: () => ['img-1'],
    async generateImage(args) {
      asked.push(args);
      const n = args.count ?? 1;
      const pic = (k) => ({ data: png(8, 8, { rgb: [k * 10, 0, 0] }), mediaType: 'image/png' });
      return { ...pic(0), model: 'img-1', cost: 0.04 * n, ...(n > 1 ? { extra: Array.from({ length: n - 1 }, (_, k) => pic(k + 1)) } : {}) };
    },
  };
}

function setup(t, { sections = [], layers = [], messages = [] } = {}) {
  const home = tempHome(t);
  const keys = { a: fakeKey('a', 'codex-key'), g: fakeKey('g', 'gemini-key') };
  const chat = { name: 'chat', type: 'claude', supportsTools: true };
  const sessions = { [ID]: { id: ID, title: 'Poster', messages } };
  const ctx = {
    config: { home },
    providers: { resolve: (n) => keys[n] ?? null, all: () => Object.values(keys) },
    sessions: { get: (id) => sessions[id] ?? null },
  };
  return { home, keys, chat, ctx, session: sessions[ID] };
}

async function board(home, b) {
  await saveBoard(ID, { width: 8, height: 8, layers: [], sections: [], ...b }, home);
}

function sendFile(home, name, bytes) {
  const dir = join(home, 'drawboards', ID, 'send');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  return join(dir, name);
}

const L = (n, kind = 'paint', more = {}) => ({ id: `l${String(n).padStart(3, '0')}`, kind, name: `L${n}`, w: 8, h: 8, ...more });
const S = (id, name, provider, more = {}) => ({ id, name, on: true, model: { provider, model: 'img-1' }, prompt: '', params: {}, count: 1, ...more });

/* ---------- the turn's context ---------- */

test('no board, no context; a board says what is ticked by path, its masks, and the sections on (D441)', async (t) => {
  const { home, ctx, chat, session } = setup(t);
  assert.equal(boardContextText(ctx, session, chat), '');
  await board(home, {
    layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: true, name: 'Sky', description: 'make this a sunset sky' }), L(3, 'image', { tick: false })],
    sections: [S('s1', 'Anime', 'a', { count: 2, params: { aspect_ratio: '1:1' }, prompt: 'anime style' }), S('s2', 'Off', 'g', { on: false })],
  });
  const p1 = sendFile(home, 'l001.png', png(8, 8));
  const text = boardContextText(ctx, session, chat);
  assert.match(text, /drawboard: the user draws on it at \/drawboard, 8×8/);
  assert.ok(text.includes(`#l001 "L1" (drawing). ${p1}`), 'a ticked layer by its path');
  assert.match(text, /#l002 "Sky", a mask: make this a sunset sky\. \(not rendered yet/);
  assert.doesNotMatch(text, /#l003/, 'unticked: not sent');
  assert.match(text, /"Anime": img-1 \(Key a\), 2 pictures, aspect_ratio 1:1\. Its prompt: "anime style"/);
  assert.doesNotMatch(text, /"Off"/);
  assert.match(text, /Only draw when the user asks for a picture/);
  // The model's own tick, not yet applied by the page, counts.
  addOp(ID, { op: 'tick', ids: ['l003'], tick: true }, home);
  assert.match(boardContextText(ctx, session, chat), /#l003 "L3" \(a placed picture\)/);
});

test('generate_image takes generators and masks where a generator is on; board_place and board_tick where a board is and the tick is on (D452)', async (t) => {
  const { home, ctx, chat, session } = setup(t);
  assert.equal(boardImageTool(ctx, session, chat), null);
  assert.deepEqual(boardTools(ctx, session), []);
  await board(home, { sections: [S('s1', 'Anime', 'a', { on: false })] });
  assert.equal(boardImageTool(ctx, session, chat), null, 'none on');
  assert.deepEqual(boardTools(ctx, session), [], 'the Tools tab tick is off');
  session.autoBoard = true;
  assert.deepEqual(boardTools(ctx, session).map((x) => x.name), [BOARD_PLACE_TOOL, BOARD_TICK_TOOL]);
  await board(home, { sections: [S('s1', 'Anime', 'a'), S('s2', 'Photo', 'g')] });
  const tool = boardImageTool(ctx, session, chat);
  assert.equal(tool.name, 'generate_image');
  assert.deepEqual(tool.input_schema.properties.generators.items.properties.generator.enum, ['#g1', '#g2'], 'a board saved with s1, s2 reads them as g1, g2');
  assert.ok(tool.input_schema.properties.masks);
  // In the turn's tools, in place of the chat's own; the board's two besides.
  const names = houseTools(ctx, session, { provider: chat }).map((x) => x.name);
  assert.equal(names.filter((n) => n === 'generate_image').length, 1);
  assert.ok(names.includes(BOARD_PLACE_TOOL) && names.includes(BOARD_TICK_TOOL));
  assert.ok(HOUSE_TOOLS.has(BOARD_PLACE_TOOL) && HOUSE_TOOLS.has(BOARD_TICK_TOOL));
});

/* ---------- drawing with the sections ---------- */

test('every section on draws at once, each its own model, parameters, count and prompt; all to the Tray (D441)', async (t) => {
  const { home, keys, ctx, chat, session } = setup(t, { messages: [{ role: 'user', content: 'a cat on the roof' }] });
  await board(home, {
    layers: [L(1, 'paint', { tick: true })],
    sections: [S('s1', 'Anime', 'a', { count: 2, params: { aspect_ratio: '1:1', quality: 'high' } }), S('s2', 'Photo', 'g', { params: { resolution: '2K' } })],
  });
  const ref = sendFile(home, 'l001.png', png(8, 8));
  const out = await makeBoardImages({
    ctx, session, provider: chat,
    input: { generators: [{ generator: '#g1', prompt: 'an anime cat' }, { generator: 'g2', prompt: 'a photo of a cat' }], reference_images: [ref] },
  });
  assert.equal(out.payload.status, 'created');
  assert.equal(keys.a.asked.length, 1, 'one request on the key that takes n');
  assert.deepEqual([keys.a.asked[0].count, keys.a.asked[0].aspectRatio, keys.a.asked[0].quality], [2, '1:1', 'high']);
  assert.match(keys.a.asked[0].prompt, /^an anime cat/);
  assert.equal(keys.g.asked.length, 1);
  assert.equal(keys.g.asked[0].resolution, '2K');
  assert.match(keys.g.asked[0].prompt, /^a photo of a cat/);
  assert.equal(keys.a.asked[0].references.length, 1, 'the ticked layer as its reference');
  assert.equal(out.madeImages.length, 3);
  assert.deepEqual(out.payload.generators.map((x) => [x.generator, x.name, x.status, x.pictures.length]), [['#g1', 'Anime', 'created', 2], ['#g2', 'Photo', 'created', 1]]);
  const tray = readTray(ID, home).pictures;
  assert.deepEqual(tray.map((p) => [p.section, p.generator]), [['Anime', 'g1'], ['Anime', 'g1'], ['Photo', 'g2']]);
  assert.match(out.payload.detail, /Tray \(#ti1, #ti2, #ti3\)/);
  assert.equal(new Set(tray.map((p) => p.send)).size, 1, 'one Send');
  assert.equal(tray[0].message, 'a cat on the roof');
  assert.deepEqual(tray[0].references, ['l001']);
  assert.equal(tray[0].cost, 0.04, 'the request’s cost shared');
  assert.match(out.note, /Made 3 pictures · 2 generators/);
});

test('a generator set to SVG: its picture and its SVG in the Tray, on Nano Banana 3 through a key alone (D622)', async (t) => {
  const { home, keys, ctx, chat, session } = setup(t);
  const NB3 = 'gemini-nano-banana-3';
  keys.g.pictureModels = () => [NB3];
  const plain = keys.g.generateImage;
  keys.g.generateImage = async (args) => ({ ...(await plain(args)), ...(args.svg ? { svg: Buffer.from('<svg/>') } : {}) });
  assert.deepEqual(generatorRows(ctx, 'g', NB3).rows[0].values, ['picture', 'svg']);
  assert.ok(!generatorRows(ctx, 'a', 'img-1').rows.some((r) => r.name === 'output'));
  await board(home, {
    layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: true, name: 'Sky', description: 'a sunset' })],
    sections: [
      S('g1', 'Poster', 'g', { model: { provider: 'g', model: NB3 }, params: { output: 'svg', aspect_ratio: '3:4' }, count: 2 }),
      S('g2', 'Other', 'a', { params: { output: 'svg' } }),
    ],
  });
  const ref = sendFile(home, 'l001.png', png(8, 8));
  const out = await makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'a poster', reference_images: [ref] } });
  assert.equal(out.payload.status, 'created');
  assert.equal(keys.g.asked.length, 2, 'an SVG comes with one picture, so one a request');
  assert.ok(keys.g.asked.every((a) => a.svg === true && a.aspectRatio === '3:4' && /^a poster\n\n.*nested groups/.test(a.prompt)));
  assert.equal('svg' in keys.a.asked[0], false);
  const tray = readTray(ID, home).pictures;
  assert.deepEqual(tray.map((p) => [p.section, Boolean(p.svg)]), [['Poster', true], ['Poster', true], ['Other', false]]);
  assert.ok(existsSync(tray[0].svg));
  assert.equal(tray[0].prompt, 'a poster');
  assert.equal(out.payload.generators[0].svgs.length, 2);
  // A mask is shown to it; nothing is pasted back over what it draws.
  sendFile(home, 'l002-mask.png', png(8, 8));
  const guide = sendFile(home, 'l002-guide.png', png(8, 8));
  await makeBoardImages({ ctx, session, provider: chat, input: { generators: [{ generator: 'g1', prompt: 'a poster' }], reference_images: [ref], masks: ['l002'] } });
  assert.equal(keys.g.asked.at(-1).references.length, 2, `the guide, ${guide}, as a picture`);
});

test('no generators named: every generator on, each with the prompt; one failing keeps the rest; nothing retried', async (t) => {
  const { home, keys, ctx, chat, session } = setup(t);
  keys.g.generateImage = async () => { throw Object.assign(new Error('rate limited (HTTP 429)'), { code: 'rate_limited' }); };
  await board(home, { sections: [S('s1', 'Anime', 'a', { count: 2 }), S('s2', 'Photo', 'g'), S('s3', 'Gone', 'nope')] });
  const out = await makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'a red apple' } });
  assert.equal(out.payload.status, 'created');
  assert.equal(out.madeImages.length, 2);
  const by = Object.fromEntries(out.payload.generators.map((x) => [x.name, x]));
  assert.equal(by.Anime.status, 'created');
  assert.notEqual(by.Photo.status, 'created');
  assert.match(by.Photo.detail, /429/);
  assert.equal(by.Gone.status, 'refused', 'its key is gone');
  assert.match(out.payload.detail, /2 pictures from 1 of 3 generators/);
  assert.equal(readTray(ID, home).pictures.length, 2);
});

test('one mask, on a key that takes masks: as the mask; on one that does not, or several: each its own guide picture', async (t) => {
  const { home, keys, ctx, chat, session } = setup(t);
  await board(home, {
    layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: true, name: 'Sky', description: 'make this a sunset sky' }), L(3, 'mask', { tick: true, name: 'Dog', description: 'put a dog here' })],
    sections: [S('s1', 'Anime', 'a'), S('s2', 'Photo', 'g')],
  });
  const ref = sendFile(home, 'l001.png', png(8, 8));
  sendFile(home, 'l002-mask.png', png(8, 8, { hole: (x) => x < 4 }));
  sendFile(home, 'l002-guide.png', png(8, 8, { rgb: [255, 255, 255] }));
  sendFile(home, 'l003-mask.png', png(8, 8, { hole: (x) => x >= 4 }));
  sendFile(home, 'l003-guide.png', png(8, 8, { rgb: [255, 255, 255] }));

  await makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'sunset', reference_images: [ref], masks: ['#l002'] } });
  assert.ok(keys.a.asked[0].mask, 'the OpenAI key: a mask of its own');
  assert.equal(keys.a.asked[0].references.length, 1);
  assert.match(keys.a.asked[0].prompt, /The mask "Sky": make this a sunset sky\./);
  // Gemini takes a mask as a guide already (D421): the one mask, shown as one more picture.
  assert.equal(keys.g.asked[0].references.length, 2);

  keys.a.asked.length = 0;
  keys.g.asked.length = 0;
  await makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'both', reference_images: [ref], masks: ['l002', 'l003'] } });
  for (const k of [keys.a, keys.g]) {
    assert.equal(k.asked[0].mask ?? null, null, 'two masks: never merged into one');
    assert.equal(k.asked[0].references.length, 3, 'each mask its own guide');
    assert.match(k.asked[0].prompt, /Picture 2 is a black-and-white guide for the mask "Sky": white marks the area where to make this a sunset sky/);
    assert.match(k.asked[0].prompt, /Picture 3 is a black-and-white guide for the mask "Dog"/);
  }
  const tray = readTray(ID, home).pictures.at(-1);
  assert.deepEqual(tray.references, ['l001', 'l002', 'l003']);
});

test('a mask must be one, ticked, rendered, and with a picture to change', async (t) => {
  const { home, ctx, chat, session } = setup(t);
  await board(home, { layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: false }), L(4, 'mask', { tick: true })], sections: [S('s1', 'Anime', 'a')] });
  const ref = sendFile(home, 'l001.png', png(8, 8));
  const ask = (masks, refs = [ref]) => makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'x', reference_images: refs, masks } });
  assert.match((await ask(['l001'])).payload.detail, /not a mask/);
  assert.match((await ask(['l002'])).payload.detail, /not ticked/);
  assert.match((await ask(['l004'])).payload.detail, /not been rendered yet/);
  sendFile(home, 'l004-mask.png', png(8, 8, { hole: () => true }));
  sendFile(home, 'l004-guide.png', png(8, 8));
  assert.match((await ask(['l004'], [])).payload.detail, /needs a picture to change/);
});

/* ---------- the model's actions ---------- */

test('board_place takes a Tray picture by its path; board_tick layers by id; both applied by the agent and queued for the page (D441, D452)', async (t) => {
  const { home, ctx } = setup(t);
  assert.match(placeOnBoard(ctx, ID, { picture: 'x' }).payload.detail, /no drawboard/);
  await board(home, { layers: [L(1), L(2, 'mask')], sections: [] });
  mkdirSync(join(home, 'downloads'), { recursive: true });
  writeFileSync(join(home, 'downloads', 'a.png'), png(8, 8));
  const [pic] = addToTray(ID, [{ path: join(home, 'downloads', 'a.png'), stored: 'a.png', name: 'cat.png', section: 'Anime' }], { home });
  assert.match(placeOnBoard(ctx, ID, { picture: 'nothing.png' }).payload.detail, /not in this board's Tray/);
  const placed = placeOnBoard(ctx, ID, { picture: pic.path });
  assert.equal(placed.payload.status, 'added');
  assert.equal(placed.payload.layer, '#l003');
  assert.match(tickOnBoard(ctx, ID, { layers: ['l009'], tick: true }).payload.detail, /Not on this board: #l009/);
  assert.equal(tickOnBoard(ctx, ID, { layers: ['#l002'], tick: true }).payload.status, 'updated');
  const ops = readOps(ID, home);
  assert.deepEqual(ops.ops.map((o) => [o.n, o.op, o.applied]), [[1, 'add', true], [2, 'tick', true]]);
  assert.deepEqual([ops.ops[0].layers[0].from, ops.ops[0].layers[0].name], [{ tray: pic.n }, 'Anime 1']);
  assert.deepEqual(boardSummary(ID, home).ticked, 1, 'the tick, in the board');
});

test('the page cannot save over the model’s actions it has not applied; acknowledged, they go', async (t) => {
  const { home } = setup(t);
  await board(home, { layers: [L(1)] });
  addOp(ID, { op: 'tick', ids: ['l001'], tick: true }, home);
  await assert.rejects(saveBoard(ID, { width: 8, height: 8, layers: [L(1)], opsSeen: 0 }, home), /The model changed the board/);
  await saveBoard(ID, { width: 8, height: 8, layers: [L(1, 'paint', { tick: true })], opsSeen: 1 }, home);
  ackOps(ID, 1, home);
  assert.deepEqual(readOps(ID, home), { next: 2, ops: [] }, 'numbering goes on');
  addOp(ID, { op: 'tick', ids: ['l001'], tick: false }, home);
  assert.equal(readOps(ID, home).ops[0].n, 2);
});

test('renders go only for ticked layers, and go when a layer is unticked; generators are checked', async (t) => {
  const { home } = setup(t);
  await board(home, { layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: false })] });
  const stream = () => Readable.from([png(8, 8)]);
  await saveSend(ID, 'l001.png', stream(), home);
  await assert.rejects(saveSend(ID, 'l002-mask.png', stream(), home), /Only a ticked layer/);
  await assert.rejects(saveSend(ID, '../x.png', stream(), home), /named by its layer/);
  await assert.rejects(saveSend(ID, 'l001.png', Readable.from([Buffer.from('not a png, not at all, not one bit')]), home), /PNG/);
  assert.deepEqual(Object.keys(sendFiles(ID, home)), ['l001.png']);
  await board(home, { layers: [L(1, 'paint', { tick: false })] });
  assert.deepEqual(Object.keys(sendFiles(ID, home)), [], 'unticked: its render goes');
  const c = cleanBoard({
    width: 8, height: 8, layers: [],
    sections: [{ name: 'A', model: { provider: 'a', model: 'm' }, count: 9, params: { aspect_ratio: '1:1', evil: 'x', transparent_background: true, quality: 5 } }, { on: false }],
  });
  assert.deepEqual(c.sections[0], { id: 'g1', name: 'A', on: true, model: { provider: 'a', model: 'm' }, prompt: '', params: { aspect_ratio: '1:1', transparent_background: true }, count: 4 });
  assert.deepEqual([c.sections[1].name, c.sections[1].on, c.sections[1].model], ['Generator 2', false, null]);
  // Saved before D452: s ids read as g, a default name renamed, two of one id kept apart.
  const old = cleanBoard({ width: 8, height: 8, layers: [], sections: [{ id: 's1', name: 'Section 1' }, { id: 'g1', name: 'Mine' }, { id: 's3', name: 'Section 3 copy' }] });
  assert.deepEqual(old.sections.map((g) => [g.id, g.name]), [['g1', 'Generator 1'], ['g2', 'Mine'], ['g3', 'Section 3 copy']]);
});

test('the Tray: numbered, one Send together, removed by number; the last thing the user wrote heads a Send', (t) => {
  const { home } = setup(t);
  const added = addToTray(ID, [{ path: '/a' }, { path: '/b' }], { send: 42, home });
  assert.deepEqual(added.map((p) => [p.n, p.send]), [[1, 42], [2, 42]]);
  assert.equal(removeFromTray(ID, 1, home), true);
  assert.equal(removeFromTray(ID, 1, home), false);
  assert.deepEqual(readTray(ID, home).pictures.map((p) => p.n), [2]);
  assert.equal(addToTray(ID, [{ path: '/c' }], { home })[0].n, 3, 'never a number again');
  assert.equal(lastUserText({ messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: [{ type: 'text', text: 'second' }] }] }), 'second');
  assert.equal(lastUserText(null), '');
  assert.ok(!existsSync(join(home, 'drawboards', ID, 'board.json')), 'the Tray alone is not a board');
});

test('a model that takes no mask gets the one mask as a guide picture, never as a mask', async (t) => {
  const { home, keys, ctx, chat, session } = setup(t);
  keys.c = fakeKey('c', 'codex');
  await board(home, { layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { tick: true, name: 'Sky', description: 'sky here' })], sections: [S('s1', 'Sign-in', 'c')] });
  const ref = sendFile(home, 'l001.png', png(8, 8));
  sendFile(home, 'l002-mask.png', png(8, 8, { hole: (x) => x < 4 }));
  sendFile(home, 'l002-guide.png', png(8, 8, { rgb: [255, 255, 255] }));
  const out = await makeBoardImages({ ctx, session, provider: chat, input: { prompt: 'sky', reference_images: [ref], masks: ['l002'] } });
  assert.equal(out.payload.status, 'created');
  assert.equal(keys.c.asked[0].mask ?? null, null);
  assert.equal(keys.c.asked[0].references.length, 2);
  assert.match(keys.c.asked[0].prompt, /Picture 2 is a black-and-white guide for the mask "Sky": white marks the area where to sky here/);
});

test('without the agent’s home, nothing here reads a disk: never the default .aida', async (t) => {
  const home = tempHome(t);
  const before = process.env.AIDA_HOME;
  process.env.AIDA_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.AIDA_HOME; else process.env.AIDA_HOME = before; });
  await board(home, { layers: [L(1, 'paint', { tick: true })], sections: [S('s1', 'Anime', 'a')] });
  const bare = { providers: { resolve: () => null } };
  const session = { id: ID };
  assert.equal(boardContextText(bare, session), '');
  assert.equal(boardImageTool(bare, session, { supportsTools: true }), null);
  assert.deepEqual(boardTools(bare, session), []);
});

test('the turn’s system text carries the board; a conversation without one, none (D441)', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  const stub = { name: 'stub', type: 'stub', model: 'stub-1', async *stream() {}, async test() { return { ok: true }; } };
  agent.ctx.providers = { size: 1, default: stub, resolve: () => stub, list: () => [{ name: 'stub', type: 'stub', model: 'stub-1', ok: true, isDefault: true }], all: () => [stub] };
  const preview = async (sessionId) => (await (await agent.fetch('/chat/preview', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', system: 'Mine.', sessionId }),
  })).json()).system;
  const s = agent.ctx.sessions.create();
  assert.doesNotMatch(await preview(s.id), /drawboard/);
  await saveBoard(s.id, { width: 640, height: 480, layers: [L(1, 'paint', { tick: true })] }, agent.ctx.config.home);
  const system = await preview(s.id);
  assert.match(system, /^Mine\./);
  assert.match(system, /This conversation has a drawboard: the user draws on it at \/drawboard, 640×480 pixels/);
  assert.match(system, /#l001 "L1" \(drawing\)/);
});
