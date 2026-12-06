import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * The panel cannot be imported — it touches the DOM at module scope — so the
 * functions under test are lifted out of it and run against a document stub
 * ([D139](../../SUMMARIZE.md#d139)). A source-string assertion about what a
 * renderer draws would be satisfied by the code written to satisfy it.
 */
function slice(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is not in panel.js under that name`);
  // Keep the `async` when there is one: a slice that starts at `function`
  // takes a body whose `await` is then a syntax error.
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
}

/**
 * Enough of a document to build nodes into. Not a DOM: the panel only ever
 * assigns `innerHTML` the empty string, and this asserts that rather than
 * implementing a parser for the case that must not exist.
 */
function fakeDom() {
  const make = (tag) => ({
    tag,
    className: '',
    textContent: '',
    dataset: {},
    style: {},
    children: [],
    append(...kids) { this.children.push(...kids); },
    addEventListener() {},
    set innerHTML(v) {
      assert.equal(v, '', 'the panel clears nodes, it never assigns markup');
      this.children.length = 0;
    },
    get innerHTML() { return ''; },
  });
  return { createElement: make };
}

/** Every node in a subtree, so a test can count bars without walking by hand. */
function flatten(node) {
  return node.children.flatMap((c) => [c, ...flatten(c)]);
}

function liftQuota({ reply }) {
  const document = fakeDom();
  const calls = [];
  const send = async (type, payload) => { calls.push({ type, payload }); return reply(calls.length); };
  const renderSubQuota = new Function(
    'document', 'send', 'MSG', 'explainReply',
    `${slice('subTypeOf')}\n${slice('quotaBar')}\n${slice('resetHint')}\n${slice('renderSubQuota')}\nreturn renderSubQuota;`,
  )(document, send, { SUB_QUOTA: 'aida/subQuota' }, (r) => r.error ?? 'failed');
  return { renderSubQuota, document, calls };
}

const QUOTA = {
  ok: true,
  data: {
    windows: [{ group: 'Consumer', name: '5-hour', remainingFraction: 0.7, resetTime: '2026-09-04T14:20:00Z' }],
    models: [{ modelId: 'gemini-3.8-flash-high', remainingFraction: 0.08 }],
  },
};

test('the quota draws a bar per window and per model, with the tone from the number', async () => {
  const { renderSubQuota, document } = liftQuota({ reply: () => QUOTA });
  const box = document.createElement('div');

  await renderSubQuota(box, 'antigravity', QUOTA);

  const bars = flatten(box).filter((n) => n.className === 'quota-fill');
  assert.equal(bars.length, 2, 'one for the rolling window, one for the model');
  assert.equal(bars[0].style.width, '70%');
  assert.equal(bars[0].dataset.tone, 'ok');
  // 8% is the reading the eye should catch before it reads a word.
  assert.equal(bars[1].style.width, '8%');
  assert.equal(bars[1].dataset.tone, 'out');
  assert.ok(
    flatten(box).some((n) => n.className === 'quota-reset' && n.textContent.startsWith('resets ')),
    'and the window says when it comes back',
  );
});

test('refreshing replaces the bars rather than stacking a second set under them', async () => {
  // The button redraws into the same box, so a renderer that appended would
  // double the quota on every press — and each press would look like it worked.
  const { renderSubQuota, document, calls } = liftQuota({ reply: () => QUOTA });
  const box = document.createElement('div');

  await renderSubQuota(box, 'antigravity', QUOTA);
  const first = flatten(box).filter((n) => n.className === 'quota-fill').length;
  assert.equal(calls.length, 0, 'the first paint uses the reply the detail already fetched');

  await renderSubQuota(box, 'antigravity');
  assert.deepEqual(calls, [{ type: 'aida/subQuota', payload: { id: 'antigravity' } }], 'and a refresh goes and asks');
  assert.equal(flatten(box).filter((n) => n.className === 'quota-fill').length, first, 'same count, not twice it');
});

test('a quota that cannot be read says so, in its own box', async () => {
  const { renderSubQuota, document } = liftQuota({ reply: () => ({ ok: false, error: 'quota_unavailable' }) });
  const box = document.createElement('div');

  // Drawn once, then refreshed into a failure: the stale bars go, because a bar
  // left standing under a failed read is a number nobody measured.
  await renderSubQuota(box, 'antigravity', QUOTA);
  await renderSubQuota(box, 'antigravity');

  assert.equal(flatten(box).filter((n) => n.className === 'quota-fill').length, 0);
  const note = box.children.find((n) => n.className === 'models-note');
  assert.match(note.textContent, /^Quota unavailable: /);
});

test('the refresh button re-reads the quota and the saved model list, after the pending tick', () => {
  // The wiring, which is not something the renderer above can show. The models
  // are re-read from the subscription's file, so an edit to it shows. A tick is
  // saved on a 400ms debounce, so it is flushed first — otherwise a refresh
  // pressed just after one would repaint the box from the older stored set.
  const card = slice('subCard');
  const handler = card.slice(card.indexOf("refresh.addEventListener('click'"));
  const body = handler.slice(0, handler.indexOf('\n    });'));

  assert.match(body, /renderSubDetail\(detail, quota, sub\.id, \{ saved: true \}\)/, 'models from the saved file, and the quota');
  assert.ok(body.indexOf('flushSubModels()') < body.indexOf('renderSubDetail('), 'the pending tick is saved first');
  // Pressed twice while the first is still out, the second read would land on a
  // box the first is about to clear.
  assert.match(body, /refresh\.disabled = true/);
  assert.match(body, /finally/, 'and it comes back even when the read fails');
  // Drawn signed in or not: signed out, it is how a saved file placed by hand
  // is noticed. But a quota and models belong to a connection, so a card still
  // signed out stops before reading them...
  assert.doesNotMatch(card, /if \(sub\.connected\) \{\s+const refresh/);
  assert.ok(body.indexOf('if (!connected) return;') > 0);
  assert.ok(body.indexOf('if (!connected) return;') < body.indexOf('renderSubDetail('));
  // ...and one whose sign-in changed is drawn again whole, Sign out or Connect.
  assert.match(body, /freshSub\.connected !== sub\.connected\) \{\s+loadSubs\(\{ saved: true \}\);/);
});

test('Refresh drops the agent’s token first, so it and the card read the saved file', () => {
  const card = slice('subCard');
  const handler = card.slice(card.indexOf("refresh.addEventListener('click'"));
  const body = handler.slice(0, handler.indexOf('\n    });'));
  const reload = body.indexOf('send(MSG.SUB_RELOAD, { id: sub.id })');
  assert.ok(reload > 0, 'the token is reloaded');
  assert.ok(reload < body.indexOf('send(MSG.SUBS)'), 'before the status is read');
});

test('Refetch is drawn only where there is a CLI file, and refreshes after a copy', () => {
  const card = slice('subCard');
  const at = card.indexOf('if (sub.cliFile) {');
  assert.ok(at > 0, 'gated on the file the agent names');
  const block = card.slice(at, card.indexOf('status.insertBefore(refetch, refresh);', at));
  assert.match(block, /send\(MSG\.SUB_REFETCH, \{ id: sub\.id \}\)/);
  assert.match(block, /if \(res\.ok\) refresh\.click\(\);/, 'a copy is followed by the Refresh');
  assert.match(block, /finally/, 'and the button comes back even when it fails');
});

test('the Refetch note names what changed, never a value', () => {
  const note = new Function(`${slice('subRefetchNote')}\nreturn subRefetchNote;`)();
  assert.equal(note({ from: '~/.codex/auth.json', created: false, changed: ['accessToken', 'refreshToken'] }),
    'Copied from ~/.codex/auth.json: access token, refresh token.');
  assert.equal(note({ from: '~/.codex/auth.json', created: false, changed: [] }), 'Already the same as ~/.codex/auth.json.');
  assert.equal(note({ from: '~/.claude/.credentials.json', created: true, changed: ['accessToken'] }), 'Signed in from ~/.claude/.credentials.json.');
});

test('the Subs tab Refresh repaints open cards too, through the same read as the card\'s Refresh', () => {
  const at = panelJs.indexOf("el('modelsRefresh')?.addEventListener('click'");
  const handler = panelJs.slice(at, panelJs.indexOf('\n});', at));
  assert.match(handler, /flushSubModels\(\)\.then\(\(\) => loadSubs\(\{ saved: true \}\)\)/);
  // And it reaches the read: loadSubs → subCard → the card painted open.
  assert.match(slice('loadSubs'), /subCard\(sub, \{ saved, first: byId\.get\(sub\.type\) \?\? null \}\)/);
  assert.match(slice('subCard'), /if \(startOpen && sub\.connected\) loadDetail\(\{ saved \}\)/);
});

test('a Refresh is marked as one, and a first open is not (both ask the backend since D314)', async () => {
  const document = fakeDom();
  const calls = [];
  const send = async (type, payload) => {
    calls.push({ type, payload });
    return type === 'aida/subModels'
      ? { ok: true, data: { models: ['m1'], selected: ['m1'], limits: {} } }
      : { ok: true, data: {} };
  };
  const renderSubDetail = new Function(
    'document', 'send', 'MSG', 'explainReply', 'showError', 'loadProviders', 'saveSubModels', 'tokens',
    `${slice('subTypeOf')}\n${slice('quotaBar')}\n${slice('resetHint')}\n${slice('renderSubQuota')}\n${slice('renderSubDetail')}\nreturn renderSubDetail;`,
  )(document, send, { SUB_MODELS: 'aida/subModels', SUB_QUOTA: 'aida/subQuota' }, (r) => r.error, () => {}, () => {}, () => {}, () => null);

  const body = document.createElement('div');
  const quota = document.createElement('div');
  await renderSubDetail(body, quota, 'codex');
  await renderSubDetail(body, quota, 'codex', { saved: true });
  const asked = calls.filter((c) => c.type === 'aida/subModels').map((c) => c.payload);
  assert.deepEqual(asked, [{ id: 'codex' }, { id: 'codex', saved: true }]);
});

function liftDetail(reply) {
  const document = fakeDom();
  const send = async (type) => (type === 'aida/subModels' ? { ok: true, data: reply } : { ok: true, data: {} });
  const renderSubDetail = new Function(
    'document', 'send', 'MSG', 'explainReply', 'showError', 'loadProviders', 'saveSubModels', 'tokens',
    `${slice('subTypeOf')}\n${slice('quotaBar')}\n${slice('resetHint')}\n${slice('renderSubQuota')}\n${slice('renderSubDetail')}\nreturn renderSubDetail;`,
  )(document, send, { SUB_MODELS: 'aida/subModels', SUB_QUOTA: 'aida/subQuota' }, (r) => r.error, () => {}, () => {}, () => {}, () => null);
  return { document, renderSubDetail };
}

test('a model whose id says disabled is listed with its tick switched off, and not counted (D407)', async () => {
  const { document, renderSubDetail } = liftDetail({
    // Even a selection naming it, as a record ticked before D407 might.
    models: ['gemini-4-argon-medium', 'gemini-4-carbon-disabled'], selected: ['gemini-4-argon-medium', 'gemini-4-carbon-disabled'], limits: {}, source: 'backend',
  });
  const body = document.createElement('div');
  await renderSubDetail(body, document.createElement('div'), 'antigravity');
  const rows = flatten(body).filter((n) => n.tag === 'label');
  const box = (row) => row.children.find((c) => c.type === 'checkbox');
  assert.deepEqual(rows.map((r) => r.className), ['sub-model', 'sub-model is-disabled']);
  assert.deepEqual(rows.map((r) => [box(r).checked, Boolean(box(r).disabled)]), [[true, false], [false, true]]);
  assert.match(rows[1].title, /disabled/);
  assert.equal(flatten(body).find((n) => n.className === 'sub-subhead').textContent, 'Show in Chat — 1 of 1 ticked');
});

test('a model the backend has just added is marked new and left unticked; a retired one is named (D314)', async () => {
  const { document, renderSubDetail } = liftDetail({
    models: ['gpt-7', 'gpt-6-luna'], selected: ['gpt-6-luna'], limits: {}, added: ['gpt-7'], retired: ['gpt-5.6-sol'], source: 'backend',
  });
  const body = document.createElement('div');
  await renderSubDetail(body, document.createElement('div'), 'codex', { saved: true });
  const rows = flatten(body).filter((n) => n.className === 'sub-model');
  const marks = rows.map((r) => r.children.some((c) => c.className === 'sub-model-new' && c.textContent === 'new'));
  assert.deepEqual(marks, [true, false]);
  assert.deepEqual(rows.map((r) => r.children[0].checked), [false, true], 'the new one is not ticked');
  const note = flatten(body).find((n) => n.className === 'sub-models-note');
  assert.equal(note.textContent, '1 new — tick to show in Chat · no longer offered: gpt-5.6-sol');
});

test('a list the backend did not give says so; an unchanged one says nothing', async () => {
  const stale = liftDetail({ models: ['m'], selected: ['m'], limits: {}, added: [], retired: [], source: 'saved' });
  const body = stale.document.createElement('div');
  await stale.renderSubDetail(body, stale.document.createElement('div'), 'codex');
  assert.match(flatten(body).find((n) => n.className === 'sub-models-note').textContent, /could not be reached; this is the last list it gave/);

  const same = liftDetail({ models: ['m'], selected: ['m'], limits: {}, added: [], retired: [], source: 'backend' });
  const quiet = same.document.createElement('div');
  await same.renderSubDetail(quiet, same.document.createElement('div'), 'codex');
  assert.equal(flatten(quiet).find((n) => n.className === 'sub-models-note'), undefined);
});

test('a sign-in the backend refused even after a fresh token is said at the top, over the saved list', async () => {
  const detail = 'Codex sign-in expired: Refetch, or sign in again.';
  const { document, renderSubDetail } = liftDetail({
    models: ['m'], selected: ['m'], limits: {}, added: [], retired: [], source: 'saved', signinExpired: true, detail,
  });
  const body = document.createElement('div');
  await renderSubDetail(body, document.createElement('div'), 'codex');
  assert.equal(body.children[0].className, 'sub-expired', 'first, above the list');
  assert.equal(body.children[0].textContent, detail);
  assert.ok(flatten(body).some((n) => n.className === 'sub-model'), 'the saved list is still drawn');
  // Not "could not be reached": it was reached, and it said no.
  assert.equal(flatten(body).find((n) => n.className === 'sub-models-note').textContent, 'the last list the backend gave');

  const fine = liftDetail({ models: ['m'], selected: ['m'], limits: {}, added: [], retired: [], source: 'backend' });
  const quiet = fine.document.createElement('div');
  await fine.renderSubDetail(quiet, fine.document.createElement('div'), 'codex');
  assert.equal(flatten(quiet).find((n) => n.className === 'sub-expired'), undefined);
});

test('renderSubQuota renders quota buckets table when buckets array is present', async () => {
  const BUCKETS_QUOTA = {
    ok: true,
    data: {
      buckets: [
        { bucket: '5-Hour Session', utilization: '0%', remaining: '100%', status: 'allowed', resetsAt: '2026-09-05T20:50:00Z' },
        { bucket: '7-Day Weekly', utilization: '13%', remaining: '87%', status: 'allowed', resetsAt: '2026-09-09T14:00:00Z' },
        { bucket: 'Extra Usage', utilization: '$0.00 / $29.00', remaining: '$29.00', status: 'allowed', resetsAt: 'Monthly' },
        { bucket: 'Account Lock', utilization: 'None (locked_reason: null)', remaining: '—', status: 'Normal', resetsAt: '—' },
      ],
      windows: [
        { group: 'Anthropic Claude', name: 'Session (5-Hour)', remainingFraction: 1, resetTime: '2026-09-05T20:50:00Z' },
      ],
      models: [],
    },
  };

  const { renderSubQuota, document } = liftQuota({ reply: () => BUCKETS_QUOTA });
  const box = document.createElement('div');

  await renderSubQuota(box, 'claude', BUCKETS_QUOTA);

  const subheads = flatten(box).filter((n) => n.className === 'sub-subhead');
  assert.ok(subheads.some((h) => h.textContent === 'Quota Buckets'), 'Quota Buckets subhead is rendered');

  const tables = flatten(box).filter((n) => n.tag === 'table');
  assert.equal(tables.length, 1, 'one md-table is rendered');

  const tableRows = flatten(tables[0]).filter((n) => n.tag === 'tr');
  assert.equal(tableRows.length, 5, 'header row + 4 data rows');
});


/* ---------- the sign-in wait, and the way out of it ---------- */

/**
 * Fake timers, so a poll that ticks every two seconds is a test that takes
 * none. The names are the `new Function` parameters below, which shadow the
 * globals inside the lifted source.
 */
function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimeout: (fn) => { pending.set(next, fn); return next++; },
    clearTimeout: (id) => { pending.delete(id); },
    /** Run every callback queued right now, and only those. */
    async flush() {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, fn] of due) await fn();
    },
    get size() { return pending.size; },
  };
}

function liftPoll({ reply }) {
  const timers = fakeTimers();
  const seen = [];
  const send = async (type) => { seen.push(type); return reply(); };
  const lifted = new Function(
    'send', 'MSG', 'loadSubs', 'loadProviders', 'setTimeout', 'clearTimeout',
    `let subsPoll = null;\n${slice('pollSubs')}\n${slice('cancelSubPoll')}\n`
    + 'return { pollSubs, cancelSubPoll, polling: () => subsPoll !== null };',
  )(
    send,
    { SUBS: 'aida/subs' },
    () => seen.push('redraw'),
    () => seen.push('providers'),
    timers.setTimeout,
    timers.clearTimeout,
  );
  return { ...lifted, timers, seen };
}

const CONNECTED = { ok: true, data: { subs: [{ id: 'antigravity', connected: true }] } };
const NOT_YET = { ok: true, data: { subs: [{ id: 'antigravity', connected: false }] } };

test('a sign-in that lands redraws the card and refreshes the picker', async () => {
  let answer = NOT_YET;
  const { pollSubs, timers, seen, polling } = liftPoll({ reply: () => answer });

  pollSubs('antigravity');
  await timers.flush();
  assert.deepEqual(seen, ['aida/subs'], 'still waiting, and it has asked once');
  assert.equal(polling(), true);

  answer = CONNECTED;
  await timers.flush();
  assert.deepEqual(seen, ['aida/subs', 'aida/subs', 'redraw', 'providers']);
  assert.equal(polling(), false, 'and it stops asking');
  assert.equal(timers.size, 0, 'with nothing left scheduled');
});

test('cancelling a sign-in stops the poll, including the tick already awaiting a reply', async () => {
  // The race Cancel actually has to survive: the button is pressed while a
  // `/subs` request is in the air. A plain boolean flag could not see this —
  // the reply lands after the cancel, and the redraw it triggers would put the
  // card back into the state the person just left.
  let land = null;
  const inFlight = new Promise((resolve) => { land = resolve; });
  const { pollSubs, cancelSubPoll, timers, seen, polling } = liftPoll({ reply: () => inFlight });

  pollSubs('antigravity');
  const tick = timers.flush();
  cancelSubPoll();
  assert.equal(polling(), false);

  land(CONNECTED);
  await tick;

  assert.deepEqual(seen, ['aida/subs'], 'the reply is read and dropped — no redraw, no picker refresh');
  assert.equal(timers.size, 0, 'and no further tick was scheduled');
});

test('a cancelled wait can be started again', async () => {
  // `pollSubs` refuses to start a second poll while one is running, so a Cancel
  // that left the old one standing would make Connect do nothing for ever.
  const { pollSubs, cancelSubPoll, timers, seen, polling } = liftPoll({ reply: () => CONNECTED });

  pollSubs('antigravity');
  cancelSubPoll();
  assert.equal(timers.size, 0, 'the scheduled tick is cleared, not left to fire');

  pollSubs('antigravity');
  assert.equal(polling(), true);
  await timers.flush();
  assert.ok(seen.includes('redraw'));
});

test('the Cancel button ends the wait without touching the sign-in itself', () => {
  const connect = slice('connectSub');
  const wait = connect.slice(connect.indexOf('authUrl'));

  assert.match(wait, /Waiting for sign-in…/, 'it is the waiting state this appears in');
  assert.match(wait, /cancelSubPoll\(\)/, 'and pressing it drops the watch');
  assert.match(wait, /button\.disabled = false/, 'and puts Connect back');
  // The consent page is the user's own tab, possibly with a password half
  // typed in it. Cancel stops waiting; it does not reach into the browser.
  assert.doesNotMatch(wait, /tabs\.remove|tabs\.update/);
});

/* ---------- which cards are folded open ---------- */

function liftFold() {
  const subFolds = new Map();
  const subStartsOpen = new Function(
    'subFolds', `${slice('subStartsOpen')}\nreturn subStartsOpen;`,
  )(subFolds);
  return { subStartsOpen, subFolds };
}

test('a card opens as it was left, and a card nobody has folded follows the old rule', () => {
  const { subStartsOpen, subFolds } = liftFold();

  // Never folded either way: `null` from the agent, and the rule that predates
  // the store applies — connected opens, so the checkboxes are not hidden
  // behind a click on a card that looks like a static line.
  assert.equal(subStartsOpen({ id: 'antigravity', connected: true, expanded: null }), true);
  assert.equal(subStartsOpen({ id: 'copilot', connected: false, expanded: null }), false);
  // A subscription listed before the fold was stored carries no field at all.
  assert.equal(subStartsOpen({ id: 'claude', connected: true }), true);

  // Stored, and it wins over the connected default in both directions —
  // including the one that matters, a connected card deliberately folded shut.
  assert.equal(subStartsOpen({ id: 'antigravity', connected: true, expanded: false }), false);
  assert.equal(subStartsOpen({ id: 'copilot', connected: false, expanded: true }), true);

  // And what this panel just watched happen beats both, for the redraw that
  // lands before the save does.
  subFolds.set('antigravity', true);
  assert.equal(subStartsOpen({ id: 'antigravity', connected: true, expanded: false }), true);
});

test('a card records only a fold somebody performed, not the one the paint queued', () => {
  // `<details>` queues its `toggle` event rather than dispatching it, so the
  // `setAttribute('open')` that paints a card arrives at the same listener a
  // click does. Without the guard, every paint of every card would write back
  // the value it was just painted from — on a list of five, on every redraw.
  const card = slice('subCard');
  const handler = card.slice(card.indexOf("card.addEventListener('toggle'"));
  const body = handler.slice(0, handler.indexOf('\n  });'));

  assert.match(body, /if \(card\.open === folded\) return;/, 'the paint\'s own toggle is not a change');
  assert.match(body, /subFolds\.set\(sub\.id, card\.open\)/, 'what the panel saw, ahead of the save');
  assert.match(body, /MSG\.SUB_SET_EXPANDED/, 'and the save itself');

  // The old in-memory scrape is gone: it only survived a redraw, and it could
  // only remember *open*, so a card just folded shut sprang back.
  assert.doesNotMatch(slice('loadSubs'), /details\[open\]/);
});

/* ---------- more than one account per subscription (D344) ---------- */

function liftChoices() {
  const subTypes = [/^const SUB_TYPES = .*$/m, /^const KEY_TYPES = .*$/m].map((re) => panelJs.match(re)[0]).join('\n');
  return new Function(
    'providerCache',
    `${subTypes}\n${slice('subTypeOf')}\n${slice('subProviderName')}\n${slice('vendorModel')}\n${slice('chatChoices')}\n${slice('displayChoiceLabel')}\n${slice('providerShown')}\n`
    + 'return { chatChoices, displayChoiceLabel, subTypeOf };',
  )([]);
}

test('the picker names an account by its handle once its type has two', () => {
  const { chatChoices } = liftChoices();
  const sub = (name, type, handle, models, connected = true) => ({ name, type, handle, connected, ok: true, models });
  const opus = [{ id: 'claude-opus-5', vendor: 'anthropic' }];
  const luna = [{ id: 'gpt-5.6-luna', vendor: 'openai' }];
  const labels = chatChoices([
    sub('claude', 'claude', '#m1', opus),
    sub('claude-2', 'claude', '#m2', opus),
    sub('codex', 'codex', '#m1', luna),
    sub('codex-2', 'codex', '#m2', luna, false),
  ]).map((c) => [c.provider, c.label]);
  assert.deepEqual(labels, [
    ['claude', 'subs · claude #m1 · anthropic/claude-opus-5'],
    ['claude-2', 'subs · claude #m2 · anthropic/claude-opus-5'],
    ['codex', 'subs · codex · openai/gpt-5.6-luna'],
  ], 'Codex has one account signed in, so it says nothing about accounts');
});

test('a conversation on a removed account names it by its handle, as unavailable', () => {
  const { displayChoiceLabel, subTypeOf } = liftChoices();
  assert.equal(displayChoiceLabel('claude-3::claude-opus-5'), 'claude #m3 · claude-opus-5');
  assert.equal(displayChoiceLabel('claude::claude-opus-5'), 'claude · claude-opus-5');
  assert.equal(displayChoiceLabel('openrouter::openai/gpt-5'), 'openrouter · openai/gpt-5');
  assert.equal(subTypeOf('antigravity-9'), 'antigravity');
  assert.equal(subTypeOf('codex'), 'codex');
});

function liftConnect({ reply }) {
  const seen = { sent: [], tabs: [], polled: [], errors: [] };
  const connectSub = new Function(
    'send', 'MSG', 'chrome', 'pollSubs', 'cancelSubPoll', 'loadSubs', 'loadProviders', 'showError', 'explainReply', 'document',
    `${slice('connectSub')}\nreturn connectSub;`,
  )(
    async (type, body) => { seen.sent.push({ type, body }); return reply(); },
    { SUB_LOGIN: 'aida/subLogin', SUB_ADD_ACCOUNT: 'aida/subAddAccount' },
    { tabs: { create: ({ url }) => seen.tabs.push(url) } },
    (id) => seen.polled.push(id),
    () => {},
    () => {},
    () => {},
    (_target, text) => seen.errors.push(text),
    (r) => r.error ?? 'failed',
    { createElement: () => ({ addEventListener() {}, remove() {} }) },
  );
  const row = { kids: [], append(n) { this.kids.push(n); } };
  const button = { textContent: 'Add account', disabled: false, parentElement: row };
  return { connectSub, seen, button };
}

test('Add account asks for the next #mN, opens its sign-in, and waits on that account', async () => {
  const { connectSub, seen, button } = liftConnect({
    reply: () => ({ ok: true, data: { account: 'claude-2', handle: '#m2', authUrl: 'https://claude.ai/oauth?x' } }),
  });
  await connectSub('claude', button, null, { add: true });
  assert.deepEqual(seen.sent, [{ type: 'aida/subAddAccount', body: { id: 'claude' } }]);
  assert.deepEqual(seen.tabs, ['https://claude.ai/oauth?x']);
  assert.deepEqual(seen.polled, ['claude-2'], 'the new account, not the type');
  assert.equal(button.textContent, 'Waiting for #m2 sign-in…', 'which account it is waiting for (D496)');
});

test('a refused Add account puts its own label back, and says why', async () => {
  const { connectSub, seen, button } = liftConnect({ reply: () => ({ ok: false, error: 'too_many_accounts' }) });
  await connectSub('claude', button, null, { add: true });
  assert.equal(button.textContent, 'Add account');
  assert.equal(button.disabled, false);
  assert.match(seen.errors[0], /too_many_accounts/);
});

/** A document with enough of a node to build a whole subscription card into. */
function cardDom() {
  const make = (tag) => ({
    tag,
    className: '',
    textContent: '',
    title: '',
    dataset: {},
    style: {},
    children: [],
    attrs: {},
    handlers: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    append(...kids) { this.children.push(...kids); },
    prepend(...kids) { this.children.unshift(...kids); },
    insertBefore(kid, ref) {
      const i = this.children.indexOf(ref);
      this.children.splice(i < 0 ? this.children.length : i, 0, kid);
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { this.handlers[type] = fn; },
  });
  return { createElement: make, createTextNode: (text) => ({ tag: '#text', textContent: text, children: [] }) };
}

function liftCard({ reply = async () => ({ ok: true }), seen = { sent: [], loads: [], providers: 0, errors: [], tabs: [] } } = {}) {
  const document = cardDom();
  const send = async (type, payload) => { seen.sent.push({ type, payload }); return reply(type, payload); };
  // `subSwapNote` is the panel's one-shot line after a Swap: held here so a
  // test can set it before a card is drawn and read it after a press.
  const lifted = new Function(
    'document', 'send', 'MSG', 'subFolds', 'subStartsOpen', 'connectSub', 'flushSubModels', 'loadSubs', 'loadProviders',
    'renderSubDetail', 'showError', 'explainReply', 'subRefetchNote', 'chrome',
    `let subSwapNote = null;\n${slice('subName')}\n${slice('drawSubState')}\n${slice('subSwapQuestion')}\n${slice('subSwappedNote')}\n${slice('subUserAgentLines')}\n${slice('subUserAgentRow')}\n${slice('subSharedLine')}\n${slice('enabledBox')}\nconst SUB_SWAP_ARM_MS = 8_000;\n${slice('subCard')}\n`
      + 'return { subCard, note: { get: () => subSwapNote, set: (v) => { subSwapNote = v; } } };',
  )(document, send, { SUB_SWAP: 'aida/subSwap', SUB_REFETCH: 'aida/subRefetch', SUB_SET_ENABLED: 'aida/subSetEnabled', SUBS: 'aida/subs', SUB_RELOAD: 'aida/subReload' }, new Map(), () => false, () => {}, async () => {},
    (opts) => { seen.loads.push(opts); }, () => { seen.providers += 1; },
    async () => {}, (host, text) => { seen.errors.push(text); host.textContent = text; }, (r) => r.detail ?? r.error ?? '', () => '',
    { tabs: { create: (opts) => seen.tabs.push(opts) } });
  return Object.assign(lifted.subCard, { lifted, seen });
}

const buttonsOf = (card) => flatten(card).filter((n) => n.tag === 'button');
const titleOf = (card) => flatten(card).find((n) => n.className === 'sub-title').textContent;

const nodeOf = (card, className) => flatten(card).find((n) => n.className === className);

test('a card whose login Refetch copied from the app says it is shared, and how to end it (D539)', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'OpenAI Codex', type: 'codex', accounts: 1, cliFile: '~/.codex/auth.json', email: 'one@example.com', id: 'codex', handle: '#m1' };
  const shared = nodeOf(subCard({ ...base, sharedWith: '~/.codex/auth.json' }), 'sub-shared');
  assert.equal(shared.textContent, 'Signed in with the Codex app’s login, copied from ~/.codex/auth.json by Refetch. The two share it, so a renewal on either side can sign the other out. To give AIDA its own, Sign out here, then Connect.');
  const claude = nodeOf(subCard({ ...base, id: 'claude', type: 'claude', label: 'Claude', sharedWith: '~/.claude/.credentials.json' }), 'sub-shared');
  assert.match(claude.textContent, /^Signed in with Claude Code’s login, copied from ~\/\.claude\/\.credentials\.json by Refetch\./);
  assert.equal(nodeOf(subCard(base), 'sub-shared'), undefined, 'its own login: nothing said');
  assert.equal(nodeOf(subCard({ ...base, connected: false, sharedWith: '~/.codex/auth.json' }), 'sub-shared'), undefined, 'signed out: nothing shared');
});

test('a Codex or Claude card says its User-Agent under the state line, and a config value the record outranks (D535)', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'OpenAI Codex', type: 'codex', accounts: 1, cliFile: null, email: 'one@example.com', id: 'codex', handle: '#m1' };
  const card = subCard({
    ...base,
    userAgent: { api: { value: 'codex_cli_rs/1.0.0', from: 'record', field: 'userAgent', shadowed: 'codex_cli_rs/9.9.9' } },
  });
  const row = nodeOf(card, 'sub-ua');
  assert.ok(row, 'drawn');
  assert.deepEqual(row.children.map((n) => n.textContent), [
    'User-Agent: codex_cli_rs/1.0.0 · from .aida/subs/codex.json, written at sign-in and Refresh',
    'config.json’s subs.codex.userAgent (codex_cli_rs/9.9.9) is not sent: this account’s record has its own, which Refresh writes. Remove userAgent from .aida/subs/codex.json to send config’s.',
  ]);
  assert.deepEqual(row.children.map((n) => n.dataset.tone ?? null), [null, 'warn']);
  // It follows the state line and the note.
  const body = nodeOf(card, 'sub-body');
  assert.deepEqual(body.children.slice(0, 3).map((n) => n.className), ['sub-status', 'sub-note', 'sub-ua']);
  assert.equal(nodeOf(subCard(base), 'sub-ua'), undefined, 'none said, none drawn');
});

test('a signed-in card has Enabled in front of its title; switched off it is grey and says why (D496, D589)', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'OpenAI Codex', type: 'codex', accounts: 2, cliFile: null, email: 'two@example.com' };

  const on = subCard({ ...base, id: 'codex-2', handle: '#m2' });
  const toggle = nodeOf(on, 'sub-enabled');
  assert.ok(toggle, 'in the header');
  const summary = on.children[0];
  assert.equal(summary.children[0], toggle, 'first in the header, before the title (D589)');
  assert.equal(summary.children[1].className, 'sub-title');
  assert.equal(toggle.children.length, 1, 'a box, no word beside it (D589)');
  assert.equal(toggle.children[0].type, 'checkbox');
  assert.equal(toggle.children[0].checked, true, 'no flag reads enabled');
  assert.equal(toggle.title, 'Enabled — offer this account’s models in Chat, Agents and the Scheduler');
  assert.equal(nodeOf(on, 'sub-state').textContent, 'Connected · two@example.com');
  assert.equal(nodeOf(on, 'sub-dot').dataset.tone, 'ok');
  let stopped = 0;
  toggle.handlers.click({ stopPropagation() { stopped += 1; } });
  assert.equal(stopped, 1, 'pressing it does not fold the card');

  const off = subCard({ ...base, id: 'codex-2', handle: '#m2', enabled: false });
  assert.equal(nodeOf(off, 'sub-enabled').children[0].checked, false);
  assert.equal(nodeOf(off, 'sub-state').textContent, 'Disabled · not offered in Chat · two@example.com');
  assert.equal(nodeOf(off, 'sub-state').dataset.tone, 'muted');
  assert.equal(nodeOf(off, 'sub-dot').dataset.tone, 'muted');
  assert.equal(nodeOf(off, 'sub-dot').title, 'Signed in, disabled');

  // Signed out (D589): a greyed, unticked box in the same place, so the titles line up.
  const out = subCard({ ...base, id: 'codex', handle: '#m1', connected: false, email: null });
  const greyed = nodeOf(out, 'sub-enabled');
  assert.equal(out.children[0].children[0], greyed, 'in front of the title');
  assert.equal(greyed.children[0].checked, false);
  assert.equal(greyed.children[0].disabled, true);
  assert.equal(greyed.title, 'Connect first, then it can be enabled');
  assert.equal(nodeOf(out, 'sub-state').textContent, 'Not connected');
});

test('a signed-in card with an appeal form has an Appeal button just before Sign out; others have none (D511)', () => {
  const subCard = liftCard();
  const url = 'https://forms.gle/hGzM9MEUv2azZsrb9';
  const base = { built: true, connected: true, label: 'Google Antigravity CLI', type: 'antigravity-cli', accounts: 2, cliFile: null, email: 'two@example.com', appealUrl: url, enabled: false, locked: true };

  const on = subCard({ ...base, id: 'antigravity-cli-2', handle: '#m2' });
  const actions = nodeOf(on, 'sub-actions');
  const appeal = actions.children[0];
  assert.equal(appeal.tag, 'button');
  assert.equal(appeal.type, 'button');
  assert.equal(appeal.className, 'secondary sub-btn sub-appeal');
  assert.equal(appeal.textContent, 'Appeal');
  assert.equal(appeal.title, 'Appeal a suspension of Google Antigravity CLI #m2');
  assert.equal(actions.children[1].textContent, 'Sign out', 'straight before it');
  const ev = { prevented: 0, stopped: 0, preventDefault() { this.prevented += 1; }, stopPropagation() { this.stopped += 1; } };
  appeal.handlers.click(ev);
  assert.deepEqual(subCard.seen.tabs, [{ url }], 'opens the form in a tab');
  assert.equal(ev.stopped, 1, 'pressing it does not fold the card');
  assert.equal(ev.prevented, 1);

  const out = subCard({ ...base, id: 'antigravity-cli', handle: '#m1', connected: false, email: null });
  assert.equal(nodeOf(out, 'secondary sub-btn sub-appeal'), undefined, 'a signed-out card has Connect, and no Appeal');
  const codex = subCard({ ...base, id: 'codex', type: 'codex', label: 'OpenAI Codex', handle: '#m1', accounts: 1, appealUrl: undefined, enabled: true, locked: undefined });
  assert.equal(nodeOf(codex, 'secondary sub-btn sub-appeal'), undefined);
  assert.equal(nodeOf(codex, 'sub-actions').children[0].textContent, 'Sign out');
});

test('a locked card shows Enabled off and greyed, and says why; an unlocked one can be pressed (D511)', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, type: 'antigravity', accounts: 1, cliFile: null, email: 'one@example.com', id: 'antigravity', handle: '#m1' };
  const locked = nodeOf(subCard({ ...base, label: 'Google Antigravity IDE', enabled: false, locked: true }), 'sub-enabled');
  assert.equal(locked.children[0].checked, false);
  assert.equal(locked.children[0].disabled, true);
  assert.equal(locked.title, 'Google Antigravity IDE is switched off in AIDA');

  const open = nodeOf(subCard({ ...base, id: 'codex', type: 'codex', label: 'OpenAI Codex', enabled: false }), 'sub-enabled');
  assert.notEqual(open.children[0].disabled, true);
  assert.equal(open.title, 'Enabled — offer this account’s models in Chat, Agents and the Scheduler');
});

test('switching Enabled saves it, redraws the line and the pickers; a refusal puts the box back (D496)', async () => {
  const card = liftCard();
  const base = { built: true, connected: true, label: 'OpenAI Codex', type: 'codex', id: 'codex', handle: '#m1', accounts: 1, cliFile: null, email: 'one@example.com' };
  const drawn = card(base);
  const box = nodeOf(drawn, 'sub-enabled').children[0];
  box.checked = false;
  await box.handlers.change();
  assert.deepEqual(card.seen.sent, [{ type: 'aida/subSetEnabled', payload: { id: 'codex', enabled: false } }]);
  assert.equal(box.disabled, false);
  assert.equal(nodeOf(drawn, 'sub-state').textContent, 'Disabled · not offered in Chat · one@example.com');
  assert.equal(card.seen.providers, 1, 'the model pickers are read again');

  const refused = liftCard({ reply: async () => ({ ok: false, error: 'not_connected', detail: 'OpenAI Codex #m1 is not signed in.' }) });
  const shown = refused({ ...base, enabled: false });
  const back = nodeOf(shown, 'sub-enabled').children[0];
  back.checked = true;
  await back.handlers.change();
  assert.equal(back.checked, false, 'as it was');
  assert.deepEqual(refused.seen.errors, ['Could not enable OpenAI Codex: OpenAI Codex #m1 is not signed in.']);
  assert.equal(refused.seen.providers, 0);
  assert.equal(nodeOf(shown, 'sub-state').textContent, 'Disabled · not offered in Chat · one@example.com');

  // Carried to the route as a PUT, through the worker.
  const read = (f) => readFileSync(new URL(`../../extension/lib/${f}`, import.meta.url), 'utf8');
  assert.match(read('agent-client.js'), /export async function subSetEnabled\(id, enabled\) \{\n {2}return request\(`\/subs\/\$\{encodeURIComponent\(id\)\}\/enabled`, \{ method: 'PUT', body: \{ enabled \} \}\);/);
  assert.match(read('messages.js'), /SUB_SET_ENABLED: 'aida\/subSetEnabled',/);
  assert.match(read('worker-handlers.js'), /\[MSG\.SUB_SET_ENABLED\]: \(\{ id, enabled \}\) => agent\.subSetEnabled\(id, enabled\),/);
});

test('Refresh redraws the state line from what /subs says now, switched off included (D496)', async () => {
  const fresh = { id: 'codex-2', type: 'codex', handle: '#m2', built: true, connected: true, enabled: false, email: 'new@example.com' };
  const card = liftCard({ reply: async (type) => (type === 'aida/subs' ? { ok: true, data: { subs: [fresh] } } : { ok: false, error: 'stub' }) });
  const drawn = card({ ...fresh, label: 'OpenAI Codex', accounts: 2, cliFile: null, enabled: true, email: 'old@example.com' });
  assert.equal(nodeOf(drawn, 'sub-state').textContent, 'Connected · old@example.com');
  await nodeOf(drawn, 'secondary sub-btn sub-refresh').handlers.click();
  assert.equal(nodeOf(drawn, 'sub-state').textContent, 'Disabled · not offered in Chat · new@example.com');
  assert.equal(nodeOf(drawn, 'sub-dot').dataset.tone, 'muted');
});

test('each account is its own card: #m2 has no Refetch and leaves on Sign out', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'Anthropic Claude', email: 'one@example.com' };
  const first = subCard({ ...base, id: 'claude', type: 'claude', handle: '#m1', accounts: 2, cliFile: '~/.claude/.credentials.json' });
  const second = subCard({ ...base, id: 'claude-2', type: 'claude', handle: '#m2', accounts: 2, cliFile: null, email: 'two@example.com' });

  assert.equal(titleOf(first), 'Anthropic Claude #m1');
  assert.equal(titleOf(second), 'Anthropic Claude #m2');
  assert.deepEqual(buttonsOf(first).map((b) => b.textContent), ['Sign out', 'Refetch', 'Refresh'], 'Add account is in the head now (D348)');
  assert.deepEqual(buttonsOf(second).map((b) => b.textContent), ['Sign out', 'Refresh']);
  assert.equal(buttonsOf(second)[0].title, 'Sign out and remove #m2');

  const alone = subCard({ ...base, id: 'codex', type: 'codex', handle: '#m1', accounts: 1, cliFile: null, label: 'OpenAI Codex' });
  assert.equal(titleOf(alone), 'OpenAI Codex', 'one account: no handle to tell apart');
  assert.ok(!buttonsOf(alone).some((b) => b.textContent === 'Add account'));
});

test('Swap is on an #m2 card where Refetch is on #m1, only while both are signed in (D491)', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'Anthropic Claude', type: 'claude', accounts: 3 };
  const first = { ...base, id: 'claude', handle: '#m1', email: 'one@example.com', cliFile: '~/.claude/.credentials.json' };
  const second = { ...base, id: 'claude-2', handle: '#m2', email: 'two@example.com', cliFile: null };

  assert.deepEqual(buttonsOf(subCard(second, { first })).map((b) => b.textContent), ['Sign out', 'Swap', 'Refresh']);
  assert.equal(buttonsOf(subCard(second, { first })).find((b) => b.textContent === 'Swap').title, 'Swap this account with Anthropic Claude #m1');
  assert.deepEqual(buttonsOf(subCard(first, { first })).map((b) => b.textContent), ['Sign out', 'Refetch', 'Refresh'], '#m1 keeps Refetch, and has no Swap');
  assert.ok(!buttonsOf(subCard(second, { first: { ...first, connected: false } })).some((b) => b.textContent === 'Swap'), '#m1 signed out: nothing to swap with');
  assert.ok(!buttonsOf(subCard(second)).some((b) => b.textContent === 'Swap'), '#m1 not known');
  assert.ok(!buttonsOf(subCard({ ...second, connected: false }, { first })).some((b) => b.textContent === 'Swap'), 'this account signed out');
});

test('Swap asks with a second press, says what happens to the conversations, then redraws (D491)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const subCard = liftCard({ reply: async () => ({ ok: true, data: { first: { email: 'two@example.com' }, second: { email: 'one@example.com' } } }) });
  const base = { built: true, connected: true, label: 'Anthropic Claude', type: 'claude', accounts: 2 };
  const first = { ...base, id: 'claude', handle: '#m1', email: 'one@example.com' };
  const card = subCard({ ...base, id: 'claude-2', handle: '#m2', email: 'two@example.com', cliFile: null }, { first });
  const swap = buttonsOf(card).find((b) => b.textContent === 'Swap');
  const note = flatten(card).find((n) => n.className === 'sub-note');

  await swap.handlers.click();
  assert.equal(subCard.seen.sent.length, 0, 'the first press only asks');
  assert.equal(swap.textContent, 'Confirm swap');
  assert.equal(note.textContent, 'Swap Anthropic Claude #m2 (two@example.com) with #m1 (one@example.com)? '
    + 'Conversations on #m1 will then run as two@example.com, and those on #m2 as one@example.com. Press Confirm swap to go ahead.');

  t.mock.timers.tick(8_000);
  assert.equal(swap.textContent, 'Swap', 'not pressed again in time: put back');
  assert.equal(note.textContent, '');

  await swap.handlers.click();
  await swap.handlers.click();
  assert.deepEqual(subCard.seen.sent, [{ type: 'aida/subSwap', payload: { id: 'claude-2' } }]);
  assert.deepEqual(subCard.seen.loads, [{ saved: true }]);
  assert.equal(subCard.seen.providers, 1, 'the picker is read again: its labels name the accounts');
  assert.deepEqual(subCard.lifted.note.get(), { id: 'claude', text: 'Swapped: #m1 is now two@example.com, #m2 is one@example.com.' });
  assert.equal(swap.textContent, 'Swap');
  assert.notEqual(swap.disabled, true);

  // The list drawn again: #m1's card says it, once, and no other card takes it.
  const other = subCard({ ...base, id: 'claude-2', handle: '#m2', email: 'one@example.com' }, { first });
  assert.equal(flatten(other).find((n) => n.className === 'sub-note').textContent, '');
  assert.notEqual(subCard.lifted.note.get(), null);
  const again = subCard(first, { first });
  assert.equal(flatten(again).find((n) => n.className === 'sub-note').textContent, 'Swapped: #m1 is now two@example.com, #m2 is one@example.com.');
  assert.equal(subCard.lifted.note.get(), null);
  assert.equal(flatten(subCard(first, { first })).find((n) => n.className === 'sub-note').textContent, '');
});

test('a refused Swap says why on the card and draws nothing again (D491)', async () => {
  const subCard = liftCard({ reply: async () => ({ ok: false, error: 'account_busy', detail: 'Anthropic Claude #m1 is answering or renewing its sign-in; swap when it is done.' }) });
  const base = { built: true, connected: true, label: 'Anthropic Claude', type: 'claude', accounts: 2 };
  const card = subCard({ ...base, id: 'claude-2', handle: '#m2', email: 'two@example.com' }, { first: { ...base, id: 'claude', handle: '#m1', email: null } });
  const swap = buttonsOf(card).find((b) => b.textContent === 'Swap');
  await swap.handlers.click();
  assert.match(flatten(card).find((n) => n.className === 'sub-note').textContent, /^Swap Anthropic Claude #m2 \(two@example\.com\) with #m1 \(#m1’s account\)\? Conversations on #m1 will then run as two@example\.com, and those on #m2 as #m1’s account\./, 'no address known: named by its handle');
  await swap.handlers.click();
  const note = flatten(card).find((n) => n.className === 'sub-note');
  assert.equal(note.textContent, 'Could not swap: Anthropic Claude #m1 is answering or renewing its sign-in; swap when it is done.');
  assert.deepEqual(subCard.seen.errors, ['', 'Could not swap: Anthropic Claude #m1 is answering or renewing its sign-in; swap when it is done.'],
    'through showError, so it can be dismissed; the question cleared one before');
  assert.deepEqual(subCard.seen.loads, []);
  assert.equal(subCard.lifted.note.get(), null);
  assert.equal(subCard.seen.providers, 0);
  assert.equal(swap.textContent, 'Swap');
});

test('after a Swap, an account with no address is named by the handle it left (D491)', () => {
  const note = new Function(`${slice('subSwappedNote')}\nreturn subSwappedNote;`)();
  const sub = { type: 'codex', handle: '#m3' };
  assert.deepEqual(note(sub, { first: { email: 'three@example.com' }, second: { email: null } }),
    { id: 'codex', text: 'Swapped: #m1 is now three@example.com, #m3 is the account that was #m1.' });
  assert.equal(note(sub, {}).text, 'Swapped: #m1 is now the account that was #m3, #m3 is the account that was #m1.');
});

test('with no CLI file on this machine, Refetch is greyed out and says why', () => {
  const subCard = liftCard();
  const base = { built: true, connected: true, label: 'OpenAI Codex', id: 'codex', type: 'codex', handle: '#m1', accounts: 1, cliFile: '~/.codex/auth.json' };
  const refetchOf = (card) => buttonsOf(card).find((b) => b.textContent === 'Refetch');

  const missing = refetchOf(subCard({ ...base, cliFileFound: false }));
  assert.equal(missing.disabled, true);
  assert.equal(missing.title, '~/.codex/auth.json is not on this machine');

  const there = refetchOf(subCard({ ...base, cliFileFound: true }));
  assert.notEqual(there.disabled, true);
  assert.match(there.title, /^Copy the tokens from ~\/\.codex\/auth\.json/);

  // An agent that does not say keeps the button as it was.
  assert.notEqual(refetchOf(subCard(base)).disabled, true);
});

/** The head's Add account and its menu, lifted with a stub page around them (D348). */
function liftAddAccount({ subs = [], polling = false } = {}) {
  const make = (tag) => {
    const node = {
      tag,
      className: '',
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      dataset: {},
      style: {},
      children: [],
      attrs: {},
      handlers: {},
      parentElement: null,
      append(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k); } },
      replaceChildren(...kids) { this.children = []; this.append(...kids); },
      remove() { const p = this.parentElement; if (p) p.children = p.children.filter((c) => c !== this); },
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      contains(n) { return n === this || this.children.some((c) => c.contains?.(n)); },
      querySelectorAll(sel) { return flatten(this).filter((n) => sel === '.sub-cancel' && n.className.includes('sub-cancel')); },
      querySelector(sel) {
        const m = /data-sub="([^"]+)"/.exec(sel);
        if (m) return this.children.find((c) => c.dataset.sub === m[1]) ?? null;
        if (sel === '.sub-note') return flatten(this).find((n) => n.className === 'sub-note') ?? null;
        return null;
      },
      getBoundingClientRect: () => ({ left: 200, right: 340, top: 10, bottom: 34 }),
    };
    return node;
  };
  const head = make('div');
  const button = make('button');
  button.textContent = 'Waiting for sign-in…';
  button.disabled = true;
  head.append(button);
  const menu = make('div');
  menu.hidden = true;
  const list = make('div');
  const nodes = { subsAddAccount: button, subsAddMenu: menu, subsList: list };
  const connects = [];
  const api = new Function(
    'document', 'el', 'window', 'connectSub', 'subsPoll', 'subsShown',
    `const SUB_MAX_ACCOUNTS = 9;\n${slice('subsToAdd')}\n${slice('subAddBlocked')}\n${slice('subAddCaption')}\n${slice('renderSubsAdd')}\n${slice('setSubsAddMenu')}\n${slice('addSubAccount')}\n`
    + 'return { subsToAdd, renderSubsAdd, setSubsAddMenu, addSubAccount };',
  )({ createElement: make }, (id) => nodes[id] ?? null, { innerWidth: 360 },
    (...args) => connects.push(args), polling ? {} : null, subs);
  return { ...api, button, menu, list, head, connects, make };
}

const signedIn = (id, label, accounts = 1, extra = {}) => ({ id, type: id, label, built: true, connected: true, accounts, ...extra });

test('Add account lists all four subscriptions, their accounts and the #mN it adds; greyed ones say why (D496)', () => {
  const codexes = Array.from({ length: 8 }, (_, i) => ({ ...signedIn('codex', 'OpenAI Codex', 9), id: `codex-${i + 2}`, handle: `#m${i + 2}` }));
  const subs = [
    signedIn('claude', 'Anthropic Claude', 2, { handle: '#m1', next: { id: 'claude-3', handle: '#m3' } }),
    { ...signedIn('claude', 'Anthropic Claude', 2), id: 'claude-2', handle: '#m2' },
    signedIn('codex', 'OpenAI Codex', 9, { handle: '#m1', next: null }),
    ...codexes,
    // #m1 signed out with #m2 still there: listed, greyed, and counted as one.
    { ...signedIn('antigravity', 'Google Antigravity IDE', 2, { handle: '#m1', next: { id: 'antigravity-3', handle: '#m3' } }), connected: false },
    { ...signedIn('antigravity', 'Google Antigravity IDE', 2), id: 'antigravity-2', handle: '#m2' },
    signedIn('antigravity-cli', 'Google Antigravity CLI', 1, { handle: '#m1', next: { id: 'antigravity-cli-2', handle: '#m2' } }),
    // One sign-in, ever (D512): not a line at all, rather than one that is always "full".
    signedIn('agy', 'Google Antigravity (agy)', 1, { handle: '#m1', next: null, singleAccount: true }),
    { id: 'gemini', label: 'Gemini', built: false, connected: false },
  ];
  const { setSubsAddMenu, renderSubsAdd, button, menu } = liftAddAccount({ subs });
  renderSubsAdd();
  assert.equal(button.textContent, 'Add account');
  assert.equal(button.disabled, false);

  setSubsAddMenu(true);
  assert.equal(menu.hidden, false);
  assert.equal(button.attrs['aria-expanded'], 'true');
  assert.deepEqual(menu.children.map((i) => [i.textContent, i.children[0].textContent, i.disabled]), [
    ['Anthropic Claude', '#m1 · #m2 — Adds #m3 — 2 of 9 accounts', false],
    ['OpenAI Codex', '#m1 · #m2 · #m3 · #m4 · #m5 · #m6 · #m7 · #m8 · #m9 — full — 9 of 9 accounts', true],
    ['Google Antigravity IDE', '#m2 — Sign in to #m1 on its card first — 1 of 9 accounts', true],
    ['Google Antigravity CLI', '#m1 — Adds #m2 — 1 of 9 accounts', false],
  ], 'one line per subscription, from its first account; #m2 cards and unbuilt ones are not lines');
  assert.equal(menu.style.top, '40px');
  assert.equal(menu.style.right, '20px', 'under the button, right edges together');

  setSubsAddMenu(false);
  assert.equal(menu.hidden, true);
  assert.equal(button.attrs['aria-expanded'], 'false');
});

test('a subscription with nothing signed in is listed with its reason and no accounts (D496)', () => {
  const { setSubsAddMenu, menu } = liftAddAccount({
    subs: [{ ...signedIn('claude', 'Anthropic Claude', 1, { handle: '#m1', next: { id: 'claude-2', handle: '#m2' } }), connected: false }],
  });
  setSubsAddMenu(true);
  assert.deepEqual(menu.children.map((i) => [i.children[0].textContent, i.disabled]), [
    ['Sign in to #m1 on its card first — 0 of 9 accounts', true],
  ]);
});

test('picking one starts its add sign-in on the head button, with errors going into its opened card', () => {
  const { setSubsAddMenu, button, menu, list, make, connects } = liftAddAccount({ subs: [signedIn('codex', 'OpenAI Codex', 1, { handle: '#m1', next: { id: 'codex-2', handle: '#m2' } })] });
  const card = make('details');
  card.dataset.sub = 'codex';
  const note = make('div');
  note.className = 'sub-note';
  card.append(note);
  list.append(card);

  setSubsAddMenu(true);
  let stopped = 0;
  menu.children[0].handlers.click({ stopPropagation() { stopped += 1; } });
  assert.equal(stopped, 1, 'the document click that closes menus does not see it');
  assert.equal(menu.hidden, true);
  assert.equal(card.attrs.open, '');
  assert.equal(connects.length, 1);
  const [id, onButton, errorTarget, opts] = connects[0];
  assert.deepEqual([id, onButton, errorTarget, opts], ['codex', button, note, { add: true }]);
});

test('with nothing signed in the head button still opens, to say why; mid sign-in it is left alone', () => {
  const none = liftAddAccount({ subs: [{ ...signedIn('codex', 'OpenAI Codex'), connected: false }] });
  none.renderSubsAdd();
  assert.equal(none.button.disabled, false, 'the menu is where the reason is (D496)');
  assert.match(none.button.attrs['aria-label'], /#m2 and up/);
  const empty = liftAddAccount({ subs: [] });
  empty.renderSubsAdd();
  assert.equal(empty.button.disabled, true, 'before Subs has loaded there is nothing to list');

  const busy = liftAddAccount({ subs: [signedIn('codex', 'OpenAI Codex')], polling: true });
  const cancel = busy.make('button');
  cancel.className = 'secondary sub-btn sub-cancel';
  busy.head.append(cancel);
  busy.renderSubsAdd();
  assert.equal(busy.button.textContent, 'Waiting for sign-in…');
  assert.ok(busy.head.children.includes(cancel));

  // The wait over (signed in, or out of time): the redraw puts it back.
  const done = liftAddAccount({ subs: [signedIn('codex', 'OpenAI Codex', 2)] });
  const left = done.make('button');
  left.className = 'secondary sub-btn sub-cancel';
  done.head.append(left);
  done.renderSubsAdd();
  assert.equal(done.button.textContent, 'Add account');
  assert.equal(done.button.disabled, false);
  assert.ok(!done.head.children.includes(left), 'the Cancel goes with the wait');
});

test('Add account is one button in the Subscriptions head, hidden in the web panel, with the agent\'s limit', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /<strong>Subscriptions<\/strong>[\s\S]*?id="subsAddAccount"[\s\S]*?<\/div>\s*<div class="attach-menu subs-add-menu" id="subsAddMenu" role="menu" hidden><\/div>/);
  assert.match(panelJs, /\n  subsShown = res\.data\.subs;\n  renderSubsAdd\(\);\n}/, 'redrawn with the list');
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const hidden = css.slice(css.indexOf('html[data-web] #flowBtn,'), css.indexOf('display: none', css.indexOf('html[data-web] #flowBtn,')));
  assert.ok(hidden.includes('html[data-web] #subsAddAccount,'));
  assert.ok(hidden.includes('html[data-web] #subsAddMenu,'));
  const accounts = readFileSync(new URL('../src/subs/accounts.js', import.meta.url), 'utf8');
  assert.equal(Number(/MAX_ACCOUNTS = (\d+)/.exec(accounts)[1]), Number(/const SUB_MAX_ACCOUNTS = (\d+);/.exec(panelJs)[1]));
});

test('D559: on a card that can be updated, Update comes before Refresh, Refetch before both', () => {
  const card = liftCard();
  const drawn = card({ id: 'agy', type: 'agy', label: 'Google Antigravity CLI', built: true, connected: true, enabled: true, email: 'one@example.com', updatable: true, version: 'agy 1.5.22', cliFile: '~/.gemini/agy.json' });
  const buttons = (row) => row.children.filter((c) => /sub-btn/.test(c.className ?? '')).map((c) => c.textContent);
  assert.deepEqual(buttons(nodeOf(drawn, 'sub-status')), ['Refetch', 'Update', 'Refresh']);
  const plain = card({ id: 'codex', type: 'codex', label: 'OpenAI Codex', built: true, connected: true, enabled: true, email: 'one@example.com', cliFile: null });
  assert.deepEqual(buttons(nodeOf(plain, 'sub-status')), ['Refresh'], 'no Update: Refresh alone, as before');
});
