import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../../extension/drawboard/geometry.js';
import * as S from '../../extension/drawboard/scene.js';

/**
 * A move in 3D kept on the board (D637). What is moved is kept in Flat as the
 * board camera, at the scene's middle, sees it; close in front of that camera
 * a little way in the scene is a long way on the board. A move that would
 * throw something far off, or make it hugely bigger, is refused, and the drag
 * stops where it was fine; the handle along depth is not shown while it
 * points almost at the eye; and Back to its place brings a lost picture back.
 */

const read = (p) => readFileSync(new URL(`../../extension/drawboard/${p}`, import.meta.url), 'utf8');
const near = (a, b, by = 1e-6, words = '') => assert.ok(Math.abs(a - b) <= by, `${words} ${a} is not ${b}`);

// A board as it was when a picture was thrown about a million pixels off it.
const BOARD = { width: 4494, height: 2355 };
const FOV = 100;
const EYE = [10.393, 18.567, 43.303];
const original = { x: 0, y: 0, scale: 1, rotation: 0, w: 3520, h: 2352 };
const handle = S.placeAt(BOARD, FOV, G.centreOf(original), 1.6 * 9.149);

test('the drag that threw a picture off its board: refused once it would be far off or far bigger', () => {
  const at = (z) => {
    const to = [handle[0] + 2, handle[1] - 3, z];
    return S.inFlat(BOARD, FOV, handle, to.map((v, i) => v - handle[i]));
  };
  assert.equal(S.refusal(BOARD, at(-7)), null, 'twice as big, still on the board');
  assert.equal(S.refusal(BOARD, at(-0.5)), 'It would come out more than 10 times bigger.');
  assert.equal(S.refusal(BOARD, at(-0.06)), 'It would come out more than 10 times bigger.');
  assert.equal(S.refusal(BOARD, at(0.5)), 'That is behind the camera.');
  // What Flat had made of the last of these: about 244 times as big.
  const thrown = G.about(original, at(-0.06).middle, at(-0.06).by);
  assert.ok(thrown.scale > 200);
});

test('flung sideways close to the board camera: refused; an ordinary move, or farther back, is fine', () => {
  const B = { width: 1200, height: 800 };
  const close = S.placeAt(B, 60, [600, 400], 0.1);
  assert.equal(S.refusal(B, S.inFlat(B, 60, close, [1, 0, 0])), 'It would land far off the board.');
  const from = S.placeAt(B, 60, [500, 300], 2);
  assert.equal(S.refusal(B, S.inFlat(B, 60, from, [0.3, -0.2, 0.5])), null);
  assert.equal(S.refusal(B, S.inFlat(B, 60, from, [0, 0, -20])), null, 'farther back');
  // Something already far off may be brought nearer, though it is still off.
  const off = S.placeAt(B, 60, [-5000, 400], 2);
  assert.equal(S.refusal(B, S.inFlat(B, 60, off, [0, 0, -2])), null);
  assert.equal(S.refusal(B, S.inFlat(B, 60, off, [-1, 0, 0])), 'It would land far off the board.');
});

test('the handle along depth is not shown while it points within 30° of the eye', () => {
  // The camera the picture was thrown from: its depth arrow about 21° off.
  assert.equal(S.alongDepth(EYE, handle), true);
  assert.equal(S.alongDepth([0, 0, 10], [0, 0, -2]), true, 'straight on');
  assert.equal(S.alongDepth([30, 0, -14], handle), false, 'from the side');
  assert.equal(S.alongDepth([0, 20, -2], [0, 0, -2]), false, 'from above');
  assert.equal(S.alongDepth(handle, handle), false);
});

test('a picture lost off the board goes back where its pieces are, or fitted on it; one on it stays', () => {
  const B = { width: 1000, height: 600 };
  const picture = { id: 'p', kind: 'image', w: 2000, h: 1000, x: 0, y: 0, scale: 0.5, rotation: 0 };
  assert.equal(S.rootHome(B, picture, []), null, 'its middle is on the board');
  // Never split: fitted, as a picture is when it is placed.
  const lost = { ...picture, x: 1_350_000, y: 3_444_000, scale: 3.5, rotation: 12 };
  assert.deepEqual(S.rootHome(B, lost, []), { x: 0, y: 50, scale: 0.5, rotation: 0 });
  // Split: where it was when it was, as its Background has it, turned and sized.
  const was = { x: 120, y: -40, scale: 0.4, rotation: 30 };
  const pieceAt = (cut) => {
    const [x, y] = G.apply(G.matrixOf(was), [cut.x, cut.y]);
    return { id: 'b', kind: 'image', x, y, scale: was.scale * cut.k, rotation: was.rotation, cut: { of: 'p', ...cut } };
  };
  const object = pieceAt({ x: 900, y: 300, k: 0.5 });
  const background = pieceAt({ x: 0, y: 0, k: 1, back: true });
  for (const pieces of [[object, background], [object]]) {
    const home = S.rootHome(B, lost, pieces);
    for (const k of Object.keys(was)) near(home[k], was[k], 1e-6, k);
  }
});

test('the drag stops where it was fine, and that is what is kept; lamps keep their depth handle', () => {
  const threeD = read('three-d.js');
  const view = read('view3d.js');
  const handled = threeD.slice(threeD.indexOf('function onHandle('), threeD.indexOf('function farther('));
  assert.match(handled, /const why = S\.refusal\(state, S\.inFlat\(state, state\.scene\.fov, it\.stand\.at, by\)\);\n\s*if \(why\) \{/);
  // Only a move that is fine is shown, and remembered.
  assert.ok(handled.indexOf('if (why)') < handled.indexOf('it.by = by;'));
  assert.match(handled, /const flat = it\.by && S\.inFlat\(/);
  assert.match(threeD, /view\.setHandle\(lamp \? \(lampOf\(lamp\)\.shown === false \? null : lampOf\(lamp\)\.at\) : stand\?\.at \?\? null, \{ lamp: Boolean\(lamp\) \}\)/);
  assert.match(view, /gizmo\.showZ = lampHandle \|\| !alongDepth\(camera\.position\.toArray\(\), grip\.position\.toArray\(\)\)/);
  // Back to its place: a whole picture through rootHome, and its pieces after where it will be.
  const home = threeD.slice(threeD.indexOf('function homeward('), threeD.indexOf('/* ---------- the bar'));
  assert.match(home, /S\.rootHome\(state, root, /);
  assert.match(home, /const at = \{ \.\.\.root, \.\.\.homeOf\(root\) \};/);
});
