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

function harness() {
  const A = { id: 's-a', title: 'Alpha' };
  const B = { id: 's-b', title: 'Beta' };
  let answer;
  const calls = { saved: [], notices: [], patched: [], drawn: 0, notes: 0, synced: [] };
  const button = { textContent: 'Compact', title: '', disabled: false };
  const scope = {
    session: A,
    messages: [{ id: 'm1', role: 'user', content: 'hi' }, { id: 'm2', role: 'assistant', content: 'hello' }],
    compactions: [],
    conversationSummary: '',
    selectedProvider: 'gw',
    defaultProvider: 'gw',
    selectedModel: 'm',
    compactingHere: new Map(),
    // Which part a compaction in parts is on (D467).
    compactParts: new Map(),
    MSG: { CHAT_COMPACT: 'compact', SESSION_PATCH: 'patch', SESSION_SYNC: 'sync' },
    el: (id) => (id === 'chatCompact' ? button : null),
    newId: (k) => `${k}-1`,
    liveView: () => ({ summary: null, tail: scope.messages }),
    forWire: (list) => list,
    send: (type, body) => {
      if (type === 'compact') return new Promise((resolve) => { answer = resolve; });
      if (type === 'patch') { calls.patched.push(body); return Promise.resolve({ ok: true, data: {} }); }
      if (type === 'sync') { calls.synced.push(body.id); return Promise.resolve({ ok: true, data: { compacting: false } }); }
      return Promise.resolve({ ok: true, data: {} });
    },
    saveTranscript: (target) => calls.saved.push(target),
    renderTranscript: () => { calls.drawn += 1; },
    turn: () => { calls.notes += 1; },
    notice: (text) => calls.notices.push(text),
    noteCompacting: () => {},
    syncChatBar: () => {},
    renderContextUsage: () => {},
    overviewOpen: () => false,
    refreshSentBody: () => {},
    explainReply: () => '',
    log: { querySelector: () => null },
    setInterval: (fn) => { calls.tick = fn; return 0; },
    clearInterval: () => {},
  };
  // Sloppy-mode `with`, so assignments inside the lifted code land on `scope`
  // exactly as they would on the panel's module variables.
  const compactChat = new Function('scope', `with (scope) { ${constLine('ownCompaction')}\n${slice('compactChat')}\nscope.ownCompaction = ownCompaction; return compactChat; }`)(scope);
  return { A, B, scope, calls, button, answer: (data) => answer({ ok: true, data }), compactChat };
}

test('a summary that arrives after you left is written to the conversation it summarises', async () => {
  const h = harness();
  const aMessages = h.scope.messages;
  const aCompactions = h.scope.compactions;
  const running = h.compactChat();
  assert.equal(h.scope.ownCompaction('s-a'), 'c-1', 'held against the conversation it started in');

  // Open another conversation while the summary is being written.
  h.scope.session = h.B;
  h.scope.messages = [{ id: 'b1', role: 'user', content: 'other' }];
  h.scope.compactions = [];
  assert.equal(h.scope.ownCompaction(), null, 'the one on screen is not locked by it');
  h.button.textContent = 'Compact';
  // A second passes: the clock is Alpha's, so it does not write on Beta's button.
  h.calls.tick();
  assert.equal(h.button.textContent, 'Compact');

  h.answer({ summary: 'Summary of Alpha', model: 'm' });
  await running;

  assert.equal(h.calls.saved.length, 1);
  assert.equal(h.calls.saved[0].session, h.A, 'saved into Alpha');
  assert.equal(h.calls.saved[0].messages, aMessages);
  assert.equal(h.calls.saved[0].compactions, aCompactions);
  assert.equal(aCompactions.length, 1, 'the record is Alpha\'s');
  assert.deepEqual(aCompactions[0].covers, ['m1', 'm2']);
  assert.deepEqual(h.scope.compactions, [], 'Beta\'s record is untouched');
  assert.equal(h.scope.conversationSummary, '', 'Beta\'s memory is not replaced by Alpha\'s summary');
  assert.deepEqual(h.calls.patched, [{ id: 's-a', shortMemory: 'Summary of Alpha' }]);
  assert.equal(h.calls.drawn, 0, 'nothing on screen is about it, so nothing is redrawn');
  assert.equal(h.calls.notes, 0);
  assert.match(h.calls.notices[0], /Compacted 2 messages in “Alpha”/);
  assert.equal(h.button.textContent, 'Compact', 'Beta\'s button was never Alpha\'s clock');
  assert.equal(h.scope.ownCompaction('s-a'), null, 'and the hold is released');
  assert.deepEqual(h.calls.synced, ['s-a'], 'the lock is asked again, in case its lifting was missed');
});

test('a summary that arrives while you are still there is drawn, as before', async () => {
  const h = harness();
  const running = h.compactChat();
  h.answer({ summary: 'Summary', model: 'm' });
  await running;
  assert.equal(h.calls.saved[0].session, h.A);
  assert.equal(h.scope.compactions.length, 1);
  assert.equal(h.scope.conversationSummary, 'Summary');
  assert.equal(h.calls.drawn, 1);
  assert.equal(h.calls.notes, 1);
  assert.deepEqual(h.calls.notices, []);
  assert.equal(h.button.textContent, 'Compact');
});

test('a second compaction of the same conversation is not started while one runs', async () => {
  const h = harness();
  const first = h.compactChat();
  await h.compactChat();
  assert.equal(h.scope.compactingHere.size, 1);
  h.answer({ summary: 'S', model: 'm' });
  await first;
});
