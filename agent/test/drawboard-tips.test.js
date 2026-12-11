import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lengthFor, placeFor } from '../../extension/drawboard/tips.js';

/** The drawboard's labels (D630): balloon.css balloons, in place of the browser's tooltips. */

const html = readFileSync(new URL('../../extension/drawboard/index.html', import.meta.url), 'utf8');
const board = readFileSync(new URL('../../extension/drawboard/board.js', import.meta.url), 'utf8');
const tips = readFileSync(new URL('../../extension/drawboard/tips.js', import.meta.url), 'utf8');
const rect = (left, top, width = 34, height = 34) => ({ left, top, width, height });

test('where a label opens: right of the tools down the left, up from them along the bottom, down from the head', () => {
  assert.equal(placeFor({ inRail: true, rect: rect(16, 60), width: 1366 }), 'right');
  assert.equal(placeFor({ inRail: true, railAcross: true, rect: rect(60, 1150), width: 900 }), 'up');
  assert.equal(placeFor({ inHead: true, rect: rect(600, 24), width: 1366 }), 'down');
  assert.equal(placeFor({ rect: rect(600, 600), width: 1366 }), 'up');
  // Near an edge, along it; a small thing in the side, to its left.
  assert.equal(placeFor({ inHead: true, rect: rect(1320, 24), width: 1366 }), 'down-right');
  assert.equal(placeFor({ rect: rect(20, 600), width: 1366 }), 'up-left');
  assert.equal(placeFor({ inSide: true, rect: rect(1200, 400, 20, 20), width: 1366 }), 'left');
});

test('a short label is one line; a long one wraps', () => {
  assert.equal(lengthFor('Brush (B)'), null);
  assert.equal(lengthFor('This needs Nano Banana 3: tick it on a Google key in Model → Keys.'), 'large');
  assert.equal(lengthFor('x'.repeat(200)), 'xlarge');
  assert.equal(lengthFor('two\nlines'), 'large');
});

test('balloon.css is loaded, every title is taken for it, and the chat frame keeps its own', () => {
  assert.match(html, /<link rel="stylesheet" href="\.\.\/vendor\/balloon\.min\.css" \/>/);
  assert.ok(html.indexOf('balloon.min.css') < html.indexOf('board.css'), 'before the board’s own sheet, which sets its colours');
  assert.match(board, /^startTips\(\);$/m);
  assert.match(tips, /const KEEP = 'iframe, option, svg title';/);
  assert.match(tips, /attributeFilter: \['title'\]/);
});
