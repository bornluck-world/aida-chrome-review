import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Enter in the composer (D280): it sends on a desktop, adds a line on a phone,
 * and never sends while an input method is still composing. Lifted and run
 * (D139) against a stand-in `matchMedia`.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

const DEVICES = {
  desktop: { '(pointer: coarse)': false, '(any-pointer: fine)': true },
  phone: { '(pointer: coarse)': true, '(any-pointer: fine)': false },
  tabletWithTrackpad: { '(pointer: coarse)': true, '(any-pointer: fine)': true },
};

function lift(device) {
  const matchMedia = (query) => ({ matches: Boolean(DEVICES[device][query]) });
  const hint = panelJs.match(/const COMPOSER_HINT = enterAddsLine\(\)[\s\S]*?;\n/)[0];
  return new Function('matchMedia', `
    ${source('enterAddsLine')}
    ${source('enterSends')}
    ${hint}
    return { enterSends, enterAddsLine, COMPOSER_HINT };
  `)(matchMedia);
}

const key = (extra = {}) => ({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, ...extra });

test('on a desktop Enter sends and Shift+Enter adds a line', () => {
  const { enterSends, COMPOSER_HINT } = lift('desktop');
  assert.equal(enterSends(key()), true);
  assert.equal(enterSends(key({ shiftKey: true })), false);
  assert.equal(COMPOSER_HINT, 'Enter sends · Shift+Enter adds a line');
});

test('on a phone Enter adds a line, and Send is how it is sent', () => {
  const { enterSends, COMPOSER_HINT } = lift('phone');
  assert.equal(enterSends(key()), false, 'a phone keyboard has no Shift+Enter');
  assert.equal(COMPOSER_HINT, 'Send sends · Enter adds a line');
});

test('a tablet with a trackpad or mouse keeps Enter to send', () => {
  assert.equal(lift('tabletWithTrackpad').enterSends(key()), true);
});

test('the Enter that picks an input-method candidate never sends', () => {
  const { enterSends } = lift('desktop');
  assert.equal(enterSends(key({ isComposing: true })), false);
  assert.equal(enterSends(key({ keyCode: 229 })), false, 'what some browsers report while composing');
  assert.equal(enterSends({ ...key(), key: 'a' }), false);
});

test('the keyboard is told Enter is a line break, and the hint is set at load', () => {
  assert.match(panelHtml, /id="input"\s+rows="1"\s+enterkeyhint="enter"/);
  assert.match(panelJs, /input\.addEventListener\('keydown', \(e\) => \{\n  if \(enterSends\(e\)\) \{/);
  assert.match(panelJs, /for \(const hint of document\.querySelectorAll\('\.composer-hint'\)\) hint\.textContent = COMPOSER_HINT;/);
});
