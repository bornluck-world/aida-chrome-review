import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D598: a run still going when its turn is stopped or fails is ended with the
 * turn. The stream closes on `ended` (D308), and a tool that notices the stop
 * a moment later (`pack_files` removing its part file) sends its end to
 * nobody, so its card read "1 command · running" until the conversation was
 * opened again.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function lift() {
  const from = panelJs.indexOf("      case 'ended': {");
  const to = panelJs.indexOf("      case 'closed':", from);
  assert.ok(from > 0 && to > from);
  const body = panelJs.slice(from, to);
  const runs = new Map();
  const runFor = (jobId) => {
    if (!runs.has(jobId)) runs.set(jobId, { jobId, status: '', tone: '' });
    return runs.get(jobId);
  };
  const statuses = new Map();
  const ended = [];
  const card = (id) => ({ id, open: true });
  const cards = new Map([['job-done', card('job-done')], ['job-pack', card('job-pack')], ['job-wait', card('job-wait')]]);
  Object.assign(runFor('job-done'), { status: 'Exit 0', tone: 'ok' });
  runFor('job-pack');
  let records = 0;
  const scope = {
    cards, runFor,
    setToolStatus: (c, text, kind) => statuses.set(c.id, [text, kind]),
    working: { result: { end: (id, text, kind) => ended.push([id, text, kind]) } },
    recordTurn: () => { records += 1; return Date.now(); },
    target: () => ({}),
    drawTook: () => {}, turnTook: () => null, turnEnding: () => null,
    own: { messages: [] }, turnIndex: 0,
  };
  const run = new Function(...Object.keys(scope), `
    let turnMs = null; let turnEnded = null;
    return (event) => { switch (event.type) { ${body} } return { turnEnded, turnMs }; };`)(...Object.values(scope));
  return { run, runs, statuses, ended, cards, records: () => records };
}

test('stopped: every run without an end is Stopped, its card folded, before the record is written (D598)', () => {
  const t = lift();
  const out = t.run({ type: 'ended', state: 'stopped', ms: 8000 });
  assert.equal(out.turnEnded, 'stopped');
  assert.deepEqual([...t.statuses], [['job-pack', ['Stopped', 'bad']], ['job-wait', ['Stopped', 'bad']]]);
  assert.deepEqual(t.runs.get('job-pack'), { jobId: 'job-pack', status: 'Stopped', tone: 'bad' });
  assert.equal(t.cards.get('job-pack').open, false);
  assert.equal(t.cards.get('job-done').open, true, 'one that ended is left as it is');
  assert.deepEqual(t.runs.get('job-done'), { jobId: 'job-done', status: 'Exit 0', tone: 'ok' });
  assert.deepEqual(t.ended, [['job-pack', 'Stopped', 'bad'], ['job-wait', 'Stopped', 'bad']]);
  assert.equal(t.records(), 1);
  // Before `recordTurn`, so the panel's own write of the turn says so too.
  const at = panelJs.indexOf("      case 'ended': {");
  const block = panelJs.slice(at, panelJs.indexOf("      case 'closed':", at));
  assert.ok(block.indexOf("Object.assign(run, { status: said, tone: 'bad' })") < block.indexOf('recordTurn();'));
});

test('failed: Failed; finished the ordinary way: nothing touched (D598)', () => {
  const failed = lift();
  failed.run({ type: 'ended', state: 'failed' });
  assert.deepEqual(failed.statuses.get('job-pack'), ['Failed', 'bad']);
  const done = lift();
  done.run({ type: 'ended', state: 'done' });
  assert.equal(done.statuses.size, 0);
  assert.equal(done.runs.get('job-pack').status, '');
});
