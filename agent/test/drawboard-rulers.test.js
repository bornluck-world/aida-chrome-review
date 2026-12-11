import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gridSteps, rulerSteps } from '../../extension/drawboard/rulers.js';

/** The drawboard's grid and rulers (D632): seen over the board, never part of it. */

const html = readFileSync(new URL('../../extension/drawboard/index.html', import.meta.url), 'utf8');
const board = readFileSync(new URL('../../extension/drawboard/board.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../extension/drawboard/board.css', import.meta.url), 'utf8');

test('the grid: finer lines at least 10 px apart, stronger ones at least 60, a whole number of finer ones', () => {
  assert.deepEqual(gridSteps(1), { minor: 10, major: 100 });
  assert.deepEqual(gridSteps(0.6), { minor: 20, major: 100 });
  assert.deepEqual(gridSteps(4), { minor: 5, major: 25 });
  assert.deepEqual(gridSteps(0.1), { minor: 100, major: 1000 });
  for (const zoom of [0.02, 0.07, 0.23, 0.56, 1, 1.45, 2, 3.3, 8, 16, 32]) {
    const { minor, major } = gridSteps(zoom);
    assert.ok(minor * zoom >= 10 || minor === 1, `${zoom}: minor`);
    assert.ok(major * zoom >= 60, `${zoom}: major`);
    assert.equal(major % minor, 0, `${zoom}: whole`);
  }
});

test('a ruler: its numbers at least 64 px apart, its ticks on whole pixels and dividing them', () => {
  assert.deepEqual(rulerSteps(1), { label: 100, tick: 10 });
  assert.deepEqual(rulerSteps(0.6), { label: 200, tick: 20 });
  assert.deepEqual(rulerSteps(64), { label: 1, tick: 1 });
  for (const zoom of [0.02, 0.1, 0.23, 0.56, 1, 1.45, 3, 8, 16, 40, 64]) {
    const { label, tick } = rulerSteps(zoom);
    assert.ok(label * zoom >= 64, `${zoom}: label`);
    assert.ok(Number.isInteger(tick) && label % tick === 0, `${zoom}: tick ${tick} of ${label}`);
  }
});

test('two switches in the tools, G and R, kept on the device; drawn on canvases of their own, put away in 3D', () => {
  assert.match(html, /id="gridToggle"[^>]*title="Show the grid \(G\)"[^>]*aria-pressed="false"/);
  assert.match(html, /id="rulersToggle"[^>]*title="Show the rulers \(R\)"[^>]*aria-pressed="false"/);
  assert.match(html, /<canvas class="grid-canvas" id="gridCanvas"/);
  assert.match(html, /id="rulerTop"[\s\S]*id="rulerLeft"/);
  assert.match(board, /key === 'g' \|\| key === 'r'/);
  assert.match(board, /guides\?\.render\(\)/, 'drawn again with the frame');
  assert.match(css, /\.app\.three :is\(\.grid-canvas, \.ruler, \.ruler-corner\), \.app\.three #guidePill/);
  // Never in what is exported: flatten draws the layers alone.
  assert.doesNotMatch(board.slice(board.indexOf('function flatten'), board.indexOf('function flatten') + 2000), /gridCanvas|ruler/i);
});
