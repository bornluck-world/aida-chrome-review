import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createHandlers } from '../../extension/lib/worker-handlers.js';
import { MSG } from '../../extension/lib/messages.js';
import { imageParamsTable, GEMINI_RATIOS, OPENAI_RATIOS } from '../src/chat/image-params.js';

/**
 * A chat's Settings tab and `generate_image` in its Tools tab (D385): the
 * panel's own functions, lifted and run (D139) over a small DOM.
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

class Node {
  constructor(tag) {
    Object.assign(this, { tag, className: '', type: '', checked: false, disabled: false, value: '', children: [], own: '', attrs: {}, dataset: {} });
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = String(v); }
  append(...kids) { this.children.push(...kids); }
  insertBefore(node, before) { this.children.splice(Math.max(0, this.children.indexOf(before)), 0, node); }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = v; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
}

const STUDIO = { provider: 'google-studio', label: 'Studio', type: 'gemini-key' };
const MEDIA = {
  image: { offered: true, setting: 'default', ...STUDIO, model: 'gemini-3.1-flash-image' },
  tts: null,
  choices: {
    image: [{ ...STUDIO, model: 'gemini-3.1-flash-image' }, { provider: 'openai-o', label: 'O', type: 'codex-key', model: 'gpt-image-2' }],
    speech: [{ ...STUDIO, model: 'gemini-3.8-flash-tts' }],
  },
  pack: { offered: true },
  imageParams: { family: 'gemini', params: imageParamsTable() },
};

// The providers behind PICKER, with the windows Settings → Compact says (D592).
// And the rungs its Effort offers (D596): a subscription's for all its
// models, a key's for each model.
const PROVIDERS = [
  { name: 'codex', type: 'codex', models: [{ id: 'gpt-5.6-sol', contextTokens: 400_000 }], options: { efforts: ['low', 'medium', 'high', 'xhigh'], effort: 'medium' } },
  { name: 'google-studio', type: 'gemini-key', models: [{ id: 'gemini-3.8-flash', contextTokens: 1_048_576 }], options: { byModel: { 'gemini-3.8-flash': { efforts: ['low', 'medium', 'high'], effort: 'high' } } } },
];

const PICKER = [
  { provider: 'codex', model: 'gpt-5.6-sol', label: 'subs · codex · gpt-5.6-sol' },
  { provider: 'google-studio', model: 'gemini-3.8-flash', label: 'key · Studio · gemini-3.8-flash' },
];

function lift({ session = { id: 's1', imageModel: null, ttsModel: null, fallback: null }, media = MEDIA, reply = { ok: true, data: {} }, bound = ['codex', 'gpt-5.6-sol'] } = {}) {
  const nodes = {
    settingsImage: new Node('select'), settingsTts: new Node('select'), settingsFallback: new Node('select'),
    settingsImageNote: new Node('div'), settingsImageParams: new Node('div'), settingsTtsNote: new Node('div'), settingsFallbackNote: new Node('div'),
    // Settings → Cache (D585).
    settingsCacheIds: new Node('div'),
    // Settings → Compact (D592).
    settingsCompact: new Node('select'), settingsCompactNote: new Node('div'),
    // Its Effort (D596).
    settingsCompactEffort: new Node('select'),
    // Fallback's Effort (D602).
    settingsFallbackEffort: new Node('select'),
    // Image's Effort (D656).
    settingsImageEffort: new Node('select'),
  };
  const sent = [];
  const scope = {
    document: { createElement: (tag) => new Node(tag) },
    el: (id) => nodes[id] ?? null,
    send: async (kind, payload) => {
      sent.push([kind, payload]);
      return kind === 'media' ? { ok: true, data: media } : (typeof reply === 'function' ? reply(kind, payload) : reply);
    },
    MSG: { SESSION_MEDIA: 'media', SESSION_PATCH: 'patch' },
    explainReply: (res) => res.error ?? 'failed',
    showError: (host, text) => { host.textContent = text; },
    overviewOpen: () => false,
    refreshSentBody: () => {},
    renderTools: () => {},
    skillCatalog: null,
    // The Chat picker's list, as `chatChoices` gives it from the providers.
    chatChoices: (providers) => (providers === PROVIDERS ? PICKER : []),
    providerCache: PROVIDERS,
    selectedProvider: bound[0],
    selectedModel: bound[1],
    providerShown: (name) => `shown:${name}`,
    // Renew's state (D585) is held by session-renew.test.js.
    syncRenew: () => {},
    SUB_TYPES: new Set(['codex', 'claude', 'antigravity']),
    Option: function Option(text, value) { return Object.assign(new Node('option'), { own: text, value }); },
  };
  const code = [
    'let session = __session;',
    'let chatMedia = null;',
    constLine('mediaKey'),
    constLine('choiceKey'),
    constLine('COMPACT_EFFORT_ORDER'),
    // The reasons a fallback's line names (D542), an object over several lines.
    panelJs.slice(panelJs.indexOf('const FALLBACK_WHY = {'), panelJs.indexOf('};', panelJs.indexOf('const FALLBACK_WHY = {')) + 2),
    ...['mediaOwner', 'pictureLine', 'pictureToolRow', 'packToolRow', 'renderImageParams', 'imageDefaultText', 'renderCacheIds', 'choiceWindow', 'compactSettingWords', 'renderCompactSetting', 'effortOptionsFor', 'lowestRung', 'renderCompactEffort', 'chooseCompactEffort', 'renderFallbackEffort', 'chooseFallbackEffort', 'renderImageEffort', 'chooseImageEffort', 'renderChatSettings', 'loadChatMedia', 'chooseChatMedia', 'markFallback'].map(source),
    'return { loadChatMedia, chooseChatMedia, chooseCompactEffort, chooseFallbackEffort, chooseImageEffort, pictureLine, pictureToolRow, packToolRow, renderChatSettings, markFallback, session: () => session, setSession: (s) => { session = s; } };',
  ].join('\n');
  const api = new Function('__session', ...Object.keys(scope), code)(session, ...Object.values(scope));
  return { ...api, nodes, sent };
}

const options = (select) => select.children.map((o) => [o.value, o.textContent]);

test('Settings lists Default, Off and the ticked image models; TTS lists None and the ticked speech models', async () => {
  const h = lift();
  await h.loadChatMedia();
  assert.deepEqual(h.sent[0], ['media', { id: 's1' }]);
  assert.deepEqual(options(h.nodes.settingsImage), [
    ['default', 'Default — the chat model’s own'],
    ['off', 'Off — no pictures in this chat'],
    ['google-studio::gemini-3.1-flash-image', 'gemini-3.1-flash-image · Google key Studio'],
    ['openai-o::gpt-image-2', 'gpt-image-2 · OpenAI key O'],
  ]);
  assert.equal(h.nodes.settingsImage.value, 'default');
  assert.equal(h.nodes.settingsImageNote.textContent, 'Offered — draws with gemini-3.1-flash-image through Google key Studio');
  assert.deepEqual(options(h.nodes.settingsTts), [['', 'None'], ['google-studio::gemini-3.8-flash-tts', 'gemini-3.8-flash-tts · Google key Studio']]);
  assert.equal(h.nodes.settingsTts.value, '');
  assert.equal(h.nodes.settingsTtsNote.textContent, 'Kept for reading replies aloud, which is not built yet.');
});

test('D411: Settings → Image shows both backends\' parameters, defaults and every value, the drawing one marked', async () => {
  const h = lift();
  await h.loadChatMedia();
  const host = h.nodes.settingsImageParams;
  const table = host.find((n) => n.tag === 'table');
  assert.ok(table, 'a table');
  const [head, ...rows] = table.children;
  assert.deepEqual(head.children.map((c) => c.textContent), [
    'Parameter', 'Gemini · draws hereAntigravity · Google key', 'CodexCodex sign-in · OpenAI key',
  ]);
  assert.deepEqual(head.children.map((c) => c.className), ['', 'is-drawing', '']);
  const row = (name) => rows.find((r) => r.dataset.param === name);
  const cell = (name, i) => row(name).children[i + 1];
  const values = (name, i) => cell(name, i).find((n) => n.className === 'image-params-values')?.textContent;
  assert.equal(values('resolution', 0), '512 · 1K · 2K · 4K');
  assert.equal(values('resolution', 1), '1K · 2K · 4K');
  assert.equal(values('aspect_ratio', 0), GEMINI_RATIOS.join(' · '), 'every ratio, none elided');
  assert.equal(values('aspect_ratio', 1), OPENAI_RATIOS.join(' · '));
  assert.equal(cell('resolution', 0).find((n) => n.className === 'image-params-default').textContent, 'Default: 1K');
  assert.equal(cell('aspect_ratio', 0).find((n) => n.className === 'image-params-default').textContent, 'Default: model’s choice');
  assert.match(cell('transparent_background', 0).textContent, /emulated/);
  assert.match(cell('transparent_background', 1).textContent, /native/);
  assert.equal(cell('quality', 0).textContent, '—', 'Gemini has no quality');
  assert.equal(values('quality', 1), 'low · medium · high · auto');
  assert.equal(cell('quality', 0).className, 'is-drawing');
  assert.equal(cell('quality', 1).className, '');

  const off = lift({ media: { ...MEDIA, imageParams: { family: null, params: imageParamsTable() } } });
  await off.loadChatMedia();
  const offTable = off.nodes.settingsImageParams.find((n) => n.tag === 'table');
  assert.deepEqual(offTable.children[0].children.map((c) => c.className), ['', '', ''], 'nothing marked when nothing draws');
  assert.match(off.nodes.settingsImageParams.textContent, /Nothing draws in this chat now/);

  const none = lift({ media: { ...MEDIA, imageParams: undefined } });
  await none.loadChatMedia();
  assert.equal(none.nodes.settingsImageParams.children.length, 0, 'an older agent sends none: nothing shown');
});

test('a choice is saved on the conversation as Default (null), "off", or a provider and model', async () => {
  const h = lift();
  await h.loadChatMedia();
  await h.chooseChatMedia('imageModel', 'openai-o::gpt-image-2');
  assert.deepEqual(h.sent.at(-2), ['patch', { id: 's1', imageModel: { provider: 'openai-o', model: 'gpt-image-2' } }]);
  assert.deepEqual(h.sent.at(-1), ['media', { id: 's1' }], 'and who draws is asked again');
  assert.deepEqual(h.session().imageModel, { provider: 'openai-o', model: 'gpt-image-2' });
  assert.equal(h.nodes.settingsImage.value, 'openai-o::gpt-image-2');
  await h.chooseChatMedia('imageModel', 'off');
  assert.deepEqual(h.sent.at(-2)[1], { id: 's1', imageModel: 'off' });
  await h.chooseChatMedia('imageModel', 'default');
  assert.deepEqual(h.sent.at(-2)[1], { id: 's1', imageModel: null });
  await h.chooseChatMedia('ttsModel', 'google-studio::gemini-3.8-flash-tts');
  assert.deepEqual(h.sent.at(-2)[1], { id: 's1', ttsModel: { provider: 'google-studio', model: 'gemini-3.8-flash-tts' } });
  await h.chooseChatMedia('ttsModel', '');
  assert.deepEqual(h.sent.at(-2)[1], { id: 's1', ttsModel: null });
  const before = h.sent.length;
  await h.chooseChatMedia('imageModel', 'gone::nothing');
  assert.equal(h.sent.length, before, 'a value not offered sends nothing');
});

test('a saved choice no longer ticked stays shown as that; a failed save is said', async () => {
  const h = lift({
    session: { id: 's1', imageModel: { provider: 'openai-o', model: 'gpt-image-1.5' }, ttsModel: { provider: 'openai-o', model: 'gpt-4o-mini-tts' } },
    media: { ...MEDIA, image: { offered: false, setting: 'model', provider: 'openai-o', label: 'O', model: 'gpt-image-1.5', reason: 'unticked' }, choices: { image: [], speech: [] } },
    reply: { ok: false, error: 'busy' },
  });
  await h.loadChatMedia();
  assert.deepEqual(options(h.nodes.settingsImage).at(-1), ['openai-o::gpt-image-1.5', 'gpt-image-1.5 · no longer ticked']);
  assert.equal(h.nodes.settingsImage.value, 'openai-o::gpt-image-1.5');
  assert.equal(h.nodes.settingsImageNote.textContent,
    'Not offered — gpt-image-1.5 is no longer ticked on O · Tick an image model on a key card in Model → Keys to choose it here.');
  assert.deepEqual(options(h.nodes.settingsTts).at(-1), ['openai-o::gpt-4o-mini-tts', 'gpt-4o-mini-tts · no longer ticked']);
  await h.chooseChatMedia('imageModel', 'off');
  assert.equal(h.nodes.settingsImageNote.textContent, 'Could not save: busy');
  assert.equal(h.session().imageModel.model, 'gpt-image-1.5', 'unchanged');
});

test('every reason a chat cannot draw is said, and how to change it', () => {
  const h = lift();
  const said = (image) => h.pictureLine(image);
  assert.equal(said({ offered: true, provider: 'codex', label: 'codex', type: 'codex', model: null }), 'Offered — draws with codex’s own picture model');
  assert.equal(said({ offered: false, reason: 'off' }), 'Not offered — off in this chat’s Settings');
  assert.equal(said({ offered: false, reason: 'no_model' }), 'Not offered — this chat has no model yet');
  assert.equal(said({ offered: false, reason: 'no_tools' }), 'Not offered — this chat’s model can’t call tools');
  assert.equal(said({ offered: false, reason: 'cannot_draw', provider: 'claude', label: 'Claude', type: 'claude' }), 'Not offered — Claude has no image model of its own; choose an API key’s image model above');
  assert.equal(said({ offered: false, reason: 'none_ticked', ...STUDIO }), 'Not offered — tick an image model on Google key Studio’s card in Model → Keys, or choose one in Settings');
  assert.equal(said({ offered: false, reason: 'gone', provider: 'openai-x', label: 'openai-x' }), 'Not offered — openai-x, chosen in Settings, is gone');
  assert.equal(said(null), '');
});

test('generate_image in Tools is a tick that cannot be clicked, saying whether it is offered and who draws', async () => {
  const h = lift();
  const before = h.pictureToolRow();
  assert.equal(before.find((n) => n.tag === 'input').disabled, true);
  assert.equal(before.find((n) => n.tag === 'input').checked, false);
  assert.match(before.textContent, /^generate_imageWhether this chat can draw, and with what, is set in its Settings\.$/);
  assert.equal(before.dataset.tool, undefined, 'never read as a ticked tool');
  await h.loadChatMedia();
  const row = h.pictureToolRow();
  assert.equal(row.find((n) => n.tag === 'input').checked, true);
  assert.equal(row.find((n) => n.className === 'section-item-note').textContent, 'Offered — draws with gemini-3.1-flash-image through Google key Studio');
  // Another conversation's answer is not shown as this one's.
  h.setSession({ id: 's2' });
  assert.equal(h.pictureToolRow().find((n) => n.tag === 'input').checked, false);
  // The tick list sent to the agent reads tool rows only.
  assert.match(source('chooseTools'), /#toolList \.section-item\[data-tool\]/);
});

test('pack_files in Tools is a tick that cannot be clicked: on wherever the chat can run commands, and says where downloads go (D390)', async () => {
  const h = lift();
  const before = h.packToolRow();
  const box = before.find((n) => n.tag === 'input');
  assert.equal(box.disabled, true);
  assert.equal(box.checked, false, 'nothing read yet');
  assert.equal(before.dataset.tool, undefined, 'never read as a ticked tool');
  assert.equal(before.dataset.info, 'pack_files');
  await h.loadChatMedia();
  const row = h.packToolRow();
  assert.equal(row.find((n) => n.tag === 'input').checked, true);
  assert.match(row.find((n) => n.className === 'section-item-note').textContent, /a single file as it is, anything more as a \.zip.*Manage → Files → Downloads/);

  const noTools = lift({ media: { ...MEDIA, pack: { offered: false, reason: 'no_tools' } } });
  await noTools.loadChatMedia();
  assert.equal(noTools.packToolRow().find((n) => n.tag === 'input').checked, false);
  assert.equal(noTools.packToolRow().find((n) => n.className === 'section-item-note').textContent, 'Not offered: this chat’s model cannot call tools.');
  const off = lift({ media: { ...MEDIA, pack: { offered: false, reason: 'off' } } });
  await off.loadChatMedia();
  assert.equal(off.packToolRow().find((n) => n.className === 'section-item-note').textContent, 'Not offered: running commands is off, and this reads files from the disk.');
  assert.match(panelJs, /host\.append\(pictureToolRow\(\)\);\n  host\.append\(packToolRow\(\)\);/, 'under generate_image in the Tools tab');
});

test('Settings is the last chat tab, its message has a handler, and a tick shows only real tools', () => {
  assert.ok(panelHtml.indexOf('id="chatTabSettings"') > panelHtml.indexOf('id="chatTabOverview"'));
  for (const id of ['chatSettingsPanel', 'settingsImage', 'settingsTts', 'settingsImageNote', 'settingsTtsNote']) {
    assert.ok(panelHtml.includes(`id="${id}"`), id);
  }
  assert.equal(typeof createHandlers()[MSG.SESSION_MEDIA], 'function');
  for (const kind of [MSG.DOWNLOADS, MSG.DOWNLOAD_PREVIEW, MSG.DOWNLOAD_LINK, MSG.DOWNLOAD_DELETE]) assert.equal(typeof createHandlers()[kind], 'function', kind);
  assert.match(source('setChatSection'), /if \(name === 'settings' \|\| name === 'tools'\) loadChatMedia\(\);/);
});

/* ---------- the text fallback ---------- */

test('Fallback lists None and every model the Chat picker offers, and says when it is used', async () => {
  const h = lift();
  await h.loadChatMedia();
  assert.deepEqual(options(h.nodes.settingsFallback), [
    ['', 'None'],
    ['codex::gpt-5.6-sol', 'subs · codex · gpt-5.6-sol'],
    ['google-studio::gemini-3.8-flash', 'key · Studio · gemini-3.8-flash'],
  ]);
  assert.equal(h.nodes.settingsFallback.value, '');
  assert.equal(h.nodes.settingsFallbackNote.textContent, 'Used when this chat’s model is rate-limited, overloaded, out of credit, refused, or has a server error: the rest of that turn runs on it, at once.');
  await h.chooseChatMedia('fallback', 'google-studio::gemini-3.8-flash');
  assert.deepEqual(h.sent.at(-2), ['patch', { id: 's1', fallback: { provider: 'google-studio', model: 'gemini-3.8-flash' } }]);
  assert.equal(h.nodes.settingsFallback.value, 'google-studio::gemini-3.8-flash');
  assert.equal(h.nodes.settingsFallbackNote.textContent, 'At this chat’s first rate limit, overload, spent credit, refusal or server error, the rest of that turn runs on it at its own effort (high). The next turn starts on the chat’s own model again.');
  await h.chooseChatMedia('fallback', '');
  assert.deepEqual(h.sent.at(-2)[1], { id: 's1', fallback: null });
});

test('a fallback that is the chat\'s own model, or no longer offered, says it is not used', async () => {
  const same = lift({ session: { id: 's1', fallback: { provider: 'codex', model: 'gpt-5.6-sol' } } });
  await same.loadChatMedia();
  assert.equal(same.nodes.settingsFallbackNote.textContent, 'The same as this chat’s model, so it is never used.');
  const gone = lift({ session: { id: 's1', fallback: { provider: 'openai-x', model: 'gpt-5.5' } }, reply: { ok: false, error: 'down' } });
  await gone.loadChatMedia();
  assert.deepEqual(options(gone.nodes.settingsFallback).at(-1), ['openai-x::gpt-5.5', 'gpt-5.5 · no longer offered']);
  assert.equal(gone.nodes.settingsFallbackNote.textContent, 'No longer offered in the Chat picker, so it is not used.');
  await gone.chooseChatMedia('fallback', '');
  assert.equal(gone.nodes.settingsFallbackNote.textContent, 'Could not save: down');
});

test('Settings → Fallback\'s Effort, beside the model: Default is the model\'s own, any rung it offers; saved as fallbackEffort (D602)', async () => {
  const at = panelHtml.indexOf('id="settingsFallback"');
  const row = panelHtml.slice(panelHtml.lastIndexOf('<div class="settings-compact-row">', at), panelHtml.indexOf('id="settingsFallbackNote"'));
  assert.ok(row.indexOf('id="settingsFallbackEffort"') > row.indexOf('id="settingsFallback"'), 'to the right of the model');
  // No word beside it: the two boxes side by side say enough (D603).
  assert.doesNotMatch(row, /<label/);
  assert.match(row, /id="settingsFallbackEffort"[^>]*aria-label="Fallback effort"/);

  // No fallback: greyed out, nothing to choose.
  const h = lift({ session: { id: 's1', imageModel: null, ttsModel: null, fallback: null, provider: 'codex', model: 'gpt-5.6-sol', effort: 'xhigh' } });
  await h.loadChatMedia();
  const effort = h.nodes.settingsFallbackEffort;
  assert.deepEqual(options(effort), [['', 'Default']]);
  assert.equal(effort.disabled, true);

  // A fallback: its rungs, Default its own — not this chat's xhigh.
  await h.chooseChatMedia('fallback', 'google-studio::gemini-3.8-flash');
  assert.deepEqual(options(effort), [['', "Default — the model's own (high)"], ['low', 'low'], ['medium', 'medium'], ['high', 'high']]);
  assert.equal(effort.disabled, false);
  assert.equal(effort.value, '');

  // A rung: saved, and said.
  await h.chooseFallbackEffort('low');
  assert.deepEqual(h.sent.at(-2), ['patch', { id: 's1', fallbackEffort: 'low' }]);
  assert.equal(effort.value, 'low');
  assert.match(h.nodes.settingsFallbackNote.textContent, /the rest of that turn runs on it at low effort\./);

  // A rung the model does not offer: shown as such, and its own is said.
  h.setSession({ ...h.session(), fallbackEffort: 'max' });
  h.renderChatSettings();
  assert.deepEqual(options(effort)[1], ['max', 'max (not offered)']);
  assert.match(h.nodes.settingsFallbackNote.textContent, /runs on it at its own effort \(high\)\./);

  // Another fallback model starts the rung over.
  await h.chooseChatMedia('fallback', 'codex::gpt-5.6-sol');
  assert.equal(h.session().fallbackEffort, null);

  // Back to Default; a failed save is said.
  await h.chooseChatMedia('fallback', 'google-studio::gemini-3.8-flash');
  await h.chooseFallbackEffort('');
  assert.deepEqual(h.sent.at(-2), ['patch', { id: 's1', fallbackEffort: null }]);
  const down = lift({ session: { id: 's1', fallback: { provider: 'google-studio', model: 'gemini-3.8-flash' } }, reply: { ok: false, error: 'down' } });
  await down.chooseFallbackEffort('high');
  assert.equal(down.nodes.settingsFallbackNote.textContent, 'Could not save: down');

  // The same as the chat's model, or a model with no rungs: greyed out.
  const same = lift({ session: { id: 's1', fallback: { provider: 'codex', model: 'gpt-5.6-sol' } } });
  await same.loadChatMedia();
  assert.equal(same.nodes.settingsFallbackEffort.disabled, true);
  PROVIDERS[1].options.byModel['gemini-3.8-flash'].efforts = [];
  try {
    const bare = lift({ session: { id: 's1', fallback: { provider: 'google-studio', model: 'gemini-3.8-flash' } } });
    await bare.loadChatMedia();
    assert.deepEqual(options(bare.nodes.settingsFallbackEffort), [['', 'none']]);
    assert.equal(bare.nodes.settingsFallbackEffort.disabled, true);
    assert.match(bare.nodes.settingsFallbackNote.textContent, /runs on it\. The next turn/);
  } finally {
    PROVIDERS[1].options.byModel['gemini-3.8-flash'].efforts = ['low', 'medium', 'high'];
  }
});

test('a panel told the turn moved draws the rung the fallback runs at (D602)', () => {
  const at = panelJs.indexOf("case 'fallback':");
  const body = panelJs.slice(at, panelJs.indexOf('break;', at));
  assert.match(body, /turnEffort = event\.effort \?\? null;/);
  // And a settings refresh from another device keeps both Effort choices.
  assert.match(panelJs, /fallbackEffort: next\.fallbackEffort \?\? null,/);
  assert.match(panelJs, /compactEffort: next\.compactEffort \?\? null,/);
});

test('a reply the fallback answered says so over its words, once, and names what it moved from on hover', () => {
  const h = lift();
  const wrap = new Node('div');
  const bubble = new Node('div');
  wrap.append(new Node('div'), bubble);
  const t = { wrap, bubble };
  h.markFallback(t, { from: { provider: 'openai-o', model: 'gpt-5.5' }, reason: 'rate_limited' });
  h.markFallback(t, { from: { provider: 'openai-o', model: 'gpt-5.5' }, reason: 'rate_limited' });
  const lines = wrap.children.filter((n) => n.className === 'turn-fallback');
  assert.equal(lines.length, 1);
  assert.equal(wrap.children.indexOf(lines[0]), 1, 'above the words');
  assert.equal(lines[0].textContent, 'Answered by the fallback · gpt-5.5 was rate-limited');
  assert.match(lines[0].title, /^shown:openai-o · gpt-5\.5 was rate-limited/);
  // Overloaded past its retries says that instead (D457).
  const busy = { wrap: new Node('div'), bubble: new Node('div') };
  h.markFallback(busy, { from: { provider: 'openai-o', model: 'gpt-5.5' }, reason: 'overloaded' });
  assert.equal(busy.wrap.children[0].textContent, 'Answered by the fallback · gpt-5.5 was overloaded');
  h.markFallback({ wrap: new Node('div'), bubble: new Node('div') }, null);
  // The event, the snapshot, the saved record and a reopened transcript all carry it.
  assert.match(panelJs, /case 'fallback':[\s\S]{0,400}markFallback\(first, turnFallback\)/);
  assert.match(panelJs, /if \(snap\.fallback\?\.from\) turnFallback = snap\.fallback;/);
  assert.match(panelJs, /\.\.\.\(turnFallback \? \{ fallback: turnFallback \} : \{\}\),/);
  assert.match(panelJs, /\.\.\.\(m\.fallback\?\.from \? \{ fallback: m\.fallback \} : \{\}\),/);
  assert.match(panelJs, /if \(m\.role === 'assistant' && m\.fallback\?\.from\) markFallback\(t, m\.fallback\);/);
  assert.ok(panelHtml.includes('id="settingsFallback"'));
});

const CLAUDE_CHAT = { provider: 'claude', label: 'Claude', type: 'claude', draws: false };

test('a Claude chat: Default says it draws nothing, and only the API keys\' image models are offered (D415)', async () => {
  const h = lift({
    bound: ['claude', 'opus'],
    media: { ...MEDIA, chat: CLAUDE_CHAT, image: { offered: false, setting: 'default', provider: 'claude', label: 'Claude', type: 'claude', reason: 'cannot_draw' }, imageParams: { family: null, params: imageParamsTable() } },
  });
  await h.loadChatMedia();
  assert.deepEqual(options(h.nodes.settingsImage), [
    ['default', 'Default — none: Claude has no image model of its own'],
    ['off', 'Off — no pictures in this chat'],
    ['google-studio::gemini-3.1-flash-image', 'gemini-3.1-flash-image · Google key Studio'],
    ['openai-o::gpt-image-2', 'gpt-image-2 · OpenAI key O'],
  ]);
  assert.equal(h.nodes.settingsImageNote.textContent, 'Not offered — Claude has no image model of its own; choose an API key’s image model above');
});

test('a Claude chat with no image model ticked on any key is told where they come from (D415)', async () => {
  const h = lift({
    media: { ...MEDIA, chat: CLAUDE_CHAT, choices: { image: [], speech: [] }, image: { offered: false, setting: 'default', provider: 'claude', label: 'Claude', type: 'claude', reason: 'cannot_draw' } },
  });
  await h.loadChatMedia();
  assert.deepEqual(options(h.nodes.settingsImage).map(([v]) => v), ['default', 'off']);
  assert.match(h.nodes.settingsImageNote.textContent, / · Claude draws only with an API key’s image model: tick one on a key card in Model → Keys to choose it here\.$/);
});

test('a Claude chat with an API key\'s image model chosen draws with it, and that family is marked (D415)', async () => {
  const h = lift({
    session: { id: 's1', imageModel: { provider: 'openai-o', model: 'gpt-image-2' }, ttsModel: null, fallback: null },
    media: {
      ...MEDIA, chat: CLAUDE_CHAT,
      image: { offered: true, setting: 'model', provider: 'openai-o', label: 'O', type: 'codex-key', model: 'gpt-image-2' },
      imageParams: { family: 'openai', params: imageParamsTable() },
    },
  });
  await h.loadChatMedia();
  assert.equal(h.nodes.settingsImage.value, 'openai-o::gpt-image-2');
  assert.equal(options(h.nodes.settingsImage)[0][1], 'Default — none: Claude has no image model of its own');
  assert.equal(h.nodes.settingsImageNote.textContent, 'Offered — draws with gpt-image-2 through OpenAI key O');
  const head = h.nodes.settingsImageParams.find((n) => n.tag === 'table').children[0];
  assert.deepEqual(head.children.map((c) => c.className), ['', '', 'is-drawing']);
});

test('a model that draws, or an agent too old to say, keeps "the chat model’s own" (D415)', async () => {
  for (const chat of [{ provider: 'codex', label: 'Codex', type: 'codex', draws: true }, undefined, null]) {
    const h = lift({ media: { ...MEDIA, chat } });
    await h.loadChatMedia();
    assert.equal(options(h.nodes.settingsImage)[0][1], 'Default — the chat model’s own', String(chat?.type ?? chat));
  }
});

test('Settings → Image gains an OpenRouter column, marked with the model that draws when one does (D416)', async () => {
  const spec = { ratios: ['1:1', '16:9'], resolutions: ['1K', '2K'], qualities: [], formats: ['png'], compression: null, transparent: 'native', maxReferences: 4 };
  const h = lift({
    media: {
      ...MEDIA,
      image: { offered: true, setting: 'default', provider: 'openrouter-main', label: 'Main', type: 'openrouter-key', model: 'acme/draw-1' },
      imageParams: { family: 'openrouter', model: 'acme/draw-1', params: imageParamsTable(spec) },
    },
  });
  await h.loadChatMedia();
  const table = h.nodes.settingsImageParams.find((n) => n.tag === 'table');
  const [head, ...rows] = table.children;
  assert.deepEqual(head.children.map((c) => c.textContent), [
    'Parameter', 'GeminiAntigravity · Google key', 'CodexCodex sign-in · OpenAI key', 'OpenRouter · draws hereOpenRouter key · acme/draw-1',
  ]);
  assert.deepEqual(head.children.map((c) => c.className), ['', '', '', 'is-drawing']);
  const cell = (name) => rows.find((r) => r.dataset.param === name).children[3];
  assert.equal(cell('aspect_ratio').find((n) => n.className === 'image-params-values').textContent, '1:1 · 16:9');
  assert.equal(cell('quality').textContent, '—', 'this model takes none');
  assert.match(cell('transparent_background').textContent, /native/);
  assert.equal(h.nodes.settingsImageNote.textContent, 'Offered — draws with acme/draw-1 through OpenRouter key Main');
});

test('the Image table\'s parameter names fit their column whole at the panel\'s 360px (D547)', async () => {
  // Seen in a headless Chrome: at 24%, "Compression" broke as "Compressio" / "n".
  const { readFileSync: read } = await import('node:fs');
  const css = read(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.image-params-table tr > th:first-child \{ width: 27%; font-weight: 600; \}/);
});

test('Settings → Compact: Default names this chat\'s own model; a choice says what it writes and its window; saved as compactModel (D592)', async () => {
  const h = lift();
  await h.loadChatMedia();
  assert.deepEqual(options(h.nodes.settingsCompact), [
    ['', "Default — this conversation's own model (subs · codex · gpt-5.6-sol)"],
    ['codex::gpt-5.6-sol', 'subs · codex · gpt-5.6-sol'],
    ['google-studio::gemini-3.8-flash', 'key · Studio · gemini-3.8-flash'],
  ]);
  assert.equal(h.nodes.settingsCompact.value, '');
  assert.equal(h.nodes.settingsCompactNote.textContent, "The summary is written by this chat's own model, subs · codex · gpt-5.6-sol, at this chat's effort (medium). Choose another model or effort to write it instead.");

  await h.chooseChatMedia('compactModel', 'google-studio::gemini-3.8-flash');
  assert.deepEqual(h.sent.find(([kind]) => kind === 'patch'), ['patch', { id: 's1', compactModel: { provider: 'google-studio', model: 'gemini-3.8-flash' } }]);
  assert.equal(h.nodes.settingsCompact.value, 'google-studio::gemini-3.8-flash');
  assert.equal(h.nodes.settingsCompactNote.textContent, "Every compaction of this chat is written by gemini-3.8-flash at its lowest effort (low): Compact, the one at 70%, and compacting to fit a smaller model. Its 1,048,576-token window sets the part size, so fewer parts than gpt-5.6-sol's 400,000.");

  await h.chooseChatMedia('compactModel', 'codex::gpt-5.6-sol');
  assert.equal(h.nodes.settingsCompactNote.textContent, "The same as this chat's model, written at its lowest effort (low).");

  // No longer offered: kept in the list, said, and not used.
  h.setSession({ ...h.session(), compactModel: { provider: 'gone', model: 'old-1' } });
  h.renderChatSettings();
  assert.deepEqual(options(h.nodes.settingsCompact).at(-1), ['gone::old-1', 'old-1 · no longer offered']);
  assert.equal(h.nodes.settingsCompact.value, 'gone::old-1');
  assert.equal(h.nodes.settingsCompactNote.textContent, "No longer offered in the Chat picker, so it is not used: this chat's own model writes the summary.");

  await h.chooseChatMedia('compactModel', '');
  assert.deepEqual(h.sent.filter(([kind]) => kind === 'patch').at(-1), ['patch', { id: 's1', compactModel: null }]);
});

test('Settings → Compact\'s Effort, beside the model: this chat\'s effort on Default, a chosen model\'s lowest, any rung; saved as compactEffort (D596)', async () => {
  const row = panelHtml.slice(panelHtml.indexOf('<div class="settings-compact-row">'), panelHtml.indexOf('id="settingsCompactNote"'));
  assert.ok(row.indexOf('id="settingsCompactEffort"') > row.indexOf('id="settingsCompact"'), 'to the right of the model');
  // No word beside it: the two boxes side by side say enough (D603).
  assert.doesNotMatch(row, /<label/);
  assert.match(row, /id="settingsCompactEffort"[^>]*aria-label="Compact effort"/);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.settings-compact-row \{ display: flex;/, 'one line');

  // Default model: this chat's effort, the one it chose on its model.
  const h = lift({ session: { id: 's1', imageModel: null, ttsModel: null, fallback: null, provider: 'codex', model: 'gpt-5.6-sol', effort: 'high' } });
  await h.loadChatMedia();
  const effort = h.nodes.settingsCompactEffort;
  assert.deepEqual(options(effort), [['', "Default — this chat's effort (high)"], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh']]);
  assert.equal(effort.value, '');
  assert.equal(effort.disabled, false);
  assert.match(h.nodes.settingsCompactNote.textContent, /gpt-5\.6-sol, at this chat's effort \(high\)\./);

  // A rung: saved, and said.
  await h.chooseCompactEffort('xhigh');
  assert.deepEqual(h.sent.at(-1), ['patch', { id: 's1', compactEffort: 'xhigh' }]);
  assert.equal(effort.value, 'xhigh');
  assert.match(h.nodes.settingsCompactNote.textContent, /gpt-5\.6-sol, at xhigh effort\./);

  // Another model: its rungs, Default its lowest, and the rung starts over.
  await h.chooseChatMedia('compactModel', 'google-studio::gemini-3.8-flash');
  assert.equal(h.session().compactEffort, null);
  assert.deepEqual(options(effort), [['', 'Default — lowest (low)'], ['low', 'low'], ['medium', 'medium'], ['high', 'high']]);
  assert.match(h.nodes.settingsCompactNote.textContent, /written by gemini-3\.8-flash at its lowest effort \(low\):/);
  await h.chooseCompactEffort('high');
  assert.match(h.nodes.settingsCompactNote.textContent, /written by gemini-3\.8-flash at high effort:/);

  // A rung the model does not offer: shown as such, and the note says its Default.
  h.setSession({ ...h.session(), compactEffort: 'max' });
  h.renderChatSettings();
  assert.deepEqual(options(effort)[1], ['max', 'max (not offered)']);
  assert.match(h.nodes.settingsCompactNote.textContent, /at its lowest effort \(low\):/);

  // Back to Default for the rung.
  await h.chooseCompactEffort('');
  assert.deepEqual(h.sent.at(-1), ['patch', { id: 's1', compactEffort: null }]);

  // A model with no rungs: none, greyed out, and nothing said of effort.
  const bare = lift({ bound: ['codex', 'gpt-5.6-sol'] });
  bare.nodes.settingsCompactEffort.disabled = false;
  PROVIDERS[0].options.efforts = [];
  try {
    await bare.loadChatMedia();
    assert.deepEqual(options(bare.nodes.settingsCompactEffort), [['', 'none']]);
    assert.equal(bare.nodes.settingsCompactEffort.disabled, true);
    assert.equal(bare.nodes.settingsCompactNote.textContent, "The summary is written by this chat's own model, subs · codex · gpt-5.6-sol. Choose another model or effort to write it instead.");
  } finally {
    PROVIDERS[0].options.efforts = ['low', 'medium', 'high', 'xhigh'];
  }
});

test('Settings has a Refresh: the conversation, then the models and their rungs, then the media answer, from the agent (D603)', async () => {
  const head = panelHtml.slice(panelHtml.indexOf('id="chatSettingsPanel"'), panelHtml.indexOf('<p class="section-note">', panelHtml.indexOf('id="chatSettingsPanel"')));
  assert.match(head, /<button type="button" class="linky sent-refresh settings-refresh" id="settingsRefresh"[^>]*>Refresh<\/button>/);
  assert.match(panelJs, /el\('settingsRefresh'\)\?\.addEventListener\('click', refreshChatSettings\);/);
  // The session refresh hands its answer back, so a failure can be said.
  const again = source('refreshSessionSettings');
  assert.match(again, /if \(!res\.ok \|\| session\?\.id !== id\) return res;/);
  assert.match(again, /return res;\n  \} finally/);

  const run = (answer) => {
    const calls = [];
    const button = new Node('button');
    button.textContent = 'Refresh';
    const scope = {
      el: (id) => (id === 'settingsRefresh' ? button : null),
      refreshSessionSettings: async () => { calls.push(['session', button.textContent, button.disabled]); return answer; },
      loadProviders: async () => { calls.push(['providers']); },
      loadChatMedia: async () => { calls.push(['media']); },
      notice: (text) => calls.push(['notice', text]),
      explainReply: (res) => res.error,
    };
    const fn = new Function(...Object.keys(scope), `${source('refreshChatSettings')}\nreturn refreshChatSettings;`)(...Object.values(scope));
    return { fn, calls, button };
  };

  const ok = run({ ok: true });
  await ok.fn();
  assert.deepEqual(ok.calls, [['session', 'Refreshing…', true], ['providers'], ['media']]);
  assert.equal(ok.button.textContent, 'Refresh');
  assert.equal(ok.button.disabled, false);

  const down = run({ ok: false, error: 'agent away' });
  await down.fn();
  assert.deepEqual(down.calls.map((c) => c[0]), ['session', 'notice', 'providers', 'media']);
  assert.equal(down.calls[1][1], 'Could not read this conversation again: agent away');

  // Pressed while it runs: once.
  const busy = run({ ok: true });
  busy.button.disabled = true;
  await busy.fn();
  assert.deepEqual(busy.calls, []);
});

test('D656: Settings → Image\'s Effort, beside the model: Default first, the levels the drawing model takes; greyed out where none; saved as imageEffort', async () => {
  const levels = { values: ['minimal', 'medium', 'high'], sent: 'thinkingLevel', chosen: null, default: 'Google’s own' };
  const h = lift({ media: { ...MEDIA, imageEffort: levels }, reply: { ok: true, data: { imageEffort: 'high' } } });
  await h.loadChatMedia();
  const box = h.nodes.settingsImageEffort;
  assert.deepEqual(box.children.map((o) => [o.value, o.own]), [['', 'Default — Google’s own'], ['minimal', 'minimal'], ['medium', 'medium'], ['high', 'high']]);
  assert.equal(box.disabled, false);
  assert.match(box.title, /thinkingLevel/);
  await h.chooseImageEffort('high');
  assert.deepEqual(h.sent.find(([k]) => k === 'patch'), ['patch', { id: 's1', imageEffort: 'high' }]);
  assert.equal(h.session().imageEffort, 'high');
  assert.equal(box.value, 'high');
  assert.match(h.nodes.settingsImageNote.textContent, /Pictures at high effort\./);

  // Another image model starts it over, as the agent does.
  await h.chooseChatMedia('imageModel', 'default');
  assert.equal(h.session().imageEffort, null);

  const none = lift({ media: { ...MEDIA, imageEffort: { values: [], chosen: null, why: 'Only Nano Banana 3 through a Google key and gpt-image-2.6 Sunburst and Flare through an OpenAI key take an effort.' } } });
  await none.loadChatMedia();
  assert.deepEqual([none.nodes.settingsImageEffort.disabled, none.nodes.settingsImageEffort.children.map((o) => o.own)], [true, ['Default']]);
  assert.match(none.nodes.settingsImageEffort.title, /Only Nano Banana 3/);
  assert.match(panelHtml, /<select id="settingsImage" class="device-select settings-select"><\/select>\s*<select id="settingsImageEffort"/);
});
