import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A lamp's light goes as far as the scene is deep (D638). It fell off with
 * the distance in the scene's own units, so a scene pushed back (its middle 9
 * times as far) was lit by a lamp at the same place in it about a tenth as
 * much; now the distance is measured against the scene's middle.
 */

const view = readFileSync(new URL('../../extension/drawboard/view3d.js', import.meta.url), 'utf8');

// The shader's falloff, as written there.
const lit = (d, middle) => {
  const reach = Math.max(0.05, middle / 2);
  return 3.2 / (1 + (1.2 * d * d) / (reach * reach));
};

test('a lamp lights a scene pushed back as it lit it in front', () => {
  // Where the scene's middle is 2 off, as it is when pictures are placed, nothing changes.
  assert.equal(lit(0.6, 2), 3.2 / (1 + 1.2 * 0.36));
  // The same scene 9 times as far, its lamp 9 times as far from what it lights.
  assert.ok(Math.abs(lit(0.6 * 9, 2 * 9) - lit(0.6, 2)) < 1e-12);
});

test('the shader divides a lamp’s distance by the scene’s reach, set from its middle', () => {
  assert.match(view, /uniform float reach;/);
  // Each lamp's own Reach on top of the scene's (D640).
  assert.match(view, /float r = reach \* lampReach\[i\];/);
  assert.match(view, /\* 3\.2 \/ \(1\.0 \+ 1\.2 \* d2 \/ \(r \* r\)\);/);
  // Its direction is still from the true distance.
  assert.match(view, /max\(dot\(face, way \/ sqrt\(d2 \+ 1e-6\)\), 0\.0\)/);
  assert.match(view, /reach: \{ value: 1 \}/);
  assert.match(view, /shared\.reach\.value = Math\.max\(0\.05, \(frame\.middle \?\? 2\) \/ 2\);/);
});
