import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * The panel's Scheduler tab, lifted out of panel.js and run (D139) against a
 * small stand-in for the DOM: enough tree for `insertBefore`, focus and the
 * handful of selectors the tab uses, and a clock the test moves.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

/* ---------- a DOM, as much of one as this tab touches ---------- */

function makeDocument() {
  const doc = { activeElement: null };
  const matches = (n, sel) => {
    // `.a`, `.a.b`, `tag`, `.a[data-x="y"]`
    const m = /^([a-z]+)?((?:\.[\w-]+)*)(?:\[data-([\w-]+)="([^"]*)"\])?$/.exec(sel);
    if (!m) throw new Error(`selector not supported here: ${sel}`);
    const [, tag, classes, dataKey, dataValue] = m;
    if (tag && n.tag !== tag) return false;
    for (const c of classes.split('.').filter(Boolean)) if (!n.classList.contains(c)) return false;
    if (dataKey && n.dataset[dataKey.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] !== dataValue) return false;
    return true;
  };
  const descendants = (n) => n.children.flatMap((k) => [k, ...descendants(k)]);
  const query = (root, selector) => {
    if (selector.startsWith(':scope > ')) return root.children.filter((k) => matches(k, selector.slice(9)));
    const parts = selector.split(' ');
    let pool = [root];
    for (const part of parts) pool = pool.flatMap((p) => descendants(p).filter((d) => matches(d, part)));
    return pool;
  };
  function node(tag) {
    const n = {
      tag,
      className: '',
      textContent: '',
      title: '',
      type: '',
      value: '',
      placeholder: '',
      rows: 0,
      step: '',
      disabled: false,
      dataset: {},
      children: [],
      parentNode: null,
      attrs: {},
      handlers: {},
      classList: {
        add(c) { if (!n.classList.contains(c)) n.className = [n.className, c].filter(Boolean).join(' '); },
        remove(c) { n.className = n.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains(c) { return n.className.split(' ').includes(c); },
        toggle(c, on) { if (on) n.classList.add(c); else n.classList.remove(c); },
      },
      get firstChild() { return n.children[0] ?? null; },
      get nextSibling() {
        const kids = n.parentNode?.children ?? [];
        return kids[kids.indexOf(n) + 1] ?? null;
      },
      append(...kids) { for (const k of kids) n.insertBefore(k, null); },
      replaceChildren(...kids) { for (const k of [...n.children]) k.remove(); n.append(...kids); },
      insertBefore(kid, before) {
        if (kid.parentNode) kid.remove();
        // Moving a node out of the tree takes its focus, as a browser does.
        const at = before ? n.children.indexOf(before) : n.children.length;
        n.children.splice(at, 0, kid);
        kid.parentNode = n;
        return kid;
      },
      remove() {
        if (!n.parentNode) return;
        if (n.contains(doc.activeElement)) doc.activeElement = null;
        n.parentNode.children = n.parentNode.children.filter((k) => k !== n);
        n.parentNode = null;
      },
      contains(other) {
        for (let p = other; p; p = p.parentNode) if (p === n) return true;
        return false;
      },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      getAttribute(k) { return n.attrs[k] ?? null; },
      addEventListener(type, fn) { n.handlers[type] = fn; },
      removeEventListener(type, fn) { if (n.handlers[type] === fn) delete n.handlers[type]; },
      // Rows 100 px tall, stacked in the order they stand.
      getBoundingClientRect() {
        const i = n.parentNode ? n.parentNode.children.indexOf(n) : 0;
        return { top: i * 100, height: 100, bottom: i * 100 + 100 };
      },
      focus() { doc.activeElement = n; },
      querySelector(selector) { return query(n, selector)[0] ?? null; },
      querySelectorAll(selector) { return query(n, selector); },
    };
    return n;
  }
  doc.createElement = node;
  return doc;
}

/* ---------- the tab, lifted ---------- */

const LIFTED = [
  'toLocalInput', 'fromLocalInput', 'firedLabel', 'nextLabel', 'paintTaskShape', 'taskProblem', 'paintTaskStatus',
  'modelTitle', 'chosenText', 'hoverTitle', 'taskModelKey', 'taskModelSelect', 'taskAgyWarning',
  'effortOptionsFor', 'taskTuning', 'paintTaskTuning', 'taskTuningFields',
  'decideTask', 'taskSelect', 'taskOrderKey', 'readTaskOrder', 'writeTaskOrder', 'orderedTasks', 'numberTasks',
  'saveTaskOrderFromRows', 'placeTaskRow', 'startTaskDrag', 'moveTaskRow', 'taskRow',
  'renderScheduler', 'foldSchedulerAbout', 'taskChainName', 'paintTaskLinks', 'showTaskParent', 'scheduleTaskSave', 'flushTaskRow', 'replaceTask', 'saveTaskRow',
  'sendTaskNow', 'copyTask', 'removeTask', 'autoTicks', 'renderAutoTicks', 'ticked', 'renderHeldNotes',
];

const PROVIDERS = [
  { name: 'codex', model: 'gpt-x', models: ['gpt-x', 'gpt-y'] },
  { name: 'claude', model: 'opus', models: ['opus'] },
];

function tab({ tasks = [], limit = 20, replies = {}, storage = new Map(), providers = PROVIDERS } = {}) {
  const document = makeDocument();
  const ids = {};
  for (const id of ['schedulerList', 'schedulerCount', 'schedulerAdd']) ids[id] = document.createElement(id === 'schedulerAdd' ? 'button' : 'div');
  // The help's fold (D566), shut as the page has it.
  ids.schedulerAbout = Object.assign(document.createElement('details'), { open: false });
  const sent = [];
  const timers = new Map();
  let nextTimer = 1;
  const context = {
    document,
    el: (id) => ids[id] ?? null,
    MSG: {
      SCHEDULER_LIST: 'list', SCHEDULER_ADD: 'add', SCHEDULER_PATCH: 'patch',
      SCHEDULER_COPY: 'copy', SCHEDULER_SEND_NOW: 'now', SCHEDULER_REMOVE: 'remove',
      EXEC_DECISION: 'decide',
    },
    send: async (type, body) => {
      sent.push({ type, body });
      const reply = replies[type];
      return typeof reply === 'function' ? reply(body) : (reply ?? { ok: true, data: {} });
    },
    explainReply: (res) => res.detail ?? res.error ?? 'failed',
    showError: (host, text) => { host.textContent = text ?? ''; host.classList.toggle('has-error', Boolean(text)); },
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    localStorage: storage === null
      ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
      : { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    JSON,
    Date,
    Number,
    String,
    Map,
    Object,
    Array,
    Boolean,
    // The chat picker's list, stood in for (D363).
    providerCache: providers,
    chatChoices: (list) => list.flatMap((p) => p.models.map((m) => ({ provider: p.name, model: m, label: `${p.name} · ${m}` }))),
    choiceKey: (c) => `${c.provider}::${c.model}`,
    // Its own cases are in sub-enabled.test.js (D496).
    unofferedNote: () => ' — unavailable',
    SUB_TYPES: new Set(['codex', 'claude', 'antigravity']),
    displayChoiceLabel: (key) => key.replace('::', ' · ').replace(/ · $/, ''),
    Option: function Option(text, value) { return Object.assign(document.createElement('option'), { textContent: text, value }); },
  };
  const script = `
    let session = { id: 'c-open-0001' };
    let selectedProvider = 'codex';
    let schedulerTasks = [];
    const PING_TEXT = 'ping';
    let schedulerFor = 'c-open-0001';
    let schedulerLimit = 20;
    let schedulerShells = { options: [{ id: 'bash', label: 'bash 5.2' }, { id: 'powershell', label: 'PowerShell 7' }], defaultId: 'bash' };
    let draftTask = null;
    let draftSaving = false;
    let schedulerAboutFor = null;
    let schedulerAboutHas = null;
    const taskTimers = new Map();
    ${LIFTED.map(source).join('\n')}
    ({
      ${LIFTED.join(', ')},
      get tasks() { return schedulerTasks; },
      set tasks(v) { schedulerTasks = v; },
      set limit(v) { schedulerLimit = v; },
      set draft(v) { draftTask = v; },
      set session(v) { session = v; },
      set loadedFor(v) { schedulerFor = v; },
      get draft() { return draftTask; },
    })`;
  const api = runInNewContext(script, context);
  api.tasks = tasks;
  api.limit = limit;
  const list = ids.schedulerList;
  return {
    api,
    document,
    storage,
    sent,
    ids,
    list,
    rows: () => list.querySelectorAll(':scope > .task-row'),
    row: (id) => list.querySelectorAll(':scope > .task-row').find((r) => r.dataset.task === id),
    /** Run every pending timer, as 500 ms of quiet would. */
    async quiet() {
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        await t.fn();
      }
    },
    pending: () => timers.size,
  };
}

const HOUR = 3_600_000;
const task = (over = {}) => ({
  id: 't-a-0001', sessionId: 'c-open-0001', kind: 'prompt', text: 'summarise', shell: null, when: 'at', at: Date.now() + HOUR, cron: null, next: null, approval: null,
  createdAt: 1, updatedAt: 1, firedFor: null, lastFiredAt: null, lastError: null, state: null, ...over,
});

/* ---------- the tests ---------- */

test('the Scheduler tab sits directly left of Overview, and its section follows Memory', () => {
  const bar = panelHtml.slice(panelHtml.indexOf('<nav class="chat-tabs"'), panelHtml.indexOf('</nav>', panelHtml.indexOf('<nav class="chat-tabs"')));
  const tabs = [...bar.matchAll(/id="chatTab(\w+)"/g)].map((m) => m[1]);
  assert.equal(tabs[tabs.indexOf('Overview') - 1], 'Scheduler');
  assert.match(panelJs, /\['scheduler', 'chatTabScheduler', 'chatSchedulerPanel'\],\n {2}\['overview'/);
  // Opening the tab reads the open conversation's tasks.
  assert.match(panelJs, /if \(name === 'scheduler'\) loadScheduler\(\);/);
});

test('each row: kind, shell, when; the text; the time or cron line; chip, Send now, Copy, ×', () => {
  const t = tab({ tasks: [task()] });
  t.api.renderScheduler();
  const [row] = t.rows();
  const prompt = row.querySelector('.task-prompt');
  const when = row.querySelector('.task-time');
  assert.equal(prompt.tag, 'textarea');
  assert.equal(prompt.rows, 4, 'four lines tall');
  assert.equal(prompt.value, 'summarise');
  assert.equal(when.type, 'datetime-local');
  assert.equal(when.step, '1', 'to the second');
  const actions = row.querySelector('.task-actions').children.map((c) => c.className.split(' ').find((k) => k.startsWith('task-')));
  assert.deepEqual(actions, ['task-by', 'task-chip', 'task-send', 'task-copy', 'task-remove']);
  assert.equal(row.querySelector('.task-by').hidden, true, 'a task the user added says nothing about who');
  const head = row.querySelector('.task-head').children.map((c) => c.className);
  assert.deepEqual(head, ['task-handle', 'task-enabled', 'task-kind', 'task-shell', 'task-when', 'linky task-up', 'linky task-down']);
  const timing = row.querySelector('.task-timing').children.map((c) => c.className);
  // A next task's "After" line stands where the time would (D567).
  // A command's Show window last, at the right (D595).
  assert.deepEqual(timing, ['task-time', 'task-cron', 'task-next', 'task-after', 'task-window']);
  assert.deepEqual(row.children.map((c) => c.className), ['task-head', 'task-sendwith', 'task-desc', 'task-timing', 'task-prompt', 'task-then', 'task-actions'],
    'the head, the model line, the description, the timing, the text, what runs next, the actions; nothing else');
});

test('a task the model added says so beside its fire-time chip (D313)', () => {
  const t = tab({ tasks: [task({ createdBy: { by: 'model', turnId: 'n-1' } }), task({ id: 't-b-0002', kind: 'command', createdBy: { by: 'model' } })] });
  t.api.renderScheduler();
  const [prompt, command] = t.rows();
  const by = prompt.querySelector('.task-by');
  assert.equal(by.hidden, false);
  assert.equal(by.textContent, 'Added by the model');
  assert.match(command.querySelector('.task-by').title, /stays off until you turn it on/);
  assert.match(prompt.querySelector('.task-chip').textContent, /\S/, 'the fire-time chip is still its own');
  assert.notEqual(prompt.querySelector('.task-chip'), by);
});

test('a command the model switched on says so, and why it could (D479)', () => {
  const armedBy = { by: 'model', origin: 'hosted' };
  const t = tab({ tasks: [
    task({ kind: 'command', createdBy: { by: 'model' }, armedBy }),
    task({ id: 't-b-0002', kind: 'command', createdBy: { by: 'model' }, armedBy, enabled: false }),
  ] });
  t.api.renderScheduler();
  const [on, off] = t.rows();
  assert.equal(on.querySelector('.task-by').textContent, 'Switched on by the model');
  assert.match(on.querySelector('.task-by').title, /shell settings let it run without asking[\s\S]*checked against them again when it fires/);
  assert.equal(off.querySelector('.task-by').textContent, 'Added by the model', 'switched off: nobody\'s yes');
});

test('the chip shows the last fire time, or never, and red with the reason on a failure', () => {
  const fired = new Date(2026, 9, 6, 14, 3, 22).getTime();
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', lastFiredAt: fired }), task({ id: 't-c-0003', lastFiredAt: fired, lastError: 'no model' })] });
  t.api.renderScheduler();
  const chip = (id) => t.row(id).querySelector('.task-chip');
  assert.equal(chip('t-a-0001').textContent, 'never');
  assert.equal(chip('t-b-0002').textContent, '2026-10-06 (Tue) 14:03:22');
  assert.equal(chip('t-b-0002').classList.contains('is-error'), false);
  assert.equal(chip('t-c-0003').classList.contains('is-error'), true);
  assert.match(chip('t-c-0003').title, /no model/);
});

test('Send now reads Queued or Sending, and is off, while an entry waits or runs', () => {
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', state: 'queued' }), task({ id: 't-c-0003', state: 'running' })] });
  t.api.renderScheduler();
  const now = (id) => t.row(id).querySelector('.task-send');
  assert.deepEqual([now('t-a-0001').textContent, now('t-a-0001').disabled], ['Send now', false]);
  assert.deepEqual([now('t-b-0002').textContent, now('t-b-0002').disabled], ['Queued', true]);
  assert.deepEqual([now('t-c-0003').textContent, now('t-c-0003').disabled], ['Sending', true]);
});

test('edits save after 500 ms of quiet, once, with only what changed', async () => {
  const t = tab({ tasks: [task()], replies: { patch: (body) => ({ ok: true, data: task({ text: body.text }) }) } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const prompt = row.querySelector('.task-prompt');
  prompt.value = 'summ';
  prompt.handlers.input();
  prompt.value = 'summarise the repo';
  prompt.handlers.input();
  assert.equal(t.sent.length, 0, 'nothing while typing');
  assert.equal(t.pending(), 1, 'one save pending, the earlier one replaced');
  await t.quiet();
  // As JSON: the body was built inside the vm, so its prototype is that realm's.
  assert.equal(JSON.stringify(t.sent), JSON.stringify([{ type: 'patch', body: { id: 't-a-0001', text: 'summarise the repo' } }]));
  // And the debounce is 500 ms.
  assert.match(source('scheduleTaskSave'), /setTimeout\(\(\) => saveTaskRow\(row\), 500\)/);
});

test('a refused time says why and puts the stored time back', async () => {
  const stored = task();
  const t = tab({ tasks: [stored], replies: { patch: { ok: false, error: 'invalid_time', detail: 'The time must be a moment in milliseconds.' } } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const when = row.querySelector('.task-time');
  when.value = '2001-01-01T00:00:00';
  when.handlers.input();
  await t.quiet();
  assert.equal(row.querySelector('.task-error').textContent, 'The time must be a moment in milliseconds.');
  assert.equal(when.value, t.api.toLocalInput(stored.at));
});

test('a new row is not saved until its prompt has words, then is added to its own conversation', async () => {
  const t = tab({ replies: { add: (body) => ({ ok: true, data: task({ id: 't-new-0001', text: body.text, at: body.at, sessionId: body.sessionId }) }) } });
  const at = Date.now() + 60_000;
  t.api.draft = { id: null, sessionId: 'c-open-0001', kind: 'prompt', text: '', shell: null, when: 'at', at, cron: null, lastFiredAt: null, lastError: null, state: null };
  t.api.renderScheduler();
  const row = t.row('draft');
  assert.ok(row, 'drawn');
  assert.equal(row.querySelector('.task-send').disabled, true, 'nothing to send yet');
  assert.equal(t.ids.schedulerAdd.disabled, true, 'one new row at a time');

  const prompt = row.querySelector('.task-prompt');
  prompt.focus();
  prompt.handlers.input();
  await t.quiet();
  assert.equal(t.sent.length, 0, 'an empty prompt is never sent');

  prompt.value = 'check the build';
  prompt.handlers.input();
  await t.quiet();
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].type, 'add');
  assert.equal(t.sent[0].body.sessionId, 'c-open-0001');
  assert.equal(t.sent[0].body.text, 'check the build');
  assert.equal(t.sent[0].body.kind, 'prompt');
  assert.equal(t.sent[0].body.when, 'at');
  // The same row became the task's, and kept its focus.
  assert.equal(row.dataset.task, 't-new-0001');
  assert.equal(t.rows().length, 1);
  assert.equal(t.document.activeElement, prompt);
});

test('Add is disabled at the limit, and so is Copy', () => {
  const t = tab({ tasks: [task(), task({ id: 't-b-0002' })], limit: 2 });
  t.api.renderScheduler();
  assert.equal(t.ids.schedulerAdd.disabled, true);
  assert.match(t.ids.schedulerAdd.title, /At most 2/);
  assert.equal(t.row('t-a-0001').querySelector('.task-copy').disabled, true);
  assert.equal(t.ids.schedulerCount.textContent, '2 tasks');
});

test('a row being typed in is not overwritten from outside until it loses focus', () => {
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', text: 'other' })] });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const prompt = row.querySelector('.task-prompt');
  prompt.focus();
  prompt.value = 'what I am typing';

  // Another device edits it, and it fires.
  t.api.tasks = [task({ text: 'from elsewhere', lastFiredAt: Date.now() }), task({ id: 't-b-0002', text: 'other, edited' })];
  t.api.renderScheduler();
  assert.equal(t.row('t-a-0001'), row, 'the same row, not a new one');
  assert.equal(t.document.activeElement, prompt, 'focus kept');
  assert.equal(prompt.value, 'what I am typing', 'the typing kept');
  assert.notEqual(row.querySelector('.task-chip').textContent, 'never', 'the chip still moves');
  assert.equal(t.row('t-b-0002').querySelector('.task-prompt').value, 'other, edited', 'other rows redraw');

  // Focus leaves: the stored text is drawn again.
  t.document.activeElement = null;
  t.api.renderScheduler();
  assert.equal(prompt.value, 'from elsewhere');
});

test('Send now saves what is typed first, so it sends that', async () => {
  const t = tab({
    tasks: [task()],
    replies: {
      patch: (body) => ({ ok: true, data: task({ text: body.text }) }),
      now: () => ({ ok: true, data: task({ text: 'typed just now', state: 'queued', lastFiredAt: Date.now() }) }),
    },
  });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  row.querySelector('.task-prompt').value = 'typed just now';
  row.querySelector('.task-prompt').handlers.input();
  await t.api.sendTaskNow(row);
  assert.deepEqual(t.sent.map((s) => s.type), ['patch', 'now']);
  assert.equal(row.querySelector('.task-send').textContent, 'Queued');
});

test('the time box speaks local time to the second, and back', () => {
  const t = tab();
  const ms = new Date(2026, 9, 6, 9, 5, 7).getTime();
  assert.equal(t.api.toLocalInput(ms), '2026-10-06T09:05:07');
  assert.equal(t.api.fromLocalInput('2026-10-06T09:05:07'), ms);
  assert.equal(t.api.fromLocalInput('2026-10-06T09:05'), new Date(2026, 9, 6, 9, 5, 0).getTime(), 'seconds may be absent');
  assert.equal(t.api.fromLocalInput(''), null);
});

test('a scheduler_changed frame redraws the open conversation only, and only with the tab showing', () => {
  const at = panelJs.indexOf("event?.type === 'scheduler_changed'");
  assert.ok(at > 0);
  const handler = panelJs.slice(at, panelJs.indexOf('return;', at));
  assert.match(handler, /event\.id === session\?\.id && chatSection === 'scheduler'\) loadScheduler\(\)/);
  // And opening another conversation with the tab showing reads its tasks.
  assert.match(panelJs, /if \(chatSection === 'scheduler'\) loadScheduler\(\);/);
});

test('every scheduler request goes through the shared handler table, so the web panel has them too', () => {
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  for (const msg of ['SCHEDULER_LIST', 'SCHEDULER_ADD', 'SCHEDULER_PATCH', 'SCHEDULER_COPY', 'SCHEDULER_SEND_NOW', 'SCHEDULER_REMOVE']) {
    assert.match(handlers, new RegExp(`\\[MSG\\.${msg}\\]`), msg);
  }
});

test('kind and timing pick the controls: the shell for a command, the cron line and its next time for every (D289)', async () => {
  const next = new Date(2026, 9, 8, 9, 0, 0).getTime();
  const t = tab({
    tasks: [task(), task({ id: 't-b-0002', kind: 'command', text: 'make', shell: 'powershell', when: 'every', at: null, cron: '0 9 * * 1-5', next })],
    replies: { patch: (body) => ({ ok: true, data: task({ ...body, id: 't-a-0001' }) }) },
  });
  t.api.renderScheduler();
  const a = t.row('t-a-0001');
  const b = t.row('t-b-0002');
  const hidden = (row) => ['.task-shell', '.task-time', '.task-cron', '.task-next'].map((s) => Boolean(row.querySelector(s).hidden));
  assert.deepEqual(hidden(a), [true, false, true, true], 'a prompt at a time');
  assert.deepEqual(hidden(b), [false, true, false, false], 'a command every so often');
  assert.equal(b.querySelector('.task-shell').value, 'powershell');
  assert.equal(b.querySelector('.task-cron').value, '0 9 * * 1-5');
  assert.equal(b.querySelector('.task-next').textContent, 'next 2026-10-08 (Thu) 09:00:00');
  assert.equal(b.querySelector('.task-send').textContent, 'Run now');
  assert.equal(b.querySelector('.task-prompt').placeholder, 'Command to run');

  // Switch the first to every: the cron box gets a line to start from, and it saves.
  const when = a.querySelector('.task-when');
  when.value = 'every';
  when.handlers.change();
  assert.deepEqual(hidden(a), [true, true, false, false]);
  assert.equal(a.querySelector('.task-cron').value, '0 * * * *');
  await t.quiet();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', when: 'every', cron: '0 * * * *' } }));

  // And to a command: the shell shows.
  const kind = a.querySelector('.task-kind');
  kind.value = 'command';
  kind.handlers.change();
  assert.equal(a.querySelector('.task-shell').hidden, false);
});

test('Show window, at the right of a command\'s timing, off unless ticked; a tick saves at once, and a new command sends it (D595)', async () => {
  const t = tab({
    tasks: [task(), task({ id: 't-b-0002', kind: 'command', text: 'make', showWindow: false })],
    replies: { patch: (body) => ({ ok: true, data: task({ id: 't-b-0002', kind: 'command', text: 'make', showWindow: body.showWindow }) }) },
  });
  t.api.renderScheduler();
  const a = t.row('t-a-0001');
  const b = t.row('t-b-0002');
  assert.equal(a.querySelector('.task-window').hidden, true, 'a prompt opens no window');
  assert.equal(b.querySelector('.task-window').hidden, false);
  const tick = b.querySelector('.task-window-tick');
  assert.equal(tick.checked, false, 'off: in the background');
  assert.equal(b.querySelector('.task-window').title.startsWith('Run it in a window you can see'), true);
  tick.checked = true;
  await tick.handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-b-0002', showWindow: true } }), 'at once, alone');
  // The agent's list puts it back as it is stored.
  t.api.tasks = [task(), task({ id: 't-b-0002', kind: 'command', text: 'make', showWindow: true })];
  t.api.renderScheduler();
  assert.equal(tick.checked, true);
  // Unticked elsewhere (another device): this row follows.
  t.api.tasks = [task(), task({ id: 't-b-0002', kind: 'command', text: 'make', showWindow: false })];
  t.api.renderScheduler();
  assert.equal(tick.checked, false);
  // A prompt saves no showWindow, ticked or not.
  a.querySelector('.task-window-tick').checked = true;
  a.querySelector('.task-desc').value = 'x';
  await t.api.saveTaskRow(a);
  assert.equal('showWindow' in t.sent.at(-1).body, false);
  // A new command sends it with its shell.
  assert.match(panelJs, /\.\.\.\(kind === 'command' \? \{ shell, showWindow \} : \{ \.\.\.sendWith, \.\.\.taskTuningFields\(row\) \}\),/);
  for (const file of ['worker-handlers.js', 'agent-client.js']) {
    assert.match(readFileSync(new URL(`../../extension/lib/${file}`, import.meta.url), 'utf8'), /kind, text, shell, showWindow, provider/, file);
  }
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.task-window \{ margin-left: auto;/, 'pushed to the right');
});

test('a command waiting on the shell settings shows Allow and Deny, which answer through the chat card route', async () => {
  const t = tab({ tasks: [task({ kind: 'command', text: 'rm -rf build', state: 'running', approval: { jobId: 'job-9', command: 'rm -rf build', shell: 'bash', shellLabel: 'bash 5.2' } })] });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  assert.equal(row.querySelector('.task-send').textContent, 'Waiting');
  assert.equal(row.querySelector('.task-approval-text').textContent, 'Run in bash 5.2?');
  await row.querySelector('.task-allow').handlers.click();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'decide', body: { jobId: 'job-9', approved: true } }));
  // Answered: the agent's next list has no approval, and the line goes.
  t.api.tasks = [task({ kind: 'command', text: 'rm -rf build', state: 'running', approval: null })];
  t.api.renderScheduler();
  assert.equal(row.querySelector('.task-approval'), null);
});

test('editing an every task saves its cron line alone', async () => {
  const t = tab({
    tasks: [task({ when: 'every', at: null, cron: '0 9 * * *' })],
    replies: { patch: (body) => ({ ok: true, data: task({ when: 'every', at: null, cron: body.cron }) }) },
  });
  t.api.renderScheduler();
  const cron = t.row('t-a-0001').querySelector('.task-cron');
  cron.value = '30 9 * * 1-5';
  cron.handlers.input();
  await t.quiet();
  assert.equal(JSON.stringify(t.sent), JSON.stringify([{ type: 'patch', body: { id: 't-a-0001', cron: '30 9 * * 1-5' } }]));
});

test('the caption draws what each of the five cron fields is', () => {
  const help = /<pre class="models-caption cron-help"[^>]*>([\s\S]*?)<\/pre>/.exec(panelHtml)?.[1] ?? '';
  const lines = help.split('\n');
  assert.equal(lines[0], '*/15 9-18 * * 1-5');
  for (const [field, range] of [['day of week', '0-7 or SUN-SAT'], ['month', '1-12 or JAN-DEC'], ['day of month', '1-31'], ['hour', '0-23'], ['minute', '0-59']]) {
    assert.match(help, new RegExp(`${field} +${range.replace(/[-]/g, '\\-')}`), field);
  }
  assert.match(help, /\* any +1,15 list +9-17 range +\*\/15 step/);
  assert.match(help, /@hourly @daily @weekly @monthly @yearly/);
  // The diagram's columns meet the example's fields.
  const at = (line, ch) => lines[line].indexOf(ch);
  assert.equal(at(1, '└'), lines[0].lastIndexOf('1'), 'day of week under its field');
  assert.equal(at(5, '└'), 0, 'minute under the first');
});

/* ---------- #tN, and dragging the order (D290) ---------- */

const three = () => [task(), task({ id: 't-b-0002', text: 'b', createdAt: 2 }), task({ id: 't-c-0003', text: 'c', createdAt: 3 })];
const order = (t) => t.rows().map((r) => r.dataset.task);
const labels = (t) => t.rows().map((r) => r.querySelector('.task-handle').textContent);

test('each task is named #t1, #t2… by its row', () => {
  const t = tab({ tasks: three() });
  t.api.renderScheduler();
  assert.deepEqual(labels(t), ['#t1', '#t2', '#t3']);
  assert.match(t.row('t-a-0001').querySelector('.task-handle').getAttribute('aria-label'), /Task 1\. Drag.*display only/);
});

test('a row dragged by its handle moves, renumbers, and keeps its place; nothing is sent', () => {
  const t = tab({ tasks: three() });
  t.api.renderScheduler();
  const handle = t.row('t-c-0003').querySelector('.task-handle');
  handle.handlers.pointerdown({ button: 0, pointerId: 1 });
  assert.equal(t.row('t-c-0003').classList.contains('is-dragging'), true);
  // Above the first row's middle (50): to the top.
  handle.handlers.pointermove({ clientY: 10 });
  assert.deepEqual(order(t), ['t-c-0003', 't-a-0001', 't-b-0002'], 'moves live');
  assert.deepEqual(labels(t), ['#t1', '#t2', '#t3'], 'renumbered by row');
  handle.handlers.pointerup({});
  assert.equal(t.row('t-c-0003').classList.contains('is-dragging'), false);
  assert.equal(handle.handlers.pointermove, undefined, 'the drag lets go of the pointer');
  assert.equal(t.storage.get('aida.schedulerOrder.c-open-0001'), JSON.stringify(['t-c-0003', 't-a-0001', 't-b-0002']));
  assert.equal(t.sent.length, 0, 'display only: the agent is not told');

  // A redraw — from the agent, or a reload — keeps the dragged order.
  t.api.tasks = three();
  t.api.renderScheduler();
  assert.deepEqual(order(t), ['t-c-0003', 't-a-0001', 't-b-0002']);
});

test('the arrow keys on a handle move its row one place, and stop at the ends', () => {
  const t = tab({ tasks: three() });
  t.api.renderScheduler();
  const press = (id, key) => t.row(id).querySelector('.task-handle').handlers.keydown({ key });
  press('t-a-0001', 'ArrowDown');
  assert.deepEqual(order(t), ['t-b-0002', 't-a-0001', 't-c-0003']);
  assert.equal(t.document.activeElement, t.row('t-a-0001').querySelector('.task-handle'), 'focus stays on the handle');
  press('t-a-0001', 'ArrowDown');
  press('t-a-0001', 'ArrowDown');
  assert.deepEqual(order(t), ['t-b-0002', 't-c-0003', 't-a-0001'], 'no further than the last');
  press('t-b-0002', 'ArrowUp');
  assert.deepEqual(order(t), ['t-b-0002', 't-c-0003', 't-a-0001'], 'no further than the first');
  assert.equal(t.storage.get('aida.schedulerOrder.c-open-0001'), JSON.stringify(['t-b-0002', 't-c-0003', 't-a-0001']));
});

test('a task the order does not name goes last, and the unsaved row stays below them all', () => {
  const t = tab({ tasks: three(), storage: new Map([['aida.schedulerOrder.c-open-0001', JSON.stringify(['t-c-0003', 't-a-0001'])]]) });
  t.api.draft = { id: null, sessionId: 'c-open-0001', kind: 'prompt', text: '', shell: null, when: 'at', at: Date.now() + 60_000, cron: null, lastFiredAt: null, lastError: null, state: null };
  t.api.renderScheduler();
  assert.deepEqual(order(t), ['t-c-0003', 't-a-0001', 't-b-0002', 'draft']);
  assert.deepEqual(labels(t), ['#t1', '#t2', '#t3', '#t4']);
  // Dragged below everything, a row still stops above the unsaved one.
  const handle = t.row('t-a-0001').querySelector('.task-handle');
  handle.handlers.pointerdown({ button: 0, pointerId: 1 });
  handle.handlers.pointermove({ clientY: 999 });
  handle.handlers.pointerup({});
  assert.deepEqual(order(t), ['t-c-0003', 't-b-0002', 't-a-0001', 'draft']);
  // The unsaved row cannot be dragged.
  const draftHandle = t.row('draft').querySelector('.task-handle');
  draftHandle.handlers.pointerdown({ button: 0, pointerId: 2 });
  assert.equal(t.row('draft').classList.contains('is-dragging'), false);
});

test('with storage refused, the rows are in the order they were added, and a drag still moves them', () => {
  const t = tab({ tasks: [task({ id: 't-c-0003', createdAt: 3 }), task({ id: 't-a-0001', createdAt: 1 })], storage: null });
  t.api.renderScheduler();
  assert.deepEqual(order(t), ['t-a-0001', 't-c-0003']);
  t.row('t-c-0003').querySelector('.task-handle').handlers.keydown({ key: 'ArrowUp' });
  assert.deepEqual(order(t), ['t-c-0003', 't-a-0001']);
});

/* ---------- on/off, and ▲ ▼ (D291) ---------- */

test('the checkbox beside #tN turns a task off at once, dims it, and saves only that', async () => {
  const t = tab({ tasks: [task({ when: 'every', at: null, cron: '0 9 * * *', next: Date.now() + HOUR })], replies: { patch: (body) => ({ ok: true, data: task({ when: 'every', at: null, cron: '0 9 * * *', enabled: body.enabled }) }) } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const box = row.querySelector('.task-enabled');
  assert.equal(row.querySelector('.task-head').children[1], box, 'right beside #tN');
  assert.equal(box.checked, true);
  box.checked = false;
  box.handlers.change();
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.stringify(t.sent), JSON.stringify([{ type: 'patch', body: { id: 't-a-0001', enabled: false } }]), 'at once, not after a pause');
  assert.equal(t.pending(), 0);
  assert.equal(row.classList.contains('is-disabled'), true);
  assert.equal(row.querySelector('.task-next').textContent, 'off');
  // From another device: drawn as it is.
  t.api.tasks = [task({ enabled: true })];
  t.api.renderScheduler();
  assert.equal(box.checked, true);
  assert.equal(row.classList.contains('is-disabled'), false);
});

test('a new row starts off, pink, and is added as off', async () => {
  // Add task makes the draft off: a half-written task never fires on its time.
  assert.match(panelJs, /draftTask = \{ id: null, sessionId: session\.id, enabled: false,/);
  const t = tab({ replies: { add: (body) => ({ ok: true, data: task({ id: 't-new-0001', text: body.text, enabled: body.enabled }) }) } });
  t.api.draft = { id: null, sessionId: 'c-open-0001', enabled: false, kind: 'prompt', text: '', shell: null, when: 'at', at: Date.now() + 60_000, cron: null, lastFiredAt: null, lastError: null, state: null };
  t.api.renderScheduler();
  const row = t.row('draft');
  assert.equal(row.querySelector('.task-enabled').checked, false);
  assert.equal(row.classList.contains('is-disabled'), true);
  row.querySelector('.task-prompt').value = 'go';
  row.querySelector('.task-prompt').handlers.input();
  await t.quiet();
  assert.equal(t.sent[0].body.enabled, false);
});

test('Duplicate, not Copy; and off is pink, on is green, and nothing is dimmed', () => {
  const t = tab({ tasks: [task()] });
  t.api.renderScheduler();
  const button = t.row('t-a-0001').querySelector('.task-copy');
  assert.equal(button.textContent, 'Duplicate');
  assert.match(button.title, /duplicate/);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.task-row\.is-disabled[^{]*\{[^}]*opacity/, 'an off task is not greyed out');
  assert.match(css, /\.task-row \{[^}]*background: var\(--task-on\)/);
  assert.match(css, /\.task-row\.is-disabled \{ background: var\(--task-off\); \}/);
  const ui = readFileSync(new URL('../../extension/ui.css', import.meta.url), 'utf8');
  assert.equal((ui.match(/--task-on:/g) ?? []).length, 2, 'a light and a dark value');
  assert.equal((ui.match(/--task-off:/g) ?? []).length, 2);
});

test('▲ and ▼ at the right of the head move a row one place, and are off at the ends', () => {
  const t = tab({ tasks: three() });
  t.api.renderScheduler();
  const head = t.row('t-a-0001').querySelector('.task-head').children;
  assert.deepEqual(head.slice(-2).map((c) => c.textContent), ['▲', '▼'], 'last in the head');
  const arrows = (id) => ['.task-up', '.task-down'].map((s) => t.row(id).querySelector(s).disabled);
  assert.deepEqual(arrows('t-a-0001'), [true, false], 'the top cannot go up');
  assert.deepEqual(arrows('t-c-0003'), [false, true], 'the bottom cannot go down');
  t.row('t-a-0001').querySelector('.task-down').handlers.click();
  assert.deepEqual(order(t), ['t-b-0002', 't-a-0001', 't-c-0003']);
  assert.deepEqual(labels(t), ['#t1', '#t2', '#t3']);
  assert.deepEqual(arrows('t-b-0002'), [true, false], 'redrawn for the new ends');
  t.row('t-c-0003').querySelector('.task-up').handlers.click();
  assert.deepEqual(order(t), ['t-b-0002', 't-c-0003', 't-a-0001']);
  assert.equal(t.storage.get('aida.schedulerOrder.c-open-0001'), JSON.stringify(['t-b-0002', 't-c-0003', 't-a-0001']));
  assert.equal(t.sent.length, 0, 'display only');
});

test('the unsaved row has no ▲ ▼ to press', () => {
  const t = tab({ tasks: [task()] });
  t.api.draft = { id: null, sessionId: 'c-open-0001', enabled: true, kind: 'prompt', text: '', shell: null, when: 'at', at: Date.now() + 60_000, cron: null, lastFiredAt: null, lastError: null, state: null };
  t.api.renderScheduler();
  assert.deepEqual(['.task-up', '.task-down'].map((s) => t.row('draft').querySelector(s).disabled), [true, true]);
  assert.equal(t.row('t-a-0001').querySelector('.task-down').disabled, true, 'nothing saved below it to swap with');
});

test('a description is optional, saved like any edit, and can be cleared (D291)', async () => {
  const t = tab({ tasks: [task()], replies: { patch: (body) => ({ ok: true, data: task({ description: body.description }) }) } });
  t.api.renderScheduler();
  const desc = t.row('t-a-0001').querySelector('.task-desc');
  assert.deepEqual([desc.value, desc.placeholder, desc.maxLength], ['', 'Description (optional)', 200]);
  desc.value = 'morning summary';
  desc.handlers.input();
  await t.quiet();
  desc.value = '';
  desc.handlers.input();
  await t.quiet();
  assert.equal(JSON.stringify(t.sent.map((s) => s.body)), JSON.stringify([
    { id: 't-a-0001', description: 'morning summary' },
    { id: 't-a-0001', description: '' },
  ]), 'emptied is saved, unlike an emptied prompt');
});

test('the head is one line', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const rule = css.match(/\n\.task-head \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /flex-wrap: nowrap;/);
  assert.match(css, /\.task-head select \{[^}]*min-width: 0;[^}]*text-overflow: ellipsis;/);
});

test('Add task is on a row of its own that stays at the top, and the cron help cannot widen it', () => {
  // Measured before this: below about 480px wide the button was pushed past
  // the edge by the cron diagram beside it, and once the list scrolled it was
  // gone at every size. Re-measured after: reachable at eight sizes, scrolled
  // to the top and to the bottom.
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const head = /<div class="models-head scheduler-head">([\s\S]*?)<\/div>/.exec(panelHtml)?.[1] ?? '';
  assert.match(head, /id="schedulerAdd"/, 'Add task is in the head');
  assert.match(head, /id="schedulerCount"/, 'beside the title');
  assert.doesNotMatch(head, /cron-help|models-caption/, 'and nothing that cannot wrap is beside it');
  assert.ok(panelHtml.indexOf('class="scheduler-about"') > panelHtml.indexOf('class="models-head scheduler-head"'), 'the help comes after the row');

  // The body of the rule whose selector is exactly this, at the start of a line.
  const rule = (selector) => {
    const at = css.indexOf(`\n${selector} {`);
    return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
  };
  assert.match(rule('.scheduler-head'), /position: sticky;/);
  assert.match(rule('.scheduler-head'), /top: -10px;/, 'level with the section edge, past its padding');
  assert.match(rule('.scheduler-head'), /background: var\(--bg\);/, 'opaque over the tasks');
  assert.match(rule('.scheduler-about .cron-help'), /overflow-x: auto;/);
  assert.match(rule('.scheduler-about .cron-help'), /max-width: 100%;/);
  assert.match(css, /\.scheduler-about \{[^}]*min-width: 0;/, 'the help may be narrower than its diagram');
  assert.match(css, /\.scheduler-about-body \{[^}]*min-width: 0;/, 'and so may what it folds');
});

test('the scheduler help is a fold, shut until opened, with the text and the cron diagram inside it (D565)', () => {
  const fold = /<details class="scheduler-about" id="schedulerAbout">([\s\S]*?)<\/details>/.exec(panelHtml);
  assert.ok(fold, 'a details, without open');
  assert.match(fold[1], /^\s*<summary>How tasks work · cron<\/summary>/);
  assert.match(fold[1], /Prompts sent into this conversation/);
  assert.match(fold[1], /class="models-caption cron-help"/);
  assert.ok(panelHtml.indexOf('</details>', fold.index) < panelHtml.indexOf('id="schedulerList"'), 'the task list is outside it');
});

test('a prompt whose time has passed is still saved, and the row says it will not send', async () => {
  const past = Date.now() - HOUR;
  const t = tab({ tasks: [task()], replies: { patch: (body) => ({ ok: true, data: task({ text: body.text, at: body.at }) }) } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  assert.equal(row.querySelector('.task-next').hidden, true, 'a time ahead says nothing');
  row.querySelector('.task-time').value = t.api.toLocalInput(past);
  row.querySelector('.task-prompt').value = 'still saved';
  row.querySelector('.task-prompt').handlers.input();
  await t.quiet();
  assert.equal(t.sent[0].type, 'patch');
  assert.equal(t.sent[0].body.text, 'still saved');
  assert.equal(row.querySelector('.task-error'), null, 'no refusal');
  assert.equal(row.querySelector('.task-next').hidden, false);
  assert.equal(row.querySelector('.task-next').textContent, 'time passed; set a later one to send it');
  t.api.tasks = [task({ at: past, firedFor: past, lastFiredAt: past })];
  t.api.renderScheduler();
  assert.equal(row.querySelector('.task-next').hidden, true, 'one that fired at that time has nothing to say');
});

/* ---------- a task's model (D363), and a ping (D366) ---------- */

test('a prompt or ping row offers the conversation\'s model first, then the chat picker\'s; a command row hides it', () => {
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', kind: 'command', text: 'ls' }), task({ id: 't-c-0003', kind: 'ping', provider: 'gone', model: 'g-1' })] });
  t.api.renderScheduler();
  const line = (id) => t.row(id).querySelector('.task-sendwith');
  const model = (id) => t.row(id).querySelector('.task-model');

  assert.deepEqual(model('t-a-0001').children.map((o) => [o.value, o.textContent]), [
    ['', 'The conversation’s model'], ['codex::gpt-x', 'codex · gpt-x'], ['codex::gpt-y', 'codex · gpt-y'], ['claude::opus', 'claude · opus'],
  ]);
  assert.equal(model('t-a-0001').value, '');
  assert.equal(line('t-a-0001').hidden, false);
  assert.equal(line('t-b-0002').hidden, true, 'a command runs no model');
  assert.equal(line('t-c-0003').hidden, false, 'a ping has one');
  assert.equal(t.row('t-a-0001').querySelector('.task-bare'), null, 'no Prompt only tick: a ping is a kind');

  assert.equal(t.row('t-c-0003').querySelector('.task-kind').value, 'ping');
  assert.deepEqual(t.row('t-c-0003').querySelector('.task-kind').children.map((o) => o.textContent), ['Prompt', 'Ping', 'Command']);
  assert.equal(model('t-c-0003').value, 'gone::g-1');
  assert.equal(model('t-c-0003').children[1].textContent, 'gone · g-1 — unavailable');
});

test('choosing a model saves at once; back to the conversation\'s model sends nulls; Ping is a kind', async () => {
  // One time for every copy of the task: two Date.now() a second apart read as a new time and send `at`.
  const at = Date.now() + HOUR;
  const t = tab({ tasks: [task({ at })], replies: { patch: (body) => ({ ok: true, data: task({ at, ...body, id: 't-a-0001' }) }) } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const model = row.querySelector('.task-model');
  model.value = 'claude::opus';
  await model.handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', provider: 'claude', model: 'opus' } }));

  t.api.tasks = [task({ at, provider: 'claude', model: 'opus' })];
  const kind = row.querySelector('.task-kind');
  kind.value = 'ping';
  kind.handlers.change();
  await t.api.saveTaskRow(row);
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', kind: 'ping' } }));
  assert.equal(row.querySelector('.task-prompt').placeholder, 'ping');

  // A ping keeps its model, and goes back to the conversation's the same way.
  t.api.tasks = [task({ at, kind: 'ping', provider: 'claude', model: 'opus' })];
  model.value = '';
  await model.handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', provider: null, model: null } }));
});

test('an empty draft turned into a Ping is filled with "ping", so it saves as it stands', async () => {
  const t = tab({ replies: { add: (body) => ({ ok: true, data: task({ ...body, id: 't-n-0009' }) }) } });
  t.api.draft = task({ id: undefined, text: '' });
  t.api.renderScheduler();
  const row = t.row('draft');
  const kind = row.querySelector('.task-kind');
  kind.value = 'ping';
  kind.handlers.change();
  assert.equal(row.querySelector('.task-prompt').value, 'ping');
  await t.api.saveTaskRow(row);
  const added = t.sent.find((m) => m.type === 'add').body;
  assert.equal(JSON.stringify([added.kind, added.text]), JSON.stringify(['ping', 'ping']));
  assert.equal('bare' in added, false);
});

test('a new prompt task is added with its model; a redraw puts back what the agent has', async () => {
  const t = tab({ replies: { add: (body) => ({ ok: true, data: task({ ...body, id: 't-n-0009' }) }) } });
  t.api.draft = task({ id: undefined, text: '' });
  t.api.renderScheduler();
  const row = t.row('draft');
  row.querySelector('.task-model').value = 'codex::gpt-y';
  row.querySelector('.task-prompt').value = 'hello';
  await t.api.saveTaskRow(row);
  const added = t.sent.find((m) => m.type === 'add').body;
  assert.equal(JSON.stringify([added.kind, added.provider, added.model]), JSON.stringify(['prompt', 'codex', 'gpt-y']));

  // Changed on another device: the row follows, when nobody is in it.
  t.api.tasks = [task({ id: 't-n-0009', kind: 'ping', text: 'hello', provider: 'claude', model: 'opus' })];
  t.api.renderScheduler();
  const now = t.row('t-n-0009');
  assert.equal(now.querySelector('.task-model').value, 'claude::opus');
  assert.equal(now.querySelector('.task-kind').value, 'ping');
});

/* ---------- a chosen model's rung and cache length (D375) ---------- */

const TUNED = [
  { name: 'codex', type: 'codex', model: 'gpt-x', models: ['gpt-x', 'gpt-y'], options: { efforts: ['low', 'medium', 'high', 'max'], effort: 'max' } },
  { name: 'claude', type: 'claude', model: 'opus', models: ['opus', 'haiku'], options: { efforts: ['low', 'medium', 'high'], effort: 'high', cacheTtls: ['5m', '1h'], cacheTtlModels: ['opus'] } },
  { name: 'gemini', type: 'antigravity', model: 'g', models: ['g'], options: { efforts: ['none'], effort: 'none' } },
];

test('a chosen model has its rung beside it, and the cache length (1h, the default, or 5m) where it is offered; the conversation\'s model has neither', () => {
  const t = tab({
    providers: TUNED,
    tasks: [
      task(),
      task({ id: 't-b-0002', provider: 'codex', model: 'gpt-y' }),
      task({ id: 't-c-0003', provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m' }),
      task({ id: 't-d-0004', provider: 'claude', model: 'haiku' }),
      task({ id: 't-e-0005', provider: 'gemini', model: 'g' }),
    ],
  });
  t.api.renderScheduler();
  const effort = (id) => t.row(id).querySelector('.task-effort');
  const cache = (id) => t.row(id).querySelector('.task-cache');

  assert.ok(effort('t-a-0001') === null, 'the conversation\'s own rung applies');
  assert.ok(cache('t-a-0001') === null);
  assert.deepEqual(effort('t-b-0002').children.map((o) => o.value), ['low', 'medium', 'high', 'max']);
  assert.equal(effort('t-b-0002').value, 'max', 'none chosen: the model\'s default');
  assert.equal(effort('t-b-0002').title, 'Reasoning effort for codex · gpt-y');
  assert.ok(cache('t-b-0002') === null, 'no hour on Codex');
  assert.equal(effort('t-c-0003').value, 'low');
  assert.deepEqual(cache('t-c-0003').children.map((o) => [o.value, o.textContent]), [['', '1h'], ['5m', '5m']]);
  assert.equal(cache('t-c-0003').value, '5m');
  assert.ok(cache('t-d-0004') === null, 'the hour is not offered on haiku');
  assert.ok(effort('t-e-0005') === null, 'a model with no rungs');
  assert.ok(effort('t-c-0003').parentNode === t.row('t-c-0003').querySelector('.task-sendwith'), 'beside the model');

  // Changed on another device: the row follows, when nobody is in it.
  t.api.tasks = t.api.tasks.map((x) => (x.id === 't-c-0003' ? { ...x, effort: 'high', cacheTtl: null } : x));
  t.api.renderScheduler();
  assert.equal(effort('t-c-0003').value, 'high');
  assert.equal(cache('t-c-0003').value, '');
});

test('the rung and cache length save at once, with only what changed', async () => {
  const at = Date.now() + HOUR;
  // Answered as the agent does: the task with the change in it.
  let t = null;
  const patch = (body) => {
    const { id, ...change } = body;
    return { ok: true, data: { ...t.api.tasks.find((x) => x.id === id), ...change } };
  };
  t = tab({ providers: TUNED, tasks: [task({ at, provider: 'claude', model: 'opus' })], replies: { patch } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  // Looked up each time: a save redraws them from what the agent answers.
  const control = (name) => row.querySelector(`.task-${name}`);
  control('effort').value = 'medium';
  await control('effort').handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', effort: 'medium' } }));

  control('cache').value = '5m';
  await control('cache').handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', cacheTtl: '5m' } }));
  assert.equal(control('effort').value, 'medium', 'redrawn from the answer, as saved');

  control('cache').value = '';
  await control('cache').handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', cacheTtl: null } }));

  // An edit elsewhere in the row does not resend them.
  row.querySelector('.task-desc').value = 'nightly';
  await t.api.saveTaskRow(row);
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', description: 'nightly' } }));
});

test('another model redraws the rung and cache length at its defaults, and sends only the model', async () => {
  const at = Date.now() + HOUR;
  const t = tab({ providers: TUNED, tasks: [task({ at, provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m' })] });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const model = row.querySelector('.task-model');
  model.value = 'codex::gpt-x';
  await model.handlers.change();
  assert.equal(JSON.stringify(t.sent.at(-1)), JSON.stringify({ type: 'patch', body: { id: 't-a-0001', provider: 'codex', model: 'gpt-x' } }));
  assert.equal(row.querySelector('.task-effort').value, 'max', 'Codex\'s default, not the low it had');
  assert.ok(row.querySelector('.task-cache') === null, 'no hour on Codex');

  model.value = '';
  await model.handlers.change();
  assert.ok(row.querySelector('.task-effort') === null, 'the conversation\'s model: none');

  // A draft on a chosen model is added with a rung picked for it.
  const d = tab({ providers: TUNED, replies: { add: (body) => ({ ok: true, data: task({ ...body, id: 't-n-0009' }) }) } });
  d.api.draft = task({ id: undefined, text: '' });
  d.api.renderScheduler();
  const draft = d.row('draft');
  const pick = draft.querySelector('.task-model');
  pick.value = 'claude::opus';
  pick.handlers.change();
  draft.querySelector('.task-effort').value = 'low';
  draft.querySelector('.task-prompt').value = 'hello';
  await d.api.saveTaskRow(draft);
  const added = d.sent.find((m) => m.type === 'add').body;
  assert.equal(JSON.stringify([added.provider, added.model, added.effort, added.cacheTtl]), JSON.stringify(['claude', 'opus', 'low', undefined]));
});

test('the help is open while the conversation has no tasks and folded once it has; a hand on it is left alone in between (D566)', () => {
  const t = tab({ tasks: [] });
  const fold = t.ids.schedulerAbout;
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'no tasks: open');

  // Add task: a draft is not a task, so it stays open over it.
  t.api.draft = task({ id: null, text: '' });
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'still open while the first is written');
  t.api.draft = null;

  // The first saved: folded.
  t.api.tasks = [task()];
  t.api.renderScheduler();
  assert.equal(fold.open, false, 'a task: folded');

  // Opened by hand, it stays open through redraws, a second task included.
  fold.open = true;
  t.api.renderScheduler();
  t.api.tasks = [task(), task({ id: 't-b-0002' })];
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'left as you set it');

  // The last removed: open again; shut by hand, it stays shut while empty.
  t.api.tasks = [];
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'none left: open');
  fold.open = false;
  t.api.renderScheduler();
  assert.equal(fold.open, false);
});

test('another conversation decides the fold again, once its tasks are read, not before (D566)', () => {
  const t = tab({ tasks: [task()] });
  const fold = t.ids.schedulerAbout;
  t.api.renderScheduler();
  assert.equal(fold.open, false);
  fold.open = true;

  // Switched to an empty one: until its list is read, nothing is known.
  t.api.session = { id: 'c-open-0002' };
  t.api.tasks = [];
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'not shut, not decided, before the read');
  t.api.loadedFor = 'c-open-0002';
  fold.open = false;
  t.api.renderScheduler();
  assert.equal(fold.open, true, 'read, and empty: open');

  // Back to the first, which has a task: folded again, though its answer never changed.
  t.api.session = { id: 'c-open-0001' };
  t.api.loadedFor = 'c-open-0001';
  t.api.tasks = [task()];
  t.api.renderScheduler();
  assert.equal(fold.open, false, 'a conversation with tasks: folded');

  // Opened by hand, then another that has tasks too: the same answer, a new conversation, folded.
  fold.open = true;
  t.api.session = { id: 'c-open-0003' };
  t.api.loadedFor = 'c-open-0003';
  t.api.tasks = [task({ id: 't-c-0003', sessionId: 'c-open-0003' })];
  t.api.renderScheduler();
  assert.equal(fold.open, false, 'decided for this conversation, not carried over');
});

/* ---------- chains (D567) ---------- */

test('Next is a when, with no time box; its row says what it runs after, and Show parent goes there', () => {
  const first = task({ id: 't-a-0001', description: 'Morning inbox', then: 't-b-0002' });
  const second = task({ id: 't-b-0002', when: 'next', at: null, text: 'Draft the replies to the three most urgent', after: 't-a-0001' });
  const lonely = task({ id: 't-c-0003', when: 'next', at: null, text: 'orphan' });
  const t = tab({ tasks: [first, second, lonely] });
  t.api.renderScheduler();
  const [a, b, c] = t.rows();
  assert.deepEqual(b.querySelector('.task-when').children.map((o) => o.value), ['at', 'every', 'next']);
  assert.equal(b.querySelector('.task-time').hidden, true, 'no time');
  assert.equal(b.querySelector('.task-cron').hidden, true);
  assert.equal(b.querySelector('.task-after').hidden, false);
  assert.equal(a.querySelector('.task-after').hidden, true, 'only on a next task');
  assert.equal(b.querySelector('.task-after-text').textContent, 'After #t1 · Morning inbox');
  assert.equal(c.querySelector('.task-after-text').textContent, 'After — no task leads here; it runs only with Send now');
  assert.equal(c.querySelector('.task-after-show').hidden, true);

  let scrolled = null;
  a.scrollIntoView = (o) => { scrolled = o; };
  b.querySelector('.task-after-show').handlers.click();
  assert.deepEqual({ ...scrolled }, { block: 'center', behavior: 'smooth' });
  assert.equal(a.classList.contains('is-flash'), true, 'marked for a moment');
});

test('Then offers none and the next tasks free to follow it, never itself or one before it in its chain', () => {
  // #t1 → #t2 → #t3; #t4 and #t5 are next tasks with nothing before them; #t6 has a time.
  const tasks = [
    task({ id: 't-a-0001', description: 'one', then: 't-b-0002' }),
    task({ id: 't-b-0002', when: 'next', at: null, description: 'two', after: 't-a-0001', then: 't-c-0003' }),
    task({ id: 't-c-0003', when: 'next', at: null, description: 'three', after: 't-b-0002' }),
    task({ id: 't-d-0004', when: 'next', at: null, description: 'four' }),
    task({ id: 't-e-0005', when: 'next', at: null, text: 'a very long text that goes on past forty characters for sure' }),
    task({ id: 't-f-0006', description: 'six' }),
  ];
  const t = tab({ tasks });
  t.api.renderScheduler();
  const offered = (row) => row.querySelector('.task-then-pick').children.map((o) => o.textContent);
  const [one, two, three, four] = t.rows();
  assert.deepEqual(offered(one), ['— none —', '#t2 · two', '#t4 · four', '#t5 · a very long text that goes on past fort…']);
  assert.equal(one.querySelector('.task-then-pick').value, 't-b-0002', 'its own next, chosen');
  assert.deepEqual(offered(two), ['— none —', '#t3 · three', '#t4 · four', '#t5 · a very long text that goes on past fort…'], 'not #t1, which is before it');
  assert.deepEqual(offered(three), ['— none —', '#t4 · four', '#t5 · a very long text that goes on past fort…'], 'not #t1 or #t2');
  assert.deepEqual(offered(four), ['— none —', '#t5 · a very long text that goes on past fort…'], 'not itself, nor #t2 and #t3, which follow others');
  assert.equal(three.querySelector('.task-then-pick').value, '');
});

test('a chain that starts with a next task (run with Send now) is not offered back to its own end', () => {
  // #t1 (next, nothing before it) → #t2 → #t3.
  const tasks = [
    task({ id: 't-a-0001', when: 'next', at: null, description: 'head', then: 't-b-0002' }),
    task({ id: 't-b-0002', when: 'next', at: null, description: 'mid', after: 't-a-0001', then: 't-c-0003' }),
    task({ id: 't-c-0003', when: 'next', at: null, description: 'end', after: 't-b-0002' }),
  ];
  const t = tab({ tasks });
  t.api.renderScheduler();
  const end = t.rows()[2];
  assert.deepEqual(end.querySelector('.task-then-pick').children.map((o) => o.textContent), ['— none —'], 'not #t1, the head of its own chain');
});

test('choosing Then saves at once; a refusal puts it back and says why; an unsaved row cannot choose', async () => {
  const tasks = [
    task({ id: 't-a-0001', description: 'one' }),
    task({ id: 't-b-0002', when: 'next', at: null, description: 'two' }),
  ];
  let answer = (body) => ({ ok: true, data: { ...tasks[0], ...body, id: body.id } });
  const t = tab({ tasks, replies: { patch: (body) => answer(body) } });
  t.api.renderScheduler();
  const [one] = t.rows();
  const pick = one.querySelector('.task-then-pick');
  // The change handler saves without handing back its promise: let the save land.
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  pick.value = 't-b-0002';
  pick.handlers.change();
  await settled();
  assert.deepEqual(t.sent.filter((m) => m.type === 'patch').map((m) => ({ ...m.body })), [{ id: 't-a-0001', then: 't-b-0002' }], 'only what changed, at once');

  answer = () => ({ ok: false, error: 'then_loop', detail: 'That task is already in this chain.' });
  pick.value = '';
  pick.handlers.change();
  await settled();
  assert.equal(pick.value, 't-b-0002', 'put back');
  assert.match(one.querySelector('.task-error')?.textContent ?? '', /already in this chain/);

  t.api.draft = task({ id: null, sessionId: 'c-open-0001', text: '' });
  t.api.renderScheduler();
  const draft = t.rows().at(-1);
  assert.equal(draft.querySelector('.task-then-pick').disabled, true);
});

test('a row set to Next saves as next, with no time', async () => {
  const t = tab({ tasks: [task()], replies: { patch: (body) => ({ ok: true, data: { ...task(), ...body } }) } });
  t.api.renderScheduler();
  const [row] = t.rows();
  row.querySelector('.task-when').value = 'next';
  row.querySelector('.task-when').handlers.change();
  await t.quiet();
  assert.deepEqual(t.sent.filter((m) => m.type === 'patch').map((m) => ({ ...m.body })), [{ id: 't-a-0001', when: 'next' }]);
  assert.equal(row.querySelector('.task-time').hidden, true);
});
