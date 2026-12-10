import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import * as G from '../../extension/drawboard/geometry.js';
import * as S from '../../extension/drawboard/svg.js';
import { applyChange, BOARDS_DIR, cleanBoard } from '../src/boards.js';

/**
 * The drawboard's groups and SVG (D622): a board written out as one, what of
 * one from outside is let in, and groups in the board's own file.
 */

const BOARD = 'c-mwm902m5-6y1e';
const layer = (id, more = {}) => ({ id, kind: 'paint', name: id, w: 10, h: 10, ...more });
const group = (id, more = {}) => ({ id, kind: 'group', name: id, ...more });
const board = (...layers) => ({ width: 100, height: 80, layers });

/* ---------- out ---------- */

test('a board is one SVG: groups as groups, pixels as pictures inside, text as text', () => {
  const out = S.boardSvg({
    width: 900, height: 1200, title: 'Sale & more',
    items: [{
      layer: group('l003', { name: 'Title group', opacity: 0.5 }),
      items: [
        { layer: layer('l001', { name: 'Photo', opacity: 1 }), matrix: [1, 0, 0, 1, 5, 6.1234567], href: 'data:image/png;base64,AA==', w: 10, h: 10 },
        { layer: layer('l002', { name: '<b>', kind: 'text', opacity: 1 }), matrix: [0, 1, -1, 0, 0, 0], svg: S.textSvg({ value: 'Up <to>\n50%', font: 'In"ter', size: 20, color: '#123456', weight: 700, italic: true, spacing: 2 }, { x: 4, y: 22, line: 25 }) },
      ],
    }],
  });
  assert.match(out, /viewBox="0 0 900 1200" width="900" height="1200"/);
  assert.match(out, /<title>Sale &amp; more<\/title>/);
  assert.match(out, /<g id="title-group-l003" opacity="0.5"><title>Title group<\/title>/);
  assert.match(out, /<g id="photo-l001" transform="matrix\(1 0 0 1 5 6.12346\)"><title>Photo<\/title><image width="10" height="10" href="data:image\/png;base64,AA=="\/><\/g>/);
  assert.match(out, /<title>&lt;b&gt;<\/title>/, 'a name is never markup');
  assert.match(out, /<text x="4" y="22" font-family="&quot;Inter&quot;, sans-serif" font-size="20" fill="#123456" font-weight="700" font-style="italic" letter-spacing="2" xml:space="preserve">Up &lt;to&gt;<\/text><text x="4" y="47"/);
});

test('a shape is its own layer: the box round it, and its SVG in that box', () => {
  const box = S.shapeBox({ kind: 'rect', size: 6 }, [300, 250], [100, 100]);
  assert.deepEqual(box, { x: 96, y: 96, w: 208, h: 158, from: [204, 154], to: [4, 4] });
  assert.match(S.shapeSvg({ kind: 'rect', from: box.from, to: box.to, size: 6, color: '#ff0000', filled: false }), /^<rect x="4" y="4" width="200" height="150" fill="none" stroke="#ff0000" stroke-width="6"/);
  assert.match(S.shapeSvg({ kind: 'ellipse', from: [0, 0], to: [20, 10], size: 2, color: '#000000', filled: true }), /^<ellipse cx="10" cy="5" rx="10" ry="5" fill="#000000"\/>$/);
  assert.match(S.shapeSvg({ kind: 'arrow', from: [0, 0], to: [50, 0], size: 2, color: '#000000' }), /^<line .*<polygon points="50,0 /);
});

/* ---------- in ---------- */

test('of an SVG from outside, only drawing is let in: no script, no event, nothing from another address', () => {
  for (const tag of ['script', 'style', 'foreignObject', 'iframe', 'a', 'animate', 'set']) assert.equal(S.SAFE_TAGS.has(tag), false, tag);
  assert.deepEqual(S.safeAttribute('rect', 'onclick', 'x()'), { left: 'event' });
  assert.deepEqual(S.safeAttribute('svg', 'ONLOAD', 'x()'), { left: 'event' });
  assert.deepEqual(S.safeAttribute('image', 'href', 'https://x.test/a.png'), { left: 'link' });
  assert.deepEqual(S.safeAttribute('image', 'href', 'data:image/svg+xml;base64,AA=='), { left: 'link' });
  assert.deepEqual(S.safeAttribute('image', 'xlink:href', ' data:image/png;base64,AA== '), { name: 'href', value: 'data:image/png;base64,AA==' });
  assert.deepEqual(S.safeAttribute('use', 'href', 'other.svg#a'), { left: 'link' });
  assert.deepEqual(S.safeAttribute('use', 'href', '#a'), { name: 'href', value: '#a' });
  assert.deepEqual(S.safeAttribute('rect', 'fill', 'url(#g)'), { name: 'fill', value: 'url(#g)' });
  for (const bad of ['url(https://x.test/#g)', 'url(//x.test#g)', 'ur\\6c(https://x.test)', 'url("#g") url(x.svg#h)', 'javascript:x()']) {
    assert.deepEqual(S.safeAttribute('rect', 'fill', bad), { left: 'link' }, bad);
  }
  assert.deepEqual(S.safeAttribute('rect', 'data-x', '1'), { left: 'other' });
  assert.deepEqual(S.safeStyle('fill: red; stroke: url(http://x.test/a#b); position: fixed; /* */ opacity: .5 !important'), { kept: [['fill', 'red'], ['opacity', '.5']], left: true });
  assert.equal(S.prefixed("url('#a') url(#b)", 'p-'), 'url(#p-a) url(#p-b)');
});

test('what was left out of an SVG, its names and its fonts, in words', () => {
  assert.equal(S.leftOut({ script: 1, link: 2, event: 0 }), '1 script, 2 web links');
  assert.equal(S.leftOut({}), null);
  assert.equal(S.nameOf('subject-girl_bicycle'), 'Subject girl bicycle');
  assert.equal(S.nameOf('', 'Shape'), 'Shape');
  const have = ['Inter', 'Lora', 'JetBrains Mono', 'Caveat'];
  assert.deepEqual(S.nearestFont("'Playfair Display', Georgia, serif", have), { font: 'Lora', missing: 'Playfair Display' });
  assert.deepEqual(S.nearestFont('Montserrat, sans-serif', have), { font: 'Inter', missing: 'Montserrat' });
  assert.deepEqual(S.nearestFont('lora, serif', have), { font: 'Lora', missing: null });
  assert.deepEqual(S.nearestFont('sans-serif', have), { font: 'Inter', missing: null });
});

test('a matrix that moves, sizes evenly and turns is a place; a skew or a mirror is not', () => {
  const place = S.placeOfMatrix(G.matrixOf({ x: 5, y: -3, scale: 1.5, rotation: 30 }));
  assert.deepEqual(Object.fromEntries(Object.entries(place).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])), { x: 5, y: -3, scale: 1.5, rotation: 30 });
  assert.equal(S.placeOfMatrix([-1, 0, 0, 1, 0, 0]), null);
  assert.equal(S.placeOfMatrix([1, 0, 0.5, 1, 0, 0]), null);
  assert.equal(S.placeOfMatrix([1, 0, 0, 2, 0, 0]), null);
});

test('a group moves, sizes and turns what is in it as one', () => {
  const l = { x: 10, y: 0, scale: 2, rotation: 0, w: 10, h: 10 };
  const turned = G.about(l, [0, 0], { k: 1.5, turn: 90, dx: 100 });
  assert.deepEqual([Math.round(turned.x), Math.round(turned.y), turned.scale, turned.rotation], [100, 15, 3, 90]);
  // As one layer alone turns about its own middle.
  const middle = G.centreOf(l);
  const a = G.aboutCentre(l, { scale: 3, rotation: 40 });
  const b = G.about(l, middle, { k: 1.5, turn: 40 });
  for (const k of ['x', 'y', 'scale', 'rotation']) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, k);
  assert.ok(G.about({ ...l, scale: 0.02 }, middle, { k: 0.0001 }).scale >= 0.0099, 'never to nothing');
  assert.deepEqual(G.boxRound([[3, 9], [-1, 4]]), [[-1, 4], [3, 4], [3, 9], [-1, 9]]);
  assert.equal(G.boxRound([]), null);
});

/* ---------- groups, in the board's file ---------- */

test('a board keeps its groups, and refuses a parent that is not one', () => {
  const clean = cleanBoard(board(layer('l001', { parent: 'l002' }), group('l002', { folded: true }), layer('l003')));
  assert.equal(clean.version, 2);
  assert.equal(clean.levels, 3);
  assert.deepEqual(clean.layers.map((l) => [l.id, l.parent ?? null]), [['l001', 'l002'], ['l002', null], ['l003', null]]);
  assert.equal(clean.layers[1].folded, true);
  assert.throws(() => cleanBoard(board(layer('l001', { parent: 'l009' }))), /not on the board/);
  assert.throws(() => cleanBoard(board(layer('l001', { parent: 'l002' }), layer('l002'))), /not a group/);
  assert.throws(() => cleanBoard(board(group('l001', { parent: 'l002' }), group('l002', { parent: 'l001' }))), /inside itself/);
  assert.equal(cleanBoard({ ...board(), levels: 99 }).levels, 6);
  // A mask stays outside groups, whatever it says.
  assert.equal(cleanBoard(board(layer('l001', { kind: 'mask', parent: 'l002' }), group('l002'))).layers.find((l) => l.id === 'l001').parent, undefined);
});

test('shapes, vectors and text set as an SVG sets it are kept with the board', () => {
  const { layers } = cleanBoard(board(
    layer('l001', { kind: 'shape', shape: { kind: 'arrow', from: [1, 2], to: [3, 4], size: 5, color: '#abcdef', filled: 'yes' } }),
    layer('l002', { kind: 'vector', svg: '<path d="M0 0"/>' }),
    layer('l003', { kind: 'text', text: { value: 'a', font: 'Lora', size: 20, color: '#000000', weight: 700, italic: true, spacing: 2 } }),
    layer('l004', { kind: 'image', cut: { of: 'l002', x: 4, y: 5, k: 0.5, level: 2 } }),
  ));
  assert.deepEqual(layers[0].shape, { kind: 'arrow', from: [1, 2], to: [3, 4], size: 5, color: '#abcdef', filled: false });
  assert.equal(layers[1].svg, '<path d="M0 0"/>');
  assert.deepEqual([layers[2].text.weight, layers[2].text.italic, layers[2].text.spacing], [700, true, 2]);
  assert.deepEqual(layers[3].cut, { of: 'l002', x: 4, y: 5, k: 0.5, level: 2 });
});

test('a group deleted from the chat goes with all in it; a move keeps to its group', () => {
  const start = cleanBoard(board(layer('l001', { parent: 'l003' }), layer('l002', { parent: 'l003' }), group('l003'), layer('l004')));
  const gone = applyChange(start, { op: 'delete', id: 'l003' }).board;
  assert.deepEqual(gone.layers.map((l) => l.id), ['l004']);
  const up = applyChange(start, { op: 'move', id: 'l001', to: 'top' }).board;
  assert.deepEqual(up.layers.map((l) => `${l.id}<${l.parent ?? ''}`), ['l002<l003', 'l001<l003', 'l003<', 'l004<']);
  const out = applyChange(start, { op: 'move', id: 'l001', to: 'above', of: 'l004' }).board;
  assert.deepEqual(out.layers.map((l) => `${l.id}<${l.parent ?? ''}`), ['l002<l003', 'l003<', 'l004<', 'l001<']);
  assert.throws(() => applyChange(start, { op: 'move', id: 'l003', to: 'above', of: 'l001' }), /inside itself/);
});

test('a board from before groups opens as it was, its file kept as board.v1.json when first saved', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const put = (body) => agent.fetch(`/boards/${BOARD}`, { method: 'PUT', headers, body: JSON.stringify(body) });
  await put(board(layer('l001')));
  const dir = join(agent.ctx.config.home, BOARDS_DIR, BOARD);
  assert.equal(existsSync(join(dir, 'board.v1.json')), false, 'a new board has none');
  const old = JSON.stringify({ ...JSON.parse(readFileSync(join(dir, 'board.json'), 'utf8')), version: 1, levels: undefined });
  writeFileSync(join(dir, 'board.json'), old);
  const got = await (await agent.fetch(`/boards/${BOARD}`, { headers })).json();
  assert.deepEqual([got.version, got.levels, got.layers.map((l) => l.id)], [2, 3, ['l001']]);
  await put(got);
  assert.equal(readFileSync(join(dir, 'board.v1.json'), 'utf8'), old);
});

test('an SVG downloaded from a board is kept in Downloads; one that is not an SVG is refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const post = (name, body, type = 'image/svg+xml') => agent.fetch(`/boards/${BOARD}/exports?name=${name}`, { method: 'POST', headers: { authorization: `Bearer ${agent.token}`, 'content-type': type }, body });
  const svg = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>';
  const ok = await post('My%20board.svg', svg);
  assert.equal(ok.status, 201);
  const dir = join(agent.ctx.config.home, 'downloads');
  const file = readdirSync(dir).find((f) => f.endsWith('.svg'));
  assert.equal(readFileSync(join(dir, file), 'utf8'), svg);
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  assert.deepEqual([index[file].name, index[file].kind], ['My board.svg', 'svg']);
  assert.equal((await post('x.svg', 'MZ nothing of the kind, and long enough')).status, 415);
  assert.equal(readdirSync(dir).filter((f) => f.includes('part')).length, 0, 'nothing left behind');
});
