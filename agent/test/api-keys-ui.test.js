import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createHandlers } from '../../extension/lib/worker-handlers.js';
import { MSG } from '../../extension/lib/messages.js';

/**
 * Model → Keys in the panel (D379): the card a key is drawn as, its ticks and
 * search, and where a key shows in the Chat picker. The panel's own functions,
 * lifted and run (D139) over a small DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};
const constLine = (name) => {
  const line = panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0];
  assert.ok(line, `${name} is a one-line const`);
  return line;
};
/** A `const` object spanning lines, up to its closing `};`. */
const constBlock = (name) => {
  const at = panelJs.indexOf(`\nconst ${name} = {`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n};\n', at) + 3);
};

class Node {
  constructor(tag) {
    Object.assign(this, {
      tag, className: '', title: '', type: '', checked: false, disabled: false, value: '', placeholder: '',
      children: [], parent: null, own: '', attrs: {}, handlers: {}, dataset: {},
    });
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = String(v); }
  set innerHTML(v) { this.children = []; this.own = String(v); }
  get childElementCount() { return this.children.length; }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  replaceWith(node) {
    const list = this.parent.children;
    node.parent = this.parent;
    list.splice(list.indexOf(this), 1, node);
  }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  fire(type, extra = {}) { return this.handlers[type]?.({ preventDefault() {}, stopPropagation() {}, ...extra }); }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
  all(fn) { return [...this.walk()].filter(fn); }
}

const KEY = {
  id: 'openai-personal',
  label: 'Personal',
  hint: 'sk-proj-…abcd',
  checkedAt: Date.now() - 120_000,
  status: 'ok',
  detail: null,
  fast: false,
  models: [
    { id: 'gpt-5.5', kind: 'chat' },
    { id: 'gpt-5.4-mini', kind: 'chat' },
    { id: 'gpt-image-2', kind: 'image' },
    { id: 'text-embedding-3-small', kind: 'embedding' },
  ],
  selected: ['gpt-5.5'],
};

function lift({ reply = { ok: true, data: {} } } = {}) {
  const list = new Node('div');
  const sent = [];
  const saved = [];
  let providersLoaded = 0;
  const scope = {
    document: {
      createElement: (tag) => new Node(tag),
      createTextNode: (text) => Object.assign(new Node('#text'), { own: String(text) }),
    },
    el: (id) => (id === 'keysList' ? list : null),
    send: async (kind, payload) => { sent.push([kind, payload]); return typeof reply === 'function' ? reply(kind, payload) : reply; },
    MSG: { KEY_UPDATE: 'update', KEY_REFETCH: 'refetch', KEY_REMOVE: 'remove' },
    explainReply: (res) => res.error ?? 'failed',
    showError: (host, text) => { host.textContent = text; host.className = `${host.className} ${text ? 'has-error' : ''}`.trim(); },
    loadProviders: () => { providersLoaded += 1; },
    saveKeyModels: (id, models) => saved.push([id, models]),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const code = [
    'const keyFolds = new Map();',
    'const keySearches = new Map();',
    'const keyKinds = new Map();',
    constLine('KEY_VENDORS'),
    constBlock('KEY_VENDOR_NOTES'),
    ...['keyVendorName', 'keySecretShape', 'describeControl', 'sinceText', 'keyModelMatches', 'keyKindChoices', 'keyTickHead', 'markWords', 'usd', 'priceDay', 'keyPriceText', 'keyPriceTitle', 'compact', 'tokens', 'keyWindowTitle', 'renderKeys', 'enabledBox', 'keyCard'].map(source),
    'return { keyCard, renderKeys, keyModelMatches, keyKindChoices, keyKinds, keyTickHead, sinceText, keyFolds, usd, keyPriceText, keyPriceTitle };',
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  // The cards, without the vendor headings between them (D380).
  const cards = () => list.children.filter((c) => c.dataset.key);
  return { ...api, list, cards, sent, saved, providers: () => providersLoaded };
}

const rowsOf = (card) => card.all((n) => n.className === 'sub-model');
const settle = () => new Promise((r) => setImmediate(r));

test('a key\'s card says its name, its last four, what is ticked, and lists every model with its kind', () => {
  const h = lift();
  h.renderKeys([KEY]);
  const [card] = h.cards();
  assert.equal(card.dataset.key, 'openai-personal');
  const summary = card.children[0];
  assert.equal(summary.children[1].textContent, 'Personal');
  assert.equal(summary.children[3].textContent, 'sk-proj-…abcd · 1 ticked');
  assert.match(card.textContent, /Checked 2 min ago · 4 models listed/);
  const rows = rowsOf(card);
  assert.deepEqual(rows.map((r) => r.children[1].textContent), ['gpt-5.5', 'gpt-5.4-mini', 'gpt-image-2', 'text-embedding-3-small']);
  assert.deepEqual(rows.map((r) => r.children[2].textContent), ['chat', 'chat', 'image', 'embedding']);
  assert.deepEqual(rows.map((r) => r.children[0].checked), [true, false, false, false]);
  assert.equal(card.find((n) => n.className === 'sub-subhead').textContent, '1 of 4 ticked — 1 for Chat');
  assert.match(card.find((n) => n.className === 'models-note key-uses').textContent, /chosen in a chat’s Settings, not the Chat picker/);
  assert.equal(JSON.stringify(card, (k, v) => (k === 'parent' ? undefined : v)).includes('testkey'), false);
});

test('a key card has Enabled in front of its name; off, it is grey, says so, and keeps its ticks and Fast (D589)', async () => {
  const h = lift({ reply: (kind, payload) => ({ ok: true, data: { key: { ...KEY, fast: true, ...(payload.enabled === false ? { enabled: false } : { enabled: true }) } } }) });
  h.renderKeys([{ ...KEY, fast: true }]);
  let [card] = h.cards();
  let summary = card.children[0];
  const toggle = summary.children[0];
  assert.equal(toggle.className, 'sub-enabled', 'first in the header');
  assert.equal(summary.children[1].textContent, 'Personal', 'the name after it');
  assert.equal(toggle.children.length, 1, 'a box, no word beside it');
  assert.equal(toggle.title, 'Enabled — offer this key’s models in Chat, Agents and the Scheduler');
  const box = toggle.children[0];
  assert.equal(box.type, 'checkbox');
  assert.equal(box.checked, true, 'a key with no flag reads enabled');
  assert.equal(summary.children[2].dataset.tone, 'ok');
  let stopped = 0;
  toggle.fire('click', { stopPropagation() { stopped += 1; } });
  assert.equal(stopped, 1, 'pressing it does not fold the card');

  box.checked = false;
  await box.fire('change');
  assert.deepEqual(h.sent.at(-1), ['update', { id: 'openai-personal', enabled: false }]);
  [card] = h.cards();
  summary = card.children[0];
  assert.equal(summary.children[0].children[0].checked, false);
  assert.equal(summary.children[2].dataset.tone, 'muted', 'grey, as a disabled account');
  assert.equal(summary.children[3].textContent, 'sk-proj-…abcd · Disabled · not offered in Chat · 1 ticked · Fast');
  assert.notEqual(card.attrs.open, '', 'folded as it was');
  assert.ok(h.providers() >= 1, 'the pickers are read again');
});

test('a refused Enabled puts the box back and says why on the card (D589)', async () => {
  const h = lift({ reply: { ok: false, error: 'nope' } });
  h.renderKeys([KEY]);
  const [card] = h.cards();
  const box = card.children[0].children[0].children[0];
  box.checked = false;
  await box.fire('change');
  assert.equal(box.checked, true);
  assert.equal(box.disabled, false);
  assert.equal(card.attrs.open, '', 'opened to show why');
  assert.match(card.find((n) => n.className.startsWith('key-form-msg')).textContent, /Could not disable Personal: nope/);
});

test('a tick is saved for that key, and the head and summary count it', () => {
  const h = lift();
  h.renderKeys([KEY]);
  const [card] = h.cards();
  const box = rowsOf(card)[2].children[0];
  box.checked = true;
  box.fire('change');
  assert.deepEqual(h.saved, [['openai-personal', ['gpt-5.5', 'gpt-image-2']]]);
  assert.equal(card.find((n) => n.className === 'sub-subhead').textContent, '2 of 4 ticked — 1 for Chat · 1 for pictures', 'a ticked image model is for pictures (D385)');
  assert.equal(card.children[0].children[3].textContent, 'sk-proj-…abcd · 2 ticked');
});

test('the search keeps models with every word, marks them, and Escape clears it', () => {
  const h = lift();
  h.renderKeys([KEY]);
  const [card] = h.cards();
  const search = card.find((n) => n.className === 'key-search');
  search.value = 'gpt 5';
  search.fire('input');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-5.5', 'gpt-5.4-mini']);
  assert.equal(rowsOf(card)[0].children[1].children[0].tag, 'mark');
  assert.equal(card.find((n) => n.className === 'sub-subhead').textContent, '1 of 4 ticked — 1 for Chat · 2 match');
  search.value = 'chat';
  search.fire('input');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-5.5', 'gpt-5.4-mini'], 'the kind is searched too');
  search.value = 'nothing-like-it';
  search.fire('input');
  assert.match(card.textContent, /No model matches\./);
  search.fire('keydown', { key: 'Escape' });
  assert.equal(rowsOf(card).length, 4);
});

test('Fast, Rename and Refetch send what changed and draw the card again from the answer', async () => {
  const h = lift({ reply: (kind, payload) => ({ ok: true, data: { key: { ...KEY, ...(payload.fast !== undefined ? { fast: payload.fast } : {}), ...(payload.label ? { label: payload.label } : {}) } } }) });
  h.renderKeys([KEY]);
  let [card] = h.cards();
  const fast = card.find((n) => n.className === 'key-fast').children[0];
  fast.checked = true;
  await fast.fire('change');
  assert.deepEqual(h.sent.at(-1), ['update', { id: 'openai-personal', fast: true }]);
  [card] = h.cards();
  assert.equal(card.children[0].children[3].textContent, 'sk-proj-…abcd · 1 ticked · Fast');
  assert.equal(card.attrs.open, '', 'kept open');

  const nameRow = card.all((n) => n.className === 'key-edit')[0];
  nameRow.children[1].value = 'Pro credits';
  await nameRow.children[2].fire('click');
  assert.deepEqual(h.sent.at(-1), ['update', { id: 'openai-personal', label: 'Pro credits' }]);
  [card] = h.cards();
  assert.equal(card.children[0].children[1].textContent, 'Pro credits');

  const refetch = card.find((n) => n.textContent === 'Refetch models' && n.tag === 'button');
  await refetch.fire('click');
  assert.deepEqual(h.sent.at(-1), ['refetch', { id: 'openai-personal' }]);
  assert.ok(h.providers() >= 3, 'the picker is read again');
});

test('a refused key is red with OpenAI\'s words; a failed change is said on the card', async () => {
  const h = lift({ reply: { ok: false, error: 'OpenAI refused the key' } });
  h.renderKeys([{ ...KEY, status: 'refused', detail: 'This key was revoked.' }]);
  const [card] = h.cards();
  assert.equal(card.children[0].children[2].dataset.tone, 'bad');
  assert.match(card.children[0].children[3].textContent, /refused/);
  assert.match(card.textContent, /Refused 2 min ago: This key was revoked\./);
  const secretRow = card.all((n) => n.className === 'key-edit')[1];
  secretRow.children[1].value = 'sk-new';
  await secretRow.children[2].fire('click');
  await settle();
  assert.match(card.find((n) => n.className.startsWith('key-form-msg')).textContent, /Could not replace the key: OpenAI refused the key/);
});

test('Remove asks for a second press, then takes the card', async () => {
  const h = lift({ reply: { ok: true, data: { removed: 'openai-personal' } } });
  h.renderKeys([KEY, { ...KEY, id: 'openai-work', label: 'Work' }]);
  const card = h.cards()[0];
  const remove = card.find((n) => n.tag === 'button' && n.textContent === 'Remove');
  await remove.fire('click');
  assert.equal(h.sent.length, 0, 'the first press only arms it');
  assert.equal(remove.textContent, 'Remove — press again');
  await remove.fire('click');
  assert.deepEqual(h.sent, [['remove', { id: 'openai-personal' }]]);
  assert.deepEqual(h.cards().map((c) => c.dataset.key), ['openai-work']);
});

test('every button and remark on a key card says what it does on hover, in a balloon (D391)', async () => {
  const h = lift({ reply: { ok: false, error: 'nope' } });
  h.renderKeys([KEY, STUDIO]);
  const said = (n) => [n.attrs['aria-label'], n.attrs['data-balloon-pos']];
  const [openai, google] = h.cards();
  const button = (card, text) => card.find((n) => n.tag === 'button' && n.textContent === text);

  for (const [text, pattern] of [
    ['Rename', /^Save the name typed beside it/],
    ['Replace', /^Swap in the new key typed beside it, checked with OpenAI first/],
    ['Refetch models', /^Ask OpenAI for this key’s model list again/],
    ['Remove', /^Take this key off the agent: .* Press twice to remove\.$/],
  ]) {
    const [label, pos] = said(button(openai, text));
    assert.match(label, pattern, text);
    assert.ok(['down-right', 'down-left'].includes(pos), `${text} at ${pos}`);
  }
  assert.match(said(button(google, 'Replace'))[0], /checked with Google first/);
  assert.match(said(button(google, 'Refetch models'))[0], /^Ask Google/);

  // Armed, Remove says what the second press does, and settles back.
  const remove = button(openai, 'Remove');
  await remove.fire('click');
  assert.match(remove.attrs['aria-label'], /^Press again within 4 seconds/);

  // The remarks: the dot, the summary line, the checked line, the switches, the tick count, the filters.
  const summary = openai.children[0];
  assert.deepEqual(said(summary.children[2]), ['OpenAI accepted this key when it was last checked', 'down']);
  assert.equal(google.children[0].children[2].attrs['aria-label'], 'Google accepted this key when it was last checked');
  assert.match(said(summary.children[3])[0], /how many of its models are ticked/);
  assert.match(openai.find((n) => n.className === 'key-checked').attrs['aria-label'], /^When OpenAI last answered/);
  assert.match(openai.find((n) => n.className === 'key-fast').attrs['aria-label'], /priority processing/);
  assert.match(google.find((n) => n.className === 'key-fast key-logs').attrs['aria-label'], /store: false/);
  assert.match(openai.find((n) => n.className === 'sub-subhead').attrs['aria-label'], /Chat picker.*Settings/);
  assert.match(openai.find((n) => n.className === 'key-filters').attrs['aria-label'], /^Search by model id/);
  // Above the row, at the right, clear of the models it filters (D531).
  assert.equal(openai.find((n) => n.className === 'key-filters').attrs['data-balloon-pos'], 'up-right');
  // The vendor headings too.
  const heads = h.list.children.filter((c) => c.className === 'keys-group-head');
  assert.deepEqual(heads.map((c) => c.attrs['data-balloon-pos']), ['down-left', 'down-left']);
  assert.match(heads[0].attrs['aria-label'], /platform\.openai\.com/);
  assert.match(heads[1].attrs['aria-label'], /aistudio\.google\.com/);
  // The add form's buttons, in the markup.
  assert.match(panelHtml, /id="keyAddSave"\s+aria-label="Check the key with its vendor[^"]*" data-balloon-pos="down-right"/);
  assert.match(panelHtml, /id="keyAddCancel"\s+aria-label="Close without adding[^"]*" data-balloon-pos="down-right"/);
  // And it checks with the vendor chosen, not always OpenAI.
  assert.match(panelJs, /msg\.textContent = `Checking the key with \$\{keyVendorName\(el\('keyAddVendor'\)\?\.value\)\}…`;/);
});

test('a refused Google key says Google refused it', () => {
  const h = lift();
  h.renderKeys([{ ...STUDIO, status: 'refused', detail: null }]);
  const [card] = h.cards();
  assert.equal(card.children[0].children[2].attrs['aria-label'], 'Google refused this key when it was last checked');
  assert.match(card.textContent, /Refused 1 min ago: Google did not accept the key\./);
});

test('no keys says how to start', () => {
  const h = lift();
  h.renderKeys([]);
  assert.match(h.list.textContent, /No keys yet/);
});

test('times are said as a person would', () => {
  const { sinceText } = lift();
  const now = 1_000_000_000;
  assert.equal(sinceText(now - 10_000, now), 'just now');
  assert.equal(sinceText(now - 5 * 60_000, now), '5 min ago');
  assert.equal(sinceText(now - 3 * 3_600_000, now), '3 h ago');
  assert.equal(sinceText(now - 2 * 86_400_000, now), '2 d ago');
  assert.equal(sinceText(null, now), 'never');
});

/* ---------- the picker and the tab ---------- */

function choicesOf(providers) {
  return new Function([
    constLine('SUB_TYPES'),
    constLine('KEY_TYPES'),
    ...['subTypeOf', 'subProviderName', 'vendorModel', 'chatChoices'].map(source),
    'return chatChoices;',
  ].join('\n'))()(providers);
}

test('a key is its own kind in the Chat picker, by its name, with only its ticked models', () => {
  const choices = choicesOf([
    { name: 'openai-personal', type: 'codex-key', label: 'Personal', connected: true, models: [{ id: 'gpt-5.5', vendor: 'openai' }], selected: ['gpt-5.5'] },
    { name: 'openai-none', type: 'codex-key', label: 'Nothing ticked', connected: true, selected: [] },
    { name: 'openai-gone', type: 'codex-key', label: 'Gone', connected: false, models: [{ id: 'gpt-5.5' }], selected: ['gpt-5.5'] },
  ]);
  assert.deepEqual(choices, [{ provider: 'openai-personal', model: 'gpt-5.5', label: 'key · Personal · openai/gpt-5.5' }]);
});

test('a key is drawn on its own tab, not in the API list, and the tab is remembered like the rest', () => {
  assert.match(source('loadProviders'), /!KEY_TYPES\.has\(item\.type\)/);
  assert.match(source('setModelsSource'), /\['modelsKeysBtn', 'keys'\]/);
  assert.match(source('setModelsSource'), /if \(source === 'keys'\) loadKeys\(\);/);
  assert.match(panelJs, /el\('modelsKeysBtn'\)\?\.addEventListener\('click', \(\) => setModelsSource\('keys'\)\);/);
  assert.match(panelHtml, /<input id="keyAddSecret" type="password"/);
  assert.match(panelHtml, /id="modelsKeysSource" hidden/);
});

test('Overview says who pays and at what tier', () => {
  const parameterLines = new Function(`${source('parameterLines')}\nreturn parameterLines;`)();
  const lines = parameterLines({ model: 'gpt-5.5', serviceTier: 'priority', serviceTierRate: 'platform priority price', billing: 'OpenAI key "Personal": its API organization\'s credits' });
  assert.match(lines, /^service tier: priority \(platform priority price\)$/m);
  assert.match(lines, /^billing: OpenAI key "Personal": its API organization's credits$/m);
  assert.match(parameterLines({ model: 'm', serviceTier: 'priority' }), /^service tier: priority \(x1\.5\)$/m);
  assert.doesNotMatch(parameterLines({ model: 'm' }), /billing/);
});

test('every Keys message has a handler, in the extension and the web panel alike', () => {
  const handlers = createHandlers();
  for (const kind of ['KEYS', 'KEY_ADD', 'KEY_UPDATE', 'KEY_REFETCH', 'KEY_SET_MODELS', 'KEY_REMOVE']) {
    assert.equal(typeof handlers[MSG[kind]], 'function', `${kind} has a handler`);
  }
});

/* ---------- Google keys (D380) ---------- */

const STUDIO = {
  id: 'google-studio',
  label: 'Studio',
  vendor: 'google',
  hint: 'AQ.…wxyz',
  checkedAt: Date.now() - 60_000,
  status: 'ok',
  fast: false,
  models: [
    { id: 'gemini-3.8-flash', kind: 'chat', name: 'Gemini 3.8 Flash' },
    { id: 'gemini-3.1-flash-image', kind: 'image', name: 'Nano Banana 2' },
    { id: 'gemini-2.5-flash-image', kind: 'image', name: 'Nano Banana' },
  ],
  selected: [],
};

test('keys are grouped by vendor, OpenAI first, each under its name', () => {
  const h = lift();
  h.renderKeys([STUDIO, KEY]);
  assert.deepEqual(h.list.children.map((c) => c.dataset.key ?? c.textContent),
    ['OpenAI (Codex)', 'openai-personal', 'Google AI Studio (Gemini)', 'google-studio']);
  h.renderKeys([STUDIO]);
  assert.deepEqual(h.list.children.map((c) => c.dataset.key ?? c.textContent), ['Google AI Studio (Gemini)', 'google-studio']);
});

test('a Google card has the billing and free-tier note, Fast and the logging switch, and no picture picker', () => {
  const h = lift();
  h.renderKeys([{ ...STUDIO, selected: ['gemini-3.8-flash', 'gemini-3.1-flash-image', 'gemini-3.8-flash-tts'], models: [...STUDIO.models, { id: 'gemini-3.8-flash-tts', kind: 'speech' }] }]);
  const [card] = h.cards();
  assert.match(card.find((n) => n.className === 'key-fast').textContent, /Google’s priority tier .* 75–100% above standard/);
  assert.match(card.find((n) => n.className === 'key-fast key-logs').textContent, /out of the project’s AI Studio logs \(sends store: false\)/);
  assert.equal(card.find((n) => n.className === 'key-fast key-logs').children[0].checked, true, 'kept out unless switched off');
  assert.match(card.find((n) => n.className === 'key-note').textContent, /Cloud billing account linked to this key’s project; Google AI plan credits apply first/);
  assert.match(card.find((n) => n.className === 'key-note').textContent, /free tier.*may use free-tier prompts/);
  assert.equal(card.find((n) => n.tag === 'select' && n.className !== 'key-kind-filter'), null, 'the picture model is a tick and a chat\'s Settings (D385)');
  assert.equal(card.find((n) => n.className === 'sub-subhead').textContent, '3 of 4 ticked — 1 for Chat · 1 for pictures · 1 for speech');
  assert.equal(card.all((n) => n.className === 'key-edit')[1].children[1].placeholder, 'a new AIza… or AQ.… key');
});

test('an OpenAI card has Fast and no Google note or logging switch; a key with no picture models has no picker', () => {
  const h = lift();
  h.renderKeys([KEY]);
  const [card] = h.cards();
  assert.match(card.find((n) => n.className === 'key-fast').textContent, /^Fast — the priority tier on every turn through this key/);
  assert.equal(card.find((n) => n.className === 'key-fast key-logs'), null);
  assert.equal(card.find((n) => n.className === 'key-note'), null);
  assert.equal(card.find((n) => n.tag === 'select' && n.className !== 'key-kind-filter'), null);
});

test('Google\'s own model names are searched, and shown on hover', () => {
  const h = lift();
  h.renderKeys([STUDIO]);
  const [card] = h.cards();
  const search = card.find((n) => n.className === 'key-search');
  search.value = 'banana';
  search.fire('input');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'], 'no id says banana');
  assert.equal(rowsOf(card)[0].title, 'Nano Banana 2');
});

test('a Google key is a key in the picker, by its name, with Google as the maker', () => {
  const choices = choicesOf([
    { name: 'google-studio', type: 'gemini-key', label: 'Studio', connected: true, models: [{ id: 'gemini-3.8-flash', vendor: 'google' }], selected: ['gemini-3.8-flash'] },
  ]);
  assert.deepEqual(choices, [{ provider: 'google-studio', model: 'gemini-3.8-flash', label: 'key · Studio · google/gemini-3.8-flash' }]);
});

test('Add key asks which vendor, and the key field follows it', () => {
  assert.match(panelHtml, /<select id="keyAddVendor">\s*<option value="openai" selected>OpenAI \(Codex\)<\/option>\s*<option value="google">Google AI Studio \(Gemini\)<\/option>\s*<option value="openrouter">OpenRouter<\/option>/);
  assert.match(panelJs, /send\(MSG\.KEY_ADD, \{ vendor: el\('keyAddVendor'\)\?\.value \|\| 'openai',/);
  assert.match(panelJs, /el\('keyAddSecret'\)\.placeholder = keySecretShape\(el\('keyAddVendor'\)\.value\);/);
  // Each vendor's shape (D416).
  const shape = new Function(`${source('keySecretShape')}\nreturn keySecretShape;`)();
  assert.deepEqual(['openai', 'google', 'openrouter'].map(shape), ['sk-…', 'AIza… or AQ.…', 'sk-or-v1-…']);
});

test('a model Google calls legacy or preview says so on its row, with the retirement date and Google\'s words on hover', () => {
  const h = lift();
  h.renderKeys([{
    ...STUDIO,
    models: [
      { id: 'gemini-3.8-flash', kind: 'chat', stage: 'legacy', retires: '2026-12-01T00:00:00Z', stageNote: 'Use gemini-4-argon.' },
      { id: 'gemini-3.1-flash-image', kind: 'image', stage: 'preview' },
      { id: 'gemini-2.5-flash-image', kind: 'image' },
    ],
  }]);
  const [card] = h.cards();
  const chips = rowsOf(card).map((r) => r.find((n) => n.className === 'sub-model-ctx key-stage'));
  assert.equal(chips[0].textContent, 'legacy · retires 2026-12-01');
  assert.equal(chips[0].dataset.stage, 'legacy');
  assert.equal(chips[0].title, 'Use gemini-4-argon.');
  assert.equal(chips[1].textContent, 'preview');
  assert.equal(chips[2], null, 'nothing said, nothing shown');
});

test('Fast on a Google key says when Google ran the last turn at standard; the logging switch sends its opposite', async () => {
  const h = lift({ reply: (kind, payload) => ({ ok: true, data: { key: { ...STUDIO, projectLogs: payload.projectLogs === true } } }) });
  h.renderKeys([{ ...STUDIO, fast: true, lastServiceTier: 'standard' }]);
  const [card] = h.cards();
  assert.match(card.find((n) => n.className === 'key-fast').textContent, /· Google ran the last turn at standard$/);
  const logs = card.find((n) => n.className === 'key-fast key-logs').children[0];
  logs.checked = false;
  await logs.fire('change');
  assert.deepEqual(h.sent.at(-1), ['update', { id: 'google-studio', projectLogs: true }], 'unticked: follow the project');
  h.renderKeys([{ ...STUDIO, fast: true, lastServiceTier: 'priority' }]);
  assert.doesNotMatch(h.cards()[0].find((n) => n.className === 'key-fast').textContent, /ran the last turn/);
});

test('a reply\'s end is said in the provider\'s words where it gave them', () => {
  assert.match(panelJs, /const why = event\.stopDetail \?\? STOP_REASONS\[event\.stopReason\];/);
  const parameterLines = new Function(`${source('parameterLines')}\nreturn parameterLines;`)();
  assert.match(parameterLines({ model: 'm', logs: 'store: false (kept out of AI Studio logs)' }), /^logs: store: false \(kept out of AI Studio logs\)$/m);
});

test('a priced model says what it costs under its id, the Fast price while Fast is on, and the whole of it on hover', async () => {
  const { modelPrice, priceSource } = await import('../src/providers/key-prices.js');
  const now = { now: Date.parse('2026-11-12T12:00:00Z') };
  const priced = {
    ...KEY,
    models: KEY.models.map((m) => ({ ...m, ...((p) => (p ? { price: p } : {}))(modelPrice('openai', m.id, now)) })),
    prices: priceSource('openai'),
  };
  const h = lift();
  h.renderKeys([priced]);
  const card = h.cards()[0];
  const cost = (c, id) => rowsOf(c).find((r) => r.textContent.startsWith(id)).find((n) => n.className.includes('key-price'));
  assert.equal(cost(card, 'gpt-5.5').textContent, '$5.00 in · $0.50 cached · $30.00 out per 1M tokens');
  assert.equal(cost(card, 'gpt-5.4-mini').textContent, '$0.75 in · $0.075 cached · $4.50 out per 1M tokens');
  assert.equal(cost(card, 'gpt-image-2').textContent, '$5.00 in · $1.25 cached · $30.00 picture out per 1M tokens');
  assert.equal(cost(card, 'text-embedding-3-small'), null, 'a model the page does not list shows no price');
  const title = cost(card, 'gpt-5.5').title;
  assert.match(title, /^Standard: input \$5\.00, cached \$0\.50, output \$30\.00 per 1M tokens$/m);
  assert.match(title, /^Above 272K input tokens: input \$10\.00, cached \$1\.00, output \$45\.00/m);
  assert.match(title, /^Fast: input \$12\.50, cached \$1\.25, output \$75\.00/m);
  assert.match(title, /From https:\/\/developers\.openai\.com\/api\/docs\/pricing, read 15 Dec 2026\.$/);
  const source = card.find((n) => n.className === 'key-checked key-prices');
  assert.equal(source.textContent, 'Prices from OpenAI’s pricing page, read 15 Dec 2026 · 3 of 4 models priced');
  assert.equal(source.find((n) => n.tag === 'a').href, 'https://developers.openai.com/api/docs/pricing');
  assert.equal(source.dataset.tone, undefined, 'fresh prices are not flagged');

  h.renderKeys([{ ...priced, fast: true }]);
  const fast = h.cards()[0];
  assert.equal(cost(fast, 'gpt-5.5').textContent, 'Fast $12.50 in · $1.25 cached · $75.00 out per 1M tokens');
  assert.equal(cost(fast, 'gpt-image-2').textContent, '$5.00 in · $1.25 cached · $30.00 picture out per 1M tokens (no Fast price listed)');

  // Read long ago, the card says the prices may be out of date.
  h.renderKeys([{ ...priced, prices: { ...priced.prices, read: '2025-01-01' } }]);
  const old = h.cards()[0].find((n) => n.className === 'key-checked key-prices');
  assert.match(old.textContent, / · may be out of date$/);
  assert.equal(old.dataset.tone, 'bad');
});

test('a Google row says a picture\'s price, a price change ahead, and a reroute; a key with no source line has none', async () => {
  const { modelPrice, priceSource } = await import('../src/providers/key-prices.js');
  const day = (d) => ({ now: Date.parse(`${d}T12:00:00Z`) });
  const h = lift();
  assert.equal(h.keyPriceText(modelPrice('google', 'gemini-3.1-flash-image', day('2026-11-12'))), '$0.067 a 1K picture');
  assert.equal(h.keyPriceText(modelPrice('google', 'gemini-2.5-flash-image', day('2026-11-12')), true), 'Fast $0.0702 a 1K picture');
  const argon = modelPrice('google', 'gemini-4-argon', day('2026-12-02'));
  // Its cache writes from 12 Jan 2027 ahead (D659).
  assert.equal(h.keyPriceText(argon), '$4.00 in · $0.20 cached · $20.00 out per 1M tokens · changes 12 Jan 2027');
  const title = h.keyPriceTitle(argon, priceSource('google'));
  assert.match(title, /^Not on the free tier\.$/m);
  assert.match(title, /^Implicit caching only\.$/m);
  const ahead = modelPrice('google', 'gemini-3.8-flash', day('2026-12-02'));
  assert.equal(h.keyPriceText(ahead), '$0.75 in · $0.075 cached · $3.75 out per 1M tokens · changes 1 Jan 2027');
  assert.match(h.keyPriceTitle(ahead), /^From 1 Jan 2027: input \$1\.50, cached \$0\.15, output \$7\.50; Fast \$2\.70 in \/ \$13\.50 out$/m);
  const flash = modelPrice('google', 'gemini-3.8-flash', day('2026-11-12'));
  assert.match(h.keyPriceTitle(flash), /^Explicit cache storage \$0\.50 per 1M tokens an hour \(AIDA uses implicit caching, which has no storage fee\)$/m);
  assert.match(h.keyPriceTitle(flash), /^On the free tier too/m);
  const pro = modelPrice('google', 'gemini-2.5-pro', day('2026-11-12'));
  assert.match(h.keyPriceTitle(pro), /^From 1 Dec 2026 it runs on gemini-3\.8-flash, billed at its rates\.$/m);
  const moved = modelPrice('google', 'gemini-2.5-pro', day('2026-12-02'));
  assert.equal(h.keyPriceText(moved), '$0.75 in · $0.075 cached · $3.75 out per 1M tokens · billed as gemini-3.8-flash · changes 1 Jan 2027');
  assert.match(h.keyPriceTitle(moved), /^Now runs on gemini-3\.8-flash/);
  const snap = modelPrice('openai', 'gpt-5.4-2026-03-05', day('2026-11-12'));
  assert.match(h.keyPriceTitle(snap), /^A dated snapshot of gpt-5\.4, priced as it\.$/m);
  assert.match(h.keyPriceTitle(modelPrice('openai', 'gpt-5.5-pro', day('2026-11-12'))), /^No Fast price listed\.$/m);

  h.renderKeys([STUDIO]);
  assert.equal(h.cards()[0].find((n) => n.className === 'key-checked key-prices'), null);
  assert.deepEqual([h.usd(2), h.usd(0.1), h.usd(0.075), h.usd(0.0336)], ['$2.00', '$0.10', '$0.075', '$0.0336']);
  assert.equal(h.keyPriceText(modelPrice('google', 'gemini-embedding-2', day('2026-11-12'))), '$0.20 in per 1M tokens');
});

test('a model row says its context window and output ceiling, and where they were read', () => {
  const h = lift();
  h.renderKeys([
    {
      ...KEY,
      models: [
        { id: 'gpt-5.4-mini', kind: 'chat', contextTokens: 400_000, maxOutputTokens: 128_000, maxInputTokens: 272_000, budgetTokens: 272_000 },
        { id: 'gpt-6.1-sol', kind: 'chat', contextTokens: 1_050_000, maxOutputTokens: 128_000, maxInputTokens: 922_000, budgetTokens: 272_000 },
        { id: 'gpt-old', kind: 'chat', contextTokens: 8_000, maxOutputTokens: 4_000 },
        { id: 'gpt-image-2', kind: 'image' },
      ],
      windows: { page: 'https://developers.openai.com/api/docs/models', read: '2026-11-12' },
    },
    { ...STUDIO, models: [{ id: 'gemini-3.8-flash', kind: 'chat', contextTokens: 1_048_576, maxOutputTokens: 65_536 }], windows: { list: true } },
  ]);
  const [openai, google] = h.cards();
  const size = (card, id) => rowsOf(card).find((r) => r.textContent.startsWith(id)).find((n) => n.className === 'sub-model-ctx key-window');
  const mini = size(openai, 'gpt-5.4-mini');
  assert.equal(mini.textContent, '400k ctx · 128k out');
  assert.equal(mini.title, 'Context window 400,000 tokens\nAt most 272,000 tokens in\nAt most 128,000 tokens out\nFrom OpenAI’s model pages, read 12 Nov 2026. A turn through this key budgets 272,000 tokens.');
  // Under its input limit: where the long price starts (D541).
  assert.match(size(openai, 'gpt-6.1-sol').title, /A turn through this key budgets 272,000 tokens, where OpenAI’s long-prompt price starts\.$/);
  assert.match(size(openai, 'gpt-old').title, /A turn through this key budgets 128,000 tokens\.$/);
  assert.equal(size(openai, 'gpt-image-2'), null, 'nothing said where nothing is known');
  const flash = size(google, 'gemini-3.8-flash');
  assert.equal(flash.textContent, '1049k ctx · 65.5k out');
  assert.equal(flash.title, 'Context window 1,048,576 tokens\nAt most 65,536 tokens out\nFrom Google’s model list for this key.');
  const kindAt = rowsOf(openai)[0].children.findIndex((n) => n.className?.includes('key-kind'));
  assert.equal(rowsOf(openai)[0].children[kindAt + 1], mini, 'just after the kind');
});

test('a type filter beside the search shows one type, with each type\'s count, alone or with the search', () => {
  const h = lift();
  h.renderKeys([KEY]);
  let [card] = h.cards();
  const filters = card.find((n) => n.className === 'key-filters');
  assert.deepEqual(filters.children.map((n) => n.className), ['key-search', 'key-kind-filter'], 'beside the search');
  const pick = filters.children[1];
  assert.deepEqual(pick.children.map((o) => [o.value, o.textContent]), [
    ['', 'All types · 4'], ['chat', 'chat · 2'], ['embedding', 'embedding · 1'], ['image', 'image · 1'],
  ], 'most first, then by name; only types the key has');
  assert.equal(pick.value, '');
  pick.value = 'chat';
  pick.fire('change');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-5.5', 'gpt-5.4-mini']);
  assert.equal(card.find((n) => n.className === 'sub-subhead').textContent, '1 of 4 ticked — 1 for Chat · 2 match');
  const search = card.find((n) => n.className === 'key-search');
  search.value = 'mini';
  search.fire('input');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-5.4-mini'], 'both at once');
  search.value = '';
  search.fire('input');
  pick.value = 'image';
  pick.fire('change');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-image-2']);
  search.value = 'gpt';
  search.fire('input');
  assert.deepEqual(rowsOf(card).map((r) => r.children[1].textContent), ['gpt-image-2'], 'a word in three models, one of them this type');
  search.value = '';
  search.fire('input');

  // Kept through a redraw, as the search is; a type the key no longer lists falls back to all.
  h.renderKeys([KEY]);
  [card] = h.cards();
  assert.equal(card.find((n) => n.className === 'key-kind-filter').value, 'image');
  assert.equal(rowsOf(card).length, 1);
  h.keyKinds.set('openai-personal', 'video');
  h.renderKeys([KEY]);
  [card] = h.cards();
  assert.equal(card.find((n) => n.className === 'key-kind-filter').value, '');
  assert.equal(rowsOf(card).length, 4);
  assert.deepEqual(h.keyModelMatches(KEY.models, '', 'embedding').shown.map((m) => m.id), ['text-embedding-3-small']);
  assert.deepEqual(h.keyKindChoices([]), [['', 'All types · 0']]);
});

const ROUTER = {
  id: 'openrouter-main',
  label: 'Main',
  vendor: 'openrouter',
  hint: 'sk-or-v1-…wxyz',
  checkedAt: Date.now() - 60_000,
  status: 'ok',
  fast: false,
  prices: { page: 'https://openrouter.ai/models', read: new Date().toISOString().slice(0, 10), live: true },
  windows: { list: true, from: 'OpenRouter' },
  models: [
    { id: 'acme/chat-1', kind: 'chat', name: 'Acme: Chat 1', contextTokens: 128000, maxOutputTokens: 8192, price: { in: 2, cached: 0.2, cacheWrite: 2.5, out: 10, webSearch: 0.01 } },
    { id: 'acme/draw-1', kind: 'image', price: { in: 0, out: 0, pictureOut: 30, picture: true } },
    { id: 'acme/judge-1', kind: 'decisions', tickable: false, untickable: 'Its output is decisions: only a picture model or a text-only model can be ticked.', price: { in: 0, out: 0 } },
  ],
  selected: ['acme/chat-1'],
};

test('an OpenRouter card: every model searchable, only a picture or text-only model tickable, no Fast (D416)', () => {
  const h = lift();
  h.renderKeys([ROUTER]);
  const [card] = h.cards();
  const rows = rowsOf(card);
  const allRows = card.all((n) => String(n.className).startsWith('sub-model') && n.tag === 'label');
  assert.equal(allRows.length, 3, 'all three listed');
  const judge = allRows[2];
  assert.equal(judge.className, 'sub-model is-disabled');
  assert.equal(judge.children[0].disabled, true);
  assert.equal(judge.children[0].checked, false);
  assert.match(judge.title, /Its output is decisions/);
  assert.equal(rows[0].children[0].disabled, false);
  assert.equal(card.find((n) => n.className === 'key-fast'), null, 'OpenRouter has no Fast');
  assert.match(card.textContent, /Prices from OpenRouter’s model list, read .* · 3 of 3 models priced/);
  const secret = card.find((n) => n.tag === 'input' && n.type === 'password');
  assert.equal(secret.placeholder, 'a new sk-or-v1-… key');
});

test('an OpenRouter row says in, cached, cache write and out per 1M; a picture model its picture out (D416)', () => {
  const h = lift();
  assert.equal(h.keyPriceText(ROUTER.models[0].price), '$2.00 in · $0.20 cached · $2.50 cache write · $10.00 out per 1M tokens');
  assert.equal(h.keyPriceText(ROUTER.models[1].price), '$0.00 in · $0.00 out · $30.00 picture out per 1M tokens');
  const title = h.keyPriceTitle(ROUTER.models[0].price, ROUTER.prices);
  assert.match(title, /Standard: input \$2\.00, cached \$0\.20, output \$10\.00, cache write \$2\.50 per 1M tokens/);
  assert.match(title, /A web search \$0\.01/);
  assert.doesNotMatch(title, /No Fast price listed/, 'OpenRouter has no Fast to list');
  assert.match(title, /From https:\/\/openrouter\.ai\/models, read/);
});

test('a balloon is written as a sentence whatever it hangs on, not in a heading\'s capitals (D546)', async () => {
  // Seen in a headless Chrome: the key card's "2 of 4 ticked" heading is
  // uppercase, and its balloon came out in capitals.
  const { readFileSync: read } = await import('node:fs');
  const ui = read(new URL('../../extension/ui.css', import.meta.url), 'utf8');
  const rule = ui.slice(ui.indexOf('[aria-label][data-balloon-pos]::after {\n  white-space: normal;'));
  const body = rule.slice(0, rule.indexOf('}'));
  assert.match(body, /text-transform: none;/);
  assert.match(body, /letter-spacing: normal;/);
  assert.match(body, /font-weight: normal;/);
});
