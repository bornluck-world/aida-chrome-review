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
    `${slice('quotaBar')}\n${slice('resetHint')}\n${slice('renderSubQuota')}\nreturn renderSubQuota;`,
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

test('the refresh button re-reads the quota alone, not the whole card', () => {
  // The wiring, which is not something the renderer above can show. Re-reading
  // the models here would repaint the checkboxes from the last *stored*
  // selection, and a tick is saved on a 400ms debounce — so a refresh pressed
  // just after a tick would undo it on screen.
  const card = slice('subCard');
  const handler = card.slice(card.indexOf("refresh.addEventListener('click'"));
  const body = handler.slice(0, handler.indexOf('\n    });'));

  assert.match(body, /renderSubQuota\(/, 'the button redraws the quota');
  assert.doesNotMatch(body, /renderSubDetail\(/, 'and nothing else');
  // Pressed twice while the first is still out, the second read would land on a
  // box the first is about to clear.
  assert.match(body, /refresh\.disabled = true/);
  assert.match(body, /finally/, 'and it comes back even when the read fails');
  // A quota belongs to a connection: there is nothing to re-read without one.
  assert.match(card, /if \(sub\.connected\) \{\s+const refresh/);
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

  const tables = flatten(box).filter((n) => n.className === 'md-table');
  assert.equal(tables.length, 1, 'one md-table is rendered');

  const tableRows = flatten(tables[0]).filter((n) => n.tag === 'tr');
  assert.equal(tableRows.length, 5, 'header row + 4 data rows');
});

