import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The Tabs picker's search (D376). The panel's own functions and handlers,
 * lifted and run (D139) over a small stand-in for the DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const between = (from, to) => {
  const at = panelJs.indexOf(from);
  assert.ok(at >= 0, `${from} is in panel.js`);
  const end = panelJs.indexOf(to, at);
  assert.ok(end > at, `${to} follows it`);
  return panelJs.slice(at, end + to.length);
};
const SHOWN = panelJs.match(/^const TAB_URL_SHOWN = .*$/m)[0];
const WIRING = between("el('tabSearch')?.addEventListener('input'", "el('tabList')?.addEventListener('change', () => updateTabConfirm());");
const OPENING = between("el('multiTabBtn')?.addEventListener('click', async () => {", '\n});\n');

class Node {
  constructor(tag) {
    Object.assign(this, {
      tag, className: '', title: '', type: '', value: '', checked: false, hidden: false, disabled: false,
      children: [], parent: null, own: '', attrs: {}, handlers: {}, focused: 0,
    });
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = String(v); }
  get parentElement() { return this.parent; }
  get firstElementChild() { return this.children.find((c) => c.tag !== '#text') ?? null; }
  get classList() { return { add: (c) => { this.className = `${this.className} ${c}`.trim(); } }; }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  prepend(...kids) { for (const k of kids) k.parent = this; this.children.unshift(...kids); }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  focus() { this.focused += 1; }
  scrollIntoView() {}
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  is(sel) {
    const classes = this.className.split(/\s+/);
    if (sel === 'label.popover-item') return this.tag === 'label' && classes.includes('popover-item');
    if (sel === '.tab-no-match') return classes.includes('tab-no-match');
    if (sel === 'input[type="checkbox"]') return this.tag === 'input' && this.type === 'checkbox';
    if (sel === 'input[type="checkbox"]:checked') return this.is('input[type="checkbox"]') && this.checked;
    throw new Error(`no stand-in for ${sel}`);
  }
  querySelectorAll(sel) { return [...this.walk()].filter((n) => n.is(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
const document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => Object.assign(new Node('#text'), { own: String(text) }),
};

function lift() {
  const els = {};
  for (const id of ['tabList', 'tabSearch', 'tabSearchCount', 'confirmTabSelection', 'tabPickerModal', 'multiTabBtn']) {
    els[id] = new Node(id === 'tabSearch' ? 'input' : 'div');
  }
  els.confirmTabSelection.textContent = 'Attach Selected Tabs';
  let answer;
  const steps = new Promise((resolve) => { answer = resolve; });
  const code = [
    SHOWN, 'let tabPickerOpening = 0;',
    ...['manageMatches', 'tabUrlShown', 'tabUrlLine', 'tabPickRow', 'filterTabPicker', 'updateTabConfirm', 'markWords'].map(source),
    WIRING, OPENING,
  ].join('\n');
  const api = new Function(
    'document', 'el', 'copyText', 'flash', 'closeTabButton', 'browserSteps', 'showError', 'explainReply',
    `${code}\nreturn { tabPickRow, filterTabPicker, markWords };`,
  )(
    document, (id) => els[id] ?? null, async () => true, () => {}, () => new Node('button'),
    () => steps, (node, text) => { node.textContent = text; }, (res) => res.error,
  );
  const fill = (tabs) => {
    els.tabList.replaceChildren(...tabs.map((t) => api.tabPickRow(t, 19222)));
    api.filterTabPicker();
  };
  const type = (text) => { els.tabSearch.value = text; els.tabSearch.handlers.input(); };
  const key = (k) => {
    const event = { key: k, target: els.tabSearch, prevented: false, preventDefault() { this.prevented = true; } };
    els.tabSearch.handlers.keydown(event);
    return event;
  };
  const rows = () => els.tabList.querySelectorAll('label.popover-item');
  const shown = () => rows().filter((r) => !r.hidden).map((r) => r.tabPick.tab.id);
  return { ...api, els, fill, type, key, rows, shown, answer };
}

const TABS = [
  { id: 'A1', title: 'Pull requests · aida', url: 'https://github.com/x/aida/pulls', focused: true },
  { id: 'B2', title: 'Inbox', url: 'https://mail.example.test/inbox' },
  { id: 'C3', title: 'GitHub Docs', url: 'https://docs.github.com/en' },
  { id: 'D4', title: 'Long one', url: `https://q.test/search?q=${'x'.repeat(300)}&needle=1` },
];

test('every word has to match, in any case and order, across title, the whole URL and id', () => {
  const h = lift();
  h.fill(TABS);
  assert.equal(h.els.tabSearchCount.textContent, '4 tabs');
  h.type('github');
  assert.deepEqual(h.shown(), ['A1', 'C3']);
  assert.equal(h.els.tabSearchCount.textContent, '2 of 4');
  h.type('PULL   github');
  assert.deepEqual(h.shown(), ['A1'], 'both words, in another order and case');
  h.type('needle');
  assert.deepEqual(h.shown(), ['D4'], 'past the 250 characters shown');
  h.type('b2');
  assert.deepEqual(h.shown(), ['B2'], 'by id');
  h.type('  ');
  assert.deepEqual(h.shown(), ['A1', 'B2', 'C3', 'D4'], 'blank shows everything');
  assert.equal(h.els.tabSearchCount.textContent, '4 tabs');
});

test('what matched is marked in the title and URL, and unmarked again when cleared', () => {
  const h = lift();
  h.fill(TABS);
  h.type('git');
  const c3 = h.rows()[2].tabPick;
  const marks = (node) => node.children.filter((n) => n.tag === 'mark').map((n) => n.textContent);
  assert.deepEqual(marks(c3.title), ['Git']);
  assert.deepEqual(marks(c3.url), ['git']);
  assert.equal(c3.title.textContent, 'GitHub Docs', 'the text itself is unchanged');
  h.type('');
  assert.deepEqual(marks(c3.title), []);
  assert.equal(c3.title.textContent, 'GitHub Docs');
});

test('overlapping and touching finds are merged into one mark, and separate ones stay apart', () => {
  const { markWords } = lift();
  const target = new Node('span');
  markWords(target, 'abcabc', ['abc', 'bc']);
  assert.deepEqual(target.children.map((n) => [n.tag, n.textContent]), [['mark', 'abcabc']]);
  markWords(target, 'ab-ab', ['ab']);
  assert.deepEqual(target.children.map((n) => [n.tag, n.textContent]), [['mark', 'ab'], ['#text', '-'], ['mark', 'ab']]);
  markWords(target, 'xabcdx', ['abc', 'cd']);
  assert.deepEqual(target.children.map((n) => [n.tag, n.textContent]), [['#text', 'x'], ['mark', 'abcd'], ['#text', 'x']]);
});

test('no match says so, and the line goes when something matches again', () => {
  const h = lift();
  h.fill(TABS);
  h.type('zzz');
  assert.deepEqual(h.shown(), []);
  assert.equal(h.els.tabList.querySelector('.tab-no-match')?.textContent, 'No tab matches ‘zzz’.');
  assert.equal(h.els.tabSearchCount.textContent, '0 of 4');
  h.type('inbox');
  assert.equal(h.els.tabList.querySelector('.tab-no-match'), null);
});

test('a ticked tab the search hides stays ticked, and the confirm button counts it', () => {
  const h = lift();
  h.fill(TABS);
  assert.equal(h.els.confirmTabSelection.textContent, 'Attach 1 tab', 'the one in front starts ticked');
  h.type('inbox');
  assert.deepEqual(h.shown(), ['B2']);
  assert.equal(h.rows()[0].children[0].checked, true, 'A1 is hidden but still ticked');
  h.rows()[1].children[0].checked = true;
  h.els.tabList.handlers.change();
  assert.equal(h.els.confirmTabSelection.textContent, 'Attach 2 tabs');
  h.rows()[0].children[0].checked = false;
  h.rows()[1].children[0].checked = false;
  h.els.tabList.handlers.change();
  assert.equal(h.els.confirmTabSelection.textContent, 'Attach Selected Tabs');
});

test('Enter with exactly one tab left ticks it; with more it does nothing', () => {
  const h = lift();
  h.fill(TABS);
  h.rows()[0].children[0].checked = false;
  h.type('github');
  assert.ok(h.key('Enter').prevented);
  assert.deepEqual(h.rows().map((r) => Boolean(r.children[0].checked)), [false, false, false, false], 'two left: nothing ticked');
  h.type('docs');
  h.key('Enter');
  assert.equal(h.rows()[2].children[0].checked, true);
  assert.equal(h.els.confirmTabSelection.textContent, 'Attach 1 tab');
});

test('Esc clears the search first, and a second Esc closes the picker', () => {
  const h = lift();
  h.fill(TABS);
  h.type('inbox');
  assert.ok(h.key('Escape').prevented, 'the browser’s own clear does not race ours');
  assert.equal(h.els.tabSearch.value, '');
  assert.deepEqual(h.shown(), ['A1', 'B2', 'C3', 'D4']);
  assert.equal(h.els.tabPickerModal.hidden, false);
  h.key('Escape');
  assert.equal(h.els.tabPickerModal.hidden, true);
});

test('opening clears the last search and keeps the box off until the list is in, then focuses it', async () => {
  const h = lift();
  h.els.tabSearch.value = 'old';
  h.els.tabSearchCount.textContent = '1 of 9';
  const opening = h.els.multiTabBtn.handlers.click();
  try {
    assert.equal(h.els.tabSearch.value, '');
    assert.equal(h.els.tabSearch.disabled, true);
    assert.equal(h.els.tabSearchCount.textContent, '');
  } finally {
    // Answered either way, so a failure here does not leave the loading timer running.
    h.answer({ ok: true, data: { port: 19222, tabs: TABS } });
    await opening;
  }
  assert.equal(h.els.tabSearch.disabled, false);
  assert.equal(h.els.tabSearch.focused, 1);
  assert.equal(h.els.tabSearchCount.textContent, '4 tabs');
  assert.equal(h.els.confirmTabSelection.textContent, 'Attach 1 tab');
});

test('a list that fails to load leaves the box off', async () => {
  const h = lift();
  const opening = h.els.multiTabBtn.handlers.click();
  h.answer({ ok: false, error: 'browser_not_connected' });
  await opening;
  assert.equal(h.els.tabSearch.disabled, true);
});

test('the box sits between the picker head and its list, and a hidden row is really hidden', () => {
  const modal = panelHtml.slice(panelHtml.indexOf('id="tabPickerModal"'), panelHtml.indexOf('id="confirmTabSelection"'));
  const box = modal.indexOf('id="tabSearch"');
  assert.ok(box > modal.indexOf('id="closeTabModal"') && box < modal.indexOf('id="tabList"'));
  assert.match(modal, /id="tabSearch"[^>]*type="search"|type="search"[^>]*id="tabSearch"/);
  assert.ok(modal.includes('id="tabSearchCount"'));
  assert.match(panelCss, /\.popover-item\[hidden\]\s*\{\s*display:\s*none;/);
});
