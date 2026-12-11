import test from 'node:test';
import assert from 'node:assert/strict';

import { away, changedIn, coloursIn, emptyIn, fillOver, guessName } from '../../extension/drawboard/mend.js';
import { acrossAt, band, downAt, outlineOf, pathOf, simpler, solidIn } from '../../extension/drawboard/edges.js';
import { misspelled } from '../../extension/drawboard/makes-words.js';

/**
 * Create on the drawboard (D628): what its pictures are worked with in the
 * page. What Nano Banana 3 is asked is in drawboard-maps.test.js.
 */

const paint = (width, height, at) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set(at(x, y), (y * width + x) * 4);
  return { data, width, height };
};
const at = (p, x, y) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

test('the empty part of a picture: clear and half clear', () => {
  const got = emptyIn(paint(10, 4, (x) => [9, 9, 9, x < 5 ? 255 : x === 5 ? 128 : 0]));
  assert.equal(got.n, 20);
  assert.equal(got.share, 0.5);
  assert.deepEqual([...got.gap.slice(0, 10)], [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
});

test('how far from the marked pixels, no farther than asked', () => {
  const mark = new Uint8Array(9 * 9);
  mark[4 * 9 + 4] = 1;
  const d = away(mark, 9, 9, 3);
  assert.equal(d[4 * 9 + 4], 0);
  assert.equal(d[4 * 9 + 6], 2);
  assert.ok(Math.abs(d[5 * 9 + 5] - Math.SQRT2) < 1e-6);
  assert.equal(d[0], 3);
});

test('what fills the new part: that part alone, running into the old one, in its colours', () => {
  const before = paint(100, 20, (x) => (x < 60 ? [100, 120, 140, 255] : [0, 0, 0, 0]));
  const made = paint(100, 20, (x) => (x < 60 ? [110, 130, 150, 255] : [60, 70, 80, 255]));
  const { gap } = emptyIn(before);
  const got = fillOver(before, made, gap, { soft: 10 });
  assert.deepEqual(at(got, 80, 10), [50, 60, 70, 255], 'a little lighter than it was sent: brought back');
  assert.equal(at(got, 20, 10)[3], 0, 'the old part is let be');
  const seam = at(got, 55, 10);
  assert.ok(seam[3] > 0 && seam[3] < 255, 'it runs out over the seam');
  assert.deepEqual(seam.slice(0, 3), [100, 120, 140]);
});

test('one drawn as something else at the seam is not brought to its colours', () => {
  const before = paint(60, 10, (x) => (x < 30 ? [200, 200, 200, 255] : [0, 0, 0, 0]));
  const made = paint(60, 10, () => [40, 40, 40, 255]);
  assert.deepEqual(at(fillOver(before, made, emptyIn(before).gap, { soft: 6 }), 50, 5), [40, 40, 40, 255]);
});

test('what changed in a picture drawn again', () => {
  const noise = (x, y) => ((x * 7 + y * 13) % 9) - 4;
  const before = paint(200, 120, (x, y) => [120 + noise(x, y), 120, 120, 255]);
  const made = paint(200, 120, (x, y) => (x > 60 && x < 100 && y > 40 && y < 70 ? [220, 30, 30, 255] : [126 - noise(x, y), 126, 126, 255]));
  const got = changedIn(before, made);
  assert.ok(got.share > 0.03 && got.share < 0.09, `${got.share}`);
  assert.equal(got.alpha[55 * 200 + 80], 255);
  assert.equal(got.alpha[100 * 200 + 20], 0, 'a little lighter all over, and noise, are not a change');
  assert.equal(changedIn(before, before).share, 0);
});

test('a painted map’s colours: the largest first, near ones as one, edges left out', () => {
  const got = coloursIn(paint(100, 100, (x, y) => {
    if (x === 50 && y === 50) return [10, 200, 90, 255];
    if (y < 40) return x % 9 ? [142, 197, 242, 255] : [146, 200, 240, 255];
    if (x < 30) return [47, 107, 53, 255];
    return y > 90 ? [0, 0, 0, 0] : [121, 176, 79, 255];
  }));
  assert.deepEqual(got.map((c) => c.hex), ['#8ec5f2', '#79b04f', '#2f6b35']);
  assert.ok(Math.abs(got.reduce((t, c) => t + c.share, 0) - 1) < 0.001);
  assert.ok(got[0].y < 0.25 && got[2].x < 0.2);
  assert.deepEqual(coloursIn(paint(10, 10, () => [0, 0, 0, 0])), []);
});

test('what a colour most likely is', () => {
  const at = (hex, y) => guessName({ hex, y });
  assert.equal(at('#8ec5f2', 0.2), 'sky');
  assert.equal(at('#2f6fb5', 0.7), 'water');
  assert.equal(at('#79b04f', 0.8), 'grass');
  assert.equal(at('#2f6b35', 0.5), 'trees');
  assert.equal(at('#e2cb8c', 0.8), 'sand');
  assert.equal(at('#000000', 0.5), 'dark shadow');
});

test('words read back: spelled right, whatever their case and however they are broken up', () => {
  const read = ['WINTER', 'MARKET', 'Café – every day'];
  assert.deepEqual(misspelled(['Winter Market'], read), []);
  assert.deepEqual(misspelled(['café every day!', ''], read), []);
  assert.deepEqual(misspelled(['Winter Markets', 'every day'], read), ['Winter Markets']);
  assert.deepEqual(misspelled(['夏祭り'], ['夏祭り 土曜']), []);
});

test('a sticker’s edge: the thing, and a band round it', () => {
  const mask = solidIn(paint(40, 40, (x, y) => [0, 0, 0, x >= 15 && x < 25 && y >= 15 && y < 25 ? 255 : 0]));
  assert.equal(mask.reduce((t, v) => t + v, 0), 100);
  const alpha = band(mask, 40, 40, 5);
  assert.equal(alpha[20 * 40 + 20], 255);
  assert.equal(alpha[20 * 40 + 11], 255, 'four pixels out');
  assert.equal(alpha[20 * 40 + 5], 0);
});

test('its outline: closed lines, holes too, with no more corners than it needs', () => {
  const on = (x, y) => x >= 5 && x < 35 && y >= 5 && y < 35 && !(x >= 15 && x < 25 && y >= 15 && y < 25) && !(x === 2 && y === 2);
  const mask = solidIn(paint(40, 40, (x, y) => [0, 0, 0, on(x, y) || (x === 2 && y === 2) ? 255 : 0]));
  const lines = outlineOf(mask, 40, 40).map((l) => simpler(l));
  assert.deepEqual(lines.map((l) => l.length), [4, 4], 'the square and its hole; a speck is left out');
  assert.equal(pathOf([[[0, 0], [4, 0], [4, 4.04]]]), 'M0 0L4 0L4 4Z');
});

test('two things touching at a corner are outlined whole', () => {
  const mask = solidIn(paint(30, 30, (x, y) => [0, 0, 0, (x < 10 && y < 10) || (x >= 10 && x < 20 && y >= 10 && y < 20) ? 255 : 0]));
  const lines = outlineOf(mask, 30, 30);
  const corners = lines.flat();
  assert.ok(corners.some(([x, y]) => x === 0 && y === 0) && corners.some(([x, y]) => x === 20 && y === 20));
});

test('round something: the middle as wide as it is, the sides drawn in, the ends where they were', () => {
  assert.equal(acrossAt(0.5, 0), 0.5);
  assert.ok(Math.abs(acrossAt(1, 0.8) - 1) < 1e-9 && Math.abs(acrossAt(-1, 0.8) + 1) < 1e-9);
  assert.ok(acrossAt(0.5, 0.8) < 0.5);
  assert.equal(downAt(0, true), 1);
  assert.equal(downAt(1, true), 0);
  assert.equal(downAt(0, false), 0);
});
