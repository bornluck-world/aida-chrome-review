import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * The panel's Manage tab, lifted out of panel.js and run (D139) against a
 * small stand-in for the DOM: the Chat List, the Scheduler List's two views,
 * and what a row's controls send.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

function makeDocument() {
  const doc = { activeElement: null };
  const has = (n, c) => n.className.split(' ').includes(c);
  function node(tag) {
    const n = {
      tag, className: '', textContent: '', title: '', type: '', checked: false, disabled: false, hidden: false,
      dataset: {}, children: [], attrs: {}, handlers: {},
      classList: {
        add(c) { if (!has(n, c)) n.className = [n.className, c].filter(Boolean).join(' '); },
        remove(c) { n.className = n.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => has(n, c),
        toggle(c, on) { if (on) n.classList.add(c); else n.classList.remove(c); },
      },
      append(...kids) { n.children.push(...kids); },
      replaceChildren(...kids) { n.children = [...kids]; n.textContent = ''; },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      getAttribute: (k) => n.attrs[k] ?? null,
      addEventListener(type, fn) { n.handlers[type] = fn; },
      focus() { doc.activeElement = n; },
      /** `.a` only, anywhere below. */
      querySelector(sel) {
        const want = sel.slice(1);
        const walk = (k) => (has(k, want) ? k : k.children.map(walk).find(Boolean) ?? null);
        return n.children.map(walk).find(Boolean) ?? null;
      },
    };
    return n;
  }
  doc.createElement = node;
  return doc;
}

const LIFTED = [
  'countdownClock', 'compactDueOf', 'idleCountdownText', 'idleCountdownSpan', 'tickIdleCountdowns',
  'firedLabel', 'taskOrderKey', 'readTaskOrder', 'orderedTasks', 'manageMatches', 'manageChatFields', 'manageModelKey', 'manageModelLabel', 'renderManageModels', 'setManageModelsShown', 'manageTaskFields', 'manageShown', 'manageTaskNumbers', 'lastChatAt', 'manageChatOrder', 'manageQueue', 'manageByChat', 'manageGrouped', 'manageGroupHead', 'manageCount', 'manageChip', 'manageCompactTitle', 'manageSpentLine', 'manageChatRow', 'manageTaskRow',
  'modelTitle', 'providerShown', 'chosenText', 'hoverTitle', 'heldModelCell', 'holdWhileUsed',
  'effortOptionsFor', 'cacheHourOffered', 'manageModelPick', 'saveManageModel', 'compactFromManage',
  'renderManage', 'loadManage', 'refreshManageSoon', 'setManageTaskView', 'openFromManage', 'setManageTaskOn', 'runManageTask',
  'askDeleteSession', 'closeDeleteConfirm', 'confirmDeleteSession',
  'formatBytes', 'manageFileFields', 'uploadPreviewType', 'previewBlob', 'previewCarries', 'previewManageFile', 'downloadManageFile', 'loadManageFiles', 'manageFileRow', 'renderManageFiles', 'clearManageSearch', 'setManageSection', 'refreshManageList',
  'loadManageFileView', 'setManageFileView', 'loadManageDownloads', 'manageDownloadFields', 'downloadPack', 'packWords', 'downloadPreviewable', 'manageDownloadRow', 'renderManageDownloads', 'showPackInFiles',
  'packCard', 'packProgressLine', 'byteWords',
];
/** A `const` spanning lines, up to its closing `};`. */
const constBlock = (name) => {
  const at = panelJs.indexOf(`const ${name} = {`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n};\n', at) + 3);
};

/** What the Models tab reads: one subscription with rungs and the hour-long cache, one API model with neither. */
const PROVIDERS = [
  { name: 'claude', type: 'claude', model: 'opus', models: ['opus', 'haiku'], options: { efforts: ['low', 'high'], effort: 'high', cacheTtls: ['5m', '1h'], cacheTtlModels: ['opus'] } },
  { name: 'api', type: 'openai-compat', model: 'plain', models: ['plain'] },
];

function tab({ data = { sessions: [], tasks: [] }, uploads = { files: [], totalBytes: 0 }, downloads = { files: [], totalBytes: 0 }, replies = {}, open = 'c-a', storage = new Map(), providers = PROVIDERS } = {}) {
  const document = makeDocument();
  // An anchor's click is a download; recorded rather than followed.
  const make = document.createElement;
  document.createElement = (tag) => {
    const n = make(tag);
    if (tag === 'a') n.click = () => context.clicked.push({ href: n.href, target: n.target, download: n.download });
    return n;
  };
  const ids = {};
  for (const id of [
    'manageChatList', 'manageChatCount', 'manageTaskList', 'manageTaskCount', 'manageTaskCaption', 'manageTaskNote', 'manageChatNote',
    'manageViewQueue', 'manageViewByChat', 'sessionDeleteConfirm', 'sessionDeleteWhat', 'sessionDeleteDetail', 'sessionDeleteCancel',
    'manageFileList', 'manageFileCount', 'manageFileNote',
    'manageFileTitle', 'manageFileCaption', 'manageFilesUploads', 'manageFilesDownloads', 'manageFileSearch',
    'manageTabChats', 'manageTabTasks', 'manageTabFiles', 'manageChatsPanel', 'manageTasksPanel', 'manageFilesPanel',
    'manageChatSearch', 'manageTaskSearch', 'manageChatModels', 'manageChatModelsLabel', 'manageChatModelList',
  ]) ids[id] = document.createElement('div');
  ids.sessionDeleteConfirm.hidden = true;
  const sent = [];
  const steps = [];
  const timers = [];
  const context = {
    document,
    el: (id) => ids[id] ?? null,
    MSG: {
      MANAGE: 'manage', SESSION_PATCH: 'sessionPatch', SESSION_COMPACT: 'sessionCompact', CHAT_COMPACT_STOP: 'compactStop', SCHEDULER_PATCH: 'patch', SCHEDULER_SEND_NOW: 'now', SESSION_DELETE: 'delete',
      UPLOADS: 'uploads', UPLOAD_PREVIEW: 'uploadPreview', UPLOAD_LINK: 'uploadLink', UPLOAD_DELETE: 'uploadDelete',
      DOWNLOADS: 'downloads', DOWNLOAD_PREVIEW: 'downloadPreview', DOWNLOAD_LINK: 'downloadLink', DOWNLOAD_DELETE: 'downloadDelete',
    },
    send: async (type, body) => {
      sent.push({ type, body });
      if (type === 'manage') return { ok: true, data: context.__data };
      if (type === 'uploads' && !replies.uploads) return { ok: true, data: context.__uploads };
      if (type === 'downloads' && !replies.downloads) return { ok: true, data: context.__downloads };
      const reply = replies[type];
      return typeof reply === 'function' ? reply(body) : (reply ?? { ok: true, data: {} });
    },
    explainReply: (res) => res.detail ?? res.error ?? 'failed',
    showError: (host, text, { toggleHidden = false } = {}) => {
      host.textContent = text ?? '';
      host.classList.toggle('has-error', Boolean(text));
      if (toggleHidden) host.hidden = !text;
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    setView: async (view) => { steps.push(['view', view]); context.__view = view; },
    openSession: async (id) => { steps.push(['open', id]); context.__session = { id }; },
    setChatSection: (name) => steps.push(['section', name]),
    deleteCurrentSession: async () => steps.push(['deleteCurrent']),
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    __data: data,
    __uploads: uploads,
    __downloads: downloads,
    __view: 'manage',
    notices: [],
    opened: [],
    clicked: [],
    copied: [],
    notice: (text) => context.notices.push(text),
    openBlob: (blob) => context.opened.push(blob),
    blobFromBase64: (data, type) => ({ data, type }),
    RASTER_TYPES: new Set(['image/png', 'image/jpeg']),
    flash: (button, text) => { button.textContent = text; },
    copyText: async (text) => { context.copied.push(text); return true; },
    __session: { id: open, title: 'A' },
    // The Chat tab's model list and its compaction, stood in for.
    providerCache: providers,
    SUB_TYPES: new Set(['claude', 'codex', 'antigravity']),
    chatChoices: (list) => list.flatMap((p) => p.models.map((m) => ({ provider: p.name, model: m, label: `${p.name} · ${m}` }))),
    // Its own cases are in chat-model-binding.test.js (D496).
    unofferedNote: () => ' — unavailable',
    choiceKey: (c) => `${c.provider}::${c.model}`,
    displayChoiceLabel: (key) => key.replace('::', ' · '),
    Option: function Option(text, value) { return Object.assign(document.createElement('option'), { textContent: text, value }); },
    newId: (kind) => `${kind}-1`,
    Date, Number, String, Map, Object, Array, Boolean, JSON,
  };
  const script = `
    let manageData = { sessions: [], tasks: [] };
    let manageTaskView = 'queue';
    let manageLoading = null;
    let manageAgain = false;
    let manageTimer = null;
    const MANAGE_POLL_MS = 30000;
    let manageSearch = { chats: '', tasks: '', files: '' };
    let manageHiddenModels = new Set();
    let manageSection = 'chats';
    let manageFiles = { files: [], totalBytes: 0 };
    let manageFileView = 'uploads';
    let manageDownloads = { files: [], totalBytes: 0 };
    ${constBlock('FILE_VIEW_WORDS')}
    ${panelJs.match(/^const MANAGE_SEARCH_BOXES = .*$/m)[0]}
    let manageHeldCell = null;
    const compactDue = new WeakMap();
    const IDLE_COUNTDOWN_TITLE = 'idle title';
    let idleCountdownTimer = null;
    let manageRedrawWaiting = false;
    let sessionList = [{ id: 'c-a' }, { id: 'c-b' }];
    let messages = [];
    let turnInFlight = false;
    let deleteTarget = null;
    Object.defineProperty(globalThis, 'activeView', { get: () => __view });
    Object.defineProperty(globalThis, 'session', { get: () => __session, set: (v) => { __session = v; } });
    ${LIFTED.map(source).join('\n')}
    ({
      ${LIFTED.join(', ')},
      get data() { return manageData; },
      set view(v) { manageTaskView = v; },
      set search(v) { manageSearch = v; },
      get section() { return manageSection; },
      get files() { return manageFiles; },
      get fileView() { return manageFileView; },
      get search() { return manageSearch; },
      get hiddenModels() { return manageHiddenModels; },
      get sessionList() { return sessionList; },
      get deleteTarget() { return deleteTarget; },
    })`;
  const api = runInNewContext(script, context);
  return {
    api, ids, sent, steps, timers, context,
    chats: () => ids.manageChatList.children,
    tasks: () => ids.manageTaskList.children.filter((c) => c.className === 'manage-task' || c.className.startsWith('manage-task ')),
    groups: () => ids.manageTaskList.children.filter((c) => c.className === 'manage-group'),
  };
}

const HOUR = 3_600_000;
const T0 = Date.now();
const chat = (over = {}) => ({ id: 'c-a', title: 'A', provider: 'codex', model: 'gpt-6-luna', updatedAt: T0, running: false, agents: 0, tasks: 0, tasksOn: 0, messageCount: 3, ...over });
const task = (over = {}) => ({
  id: 't-1', sessionId: 'c-a', sessionTitle: 'A', kind: 'prompt', text: 'summarise', description: '', when: 'at', at: T0 + HOUR, cron: null,
  enabled: true, next: T0 + HOUR, lastFiredAt: null, lastError: null, state: null, approval: null, ...over,
});

/* ---------- the tests ---------- */

test('Manage sits beside Chat, with Chat List and Scheduler List inside, and Queue and By chat views', () => {
  const bar = panelHtml.slice(panelHtml.indexOf('<nav class="workspace-tabs"'), panelHtml.indexOf('</nav>', panelHtml.indexOf('<nav class="workspace-tabs"')));
  const tabs = [...bar.matchAll(/id="(\w+)Btn"/g)].map((m) => m[1]);
  assert.equal(tabs[tabs.indexOf('chat') + 1], 'manage');
  assert.match(panelHtml, /id="manageTabChats"[^>]*>Chat List</);
  assert.match(panelHtml, /id="manageTabTasks"[^>]*>Scheduler List</);
  assert.match(panelHtml, /id="manageViewQueue"[^>]*>Queue</);
  assert.match(panelHtml, /id="manageViewByChat"[^>]*>By chat</);
  // On the caption's line, at its right; the head keeps the title and Refresh (D372).
  const head = panelHtml.slice(panelHtml.indexOf('id="manageTaskCount"'), panelHtml.indexOf('</div>', panelHtml.indexOf('id="manageTaskCount"')));
  assert.equal(head.includes('manage-views'), false, 'not in the head');
  assert.match(panelHtml, /<div class="manage-caption-row">\s*<span class="models-caption" id="manageTaskCaption"><\/span>\s*<nav class="manage-views"/);
  assert.match(panelCss, /\.manage-caption-row \{ display: flex;/);
  assert.match(panelJs, /\['manageBtn', 'manage'\]/);
  assert.match(panelJs, /const WEB_PANEL_VIEWS = new Set\(\['chat', 'models', 'manage'\]\)/, 'on the web panel too');
});

test('Chat List: running first, then the most recent; dot, title, model, three chips with counts, Delete', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-old', title: 'Old', updatedAt: T0 - 2 * HOUR }),
        chat({ id: 'c-new', title: 'New', updatedAt: T0, messageCount: 1 }),
        chat({ id: 'c-run', title: 'Running', updatedAt: T0 - 5 * HOUR, running: true, agents: 1, tasks: 3, tasksOn: 2 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  assert.deepEqual(t.chats().map((r) => r.dataset.session), ['c-run', 'c-new', 'c-old']);
  const [running, idle] = t.chats();
  assert.equal(running.classList.contains('is-running'), true, 'the green dot');
  assert.equal(idle.classList.contains('is-running'), false);
  assert.equal(running.querySelector('.manage-title').textContent, 'Running');
  assert.equal(running.querySelector('.manage-model').value, 'codex::gpt-6-luna');
  assert.deepEqual(running.querySelector('.manage-chips').children.map((c) => c.classList.contains('manage-chip-chat')), [true, false, false, false], 'first, as Conversation is the first tab');
  assert.equal(running.querySelector('.manage-chip-chat').textContent, '3 messages');
  assert.equal(idle.querySelector('.manage-chip-chat').textContent, '1 message');
  assert.equal(t.chats()[2].querySelector('.manage-chip-chat').textContent, '3 messages');
  assert.equal(running.querySelector('.manage-chip-agents').textContent, '1 agent');
  assert.equal(running.querySelector('.manage-chip-tasks').textContent, '3 tasks · 2 on');
  assert.equal(idle.querySelector('.manage-chip-agents').textContent, '0 agents', 'always shown, with a count');
  assert.equal(idle.querySelector('.manage-chip-tasks').textContent, '0 tasks');
  assert.equal(running.querySelector('.manage-delete').disabled, true, 'not while a turn writes into it');
  assert.equal(idle.querySelector('.manage-delete').disabled, false);
  assert.equal(t.ids.manageChatCount.textContent, '3 · 1 running');
});

test('a chip opens the conversation in Chat on that tab', async () => {
  const t = tab({ data: { sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'B' })], tasks: [] } });
  await t.api.loadManage();
  const b = t.chats().find((r) => r.dataset.session === 'c-b');
  await b.querySelector('.manage-chip-agents').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['open', 'c-b'], ['section', 'agents']]);
  t.steps.length = 0;
  await b.querySelector('.manage-chip-tasks').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['section', 'scheduler']], 'already open: not opened again');
  t.steps.length = 0;
  const a = t.chats().find((r) => r.dataset.session === 'c-a');
  assert.equal(a.querySelector('.manage-chip-chat').title, 'Open its Conversation tab');
  await a.querySelector('.manage-chip-chat').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['open', 'c-a'], ['section', 'conversation']]);
});

test('a task has the same chip, first in its bottom line, opening its conversation on Conversation', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a', messageCount: 1 }), chat({ id: 'c-b', title: 'B', messageCount: 12 })],
      tasks: [task({ id: 't-1' }), task({ id: 't-2', sessionId: 'c-b', sessionTitle: 'B', next: T0 + 2 * HOUR }), task({ id: 't-3', sessionId: 'c-gone', sessionTitle: 'Gone', next: T0 + 3 * HOUR })],
    },
  });
  await t.api.loadManage();
  const [one, two, gone] = t.tasks();
  const foot = two.querySelector('.manage-task-foot');
  assert.equal(foot.children[0], two.querySelector('.manage-chip-chat'), 'first in the bottom line');
  assert.equal(two.querySelector('.manage-chip-chat').textContent, '12 messages', 'its own conversation\'s count');
  assert.equal(one.querySelector('.manage-chip-chat').textContent, '1 message');
  assert.equal(gone.querySelector('.manage-chip-chat').textContent, 'Conversation', 'no count it cannot know');
  assert.equal(two.querySelector('.manage-chip-chat').title, 'Open its Conversation tab');
  await two.querySelector('.manage-chip-chat').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['open', 'c-b'], ['section', 'conversation']]);
});

test('Queue: only tasks that are on and due, soonest first, across conversations', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'B' })],
      tasks: [
        task({ id: 't-1', next: T0 + 3 * HOUR, createdAt: 1 }),
        task({ id: 't-2', sessionId: 'c-b', sessionTitle: 'B', next: T0 + HOUR }),
        task({ id: 't-3', enabled: false, next: null }),
        task({ id: 't-4', next: null, lastFiredAt: T0 - HOUR }),
      ],
    },
  });
  await t.api.loadManage();
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-2', 't-1']);
  assert.equal(t.ids.manageTaskCount.textContent, '2 of 4');
  assert.equal(t.tasks()[0].querySelector('.manage-task-chat').textContent, 'B');
});

test('By chat: every task by conversation then #tN, the number left of the text, green on and pink off', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'B' })],
      tasks: [
        task({ id: 't-2', sessionId: 'c-b', sessionTitle: 'B', createdAt: 2 }),
        task({ id: 't-3', enabled: false, next: null, createdAt: 3, description: 'nightly' }),
        task({ id: 't-1', createdAt: 1, kind: 'command', text: 'ls' }),
      ],
    },
  });
  await t.api.loadManage();
  t.api.setManageTaskView('bychat');
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-1', 't-3', 't-2']);
  const what = (r) => r.querySelector('.manage-task-what').children.map((c) => c.textContent);
  assert.deepEqual(t.tasks().map(what), [['#t1', 'ls'], ['#t2', 'nightly'], ['#t1', 'summarise']], 'numbered within each conversation');
  assert.deepEqual(t.tasks().map((r) => r.classList.contains('is-disabled')), [false, true, false]);
  assert.equal(t.tasks()[1].querySelector('.manage-task-next').textContent, 'off');
  assert.equal(t.ids.manageViewByChat.classList.contains('active'), true);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.manage-task \{[^}]*background: var\(--task-on\)/);
  assert.match(css, /\.manage-task\.is-disabled \{ background: var\(--task-off\); \}/);
});

test('On and Run now on a row send at once, and the list is read again', async () => {
  const t = tab({ data: { sessions: [chat()], tasks: [task({ kind: 'command' })] } });
  await t.api.loadManage();
  const row = t.tasks()[0];
  assert.equal(row.querySelector('.manage-run').textContent, 'Run now');
  const box = row.querySelector('.task-enabled');
  box.checked = false;
  await box.handlers.change();
  assert.deepEqual(t.sent.slice(1, 3).map((s) => s.type), ['patch', 'manage']);
  assert.deepEqual({ ...t.sent[1].body }, { id: 't-1', enabled: false });
  await t.tasks()[0].querySelector('.manage-run').handlers.click();
  assert.deepEqual(t.sent.slice(3).map((s) => s.type), ['now', 'manage']);
  assert.deepEqual({ ...t.sent[3].body }, { id: 't-1' });
});

test('a refused action is said in a note above the list, and the rows stay', async () => {
  const t = tab({ data: { sessions: [chat()], tasks: [task()] }, replies: { now: { ok: false, error: 'not_found', detail: 'No such task.' } } });
  await t.api.loadManage();
  await t.tasks()[0].querySelector('.manage-run').handlers.click();
  assert.equal(t.ids.manageTaskNote.textContent, 'Could not run it: No such task.');
  assert.equal(t.ids.manageTaskNote.hidden, false);
  assert.equal(t.tasks().length, 1);
});

test('a waiting or running task cannot be run again from the list', async () => {
  const t = tab({ data: { sessions: [chat()], tasks: [task({ id: 't-1', state: 'queued' }), task({ id: 't-2', kind: 'command', approval: { jobId: 'j' } })] } });
  await t.api.loadManage();
  const [queued, waiting] = t.tasks();
  assert.deepEqual([queued.querySelector('.manage-run').textContent, queued.querySelector('.manage-run').disabled], ['Queued', true]);
  assert.deepEqual([waiting.querySelector('.manage-run').textContent, waiting.querySelector('.manage-run').disabled], ['Waiting', true]);
});

test('Delete from the list asks with that conversation named, and deletes that one', async () => {
  const t = tab({ data: { sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'Bee', messageCount: 4 })], tasks: [] } });
  await t.api.loadManage();
  await t.chats().find((r) => r.dataset.session === 'c-b').querySelector('.manage-delete').handlers.click();
  assert.equal(t.ids.sessionDeleteConfirm.hidden, false);
  assert.equal(t.ids.sessionDeleteWhat.textContent, 'Bee');
  assert.match(t.ids.sessionDeleteDetail.textContent, /Its 4 messages go with it/);
  assert.equal(t.api.deleteTarget, 'c-b');
  await t.api.confirmDeleteSession();
  assert.deepEqual({ ...t.sent.find((s) => s.type === 'delete').body }, { id: 'c-b' }, 'the one named, not the one open');
  assert.deepEqual([...t.api.sessionList.map((s) => s.id)], ['c-a']);
  assert.equal(t.steps.some(([s]) => s === 'deleteCurrent'), false);
  assert.equal(t.sent.at(-1).type, 'manage', 'and the list is read again');
});

test('a live frame redraws Manage only while it is showing, once for a burst', () => {
  const t = tab();
  t.api.refreshManageSoon();
  t.api.refreshManageSoon();
  assert.equal(t.timers.length, 2, 'each call re-arms the one timer');
  t.context.__view = 'chat';
  t.api.refreshManageSoon();
  assert.equal(t.timers.length, 2, 'not while another tab is showing');
  assert.match(panelJs, /if \(event\?\.type === 'activity'\) \{[\s\S]{0,300}?refreshManageSoon\(\);[^\n]*\n(?:[^\n]*\n){0,12}?\s*return;/);
});

test('#tN follows the order dragged in the Scheduler tab, as that tab numbers it', async () => {
  const storage = new Map([['aida.schedulerOrder.c-a', JSON.stringify(['t-3', 't-1'])]]);
  const t = tab({
    storage,
    data: {
      sessions: [chat({ id: 'c-a' })],
      tasks: [task({ id: 't-1', createdAt: 1 }), task({ id: 't-2', createdAt: 2 }), task({ id: 't-3', createdAt: 3, next: T0 + 2 * HOUR })],
    },
  });
  await t.api.loadManage();
  t.api.setManageTaskView('bychat');
  const number = (r) => r.querySelector('.manage-task-number').textContent;
  assert.deepEqual(t.tasks().map((r) => [r.dataset.task, number(r)]), [['t-3', '#t1'], ['t-1', '#t2'], ['t-2', '#t3']]);
  t.api.setManageTaskView('queue');
  assert.deepEqual(t.tasks().map((r) => [r.dataset.task, number(r)]), [['t-1', '#t2'], ['t-2', '#t3'], ['t-3', '#t1']], 'the same numbers in Queue');
});

test('Chat List’s Models ticks (D504): every model with its count; unticked hides it, with the search; All, None; cleared on leaving the tab', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', title: 'Release notes', provider: 'claude', model: 'opus' }),
        chat({ id: 'c-b', title: 'Billing bug', provider: 'claude', model: 'opus' }),
        chat({ id: 'c-c', title: 'Billing plan', provider: 'api', model: 'plain' }),
        chat({ id: 'c-d', title: 'Empty', provider: null, model: null }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const ticks = () => t.ids.manageChatModelList.children.map((row) => [row.children[1].textContent, row.children[0].checked, row.children[2].textContent]);
  assert.deepEqual(ticks().map(([, on, n]) => [on, n]).sort(), [[true, '1'], [true, '1'], [true, '2']], 'every model ticked, with its count');
  assert.ok(ticks().some(([name]) => name === 'No model'));
  assert.equal(t.ids.manageChatModelsLabel.textContent, 'Models');
  assert.equal(t.ids.manageChatCount.textContent, '4');

  // Untick claude · opus: its two go, the count says so, the label too.
  const opus = t.ids.manageChatModelList.children.find((row) => row.children[2].textContent === '2');
  opus.children[0].checked = false;
  opus.children[0].handlers.change();
  assert.deepEqual(t.chats().map((r) => r.dataset.session).sort(), ['c-c', 'c-d']);
  assert.equal(t.ids.manageChatCount.textContent, '2 of 4');
  assert.equal(t.ids.manageChatModelsLabel.textContent, 'Models · 2 of 3');
  assert.ok(t.ids.manageChatModels.classList.contains('is-filtered'));

  // With the search: both must hold.
  t.api.search = { chats: 'billing', tasks: '' };
  t.api.renderManage();
  assert.deepEqual(t.chats().map((r) => r.dataset.session), ['c-c']);
  t.api.search = { chats: 'release', tasks: '' };
  t.api.renderManage();
  assert.match(t.ids.manageChatList.textContent, /No conversation matches “release” on the models ticked\./);

  // None, then All.
  t.api.search = { chats: '', tasks: '' };
  t.api.setManageModelsShown(['claude\nopus', 'api\nplain', ''], false);
  assert.equal(t.chats().length, 0);
  assert.equal(t.ids.manageChatList.textContent, 'No conversation on the models ticked.');
  t.api.setManageModelsShown([...t.api.hiddenModels], true);
  assert.equal(t.chats().length, 4);

  // Leaving the tab clears the ticks, as it clears the search.
  t.api.setManageModelsShown(['api\nplain'], false);
  assert.equal(t.chats().length, 3);
  t.api.clearManageSearch('chats');
  assert.equal(t.api.hiddenModels.size, 0);
  assert.equal(t.chats().length, 4);
  assert.match(panelHtml, /id="manageChatSearch" placeholder="Search title or id"/);
  assert.match(panelJs, /el\('manageChatModelsNone'\)\?\.addEventListener\('click', \(\) => setManageModelsShown\(\(manageData\.sessions \?\? \[\]\)\.map\(manageModelKey\), false\)\);/);
});

test('both lists are searchable: every word typed, any case, any order; the count says how many of all', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', title: 'Release notes', model: 'gpt-6-luna' }),
        chat({ id: 'c-b', title: 'Billing bug', provider: 'claude', model: 'claude-opus-5' }),
      ],
      tasks: [
        task({ id: 't-1', createdAt: 1, description: 'Nightly backup', kind: 'command', text: 'robocopy D: E:' }),
        task({ id: 't-2', createdAt: 2, text: 'summarise the inbox', next: T0 + 2 * HOUR }),
        task({ id: 't-3', sessionId: 'c-b', sessionTitle: 'Billing bug', createdAt: 3, enabled: false, next: null, text: 'check invoices' }),
      ],
    },
  });
  await t.api.loadManage();
  t.api.search = { chats: 'C-B billing', tasks: '' };
  t.api.renderManage();
  assert.deepEqual(t.chats().map((r) => r.dataset.session), ['c-b'], 'id and title, words in any order');
  assert.equal(t.ids.manageChatCount.textContent, '1 of 2');
  t.api.search = { chats: 'opus', tasks: '' };
  t.api.renderManage();
  assert.equal(t.chats().length, 0, 'not by model: that is the Models ticks (D504)');
  t.api.search = { chats: 'nothing like it', tasks: 'robocopy' };
  t.api.renderManage();
  assert.equal(t.chats().length, 0);
  assert.equal(t.ids.manageChatList.textContent, 'No conversation matches “nothing like it”.');
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-1'], 'by the command, behind its description');

  t.api.setManageTaskView('bychat');
  t.api.search = { chats: '', tasks: '#t2' };
  t.api.renderManage();
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-2'], 'by #tN');
  assert.equal(t.ids.manageTaskCount.textContent, '1 of 3');
  t.api.search = { chats: '', tasks: 'billing' };
  t.api.renderManage();
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-3'], 'by its conversation, off ones too');
  t.api.search = { chats: '', tasks: '  ' };
  t.api.renderManage();
  assert.equal(t.tasks().length, 3, 'blank is no search');
  assert.equal(t.ids.manageTaskCount.textContent, '3');

  assert.match(panelHtml, /id="manageChatSearch"/);
  assert.match(panelHtml, /id="manageTaskSearch"/);
  assert.match(panelJs, /\['manageChatSearch', 'chats'\], \['manageTaskSearch', 'tasks'\][\s\S]{0,420}?renderManage\(\)/, 'typing filters at once, without a read');
});

test('a dot on each task, in Queue and By chat, green while it runs and grey otherwise', async () => {
  const t = tab({
    data: {
      sessions: [chat()],
      tasks: [task({ id: 't-1', state: 'running', kind: 'command' }), task({ id: 't-2', next: T0 + 2 * HOUR }), task({ id: 't-3', state: 'queued', next: T0 + 3 * HOUR })],
    },
  });
  await t.api.loadManage();
  const dot = (r) => r.querySelector('.manage-dot');
  assert.deepEqual(t.tasks().map((r) => [r.dataset.task, Boolean(dot(r)), r.classList.contains('is-running')]), [
    ['t-1', true, true], ['t-2', true, false], ['t-3', true, false],
  ]);
  assert.equal(dot(t.tasks()[0]).title, 'Running now');
  assert.equal(dot(t.tasks()[1]).title, 'Not running');
  t.api.setManageTaskView('bychat');
  assert.deepEqual(t.tasks().map((r) => [r.dataset.task, Boolean(dot(r)), r.classList.contains('is-running')]), [
    ['t-1', true, true], ['t-2', true, false], ['t-3', true, false],
  ], 'By chat too');
  assert.equal(t.tasks()[0].querySelector('.manage-task-head').children[0].children[0], dot(t.tasks()[0]), 'first on the row');
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.manage-task \.manage-dot \{ background: var\(--muted\); \}/, 'grey');
  assert.match(css, /\.manage-task\.is-running \.manage-dot \{\s*background: var\(--ok\)/, 'green');
});

test('a task\'s kind wraps under its name when both do not fit, and never leaves the row', async () => {
  const t = tab({ data: { sessions: [chat()], tasks: [task({ id: 't-1', kind: 'command', when: 'every', cron: '0 9,12,15,18 * * 1-5' })] } });
  await t.api.loadManage();
  const head = t.tasks()[0].querySelector('.manage-task-head');
  const [who, kind] = head.children;
  assert.equal(head.children.length, 2, 'the dot, On and the name as one, then the kind');
  assert.equal(who.className, 'manage-task-who');
  assert.deepEqual(who.children.map((c) => c.className), ['manage-dot', 'task-enabled', 'linky manage-task-chat']);
  assert.equal(kind.textContent, 'Command · every 0 9,12,15,18 * * 1-5');
  assert.equal(kind.title, kind.textContent, 'all of it on hover, when it is cut');

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const rule = (sel) => css.match(new RegExp(`\\n${sel.replace(/[.*]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  assert.match(rule('.manage-task-head'), /flex-wrap: wrap/, 'the kind goes to a line of its own');
  assert.match(rule('.manage-task-who'), /min-width: 0;[\s\S]*max-width: 100%/, 'the name is cut, not wrapped away from its dot');
  const k = rule('.manage-task-kind');
  for (const decl of ['max-width: 100%', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap', 'margin-left: auto']) {
    assert.ok(k.includes(decl), `kind: ${decl}`);
  }
});

test('By chat: a separator above each conversation\'s tasks, naming it, with its counts and a way to the conversation', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'B' })],
      tasks: [
        task({ id: 't-2', sessionId: 'c-b', sessionTitle: 'B', createdAt: 2 }),
        task({ id: 't-3', enabled: false, next: null, createdAt: 3 }),
        task({ id: 't-1', createdAt: 1 }),
      ],
    },
  });
  await t.api.loadManage();
  assert.equal(t.groups().length, 0, 'Queue has none');
  t.api.setManageTaskView('bychat');
  const order = t.ids.manageTaskList.children.map((c) => (c.className === 'manage-group' ? `[${c.dataset.session}]` : c.dataset.task));
  assert.deepEqual(order, ['[c-a]', 't-1', 't-3', '[c-b]', 't-2'], 'each conversation\'s tasks under its own separator');
  assert.deepEqual(t.groups().map((g) => g.children.map((c) => c.textContent)), [['A', '2 tasks · 1 on'], ['B', '1 task · 1 on']]);
  await t.groups()[1].querySelector('.manage-group-title').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['open', 'c-b'], ['section', 'conversation']], 'the separator opens the conversation');
  t.steps.length = 0;
  await t.tasks()[2].querySelector('.manage-task-chat').handlers.click();
  assert.deepEqual(t.steps, [['view', 'chat'], ['section', 'scheduler']], 'a task row still opens its Scheduler tab');

  t.api.search = { chats: '', tasks: '#t2' };
  t.api.renderManage();
  assert.deepEqual(t.ids.manageTaskList.children.map((c) => c.dataset.task ?? `[${c.dataset.session}]`), ['[c-a]', 't-3'],
    'a search leaves a separator only over what it found');
  assert.equal(t.groups()[0].children[1].textContent, '1 task · 0 on');
});

/* ---------- Files ---------- */

const upload = (over = {}) => ({
  stored: '20261017-101500-0123456789abcdef.pdf', name: 'Quarterly report.pdf', path: '/h/.aida/uploads/20261017-101500-0123456789abcdef.pdf',
  ext: 'pdf', bytes: 2048, at: T0 - HOUR, missing: false, usedIn: [], ...over,
});
const fileRows = (t) => t.ids.manageFileList.children.filter((c) => c.className.split(' ').includes('manage-file'));
const button = (row, label) => {
  const walk = (n) => (n.tag === 'button' && n.textContent.startsWith(label) ? n : n.children.map(walk).find(Boolean) ?? null);
  return walk(row);
};

test('Files is the third Manage tab, before Memory (D399); it is read when opened, and with every Manage read while it shows', async () => {
  const nav = panelHtml.slice(panelHtml.indexOf('aria-label="Manage sections"'), panelHtml.indexOf('</nav>', panelHtml.indexOf('aria-label="Manage sections"')));
  assert.deepEqual([...nav.matchAll(/id="(manageTab\w+)"/g)].map((m) => m[1]), ['manageTabChats', 'manageTabTasks', 'manageTabFiles', 'manageTabMemory', 'manageTabImages', 'manageTabDebug', 'manageTabNet', 'manageTabMcp', 'manageTabTunnel'], 'Image after Memory (D420), then Debug ports (D503), then Net Proxy (D588), then MCP (D613), then Tunnel (D649)');
  assert.match(panelHtml, /id="manageFilesPanel" hidden/);

  const t = tab({ uploads: { files: [upload()], totalBytes: 2048 } });
  await t.api.loadManage();
  assert.ok(!t.sent.some((m) => m.type === 'uploads'), 'not read while another tab shows');

  t.api.setManageSection('files');
  assert.equal(t.ids.manageFilesPanel.hidden, false);
  assert.equal(t.ids.manageChatsPanel.hidden, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(t.sent.filter((m) => m.type === 'uploads').length, 1, 'read on opening');
  await t.api.loadManage();
  assert.equal(t.sent.filter((m) => m.type === 'uploads').length, 2, 'and again with the Manage read');
});

test('a file row: its name, size and time, the conversations it is in as links, and Preview, Download, Copy path', async () => {
  const t = tab({
    uploads: {
      files: [upload({ usedIn: [{ id: 'c-b', title: 'Budget' }] }), upload({ stored: 'x.png', name: 'shot.png', ext: 'png', usedIn: [] })],
      totalBytes: 4096,
    },
  });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  const [first, second] = fileRows(t);
  assert.equal(first.dataset.stored, '20261017-101500-0123456789abcdef.pdf');
  assert.equal(first.children[0].children[0].textContent, 'Quarterly report.pdf');
  assert.match(first.children[1].textContent, /^2\.0 KB · .+ · \.pdf$/);
  const chip = first.children[2].children[0];
  assert.equal(chip.textContent, 'Budget');
  await chip.handlers.click();
  assert.deepEqual(t.steps.slice(-2), [['open', 'c-b'], ['section', 'conversation']]);
  assert.equal(second.children[2].children[0].textContent, 'In no conversation');
  assert.deepEqual(first.children[3].children.map((b) => b.textContent), ['Preview', 'Download', 'Copy path']);
  assert.equal(t.ids.manageFileCount.textContent, '2 · 4.0 KB');

  await button(first, 'Copy path').handlers.click(button(first, 'Copy path'));
  assert.deepEqual(t.context.copied, ['/h/.aida/uploads/20261017-101500-0123456789abcdef.pdf']);
});

test('Preview opens what the agent sent, held to a picture, text or a PDF', async () => {
  let reply = { ok: true, data: { mediaType: 'application/pdf', data: 'JVBERi0=' } };
  const t = tab({ uploads: { files: [upload()], totalBytes: 2048 }, replies: { uploadPreview: () => reply } });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  await button(fileRows(t)[0], 'Preview').handlers.click();
  assert.deepEqual([t.sent.at(-1).type, t.sent.at(-1).body.stored], ['uploadPreview', '20261017-101500-0123456789abcdef.pdf']);
  assert.deepEqual(t.context.opened, [{ data: 'JVBERi0=', type: 'application/pdf' }]);

  reply = { ok: true, data: { mediaType: 'text/html', data: 'PGI+' } };
  await button(fileRows(t)[0], 'Preview').handlers.click();
  assert.equal(t.context.opened.length, 1, 'a type the agent should never send is not opened');
  assert.match(t.context.notices.at(-1), /not a picture, text or a PDF/);
});

test('Download follows a one-use link in a new tab, under the name it was uploaded as', async () => {
  const t = tab({
    uploads: { files: [upload()], totalBytes: 2048 },
    replies: { uploadLink: () => ({ ok: true, data: { url: 'http://127.0.0.1:8787/uploads/download/abc' } }) },
  });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  await button(fileRows(t)[0], 'Download').handlers.click();
  assert.deepEqual(t.context.clicked, [{ href: 'http://127.0.0.1:8787/uploads/download/abc', target: '_blank', download: 'Quarterly report.pdf' }]);
});

test('Delete takes two presses, says when the file is attached somewhere, and reads the list again; it hides, and says so', async () => {
  const t = tab({ uploads: { files: [upload({ usedIn: [{ id: 'c-b', title: 'Budget' }, { id: 'c-c', title: 'Plan' }] })], totalBytes: 2048 } });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  const del = button(fileRows(t)[0], 'Delete');
  assert.match(del.title, /stays in \.aida\/uploads/);
  await del.handlers.click();
  assert.equal(del.textContent, 'Delete — attached in 2 conversations');
  assert.ok(!t.sent.some((m) => m.type === 'uploadDelete'), 'the first press only asks');
  const reads = t.sent.filter((m) => m.type === 'uploads').length;
  await del.handlers.click();
  assert.equal(t.sent.find((m) => m.type === 'uploadDelete')?.body.stored, '20261017-101500-0123456789abcdef.pdf');
  assert.equal(t.sent.filter((m) => m.type === 'uploads').length, reads + 1);
});

test('a file gone from the disk is listed as missing, with only Delete to clear it', async () => {
  const t = tab({ uploads: { files: [upload({ missing: true, bytes: null, at: null })], totalBytes: 0 } });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  const row = fileRows(t)[0];
  assert.ok(row.classList.contains('is-missing'));
  assert.equal(row.children[1].textContent, 'No longer on the disk — Delete takes it off the list');
  assert.deepEqual(row.children[3].children.map((b) => b.disabled), [true, true, true]);
  assert.equal(button(row, 'Delete').disabled, false);
});

test('Files is searched by its name, its stored name and its conversations', async () => {
  const t = tab({
    uploads: {
      files: [upload({ usedIn: [{ id: 'c-b', title: 'Budget' }] }), upload({ stored: 'x.png', name: 'shot.png', ext: 'png' })],
      totalBytes: 4096,
    },
  });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  t.api.search = { chats: '', tasks: '', files: 'budget' };
  t.api.renderManage();
  assert.deepEqual(fileRows(t).map((r) => r.dataset.stored), ['20261017-101500-0123456789abcdef.pdf']);
  assert.equal(t.ids.manageFileCount.textContent, '1 of 2 · 4.0 KB');
  t.api.search = { chats: '', tasks: '', files: 'nothing-here' };
  t.api.renderManage();
  assert.equal(t.ids.manageFileList.textContent, 'No upload matches “nothing-here”.');
});

/* ---------- D351: Compact, and the model row, in the Chat List ---------- */

test('a row has Compact beside Delete, off while a turn runs or with nothing said, and Stop while a summary is written', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', updatedAt: T0 }),
        chat({ id: 'c-run', updatedAt: T0 - 1, running: true }),
        chat({ id: 'c-sum', updatedAt: T0 - 2, compacting: true }),
        chat({ id: 'c-new', updatedAt: T0 - 3, messageCount: 0 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  // Running first.
  const [running, idle, summing, empty] = t.chats();
  const head = idle.querySelector('.manage-chat-head').children.map((c) => c.className.split(' ').pop());
  assert.deepEqual(head, ['manage-dot', 'manage-title', 'manage-compact'], 'Delete is on the chips line now (D371)');
  assert.equal(idle.querySelector('.manage-compact').disabled, false);
  assert.equal(running.querySelector('.manage-compact').disabled, true);
  assert.equal(summing.querySelector('.manage-compact').disabled, false, 'its Stop, from any device (D353)');
  assert.equal(summing.querySelector('.manage-compact').textContent, 'Stop');
  // The dot is amber while it compacts, not green or grey (D352).
  assert.equal(summing.classList.contains('is-compacting'), true);
  assert.equal(summing.classList.contains('is-running'), false);
  assert.equal(summing.querySelector('.manage-dot').title, 'Compacting: a summary is being written');
  assert.equal(summing.querySelector('.manage-when').textContent, 'compacting now');
  assert.equal(idle.classList.contains('is-compacting'), false);
  assert.equal(running.classList.contains('is-compacting'), false);

  // Both at once, which a second device can cause: amber wins, so it is never two colours.
  const both = tab({ data: { sessions: [chat({ id: 'c-a', running: true, compacting: true })], tasks: [] } });
  await both.api.loadManage();
  assert.deepEqual(['is-running', 'is-compacting'].map((c) => both.chats()[0].classList.contains(c)), [false, true]);
  assert.equal(both.chats()[0].querySelector('.manage-compact').disabled, false, 'its Stop stays pressable');
  assert.equal(empty.querySelector('.manage-compact').disabled, true);
});

test('Compact summarises the conversation on the agent and opens nothing; amber at once, then said', async () => {
  let during = null;
  const t = tab({
    data: { sessions: [chat({ id: 'c-a' }), chat({ id: 'c-b', title: 'B', updatedAt: T0 - 1 })], tasks: [] },
    replies: {
      sessionCompact: () => {
        during = t.chats().find((r) => r.dataset.session === 'c-b').classList.contains('is-compacting');
        return { ok: true, data: { replaced: 4 } };
      },
    },
  });
  await t.api.loadManage();
  await t.chats()[1].querySelector('.manage-compact').handlers.click();
  assert.deepEqual(t.steps, [], 'no view change, nothing opened (D353)');
  assert.deepEqual(JSON.parse(JSON.stringify(t.sent.filter((m) => m.type === 'sessionCompact').map((m) => m.body))), [{ id: 'c-b', compactId: 'c-1' }]);
  assert.equal(during, true, 'the dot is amber while the agent works');
  assert.equal(t.sent.filter((m) => m.type === 'manage').length, 2, 'read again after');
  assert.match(t.context.notices[0], /^Compacted 4 messages in “B”\. The summary is under its Memory tab\.$/);
});

test('a refused Compact is said above the list; a stopped one is not; Stop ends one running anywhere', async () => {
  const refused = tab({
    data: { sessions: [chat({ id: 'c-a', title: 'A' })], tasks: [] },
    replies: { sessionCompact: { ok: false, error: 'nothing_to_compact', detail: 'Everything in it is in the summary already.' } },
  });
  await refused.api.loadManage();
  await refused.chats()[0].querySelector('.manage-compact').handlers.click();
  assert.equal(refused.ids.manageChatNote.textContent, 'Could not compact “A”: Everything in it is in the summary already.');
  assert.deepEqual(refused.context.notices, []);

  const stopped = tab({
    data: { sessions: [chat({ id: 'c-a' })], tasks: [] },
    replies: { sessionCompact: { ok: false, error: 'compact_stopped', detail: 'stopped' } },
  });
  await stopped.api.loadManage();
  await stopped.chats()[0].querySelector('.manage-compact').handlers.click();
  assert.equal(stopped.ids.manageChatNote.textContent, '', 'a stop is a decision, not a failure');

  // Parts kept, partway (D489): answered with the record, and said as what it is.
  for (const [incomplete, said] of [
    [{ error: 'backend_error', detail: 'Part 2 of 3: overloaded' }, 'Compacted the first 3 messages in “A”: Part 2 of 3: overloaded'],
    [{ error: 'backend_error' }, 'Compacted the first 3 messages in “A”: backend_error'],
    [{ error: 'compact_stopped', detail: 'stopped' }, 'Compacted the first 3 messages in “A” before it was stopped'],
  ]) {
    const partway = tab({
      data: { sessions: [chat({ id: 'c-a', title: 'A' })], tasks: [] },
      replies: { sessionCompact: { ok: true, data: { replaced: 3, compaction: { id: 'k-1' }, incomplete } } },
    });
    await partway.api.loadManage();
    await partway.chats()[0].querySelector('.manage-compact').handlers.click();
    assert.deepEqual(partway.context.notices, [said]);
    assert.equal(partway.ids.manageChatNote.textContent, '');
  }
  const one = tab({
    data: { sessions: [chat({ id: 'c-a', title: 'A' })], tasks: [] },
    replies: { sessionCompact: { ok: true, data: { replaced: 1, incomplete: { error: 'compact_stopped' } } } },
  });
  await one.api.loadManage();
  await one.chats()[0].querySelector('.manage-compact').handlers.click();
  assert.deepEqual(one.context.notices, ['Compacted the first 1 message in “A” before it was stopped']);

  const running = tab({ data: { sessions: [chat({ id: 'c-a', compacting: true })], tasks: [] } });
  await running.api.loadManage();
  await running.chats()[0].querySelector('.manage-compact').handlers.click();
  assert.deepEqual(JSON.parse(JSON.stringify(running.sent.filter((m) => m.type === 'compactStop').map((m) => m.body))), [{ sessionId: 'c-a' }]);
  assert.equal(running.sent.filter((m) => m.type === 'sessionCompact').length, 0);
});

test('a row\'s model is the Chat picker\'s list, with the rung and the cache length beside it where offered', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m', updatedAt: T0 }),
        chat({ id: 'c-b', provider: 'claude', model: 'haiku', updatedAt: T0 - 1 }),
        chat({ id: 'c-c', provider: 'api', model: 'plain', updatedAt: T0 - 2 }),
        chat({ id: 'c-d', provider: 'gone', model: 'old', updatedAt: T0 - 3 }),
        chat({ id: 'c-e', provider: null, model: null, updatedAt: T0 - 4 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const [opus, haiku, plain, gone, none] = t.chats();
  const pick = (row) => row.querySelector('.manage-model-pick').children.map((c) => c.className);
  const options = (row, cls) => row.querySelector(cls).children.map((o) => o.value);

  assert.deepEqual(pick(opus), ['manage-model', 'manage-effort', 'manage-cache']);
  assert.deepEqual(options(opus, '.manage-model'), ['claude::opus', 'claude::haiku', 'api::plain']);
  assert.equal(opus.querySelector('.manage-model').value, 'claude::opus');
  assert.equal(opus.querySelector('.manage-effort').value, 'low');
  assert.equal(opus.querySelector('.manage-cache').value, '5m');
  assert.deepEqual(pick(haiku), ['manage-model', 'manage-effort'], 'no hour-long cache on a model not listed for it');
  assert.equal(haiku.querySelector('.manage-effort').value, 'high', 'the provider\'s rung when the conversation chose none');
  assert.deepEqual(pick(plain), ['manage-model'], 'nothing to choose: nothing drawn');
  assert.equal(gone.querySelector('.manage-model').children[0].textContent, 'gone · old — unavailable');
  assert.equal(gone.querySelector('.manage-model').value, 'gone::old');
  assert.equal(none.querySelector('.manage-model').children[0].textContent, 'No model chosen');
  assert.equal(none.querySelector('.manage-model').value, '');
});

test('a change in the model row is saved to that conversation at once, and the list is read again', async () => {
  const t = tab({
    data: { sessions: [chat({ id: 'c-a', provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m' })], tasks: [] },
  });
  await t.api.loadManage();
  const row = () => t.chats()[0];
  const patches = () => JSON.parse(JSON.stringify(t.sent.filter((m) => m.type === 'sessionPatch').map((m) => m.body)));

  row().querySelector('.manage-effort').value = 'high';
  await row().querySelector('.manage-effort').handlers.change();
  row().querySelector('.manage-cache').value = '';
  await row().querySelector('.manage-cache').handlers.change();
  assert.deepEqual(patches(), [{ id: 'c-a', effort: 'high' }, { id: 'c-a', cacheTtl: null }]);

  // Another model: its default rung, the standard tier, and five minutes
  // kept only where the same provider still offers the choice; else the hour.
  row().querySelector('.manage-model').value = 'claude::haiku';
  await row().querySelector('.manage-model').handlers.change();
  row().querySelector('.manage-model').value = 'api::plain';
  await row().querySelector('.manage-model').handlers.change();
  assert.deepEqual(patches().slice(2), [
    { id: 'c-a', provider: 'claude', model: 'haiku', effort: 'high', fast: false, cacheTtl: null },
    { id: 'c-a', provider: 'api', model: 'plain', effort: null, fast: false, cacheTtl: null },
  ]);
  assert.equal(t.sent.filter((m) => m.type === 'manage').length, 5, 'read again after each');
});

test('a refused model change is said above the list', async () => {
  const t = tab({
    data: { sessions: [chat({ id: 'c-a', title: 'A', provider: 'claude', model: 'opus' })], tasks: [] },
    replies: { sessionPatch: { ok: false, error: 'invalid', detail: 'no such model' } },
  });
  await t.api.loadManage();
  await t.chats()[0].querySelector('.manage-effort').handlers.change();
  assert.equal(t.ids.manageChatNote.textContent, 'Could not change the model of “A”: no such model');
  assert.equal(t.ids.manageChatNote.hidden, false);
});

test('the Chat List is redrawn when the provider list is read again, so its model lists follow', () => {
  const body = source('loadProviders');
  assert.match(body, /if \(activeView === 'manage'\) renderManage\(\);/);
});

test('the compacting dot is its own colour, and a compaction starting or ending redraws Manage', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.manage-chat\.is-compacting \.manage-dot \{\s*background: var\(--warn\);/);
  // Every `activity` frame, whatever changed, reads Manage again.
  assert.match(panelJs, /event\?\.type === 'activity'\) \{[\s\S]*?refreshManageSoon\(\);/);
});

test('Chat List: hovering the model shows it in full; its rung and cache length name the model too', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', title: 'A', provider: 'claude', model: 'opus' }),
        chat({ id: 'c-b', title: 'B', provider: 'gone', model: 'g-1' }),
        chat({ id: 'c-c', title: 'C', provider: null, model: null }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const pick = (id) => t.chats().find((r) => r.dataset.session === id).querySelector('.manage-model-pick');
  const model = pick('c-a').querySelector('.manage-model');
  assert.equal(model.title, 'claude · opus');
  model.title = '';
  model.handlers.pointerenter();
  assert.equal(model.title, 'claude · opus', 'read again on hover');
  assert.equal(pick('c-b').querySelector('.manage-model').title, 'gone · g-1 — unavailable');
  assert.equal(pick('c-c').querySelector('.manage-model').title, 'No model chosen');

  assert.equal(pick('c-a').querySelector('.manage-effort').title, 'Reasoning effort for claude · opus');
  assert.match(pick('c-a').querySelector('.manage-cache').title, /prompt cache, on claude · opus\. 1h: the default/);
});

test('Chat List: a model cell under the pointer is not redrawn under it, and is drawn once let go', async () => {
  const t = tab({ data: { sessions: [chat({ id: 'c-a', title: 'A', provider: 'claude', model: 'opus' })], tasks: [] } });
  await t.api.loadManage();
  const row = t.chats()[0];
  const cell = row.querySelector('.manage-model-pick');
  let hovered = true;
  Object.assign(cell, { isConnected: true, matches: () => hovered, contains: () => false });
  cell.handlers.pointerenter();

  // A turn starts in another conversation: the list is read again.
  t.context.__data = { sessions: [chat({ id: 'c-a', title: 'A', provider: 'claude', model: 'opus', running: true })], tasks: [] };
  await t.api.loadManage();
  assert.equal(t.chats()[0], row, 'the row under the pointer stays');

  // Let go: drawn now.
  hovered = false;
  cell.handlers.pointerleave();
  t.timers.at(-1).fn();
  assert.notEqual(t.chats()[0], row);
  assert.equal(t.chats()[0].querySelector('.manage-dot').title, 'A turn is running', 'with what changed meanwhile');

  // A cell no longer on the page holds nothing, whatever the events said.
  const next = t.chats()[0].querySelector('.manage-model-pick');
  Object.assign(next, { isConnected: false, matches: () => true, contains: () => true });
  next.handlers.focusin();
  const before = t.chats()[0];
  await t.api.loadManage();
  assert.notEqual(t.chats()[0], before);
});

test('Chat List: changing the model redraws at once, though the pointer is still on it', async () => {
  const t = tab({ data: { sessions: [chat({ id: 'c-a', title: 'A', provider: 'claude', model: 'opus' })], tasks: [] } });
  await t.api.loadManage();
  const row = t.chats()[0];
  const cell = row.querySelector('.manage-model-pick');
  Object.assign(cell, { isConnected: true, matches: () => true, contains: () => true });
  cell.handlers.focusin();
  const model = cell.querySelector('.manage-model');
  model.value = 'claude::haiku';
  await model.handlers.change();
  assert.notEqual(t.chats()[0], row, 'another model has other rungs beside it');
});

test('the Scheduler List names a ping, and a task\'s own model', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a', title: 'A' })],
      tasks: [
        task({ id: 't-1', kind: 'ping', provider: 'claude', model: 'opus' }),
        task({ id: 't-2', at: T0 + 2 * HOUR, next: T0 + 2 * HOUR, provider: null, model: null }),
        // With its rung and a five-minute cache (D375, D604).
        task({ id: 't-3', at: T0 + 3 * HOUR, next: T0 + 3 * HOUR, provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m' }),
      ],
    },
  });
  await t.api.loadManage();
  const kinds = t.tasks().map((r) => r.querySelector('.manage-task-kind').textContent);
  assert.deepEqual(kinds.sort(), ['Ping · once · claude · opus', 'Prompt · once', 'Prompt · once · claude · opus · low · 5m cache']);
});

test('Delete is × at the end of the chips line, named for a screen reader, off by the same rules (D371)', async () => {
  const t = tab({ data: { sessions: [chat({ id: 'c-a' }), chat({ id: 'c-run', running: true })], tasks: [] } });
  await t.api.loadManage();
  const [running, idle] = t.chats();
  const chips = idle.querySelector('.manage-chips').children;
  const del = chips.at(-1);
  assert.equal(del.classList.contains('manage-delete'), true, 'last, after the three chips');
  assert.equal(chips.length, 4);
  assert.equal(del.textContent, '×');
  assert.equal(del.getAttribute('aria-label'), 'Delete this conversation');
  assert.equal(del.title, 'Delete this conversation');
  assert.equal(idle.querySelector('.manage-chat-head').querySelector('.manage-delete'), null, 'gone from the title line');
  assert.equal(running.querySelector('.manage-delete').disabled, true);
  await idle.querySelector('.manage-delete').handlers.click();
  assert.equal(t.ids.sessionDeleteConfirm.hidden, false, 'the same confirmation');

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.manage-chips > \.manage-delete \{[^}]*margin-left: auto;/, 'pushed to the right');
});

test('Compact is off, and says why, when everything is in the summary; on again for what came since (D371)', async () => {
  const at = new Date(2026, 9, 30, 14, 2, 0).getTime();
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-done', updatedAt: T0, compactions: 2, compactedAt: at, toCompact: 0, compactable: false }),
        chat({ id: 'c-more', updatedAt: T0 - 1, compactions: 1, compactedAt: at, toCompact: 6, compactable: true }),
        chat({ id: 'c-never', updatedAt: T0 - 2, compactions: 0, compactedAt: null, toCompact: 3, compactable: true }),
        chat({ id: 'c-empty', updatedAt: T0 - 3, messageCount: 0, compactions: 0, toCompact: 0, compactable: false }),
        chat({ id: 'c-old', updatedAt: T0 - 4 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const by = Object.fromEntries(t.chats().map((r) => [r.dataset.session, r.querySelector('.manage-compact')]));
  assert.equal(by['c-done'].disabled, true);
  assert.equal(by['c-done'].title, 'Compacted 2 times, last 2026-10-30 (Fri) 14:02:00. Nothing new since.');
  assert.equal(by['c-more'].disabled, false);
  assert.match(by['c-more'].title, /^Compacted once, last 2026-10-30 \(Fri\) 14:02:00\. 6 messages since\. Compact replaces them with a summary/);
  assert.equal(by['c-never'].disabled, false);
  assert.match(by['c-never'].title, /^Not compacted yet\. Compact replaces it with a summary/);
  assert.equal(by['c-empty'].disabled, true);
  assert.equal(by['c-empty'].title, 'Nothing to compact yet');
  // An agent not yet restarted sends no `compactable`: as before, on.
  assert.equal(by['c-old'].disabled, false);

  // Running and compacting still say their own thing first.
  const busy = tab({ data: { sessions: [chat({ id: 'c-r', running: true, compactable: false }), chat({ id: 'c-s', compacting: true, compactable: false })], tasks: [] } });
  await busy.api.loadManage();
  const [r, c] = busy.chats().map((x) => x.querySelector('.manage-compact'));
  assert.deepEqual([r.disabled, r.title], [true, 'A turn is running in it']);
  assert.deepEqual([c.disabled, c.title, c.textContent], [false, 'Stop compacting', 'Stop'], 'its Stop is never greyed out');
});

test('the Chat List is ordered by the last chat, not the last change, and says that time (D371)', async () => {
  const t = tab({
    data: {
      sessions: [
        // Renamed a moment ago, last chatted in two hours back.
        chat({ id: 'c-renamed', title: 'Renamed', updatedAt: T0, chattedAt: T0 - 2 * HOUR }),
        chat({ id: 'c-talked', title: 'Talked', updatedAt: T0 - 3 * HOUR, chattedAt: T0 - HOUR }),
        chat({ id: 'c-run', title: 'Running', updatedAt: T0 - 9 * HOUR, chattedAt: T0 - 9 * HOUR, running: true }),
        // From an agent that does not send chattedAt yet.
        chat({ id: 'c-legacy', title: 'Legacy', updatedAt: T0 - 90 * 60_000 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  assert.deepEqual(t.chats().map((r) => r.dataset.session), ['c-run', 'c-talked', 'c-legacy', 'c-renamed']);
  const talked = t.chats()[1];
  assert.equal(talked.querySelector('.manage-when').textContent, `last ${t.api.firedLabel(T0 - HOUR)}`);
  assert.match(panelHtml, /Running first, then the most recent chat\./);
});

test('Refresh on each Manage list reads it again; off while it reads, and back after, failed or not (D371)', async () => {
  for (const [id, before] of [['manageChatRefresh', 'manageChatCount'], ['manageTaskRefresh', 'manageTaskCount'], ['manageFileRefresh', 'manageFileCount']]) {
    assert.match(panelHtml, new RegExp(`id="${id}"[^>]*>Refresh<`), id);
    assert.ok(panelHtml.indexOf(`id="${id}"`) > panelHtml.indexOf(`id="${before}"`), `${id} at the head's end`);
  }
  assert.match(panelJs, /\['manageChatRefresh', \(\) => loadManage\(\)\], \['manageTaskRefresh', \(\) => loadManage\(\)\], \['manageFileRefresh', \(\) => loadManageFileView\(\)\]/);

  const t = tab({ data: { sessions: [chat()], tasks: [] } });
  const button = t.context.document.createElement('button');
  button.textContent = 'Refresh';
  let seen = null;
  await t.api.refreshManageList(button, async () => { seen = [button.disabled, button.textContent]; await t.api.loadManage(); });
  assert.deepEqual(seen, [true, 'Refreshing…']);
  assert.deepEqual([button.disabled, button.textContent], [false, 'Refresh']);
  assert.equal(t.sent.filter((m) => m.type === 'manage').length, 1, 'read once');

  // Pressed again while it reads: once.
  let release;
  const slow = () => new Promise((r) => { release = r; });
  const first = t.api.refreshManageList(button, slow);
  let second = 0;
  await t.api.refreshManageList(button, async () => { second += 1; });
  release();
  await first;
  assert.equal(second, 0);

  await assert.rejects(t.api.refreshManageList(button, async () => { throw new Error('gone'); }));
  assert.deepEqual([button.disabled, button.textContent], [false, 'Refresh'], 'pressable again after a failure');
});

/* ---------- Files → Downloads (D390) ---------- */

const pack = (over = {}) => ({
  stored: '20261112-210000-0123456789abcdef.zip', name: 'project.zip', path: '/h/.aida/downloads/20261112-210000-0123456789abcdef.zip',
  ext: 'zip', kind: 'zip', files: 12, skipped: 2, sources: ['/work/project'], bytes: 3 * 1048576, at: T0 - HOUR, missing: false,
  conversation: { id: 'c-b', title: 'Budget' }, ...over,
});

test('Files has an Uploads | Downloads switch; Downloads is read when chosen, and with every Manage read while it shows', async () => {
  const files = panelHtml.slice(panelHtml.indexOf('id="manageFilesPanel"'), panelHtml.indexOf('</section>', panelHtml.indexOf('id="manageFilesPanel"')));
  assert.deepEqual([...files.matchAll(/id="(manageFiles(?:Uploads|Downloads))"/g)].map((m) => m[1]), ['manageFilesUploads', 'manageFilesDownloads']);
  assert.match(files, /id="manageFilesUploads" type="button" aria-selected="true">Uploads</);

  const t = tab({ downloads: { files: [pack()], totalBytes: 3 * 1048576 } });
  t.api.setManageSection('files');
  await new Promise((r) => setImmediate(r));
  assert.ok(!t.sent.some((m) => m.type === 'downloads'), 'Uploads first, as before');
  await t.api.setManageFileView('downloads');
  assert.equal(t.api.fileView, 'downloads');
  assert.equal(t.ids.manageFilesDownloads.attrs['aria-selected'], 'true');
  assert.equal(t.ids.manageFilesUploads.attrs['aria-selected'], 'false');
  assert.equal(t.ids.manageFileTitle.textContent, 'Downloads');
  assert.match(t.ids.manageFileCaption.textContent, /pack_files.*\.aida\/downloads.*Delete removes the file/);
  assert.equal(fileRows(t).length, 1);
  assert.equal(t.ids.manageFileCount.textContent, '1 · 3.0 MB');
  const reads = t.sent.filter((m) => m.type === 'downloads').length;
  await t.api.loadManage();
  assert.equal(t.sent.filter((m) => m.type === 'downloads').length, reads + 1, 'read again with Manage');

  await t.api.setManageFileView('uploads');
  assert.equal(t.ids.manageFileTitle.textContent, 'Uploads');
});

test('a download row: name, size, time and what is in it, its conversation, Download and Copy path; no Preview', async () => {
  const t = tab({ downloads: { files: [pack(), pack({ stored: 'x.txt', name: 'notes.txt', kind: 'file', files: 1, skipped: 0, conversation: null })], totalBytes: 1 } });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  const [zip, file] = fileRows(t);
  assert.equal(zip.children[0].children[0].textContent, 'project.zip');
  assert.match(zip.children[0].children[0].title, /Made from:\n\/work\/project/);
  assert.match(zip.children[1].textContent, /^3\.0 MB · .+ · zip · 12 files · 2 left out$/);
  assert.match(file.children[1].textContent, / · file$/);
  const chip = zip.children[2].children[0];
  assert.equal(chip.textContent, 'Budget');
  await chip.handlers.click();
  assert.deepEqual(t.steps.slice(-2), [['open', 'c-b'], ['section', 'conversation']]);
  assert.equal(file.children[2].children[0].textContent, 'Its conversation is gone');
  assert.deepEqual(zip.children[3].children.map((b) => b.textContent), ['Download', 'Copy path']);
});

test('a picture generate_image made is a download too: said as a picture, with Preview from Downloads (D396)', async () => {
  const picture = pack({ stored: '20261113-090000-aa.png', name: 'a-blue-robot.png', ext: 'png', kind: 'image', files: null, skipped: 0, sources: [] });
  const t = tab({
    downloads: { files: [picture, pack()], totalBytes: 1 },
    replies: { downloadPreview: () => ({ ok: true, data: { mediaType: 'image/png', data: 'iVBORw0KGgo=' } }) },
  });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  const [row, zip] = fileRows(t);
  assert.match(row.children[1].textContent, / · picture$/);
  assert.deepEqual(row.children[3].children.map((b) => b.textContent), ['Preview', 'Download', 'Copy path']);
  assert.deepEqual(zip.children[3].children.map((b) => b.textContent), ['Download', 'Copy path'], 'a pack still has no Preview');
  await button(row, 'Preview').handlers.click();
  assert.deepEqual([t.sent.at(-1).type, t.sent.at(-1).body.stored], ['downloadPreview', '20261113-090000-aa.png']);
  assert.deepEqual(t.context.opened, [{ data: 'iVBORw0KGgo=', type: 'image/png' }]);
});

test('a download is fetched by its own one-use link, under its name', async () => {
  const t = tab({
    downloads: { files: [pack()], totalBytes: 1 },
    replies: { downloadLink: () => ({ ok: true, data: { url: 'http://127.0.0.1:8787/uploads/download/def' } }) },
  });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  await button(fileRows(t)[0], 'Download').handlers.click();
  assert.deepEqual([t.sent.at(-1).type, t.sent.at(-1).body.stored], ['downloadLink', '20261112-210000-0123456789abcdef.zip']);
  assert.deepEqual(t.context.clicked, [{ href: 'http://127.0.0.1:8787/uploads/download/def', target: '_blank', download: 'project.zip' }]);
});

test('Delete on a download takes two presses, says the file goes, removes it and reads the list again', async () => {
  const t = tab({ downloads: { files: [pack()], totalBytes: 1 } });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  const del = button(fileRows(t)[0], 'Delete');
  assert.match(del.title, /Remove the file/);
  await del.handlers.click();
  assert.equal(del.textContent, 'Confirm delete — removes the file');
  assert.ok(!t.sent.some((m) => m.type === 'downloadDelete'));
  const reads = t.sent.filter((m) => m.type === 'downloads').length;
  await del.handlers.click();
  assert.equal(t.sent.find((m) => m.type === 'downloadDelete')?.body.stored, '20261112-210000-0123456789abcdef.zip');
  assert.equal(t.sent.filter((m) => m.type === 'downloads').length, reads + 1);
});

test('Downloads is searched by name, conversation and what went into it; empty and no-match are said', async () => {
  const t = tab({ downloads: { files: [pack(), pack({ stored: 'y.zip', name: 'logs.zip', sources: ['/var/log/app'], conversation: { id: 'c-c', title: 'Ops' } })], totalBytes: 2 } });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  for (const [query, names] of [['budget', ['project.zip']], ['var log', ['logs.zip']], ['ops logs', ['logs.zip']], ['zip', ['project.zip', 'logs.zip']]]) {
    t.api.search = { chats: '', tasks: '', files: query };
    t.api.renderManageFiles();
    assert.deepEqual(fileRows(t).map((r) => r.children[0].children[0].textContent), names, query);
  }
  t.api.search = { chats: '', tasks: '', files: 'nothing-like-it' };
  t.api.renderManageFiles();
  assert.equal(t.ids.manageFileList.textContent, 'No download matches “nothing-like-it”.');

  const empty = tab();
  empty.api.setManageSection('files');
  await empty.api.setManageFileView('downloads');
  assert.match(empty.ids.manageFileList.textContent, /^No downloads yet/);
});

test('a chat\'s pack card: its name and what it is, then Download, Show in Files and Copy path', async () => {
  const t = tab({
    downloads: { files: [pack()], totalBytes: 1 },
    replies: { downloadLink: () => ({ ok: true, data: { url: 'http://x/uploads/download/1' } }) },
  });
  const card = t.api.packCard({ stored: 's.zip', path: '/h/.aida/downloads/s.zip', name: 'project.zip', kind: 'zip', files: 3, bytes: 2048, skipped: 0 });
  assert.equal(card.dataset.stored, 's.zip');
  assert.equal(card.children[0].textContent, 'project.zip');
  assert.equal(card.children[1].textContent, 'zip · 3 files · 2.0 KB');
  assert.deepEqual(card.children[2].children.map((b) => b.textContent), ['Download', 'Show in Files', 'Copy path']);
  await card.children[2].children[0].handlers.click();
  assert.equal(t.context.clicked.at(-1).download, 'project.zip');
  await card.children[2].children[1].handlers.click();
  assert.deepEqual(t.steps.at(-1), ['view', 'manage']);
  assert.equal(t.api.section, 'files');
  assert.equal(t.api.fileView, 'downloads');
  assert.equal(t.ids.manageFileSearch.value, 'project.zip', 'found by its name');
  assert.equal(t.api.search.files, 'project.zip');
  await card.children[2].children[2].handlers.click(card.children[2].children[2]);
  assert.deepEqual(t.context.copied, ['/h/.aida/downloads/s.zip']);

  const one = t.api.packCard({ stored: 'n.txt', name: 'notes.txt', kind: 'file', files: 1, bytes: 5 });
  assert.equal(one.children[1].textContent, 'file · 5 B');
  assert.deepEqual(one.children[2].children.map((b) => b.textContent), ['Download', 'Show in Files'], 'no path, no Copy path');
});

test('a pack in progress says how far it has got', () => {
  const t = tab();
  assert.equal(t.api.packProgressLine({ bytes: 1288490189, totalBytes: 3650722202, files: 120, totalFiles: 3410 }), 'Packing · 1.2 GB of 3.4 GB · 120 of 3,410 files');
  assert.equal(t.api.packProgressLine({ bytes: 512, totalBytes: 2048, files: 0, totalFiles: 1 }), 'Packing · 512 bytes of 2 KB');
});

test('leaving a Manage tab empties its search box and draws its list whole; a view inside a tab keeps it (D412)', async () => {
  const t = tab({
    data: { sessions: [chat(), chat({ id: 'c-b', title: 'Budget' })], tasks: [] },
    uploads: { files: [], totalBytes: 0 },
    downloads: { files: [pack(), pack({ stored: 'x.txt', name: 'notes.txt' })], totalBytes: 1 },
  });
  await t.api.loadManage();
  t.ids.manageChatSearch.value = 'budget';
  t.api.search = { ...t.api.search, chats: 'budget' };
  t.api.renderManage();
  assert.equal(t.chats().length, 1);

  t.api.setManageSection('tasks');
  assert.equal(t.ids.manageChatSearch.value, '');
  assert.equal(t.api.search.chats, '');
  assert.equal(t.chats().length, 2, 'drawn whole, ready for coming back');

  // Inside Files, Uploads ↔ Downloads keeps what is typed.
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  t.ids.manageFileSearch.value = 'notes';
  t.api.search = { ...t.api.search, files: 'notes' };
  t.api.renderManageFiles();
  assert.equal(fileRows(t).length, 1);
  await t.api.setManageFileView('uploads');
  await t.api.setManageFileView('downloads');
  assert.equal(t.ids.manageFileSearch.value, 'notes');
  assert.equal(fileRows(t).length, 1);

  // The same tab again is no switch.
  t.api.setManageSection('files');
  assert.equal(t.api.search.files, 'notes');

  t.api.setManageSection('chats');
  assert.equal(t.ids.manageFileSearch.value, '');
  assert.equal(t.api.search.files, '');
  assert.equal(fileRows(t).length, 2);
});

test('Show in Files still lands on its pack after the switch has emptied the box (D412)', async () => {
  const t = tab({ downloads: { files: [pack(), pack({ stored: 'x.txt', name: 'notes.txt' })], totalBytes: 1 } });
  t.ids.manageChatSearch.value = 'x';
  t.api.search = { ...t.api.search, chats: 'x' };
  await t.api.showPackInFiles({ name: 'notes.txt' });
  assert.equal(t.ids.manageChatSearch.value, '');
  assert.equal(t.ids.manageFileSearch.value, 'notes.txt');
  assert.equal(fileRows(t).length, 1);
});

test('the Manage tabs empty their search on a switch; the views inside them do not (D412)', () => {
  const body = source('setManageSection');
  assert.match(body, /if \(left !== name\) clearManageSearch\(left\);/);
  for (const view of ['setManageFileView', 'setManageMemoryView', 'setManageTaskView']) {
    assert.doesNotMatch(source(view), /clearManageSearch|manageSearch = /, `${view} keeps the search`);
  }
});

test('Chat List: a conversation working as an agent says for whom, and amber still wins while it compacts (D445)', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', updatedAt: T0, running: true, workingFor: { id: 'c-p', title: 'Planning' } }),
        chat({ id: 'c-b', updatedAt: T0 - 1, compacting: true, workingFor: { id: 'c-p', title: 'Planning' } }),
        chat({ id: 'c-c', updatedAt: T0 - 2, running: true }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const row = (id) => t.chats().find((r) => r.dataset.session === id);
  const working = row('c-a');
  assert.equal(working.classList.contains('is-agent'), true);
  assert.equal(working.querySelector('.manage-when').textContent, 'working for Planning');
  assert.equal(working.querySelector('.manage-dot').title, 'Working as an agent for “Planning”');
  const summing = row('c-b');
  assert.deepEqual(['is-agent', 'is-compacting'].map((c) => summing.classList.contains(c)), [false, true]);
  assert.equal(summing.querySelector('.manage-when').textContent, 'compacting for Planning');
  assert.match(summing.querySelector('.manage-dot').title, /after its task for “Planning”/);
  const own = row('c-c');
  assert.equal(own.classList.contains('is-agent'), false);
  assert.equal(own.querySelector('.manage-when').textContent, 'running now');

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const agentRule = css.indexOf('.manage-chat.is-agent .manage-dot {');
  assert.match(css.slice(agentRule, agentRule + 80), /background: var\(--ansi-blue\);/, 'blue, its own colour');
  assert.ok(agentRule > css.indexOf('.manage-chat.is-running .manage-dot {'), 'its colour wins over running');
  assert.ok(agentRule < css.indexOf('.manage-chat.is-compacting .manage-dot {'), 'and amber over it');
});

test('Chat List: something waiting in a queue turns the dot yellow, over green and blue, under amber (D624)', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', updatedAt: T0, waiting: 2 }),
        chat({ id: 'c-b', updatedAt: T0 - 1, running: true, waiting: 1 }),
        chat({ id: 'c-c', updatedAt: T0 - 2, workingFor: { id: 'c-p', title: 'Planning' }, waiting: 1 }),
        chat({ id: 'c-d', updatedAt: T0 - 3, compacting: true, waiting: 1 }),
        chat({ id: 'c-e', updatedAt: T0 - 4, running: true, waiting: 0 }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const row = (id) => t.chats().find((r) => r.dataset.session === id);
  assert.deepEqual(['c-a', 'c-b', 'c-c', 'c-d', 'c-e'].map((id) => row(id).classList.contains('is-queued')), [true, true, true, false, false]);
  assert.equal(row('c-a').querySelector('.manage-dot').title, 'Idle · 2 waiting in its queue');
  assert.equal(row('c-b').querySelector('.manage-dot').title, 'A turn is running · 1 waiting in its queue');
  assert.match(row('c-d').querySelector('.manage-dot').title, /^Compacting: .* · 1 waiting in its queue$/);
  assert.equal(row('c-e').querySelector('.manage-dot').title, 'A turn is running');

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const at = css.indexOf('.manage-chat.is-queued .manage-dot {');
  assert.match(css.slice(at, at + 90), /background: var\(--queued\);/);
  assert.ok(at > css.indexOf('.manage-chat.is-agent .manage-dot {') && at > css.indexOf('.manage-chat.is-running .manage-dot {'));
  assert.ok(at < css.indexOf('.manage-chat.is-compacting .manage-dot {'));
  const ui = readFileSync(new URL('../../extension/ui.css', import.meta.url), 'utf8');
  assert.equal(ui.match(/--queued: #/g).length, 2, 'light and dark');
});

test('a row says how many tokens the conversation has spent, with in and out on hover; nothing when none was counted (D460)', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', title: 'A', updatedAt: T0, spent: { in: 1_180_402, out: 61_377, total: 1_241_779, replies: 38 } }),
        chat({ id: 'c-b', title: 'B', updatedAt: T0 - HOUR, spent: { in: 0, out: 0, total: 5_120, replies: 1 } }),
        chat({ id: 'c-c', title: 'C', updatedAt: T0 - 2 * HOUR }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const [a, b, c] = t.chats();
  const line = a.querySelector('.manage-spent');
  assert.equal(line.textContent, '1,241,779 tokens spent');
  assert.equal(line.title, 'In 1,180,402 · Out 61,377 · 38 replies');
  assert.equal(a.children.indexOf(line), 2, 'between the model line and the chips');
  assert.equal(b.querySelector('.manage-spent').title, '1 reply', 'a local model: how far it moved, no in and out');
  assert.equal(c.querySelector('.manage-spent'), null, 'nothing counted, nothing drawn');
});

test('a row counting down to its idle summary says how long is left, and only when nothing else is going on (D476)', async () => {
  const t = tab({
    data: {
      sessions: [
        chat({ id: 'c-a', updatedAt: T0, compactInMs: 552_000 }),
        chat({ id: 'c-b', updatedAt: T0 - 1 }),
        chat({ id: 'c-c', updatedAt: T0 - 2, compactInMs: 60_000, running: true }),
        chat({ id: 'c-d', updatedAt: T0 - 3, compactInMs: 60_000, compacting: true, idleCompacting: true }),
        chat({ id: 'c-e', updatedAt: T0 - 4, compactInMs: 60_000, workingFor: { id: 'c-p', title: 'Planning' } }),
      ],
      tasks: [],
    },
  });
  await t.api.loadManage();
  const row = (id) => t.chats().find((r) => r.dataset.session === id);
  const when = row('c-a').querySelector('.manage-when');
  const [clock] = when.children;
  assert.equal(clock.className, 'idle-countdown');
  assert.match(clock.textContent, /^ · idle compact in 9:1[12]$/);
  assert.equal(clock.title, 'idle title');
  assert.ok(Math.abs(Number(clock.dataset.due) - (Date.now() + 552_000)) < 2_000, 'when it runs out, for the clock');
  assert.equal(row('c-b').querySelector('.idle-countdown'), null, 'none without a countdown');
  assert.equal(row('c-c').querySelector('.idle-countdown'), null, 'none while a turn runs');
  assert.equal(row('c-d').querySelector('.manage-when').textContent, 'compacting (idle)');
  assert.equal(row('c-d').querySelector('.idle-countdown'), null);
  assert.equal(row('c-e').querySelector('.idle-countdown'), null, 'none while it works for another');
});

test('the countdowns\' clock runs only while one is on screen, redraws only them, and stops itself (D476)', () => {
  const source2 = (name) => {
    const at = panelJs.indexOf(`function ${name}(`);
    return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
  };
  const spans = [];
  const intervals = [];
  let cleared = 0;
  const document = { querySelectorAll: (sel) => (sel === '.idle-countdown' ? spans : []) };
  const lifted = new Function('document', 'setInterval', 'clearInterval', `
    let idleCountdownTimer = null;
    ${source2('countdownClock')}
    ${source2('idleCountdownText')}
    ${source2('tickIdleCountdowns')}
    return { tickIdleCountdowns, idleCountdownText, running: () => idleCountdownTimer };
  `)(document, (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, () => { cleared += 1; });
  lifted.tickIdleCountdowns();
  assert.equal(intervals.length, 0, 'nothing on screen, no clock');
  const due = Date.now() + 65_000;
  const shown = { isConnected: true, offsetParent: {}, dataset: { due: String(due) }, textContent: '' };
  const hidden = { isConnected: true, offsetParent: null, dataset: { due: String(due) }, textContent: 'left alone' };
  spans.push(shown, hidden);
  lifted.tickIdleCountdowns();
  lifted.tickIdleCountdowns();
  assert.equal(intervals.length, 1, 'one clock');
  assert.equal(intervals[0].ms, 1_000);
  intervals[0].fn();
  assert.match(shown.textContent, /^ · idle compact in 1:0[45]$/);
  assert.equal(hidden.textContent, 'left alone', 'a hidden one is not drawn');
  assert.equal(lifted.idleCountdownText(Date.now() - 1), '', 'run out: nothing, until the agent says it is written');
  spans.length = 0;
  intervals[0].fn();
  assert.equal(cleared, 1, 'stopped with none left');
  assert.equal(lifted.running(), null);
  // Started by both places that draw one: Manage's list and Overview's Now.
  assert.match(source2('renderManage'), /chats\.replaceChildren\(\.\.\.found\.map\(manageChatRow\)\);[\s\S]*?tickIdleCountdowns\(\);\n  \}/);
  assert.match(source2('paintNowLines'), /\}\)\);\n  tickIdleCountdowns\(\);\n\}/);
});

test('Chat List\'s Models ticks line up at the narrowest width: each box its own size, the name the rest (D543)', () => {
  // Seen in a headless Chrome at 345px: unset, each box stretched like a text
  // field and every row sat differently.
  assert.match(panelCss, /\.manage-model-tick input\[type="checkbox"\] \{ width: auto; flex: 0 0 auto; margin: 0; align-self: center; \}/);
  assert.match(panelCss, /\.manage-model-tick > span:not\(\.section-count\) \{ flex: 1 1 auto; min-width: 0; text-align: left; \}/);
});

test('the Scheduler List says what a next task runs after, by its number there (D567)', async () => {
  const t = tab({
    data: {
      sessions: [chat({ id: 'c-a', title: 'A' })],
      tasks: [
        task({ id: 't-1', at: T0 + HOUR, next: T0 + HOUR, provider: null, model: null, then: 't-2' }),
        task({ id: 't-2', when: 'next', at: null, next: null, provider: null, model: null, after: 't-1' }),
        task({ id: 't-3', when: 'next', at: null, next: null, provider: null, model: null, after: null }),
      ],
    },
  });
  await t.api.loadManage();
  // Queue lists what has a time to fire at: a next task has none of its own.
  assert.deepEqual(t.tasks().map((r) => r.dataset.task), ['t-1']);
  t.api.setManageTaskView('bychat');
  const rows = t.tasks().map((r) => [r.dataset.task, r.querySelector('.manage-task-kind').textContent, r.querySelector('.manage-task-next').textContent]);
  assert.deepEqual(rows.map(([id, kind]) => [id, kind]), [['t-1', 'Prompt · once'], ['t-2', 'Prompt · next after #t1'], ['t-3', 'Prompt · next after nothing']]);
  assert.equal(rows[1][2], 'when the one before ends');
  assert.equal(rows[2][2], 'nothing ahead');
});

test('D661: a single file packed has Preview too, as an upload has; an SVG and a zip have none', async () => {
  const log = pack({ stored: '20261229-090000-bb.pdf', name: 'report.pdf', ext: 'pdf', kind: 'file', files: 1, skipped: 0, sources: ['/tmp/build.log'] });
  const svg = pack({ stored: '20261229-090100-cc.svg', name: 'boat.svg', ext: 'svg', kind: 'file', files: 1, skipped: 0, sources: ['/tmp/boat.svg'] });
  const t = tab({
    downloads: { files: [log, svg, pack()], totalBytes: 1 },
    replies: { downloadPreview: () => ({ ok: true, data: { mediaType: 'application/pdf', data: 'JVBERi0=' } }) },
  });
  t.api.setManageSection('files');
  await t.api.setManageFileView('downloads');
  const [row, svgRow, zip] = fileRows(t);
  assert.deepEqual(row.children[3].children.map((b) => b.textContent), ['Preview', 'Download', 'Copy path']);
  assert.match(button(row, 'Preview').title, /a picture, text or a PDF, at any size/);
  assert.deepEqual(svgRow.children[3].children.map((b) => b.textContent), ['Download', 'Copy path'], 'an SVG is never opened as a page');
  assert.deepEqual(zip.children[3].children.map((b) => b.textContent), ['Download', 'Copy path']);
  await button(row, 'Preview').handlers.click();
  assert.deepEqual([t.sent.at(-1).type, t.sent.at(-1).body.stored], ['downloadPreview', '20261229-090000-bb.pdf']);
  assert.deepEqual(t.context.opened, [{ data: 'JVBERi0=', type: 'application/pdf' }]);
});
