import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCEPTS } from '../../extension/drawboard/drag.js';

/** Pictures dragged and dropped on the drawboard (D630). */

const read = (p) => readFileSync(new URL(`../../extension/${p}`, import.meta.url), 'utf8');
const board = read('drawboard/board.js');
const drag = read('drawboard/drag.js');
const css = read('drawboard/board.css');
const panel = read('sidepanel/panel.js');

test('where each may go: Made to the board or the chat, a layer to the chat, the chat’s pictures to the board', () => {
  assert.deepEqual(ACCEPTS.made, ['board', 'chat', 'tab']);
  assert.deepEqual(ACCEPTS.layer, ['chat', 'tab'], 'a layer is on the board already');
  assert.deepEqual(ACCEPTS.picture, ['board'], 'a chat picture is in the chat already');
  assert.deepEqual(ACCEPTS.file, ['board', 'chat', 'tab']);
});

test('the sources: Made pictures, Layers pictures, a layer moved on the board; by mouse the browser’s drag, which can leave the page', () => {
  assert.match(board, /drops\.madeSource\(card, p\);/);
  assert.match(board, /if \(layer\.kind !== 'placement' && isPixels\(layer\)\) drops\.layerSource\(thumb, layer\);/);
  assert.match(board, /if \(moved && ev && drops\.movedTo\(ev\.clientX, ev\.clientY, layer\)\) putPose\(from\);/, 'let go over the chat: attached, and back where it was');
  assert.match(board, /else op\.op\.up\(e\);/);
  assert.match(drag, /node\.draggable = e\.pointerType === 'mouse';/, 'a finger has a drag of its own');
  assert.match(drag, /setData\('DownloadURL', `image\/png:\$\{out\.name\}:\$\{out\.url\}`\)/);
  // A finger pulls a Made picture up; sideways still scrolls the strip.
  assert.match(css, /\.shot:not\(\.new\) \{ touch-action: pan-x;/);
  assert.match(drag, /if \(up && !\(dy < 0 && Math\.abs\(dy\) > Math\.abs\(dx\)\)\)/);
});

test('the chat: a frame that takes no pointer while something is dragged; its pictures go to the board; a file dropped on it is attached', () => {
  assert.match(css, /\.app\.dragging iframe \{ pointer-events: none; \}/);
  assert.match(panel, /e\.dataTransfer\.setData\('application\/x-aida-picture', JSON\.stringify\(\{ url: img\.src, name: image\.name \?\? 'Picture\.png' \}\)\);/);
  assert.match(panel, /tellBoard\(\{ type: 'aida-to-board', file: new File\(/);
  assert.match(board, /m\.type === 'aida-to-board' && m\.file instanceof Blob/);
  // Only from the chat's own frame, as every message the board takes.
  assert.match(board, /if \(event\.origin !== location\.origin \|\| event\.source !== frame\.contentWindow\) return;/);
  // A picture from the chat is read only from the chat's own addresses.
  assert.match(drag, /if \(u\.origin !== location\.origin && u\.protocol !== 'blob:'\) throw new Error/);
});
