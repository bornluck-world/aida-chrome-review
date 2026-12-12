import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Fit (D635): one button in the zoom bar and the 0 key. In Flat the whole
 * board to the screen; in 3D the camera back in front of it.
 */

const read = (p) => readFileSync(new URL(`../../extension/drawboard/${p}`, import.meta.url), 'utf8');
const html = read('index.html');
const board = read('board.js');
const css = read('board.css');
const threeD = read('three-d.js');

const lift = (src, name) => {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is there`);
  return src.slice(at, src.indexOf('\n}\n', at) + 2);
};

test('Fit fits the board in Flat and puts the camera back in 3D', () => {
  const calls = [];
  const make = (on) => new Function('three', 'fit', `${lift(board, 'fitBoard')}\nreturn fitBoard;`)(
    { on, resetView: () => calls.push('resetView') },
    () => calls.push('fit'),
  );
  make(false)();
  make(true)();
  assert.deepEqual(calls, ['fit', 'resetView']);
});

test('the button is in the zoom bar, the 0 key does the same, and in 3D only it is left, over the scene', () => {
  assert.match(html, /id="zoomOne"[^\n]*\n\s*<button type="button" id="zoomReset" title="Fit the board to the screen \(0\)" aria-label="Fit the board"><span class="ic" data-i="expand"><\/span><\/button>/);
  assert.match(board, /\$\('zoomReset'\)\.addEventListener\('click', fitBoard\)/);
  assert.match(board, /if \(key === '0'\) \{\n\s*fitBoard\(\);/);
  // Before the 3D early return, so 0 works in both.
  assert.ok(board.indexOf("if (key === '0')") < board.indexOf('if (three.on) return;'));
  assert.match(css, /\.app\.three \.zooms \{ z-index: 4; \}/);
  assert.match(css, /\.app\.three \.zooms > :not\(#zoomReset\) \{ display: none; \}/);
  assert.doesNotMatch(css, /\.app\.three \.zooms, /, 'the bar itself is no longer hidden in 3D');
  // Its hover says what it does in the view it is in.
  assert.match(threeD, /fitButton\.title = on \? 'Camera back in front of the board \(0\); lights and objects stay' : 'Fit the board to the screen \(0\)'/);
  // resetView forgets the camera it was left at.
  assert.match(lift(threeD, 'resetView'), /state\.scene\.view = null;\n\s*view\.look\(null\);/);
});
