import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A compaction belongs to the conversation it started in (D256).
 *
 * `compactChat` lifted and run (D139) inside a scope the test owns, so the
 * test can do what a person does: open another conversation while the summary
 * is being written, and see where it lands.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function slice(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
}
const constLine = (name) => panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];

/** A const that runs over more than one line, to its closing `;`. */
const constBlock = (name) => {
  const at = panelJs.indexOf(`const ${name} = `);
  assert.ok(at > 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf(';\n', at) + 1);
};

/**
 * The panel's Compact (D489): its lines saved first, then the stored
 * conversation compacted and saved by the agent (`SESSION_COMPACT`), and the
 * record it answers with applied here.
 */
function harness({ pending = false, saveOk = true } = {}) {
  const A = { id: 's-a', title: 'Alpha' };
  const B = { id: 's-b', title: 'Beta' };
  let answer;
  const replies = [];
  const calls = { order: [], asked: [], flushed: [], notices: [], patched: [], saved: 0, drawn: 0, notes: [], synced: [], waits: 0 };
  const button = { textContent: 'Compact', title: '', disabled: false };
  const scope = {
    session: A,
    messages: [{ id: 'm1', role: 'user', content: 'hi' }, { id: 'm2', role: 'assistant', content: 'hello' }],
    compactions: [],
    conversationSummary: '',
    selectedProvider: 'gw',
    defaultProvider: 'gw',
    selectedModel: 'm',
    // The bound model is on offer (D549); `compactModelRefusal` has its own tests.
    providersRead: true,
    compactModelRefusal: () => null,
    compactingHere: new Map(),
    // Which part a compaction in parts is on (D467).
    compactParts: new Map(),
    compactStopsAsked: new Set(),
    transcriptTimer: pending ? 7 : null,
    transcriptWaiting: pending ? { session: A } : null,
    savesInFlight: 0,
    MSG: { SESSION_COMPACT: 'compact', SESSION_PATCH: 'patch', SESSION_SYNC: 'sync' },
    el: (id) => (id === 'chatCompact' ? button : null),
    newId: (k) => `${k}-1`,
    liveView: () => ({ summary: null, tail: scope.messages }),
    forWire: (list) => list,
    send: (type, body) => {
      if (type === 'compact') {
        calls.order.push('compact');
        calls.asked.push(body);
        if (replies.length) return Promise.resolve(replies.shift());
        return new Promise((resolve) => { answer = resolve; });
      }
      if (type === 'patch') { calls.patched.push(body); return Promise.resolve({ ok: true, data: {} }); }
      if (type === 'sync') { calls.synced.push(body.id); return Promise.resolve({ ok: true, data: { compacting: false } }); }
      return Promise.resolve({ ok: true, data: {} });
    },
    flushTranscript: async (target) => { calls.order.push('flush'); calls.flushed.push(target); return saveOk; },
    clearTimeout: () => {},
    setTimeout: (fn) => { calls.waits += 1; fn(); return 0; },
    saveTranscript: () => { calls.saved += 1; },
    renderTranscript: () => { calls.drawn += 1; },
    turn: (kind, text) => { calls.notes.push(text); },
    notice: (text) => calls.notices.push(text),
    noteCompacting: () => {},
    // The card in the chat while it runs (D563): drawn at the start and the end.
    compactingElsewhere: new Set(),
    renderCompactCard: () => { calls.cards = (calls.cards ?? 0) + 1; },
    // What it showed while it ran, kept for the saved turn (D569).
    compactProgress: new Map(),
    attachCompactRun: (...a) => { (calls.attached ??= []).push(a); },
    forgetCompactProgress: (id) => { (calls.forgot ??= []).push(id); },
    syncChatBar: () => {},
    renderContextUsage: () => {},
    overviewOpen: () => false,
    refreshSentBody: () => {},
    explainReply: (r) => r.detail ?? r.error,
    log: { querySelector: () => null },
    setInterval: (fn) => { calls.tick = fn; return 0; },
    clearInterval: () => {},
  };
  // Sloppy-mode `with`, so assignments inside the lifted code land on `scope`
  // exactly as they would on the panel's module variables.
  const lifted = [
    constLine('ownCompaction'), constBlock('COMPACT_LOST_AGENT'), constLine('COMPACT_TURN_WAIT_MS'), constLine('COMPACT_TURN_POLL_MS'),
    constLine('SAVE_SETTLE_MS'), slice('askCompaction'), slice('settleTranscript'), slice('compactChat'),
  ].join('\n');
  const compactChat = new Function('scope', `with (scope) { ${lifted}\nscope.ownCompaction = ownCompaction; scope.COMPACT_LOST_AGENT = COMPACT_LOST_AGENT; return compactChat; }`)(scope);
  const record = (over = {}) => ({ id: 'k-agent', at: 1, covers: ['m1', 'm2'], previous: null, summary: 'Summary of Alpha', provider: 'gw', model: 'm', ...over });
  return {
    A, B, scope, calls, button, record, compactChat,
    answer: (data) => answer({ ok: true, data }),
    fail: (res) => answer(res),
    queue: (res) => replies.push(res),
  };
}

test('a summary that arrives after you left is in the conversation it summarises, saved by the agent (D489)', async () => {
  const h = harness();
  const aMessages = h.scope.messages;
  const aCompactions = h.scope.compactions;
  const running = h.compactChat();
  await Promise.resolve();
  assert.equal(h.scope.ownCompaction('s-a'), 'c-1', 'held against the conversation it started in');
  assert.deepEqual(h.calls.asked, [{ id: 's-a', compactId: 'c-1', provider: 'gw', model: 'm' }], 'the stored conversation, with the model shown for it');

  // Open another conversation while the summary is being written.
  h.scope.session = h.B;
  h.scope.messages = [{ id: 'b1', role: 'user', content: 'other' }];
  h.scope.compactions = [];
  assert.equal(h.scope.ownCompaction(), null, 'the one on screen is not locked by it');
  h.button.textContent = 'Compact';
  // A second passes: the clock is Alpha's, so it does not write on Beta's button.
  h.calls.tick();
  assert.equal(h.button.textContent, 'Compact');

  h.answer({ compaction: h.record(), replaced: 2, at: '20261126120000.0000' });
  assert.equal(await running, true);

  assert.equal(aCompactions.length, 1, 'the record is Alpha\'s');
  assert.equal(aCompactions[0].id, 'k-agent', 'the one the agent saved');
  assert.equal(h.scope.messages.length, 1);
  assert.equal(aMessages.length, 2);
  assert.deepEqual(h.scope.compactions, [], 'Beta\'s record is untouched');
  assert.equal(h.scope.conversationSummary, '', 'Beta\'s memory is not replaced by Alpha\'s summary');
  assert.deepEqual(h.calls.patched, [], 'the agent saved the summary; the panel does not write it');
  assert.equal(h.calls.saved, 0, 'nor the record');
  assert.equal(h.calls.drawn, 0, 'nothing on screen is about it, so nothing is redrawn');
  assert.deepEqual(h.calls.notes, []);
  assert.match(h.calls.notices[0], /Compacted 2 messages in “Alpha”/);
  assert.equal(h.button.textContent, 'Compact', 'Beta\'s button was never Alpha\'s clock');
  assert.equal(h.scope.ownCompaction('s-a'), null, 'and the hold is released');
  assert.deepEqual(h.calls.synced, ['s-a'], 'the lock is asked again, in case its lifting was missed');
});

test('a summary that arrives while you are still there is drawn; a record a sync brought first is not added twice', async () => {
  const h = harness();
  const running = h.compactChat();
  await Promise.resolve();
  // The agent's `session_changed` landed first, and the sync brought the record.
  h.scope.compactions.push(h.record());
  h.answer({ compaction: h.record({ summary: 'Summary', parts: 3 }), replaced: 2 });
  assert.equal(await running, true);
  assert.equal(h.scope.compactions.length, 1);
  assert.equal(h.scope.conversationSummary, 'Summary');
  assert.equal(h.scope.session.shortMemory, 'Summary');
  assert.equal(h.calls.drawn, 1);
  assert.deepEqual(h.calls.notes, ['Compacted 2 messages in 3 parts into a summary. The summary is under Memory as #smf1, where Refine rewrites it; the messages themselves are kept.']);
  assert.deepEqual(h.calls.notices, []);
  assert.equal(h.button.textContent, 'Compact');
});

test('a second compaction of the same conversation is not started while one runs', async () => {
  const h = harness();
  const first = h.compactChat();
  await h.compactChat();
  assert.equal(h.scope.compactingHere.size, 1);
  h.answer({ compaction: h.record(), replaced: 2 });
  await first;
});

test('lines waiting to be saved are saved before the agent compacts; a save that fails stops it (D489)', async () => {
  const h = harness({ pending: true });
  const running = h.compactChat();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.calls.order, ['flush', 'compact'], 'saved, then compacted');
  assert.deepEqual(h.calls.flushed, [{ session: h.A }]);
  assert.equal(h.scope.transcriptTimer, null);
  assert.equal(h.scope.transcriptWaiting, null);
  h.answer({ compaction: h.record(), replaced: 2 });
  await running;

  const bad = harness({ pending: true, saveOk: false });
  assert.equal(await bad.compactChat(), false);
  assert.deepEqual(bad.calls.order, ['flush'], 'not compacted');
  assert.deepEqual(bad.calls.notices, ['Could not compact: This conversation could not be saved first, so the agent would not have its latest lines.']);
  assert.equal(bad.scope.ownCompaction('s-a'), null);
});

test('saves already sent are waited for before the agent compacts, 5 seconds at most (D489)', async () => {
  const h = harness();
  h.scope.savesInFlight = 1;
  h.scope.setTimeout = (fn) => { h.calls.waits += 1; if (h.calls.waits === 3) h.scope.savesInFlight = 0; fn(); return 0; };
  h.queue({ ok: true, data: { compaction: h.record(), replaced: 2 } });
  assert.equal(await h.compactChat(), true);
  assert.equal(h.calls.waits, 3, 'waited for the save to be answered');
  assert.equal(h.calls.asked.length, 1);

  const stuck = harness();
  stuck.scope.savesInFlight = 1;
  assert.equal(await stuck.compactChat(), false);
  assert.equal(stuck.calls.waits, 100, 'every 50 ms for 5 seconds');
  assert.equal(stuck.calls.asked.length, 0, 'not compacted under a save not yet answered');
  assert.deepEqual(stuck.calls.notices, ['Could not compact: This conversation could not be saved first, so the agent would not have its latest lines.']);
});

test('a turn the agent is still closing is waited out; Stop ends the wait (D489)', async () => {
  const h = harness();
  h.queue({ ok: false, error: 'turn_running' });
  h.queue({ ok: false, error: 'turn_running' });
  h.queue({ ok: true, data: { compaction: h.record(), replaced: 2 } });
  assert.equal(await h.compactChat({ auto: 0.72 }), true);
  assert.equal(h.calls.asked.length, 3);
  assert.equal(h.calls.waits, 2);
  assert.match(h.calls.notes[0], /^Context reached 72% — compacted 2 messages into a summary\./);

  // Waited out for 10 seconds at most, then said.
  const long = harness();
  for (let i = 0; i < 30; i += 1) long.queue({ ok: false, error: 'turn_running', detail: 'A turn is running in it. Compact it when the turn ends.' });
  assert.equal(await long.compactChat(), false);
  assert.equal(long.calls.asked.length, 21, 'once, and every half second for 10 seconds');
  assert.deepEqual(long.calls.notices, ['Could not compact: A turn is running in it. Compact it when the turn ends.']);

  const stopped = harness();
  stopped.queue({ ok: false, error: 'turn_running' });
  stopped.scope.setTimeout = (fn) => { stopped.scope.compactStopsAsked.add('c-1'); fn(); return 0; };
  assert.equal(await stopped.compactChat(), false);
  assert.equal(stopped.calls.asked.length, 1, 'not asked again');
  assert.deepEqual(stopped.calls.notices, [], 'a stop is not a failure');
  assert.equal(stopped.scope.compactStopsAsked.size, 0, 'and forgotten');
});

test('the line to the agent dropping says what is kept; parts kept are applied and said (D489)', async () => {
  const h = harness();
  const running = h.compactChat();
  await Promise.resolve();
  h.fail({ ok: false, error: 'agent_unreachable' });
  assert.equal(await running, false);
  assert.deepEqual(h.calls.notices, [h.scope.COMPACT_LOST_AGENT]);
  assert.match(h.scope.COMPACT_LOST_AGENT, /^Lost touch with the agent while compacting\. What it finishes is saved there and shows here once it is back; if the agent itself stopped, the parts it finished are kept, and Compact carries on from them\.$/);

  const partway = harness();
  const going = partway.compactChat();
  await Promise.resolve();
  partway.answer({
    compaction: partway.record({ covers: ['m1'], parts: 1, of: 2, partly: ['m2'] }),
    replaced: 1,
    incomplete: { error: 'backend_error', detail: 'Part 2 of 2: overloaded' },
  });
  assert.equal(await going, false, 'partway is not done: a Send waiting on it does not go');
  assert.equal(partway.scope.compactions[0].id, 'k-agent');
  assert.deepEqual(partway.calls.notes, ['Compacted the first 1 message (1 of 2 parts) and kept them; the rest could not be done: Part 2 of 2: overloaded. Compacting again carries on from there. The start of 1 more message is in the summary too, and is read again then. The summary is under Memory as #smf1, where Refine rewrites it; the messages themselves are kept.']);

  const empty = harness();
  const blank = empty.compactChat();
  await Promise.resolve();
  empty.answer({ replaced: 0 });
  assert.equal(await blank, false);
  assert.deepEqual(empty.calls.notices, ['Could not compact: the agent answered without the record it saved.']);
  const half = harness();
  const halfway = half.compactChat();
  await Promise.resolve();
  half.answer({ compaction: { id: 'k-agent' }, replaced: 2 });
  assert.equal(await halfway, false, 'a record that does not say what it covers is not applied');
  assert.deepEqual(half.scope.compactions, []);
});

test('a save waiting on its timer is kept beside it, for a compaction to send at once; a save says whether it went (D489)', () => {
  const scope = { session: { id: 's-a' }, messages: [], compactions: [], transcriptTimer: null, transcriptWaiting: null, flushed: [] };
  let fire = null;
  scope.clearTimeout = () => {};
  scope.setTimeout = (fn) => { fire = fn; return 9; };
  scope.flushTranscript = (target) => scope.flushed.push(target);
  const save = new Function('scope', `with (scope) { ${slice('saveTranscript')}\nreturn saveTranscript; }`)(scope);
  const own = { session: { id: 's-b' }, messages: [], compactions: [] };
  save(own);
  assert.equal(scope.transcriptWaiting, own);
  assert.equal(scope.transcriptTimer, 9);
  fire();
  assert.equal(scope.transcriptWaiting, null, 'gone once it is sent');
  assert.equal(scope.transcriptTimer, null);
  assert.deepEqual(scope.flushed, [own]);

  const flush = slice('flushTranscript');
  assert.match(flush, /This conversation is not being saved: \$\{explainReply\(res\)\}`, \{ toggleHidden: true \}\);\n\s+return false;\n\s+\}/);
  assert.match(flush, /renderSessionPicker\(\);\n\s+return true;\n\}/);
  // Stop, pressed while a Compact waits out a closing turn, is heard by it.
  assert.match(slice('stopCompacting'), /if \(id\) compactStopsAsked\.add\(id\);/);
});

test('a compaction that ends while you watch becomes its saved turn, with its reasoning, steps and time (D569)', async () => {
  const h = harness();
  const wrap = { name: 'the saved turn' };
  const block = { open: false, closest: (sel) => (sel === '.compact-turn' ? wrap : null) };
  h.scope.log = { querySelector: (sel) => (sel === '.compacted[data-compaction="k-agent"]' ? block : null) };
  const running = h.compactChat();
  await Promise.resolve();
  // What the agent showed while it ran.
  h.scope.compactProgress.set('s-a', { thinking: 'Weighing.', steps: ['Part 1 of 1 done: 7 characters'] });
  h.answer({ compaction: h.record(), replaced: 2 });
  assert.equal(await running, true);
  assert.equal(block.open, true, 'opened, as before');
  assert.equal(h.calls.attached?.length, 1);
  const [onto, shown, ms] = h.calls.attached[0];
  assert.equal(onto, wrap);
  assert.deepEqual(shown, { thinking: 'Weighing.', steps: ['Part 1 of 1 done: 7 characters'] }, 'the last snapshot, kept before it is forgotten');
  assert.ok(Number.isFinite(ms) && ms >= 0);
});
