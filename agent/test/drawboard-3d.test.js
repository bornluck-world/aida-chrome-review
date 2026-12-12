import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { cleanBoard } from '../src/boards.js';
import * as D from '../../extension/drawboard/depth.js';
import { SAMPLES } from '../../extension/drawboard/samples.js';
import * as S from '../../extension/drawboard/scene.js';

/**
 * The drawboard in 3D (D622): depth read from its colours, fitted and refined
 * by the normals, made into a surface; where things stand in the scene; what
 * of it is kept with the board. Made-up maps; the test's street was tried by
 * hand.
 */

const picture = (w, h, at) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) data.set([...at(x, y), 255], (y * w + x) * 4);
  return { width: w, height: h, data };
};
const near = (a, b, by = 0.01, words = '') => assert.ok(Math.abs(a - b) <= by, `${words} ${a} is not ${b}`);
const colourOf = ([x, y, z]) => [(1 - x) * 127.5, (1 + y) * 127.5, (1 + z) * 127.5];

/* ---------- depth ---------- */

test('Google’s depth colours as metres; a colour that is none of them says nothing', () => {
  near(D.metresOf(255, 0, 0), 0.8);
  near(D.metresOf(0, 255, 0), 3.23);
  near(D.metresOf(0, 0, 255), 8.71);
  near(D.metresOf(255, 255, 255), 120);
  near(D.metresOf(255, 64, 0), 1.04, 0.02, 'between two');
  assert.ok(Number.isNaN(D.metresOf(128, 128, 128)));
});

test('a depth map read: rainbow, or grey either way; the sky set apart; what is between colours filled in', () => {
  const rainbow = picture(40, 30, (x, y) => (y < 6 ? [255, 255, 255] : x === 20 ? [128, 128, 128] : x < 20 ? [255, 0, 0] : [0, 0, 255]));
  const d = D.readDepth(rainbow);
  assert.equal(d.kind, 'rainbow');
  assert.equal(d.sky[5], 1);
  assert.equal(d.sky[20 * 40 + 5], 0);
  const t = D.between(d);
  near(t[20 * 40 + 5], 0);
  near(t[20 * 40 + 35], 1);
  assert.ok(Number.isFinite(t[20 * 40 + 20]));
  // Lighter lower down: white is near.
  const grey = picture(20, 20, (x, y) => [y * 12, y * 12, y * 12]);
  assert.equal(D.encodingOf(grey), 'white');
  const g = D.between(D.readDepth(grey));
  assert.ok(g[0] > 0.9 && g[19 * 20] < 0.1);
  assert.equal(D.encodingOf(picture(20, 20, (x, y) => [240 - y * 12, 240 - y * 12, 240 - y * 12])), 'black');
  assert.ok(D.between(D.readDepth(grey, 'black'))[0] < 0.1, 'as the user says');
});

test('holes are filled from what is round them', () => {
  const v = Float32Array.from({ length: 64 }, (_, i) => i % 8);
  const known = Uint8Array.from({ length: 64 }, (_, i) => (i === 27 || i === 28 ? 0 : 1));
  const out = D.filled(v, known, 8, 8);
  near(out[27], 3, 1);
  assert.equal(out[26], 2);
  assert.equal(D.filled(v, new Uint8Array(64).fill(1), 8, 8), v);
});

/** A floor seen from 1 above it, up to a wall 8 off; its depths, its normals, the rays. */
function room(w = 60, h = 40) {
  const k = 1 / (h / 2);
  const rays = { from: [(-w / 2) * k, 1], across: [k, 0], down: [0, -k] };
  const L = new Float32Array(w * h);
  const normals = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const ry = 1 - y * k;
      const floor = ry < -1 / 8;
      L[i] = Math.log(floor ? -1 / ry : 8);
      normals.set(floor ? [0, 1, 0] : [0, 0, 1], i * 3);
    }
  }
  return { w, h, rays, L, normals };
}

test('how far the depth goes is fitted to the normals', () => {
  const { w, h, rays, L, normals } = room();
  const t = L.map((v) => v / Math.log(8));
  const fit = D.fitRange(t, normals, rays, w, h);
  assert.ok(fit.range > 3.5 && fit.range < 13, `1 to 8, and fitted as ${fit.range}`);
  assert.ok(fit.agreement > 0.9, `${fit.agreement}`);
  const skip = D.edges(t, w, h);
  assert.ok(D.agreement(L, normals, rays, w, h, skip) > D.agreement(t.map((v) => v * Math.log(1.3)), normals, rays, w, h, skip));
});

test('a floor drawn too near is put right by its normals, the farther part being trusted', () => {
  const { w, h, rays, L, normals } = room();
  const wrong = L.map((v) => (v < 0.5 ? v * 1.6 - 0.3 : v));
  const sure = wrong.map((v) => (v < 0.5 ? 0.02 : 1));
  const right = D.refined(wrong, normals, rays, w, h, { by: 1, cut: 0.3, sure });
  const i = 39 * w + 30;
  assert.ok(Math.abs(right[i] - L[i]) < Math.abs(wrong[i] - L[i]) * 0.6, `${wrong[i]} to ${right[i]}, should be ${L[i]}`);
  near(right[5 * w + 30], Math.log(8), 0.08, 'the wall stays');
  assert.equal(D.refined(wrong, normals, rays, w, h, { by: 0 }), wrong);
});

test('smoothing keeps an edge', () => {
  const L = Float32Array.from({ length: 400 }, (_, i) => (i % 20 < 10 ? 0 : 1) + ((i * 7) % 5) * 0.004);
  const out = D.smoothed(L, 20, 20, { by: 1 });
  assert.ok(out[209] < 0.1 && out[210] > 0.9);
  near(out[205], 0.008, 0.006);
});

test('what stands on the floor is put where the floor under it is, and what stands on that goes with it', () => {
  const { w, h, L, normals } = room();
  const labels = new Uint8Array(w * h);
  // A pot whose foot is at row 34, drawn twice as far off as the floor there; a plant on it.
  for (let y = 20; y <= 34; y += 1) for (let x = 25; x < 33; x += 1) labels[y * w + x] = y < 26 ? 2 : 1;
  const own = Float32Array.from(L, (v, i) => (labels[i] ? L[35 * w] + Math.log(2) : v));
  const lift = D.grounded(own, labels, normals, w, h);
  near(lift.get(1), -Math.log(2), 0.2);
  assert.equal(lift.get(2), lift.get(1));
  // One hung on the wall touches no floor.
  const hung = new Uint8Array(w * h);
  for (let y = 5; y < 10; y += 1) for (let x = 5; x < 9; x += 1) hung[y * w + x] = 3;
  assert.equal(D.grounded(L, hung, normals, w, h).get(3), 0);
});

test('behind an object: its own depth, or a Background’s brought to the same scale and joined to it', () => {
  const [w, h] = [30, 20];
  const wall = Float32Array.from({ length: w * h }, (_, i) => 1 + (i % w) * 0.02);
  const region = Uint8Array.from(wall, (_, i) => (i % w > 10 && i % w < 18 && i > w * 5 && i < w * 15 ? 1 : 0));
  const front = wall.map((v, i) => (region[i] ? 0.2 : v));
  const at = 10 * w + 14;
  near(D.behindOf(front, region, null, w, h)[at], wall[at], 0.08, 'from round it');
  near(D.behindOf(front, region, wall.map((v) => v * 0.8 - 0.3), w, h)[at], wall[at], 0.02, 'on another scale');
  assert.equal(D.behindOf(front, region, null, w, h)[0], front[0]);
});

test('what is behind an object is never nearer than it, from the front', () => {
  const [w, h] = [12, 12];
  const region = Uint8Array.from({ length: 144 }, (_, i) => (i % w > 3 && i % w < 8 ? 1 : 0));
  const front = Float32Array.from({ length: 144 }, (_, i) => (region[i] ? (i < 72 ? 0.5 : 1.4) : 1));
  const behind = new Float32Array(144).fill(1);
  const out = D.keptBehind(behind, front, region, w, h);
  for (let i = 0; i < 144; i += 1) if (region[i]) assert.ok(out[i] >= front[i], `behind at ${i}`);
  assert.equal(out[2 * w + 5], 1, 'left where it was, far enough');
  near(out[10 * w + 5], 1.4, 1e-6, 'pushed back');
  assert.equal(out[10 * w + 1], 1, 'nothing changed away from it');
});

test('an object keeps its own depth up to its edge', () => {
  const [w, h] = [20, 20];
  const inside = Uint8Array.from({ length: 400 }, (_, i) => (i % w > 4 && i % w < 15 ? 1 : 0));
  // The wall behind runs two places in.
  const L = Float32Array.from({ length: 400 }, (_, i) => (i % w > 6 && i % w < 13 ? 0.5 : 2));
  const out = D.within(L, inside, w, h);
  near(out[10 * w + 5], 0.5, 0.05);
  near(out[10 * w + 14], 0.5, 0.05);
});

test('a surface: two triangles a place; where depth jumps, laid on the farther side, so nothing is missing from the front', () => {
  const L = Float32Array.from({ length: 100 }, (_, i) => (i % 10 < 5 ? 0 : 1));
  const made = D.surface(L, 10, 10, { cut: 0.14 });
  assert.equal(made.index.length / 3, 2 * 81);
  for (let k = 0; k < made.index.length; k += 3) {
    const d = [0, 1, 2].map((j) => made.depth[made.index[k + j]]);
    assert.ok(Math.max(...d) - Math.min(...d) < 0.14, 'no triangle spans the jump');
  }
  assert.ok(made.at.length > 100, 'the near corners again, far off');
  const whole = D.surface(L, 10, 10, { cut: 4 });
  assert.equal(whole.at.length, 100);
  assert.equal(D.surface(L, 10, 10, { keep: new Uint8Array(100) }).index.length, 0);
  assert.ok(D.surface(L, 10, 10, { without: Uint8Array.from(L) }).index.length < made.index.length);
});

/* ---------- dropped files ---------- */

test('dropped files are sorted by what they look like, then by name', () => {
  const hue = (x) => [[255, 0, 0], [255, 128, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255]][Math.floor(x / 10)];
  const looks = {
    depth: picture(60, 40, (x) => hue(x)),
    normals: picture(60, 40, (x, y) => colourOf(x < 30 ? [0, 0, 1] : y < 20 ? [0, 1, 0] : [0.7, 0, 0.7])),
    segments: picture(60, 40, (x, y) => (x > 10 && x < 30 && y > 10 ? [255, 0, 0] : x > 40 ? [0, 0, 255] : [2, 2, 2])),
    grey: picture(60, 40, (x) => [x * 4, x * 4, x * 4]),
    colour: picture(60, 40, (x, y) => [80 + ((x * 7) % 60), 90 + ((y * 5) % 50), 70]),
  };
  for (const [look, p] of Object.entries(looks)) assert.equal(D.lookOf(p), look);

  const sort = (...files) => D.sortFiles(files.map(([name, look]) => ({ name, look })));
  assert.deepEqual(sort(['a', 'normals'], ['b', 'colour'], ['c', 'depth'], ['d', 'segments']), ['normals', 'colour', 'depth', 'segments']);
  assert.deepEqual(sort(['street_bg_depth.png', 'depth'], ['street_depth.png', 'depth']), ['background-depth', 'depth'], 'two depths, by name');
  assert.deepEqual(sort(['1.png', 'depth'], ['2.png', 'depth']), ['depth', 'background-depth']);
  assert.deepEqual(sort(['background.png', 'colour'], ['street.png', 'colour']), ['background', 'colour']);
  assert.deepEqual(sort(['photo.png', 'grey']), ['colour'], 'a black and white photograph');
  assert.deepEqual(sort(['photo-depth.png', 'grey']), ['depth']);
  assert.deepEqual(sort(['1', 'segments'], ['2', 'segments']), ['segments', null]);
});

test('each sample has its picture and all five of its maps', () => {
  for (const s of SAMPLES) {
    for (const p of ['colour', 'depth', 'normals', 'segments', 'background', 'background-depth']) {
      assert.ok(existsSync(new URL(`../../extension/drawboard/samples/${s.key}/${p}.webp`, import.meta.url)), `${s.key} ${p}`);
    }
  }
});

/* ---------- the scene ---------- */

const BOARD = { width: 1200, height: 800 };

test('a board point at any depth is in front of that point; moved in 3D, so in Flat', () => {
  for (const d of [0.5, 1, 7]) {
    const [x, y] = S.boardOf(BOARD, 60, S.placeAt(BOARD, 60, [300, 650], d));
    near(x, 300, 1e-6);
    near(y, 650, 1e-6);
  }
  const from = S.placeAt(BOARD, 60, [600, 400], 2);
  assert.deepEqual(from.map((v) => Math.abs(v)), [0, 0, 2]);
  // Twice as near: twice as large.
  const nearer = S.inFlat(BOARD, 60, from, [0, 0, 1]);
  assert.equal(nearer.far, 0.5);
  assert.equal(nearer.by.k, 2);
  near(nearer.by.dx, 0, 1e-9);
  const right = S.inFlat(BOARD, 60, from, [0.1, 0, 0]);
  assert.equal(right.by.k, 1);
  assert.ok(right.by.dx > 0);
  assert.equal(S.inFlat(BOARD, 60, from, [0, 0, 2.5]), null, 'not through the camera');
});

test('a move shown as it is dragged is what Flat will have: each place in front of the same board point', () => {
  const from = S.placeAt(BOARD, 60, [500, 300], 2);
  const by = [0.3, -0.2, 0.5];
  const flat = S.inFlat(BOARD, 60, from, by);
  const m = S.pushOf(by, 2);
  // Somewhere else in what is moved, farther off than its middle.
  const p = S.placeAt(BOARD, 60, [700, 420], 5);
  const there = [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  near(there[2], -5 * flat.far, 1e-9);
  const [x, y] = S.boardOf(BOARD, 60, there);
  near(x, flat.middle[0] + (700 - flat.middle[0]) * flat.by.k + flat.by.dx, 1e-6);
  near(y, flat.middle[1] + (420 - flat.middle[1]) * flat.by.k + flat.by.dy, 1e-6);
});

test('nearer goes above what it passed, farther below; a background is never gone behind', () => {
  const list = [{ id: 'back', depth: 3, back: true }, { id: 'a', depth: 2 }, { id: 'me', depth: 2.5 }, { id: 'b', depth: 1.5 }, { id: 'hidden' }, { id: 'c', depth: 1 }];
  assert.equal(S.passing(list, 'me', 2.5, 1.2), 3, 'past a and b: above b');
  assert.equal(S.passing(list, 'me', 2.5, 0.8), 5);
  assert.equal(S.passing(list, 'me', 2.5, 1.8), null, 'above a already');
  assert.equal(S.passing(list, 'me', 2.5, 6), null);
  assert.equal(S.passing(list, 'c', 1, 1.7), 3, 'below b');
  assert.equal(S.passing(list, 'c', 1, 6), 1, 'below all but the background');
  assert.equal(S.passing(list, 'back', 3, 1.8), 2, 'which may itself be brought nearer');
  assert.equal(S.passing(list, 'me', 2.5, 2.5), null);
});

test('what is kept is in the scene’s order: each over what it is in front of, and otherwise as it was', () => {
  assert.deepEqual(S.stacked(4, () => false), [0, 1, 2, 3]);
  assert.deepEqual(S.stacked(4, (i, j) => i === 0 && j === 2), [1, 2, 0, 3]);
  assert.deepEqual(S.stacked(3, (i, j) => (i + 1) % 3 === j).toSorted(), [0, 1, 2], 'in a ring, each is there still');
});

test('a new lamp has the first name not used', () => {
  assert.equal(S.lampId([]), 'a1');
  assert.equal(S.lampId([{ id: 'a1' }, { id: 'a3' }]), 'a2');
});

test('flat layers stand in front of the pictures, in order; one under them all, behind', () => {
  const d = S.cardDepths([{ id: 'sky' }, { id: 'street', solid: true }, { id: 'ink' }, { id: 'title' }, { id: 'put', distance: 3 }], { near: 1, far: 8 });
  assert.ok(d.get('sky') > 8);
  assert.ok(d.get('ink') < 1 && d.get('title') < d.get('ink'));
  assert.equal(d.get('put'), 3);
  assert.equal(d.has('street'), false);
});

test('depth spread as chosen goes from 1 to the range', () => {
  for (const curve of ['log', 'linear', 'inverse']) {
    near(S.spread(0, 6, curve), 0, 1e-9);
    near(S.spread(1, 6, curve), Math.log(6), 1e-9);
  }
  assert.ok(S.spread(0.5, 6, 'linear') > S.spread(0.5, 6, 'log') && S.spread(0.5, 6, 'log') > S.spread(0.5, 6, 'inverse'));
});

test('a scene is kept with its board, what is wrong in it put right', () => {
  const fresh = S.cleanScene(null);
  assert.deepEqual([fresh.show, fresh.as, fresh.detail, fresh.fit, fresh.fov, fresh.view], ['colour', 'surface', null, true, 60, null]);
  assert.deepEqual([fresh.shade, fresh.soft], [0, 0.4], 'no shadows until they are turned up');
  const s = S.cleanScene({
    show: 'hologram', detail: 'low', fov: 500, sun: -3, shade: 0.7, soft: 4, sway: 'yes', only: true, view: { from: [1, 2, 3], to: [0, 0, -2] },
    lamps: [{ id: 'a1', color: '#ff0000', power: 9, at: [1, 2, -3] }, { id: 'a1', at: [0, 0, 0] }, { id: 'x', at: [0, 0, 0] }, { id: 'a2', color: 'red', at: [0, 0, 'b'] }, { id: 'a3', at: [0, 0, -1] }],
  });
  assert.deepEqual([s.show, s.detail, s.fov, s.sun, s.shade, s.soft, s.sway, s.only], ['colour', 'low', 100, 0, 0.7, 1, true, true]);
  assert.deepEqual(s.view, { from: [1, 2, 3], to: [0, 0, -2] });
  assert.deepEqual(s.lamps, [{ id: 'a1', color: '#ff0000', power: 3, reach: 1, shade: 1, shown: true, at: [1, 2, -3] }, { id: 'a3', color: '#ffb070', power: 1, reach: 1, shade: 1, shown: true, at: [0, 0, -1] }]);
  assert.equal(S.cleanScene({ lamps: Array.from({ length: 20 }, (_, i) => ({ id: `a${i + 1}`, at: [0, 0, 0] })) }).lamps.length, S.LAMPS_MOST);
  const board = { width: 10, height: 10, layers: [{ id: 'l001', kind: 'image', w: 1, h: 1, distance: 0.5 }, { id: 'l002', kind: 'image', w: 1, h: 1, distance: -4 }], scene: { fov: 30 } };
  assert.equal(cleanBoard(board).scene.fov, 30);
  assert.deepEqual(cleanBoard(board).layers.map((l) => l.distance), [0.5, undefined]);
  assert.equal('scene' in cleanBoard({ ...board, scene: undefined }), false, 'a board never seen in 3D has none');
});
