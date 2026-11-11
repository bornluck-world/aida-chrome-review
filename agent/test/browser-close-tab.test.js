import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createBrowserTabs, KEEP_OPEN_URL } from '../src/browser/tabs.js';
import { startTestAgent } from './helpers.js';

/**
 * Closing a tab from the Tabs picker, and never the last one (D261).
 *
 * The session answers the three CDP calls this uses, literally — and records
 * them in order, because the order is the whole of "keep one open": a new tab
 * opened after the last is closed is a browser that has already quit.
 */
function browser(targets, { closeOk = true } = {}) {
  const calls = [];
  let next = 1;
  const session = {
    close() {},
    async send(method, params) {
      calls.push([method, params]);
      if (method === 'Target.getTargets') return { targetInfos: targets.map((t) => ({ ...t })) };
      if (method === 'Target.createTarget') {
        const targetId = `new-${next++}`;
        targets.push({ targetId, type: 'page', url: params.url, title: 'New Tab' });
        return { targetId };
      }
      if (method === 'Target.closeTarget') {
        if (!closeOk) return { success: false };
        const at = targets.findIndex((t) => t.targetId === params.targetId);
        if (at >= 0) targets.splice(at, 1);
        return { success: true };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { calls, targets, tabs: createBrowserTabs({}, { connect: async () => session }) };
}
const page = (targetId, url, title = url) => ({ targetId, type: 'page', url, title });
const methods = (calls) => calls.map(([m]) => m);

test('closing one of several tabs closes it and opens nothing', async () => {
  const b = browser([page('t1', 'https://a.test'), page('t2', 'https://b.test')]);
  const out = await b.tabs.close({ id: 't1' });
  assert.deepEqual(methods(b.calls), ['Target.getTargets', 'Target.closeTarget']);
  assert.equal(out.closed, true);
  assert.equal(out.opened, null);
  assert.deepEqual(b.targets.map((t) => t.targetId), ['t2']);
});

test('closing the last tab opens a new one first, so the browser stays open', async () => {
  // DevTools and the extension's own pages are not tabs in the strip: they do
  // not keep the browser open, so they do not count.
  const b = browser([
    page('t1', 'https://a.test'),
    { targetId: 'dt', type: 'page', url: 'devtools://devtools/bundled/inspector.html' },
    { targetId: 'sp', type: 'page', url: 'chrome-extension://abc/sidepanel/index.html' },
    { targetId: 'sw', type: 'service_worker', url: 'chrome-extension://abc/background.js' },
  ]);
  const out = await b.tabs.close({ id: 't1' });
  assert.deepEqual(methods(b.calls), ['Target.getTargets', 'Target.createTarget', 'Target.closeTarget'],
    'opened before closing, never after');
  assert.equal(b.calls[1][1].url, KEEP_OPEN_URL);
  assert.equal(out.opened, 'new-1');
  assert.ok(b.targets.some((t) => t.url === KEEP_OPEN_URL));
});

test('a new-tab page already open is a tab, and keeps the browser open itself', async () => {
  // Not listed in the picker (nothing to attach), but it is in the strip.
  const b = browser([page('t1', 'https://a.test'), page('nt', 'chrome://newtab/')]);
  const out = await b.tabs.close({ id: 't1' });
  assert.equal(out.opened, null);
  assert.ok(!methods(b.calls).includes('Target.createTarget'));
});

test('only a tab the picker lists can be closed, and a gone one says so', async () => {
  const b = browser([page('t1', 'https://a.test'), { targetId: 'dt', type: 'page', url: 'devtools://x' }]);
  await assert.rejects(b.tabs.close({ id: 'dt' }), { code: 'not_a_tab' });
  await assert.rejects(b.tabs.close({ id: 'gone' }), { code: 'no_tab' });
  await assert.rejects(b.tabs.close({ id: '' }), { code: 'invalid_request' });
  assert.ok(!methods(b.calls).includes('Target.closeTarget'), 'nothing was closed');
});

test('a close Chrome refuses is an error, not a success', async () => {
  const b = browser([page('t1', 'https://a.test'), page('t2', 'https://b.test')], { closeOk: false });
  await assert.rejects(b.tabs.close({ id: 't1' }), { code: 'close_failed' });
});

test('the route checks the id and passes the port and the answer through', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const seen = [];
  agent.ctx.browser = {
    ...agent.ctx.browser,
    close: async (args) => {
      seen.push(args);
      if (args.id === 'gone') throw Object.assign(new Error('That tab is no longer open (gone).'), { code: 'no_tab' });
      if (args.id === 'dt') throw Object.assign(new Error('Only a tab from the list can be closed here.'), { code: 'not_a_tab' });
      return { port: 19222, id: args.id, closed: true, opened: 'new-1' };
    },
  };
  const post = (body) => agent.fetch('/browser/tabs/close', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ok = await post({ id: 't1', port: 19222 });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { port: 19222, id: 't1', closed: true, opened: 'new-1' });
  assert.deepEqual(seen[0], { port: 19222, id: 't1' });
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ id: 'gone' })).status, 404);
  assert.equal((await post({ id: 'dt' })).status, 400);
  const noToken = await agent.fetch('/browser/tabs/close', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"id":"t1"}' });
  assert.equal(noToken.status, 401);
});

/* ---------- the × in the picker, lifted and run (D139) ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function liftClose({ reply }) {
  const at = panelJs.indexOf('function closeTabButton(');
  assert.ok(at >= 0);
  const src = panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
  const sent = [];
  const notices = [];
  const made = [];
  const document = {
    createElement: (tag) => {
      const node = {
        tag, className: '', textContent: '', title: '', disabled: false, attrs: {}, handlers: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(type, fn) { this.handlers[type] = fn; },
      };
      made.push(node);
      return node;
    },
  };
  const refiltered = [];
  const closeTabButton = new Function('document', 'send', 'MSG', 'notice', 'explainReply', 'filterTabPicker', `${src}\nreturn closeTabButton;`)(
    document,
    async (kind, body) => { sent.push([kind, body]); return reply; },
    { BROWSER_CLOSE_TAB: 'aida/browserCloseTab' },
    (text) => notices.push(text),
    (res) => res.error,
    () => refiltered.push(true),
  );
  const prepended = [];
  const list = { querySelector: () => null, prepend: (n) => prepended.push(n) };
  const row = { removed: false, parentElement: list, remove() { this.removed = true; } };
  return { closeTabButton, sent, notices, row, prepended, made, refiltered };
}

const click = () => {
  const event = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  return event;
};

test('the × closes that tab on the listed port, without ticking its row', async () => {
  const h = liftClose({ reply: { ok: true, data: { closed: true, opened: null } } });
  const button = h.closeTabButton({ id: 't1', title: 'A' }, h.row, 19333);
  assert.equal(button.attrs['aria-label'], 'Close A');
  const event = click();
  await button.handlers.click(event);
  assert.ok(event.prevented, 'the row is a label; the click must not tick it');
  assert.deepEqual(h.sent, [['aida/browserCloseTab', { id: 't1', port: 19333 }]]);
  assert.equal(h.row.removed, true);
  assert.equal(h.refiltered.length, 1, 'the search count follows the close (D376)');
  assert.deepEqual(h.notices, []);
});

test('the last tab closed says a new one was opened, and the list says it is empty', async () => {
  const h = liftClose({ reply: { ok: true, data: { closed: true, opened: 'new-1' } } });
  const button = h.closeTabButton({ id: 't1', title: 'A' }, h.row, 19222);
  await button.handlers.click(click());
  assert.match(h.notices[0], /last tab, so a new tab was opened/);
  assert.equal(h.prepended[0]?.textContent, 'No open tabs on the debug port.');
});

test('a close that fails keeps the row and says why', async () => {
  const h = liftClose({ reply: { ok: false, error: 'browser_not_connected' } });
  const button = h.closeTabButton({ id: 't1', title: 'A' }, h.row, 19222);
  await button.handlers.click(click());
  assert.equal(h.row.removed, false);
  assert.equal(button.disabled, false, 'pressable again');
  assert.equal(h.refiltered.length, 0);
  assert.match(h.notices[0], /Could not close that tab: browser_not_connected/);
});
