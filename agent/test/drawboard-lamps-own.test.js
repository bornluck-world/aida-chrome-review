import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../../extension/drawboard/scene.js';

/**
 * Each light's own values, and an eye (D640): Brightness, Reach and Shadows
 * in its row; the eye hides it, giving no light, ball nor handles; Remove
 * light in the chosen one's row, and the Delete key, take it away.
 */

const read = (p) => readFileSync(new URL(`../../extension/drawboard/${p}`, import.meta.url), 'utf8');
const threeD = read('three-d.js');
const view = read('view3d.js');
const board = read('board.js');

test('a light kept before has its own values as they start: as bright, as far, all the Shadows, shown', () => {
  const [old] = S.cleanScene({ lamps: [{ id: 'a1', color: '#9900ff', power: 1.82, at: [0.6, 4.9, 7.2] }] }).lamps;
  assert.deepEqual(old, { id: 'a1', color: '#9900ff', power: 1.82, reach: 1, shade: 1, shown: true, at: [0.6, 4.9, 7.2] });
  const [wrong] = S.cleanScene({ lamps: [{ id: 'a2', at: [0, 0, -1], power: -1, reach: 50, shade: 3, shown: 'no' }] }).lamps;
  assert.deepEqual([wrong.power, wrong.reach, wrong.shade, wrong.shown], [0, 4, 1, true], 'put right; only false hides');
  assert.equal(S.cleanScene({ lamps: [{ id: 'a3', at: [0, 0, -1], shown: false }] }).lamps[0].shown, false);
  assert.deepEqual(S.LAMP_SLIDERS, { power: [0, 3, 1], reach: [0.25, 4, 1], shade: [0, 1, 1] });
});

test('only lights not hidden light the scene, each with its own Reach and Shadows', () => {
  assert.deepEqual(S.litLamps([{ id: 'a1' }, { id: 'a2', shown: false }, { id: 'a3', shown: true }]).map((l) => l.id), ['a1', 'a3']);
  assert.deepEqual(S.litLamps(undefined), []);
  assert.match(view, /const lit = litLamps\(lamps\)\.slice\(0, LAMPS_MOST\);\n\s*shared\.lamps\.value = lit\.length;/);
  assert.match(view, /shared\.lampReach\.value\[i\] = l\.reach \?\? 1;/);
  assert.match(view, /shared\.lampShade\.value\[i\] = l\.shade \?\? 1;/);
  assert.match(view, /float there = dark \* lampShade\[i\] > 0\.0 \? mix\(1\.0, reached\(vAt, way\), dark \* lampShade\[i\]\) : 1\.0;/);
  // No ball for a hidden one, so it cannot be tapped in the scene either.
  assert.match(view, /function setLamps\(all, chosen = null\) \{\n\s*const lamps = litLamps\(all\);/);
  assert.match(threeD, /const isLit = \(\) => [^\n]*S\.litLamps\(state\.scene\.lamps\)\.length > 0;/);
});

test('each row: its name, colour, an eye in place of ✕, three sliders, and Remove light while chosen', () => {
  const row = threeD.slice(threeD.indexOf('  function lampRow('), threeD.indexOf('  function lightPart('));
  assert.doesNotMatch(threeD, /lamp-x/);
  assert.match(row, /icon\(hidden \? 'eyeoff' : 'eye'\)/);
  assert.match(row, /textContent: `Light \$\{i \+ 1\}`/);
  assert.match(row, /lampSlide\(l, 'Brightness', 'power'\),\n\s*lampSlide\(l, 'Reach', 'reach'\),\n\s*lampSlide\(l, 'Shadows', 'shade', \{ off: !state\.scene\.shade \}\),/);
  assert.match(row, /if \(l\.id === lamp\) \{\n\s*const remove = [^\n]*'Remove light'/);
  // Each slider one step, named for what it is.
  assert.match(threeD, /set\(\{ lamps: lampsWith\(l\.id, \{ \[key\]: now\(\) \}\) \}, `\$\{label\} of light`, was\)/);
  assert.match(threeD, /set\(\{ lamps: lampsWith\(id, \{ shown \}\) \}, shown \? 'Show light' : 'Hide light'\);/);
  // A hidden light chosen has no handles.
  assert.match(threeD, /lampOf\(lamp\)\.shown === false \? null : lampOf\(lamp\)\.at/);
});

test('Delete takes the chosen light away in 3D, before the keys that fly', () => {
  assert.match(board, /if \(three\.on && \(key === 'delete' \|\| key === 'backspace'\)\) \{\n\s*if \(three\.removeChosenLamp\(\)\) e\.preventDefault\(\);/);
  assert.ok(board.indexOf("key === 'delete'") < board.indexOf('// In 3D the letters fly'));
  assert.match(threeD, /removeChosenLamp: \(\) => \(on && lamp \? removeLamp\(lamp\) : false\)/);
});
