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
      add: (...cs) => { for (const c of cs) if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); },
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
  get parentNode() { return this.parent; }
  get nextSibling() { const list = this.parent?.children ?? []; return list[list.indexOf(this) + 1] ?? null; }
  insertBefore(node, before) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = this;
    const at = before ? this.children.indexOf(before) : -1;
    if (at < 0) this.children.push(node);
    else this.children.splice(at, 0, node);
  }
  // Each row 40px tall, in its place in its parent: enough for a drag to measure.
  getBoundingClientRect() { const at = this.parent.children.indexOf(this); return { top: at * 40, height: 40 }; }
  setPointerCapture() {}
  removeEventListener(type) { delete this.handlers[type]; }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  after(...nodes) {
    const list = this.parent.children;
    let at = list.indexOf(this) + 1;
    for (const n of nodes) { n.parent = this.parent; list.splice(at, 0, n); at += 1; }
  }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  focus() { this.focused = true; }
  setSelectionRange(from, to) { this.caret = [from, to]; }
  dispatchEvent(event) { this.dispatched = (this.dispatched ?? 0) + 1; return Boolean(event); }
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
/** A row's buttons by label, the drag grip left out; and the grip, if it has one. */
const buttons = (row) => row.all((n) => n.tag === 'button' && n.className !== 'memory-grip').map((b) => b.textContent);
const grip = (row) => row.find((n) => n.className === 'memory-grip');
const ids = (host) => host.children.map((n) => n.dataset.id);

function lift({ replies = {}, sessionId = 's1', storage = new Map(), storageThrows = false } = {}) {
  const ids = {};
  for (const id of ['chatMemoryPanel', 'memoryLongList', 'memoryShortList', 'memoryCount', 'memoryState', 'memoryLongNew', 'memoryLongAdd',
    'memoryShortNew', 'memoryShortAdd', 'manageMemoryList', 'manageMemoryTitle', 'manageMemoryCaption', 'manageMemoryCount', 'manageMemoryNote',
    'manageMemoryLong', 'manageMemoryShort', 'manageMemoryShortViews', 'manageMemoryByChat', 'manageMemoryAll', 'input',
    'memoryViewMd', 'memoryViewSource', 'manageMemoryViewMd', 'manageMemoryViewSource']) ids[id] = new Node('div');
  ids.chatMemoryPanel.append(ids.memoryLongList, ids.memoryShortList);
  const sent = [];
  const opened = [];
  const sections = [];
  const scope = {
    setChatSection: (name) => sections.push(name),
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
    // Markdown drawn as a marked copy of the text, so a test can tell it was (D413).
    renderMarkdown: (host, text) => { host.textContent = text; host.markdown = text; },
    localStorage: {
      getItem: (k) => { if (storageThrows) throw new Error('blocked'); return storage.get(k) ?? null; },
      setItem: (k, v) => { if (storageThrows) throw new Error('blocked'); storage.set(k, String(v)); },
    },
  };
  const code = [
    `let session = { id: ${JSON.stringify(sessionId)}, shortMemory: '' };`,
    'let conversationSummary = "";',
    'let manageSearch = { memory: "" };',
    'let memoryLists = null; let memoryRedrawWaiting = false;',
    'let manageMemory = { long: [], chats: [] }; let manageMemoryView = "short"; let manageMemoryShortView = "bychat"; let manageMemoryWaiting = false;',
    panelJs.match(/^const MEMORY_FIRST_EMPTY = \{[\s\S]*?\n\};$/m)[0],
    panelJs.match(/^const MEMORY_VIEW_WORDS = \{[\s\S]*?\n\};$/m)[0],
    panelJs.match(/^const MEMORY_VIEW_KEY = .*$/m)[0],
    panelJs.match(/^let memoryView = .*$/m)[0],
    ...['readMemoryView', 'paintMemoryView', 'setMemoryView', 'manageCount', 'manageChip', 'memoryChars', 'memoryRow', 'editMemoryRow', 'memoryDragPeers', 'placeMemoryRow', 'memoryOrderOf',
      'startMemoryDrag', 'moveMemoryRow', 'markMemoryMore', 'watchMemoryOverflow', 'memoryEditing', 'redrawHeldMemory', 'renderMemory', 'loadMemory',
      'memorySaved', 'tickLongMemory', 'refineMemoryLine', 'memoryRefinable', 'memoryHandlers', 'drawMemory', 'addMemoryLine', 'autoTickOn',
      'loadManageMemory', 'setManageMemoryView', 'setManageMemoryShortView', 'manageMemorySaved', 'manageShortLines', 'manageMemoryFields',
      'manageLongRow', 'manageShortRow', 'manageMemoryGroupHead', 'renderManageMemory'].map(source),
    `return {
      renderMemory, drawMemory, memoryRow, setMemoryView, paintMemoryView, get memoryView() { return memoryView; }, tickLongMemory, addMemoryLine, autoTickOn, memoryChars,
      loadManageMemory, setManageMemoryView, setManageMemoryShortView, renderManageMemory,
      get session() { return session; }, set session(v) { session = v; }, get summary() { return conversationSummary; },
      search(q) { manageSearch = { memory: q }; },
    };`,
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  return Object.assign(api, { ids, sent, opened, sections });
}

const LISTS = {
  long: [
    { id: 'core', label: '#lmf1', text: 'the user is Sam', first: true, on: true, by: 'you' },
    { id: 'f-aaaaaaaaaaaa', label: '#lmf2', text: 'likes tea', first: false, on: true, by: 'model' },
    { id: 'f-bbbbbbbbbbbb', label: '#lmf4', text: 'not here', first: false, on: false, by: 'you' },
  ],
  short: [
    { id: 'summary', label: '#smf1', text: '', first: true, on: true, by: 'you' },
    { id: 'f-cccccccccccc', label: '#smf2', text: 'flight on Friday', first: false, on: true, by: 'you' },
  ],
};

test('the Memory tab: two lists, each line named; a first line ticked and fixed, with no Delete; the others with their ticks, Refine, Edit and Delete', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  await h.renderMemory();
  assert.deepEqual(h.sent, [[MSG.SESSION_MEMORY, { id: 's1' }]]);
  const [core, tea, off] = h.ids.memoryLongList.children;
  const tick = (row) => row.find((n) => n.className === 'memory-tick');
  assert.deepEqual([tick(core).checked, tick(core).disabled], [true, true], 'the first line is always sent');
  assert.deepEqual([tick(tea).checked, tick(tea).disabled, tick(off).checked], [true, false, false]);
  assert.deepEqual(buttons(core), ['Edit'], 'a first line is never deleted, nor refined');
  assert.deepEqual(buttons(tea), ['Refine', 'Edit', 'Delete']);
  const name = (row) => row.find((n) => n.className === 'memory-name')?.textContent;
  assert.deepEqual([core, tea, off].map(name), ['#lmf1', '#lmf2', '#lmf4'], 'named by number, gaps and all (D403)');
  assert.equal(grip(core), null, 'a first line is never dragged');
  assert.ok(grip(tea) && grip(off));
  assert.match(core.textContent, /First line · always sent/);
  assert.match(tea.textContent, /by model/);
  // Who it is by (D579): every line but a first one says.
  const facts = (row) => row.find((n) => n.className === 'memory-facts')?.textContent;
  assert.equal(facts(core), 'First line · always sent', 'a first line says no one');
  assert.equal(facts(off), 'by user');
  assert.doesNotMatch(core.textContent, /by user|by model/);
  assert.ok(off.className.includes('is-off'));
  const [summary, flight] = h.ids.memoryShortList.children;
  assert.match(summary.textContent, /Empty until Compact writes the summary here\.#smf1Summary · always sent/);
  assert.deepEqual(buttons(summary), [], 'an empty summary has nothing to copy, and no Edit: Compact writes it (D488)');
  assert.deepEqual(buttons(flight), ['Refine', 'Edit', 'Delete'], 'moving a line is Manage\'s; here only the summary is copied');
  assert.equal(name(flight), '#smf2');
  assert.equal(facts(flight), 'by user');
  assert.doesNotMatch(summary.textContent, /by user|by model/);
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
  // Save and Cancel take Edit's and Delete's place, on the row of facts (D400).
  const [head, meta] = tea.children;
  assert.ok(head.children.includes(box), 'the box is where the text was');
  assert.deepEqual(meta.children.filter((n) => !n.hidden).map((n) => n.textContent), ['#lmf2', 'by model', 'SaveCancel']);
  // A redraw while it is open waits, so the typing is not thrown away.
  h.drawMemory();
  assert.equal(h.ids.memoryLongList.children[1], tea);
  box.value = 'likes green tea';
  await button(tea, 'Save').handlers.click();
  assert.equal(tea.find((n) => n.className === 'memory-edit'), null, 'closed once saved');
  assert.deepEqual(tea.children[1].children.filter((n) => !n.hidden).map((n) => n.textContent), ['#lmf2', 'by model', 'RefineEditDelete']);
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

test('Cancel puts the line back as it was, with its buttons, and nothing is sent', async () => {
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  await h.renderMemory();
  const tea = h.ids.memoryLongList.children[1];
  button(tea, 'Edit').handlers.click();
  tea.find((n) => n.className === 'memory-edit').value = 'changed my mind';
  const before = h.sent.length;
  button(tea, 'Cancel').handlers.click();
  assert.equal(h.sent.length, before);
  assert.equal(tea.find((n) => n.className.split(' ').includes('memory-text')).hidden, false);
  assert.deepEqual(buttons(tea), ['Refine', 'Edit', 'Delete']);
});

test('Refine puts the line, named and quoted, at the top of the message on the Conversation tab; once; not sent (D403)', async () => {
  const lists = { ...LISTS, short: [LISTS.short[0], { ...LISTS.short[1], text: 'flight on Friday\nat 9' }] };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists } } });
  await h.renderMemory();
  const input = h.ids.input;
  input.value = '\n  already typing';
  const before = h.sent.length;
  button(h.ids.memoryShortList.children[1], 'Refine').handlers.click();
  const head = 'Refine memory #smf2:\n> flight on Friday\n> at 9\n\n';
  assert.equal(input.value, `${head}already typing`);
  assert.deepEqual(h.sections, ['conversation']);
  assert.deepEqual(input.caret, [head.length, head.length], 'the caret below it, to say how');
  assert.ok(input.focused);
  assert.equal(h.sent.length, before, 'nothing is sent');
  button(h.ids.memoryShortList.children[1], 'Refine').handlers.click();
  assert.equal(input.value, `${head}already typing`, 'pressed again: not put in twice');
  button(h.ids.memoryLongList.children[1], 'Refine').handlers.click();
  assert.ok(input.value.startsWith('Refine memory #lmf2:\n> likes tea\n\nRefine memory #smf2:'), 'long-term too, on top');

  // Only while the model may change memory here.
  h.session = { ...h.session, autoMemory: false };
  h.drawMemory();
  assert.deepEqual(buttons(h.ids.memoryShortList.children[1]), ['Edit', 'Delete']);
  assert.deepEqual(buttons(h.ids.memoryLongList.children[1]), ['Edit', 'Delete']);
});

test('Refine on the summary, once written (D484): #smf1 quoted at the top of the message; never #lmf1, nor with the tick off', async () => {
  const lists = { ...LISTS, short: [{ ...LISTS.short[0], text: 'we planned the trip\nto Lisbon' }, LISTS.short[1]] };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists } } });
  await h.renderMemory();
  const summary = h.ids.memoryShortList.children[0];
  assert.match(button(summary, 'Refine').title, /^Ask the model to rewrite the summary, #smf1:/);
  assert.deepEqual(buttons(h.ids.memoryLongList.children[0]), ['Edit'], 'the first long-term line is the person\'s alone');
  const input = h.ids.input;
  input.value = '';
  button(summary, 'Refine').handlers.click();
  assert.equal(input.value, 'Refine memory #smf1:\n> we planned the trip\n> to Lisbon\n\n');
  assert.deepEqual(h.sections, ['conversation']);
  h.session = { ...h.session, autoMemory: false };
  h.drawMemory();
  assert.deepEqual(buttons(h.ids.memoryShortList.children[0]), ['Copy to long-term']);
});

test('the summary, once written, has Copy to long-term in the Memory tab; the copy is asked of the agent (D400)', async () => {
  const lists = { ...LISTS, short: [{ ...LISTS.short[0], text: 'we planned the trip' }, LISTS.short[1]] };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists } } });
  await h.renderMemory();
  const summary = h.ids.memoryShortList.children[0];
  assert.deepEqual(buttons(summary), ['Refine', 'Copy to long-term'], 'Refine too, once written (D484); never Edit (D488)');
  await button(summary, 'Copy to long-term').handlers.click();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_TO_LONG), [MSG.SESSION_MEMORY_TO_LONG, { id: 's1', fid: 'summary' }]);
  assert.equal(h.sent.at(-1)[0], MSG.SESSION_MEMORY, 'read again');
});

test('drag by the grip: the line moves live, never above the first line, and the new order is saved once it is let go (D400)', async () => {
  const three = { ...LISTS, long: [...LISTS.long, { id: 'f-eeeeeeeeeeee', text: 'third', first: false, on: true, by: 'you' }] };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: three } } });
  await h.renderMemory();
  const host = h.ids.memoryLongList;
  const last = host.children[3];
  const g = grip(last);
  g.handlers.pointerdown({ button: 0, pointerId: 1 });
  assert.ok(last.className.includes('is-dragging'));
  g.handlers.pointermove({ clientY: 0 });
  assert.deepEqual(ids(host), ['core', 'f-eeeeeeeeeeee', 'f-aaaaaaaaaaaa', 'f-bbbbbbbbbbbb'], 'dragged to the top: just under the first line');
  const before = h.sent.length;
  g.handlers.pointerup();
  assert.deepEqual(h.sent[before], [MSG.MEMORY_LONG_ORDER, { ids: ['f-eeeeeeeeeeee', 'f-aaaaaaaaaaaa', 'f-bbbbbbbbbbbb'] }]);
  assert.ok(!last.className.includes('is-dragging'));

  // Let go where it started: nothing is sent.
  const after = h.sent.length;
  const tea = h.ids.memoryLongList.children[2];
  grip(tea).handlers.pointerdown({ button: 0, pointerId: 1 });
  grip(tea).handlers.pointerup();
  assert.equal(h.sent.length, after);
});

test('the keyboard drags too: up and down one line, not past either end; short-term lines save to their chat', async () => {
  const lists = { ...LISTS, short: [...LISTS.short, { id: 'f-ffffffffffff', text: 'hotel', first: false, on: true, by: 'you' }] };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists } } });
  await h.renderMemory();
  const host = h.ids.memoryShortList;
  const hotel = host.children[2];
  grip(hotel).handlers.keydown({ key: 'ArrowUp' });
  assert.deepEqual(ids(host), ['summary', 'f-ffffffffffff', 'f-cccccccccccc']);
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_ORDER), [MSG.SESSION_MEMORY_ORDER, { id: 's1', ids: ['f-ffffffffffff', 'f-cccccccccccc'] }]);
  const count = h.sent.length;
  grip(hotel).handlers.keydown({ key: 'ArrowUp' });
  assert.deepEqual(ids(host), ['summary', 'f-ffffffffffff', 'f-cccccccccccc'], 'never above the summary');
  assert.equal(h.sent.length, count);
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
    { id: 'f-aaaaaaaaaaaa', label: '#lmf2', text: 'likes tea', first: false, offIn: 2, by: 'model', from: 'c-b', fromTitle: 'Budget' },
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
  assert.equal(h.ids.manageMemoryTitle.textContent, 'Short-term memory', 'short-term opens first (D581)');
  h.setManageMemoryView('long');
  const [core, tea] = h.ids.manageMemoryList.children;
  assert.equal(h.ids.manageMemoryTitle.textContent, 'Long-term memory');
  assert.equal(h.ids.manageMemoryShortViews.hidden, true, 'By chat | All is short-term\'s');
  assert.equal(core.find((n) => n.className === 'memory-tick'), null, 'no tick here: ticks are per chat');
  assert.deepEqual(buttons(core), ['Edit']);
  assert.match(tea.textContent, /by model · off in 2 chats/);
  assert.deepEqual(buttons(tea), ['Budget', 'Edit', 'Delete'], 'no Refine: that is the chat\'s Memory tab only (D403)');
  assert.equal(tea.find((n) => n.className === 'memory-name')?.textContent, '#lmf2', 'named here too');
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
  assert.deepEqual(buttons(byChat[3]), ['Copy to long-term'], 'the summary: copied, never moved, deleted (D400) or edited (D488)');
  assert.deepEqual(buttons(byChat[4]), ['Edit', 'Make long-term', 'Delete']);
  assert.ok(grip(byChat[4]) && !grip(byChat[3]), 'By chat drags a chat\'s lines');
  assert.equal(byChat[4].dataset.group, 'c-a', 'among its own chat\'s only');
  assert.equal(h.ids.manageMemoryCount.textContent, '3');

  h.setManageMemoryShortView('all');
  const all = h.ids.manageMemoryList.children;
  assert.deepEqual(all.map((n) => n.dataset.id), ['f-dddddddddddd', 'summary', 'f-cccccccccccc'], 'newest first; a summary dated by its chat\'s last message');
  assert.deepEqual(buttons(all[2]), ['Trip', 'Edit', 'Make long-term', 'Delete'], 'with its chat');
  assert.ok(all.every((row) => !grip(row)), 'All mixes chats: no drag');

  await button(all[2], 'Make long-term').handlers.click();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_TO_LONG), [MSG.SESSION_MEMORY_TO_LONG, { id: 'c-a', fid: 'f-cccccccccccc' }]);
  assert.equal(h.sent.at(-1)[0], MSG.MEMORY_ALL, 'read again');

  h.setManageMemoryShortView('bychat');
  h.search('rent');
  h.renderManageMemory();
  assert.deepEqual(h.ids.manageMemoryList.children.filter((n) => n.dataset.id).map((n) => n.dataset.id), ['f-dddddddddddd']);
  assert.equal(grip(h.ids.manageMemoryList.children[1]), null, 'a search shows part of a chat: no drag');
  assert.equal(h.ids.manageMemoryCount.textContent, '1 of 3');
});

test('Manage By chat: a drag saves that chat\'s order and never crosses into another chat\'s lines', async () => {
  const chats = [{ id: 'c-z', title: 'Ideas', chattedAt: 300, short: [
    { id: 'summary', text: '', first: true, on: true, by: 'you' },
    { id: 'f-111111111111', text: 'one', first: false, on: true, by: 'you', at: 1 },
    { id: 'f-222222222222', text: 'two', first: false, on: true, by: 'you', at: 2 },
  ] }, ...ALL.chats];
  const h = lift({ replies: { [MSG.MEMORY_ALL]: { ok: true, data: { ...ALL, chats } } } });
  await h.loadManageMemory();
  h.setManageMemoryView('short');
  const host = h.ids.manageMemoryList;
  const two = host.children.find((n) => n.dataset.id === 'f-222222222222');
  grip(two).handlers.pointerdown({ button: 0, pointerId: 1 });
  grip(two).handlers.pointermove({ clientY: 10_000 });
  grip(two).handlers.pointerup();
  assert.equal(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_ORDER), undefined, 'dragged past its chat\'s end: it stays last of its own');
  grip(two).handlers.pointerdown({ button: 0, pointerId: 1 });
  grip(two).handlers.pointermove({ clientY: 0 });
  grip(two).handlers.pointerup();
  assert.deepEqual(h.sent.find(([k]) => k === MSG.SESSION_MEMORY_ORDER), [MSG.SESSION_MEMORY_ORDER, { id: 'c-z', ids: ['f-222222222222', 'f-111111111111'] }]);
});

test('the wiring: Manage has a Memory tab and views; the worker has every memory message; rows are styled for the panel', () => {
  const nav = panelHtml.slice(panelHtml.indexOf('aria-label="Manage sections"'), panelHtml.indexOf('</nav>', panelHtml.indexOf('aria-label="Manage sections"')));
  assert.match(nav, /id="manageTabMemory"/);
  for (const id of ['manageMemoryPanel', 'manageMemoryLong', 'manageMemoryShort', 'manageMemoryByChat', 'manageMemoryAll', 'manageMemorySearch',
    'memoryLongList', 'memoryShortList', 'memoryLongAdd', 'memoryShortAdd']) assert.match(panelHtml, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(panelHtml, /id="memorySave"|id="memoryUseLong"/, 'the old Save and switch are gone');
  const handlers = createHandlers();
  for (const kind of [MSG.MEMORY_ALL, MSG.MEMORY_LONG_ADD, MSG.MEMORY_LONG_PATCH, MSG.MEMORY_LONG_DELETE, MSG.SESSION_MEMORY, MSG.SESSION_MEMORY_ADD,
    MSG.SESSION_MEMORY_PATCH, MSG.SESSION_MEMORY_DELETE, MSG.SESSION_MEMORY_TO_LONG, MSG.MEMORY_LONG_ORDER, MSG.SESSION_MEMORY_ORDER]) assert.equal(typeof handlers[kind], 'function', kind);
  assert.match(panelJs, /if \(event\.change === 'memory' && activeView === 'chat' && chatSection === 'memory'\) loadMemory\(\);/);
  assert.match(panelJs, /if \(name === 'memory'\) loadManageMemory\(\);/);
  assert.match(panelCss, /\.memory-tick \{ width: auto; margin: 2px 0 0; padding: 0;/);
});

const textOf = (row) => row.find((n) => n.className.split(' ').includes('memory-text'));

test('memory lines are drawn as Markdown by default; Source shows them as stored, in both places, and is kept (D413)', async () => {
  const lists = { long: [LISTS.long[0], { ...LISTS.long[1], text: '**likes** tea\n- green' }], short: LISTS.short };
  const storage = new Map();
  const h = lift({ storage, replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists }, [MSG.MEMORY_ALL]: { ok: true, data: { long: lists.long, chats: [] } } } });
  assert.equal(h.memoryView, 'md', 'MD when nothing was chosen');
  await h.renderMemory();
  await h.loadManageMemory();
  h.setManageMemoryView('long');
  const tea = textOf(h.ids.memoryLongList.children[1]);
  assert.equal(tea.markdown, '**likes** tea\n- green');
  assert.ok(tea.classList.contains('md') && tea.classList.contains('memory-md'));
  const manageTea = () => textOf(h.ids.manageMemoryList.find((n) => n.dataset?.id === 'f-aaaaaaaaaaaa'));
  assert.equal(manageTea().markdown, '**likes** tea\n- green', 'Manage → Memory too');
  // An empty first line keeps its plain hint.
  const summary = textOf(h.ids.memoryShortList.children[0]);
  assert.equal(summary.markdown, undefined);
  assert.ok(summary.classList.contains('is-empty'));

  h.setMemoryView('source');
  assert.equal(storage.get('aida.memoryView'), 'source');
  const plain = textOf(h.ids.memoryLongList.children[1]);
  assert.equal(plain.markdown, undefined);
  assert.equal(plain.textContent, '**likes** tea\n- green');
  assert.ok(!plain.classList.contains('memory-md'));
  assert.equal(manageTea().markdown, undefined, 'Manage redrawn too');
  for (const [id, on] of [['memoryViewMd', 'false'], ['memoryViewSource', 'true'], ['manageMemoryViewMd', 'false'], ['manageMemoryViewSource', 'true']]) {
    assert.equal(h.ids[id].attrs['aria-selected'], on, id);
  }

  // A panel opened later reads the choice back.
  assert.equal(lift({ storage }).memoryView, 'source');
  h.setMemoryView('md');
  assert.equal(lift({ storage }).memoryView, 'md');
});

test('MD/Source with storage blocked: MD, and the switch still works for this panel (D413)', async () => {
  const h = lift({ storageThrows: true, replies: { [MSG.SESSION_MEMORY]: { ok: true, data: LISTS } } });
  assert.equal(h.memoryView, 'md');
  await h.renderMemory();
  h.setMemoryView('source');
  assert.equal(h.memoryView, 'source');
  assert.equal(textOf(h.ids.memoryLongList.children[1]).markdown, undefined);
});

test('Edit opens the stored text in MD too; a switch while a line is open waits for it (D413)', async () => {
  const lists = { long: [LISTS.long[0], { ...LISTS.long[1], text: '**likes** tea' }], short: LISTS.short };
  const h = lift({ replies: { [MSG.SESSION_MEMORY]: { ok: true, data: lists } } });
  await h.renderMemory();
  const tea = h.ids.memoryLongList.children[1];
  button(tea, 'Edit').handlers.click();
  assert.equal(tea.find((n) => n.className === 'memory-edit').value, '**likes** tea', 'the source, not the drawing');
  h.setMemoryView('source');
  assert.equal(h.ids.memoryLongList.children[1], tea, 'held while editing');
  button(tea, 'Cancel').handlers.click();
  assert.equal(textOf(h.ids.memoryLongList.children[1]).markdown, undefined, 'drawn as Source once put down');
});

test('MD | Source sits in the Memory tab heading and in Manage → Memory, MD first and chosen (D413)', () => {
  for (const [md, src] of [['memoryViewMd', 'memoryViewSource'], ['manageMemoryViewMd', 'manageMemoryViewSource']]) {
    assert.match(panelHtml, new RegExp(`id="${md}" type="button" aria-selected="true"[^>]*>MD<`));
    assert.match(panelHtml, new RegExp(`id="${src}" type="button" aria-selected="false"[^>]*>Source<`));
    assert.ok(panelHtml.indexOf(md) < panelHtml.indexOf(src));
  }
  const chat = panelHtml.slice(panelHtml.indexOf('id="chatMemoryPanel"'));
  assert.ok(chat.indexOf('memoryViewMd') < chat.indexOf('memoryLongList'), 'in the heading, above the lists');
  assert.match(panelCss, /\.memory-text\.memory-md \{ white-space: normal; \}/);
  assert.match(panelJs, /\['memoryViewMd', 'md'\][^\n]*\n {2}el\(id\)\?\.addEventListener\('click', \(\) => setMemoryView\(view\)\);/);
});

/**
 * D426: a memory line longer than its box fades at the foot until scrolled to
 * the end. Measured when the box resizes (it is often drawn on a hidden tab)
 * and on scroll; a box taken off the page stops being watched.
 */
test('D426: a long memory line says there is more until it is scrolled to the end', () => {
  const observed = [];
  let fire = null;
  class FakeResizeObserver {
    constructor(fn) { fire = (targets) => fn(targets.map((target) => ({ target }))); }
    observe(t) { observed.push(t); }
    unobserve(t) { observed.splice(observed.indexOf(t), 1); }
  }
  const lift = new Function('ResizeObserver', `${source('markMemoryMore')}\n${source('watchMemoryOverflow')}\nreturn { markMemoryMore, watchMemoryOverflow };`);
  const { watchMemoryOverflow } = lift(FakeResizeObserver);
  const box = () => {
    const n = new Node('div');
    Object.assign(n, { scrollTop: 0, clientHeight: 0, scrollHeight: 0, isConnected: true });
    return n;
  };
  const text = box();
  watchMemoryOverflow(text);
  assert.deepEqual(observed, [text]);
  // Drawn on a hidden tab: every height zero, nothing said.
  fire([text]);
  assert.equal(text.classList.contains('has-more'), false);
  // Shown: 400px of memory in a 137px box.
  Object.assign(text, { clientHeight: 137, scrollHeight: 400 });
  fire([text]);
  assert.equal(text.classList.contains('has-more'), true);
  // Scrolled partway, then to the end.
  text.scrollTop = 100; text.handlers.scroll();
  assert.equal(text.classList.contains('has-more'), true);
  text.scrollTop = 263; text.handlers.scroll();
  assert.equal(text.classList.contains('has-more'), false, 'at the end: no fade');
  // A short line never fades.
  const short = box();
  watchMemoryOverflow(short);
  Object.assign(short, { clientHeight: 40, scrollHeight: 40 });
  fire([short]);
  assert.equal(short.classList.contains('has-more'), false);
  // One observer for every box; a box taken off the page is let go.
  assert.equal(observed.length, 2);
  text.isConnected = false;
  fire([text]);
  assert.deepEqual(observed, [short]);

  // Every memory row is watched, and the fade is a mask at the foot.
  assert.match(source('memoryRow'), /head\.append\(text\);\n  watchMemoryOverflow\(text\);/);
  assert.match(panelCss, /\.memory-text\.has-more \{\n  -webkit-mask-image: linear-gradient\(to bottom, #000 calc\(100% - 2\.4em\), transparent\);\n  mask-image:/);
});

test('Manage → Memory: Short-term first and chosen, Long-term after it; By chat | All shown from the start (D581)', () => {
  const at = (id) => panelHtml.indexOf(`id="${id}"`);
  assert.ok(at('manageMemoryShort') > 0 && at('manageMemoryShort') < at('manageMemoryLong'), 'Short-term, then Long-term');
  assert.match(panelHtml, /<button class="models-tab active" id="manageMemoryShort" type="button" aria-selected="true">Short-term<\/button>/);
  assert.match(panelHtml, /<button class="models-tab" id="manageMemoryLong" type="button" aria-selected="false">Long-term<\/button>/);
  assert.match(panelHtml, /<div class="manage-caption-row" id="manageMemoryShortViews">/, 'not hidden: short-term is what opens');
  assert.match(panelJs, /\nlet manageMemoryView = 'short';/);
});
