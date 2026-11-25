import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEFAULT_WIDTH, MIN_WIDTH, STEP, WIDTH_KEY, clampWidth, mountLayout, readWidth, saveWidth, widthAt,
} from '../../extension/web/layout.js';

/**
 * The web panel's width (D474): Settings first in the top bar, its card, and
 * the column's two sides. Web only: the shim mounts it, the side panel never
 * loads it.
 */

function node(tag) {
  const n = {
    tag, id: '', className: '', type: '', textContent: '', title: '', value: '', min: '', step: '',
    hidden: false, tabIndex: -1, children: [], attrs: {}, handlers: {}, captured: null,
    classList: {
      contains: (c) => n.className.split(' ').includes(c),
      toggle(c, on) {
        const list = n.className.split(' ').filter((x) => x && x !== c);
        n.className = (on ? [...list, c] : list).join(' ');
      },
    },
    setAttribute(k, v) { n.attrs[k] = v; },
    addEventListener(type, fn) { (n.handlers[type] ??= []).push(fn); },
    fire(type, event = {}) { for (const fn of n.handlers[type] ?? []) fn({ preventDefault() {}, ...event }); },
    append(...kids) { n.children.push(...kids); },
    prepend(...kids) { n.children.unshift(...kids); },
    setPointerCapture(id) { n.captured = id; },
  };
  return n;
}

function page({ innerWidth = 1600, stored = undefined, broken = false } = {}) {
  const props = {};
  const dataset = {};
  const bar = node('div');
  bar.append(node('button'));
  const header = node('header');
  const body = node('body');
  const items = new Map(stored === undefined ? [] : [[WIDTH_KEY, stored]]);
  const writes = [];
  const storage = {
    getItem(k) { if (broken) throw new Error('blocked'); return items.has(k) ? items.get(k) : null; },
    setItem(k, v) { if (broken) throw new Error('blocked'); writes.push(['set', v]); items.set(k, v); },
    removeItem(k) { if (broken) throw new Error('blocked'); writes.push(['remove']); items.delete(k); },
  };
  const win = { innerWidth, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; } };
  const doc = {
    documentElement: { style: { setProperty: (k, v) => { props[k] = v; } }, dataset },
    body,
    createElement: node,
    querySelector: (sel) => ({ '.bar-right': bar, 'header.bar': header })[sel] ?? null,
  };
  const mounted = mountLayout({ doc, win, storage });
  return { ...mounted, props, dataset, bar, header, body, items, writes, win };
}

test('a width is whole pixels between the panel\'s minimum and the room there is; a side dragged makes it twice its distance from the middle', () => {
  assert.equal(clampWidth(800, 1600), 800);
  assert.equal(clampWidth('801.6', 1600), 802);
  assert.equal(clampWidth(100, 1600), MIN_WIDTH);
  assert.equal(clampWidth(5000, 1600), 1600);
  assert.equal(clampWidth(500, 300), MIN_WIDTH, 'never under the minimum, even with less room');
  assert.equal(clampWidth('', 1600), null);
  assert.equal(clampWidth('wide', 1600), null);
  assert.equal(widthAt(1200, 1600), 800);
  assert.equal(widthAt(400, 1600), 800, 'either side');
  assert.equal(widthAt(790, 1600), MIN_WIDTH);
  assert.equal(widthAt(-50, 1600), 1600);
});

test('this browser\'s width is read back, and anything else is 720; the default is kept as nothing', () => {
  const items = new Map();
  const storage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k) };
  assert.equal(readWidth(storage), DEFAULT_WIDTH);
  saveWidth(storage, 960);
  assert.equal(items.get(WIDTH_KEY), '960');
  assert.equal(readWidth(storage), 960);
  saveWidth(storage, DEFAULT_WIDTH);
  assert.equal(items.has(WIDTH_KEY), false);
  for (const bad of ['"960"', '12', '960.5', '99999', '{', 'null']) {
    items.set(WIDTH_KEY, bad);
    assert.equal(readWidth(storage), DEFAULT_WIDTH, bad);
  }
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(readWidth(broken), DEFAULT_WIDTH);
  assert.doesNotThrow(() => saveWidth(broken, 900));
  assert.equal(readWidth(null), DEFAULT_WIDTH);
});

test('Settings goes first in the top bar and brings its card out; only it puts the card away', () => {
  const p = page();
  assert.equal(p.bar.children[0], p.button, 'first, before the bar\'s own buttons');
  assert.equal(p.bar.children.length, 2);
  assert.equal(p.button.textContent, 'Settings');
  assert.equal(p.header.children[0], p.card, 'under the bar');
  assert.equal(p.card.hidden, true);
  assert.equal(p.button.attrs['aria-expanded'], 'false');
  p.button.fire('click');
  assert.equal(p.card.hidden, false);
  assert.equal(p.button.attrs['aria-expanded'], 'true');
  assert.equal(p.button.classList.contains('active'), true, 'pressed while open');
  p.button.fire('click');
  assert.equal(p.card.hidden, true);
  assert.equal(p.button.classList.contains('active'), false);
  const words = (n) => [n.textContent, ...(n.children ?? []).flatMap(words)].filter(Boolean);
  assert.deepEqual(words(p.card), ['Settings', 'Layout', 'Width', 'px', 'Reset to 720', 'Drag either side of the panel to change it too.', 'Saved in this browser only.']);
});

test('720 to start; a width typed applies at once and is kept, pulled into range, and Reset goes back', () => {
  const p = page();
  assert.equal(p.props['--web-width'], '720px');
  assert.equal(p.input.value, '720');
  assert.deepEqual(p.writes, [], 'nothing saved for the default');
  p.input.value = '1000';
  p.input.fire('change');
  assert.equal(p.props['--web-width'], '1000px');
  assert.equal(p.items.get(WIDTH_KEY), '1000');
  p.input.value = '9000';
  p.input.fire('keydown', { key: 'Enter' });
  assert.equal(p.props['--web-width'], '1600px', 'no wider than the window');
  assert.equal(p.input.value, '1600');
  p.input.value = '';
  p.input.fire('change');
  assert.equal(p.input.value, '1600', 'nothing typed puts the width back in the box');
  p.input.value = '1100';
  p.input.fire('keydown', { key: 'a' });
  assert.equal(p.props['--web-width'], '1600px', 'only Enter or leaving the box applies it');
  p.reset.fire('click');
  assert.equal(p.props['--web-width'], '720px');
  assert.equal(p.items.has(WIDTH_KEY), false);
});

test('a side dragged moves both, saved when it is let go; double-click is 720, and the arrows move it by 20', () => {
  const p = page({ stored: '900' });
  assert.equal(p.width(), 900, 'this browser\'s width, on load');
  const [left, right] = p.edges;
  assert.equal(p.body.children.length, 2);
  assert.equal(left.attrs.role, 'separator');
  right.fire('pointerdown', { pointerId: 7 });
  assert.equal(right.captured, 7);
  right.fire('pointermove', { clientX: 1400 });
  assert.equal(p.props['--web-width'], '1200px');
  assert.equal(p.input.value, '1200', 'the box follows');
  assert.equal(p.items.get(WIDTH_KEY), '900', 'not saved mid-drag');
  right.fire('pointerup');
  assert.equal(p.items.get(WIDTH_KEY), '1200');
  right.fire('pointermove', { clientX: 1500 });
  assert.equal(p.width(), 1200, 'no drag once let go');
  left.fire('pointerdown', { pointerId: 8 });
  left.fire('pointermove', { clientX: 500 });
  left.fire('pointercancel');
  assert.equal(p.items.get(WIDTH_KEY), '600');
  left.fire('keydown', { key: 'ArrowRight' });
  assert.equal(p.width(), 600 + STEP);
  left.fire('keydown', { key: 'ArrowDown' });
  left.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(p.width(), 600 - STEP);
  left.fire('keydown', { key: 'Tab' });
  assert.equal(p.width(), 600 - STEP);
  right.fire('dblclick');
  assert.equal(p.width(), DEFAULT_WIDTH);
  assert.equal(p.items.has(WIDTH_KEY), false);
});

test('the sides and borders only when the window is wider than the column; a narrow one is filled, the width kept', () => {
  const p = page({ innerWidth: 1000, stored: '900' });
  assert.equal(p.edges.every((e) => !e.hidden), true);
  assert.equal(p.dataset.webEdges, '1');
  p.win.innerWidth = 800;
  p.win.handlers.resize();
  assert.equal(p.edges.every((e) => e.hidden), true, 'nothing to drag on a phone');
  assert.equal(p.dataset.webEdges, undefined);
  assert.equal(p.width(), 900, 'kept for when the window is wide again');
  const broken = page({ broken: true });
  assert.equal(broken.width(), DEFAULT_WIDTH, 'a storage that cannot be read is 720');
  broken.input.value = '800';
  assert.doesNotThrow(() => broken.input.fire('change'));
  assert.equal(broken.props['--web-width'], '800px');
});

test('web only: the shim mounts it outside the board, and the column\'s width is the setting, 720 by default', () => {
  const shim = readFileSync(new URL('../../extension/web/shim.js', import.meta.url), 'utf8');
  assert.match(shim, /import \{ mountLayout \} from '\.\/layout\.js';/);
  assert.match(shim, /if \(document\.documentElement\.dataset\.embed !== 'board'\) \{[\s\S]*?mountLayout\(\{ doc: document, win: window, storage: store \}\);/);
  const panel = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(panel, /layout\.js|webSettings/, 'the side panel never loads it');
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /html\[data-web\] body\.panel \{[^}]*max-width: var\(--web-width, 720px\);/);
  assert.match(css, /html\[data-web\]\[data-web-edges\] body\.panel \{ border-left/);
  assert.doesNotMatch(css, /max-width: 720px;/);
  for (const rule of ['.web-edge {', '.web-edge-left {', '.web-edge-right {']) assert.ok(css.includes(`html[data-web] ${rule}`), rule);
});
