import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The 3D sliders in two places kept the same (D639): Relight, Sun and
 * Shadows are in the bar under the canvas and in the 3D tab's Light, one
 * setting each; moving one left the other showing what it was.
 */

const threeD = readFileSync(new URL('../../extension/drawboard/three-d.js', import.meta.url), 'utf8');
const slide = threeD.slice(threeD.indexOf('  function slide('), threeD.indexOf('  function tick('));

test('a slider is marked with its setting, and the others for it follow as it moves', () => {
  assert.match(slide, /input\.dataset\.scene = key;/);
  const moving = slide.slice(slide.indexOf("addEventListener('input'"), slide.indexOf("addEventListener('change'"));
  assert.match(moving, /document\.querySelectorAll\(`input\[data-scene="\$\{key\}"\]`\)/);
  assert.match(moving, /other\.value = input\.value;\n\s*fill\(other\);/);
  assert.match(moving, /shown\.textContent = out\.textContent/);
});

test('let go, what depends on it is drawn again: Softness with Shadows, Finish the light with any light', () => {
  const done = slide.slice(slide.indexOf("addEventListener('change'"));
  assert.match(done, /if \(key === 'shade' \|\| lit !== isLit\(\)\) renderSoon\(\);/);
  // The bar's three are the same sliders.
  assert.match(threeD, /const short = \(label, key\) => Object\.assign\(slide\(label, key\), \{ className: 'sl' \}\);/);
});
