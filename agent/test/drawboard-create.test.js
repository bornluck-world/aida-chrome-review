import test from 'node:test';
import assert from 'node:assert/strict';

import { away, changedIn, emptyIn, fillOver } from '../../extension/drawboard/mend.js';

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
