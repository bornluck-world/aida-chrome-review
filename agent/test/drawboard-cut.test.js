import test from 'node:test';
import assert from 'node:assert/strict';

import { cutOut, fillBehind, findObjects, marksOf, objectAt } from '../../extension/drawboard/cut.js';

/**
 * Split into layers (D622): objects found in a segments map and cut out of
 * their picture. Made-up maps; what Nano Banana 3 draws was tried by hand.
 */

const W = 120;
const H = 80;
const paint = (w, h, at) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) data.set([...at(x, y), 255].slice(0, 4), (y * w + x) * 4);
  return { width: w, height: h, data };
};
const inBox = (x, y, [x0, y0, w, h]) => x >= x0 && y >= y0 && x < x0 + w && y < y0 + h;
const RED = [10, 10, 40, 40];
const BLUE = [70, 30, 20, 30];
const at = (p, x, y) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
/** Two objects on black, uneven as a JPEG is, their edges between colours, and a speck. */
const map = () => paint(W, H, (x, y) => {
  const n = ((x * 7 + y * 13) % 9) - 4;
  if (x === 100 && y === 5) return [0, 255, 0];
  if (x === 50 && y >= 10 && y < 50) return [128, 4, 4];
  if (inBox(x, y, RED)) return [248 + n, 6 + n, 6 + n];
  if (inBox(x, y, BLUE)) return [6 + n, 6 + n, 246 + n];
  return [8 + n, 8 + n, 8 + n];
});

test('a segments map’s objects: the largest first, specks and edges settled', () => {
  const found = findObjects(map());
  assert.equal(found.objects.length, 2);
  assert.deepEqual(found.objects.map((o) => o.name), ['Object 1', 'Object 2']);
  const [red, blue] = found.objects;
  assert.ok(red.area > blue.area);
  assert.deepEqual(blue.box, { x: 70, y: 30, w: 20, h: 30 });
  assert.ok(red.box.w === 40 || red.box.w === 41, 'the in-between edge goes to one side or the other');
  assert.equal(objectAt(found, 20.5, 20.5), red);
  assert.equal(objectAt(found, 100.5, 5.5), null, 'a speck is no object');
  assert.equal(objectAt(found, -1, 5), null);
  assert.deepEqual(findObjects(paint(W, H, () => [3, 3, 3])).objects, [], 'all background');
});

test('objects asked for by colour get their names; another keeps a number', () => {
  const found = findObjects(map(), [{ name: 'lantern', color: [0, 0, 255] }, { name: 'cat', color: [255, 0, 255] }]);
  assert.deepEqual(found.objects.map((o) => o.name), ['Object 1', 'Lantern']);
});

test('an object is cut out with the picture’s own pixels, and what is left is the picture without it', () => {
  const picture = paint(W * 2, H * 2, (x, y) => [x, y, 77]);
  const found = findObjects(map());
  const blue = found.objects[1];
  const cut = cutOut(picture, found, [blue.n]);
  assert.ok(Math.abs(cut.x - 140) <= 2 && Math.abs(cut.y - 60) <= 2 && Math.abs(cut.width - 40) <= 4 && Math.abs(cut.height - 60) <= 4, JSON.stringify([cut.x, cut.y, cut.width, cut.height]));
  assert.deepEqual(at(cut, 20, 30), [cut.x + 20, cut.y + 30, 77, 255]);
  const rest = cutOut(picture, found, [blue.n], { rest: true });
  assert.deepEqual([rest.x, rest.y, rest.width, rest.height], [0, 0, W * 2, H * 2]);
  assert.equal(at(rest, 160, 90)[3], 0, 'a hole where it was');
  assert.deepEqual(at(rest, 5, 5), [5, 5, 77, 255]);
  // Where the picture is see-through already, it stays so.
  const gone = { ...picture, data: new Uint8ClampedArray(picture.data.length) };
  assert.equal(cutOut(gone, found, [blue.n]), null);
});

test('what is behind is laid where the object was, and its shadow with it; the rest keeps its pixels', () => {
  const shadow = [72, 60, 16, 3];
  const picture = paint(W, H, (x, y) => (inBox(x, y, BLUE) ? [200, 0, 0] : inBox(x, y, shadow) ? [30, 30, 30] : [100, 100, 100]));
  // Drawn again, it is a shade off everywhere.
  const behind = paint(W, H, () => [104, 104, 104]);
  const found = findObjects(map());
  const out = fillBehind(picture, behind, found, [found.objects[1].n], { picture, behind });
  assert.deepEqual(at(out, 80, 45), [104, 104, 104, 255]);
  assert.deepEqual(at(out, 80, 61), [104, 104, 104, 255], 'the shadow went with it');
  assert.deepEqual(at(out, 20, 20), [100, 100, 100, 255], 'another object’s place is the picture’s own');
  assert.deepEqual(at(out, 110, 70), [100, 100, 100, 255]);
  assert.deepEqual(at(picture, 80, 45), [200, 0, 0, 255], 'the picture itself is left alone');
});

test('the marks sent with a background request: the chosen in white on black', () => {
  const found = findObjects(map());
  const m = marksOf(found, [found.objects[1].n]);
  assert.deepEqual([m.width, m.height], [W, H]);
  assert.deepEqual(at(m, 80, 45), [255, 255, 255, 255]);
  assert.deepEqual(at(m, 20, 20), [0, 0, 0, 255]);
});
