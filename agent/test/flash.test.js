import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A button's flash ("Copied") gives its name back even when pressed again
 * mid-flash (D484): the second press used to take "Copied" as its name.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function loadFlash() {
  const start = panelJs.indexOf('const flashes = new WeakMap();');
  const end = panelJs.indexOf('\n}\n', panelJs.indexOf('function flash(button, text)', start)) + 3;
  assert.ok(start > 0 && end > start, 'flash found');
  // eslint-disable-next-line no-new-func
  return new Function(`${panelJs.slice(start, end)}\nreturn flash;`)();
}

test('a second press mid-flash still gives the button its name back', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flash = loadFlash();
  const button = { textContent: 'Copy path' };
  flash(button, 'Copied');
  assert.equal(button.textContent, 'Copied');
  t.mock.timers.tick(600);
  flash(button, 'Copied');
  t.mock.timers.tick(700);
  assert.equal(button.textContent, 'Copied', 'the timer restarted');
  t.mock.timers.tick(600);
  assert.equal(button.textContent, 'Copy path');
  flash(button, 'Copy blocked');
  t.mock.timers.tick(1_200);
  assert.equal(button.textContent, 'Copy path', 'a later flash starts from its name again');
});
