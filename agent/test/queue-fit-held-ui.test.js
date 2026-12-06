import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The panel's side of a held message (D591): the line under the row names the
 * queue's compaction to fit instead of "another device", the row says it is
 * held and for which model, a later Send goes behind it, and the chat gets one
 * note when that compaction ends, however it ended.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function slice(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
}

function submitHandler() {
  const from = panelJs.indexOf("el('composer').addEventListener('submit'");
  return panelJs.slice(from, panelJs.indexOf('\n});\n', from));
}

const helpers = ['queueFitting', 'queueHeld', 'fitWindowWords', 'queueFittingWords', 'queueFitNote', 'noteQueueFit', 'sayFitNote', 'queueEntryState'];

/** The helpers, run against a scope of their own. */
function load(scope) {
  return new Function('scope', `with (scope) { ${helpers.map(slice).join('\n')}\nreturn { ${helpers.join(', ')} }; }`)(scope);
}

function scopeWith(extra = {}) {
  const notes = [];
  const scope = {
    queueView: null,
    session: { id: 'c-1' },
    compactParts: new Map(),
    compactions: [],
    fitNotes: new Map(),
    fitsSaid: new Set(),
    FIT_NOTE_FRESH_MS: 60_000,
    FIT_NOTE_WAIT_MS: 3_000,
    timers: [],
    setTimeout(fn, ms) { this.timers.push([fn, ms]); },
    conversationLocked: () => false,
    queueTaskState: () => '',
    placeLabel: (n) => `${n}`,
    turn: (role, text) => notes.push([role, text]),
    ...extra,
  };
  return { scope, notes, fns: load(scope) };
}

test('the line under the row names the queue\'s compaction to fit, with its part, not "another device" (D591)', () => {
  const { scope, fns } = scopeWith();
  scope.queueView = { sending: { kind: 'prompt', text: 'hi', fitting: { model: 'gpt-4o', window: 128_000 } } };
  scope.compactParts.set('c-1', { part: 2, parts: 7 });
  // `with` resolves the defaults inside the slices against the scope.
  assert.equal(fns.queueFittingWords(), "Compacting to fit gpt-4o's 128,000-token window — part 2 of 7. Your message goes when it is done.");
  scope.compactParts.clear();
  assert.equal(fns.queueFittingWords(), "Compacting to fit gpt-4o's 128,000-token window. Your message goes when it is done.");

  const refusal = slice('sendRefusal');
  assert.match(refusal, /detail: queueFitting\(\) && !ownCompaction\(\)\n\s+\? queueFittingWords\(\)\n\s+: `Being compacted \$\{ownCompaction\(\) \? 'here' : 'on another device'\} — what you send now is queued and goes when it is done\.`,/);
  // Redrawn as the fit starts and ends, and as it moves to the next part.
  assert.match(slice('renderQueueCard'), /const wasFitting = queueFitting\(\);\n\s+queueView = view;\n[\s\S]*?if \(wasFitting !== queueFitting\(\)\) syncChatBar\(\);\n\s+noteQueueFit\(session\?\.id, view\);/);
  assert.match(slice('noteCompacting'), /if \(id === session\?\.id && \(was !== Boolean\(on\) \|\| \(on && queueFitting\(\)\)\)\) syncChatBar\(\);/);
});

test('a held message\'s row says so, and for which model (D591)', () => {
  const { fns } = scopeWith();
  assert.equal(fns.queueEntryState({ kind: 'prompt', text: 'hi', held: { model: 'gpt-4o', window: 128_000 } }, true), 'held · too big for gpt-4o');
  assert.deepEqual(fns.queueHeld({ line: [{ kind: 'prompt', held: { model: 'gpt-4o', window: 128_000 } }] }), { model: 'gpt-4o', window: 128_000 });
  assert.equal(fns.queueHeld({ line: [{ kind: 'prompt' }] }), null);
});

test('Send while one is held goes behind it, said, never ahead of it (D591)', () => {
  const body = submitHandler();
  const heldAt = body.indexOf('const heldHead = queueHeld();');
  assert.ok(heldAt > 0);
  assert.ok(heldAt < body.indexOf('const refusal = whyCannotSend();'), 'before anything could send it directly');
  assert.ok(heldAt < body.indexOf('const fit = needsFit();'), 'and before a compaction to fit is asked for');
  assert.match(body.slice(heldAt), /^const heldHead = queueHeld\(\);\n\s+if \(heldHead\) \{\n\s+if \(await queueMessage\(text, \{ quiet: true \}\)\) \{\n\s+notice\(`Queued behind the message that is held: nothing is sent until the conversation fits \$\{fitWindowWords\(heldHead\)\}\. Press Compact, or choose a model with a bigger window\.`\);\n\s+\}\n\s+return;\n\s+\}/);
});

test('the note: finished, stopped or failed, said once, after the log shows its compaction (D591)', () => {
  const { scope, notes, fns } = scopeWith();
  const at = Date.now();
  const done = { at, outcome: 'done', model: 'gpt-4o', window: 128_000, covers: 410, parts: 7, compaction: 'k-1' };
  fns.noteQueueFit('c-1', { fitted: done });
  assert.equal(notes.length, 0, 'waits: the log does not have the compaction yet');
  scope.compactions.push({ id: 'k-1' });
  fns.sayFitNote();
  assert.deepEqual(notes, [['note', "Compacted 410 messages in 7 parts to fit gpt-4o's 128,000-token window before sending. The summary is under Memory as #smf1, where Refine rewrites it; the messages themselves are kept."]]);
  fns.noteQueueFit('c-1', { fitted: done });
  fns.sayFitNote();
  assert.equal(notes.length, 1, 'once');

  scope.compactions.push({ id: 'k-2' });
  fns.noteQueueFit('c-1', { fitted: { at: at + 1, outcome: 'stopped', model: 'gpt-4o', window: 128_000, covers: 118, parts: 2, of: 7, compaction: 'k-2' } });
  assert.equal(notes.at(-1)[1], "Compacting to fit gpt-4o's 128,000-token window was stopped: the first 118 messages (2 of 7 parts) were compacted and kept. Your message was not sent; it waits in the queue.");
  fns.noteQueueFit('c-1', { fitted: { at: at + 2, outcome: 'stopped', model: 'gpt-4o', window: 128_000 } });
  assert.equal(notes.at(-1)[1], "Compacting to fit gpt-4o's 128,000-token window was stopped before a part was done. Your message was not sent; it waits in the queue.");
  scope.compactions.push({ id: 'k-3' });
  fns.noteQueueFit('c-1', { fitted: { at: at + 3, outcome: 'failed', model: 'gpt-4o', window: 128_000, covers: 118, parts: 2, of: 7, compaction: 'k-3' } });
  assert.equal(notes.at(-1)[1], "Compacting to fit gpt-4o's 128,000-token window could not finish: the first 118 messages (2 of 7 parts) were compacted and kept. Your message was not sent; it waits in the queue.");

  // A redraw that never comes: said after a moment all the same.
  scope.timers.length = 0;
  fns.noteQueueFit('c-1', { fitted: { at: at + 4, outcome: 'stopped', model: 'gpt-4o', window: 128_000, covers: 88, parts: 1, of: 5, compaction: 'k-never' } });
  const said = notes.length;
  assert.deepEqual(scope.timers.map(([, ms]) => ms), [3_000]);
  scope.timers[0][0]();
  assert.equal(notes.length, said + 1);
  assert.match(notes.at(-1)[1], /^Compacting to fit gpt-4o's 128,000-token window was stopped: the first 88 messages \(1 of 5 parts\)/);
  scope.timers[0][0]();
  assert.equal(notes.length, said + 1, 'and only once');

  // One that ended before this panel looked is history, not news.
  const before = notes.length;
  fns.noteQueueFit('c-1', { fitted: { at: at - 120_000, outcome: 'done', model: 'gpt-4o', window: 128_000, covers: 3 } });
  assert.equal(notes.length, before);
  // And the redraw that brings the compaction says what waited for it.
  assert.match(slice('renderTranscript'), /renderCompactCard\(\);\n\s+\/\/ The queue's compaction to fit, said once the log shows it \(D591\)\.\n\s+sayFitNote\(\);/);
});
