import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The panel's side of the drawboard (D441): the chat alone inside the board,
 * which opens the board's conversation and tells the board which is open;
 * the line under the text box, in the side panel and as chips on the board;
 * what the chat-only view hides.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const shim = readFileSync(new URL('../../extension/web/shim.js', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};

class Node {
  constructor(tag) { Object.assign(this, { tag, children: [], own: '', className: '', title: '', type: '', hidden: false, handlers: {} }); }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.own = String(v); this.children = []; }
  append(...n) { this.children.push(...n); }
  replaceChildren(...n) { this.children = n; this.own = ''; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
}

function lift({ embed, info, sessionId = 'c-a1-b2' }) {
  const line = new Node('div');
  const told = [];
  const opened = [];
  const scope = {
    el: (id) => (id === 'boardLine' ? line : null),
    document: { createElement: (t) => new Node(t) },
    EMBED_BOARD: embed,
    tellBoard: (m) => told.push(m),
    openDrawboard: (id) => opened.push(id),
    session: { id: sessionId },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
  };
  const render = new Function(...Object.keys(scope), 'boardInfo', `${source('renderBoardLine')}\nreturn renderBoardLine;`)(...Object.values(scope), info);
  render();
  return { line, told, opened };
}

test('in the side panel, a conversation with a board says what goes with each message, and opens the board', () => {
  const info = { exists: true, ticked: 2, sections: [{ id: 's1', name: 'Anime', model: { model: 'gpt-image-2' }, count: 2 }, { id: 's2', name: 'Photo', model: { model: 'nano' }, count: 1 }] };
  const { line, opened } = lift({ embed: false, info });
  assert.equal(line.hidden, false);
  assert.equal(line.textContent, 'Drawboard: 2 generators · 2 ticked');
  line.children[0].handlers.click();
  assert.deepEqual(opened, ['c-a1-b2']);
  assert.equal(lift({ embed: false, info: { exists: false } }).line.hidden, true, 'no board, no line');
  assert.equal(lift({ embed: false, info: { exists: true, ticked: 0, sections: [] } }).line.hidden, true, 'nothing goes: no line');
});

test('on the board, a chip a generator: a tap turns it off for the next message, holding it opens it in Generator', () => {
  const info = { exists: true, ticked: 1, sections: [{ id: 's1', name: 'Anime', model: { model: 'gpt-image-2' }, count: 2 }] };
  const { line, told } = lift({ embed: true, info });
  const [ticked, chip] = line.children;
  assert.equal(ticked.textContent, 'Goes with your message · 1 layer ticked');
  // Short, the model in the tooltip (D629).
  assert.equal(chip.textContent, '#s1 Anime ×2');
  assert.match(chip.title, /^#s1 Anime · gpt-image-2 · ×2\n/);
  assert.equal(lift({ embed: true, info: { ...info, ticked: 0 } }).line.children[0].textContent, 'Goes with your message · 0 layers ticked');
  chip.handlers.click();
  assert.deepEqual(told.at(-1), { type: 'aida-section-off', id: 's1' });
  // Held (the timer fires): opened, and the click that follows does not also turn it off.
  chip.handlers.pointerdown();
  assert.deepEqual(told.at(-1), { type: 'aida-section-open', id: 's1' });
  const before = told.length;
  chip.handlers.click();
  assert.equal(told.length, before);
});

test('the chat alone: flagged by the shim, opening the board’s conversation, talking only to its own page', () => {
  assert.match(shim, /get\('embed'\) === 'board'\) document\.documentElement\.dataset\.embed = 'board'/);
  assert.match(panelJs, /const EMBED_BOARD = document\.documentElement\.dataset\.embed === 'board';/);
  assert.match(source('loadSessions'), /\[prefer, session\?\.id, EMBED_START, stored\]/);
  assert.match(source('tellBoard'), /window\.parent\.postMessage\(message, location\.origin\)/);
  assert.match(panelJs, /if \(event\.origin !== location\.origin \|\| event\.source !== window\.parent\) return;/);
  assert.match(source('openSessionNow'), /tellBoard\(\{ type: 'aida-session', id: session\.id/);
  assert.match(panelHtml, /<div class="board-line" id="boardLine" hidden><\/div>/);
  // The chip's words in the page's colour, not the plain button's white (D629).
  assert.match(panelCss, /\.board-chip \{[^}]*color: var\(--fg\)/);
  // Everything but the chat hidden: the bars, the other tabs, New and Delete, page, tabs, selector, screenshots.
  for (const sel of ['header.bar', '.workspace-tabs', '.chat-tabs', '#chatSessionRow .btn-pair', '#page', '#multiTabBtn', '#pickElement', '#attachShotRect', '#attachShotDesktop']) {
    assert.ok(panelCss.includes(`:root[data-embed="board"] ${sel}`), sel);
  }
  // Compact, Attach (files and images) and Send stay.
  for (const sel of ['#chatCompact', '#attachFile', '#attachImage', '#send']) assert.ok(!panelCss.includes(`:root[data-embed="board"] ${sel}`), sel);
});
