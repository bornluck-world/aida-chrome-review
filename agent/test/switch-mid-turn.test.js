import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Leaving a conversation mid-turn and coming back (D257).
 *
 * Lifted and run (D139) where the rule is a function; the two places inside
 * `runTurn`'s event switch that use them are pinned by shape, because
 * `runTurn` cannot be run without a port.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function lift(name, scope = {}) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  const src = panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
  return new Function(...Object.keys(scope), `${src}\nreturn ${name};`)(...Object.values(scope));
}

test('a command still awaiting approval is asked again on return, not drawn as a receipt', () => {
  const pendingQuestion = lift('pendingQuestion');
  const request = { type: 'approval_required', jobId: 'j1', command: 'rm -rf build', purpose: 'clean', mode: 'allowlist' };
  const run = { jobId: 'j1', command: 'rm -rf build', state: 'awaiting_approval', request };

  assert.deepEqual(pendingQuestion(run, { state: 'running' }), { ...request },
    'asked exactly as it was first put — the agent keeps the request whole for this');
  assert.ok(pendingQuestion(run, { state: 'paused' }), 'a parked turn is still waiting on it');
  assert.equal(pendingQuestion(run, { state: 'done' }), null, 'a finished turn asks nothing');
  assert.equal(pendingQuestion({ ...run, state: 'running' }, { state: 'running' }), null, 'a running command is a receipt');
  assert.equal(pendingQuestion({ ...run, state: 'finished' }, { state: 'running' }), null);
  assert.deepEqual(
    pendingQuestion({ jobId: 'j2', command: 'ls', state: 'awaiting_approval' }, { state: 'running' }),
    { jobId: 'j2', command: 'ls', mode: 'approve' },
    'an older agent without the request still gets a question',
  );
});

test('the snapshot draws that question, and a re-ask does not draw a second card', () => {
  const at = panelJs.indexOf("case 'snapshot': {");
  const snapshot = panelJs.slice(at, panelJs.indexOf("case 'text':", at) > at ? panelJs.indexOf("case 'text':", at) : at + 8000);
  assert.match(snapshot, /const question = pendingQuestion\(run, snap\);\s*if \(question\) \{\s*cards\.set\(run\.jobId, placeCard\(approvalCard\(question\)\)\);/);
  assert.ok(snapshot.indexOf('pendingQuestion(run, snap)') < snapshot.indexOf('replayToolCard('), 'asked before any receipt is drawn');

  const ask = panelJs.slice(panelJs.indexOf("case 'approval_required': {"), panelJs.indexOf("case 'tool_denied': {"));
  assert.match(ask, /const drawn = cards\.get\(event\.jobId\);\s*if \(!drawn\?\.querySelector\('\.tool-actions'\)\) \{\s*drawn\?\.remove\(\);\s*cards\.set\(event\.jobId, placeCard\(approvalCard\(event\), event\.jobId\)\);/);
});

test('another conversation\'s working dot is re-read while it shows, and only then', async () => {
  const calls = [];
  const make = (liveTurns, session) => lift('refreshOtherTurns', {
    liveTurns,
    session,
    refreshLiveTurns: async () => { calls.push('refresh'); liveTurns.clear(); },
    renderSessionPicker: () => calls.push('render'),
  });

  // Something working elsewhere: asked, and the picker redrawn from the answer.
  const turns = new Map([['s-b', { id: 't', working: true }]]);
  assert.equal(await make(turns, { id: 's-a' })(), true);
  assert.deepEqual(calls, ['refresh', 'render']);

  // Only the conversation on screen is working: its own reader handles it.
  calls.length = 0;
  assert.equal(await make(new Map([['s-a', { id: 't', working: true }]]), { id: 's-a' })(), false);
  // A finished turn kept only to reconcile is not "working".
  assert.equal(await make(new Map([['s-b', { id: 't', working: false }]]), { id: 's-a' })(), false);
  assert.deepEqual(calls, [], 'nothing is asked when nothing elsewhere is running');
});
