import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D573: a ▲/▼ button at the top right of the conversation, across from the
 * zoom, hides and shows the rows above it — the bar, the workspace tabs, the
 * conversation and model rows and the chat tabs — in Chat only, and the
 * choice is kept.
 */

const read = (p) => readFileSync(new URL(`../../extension/sidepanel/${p}`, import.meta.url), 'utf8');
const panelJs = read('panel.js');
const panelHtml = read('index.html');
const panelCss = read('panel.css');
const slice = (name) => {
  const at = panelJs.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 3);
};

function lift({ stored = null } = {}) {
  const store = new Map(stored === null ? [] : [['aida.topHidden', stored]]);
  const attrs = {};
  const button = { textContent: '▲', title: '', setAttribute: (k, v) => { attrs[k] = v; }, attrs };
  const root = { dataset: {} };
  const scope = {
    document: { documentElement: root },
    el: (id) => (id === 'logTopToggle' ? button : null),
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
  };
  const from = panelJs.indexOf("const TOP_HIDDEN_KEY = 'aida.topHidden';");
  const state = panelJs.slice(from, panelJs.indexOf('\n})();\n', from) + 6);
  const api = new Function('scope', `with (scope) { ${state}\n${slice('paintTopHidden')}\n${slice('setTopHidden')}
    return { paintTopHidden, setTopHidden, get topHidden() { return topHidden; } }; }`)(scope);
  return { api, root, button, store };
}

test('the button is in the conversation\'s frame beside the zoom, top right, and says which way it goes', () => {
  const frame = panelHtml.slice(panelHtml.indexOf('<div class="log-frame">'), panelHtml.indexOf('<nav class="prompt-rail" id="promptRail"'));
  assert.ok(frame.indexOf('id="logTopToggle"') > frame.indexOf('id="logZoom"'), 'beside the zoom, in the frame they are pinned to');
  assert.match(frame, /<button type="button" class="log-top-toggle" id="logTopToggle" aria-pressed="false"\s+aria-label="Hide the top rows" title="Hide the top rows">▲<\/button>/);
  const rule = panelCss.slice(panelCss.indexOf('\n.log-top-toggle {'), panelCss.indexOf('}', panelCss.indexOf('\n.log-top-toggle {')));
  assert.match(rule, /position: absolute;/);
  assert.match(rule, /top: 6px;/);
  assert.match(rule, /right: 16px;/, 'on the right, clear of the scrollbar');
});

test('hidden, it is exactly the five rows above the conversation, and never Manage\'s tabs', () => {
  const at = panelCss.indexOf(':root[data-top-hidden="1"] header.bar,');
  assert.ok(at > 0);
  const rule = panelCss.slice(at, panelCss.indexOf('{', at));
  const selectors = rule.split(',').map((x) => x.trim().replace(':root[data-top-hidden="1"] ', ''));
  assert.deepEqual(selectors, ['header.bar', '.workspace-tabs', '#chatSessionRow', '#chatModelRow', '#chatPanel .chat-tabs']);
  assert.match(panelCss.slice(at, panelCss.indexOf("}", at) + 1), /\{ display: none; \}/);
  // Each is where the rule looks for it.
  for (const piece of ['<header class="bar">', '<nav class="workspace-tabs"', 'id="chatSessionRow"', 'id="chatModelRow"']) assert.ok(panelHtml.includes(piece), piece);
  const chat = panelHtml.slice(panelHtml.indexOf('id="chatPanel"'), panelHtml.indexOf('id="managePanel"'));
  assert.match(chat, /<nav class="chat-tabs" aria-label="Chat sections">/);
});

test('a click hides them and points down; again shows them and points up; the choice is kept', () => {
  const t = lift();
  assert.equal(t.api.topHidden, false, 'shown until you hide them');
  t.api.paintTopHidden('chat');
  assert.equal(t.root.dataset.topHidden, undefined);
  t.api.setTopHidden(true, 'chat');
  assert.equal(t.root.dataset.topHidden, '1');
  assert.deepEqual([t.button.textContent, t.button.title, t.button.attrs['aria-label'], t.button.attrs['aria-pressed']], ['▼', 'Show the top rows', 'Show the top rows', 'true']);
  assert.equal(t.store.get('aida.topHidden'), '1');
  t.api.setTopHidden(false, 'chat');
  assert.equal(t.root.dataset.topHidden, undefined);
  assert.deepEqual([t.button.textContent, t.button.title, t.button.attrs['aria-pressed']], ['▲', 'Hide the top rows', 'false']);
  assert.equal(t.store.get('aida.topHidden'), '0');
  // Kept across a reload.
  assert.equal(lift({ stored: '1' }).api.topHidden, true);
});

test('only in Chat: another view shows the rows, and Chat again hides them', () => {
  const t = lift({ stored: '1' });
  t.api.paintTopHidden('chat');
  assert.equal(t.root.dataset.topHidden, '1');
  t.api.paintTopHidden('manage');
  assert.equal(t.root.dataset.topHidden, undefined, 'Manage has its bar and tabs');
  assert.equal(t.button.textContent, '▼', 'the choice itself is unchanged');
  t.api.paintTopHidden('chat');
  assert.equal(t.root.dataset.topHidden, '1');
  // Every view change asks, once the view is set.
  const setView = panelJs.slice(panelJs.indexOf('async function setView('), panelJs.indexOf("el('relayPanel').hidden", panelJs.indexOf('async function setView(')));
  assert.match(setView, /activeView = view;\n\s+\/\/[^\n]*\n\s+paintTopHidden\(view\);/);
  assert.match(panelJs, /el\('logTopToggle'\)\?\.addEventListener\('click', \(\) => setTopHidden\(!topHidden, activeView\)\);/);
});
