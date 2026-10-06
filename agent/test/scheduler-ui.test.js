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
  'toLocalInput', 'fromLocalInput', 'firedLabel', 'taskProblem', 'paintTaskStatus', 'taskRow',
  'renderScheduler', 'scheduleTaskSave', 'flushTaskRow', 'replaceTask', 'saveTaskRow',
  'sendTaskNow', 'copyTask', 'removeTask',
];

function tab({ tasks = [], limit = 20, replies = {} } = {}) {
  const document = makeDocument();
  const ids = {};
  for (const id of ['schedulerList', 'schedulerCount', 'schedulerAdd']) ids[id] = document.createElement(id === 'schedulerAdd' ? 'button' : 'div');
  const sent = [];
  const timers = new Map();
  let nextTimer = 1;
  const context = {
    document,
    el: (id) => ids[id] ?? null,
    MSG: {
      SCHEDULER_LIST: 'list', SCHEDULER_ADD: 'add', SCHEDULER_PATCH: 'patch',
      SCHEDULER_COPY: 'copy', SCHEDULER_SEND_NOW: 'now', SCHEDULER_REMOVE: 'remove',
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
    Date,
    Number,
    String,
    Map,
    Object,
    Array,
    Boolean,
  };
  const script = `
    let session = { id: 'c-open-0001' };
    let schedulerTasks = [];
    let schedulerFor = 'c-open-0001';
    let schedulerLimit = 20;
    let draftTask = null;
    let draftSaving = false;
    const taskTimers = new Map();
    ${LIFTED.map(source).join('\n')}
    ({
      ${LIFTED.join(', ')},
      get tasks() { return schedulerTasks; },
      set tasks(v) { schedulerTasks = v; },
      set limit(v) { schedulerLimit = v; },
      set draft(v) { draftTask = v; },
      get draft() { return draftTask; },
    })`;
  const api = runInNewContext(script, context);
  api.tasks = tasks;
  api.limit = limit;
  const list = ids.schedulerList;
  return {
    api,
    document,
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
  id: 't-a-0001', sessionId: 'c-open-0001', prompt: 'summarise', at: Date.now() + HOUR,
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

test('each row has exactly six controls: prompt, time, chip, Send now, Copy, ×', () => {
  const t = tab({ tasks: [task()] });
  t.api.renderScheduler();
  const [row] = t.rows();
  const prompt = row.querySelector('.task-prompt');
  const when = row.querySelector('.task-time');
  assert.equal(prompt.tag, 'textarea');
  assert.equal(prompt.value, 'summarise');
  assert.equal(when.type, 'datetime-local');
  assert.equal(when.step, '1', 'to the second');
  const actions = row.querySelector('.task-actions').children.map((c) => c.className.split(' ').find((k) => k.startsWith('task-')));
  assert.deepEqual(actions, ['task-chip', 'task-send', 'task-copy', 'task-remove']);
  assert.equal(row.children.length, 3, 'prompt, time, and the four on the right; nothing else');
});

test('the chip shows the last fire time, or never, and red with the reason on a failure', () => {
  const fired = new Date(2026, 9, 6, 14, 3, 22).getTime();
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', lastFiredAt: fired }), task({ id: 't-c-0003', lastFiredAt: fired, lastError: 'no model' })] });
  t.api.renderScheduler();
  const chip = (id) => t.row(id).querySelector('.task-chip');
  assert.equal(chip('t-a-0001').textContent, 'never');
  assert.equal(chip('t-b-0002').textContent, '14:03:22 · 6 Oct');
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
  const t = tab({ tasks: [task()], replies: { patch: (body) => ({ ok: true, data: task({ prompt: body.prompt }) }) } });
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
  assert.equal(JSON.stringify(t.sent), JSON.stringify([{ type: 'patch', body: { id: 't-a-0001', prompt: 'summarise the repo' } }]));
  // And the debounce is 500 ms.
  assert.match(source('scheduleTaskSave'), /setTimeout\(\(\) => saveTaskRow\(row\), 500\)/);
});

test('a refused past time says why and puts the stored time back', async () => {
  const stored = task();
  const t = tab({ tasks: [stored], replies: { patch: { ok: false, error: 'time_in_past', detail: 'That time has already passed.' } } });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const when = row.querySelector('.task-time');
  when.value = '2001-01-01T00:00:00';
  when.handlers.input();
  await t.quiet();
  assert.equal(row.querySelector('.task-error').textContent, 'That time has already passed.');
  assert.equal(when.value, t.api.toLocalInput(stored.at));
});

test('a new row is not saved until its prompt has words, then is added to its own conversation', async () => {
  const t = tab({ replies: { add: (body) => ({ ok: true, data: task({ id: 't-new-0001', prompt: body.prompt, at: body.at, sessionId: body.sessionId }) }) } });
  const at = Date.now() + 60_000;
  t.api.draft = { id: null, sessionId: 'c-open-0001', prompt: '', at, lastFiredAt: null, lastError: null, state: null };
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
  assert.equal(t.sent[0].body.prompt, 'check the build');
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
  const t = tab({ tasks: [task(), task({ id: 't-b-0002', prompt: 'other' })] });
  t.api.renderScheduler();
  const row = t.row('t-a-0001');
  const prompt = row.querySelector('.task-prompt');
  prompt.focus();
  prompt.value = 'what I am typing';

  // Another device edits it, and it fires.
  t.api.tasks = [task({ prompt: 'from elsewhere', lastFiredAt: Date.now() }), task({ id: 't-b-0002', prompt: 'other, edited' })];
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
      patch: (body) => ({ ok: true, data: task({ prompt: body.prompt }) }),
      now: () => ({ ok: true, data: task({ prompt: 'typed just now', state: 'queued', lastFiredAt: Date.now() }) }),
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
