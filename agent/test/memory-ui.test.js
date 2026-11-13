import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createHandlers } from '../../extension/lib/worker-handlers.js';
import { MSG } from '../../extension/lib/messages.js';

/**
 * The panel's side of memory as lists (D399): one row per line, in a chat's
 * Memory tab and in Manage → Memory. The panel's own functions, lifted and run
 * (D139) over a small DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};

class Node {
  constructor(tag) {
    Object.assign(this, {
      tag, className: '', title: '', type: '', checked: false, disabled: false, hidden: false, value: '', rows: 0,
      children: [], parent: null, own: '', attrs: {}, handlers: {}, dataset: {},
    });
  }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; this.own = String(v); }
  get classList() {
    return {
      add: (c) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); },
      contains: (c) => this.className.split(' ').includes(c),
      remove: (c) => { this.className = this.className.split(' ').filter((x) => x && x !== c).join(' '); },
      toggle: (c, on) => {
        const has = this.className.split(' ').includes(c);
        const want = on === undefined ? !has : Boolean(on);
        if (want && !has) this.className = `${this.className} ${c}`.trim();
        if (!want && has) this.className = this.className.split(' ').filter((x) => x && x !== c).join(' ');
      },
    };
  }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  after(...nodes) {
    const list = this.parent.children;
    let at = list.indexOf(this) + 1;
    for (const n of nodes) { n.parent = this.parent; list.splice(at, 0, n); at += 1; }
  }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  focus() {}
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelector(sel) {
    const cls = sel.replace(/^\./, '');
    return [...this.walk()].find((n) => n.className.split(' ').includes(cls)) ?? null;
  }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
  all(fn) { return [...this.walk()].filter(fn); }
}

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const button = (host, label) => host.find((n) => n.tag === 'button' && n.textContent === label);
const buttons = (row) => row.all((n) => n.tag === 'button').map((b) => b.textContent);

function lift({ replies = {}, sessionId = 's1' } = {}) {
  const ids = {};
  for (const id of ['chatMemoryPanel', 'memoryLongList', 'memoryShortList', 'memoryCount', 'memoryState', 'memoryLongNew', 'memoryLongAdd',
    'memoryShortNew', 'memoryShortAdd', 'manageMemoryList', 'manageMemoryTitle', 'manageMemoryCaption', 'manageMemoryCount', 'manageMemoryNote',
    'manageMemoryLong', 'manageMemoryShort', 'manageMemoryShortViews', 'manageMemoryByChat', 'manageMemoryAll']) ids[id] = new Node('div');
  ids.chatMemoryPanel.append(ids.memoryLongList, ids.memoryShortList);
  const sent = [];
  const opened = [];
  const scope = {
    document: { createElement: (tag) => new Node(tag) },
    el: (id) => ids[id] ?? null,
    MSG,
    send: async (kind, body) => {
      sent.push([kind, body]);
      const reply = replies[kind];
      return typeof reply === 'function' ? reply(body) : (reply ?? { ok: true, data: {} });
    },
    explainReply: (res) => res.detail ?? res.error ?? 'failed',
    showError: (host, text) => { host.textContent = text ?? ''; },
    overviewOpen: () => false,
    refreshSentBody: () => {},
    renderAutoTicks: () => {},
    openFromManage: (id, section) => opened.push([id, section]),
    manageMatches: new Function(`${source('manageMatches')}\nreturn manageMatches;`)(),
    manageShown: new Function(`${source('manageShown')}\nreturn manageShown;`)(),
  };
  const code = [
    `let session = { id: ${JSON.stringify(sessionId)}, shortMemory: '' };`,
    'let conversationSummary = "";',
    'let manageSearch = { memory: "" };',
    'let memoryLists = null; let memoryRedrawWaiting = false;',
    'let manageMemory = { long: [], chats: [] }; let manageMemoryView = "long"; let manageMemoryShortView = "bychat"; let manageMemoryWaiting = false;',
    panelJs.match(/^const MEMORY_FIRST_EMPTY = \{[\s\S]*?\n\};$/m)[0],
    panelJs.match(/^const MEMORY_VIEW_WORDS = \{[\s\S]*?\n\};$/m)[0],
    ...['manageCount', 'manageChip', 'memoryChars', 'memoryRow', 'editMemoryRow', 'memoryEditing', 'redrawHeldMemory', 'renderMemory', 'loadMemory',
      'memorySaved', 'tickLongMemory', 'memoryHandlers', 'drawMemory', 'addMemoryLine', 'autoTickOn',
      'loadManageMemory', 'setManageMemoryView', 'setManageMemoryShortView', 'manageMemorySaved', 'manageShortLines', 'manageMemoryFields',
      'manageLongRow', 'manageShortRow', 'manageMemoryGroupHead', 'renderManageMemory'].map(source),
    `return {
      renderMemory, drawMemory, memoryRow, tickLongMemory, addMemoryLine, autoTickOn, memoryChars,
      loadManageMemory, setManageMemoryView, setManageMemoryShortView, renderManageMemory,
      get session() { return session; }, get summary() { return conversationSummary; },
      search(q) { manageSearch = { memory: q }; },
    };`,
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  return Object.assign(api, { ids, sent, opened });
}

const LISTS = {
  long: [
    { id: 'core', text: 'the user is Sam', first: true, on: true, by: 'you' },
    { id: 'f-aaaaaaaaaaaa', text: 'likes tea', first: false, on: true, by: 'model' },
    { id: 'f-bbbbbbbbbbbb', text: 'not here', first: false, on: false, by: 'you' },
  ],
  short: [
    { id: 'summary', text: '', first: true, on: true, by: 'you' },
    { id: 'f-cccccccccccc', text: 'flight on Friday', first: false, on: true, by: 'you' },
  ],
};

test('the Memory tab: two lists; a first line ticked and fixed, with no Delete; the others with their ticks, Edit and Delete', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  await h.renderMemory();
  assert.deepEqual(h.sent, [[MSG.SESSION_MEMORY, { id: 's1' }]]);
  const [core, tea, off] = h.ids.memoryLongList.children;
  const tick = (row) => row.find((n) => n.className === 'memory-tick');
  assert.deepEqual([tick(core).checked, tick(core).disabled], [true, true], 'the first line is always sent');
  assert.deepEqual([tick(tea).checked, tick(tea).disabled, tick(off).checked], [true, false, false]);
  assert.deepEqual(buttons(core), ['Edit'], 'a first line is never deleted');
  assert.deepEqual(buttons(tea), ['Edit', 'Delete']);
  assert.match(core.textContent, /First line · always sent/);
  assert.match(tea.textContent, /by model/);
  assert.ok(off.className.includes('is-off'));
  const [summary] = h.ids.memoryShortList.children;
  assert.match(summary.textContent, /Empty until Compact writes the summary here\.Summary · always sent/);
  assert.equal(h.ids.memoryCount.textContent, `${('the user is Sam' + 'likes tea' + 'flight on Friday').length} chars in every turn`, 'ticked lines only');
});

test('ticking: off adds the line to longOff with the ones already off; on takes it out', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS }, [MSG.SESSION_PATCH]: { ok: true, data: {} } } });
  await h.renderMemory();
  await h.tickLongMemory(LISTS.long[1], false);
  assert.deepEqual(h.sent.at(-2), [MSG.SESSION_PATCH, { id: 's1', longOff: ['f-aaaaaaaaaaaa', 'f-bbbbbbbbbbbb'] }]);
  await h.tickLongMemory(LISTS.long[2], true);
  assert.deepEqual(h.sent.at(-2), [MSG.SESSION_PATCH, { id: 's1', longOff: [] }]);

  const flight = h.ids.memoryShortList.children[1];
  const box = flight.find((n) => n.className === 'memory-tick');
  box.checked = false;
  await box.handlers.change();
  assert.deepEqual(h.sent.at(-2), [MSG.SESSION_MEMORY_PATCH, { id: 's1', fid: 'f-cccccccccccc', on: false }]);
});

test('Edit opens a box in place; Save sends the text and reads the lists again; Delete takes two presses', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  await h.renderMemory();
  const tea = h.ids.memoryLongList.children[1];
  button(tea, 'Edit').handlers.click();
  const box = tea.find((n) => n.className === 'memory-edit');
  assert.equal(box.value, 'likes tea');
  // A redraw while it is open waits, so the typing is not thrown away.
  h.drawMemory();
  assert.equal(h.ids.memoryLongList.children[1], tea);
  box.value = 'likes green tea';
  await button(tea, 'Save').handlers.click();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.MEMORY_LONG_PATCH), [MSG.MEMORY_LONG_PATCH, { fid: 'f-aaaaaaaaaaaa', text: 'likes green tea' }]);
  assert.equal(h.sent.at(-1)[0], MSG.SESSION_MEMORY, 'read again');

  const flight = h.ids.memoryShortList.children[1];
  const del = button(flight, 'Delete');
  await del.handlers.click();
  assert.equal(del.textContent, 'Confirm delete');
  assert.ok(!h.sent.some(([k]) => k === MSG.SESSION_MEMORY_DELETE), 'not on the first press');
  await del.handlers.click();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_DELETE), [MSG.SESSION_MEMORY_DELETE, { id: 's1', fid: 'f-cccccccccccc' }]);
});

test('Add: a long-term line for every chat, a short-term one for this; an empty box sends nothing', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  h.ids.memoryLongNew.value = '  speaks Portuguese ';
  await h.addMemoryLine('long');
  assert.deepEqual(h.sent[0], [MSG.MEMORY_LONG_ADD, { text: 'speaks Portuguese' }]);
  assert.equal(h.ids.memoryLongNew.value, '', 'cleared once added');
  h.ids.memoryShortNew.value = 'hotel booked';
  await h.addMemoryLine('short');
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_ADD), [MSG.SESSION_MEMORY_ADD, { id: 's1', text: 'hotel booked' }]);
  const before = h.sent.length;
  h.ids.memoryShortNew.value = '   ';
  await h.addMemoryLine('short');
  assert.equal(h.sent.length, before);
});

test('the memory tick is on unless turned off; the others are off unless turned on', () => {
  const h = lift();
  assert.equal(h.autoTickOn('autoMemory', {}), true);
  assert.equal(h.autoTickOn('autoMemory', { autoMemory: false }), false);
  assert.equal(h.autoTickOn('autoTasks', {}), false);
  assert.equal(h.autoTickOn('autoTasks', { autoTasks: true }), true);
  assert.match(panelJs, /\['memoryAuto', 'autoMemory'\]/);
  assert.match(panelHtml, /<input type="checkbox" id="memoryAuto" \/>/);
});

const ALL = {
  long: [
    { id: 'core', text: 'the user is Sam', first: true, offIn: 0, by: 'you' },
    { id: 'f-aaaaaaaaaaaa', text: 'likes tea', first: false, offIn: 2, by: 'model', from: 'c-b', fromTitle: 'Budget' },
  ],
  chats: [
    { id: 'c-a', title: 'Trip', chattedAt: 100, short: [
      { id: 'summary', text: 'planned Lisbon', first: true, on: true, by: 'you' },
      { id: 'f-cccccccccccc', text: 'flight on Friday', first: false, on: true, by: 'you', at: 50 },
    ] },
    { id: 'c-b', title: 'Budget', chattedAt: 200, short: [
      { id: 'summary', text: '', first: true, on: true, by: 'you' },
      { id: 'f-dddddddddddd', text: 'rent is 900', first: false, on: false, by: 'model', at: 150 },
    ] },
  ],
};

test('Manage → Memory, long-term: every line, how many chats leave it out, and the chat it came from', async () => {
  const h = lift({ replies: { [MSG.MEMORY_ALL]: { ok: true, data: ALL } } });
  await h.loadManageMemory();
  const [core, tea] = h.ids.manageMemoryList.children;
  assert.equal(h.ids.manageMemoryTitle.textContent, 'Long-term memory');
  assert.equal(core.find((n) => n.className === 'memory-tick'), null, 'no tick here: ticks are per chat');
  assert.deepEqual(buttons(core), ['Edit']);
  assert.match(tea.textContent, /by model · off in 2 chats/);
  assert.deepEqual(buttons(tea), ['Budget', 'Edit', 'Delete']);
  button(tea, 'Budget').handlers.click();
  assert.deepEqual(h.opened, [['c-b', 'memory']]);
  assert.equal(h.ids.manageMemoryCount.textContent, '2');
});

test('Manage → Memory, short-term: by chat (newest chat first, its summary first) or all (newest line first); Make long-term moves one', async () => {
  const h = lift({ replies: { [MSG.MEMORY_ALL]: { ok: true, data: ALL } } });
  await h.loadManageMemory();
  h.setManageMemoryView('short');
  assert.equal(h.ids.manageMemoryShortViews.hidden, false);
  const byChat = h.ids.manageMemoryList.children;
  assert.deepEqual(byChat.map((n) => n.className.split(' ')[0]), ['manage-group', 'memory-row', 'manage-group', 'memory-row', 'memory-row']);
  assert.equal(byChat[0].dataset.session, 'c-b', 'the chat talked in last comes first');
  assert.equal(byChat[1].dataset.id, 'f-dddddddddddd', 'an empty summary is left out');
  assert.deepEqual(buttons(byChat[3]), ['Edit'], 'the summary: no Delete, no Make long-term');
  assert.deepEqual(buttons(byChat[4]), ['Edit', 'Make long-term', 'Delete']);
  assert.equal(h.ids.manageMemoryCount.textContent, '3');

  h.setManageMemoryShortView('all');
  const all = h.ids.manageMemoryList.children;
  assert.deepEqual(all.map((n) => n.dataset.id), ['f-dddddddddddd', 'summary', 'f-cccccccccccc'], 'newest first; a summary dated by its chat\'s last message');
  assert.deepEqual(buttons(all[2]), ['Trip', 'Edit', 'Make long-term', 'Delete'], 'with its chat');

  await button(all[2], 'Make long-term').handlers.click();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_TO_LONG), [MSG.SESSION_MEMORY_TO_LONG, { id: 'c-a', fid: 'f-cccccccccccc' }]);
  assert.equal(h.sent.at(-1)[0], MSG.MEMORY_ALL, 'read again');

  h.search('rent');
  h.renderManageMemory();
  assert.deepEqual(h.ids.manageMemoryList.children.map((n) => n.dataset.id), ['f-dddddddddddd']);
  assert.equal(h.ids.manageMemoryCount.textContent, '1 of 3');
});

test('the wiring: Manage has a Memory tab and views; the worker has every memory message; rows are styled for the panel', () => {
  const nav = panelHtml.slice(panelHtml.indexOf('aria-label="Manage sections"'), panelHtml.indexOf('</nav>', panelHtml.indexOf('aria-label="Manage sections"')));
  assert.match(nav, /id="manageTabMemory"/);
  for (const id of ['manageMemoryPanel', 'manageMemoryLong', 'manageMemoryShort', 'manageMemoryByChat', 'manageMemoryAll', 'manageMemorySearch',
    'memoryLongList', 'memoryShortList', 'memoryLongAdd', 'memoryShortAdd']) assert.match(panelHtml, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(panelHtml, /id="memorySave"|id="memoryUseLong"/, 'the old Save and switch are gone');
  const handlers = createHandlers();
  for (const kind of [MSG.MEMORY_ALL, MSG.MEMORY_LONG_ADD, MSG.MEMORY_LONG_PATCH, MSG.MEMORY_LONG_DELETE, MSG.SESSION_MEMORY, MSG.SESSION_MEMORY_ADD,
    MSG.SESSION_MEMORY_PATCH, MSG.SESSION_MEMORY_DELETE, MSG.SESSION_MEMORY_TO_LONG]) assert.equal(typeof handlers[kind], 'function', kind);
  assert.match(panelJs, /if \(event\.change === 'memory' && activeView === 'chat' && chatSection === 'memory'\) loadMemory\(\);/);
  assert.match(panelJs, /if \(name === 'memory'\) loadManageMemory\(\);/);
  assert.match(panelCss, /\.memory-tick \{ width: auto; margin: 2px 0 0; padding: 0;/);
});
