import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  addToTray, applyChange, changeBoard, cleanBoard, layerCentre, readBoardSync, readOps, readTray, saveBoard, ticksOf,
} from '../src/boards.js';
import {
  BOARD_EDIT_TOOLS, BOARD_READ_TOOL, boardChatTools, changeGenerator, changeLayer, changeSize, changeTray, layerIdOf,
  readBoardFor, trayNumberOf,
} from '../src/chat/board-tools.js';
import { BOARD_PLACE_TOOL, BOARD_TICK_TOOL, boardContextText, placeOnBoard, tickOnBoard } from '../src/chat/board.js';
import { createHouseCalls, houseTools, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { encodePng } from '../src/chat/cutout.js';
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
  assert.deepEqual(names().filter((n) => n.startsWith('board_')), [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS], 'no board yet: read, and the changes that make one');
  await board(home, { layers: [L(1)] });
  assert.deepEqual(names().filter((n) => n.startsWith('board_')), [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS, BOARD_PLACE_TOOL, BOARD_TICK_TOOL]);
  for (const n of [BOARD_READ_TOOL, ...BOARD_EDIT_TOOLS]) assert.ok(HOUSE_TOOLS.has(n), n);
  // The context says which: the tools when on, that changing is off when not.
  assert.match(boardContextText(ctx, session, chat), /board_read \(this board, or another conversation's by id; layers #l001…, Tray pictures #ti1…, generators #g1…\)/);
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
  assert.deepEqual(all.board, { width: 400, height: 300, sized: false, layers: 3, ticked: 1, tray: 1, generatorsOn: 1 });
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
  assert.match(readBoardFor(ctx, ID, { conversation: '../x' }).payload.detail, /not a conversation id/);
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

test('board_place takes a Tray id; board_tick is applied at once and still counted for the next message', async (t) => {
  const { home, ctx } = setup(t);
  await board(home, { layers: [L(1)] });
  addToTray(ID, [{ path: join(home, 'p.png'), stored: 'p.png', section: 'Anime' }], { home });
  assert.equal(placeOnBoard(ctx, ID, { picture: '#ti1' }).payload.status, 'added');
  assert.equal(readOps(ID, home).ops.at(-1).op, 'place', 'placing needs the page: queued, not applied');
  assert.equal(readOps(ID, home).ops.at(-1).applied, undefined);
  assert.equal(tickOnBoard(ctx, ID, { layers: ['#l1'], tick: true }).payload.status, 'updated');
  assert.equal(readBoardSync(ID, home).layers[0].tick, true, 'in the board itself');
  assert.equal(ticksOf(readBoardSync(ID, home), readOps(ID, home)).get('l001'), true);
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
});
