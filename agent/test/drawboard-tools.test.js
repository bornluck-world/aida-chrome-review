import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  addToTray, applyChange, changeBoard, cleanBoard, layerCentre, notePageLook, pageOpen, readBoardSync, readOps, readTray, saveBoard, ticksOf,
} from '../src/boards.js';
import {
  BOARD_EDIT_TOOLS, BOARD_PAGE_TOOLS, BOARD_READ_TOOL, addToBoard, drawOnBoard, exportBoard, boardChatTools, changeGenerator, changeLayer, changeSize, changeTray, layerIdOf,
  readBoardFor, trayNumberOf,
} from '../src/chat/board-tools.js';
import { BOARD_MAKE_TOOLS, boardMakeTools, makeMaps, splitLayer } from '../src/chat/board-make.js';
import { BOARD_PLACE_TOOL, BOARD_TICK_TOOL, boardContextText, placeOnBoard, tickOnBoard } from '../src/chat/board.js';
import { createHouseCalls, houseTools, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { encodePng } from '../src/chat/cutout.js';
import { pictureFinder } from '../src/chat/images.js';
import { startTestAgent } from './helpers.js';

/**
 * The drawboard from the chat (D452): the Tools tab's tick, `board_read` of
 * this board or another's, and the changes the agent applies to the board
 * itself and queues for an open page.
 */

const ID = 'c-board1-abcd';
const OTHER = 'c-board2-efgh';

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-board-tools-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const png = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) });

function fakeKey(name) {
  return { name, label: `Key ${name}`, type: 'codex-key', supportsTools: true, picturesPerRequest: () => 10, pictureModels: () => ['img-1'] };
}

function setup(t, { autoBoard = true } = {}) {
  const home = tempHome(t);
  const keys = { a: fakeKey('a') };
  const sessions = {
    [ID]: { id: ID, title: 'Poster', messages: [], autoBoard },
    [OTHER]: { id: OTHER, title: 'Logo', messages: [] },
  };
  const ctx = {
    config: { home },
    providers: { resolve: (n) => keys[n] ?? null, all: () => Object.values(keys) },
    sessions: { get: (id) => sessions[id] ?? null },
  };
  return { home, ctx, session: sessions[ID], sessions };
}

const L = (n, kind = 'paint', more = {}) => ({ id: `l${String(n).padStart(3, '0')}`, kind, name: `L${n}`, w: 100, h: 50, ...more });
const G = (id, name, more = {}) => ({ id, name, on: true, model: { provider: 'a', model: 'img-1' }, prompt: '', params: {}, count: 1, ...more });

async function board(home, b, id = ID) {
  await saveBoard(id, { width: 400, height: 300, layers: [], sections: [], ...b }, home);
}

/* ---------- the tick ---------- */

test('no tools until the Tools tab tick; then board_read and the changes, and place and tick where there is a board', async (t) => {
  const { home, ctx, session } = setup(t, { autoBoard: false });
  const chat = { name: 'chat', type: 'claude', supportsTools: true };
  const names = () => houseTools(ctx, session, { provider: chat }).map((x) => x.name);
  assert.deepEqual(boardChatTools(ctx, session), []);
  assert.ok(!names().some((n) => n.startsWith('board_')), 'off: none');
  session.autoBoard = true;
  assert.deepEqual(names().filter((n) => n.startsWith('board_')), [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS, ...BOARD_PAGE_TOOLS], 'no board yet: read, and the changes that make one');
  await board(home, { layers: [L(1)] });
  assert.deepEqual(names().filter((n) => n.startsWith('board_')), [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS, ...BOARD_PAGE_TOOLS, BOARD_PLACE_TOOL, BOARD_TICK_TOOL]);
  for (const n of [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS, ...BOARD_PAGE_TOOLS]) assert.ok(HOUSE_TOOLS.has(n), n);
  // The context says which: the tools when on, that changing is off when not.
  assert.match(boardContextText(ctx, session, chat), /board_read \(this board, or another conversation's by id or title; layers #l001…, Tray pictures #ti1…, generators #g1…\)/);
  session.autoBoard = false;
  assert.match(boardContextText(ctx, session, chat), /Changing the board from here is off \(the Tools tab's Drawboard tick\)/);
});

test('a call is refused when the tick was turned off since the turn began', async (t) => {
  const { home, ctx, session } = setup(t);
  await board(home, { layers: [L(1)] });
  const events = [];
  const house = createHouseCalls(ctx, { turn: { emit: (e) => events.push(e) }, sessionId: ID });
  const on = JSON.parse((await house.run(BOARD_READ_TOOL, {})).content);
  assert.equal(on.status, 'listed');
  session.autoBoard = false;
  const off = JSON.parse((await house.run(BOARD_READ_TOOL, {})).content);
  assert.equal(off.status, 'refused');
  assert.match(off.detail, /switched off for this conversation \(Tools tab\)/);
  assert.equal(JSON.parse((await house.run(BOARD_TICK_TOOL, { layers: ['l001'], tick: true })).content).status, 'refused');
});

/* ---------- board_read ---------- */

test('ids however written: #l003, l3, L003; #ti5, ti5, 5', () => {
  assert.deepEqual(['#l003', 'l3', 'L003', 'l0003', 'x3', ''].map(layerIdOf), ['l003', 'l003', 'l003', 'l003', null, null]);
  assert.deepEqual(['#ti5', 'ti5', '5', 'TI12', 't5', 'ti'].map(trayNumberOf), [5, 5, 5, 12, null, null]);
});

test('board_read: the whole board, a part, or one item by id; another conversation\'s by its id, read only', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, {
    layers: [L(1, 'paint', { tick: true }), L(2, 'mask', { name: 'Sky', color: '#34c759', description: 'a sunset sky' }), L(3, 'image', { x: 10, y: 20, scale: 0.5 })],
    sections: [G('s1', 'Anime', { prompt: 'anime style', params: { quality: 'high' }, count: 2 }), G('g2', 'Photo', { on: false })],
  });
  addToTray(ID, [{ path: join(home, 'downloads', 'a.png'), stored: 'a.png', section: 'Anime', generator: 'g1', model: 'img-1', provider: 'Key a', width: 64, height: 64, prompt: 'a cat', references: ['l001'], message: 'a cat please' }], { home });

  const all = readBoardFor(ctx, ID, {}).payload;
  assert.equal(all.status, 'listed');
  assert.deepEqual(all.conversation, { id: ID, own: true, title: 'Poster' });
  assert.deepEqual(all.board, { width: 400, height: 300, sized: false, layers: 3, ticked: 1, levels: 3, tray: 1, generatorsOn: 1 });
  assert.deepEqual(all.layers.map((l) => l.id), ['#l003', '#l002', '#l001'], 'top first, as the tab shows them');
  assert.deepEqual(all.layers[0].centre, [35, 32.5], 'its centre on the board');
  assert.equal(all.layers[0].size, '100×50');
  assert.deepEqual([all.layers[1].color, all.layers[1].description], ['#34c759', 'a sunset sky']);
  assert.deepEqual(all.tray.map((p) => [p.id, p.generator, p.generatorName, p.size, p.references[0], p.message]), [['#ti1', '#g1', 'Anime', '64×64', '#l001', 'a cat please']]);
  assert.deepEqual(all.generators.map((g) => [g.id, g.name, g.on, g.model.model, g.count]), [['#g1', 'Anime', true, 'img-1', 2], ['#g2', 'Photo', false, 'img-1', 1]]);
  assert.deepEqual(all.generators[0].params, { quality: 'high' });

  assert.deepEqual(Object.keys(readBoardFor(ctx, ID, { part: 'tray' }).payload), ['status', 'conversation', 'tray']);
  assert.equal(readBoardFor(ctx, ID, { id: '#l2' }).payload.item.name, 'Sky');
  assert.equal(readBoardFor(ctx, ID, { id: 'ti1' }).payload.item.prompt, 'a cat');
  assert.equal(readBoardFor(ctx, ID, { id: '#g2' }).payload.item.name, 'Photo');
  assert.match(readBoardFor(ctx, ID, { id: '#l9' }).payload.detail, /#l9 is not on this board/);
  assert.match(readBoardFor(ctx, ID, { id: 'zz' }).payload.detail, /a layer is #l001, a Tray picture #ti1, a generator #g1/);
  assert.match(readBoardFor(ctx, ID, { part: 'nope' }).payload.detail, /`part` is all/);

  // Another conversation's, by its id: read, and said to be read only.
  await board(home, { layers: [L(1)] }, OTHER);
  const other = readBoardFor(ctx, ID, { conversation: OTHER }).payload;
  assert.deepEqual(other.conversation, { id: OTHER, own: false, title: 'Logo', note: 'Another conversation\'s board: read only.' });
  assert.equal(other.layers.length, 1);
  assert.match(readBoardFor(ctx, ID, { conversation: 'c-none1-zzzz' }).payload.detail, /has no drawboard, or there is no such conversation/);
  // Not an id: read as a title (D662), and none is called that.
  assert.match(readBoardFor(ctx, ID, { conversation: '../x' }).payload.detail, /No other conversation with a drawboard is called "\.\.\/x"/);
});

test('D662: board_read finds another conversation\'s board by its title; none or several, it lists those with one', async (t) => {
  const { home, ctx, sessions } = setup(t);
  const THIRD = 'c-board3-ijkl';
  const FOURTH = 'c-board4-mnop';
  sessions[THIRD] = { id: THIRD, title: 'Logo ideas', messages: [] };
  sessions[FOURTH] = { id: FOURTH, title: 'Notes', messages: [] };
  ctx.sessions.list = () => [sessions[ID], sessions[OTHER], sessions[THIRD], sessions[FOURTH]].map((s) => ({ id: s.id, title: s.title }));
  await board(home, { layers: [L(1)] });
  await board(home, { layers: [L(1), L(2)] }, OTHER);
  await board(home, { layers: [L(1), L(2), L(3)] }, THIRD);

  const logo = readBoardFor(ctx, ID, { conversation: 'logo' }).payload;
  assert.deepEqual([logo.status, logo.conversation.id, logo.layers.length], ['listed', OTHER, 2], 'the same title first, whatever its case');
  assert.equal(readBoardFor(ctx, ID, { conversation: '  Logo   Ideas ' }).payload.conversation.id, THIRD);
  assert.equal(readBoardFor(ctx, ID, { conversation: 'ideas' }).payload.conversation.id, THIRD, 'one containing it');
  const many = readBoardFor(ctx, ID, { conversation: 'o' }).payload;
  assert.match(many.detail, /2 conversations with a drawboard are called like "o": name one by its id/);
  assert.deepEqual(many.conversations, [{ id: OTHER, title: 'Logo' }, { id: THIRD, title: 'Logo ideas' }]);
  const none = readBoardFor(ctx, ID, { conversation: 'Notes' }).payload;
  assert.match(none.detail, /No other conversation with a drawboard is called "Notes"\. These have one/);
  assert.deepEqual(none.conversations.map((c) => c.id), [OTHER, THIRD], 'this one and those without a board left out');
  assert.equal(readBoardFor(ctx, ID, { conversation: 'Poster' }).payload.status, 'refused', 'this conversation is read by leaving it out');
});

test('board_read with see: the layer\'s pixels to a model that reads pictures; said why not otherwise', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1), L(2, 'placement', { w: 0, h: 0 })] });
  const seeing = { name: 'claude', type: 'claude', supportsTools: true, supportsImages: true };
  const blind = { name: 'local', type: 'local', supportsTools: true, supportsImages: false };
  const before = readBoardFor(ctx, ID, { id: '#l001', see: true }, seeing);
  assert.match(before.payload.notSent, /not been saved yet/);
  mkdirSync(join(home, 'drawboards', ID, 'layers'), { recursive: true });
  writeFileSync(join(home, 'drawboards', ID, 'layers', 'l001.png'), png(100, 50));
  const seen = readBoardFor(ctx, ID, { id: '#l001', see: true }, seeing);
  assert.equal(seen.payload.seen, true);
  assert.equal(seen.images.length, 1);
  assert.equal(seen.images[0].mediaType, 'image/png');
  assert.match(readBoardFor(ctx, ID, { id: '#l001', see: true }, blind).payload.notSent, /does not read pictures/);
  assert.match(readBoardFor(ctx, ID, { id: '#l002', see: true }, seeing).payload.notSent, /placement mask/);
  assert.equal(readBoardFor(ctx, ID, { id: '#l001' }, seeing).images, undefined, 'only when asked');
});

/* ---------- the changes, applied by the agent ---------- */

test('a layer changed: applied to the board at once, and queued with its final values for an open page', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1), L(2, 'mask', { color: '#ff3b30' }), L(3, 'image', { x: 10, y: 20 })] });
  const done = changeLayer(ctx, ID, { layer: '#l3', opacity: 0.5, rotation: 90, name: 'Cat' });
  assert.equal(done.payload.status, 'updated');
  const kept = readBoardSync(ID, home).layers.find((l) => l.id === 'l003');
  assert.deepEqual([kept.opacity, kept.rotation, kept.name], [0.5, 90, 'Cat']);
  // Turned about its centre: the centre stayed where it was.
  assert.deepEqual(layerCentre(kept).map((v) => Math.round(v * 1000) / 1000), [60, 45]);
  const op = readOps(ID, home).ops.at(-1);
  assert.equal(op.applied, true);
  assert.equal(op.op, 'layer');
  assert.deepEqual(Object.keys(op.props).sort(), ['name', 'opacity', 'rotation', 'scale', 'x', 'y']);

  changeLayer(ctx, ID, { layer: 'l003', centre: [200, 150], scale: 2 });
  assert.deepEqual(layerCentre(readBoardSync(ID, home).layers.find((l) => l.id === 'l003')).map(Math.round), [200, 150]);

  changeLayer(ctx, ID, { layer: '#l002', color: '#34C759', description: 'sky' });
  assert.deepEqual(['color', 'description'].map((k) => readBoardSync(ID, home).layers[1][k]), ['#34c759', 'sky']);
  assert.match(changeLayer(ctx, ID, { layer: '#l001', color: '#000000' }).payload.detail, /not a mask/);
  assert.match(changeLayer(ctx, ID, { layer: '#l009', opacity: 1 }).payload.detail, /#l009 is not on this board/);
  assert.match(changeLayer(ctx, ID, { layer: '#l001' }).payload.detail, /Nothing to change/);
});

test('moved and deleted: the order changes, a deleted layer\'s pixels and render go', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1), L(2), L(3, 'paint', { tick: true }), L(4, 'placement', { w: 0, h: 0 })] });
  const order = () => readBoardSync(ID, home).layers.map((l) => l.id);
  changeLayer(ctx, ID, { layer: '#l1', move: 'top' });
  assert.deepEqual(order(), ['l002', 'l003', 'l001', 'l004'], 'the top is under the placement mask');
  changeLayer(ctx, ID, { layer: '#l1', move: 'below', of: '#l2' });
  assert.deepEqual(order(), ['l001', 'l002', 'l003', 'l004']);
  changeLayer(ctx, ID, { layer: '#l3', move: 'bottom', opacity: 0.2 });
  assert.deepEqual(order(), ['l003', 'l001', 'l002', 'l004']);
  assert.equal(readBoardSync(ID, home).layers[0].opacity, 0.2, 'a move and a setting in one call');
  assert.match(changeLayer(ctx, ID, { layer: '#l1', move: 'above', of: '#l4' }).payload.detail, /Nothing goes above the placement mask/);
  assert.match(changeLayer(ctx, ID, { layer: '#l1', move: 'above' }).payload.detail, /needs `of`/);

  const dir = join(home, 'drawboards', ID);
  mkdirSync(join(dir, 'layers'), { recursive: true });
  mkdirSync(join(dir, 'send'), { recursive: true });
  writeFileSync(join(dir, 'layers', 'l003.png'), png(4, 4));
  writeFileSync(join(dir, 'send', 'l003.png'), png(4, 4));
  changeLayer(ctx, ID, { layer: '#l3', delete: true });
  assert.deepEqual(order(), ['l001', 'l002', 'l004']);
  assert.equal(existsSync(join(dir, 'layers', 'l003.png')), false);
  assert.equal(existsSync(join(dir, 'send', 'l003.png')), false);
  assert.equal(readBoardSync(ID, home).nextId, 5, 'its id is never given again');
});

test('a generator added, changed and removed, checked against what its image model takes', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { sections: [G('s1', 'Anime')] });
  const added = changeGenerator(ctx, ID, { action: 'add', model: 'img-1', prompt: 'a watercolour', params: { quality: 'high' } });
  assert.equal(added.payload.status, 'updated');
  assert.match(added.payload.detail, /Added #g2 "Generator 2"/);
  const g2 = readBoardSync(ID, home).sections[1];
  assert.deepEqual([g2.id, g2.model, g2.prompt, g2.params], ['g2', { provider: 'a', model: 'img-1' }, 'a watercolour', { quality: 'high' }]);

  changeGenerator(ctx, ID, { action: 'change', generator: '#g1', on: false, name: 'Manga' });
  assert.deepEqual(['on', 'name'].map((k) => readBoardSync(ID, home).sections[0][k]), [false, 'Manga']);
  assert.match(changeGenerator(ctx, ID, { action: 'change', generator: '#g1', params: { quality: 'ultra' } }).payload.detail, /quality is one of/);
  assert.match(changeGenerator(ctx, ID, { action: 'change', generator: '#g1', params: { evil: 'x' } }).payload.detail, /evil is not a parameter/);
  assert.match(changeGenerator(ctx, ID, { action: 'add', model: 'no-such' }).payload.detail, /not a picture model ticked on a key/);
  assert.match(changeGenerator(ctx, ID, { action: 'change', generator: '#g9' }).payload.detail, /not a generator on this board/);
  assert.match(changeGenerator(ctx, ID, { action: 'nope' }).payload.detail, /add, change or remove/);

  changeGenerator(ctx, ID, { action: 'remove', generator: 'Manga' });
  assert.deepEqual(readBoardSync(ID, home).sections.map((g) => g.id), ['g2']);
  const op = readOps(ID, home).ops.at(-1);
  assert.deepEqual([op.op, op.action, op.id, op.applied], ['generator', 'remove', 'g1', true]);
});

test('the size: larger only once the board is sized; flat drawing layers grow with it; a board made by the first change', async (t) => {
  const { home, ctx } = setup(t);
  // No board yet: the first change makes one.
  assert.equal(changeSize(ctx, ID, { width: 800, height: 600 }).payload.status, 'updated');
  assert.deepEqual(['width', 'height'].map((k) => readBoardSync(ID, home)[k]), [800, 600]);
  // The page saves a sized board, having taken that change.
  await board(home, { width: 400, height: 300, sized: true, opsSeen: 1, layers: [L(1, 'paint', { w: 400, h: 300 }), L(2, 'image', { w: 400, h: 300 })] });
  assert.match(changeSize(ctx, ID, { width: 300, height: 300 }).payload.detail, /larger only: it is 400×300/);
  changeSize(ctx, ID, { width: 1000 });
  const b = readBoardSync(ID, home);
  assert.deepEqual([b.width, b.height], [1000, 300]);
  assert.deepEqual([b.layers[0].w, b.layers[0].h], [1000, 300], 'a flat drawing layer grows');
  assert.deepEqual([b.layers[1].w, b.layers[1].h], [400, 300], 'a picture keeps its pixels');
});

test('the Tray: a picture taken out by its id', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, {});
  addToTray(ID, [{ path: 'x' }, { path: 'y' }], { home });
  assert.equal(changeTray(ctx, ID, { action: 'remove', picture: '#ti1' }).payload.status, 'removed');
  assert.deepEqual(readTray(ID, home).pictures.map((p) => p.n), [2]);
  assert.match(changeTray(ctx, ID, { action: 'remove', picture: '#ti1' }).payload.detail, /#ti1 is not in this board's Tray/);
});

/** A Tray picture in Downloads, as generate_image leaves one. */
function trayPicture(home, name, bytes, more = {}) {
  const dir = join(home, 'downloads');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  return addToTray(ID, [{ path: join(dir, name), stored: name, section: 'Anime', generator: 'g1', ...more }], { home })[0];
}

test('board_place takes a Tray id and answers the layer it made, applied by the agent; board_tick is applied at once', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 400, height: 300, sized: true, layers: [L(1)] });
  trayPicture(home, 'p.png', png(800, 300));
  const placed = placeOnBoard(ctx, ID, { picture: '#ti1' }).payload;
  assert.equal(placed.status, 'added');
  assert.equal(placed.layer, '#l002');
  const layer = readBoardSync(ID, home).layers.find((l) => l.id === 'l002');
  assert.deepEqual([layer.kind, layer.w, layer.h, layer.scale, layer.x, layer.y, layer.from], ['image', 800, 300, 0.5, 0, 75, { tray: 1 }], 'fitted inside and centred');
  assert.ok(existsSync(join(home, 'drawboards', ID, 'layers', 'l002.png')), 'a PNG is its pixels as they are');
  assert.equal(readOps(ID, home).ops.at(-1).op, 'add');
  assert.equal(tickOnBoard(ctx, ID, { layers: ['#l1'], tick: true }).payload.status, 'updated');
  assert.equal(readBoardSync(ID, home).layers[0].tick, true, 'in the board itself');
  assert.equal(ticksOf(readBoardSync(ID, home), readOps(ID, home)).get('l001'), true);
});

test('one of Split\'s parts in the Tray: read as what it is, and placed under its name (D631)', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 400, height: 300, sized: true, layers: [L(1)] });
  trayPicture(home, 'split-lantern.png', png(400, 300), { section: 'Split', part: 'lantern', generator: null });
  const [read] = readBoardFor(ctx, ID, { part: 'tray' }).payload.tray;
  assert.deepEqual([read.generatorName, read.part], ['Split', 'lantern']);
  assert.equal(placeOnBoard(ctx, ID, { picture: '#ti1' }).payload.status, 'added');
  assert.equal(readBoardSync(ID, home).layers.find((l) => l.id === 'l002').name, 'lantern');
});

/* ---------- new layers (D452, step 2) ---------- */

test('board_add: paint, masks with their colours in turn, text placed by its centre, on top or above a layer', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 400, height: 300, layers: [L(1), L(2)] });
  const add = (input) => addToBoard(ctx, ID, input).payload;
  assert.equal(add({ kind: 'paint' }).layer, '#l003');
  const m1 = add({ kind: 'mask', description: 'the sky', tick: true });
  const m2 = add({ kind: 'mask', color: '#00FF00', above: '#l1' });
  const b = () => readBoardSync(ID, home);
  const mask = (id) => b().layers.find((l) => l.id === id);
  assert.deepEqual([mask('l004').color, mask('l004').description, mask('l004').tick, mask('l004').w], ['#ff3b30', 'the sky', true, 400]);
  assert.equal(mask('l005').color, '#00ff00');
  assert.deepEqual([m1.layer, m2.layer], ['#l004', '#l005']);
  assert.deepEqual(b().layers.map((l) => l.id), ['l001', 'l005', 'l002', 'l003', 'l004'], 'above #l1; the others on top');
  assert.equal(add({ kind: 'mask' }) && mask('l006').color, '#34c759', 'the third mask\'s colour');

  const words = add({ kind: 'text', text: 'Hello\nworld', font: 'Lora', font_size: 40, color: '#FF0000', centre: [100, 100] });
  assert.equal(words.layer, '#l007');
  const t7 = mask('l007');
  assert.deepEqual(t7.text, { value: 'Hello\nworld', font: 'Lora', size: 40, color: '#ff0000' });
  assert.equal(t7.name, 'Hello');
  assert.deepEqual(layerCentre(t7).map(Math.round), [100, 100]);
  assert.equal(b().sized, true, 'text sizes the board, as on the page');
  assert.equal(b().layers.at(-1).kind, 'placement', 'with the placement mask, once');
  add({ kind: 'text', text: 'again' });
  assert.equal(b().layers.filter((l) => l.kind === 'placement').length, 1);
  assert.equal(readOps(ID, home).ops.at(-1).op, 'add');

  assert.match(add({ kind: 'text', text: '  ' }).detail, /needs its words/);
  assert.match(add({ kind: 'text', text: 'x', font: 'Comic' }).detail, /The font is one of Inter, Lora, JetBrains Mono, Caveat/);
  assert.match(add({ kind: 'sticker' }).detail, /paint, mask, text, a shape, a group or a picture/);
  assert.match(add({ kind: 'paint', above: 'top' }).detail, /`above` is a layer id/);
});

test('a picture: the first on a board gives it its size; one not a PNG is drawn by the page from the Tray', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 1024, height: 1024, layers: [L(1, 'paint', { w: 1024, h: 1024 })] });
  trayPicture(home, 'p.png', png(640, 480));
  const first = addToBoard(ctx, ID, { kind: 'picture', picture: '#ti1' }).payload;
  assert.match(first.detail, /The board took its size, 640×480, from it/);
  const b = readBoardSync(ID, home);
  assert.deepEqual([b.width, b.height, b.sized], [640, 480, true]);
  assert.deepEqual([b.layers[0].w, b.layers[0].h], [640, 480], 'the drawing layer takes the size');
  assert.equal(readOps(ID, home).ops.at(-1).size.width, 640, 'and the page is told');

  // A JPEG: its size from its bytes, its pixels left for the page.
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  trayPicture(home, 'q.jpg', jpeg, { width: null, height: null });
  const second = addToBoard(ctx, ID, { kind: 'picture', picture: 'ti2' }).payload;
  assert.equal(second.status, 'added', second.detail);
  const pic = readBoardSync(ID, home).layers.find((l) => `#${l.id}` === second.layer);
  assert.deepEqual([pic.w, pic.h, pic.from], [3, 2, { tray: 2 }]);
  assert.equal(existsSync(join(home, 'drawboards', ID, 'layers', `${pic.id}.png`)), false);
  assert.match(addToBoard(ctx, ID, { kind: 'picture', picture: '#ti9' }).payload.detail, /not in this board's Tray/);
});

test('a text layer changed: its words, font, size and colour; its old pixels go for the page to draw again', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 400, height: 300, sized: true, layers: [L(1)] });
  addToBoard(ctx, ID, { kind: 'text', text: 'Hi', centre: [200, 150] });
  const png2 = join(home, 'drawboards', ID, 'layers', 'l002.png');
  writeFileSync(png2, png(4, 4));
  const done = changeLayer(ctx, ID, { layer: '#l2', text: 'Hello there', font: 'Caveat', font_size: 80, color: '#0000ff' }).payload;
  assert.match(done.detail, /#l002: words, font, font size, text colour changed/);
  const t2 = readBoardSync(ID, home).layers.find((l) => l.id === 'l002');
  assert.deepEqual(t2.text, { value: 'Hello there', font: 'Caveat', size: 80, color: '#0000ff' });
  assert.deepEqual(layerCentre(t2).map(Math.round), [200, 150], 'its centre kept');
  assert.equal(existsSync(png2), false);
  assert.ok(readOps(ID, home).ops.at(-1).props.text);
  assert.match(changeLayer(ctx, ID, { layer: '#l1', text: 'x' }).payload.detail, /not a text layer/);
  assert.match(changeLayer(ctx, ID, { layer: '#l2', font: 'Nope' }).payload.detail, /The font is one of/);
});

/* ---------- the page and the agent, both writing ---------- */

test('a page that has not taken the agent\'s change cannot save over it; one that has can', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1)] });
  const page = readBoardSync(ID, home);
  changeLayer(ctx, ID, { layer: '#l1', opacity: 0.3 });
  const n = readOps(ID, home).ops.at(-1).n;
  await assert.rejects(saveBoard(ID, { ...page, opsSeen: 0 }, home), /The model changed the board/);
  // The page applies it (the same final value) and saves having seen it.
  await saveBoard(ID, { ...page, layers: [{ ...page.layers[0], opacity: 0.3 }], opsSeen: n }, home);
  assert.equal(readBoardSync(ID, home).layers[0].opacity, 0.3);
});

test('applying a change twice changes nothing more', () => {
  const b = cleanBoard({ width: 100, height: 100, layers: [L(1), L(2), L(3, 'mask')], sections: [G('g1', 'A')] });
  for (const change of [
    { op: 'move', id: 'l001', to: 'top' },
    { op: 'move', id: 'l003', to: 'below', of: 'l002' },
    { op: 'layer', id: 'l002', set: { opacity: 0.4, rotation: 30 } },
    { op: 'tick', ids: ['l001'], tick: true },
    { op: 'size', width: 200, height: 150 },
    { op: 'generator', action: 'set', id: 'g1', generator: G('g1', 'B') },
  ]) {
    const once = applyChange(b, change).board;
    assert.deepEqual(applyChange(once, change).board, once, change.op);
  }
  // Deleted twice: the second finds nothing, and the page skips a layer it does not have.
  const gone = applyChange(b, { op: 'delete', id: 'l001' }).board;
  assert.throws(() => applyChange(gone, { op: 'delete', id: 'l001' }), /#l001 is not on this board/);
});

test('a board never opened keeps its last 500 queued actions, the agent\'s own going first', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1)] });
  placeOnBoard(ctx, ID, { picture: 'none' });
  for (let i = 0; i < 520; i += 1) changeLayer(ctx, ID, { layer: '#l1', opacity: (i % 10) / 10 });
  const ops = readOps(ID, home);
  assert.equal(ops.ops.length, 500);
  assert.equal(ops.next, 521);
});

/* ---------- the session's tick ---------- */

test('autoBoard on a conversation: off when made, set by PATCH, refused when not true or false', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Board' });
  assert.equal(agent.ctx.sessions.get(s.id).autoBoard, false);
  const patch = (body) => agent.fetch(`/sessions/${s.id}`, {
    method: 'PATCH', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await patch({ autoBoard: true })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).autoBoard, true);
  assert.equal((await patch({ autoBoard: 'yes' })).status, 400);
});

/* ---------- the panel and the page ---------- */

test('the Tools tab has the Drawboard tick, saved as autoBoard; the page takes the agent\'s changes', () => {
  const panel = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panel, /\['boardAuto', 'autoBoard'\]/);
  assert.match(panel, /function boardToolRow\(\)[\s\S]*?box\.id = 'boardAuto';[\s\S]*?saveAutoTick\('autoBoard', box\.checked\)/);
  assert.match(panel, /host\.append\(boardToolRow\(\)\);/);
  assert.match(panel, /autoBoard: next\.autoBoard === true,/);
  const page = readFileSync(new URL('../../extension/drawboard/board.js', import.meta.url), 'utf8');
  for (const kind of ['layer', 'move', 'delete', 'generator', 'size']) assert.match(page, new RegExp(`op\\.op === '${kind}'`), kind);
  assert.match(page, /if \(color && layer\.kind === 'mask'\) recolourMask\(layer, color\);/);
  assert.match(page, /x\.id === `g\$\{n\}`/, 'new generators are g1, g2…');
  assert.match(page, /`#ti\$\{p\.n\}`/, 'a Tray tile says its id');
  // Step 2: a layer the agent added, taken with its id; its pixels drawn here when the board has none.
  assert.match(page, /op\.op === 'add'\) \{\s+await applyAdd\(op\);/);
  assert.match(page, /if \(clash && clash\.kind !== m\.kind\) renumber\(clash\);/);
  assert.match(page, /if \(!blob\) \{\s+if \(needsPixels\(layer\)\) \{\s+await fillPixels\(layer\);/);
  assert.match(page, /if \(props\.text && layer\.kind === 'text'\) \{\s+await fillPixels\(layer\);/);
});

/* ---------- drawing and export, done by the open page (D454, step 3) ---------- */

test('board_draw checks every action, then queues it for the page; with the board closed it says so at once', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { width: 400, height: 300, layers: [L(1), L(2, 'mask'), L(3, 'text', { text: { value: 'x', font: 'Inter', size: 20, color: '#000000' } })] });
  const draw = (input) => drawOnBoard(ctx, ID, input).then((r) => r.payload);
  const stroke = { tool: 'brush', brush: 'pencil', points: [[10, 10], [50, 60]], color: '#FF0000', size: 8, opacity: 0.5 };
  const queued = await draw({ layer: '#l1', actions: [stroke, { tool: 'shape', shape: 'arrow', from: [0, 0], to: [100, 100] }, { tool: 'fill', at: [5, 5] }, { tool: 'eraser', points: [[1, 1]] }] });
  assert.equal(queued.status, 'queued');
  assert.match(queued.detail, /4 actions on #l001 queued\. The board is not open: it is drawn when the board next opens\./);
  const op = readOps(ID, home).ops.at(-1);
  assert.deepEqual([op.op, op.layer, op.applied, op.actions.length], ['draw', 'l001', undefined, 4]);
  assert.deepEqual(op.actions[0], { tool: 'brush', brush: 'pencil', points: [[10, 10], [50, 60]], color: '#ff0000', size: 8, opacity: 0.5 });
  assert.match((await draw({ layer: '#l2', actions: [{ tool: 'lasso', points: [[0, 0], [10, 0], [10, 10]] }] })).detail, /a mask: drawn in its own colour, marking its area/);

  assert.match((await draw({ layer: '#l3', actions: [stroke] })).detail, /a text layer: change its words with board_layer/);
  assert.match((await draw({ layer: '#l9', actions: [stroke] })).detail, /not a layer on this board/);
  assert.match((await draw({ layer: '#l1', actions: [] })).detail, /a list of 1 to 50/);
  assert.match((await draw({ layer: '#l1', actions: [{ tool: 'spray' }] })).detail, /Action 1: tool is brush, eraser, shape, fill or lasso/);
  assert.match((await draw({ layer: '#l1', actions: [stroke, { ...stroke, brush: 'crayon' }] })).detail, /Action 2: brush is pen, pencil, marker, airbrush/);
  assert.match((await draw({ layer: '#l1', actions: [{ ...stroke, size: 9999 }] })).detail, /size is 1 to 400 pixels/);
  assert.match((await draw({ layer: '#l1', actions: [{ ...stroke, color: 'red' }] })).detail, /color is #rrggbb/);
  assert.match((await draw({ layer: '#l1', actions: [{ tool: 'lasso', points: [[0, 0], [1, 1]] }] })).detail, /at least three/);
  assert.match((await draw({ layer: '#l1', actions: [{ tool: 'shape', shape: 'star', from: [0, 0], to: [1, 1] }] })).detail, /shape is line, rect, ellipse, arrow/);
  assert.equal(readOps(ID, home).ops.length, 2, 'nothing refused was queued');
});

test('with the board open, a drawing waits for the page and says what it did; an export answers with its path', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const s = agent.ctx.sessions.create({ title: 'Board' });
  await saveBoard(s.id, { width: 100, height: 100, layers: [L(1)], sections: [] }, home);
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const look = () => agent.fetch(`/boards/${s.id}/status`, { headers: auth });
  const lastOp = () => readOps(s.id, home).ops.at(-1).n;
  const stroke = { tool: 'brush', points: [[1, 1], [9, 9]] };

  // The page looks (it has the board open), and answers the drawing it took.
  await look();
  const waiting = drawOnBoard(agent.ctx, s.id, { layer: '#l1', actions: [stroke] });
  const answered = await agent.fetch(`/boards/${s.id}/ops/${lastOp()}/result`, { method: 'POST', headers: auth, body: JSON.stringify({ ok: true, drawn: 1 }) });
  assert.equal(answered.status, 200);
  const drawn = (await waiting).payload;
  assert.equal(drawn.status, 'drawn');
  assert.match(drawn.detail, /Drawn: 1 action on #l001\. The user can undo it on the board\./);

  // One it could not do says why.
  const failing = drawOnBoard(agent.ctx, s.id, { layer: '#l1', actions: [stroke] });
  await agent.fetch(`/boards/${s.id}/ops/${lastOp()}/result`, { method: 'POST', headers: auth, body: JSON.stringify({ ok: false, error: 'the layer is gone' }) });
  const failed = (await failing).payload;
  assert.equal(failed.status, 'failed');
  assert.match(failed.detail, /could not draw it: the layer is gone/);

  // An export: the page uploads the PNG naming the action, and its path comes back.
  const exporting = exportBoard(agent.ctx, s.id, {});
  const n = lastOp();
  const up = await agent.fetch(`/boards/${s.id}/exports?name=Board.png&op=${n}`, { method: 'POST', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'image/png' }, body: png(6, 4) });
  assert.equal(up.status, 201);
  const exported = (await exporting).payload;
  assert.equal(exported.status, 'created');
  assert.equal(exported.size, '6×4');
  assert.ok(exported.path.includes(join('drawboards', s.id, 'exports')), exported.path);
  assert.match(exported.detail, /show_files.*ready_images.*reference_images/);
  assert.match((await exportBoard(agent.ctx, s.id, { layer: '#l7' })).payload.detail, /not a layer with pixels/);
  assert.equal((await agent.fetch(`/boards/${s.id}/ops/0/result`, { method: 'POST', headers: auth, body: '{}' })).status, 400);
});

test('an open board that does not answer in time: the drawing is said to be queued, not lost', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1)] });
  notePageLook(ID);
  const slow = await drawOnBoard(ctx, ID, { layer: '#l1', actions: [{ tool: 'fill', at: [1, 1] }] }, null, { wait: async () => null });
  assert.equal(slow.payload.status, 'queued');
  assert.match(slow.payload.detail, /The board is open but has not done it in 15 s; it does when it next looks\./);
  assert.equal(pageOpen(ID, Date.now() + 9_000), false, 'a board not looked at for 8 s is closed');
});

test('an export made by the chat can be used as a picture in this conversation', async (t) => {
  const { home } = setup(t);
  const dir = join(home, 'drawboards', ID, 'exports');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'board.png'), png(4, 4));
  const finder = await pictureFinder(home, { board: ID });
  const found = await finder.find(join(dir, 'board.png'));
  assert.ok(found.real, JSON.stringify(found));
  assert.equal(found.origin, 'layer');
});

test('the page draws and exports what the chat asks, tells the waiting call, and takes actions queued before its first look', () => {
  const page = readFileSync(new URL('../../extension/drawboard/board.js', import.meta.url), 'utf8');
  assert.match(page, /\} else if \(op\.op === 'draw'\) \{\s+const drawn = await applyDraw\(op\);\s+api\.opResult\(state\.id, op\.n, \{ ok: true, drawn \}\)/);
  assert.match(page, /\} else if \(op\.op === 'export'\) \{\s+await applyExport\(op\);/);
  assert.match(page, /if \(op\.op === 'draw' \|\| op\.op === 'export'\) api\.opResult\(state\.id, op\.n, \{ ok: false, error: err\.message \}\)/);
  assert.match(page, /const stroke = brushOp\(\{ pointerType: 'mouse' \}, layer\);/, 'the board\'s own brush');
  assert.match(page, /await api\.saveExport\(state\.id, name, blob, op\.n\);/);
  assert.match(page, /const unseen = seen\.opsPending > 0 && seen\.opsNext - 1 > state\.opsSeen;/);
  const api = readFileSync(new URL('../../extension/drawboard/api.js', import.meta.url), 'utf8');
  assert.match(api, /opResult: \(id, n, result\) => json\(`\/boards\/\$\{enc\(id\)\}\/ops\/\$\{enc\(n\)\}\/result`/);
});

/* ---------- groups, shapes, splits and maps (D622, step 9) ---------- */

const STREET = [
  L(1, 'image', { parent: 'l004' }), L(2, 'image', { parent: 'l004', x: 100, cut: { of: 'l001', x: 0, y: 0, k: 1, level: 2 } }), L(4, 'group', { w: 0, h: 0 }),
  L(5, 'text', { text: { value: 'x', font: 'Inter', size: 20, color: '#000000' } }), L(6, 'mask'),
];
const places = (home) => readBoardSync(ID, home).layers.map((l) => `${l.id}${l.parent ? `<${l.parent}` : ''}`).join(' ');

test('board_read: which group a layer is in, what a group holds, a picture\'s maps, and the lamps', async (t) => {
  const { home, ctx } = setup(t);
  const maps = { depth: { w: 1, h: 1, edits: 2 }, normals: { w: 1, h: 1, edits: 1 } };
  await board(home, {
    layers: [{ ...STREET[0], maps, edits: 2 }, ...STREET.slice(1), L(7, 'shape', { shape: { kind: 'arrow', from: [0, 0], to: [50, 40], size: 4, color: '#ff0000' }, distance: 1.5 })],
    scene: { relight: 0.6, lamps: [{ id: 'a1', color: '#ffaa00', power: 2, at: [0, 0, -1] }] },
  });
  const { payload } = readBoardFor(ctx, ID, {});
  const by = Object.fromEntries(payload.layers.map((l) => [l.id, l]));
  assert.deepEqual(payload.layers.map((l) => l.id), ['#l007', '#l006', '#l005', '#l004', '#l002', '#l001'], 'a group before what it holds');
  assert.deepEqual(by['#l004'], { id: '#l004', kind: 'group', name: 'L4', visible: true, tick: false, opacity: 1, holds: ['#l002', '#l001'], size: '200×50', centre: [100, 25] });
  assert.equal(by['#l001'].in, '#l004');
  assert.deepEqual(by['#l001'].maps, { depth: 'made', normals: 'out of date' });
  assert.deepEqual([by['#l002'].cutOutOf, by['#l002'].level, by['#l002'].maps], ['#l001', 2, undefined]);
  assert.deepEqual(by['#l007'].shape, { kind: 'arrow', size: 4, color: '#ff0000', filled: false });
  assert.equal(by['#l007'].distanceIn3D, 1.5);
  assert.equal(payload.board.levels, 3);
  assert.deepEqual(payload.board.in3D, { relight: 0.6, sun: 0, sunAngle: 35, turned: false, lamps: [{ id: 'a1', color: '#ffaa00', brightness: 2 }] });
  // A group's pixels are no file.
  const seen = readBoardFor(ctx, ID, { id: '#l4', see: true }, { type: 'claude', supportsImages: true });
  assert.ok(!seen.images);
});

test('board_layer moves layers into groups, out of them and between; the same twice is nothing more', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: STREET });
  const move = (layer, to, of) => changeLayer(ctx, ID, { layer, move: to, ...(of ? { of } : {}) }).payload;
  assert.equal(move('#l5', 'into', '#l4').status, 'updated');
  assert.equal(places(home), 'l001<l004 l002<l004 l005<l004 l004 l006');
  assert.match(move('#l1', 'out').detail, /Moved #l001 out of its group/);
  assert.equal(places(home), 'l002<l004 l005<l004 l004 l001 l006');
  assert.deepEqual((({ op, to, of }) => [op, to, of])(readOps(ID, home).ops.at(-1)), ['move', 'above', 'l004'], 'out of a group is above it');
  assert.equal(move('#l1', 'below', '#l5').status, 'updated', 'beside one in a group is in it');
  assert.equal(places(home), 'l002<l004 l001<l004 l005<l004 l004 l006');
  assert.match(move('#l6', 'into', '#l4').detail, /mask stays outside groups/);
  assert.match(move('#l4', 'into', '#l4').detail, /cannot go inside itself/);
  assert.match(move('#l1', 'into', '#l2').detail, /#l002 is not a group/);
  assert.match(move('#l4', 'out').detail, /not in a group/);
  assert.match(move('#l1', 'into').detail, /needs `of`/);
  const b = readBoardSync(ID, home);
  const once = applyChange(b, { op: 'move', id: 'l005', to: 'into', of: 'l004' }).board;
  assert.deepEqual(applyChange(once, { op: 'move', id: 'l005', to: 'into', of: 'l004' }).board, once);
});

test('a group moved, sized and turned is every layer in it, about their middle; its name and eye are its own', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: STREET });
  const done = changeLayer(ctx, ID, { layer: '#l4', centre: [200, 150], scale: 2, rotation: 90, name: 'Street' });
  assert.match(done.payload.detail, /#l004 and all it holds: centre, scale, rotation changed\. #l004: name changed\./);
  const ops = readOps(ID, home).ops;
  assert.deepEqual(ops.map((o) => o.op), ['layers', 'layer']);
  assert.deepEqual(ops[0].list.map((x) => x.id), ['l001', 'l002']);
  const [one, two] = readBoardSync(ID, home).layers;
  const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${a} is not ${b}`));
  // Side by side, 100 apart, turned: one over the other, 200 apart.
  near(layerCentre(one), [200, 50]);
  near(layerCentre(two), [200, 250]);
  assert.deepEqual([one.scale, one.rotation], [2, 90]);
  assert.equal(readBoardSync(ID, home).layers.find((l) => l.id === 'l004').name, 'Street');
  changeLayer(ctx, ID, { layer: '#l1', delete: true });
  changeLayer(ctx, ID, { layer: '#l2', delete: true });
  assert.match(changeLayer(ctx, ID, { layer: '#l4', centre: [0, 0] }).payload.detail, /empty group/);
});

test('board_add: a group of layers in the place of the highest; a shape where it was drawn, in a group too', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: STREET });
  const add = (input) => addToBoard(ctx, ID, input).payload;
  const made = add({ kind: 'group', name: 'Sign', layers: ['#l2', '#l5'] });
  assert.match(made.detail, /#l007 "Sign" is on the board, a group of #l002, #l005/);
  assert.equal(places(home), 'l001<l004 l004 l002<l007 l005<l007 l007 l006');
  assert.deepEqual(readOps(ID, home).ops.at(-1).inside, ['l002', 'l005']);
  // What is in a group that goes in stays in it.
  add({ kind: 'group', layers: ['l004', 'l001'] });
  assert.equal(places(home), 'l001<l004 l004<l008 l008 l002<l007 l005<l007 l007 l006');
  add({ kind: 'group', in: '#l4' });
  assert.equal(places(home), 'l001<l004 l009<l004 l004<l008 l008 l002<l007 l005<l007 l007 l006');
  assert.match(add({ kind: 'group', layers: ['#l6'] }).detail, /masks stay outside groups/);
  assert.match(add({ kind: 'group', layers: ['#l4'], in: '#l4' }).detail, /inside itself/);
  assert.match(add({ kind: 'mask', in: '#l4' }).detail, /mask stays outside groups/);
  assert.match(add({ kind: 'paint', in: '#l1' }).detail, /#l001 is not a group/);

  add({ kind: 'shape', shape: 'ellipse', from: [10, 20], to: [110, 80], color: '#FF0000', size: 10, filled: true, in: '#l7' });
  const of = () => readBoardSync(ID, home).layers.find((l) => l.kind === 'shape');
  const ellipse = of();
  assert.deepEqual([ellipse.name, ellipse.parent, ellipse.x, ellipse.y, ellipse.w, ellipse.h], ['Ellipse', 'l007', 4, 14, 112, 72]);
  assert.deepEqual(ellipse.shape, { kind: 'ellipse', from: [6, 6], to: [106, 66], size: 10, color: '#FF0000', filled: true });
  assert.match(add({ kind: 'shape', shape: 'star', from: [0, 0], to: [1, 1] }).detail, /line, rect, ellipse, arrow/);
  assert.match(add({ kind: 'shape', shape: 'rect', from: [0, 0] }).detail, /from one \[x, y\] to another/);

  // Changed: thicker, its box grows, and it stays where it is.
  const change = (input) => changeLayer(ctx, ID, { layer: `#${ellipse.id}`, ...input }).payload;
  assert.match(change({ size: 20, color: '#0000ff', filled: false }).detail, /thickness, fill, colour changed/);
  assert.deepEqual([of().x, of().y, of().w, of().h, of().shape.from, of().shape.filled], [-1, 9, 122, 82, [11, 11], false]);
  change({ size: 20 });
  assert.equal(of().x, -1, 'the same again moves nothing');
  change({ shape: 'arrow', filled: true });
  assert.deepEqual([of().shape.kind, of().shape.filled], ['arrow', false]);
  assert.match(changeLayer(ctx, ID, { layer: '#l1', filled: true }).payload.detail, /not a shape/);
  assert.match((await drawOnBoard(ctx, ID, { layer: `#${ellipse.id}`, actions: [{ tool: 'fill', at: [1, 1] }] })).payload.detail, /a shape: change it with board_layer/);
});

test('a field for another kind of layer is left out when there is something else to change, as some models send every field', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: STREET });
  const change = (input) => changeLayer(ctx, ID, input).payload;
  const done = change({ layer: '#l5', opacity: 0.5, color: '#00ff00', description: '', shape: 'line', size: 0, filled: false });
  assert.match(done.detail, /opacity, text colour changed\. Left out, being for another kind of layer: shape, size, filled, description\./);
  assert.equal(readBoardSync(ID, home).layers.find((l) => l.id === 'l005').text.color, '#00ff00');
  assert.equal(change({ layer: '#l6', name: 'Sky', text: '', font: 'Inter', font_size: 48 }).status, 'updated');
  assert.match(change({ layer: '#l1', color: '#000000' }).detail, /not a mask/);
  assert.match(change({ layer: '#l1', text: '' }).detail, /not a text layer/);
  assert.equal(change({ layer: '#l1', filled: false }).status, 'refused');
});

test('board_export with an empty layer is the whole board', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1)] });
  await exportBoard(ctx, ID, { layer: '' }, null, { wait: async () => null });
  assert.equal('layer' in readOps(ID, home).ops.at(-1), false);
});

/** An agent with a picture on a board, and a key that draws with Nano Banana 3. */
async function painter(t, layers = [L(1, 'image')]) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const asked = [];
  const key = {
    name: 'google', label: 'Studio', type: 'gemini-key', supportsTools: true, pictureModels: () => ['gemini-nano-banana-3'], picturesPerRequest: () => 4,
    async generateImage(args) {
      asked.push(args.prompt);
      return { data: png(100, 50), mediaType: 'image/png', cost: 0.05, model: 'gemini-nano-banana-3' };
    },
  };
  agent.ctx.providers = { all: () => [key], resolve: (n) => (n === key.name ? key : null) };
  const s = agent.ctx.sessions.create({ title: 'Board' });
  const home = agent.ctx.config.home;
  await saveBoard(s.id, { width: 100, height: 50, layers, sections: [] }, home);
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  await agent.fetch(`/boards/${s.id}/layers/l001`, { method: 'PUT', headers: { ...headers, 'content-type': 'image/png' }, body: png(100, 50) });
  const answer = async (n, body) => (await agent.fetch(`/boards/${s.id}/ops/${n}/result`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  return { agent, ctx: agent.ctx, id: s.id, home, asked, answer };
}

test('board_split and board_maps are offered with the tick, where a key draws with Nano Banana 3, their prices said', async (t) => {
  const { ctx, id } = await painter(t);
  const session = { id, autoBoard: true };
  const offered = boardMakeTools(ctx, session);
  assert.deepEqual(offered.map((x) => x.name), BOARD_MAKE_TOOLS);
  assert.match(offered[0].description, /about \$0\.10/);
  assert.match(offered[1].description, /about \$0\.05 each/);
  for (const n of BOARD_MAKE_TOOLS) assert.ok(HOUSE_TOOLS.has(n), n);
  assert.match(boardContextText(ctx, session), /board_split and board_maps ask Nano Banana 3, which the user pays for\. Only the user moves the camera/);
  assert.deepEqual(boardMakeTools(ctx, { id }), [], 'not without the tick');
  ctx.providers = { all: () => [], resolve: () => null };
  assert.deepEqual(boardMakeTools(ctx, session), [], 'nor with nothing to draw them');
});

test('board_maps: depth and normals unless others are named; what is made already is not paid for again', async (t) => {
  const { ctx, id, home, asked } = await painter(t, [L(1, 'image'), L(2, 'image', { cut: { of: 'l001', x: 0, y: 0, k: 1, level: 2 } }), L(3)]);
  const { payload } = await makeMaps(ctx, id, { layer: '#l1' });
  assert.deepEqual([payload.status, payload.maps, payload.cost], ['made', { depth: 'made', normals: 'made' }, 0.1]);
  assert.deepEqual(Object.keys(readBoardSync(id, home).layers[0].maps), ['depth', 'normals']);
  const again = await makeMaps(ctx, id, { layer: '#l1' });
  assert.match(again.payload.detail, /Made already/);
  assert.equal(asked.length, 2);
  await makeMaps(ctx, id, { layer: '#l1', maps: ['depth', 'segments'], objects: ['lantern'] });
  assert.equal(asked.length, 3);
  assert.match(asked[2], /The lantern is pure red/);
  assert.match((await makeMaps(ctx, id, { layer: '#l1', maps: ['background-depth'] })).payload.detail, /needs the Background/);
  assert.match((await makeMaps(ctx, id, { layer: '#l1', maps: ['colour'] })).payload.detail, /a list of depth/);
  assert.match((await makeMaps(ctx, id, { layer: '#l2' })).payload.detail, /cut out of #l001/);
  assert.match((await makeMaps(ctx, id, { layer: '#l3' })).payload.detail, /only a picture has maps/);
  assert.equal(asked.length, 3);
});

test('board_split: asked of an open board only, waited for, and its layers answered', async (t) => {
  const deep = L(2, 'image', { cut: { of: 'l001', x: 0, y: 0, k: 1, level: 3 } });
  const { ctx, id, home, answer } = await painter(t, [L(1, 'image'), deep, L(3, 'mask')]);
  const split = (input, wait) => splitLayer(ctx, id, input, null, wait ? { wait } : {});
  assert.match((await split({ layer: '#l1' })).payload.detail, /it is not open: ask the user to open it.*Nothing was spent/s);
  assert.equal(readOps(id, home).ops.length, 0, 'nor left for later');
  notePageLook(id);
  assert.match((await split({ layer: '#l2' })).payload.detail, /already 3 levels down/);
  assert.match((await split({ layer: '#l3' })).payload.detail, /not a picture or a drawing/);
  assert.match((await split({ layer: '#l1', way: 'cut' })).payload.detail, /keep or fill/);
  assert.equal(readOps(id, home).ops.length, 0);

  const waiting = split({ layer: '#l1', objects: ['lantern', 'cat'], most: 3 });
  const op = readOps(id, home).ops.at(-1);
  assert.deepEqual([op.op, op.layer, op.way, op.objects, op.most], ['split', 'l001', 'keep', ['lantern', 'cat'], 3]);
  assert.deepEqual(await answer(op.n, { ok: true, started: true }), { ok: true, waiting: true });
  // The page makes its layers, saves the board, then says so.
  await saveBoard(id, { width: 100, height: 50, opsSeen: op.n, layers: [L(1, 'image', { parent: 'l005', visible: false }), L(4, 'image', { name: 'Lantern', parent: 'l005' }), L(5, 'group')], sections: [] }, home);
  await answer(op.n, { ok: true, group: 'l005', missing: ['cat'] });
  const { payload, note } = await waiting;
  assert.deepEqual([payload.status, payload.group, payload.notFound], ['split', '#l005', ['cat']]);
  assert.deepEqual(payload.layers.map((l) => [l.id, l.name, l.in]), [['#l004', 'Lantern', '#l005'], ['#l001', 'L1', '#l005']]);
  assert.equal(note, 'Split #l001 into 1');

  const failing = split({ layer: '#l1' });
  const { n } = readOps(id, home).ops.at(-1);
  await answer(n, { ok: true, started: true });
  await answer(n, { ok: false, error: 'No objects found.' });
  assert.deepEqual([(await failing).payload.status, (await failing).payload.detail], ['failed', 'Not split: No objects found.']);
});

test('a board that does not begin a split in time never does: the page is told nothing is waiting', async (t) => {
  const { ctx, id, home, answer } = await painter(t);
  notePageLook(id);
  const slow = await splitLayer(ctx, id, { layer: '#l1' }, null, { wait: async () => null });
  assert.match(slow.payload.detail, /did not begin in 15 s, and will not now\. Nothing was spent/);
  const { n } = readOps(id, home).ops.at(-1);
  assert.deepEqual(await answer(n, { ok: true, started: true }), { ok: true, waiting: false });
  // One that began and went quiet, with nothing being made, is given up on.
  let calls = 0;
  const quiet = await splitLayer(ctx, id, { layer: '#l1' }, null, { wait: async () => { calls += 1; return calls === 1 ? { ok: true, started: true } : null; } });
  assert.equal(quiet.payload.status, 'unknown');
  assert.equal(calls, 7, 'one to begin, then a minute and a half');
});

test('the page begins a split only for a call that waits, and takes groups and shapes the chat made', () => {
  const page = readFileSync(new URL('../../extension/drawboard/board.js', import.meta.url), 'utf8');
  assert.match(page, /const \{ waiting \} = await api\.opResult\(id, op\.n, \{ ok: true, started: true \}\);\s+if \(!waiting\) return;/);
  assert.match(page, /const \{ group, missing \} = await split\.now\(layer, op\);\s+await saveNow\(\);\s+await api\.opResult\(id, op\.n, \{ ok: true, group: group\.id, missing \}\);/);
  assert.match(page, /op\.op === 'split'\) \{[^}]*\n\s+applySplit\(op\);/, 'not waited for: what it asks for comes through here');
  assert.match(page, /op\.op === 'layers'/);
  assert.match(page, /op\.to === 'into'/);
  assert.match(page, /\(op\.inside \?\? \[\]\)\.includes\(l\.id\)/);
});
