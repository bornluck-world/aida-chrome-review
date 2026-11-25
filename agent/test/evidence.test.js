import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { contentChars, contentProblem } from '../src/providers/content.js';
import { runRecord } from '../src/chat/scribe.js';

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * What a turn keeps of its own working, and what of that goes back out.
 *
 * A reply reached the next turn as prose alone: a model that ran
 * `node --version` in turn 3 had, in turn 4, only whatever it happened to say
 * about it — so it ran the command again. The commands and their output were
 * already stored on the message; they were thrown away at the wire.
 *
 * The panel cannot be imported — it touches the DOM at module scope — so the
 * functions under test are lifted out of it and run. A source-string assertion
 * about a transformation this central would be satisfied by the code written to
 * satisfy it ([D139](../../SUMMARIZE.md#d139)).
 */
function lift(names) {
  const wanted = [].concat(names);
  const sources = wanted.map((name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    // Up to the closing brace in the first column, which is where a top-level
    // function in this file ends and nothing inside one begins.
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  });
  // The panel's own numbers, taken from the panel. A test that restated them
  // would pass while the two disagreed, which is the whole failure mode.
  const limits = panelJs.match(/^const (?:KEPT|DESCRIBED)_\w+ = [\d_]+;$/gm).join('\n');
  return new Function(`${limits}\n${sources.join('\n')}\nreturn ${wanted[0]};`)();
}

// What Collapse hands the summariser of one run: the one place a run's output is still cut.
const KEPT_OUTPUT_CHARS = Number(panelJs.match(/const DESCRIBED_OUTPUT_CHARS = ([\d_]+);/)[1].replace(/_/g, ''));

test('what is kept is the head and the tail, and the cut is stated', () => {
  const condense = lift('condense');

  const short = condense('v22.14.0', KEPT_OUTPUT_CHARS);
  assert.deepEqual(short, { text: 'v22.14.0', cut: 0 }, 'nothing is done to output that fits');

  // A build log: the target at the top, the error at the bottom, and a mile of
  // progress lines in between.
  const whole = `building target frobnicate\n${'progress\n'.repeat(50_000)}error: missing symbol`;
  const kept = condense(whole, KEPT_OUTPUT_CHARS);
  assert.match(kept.text, /^building target frobnicate/, 'what the command was doing survives');
  assert.match(kept.text, /error: missing symbol$/, 'and what happened to it');
  // Said rather than implied: a pane holding part of an output looks exactly
  // like a command that produced that much.
  assert.match(kept.text, /… [\d,]+ characters not kept …/);
  const [head, tail] = kept.text.split(/\n… [\d,]+ characters not kept …\n/);
  // Nothing invented and nothing counted twice: what is kept plus what is said
  // to be gone is the whole of it.
  assert.equal(head.length + tail.length + kept.cut, whole.length);
  // The note is inside the budget, not on top of it — which is what lets a
  // second pass over the same piece find nothing left to do.
  assert.ok(kept.text.length <= KEPT_OUTPUT_CHARS, `${kept.text.length} is over budget`);
  // The tail is the bigger half — it was the whole of the old rule, and it is
  // still where the answer usually is.
  assert.ok(tail.length > head.length, 'weighted towards the end');
});

test('a run is kept whole however long, so a later turn reads all of it (D343)', () => {
  // It runs at the moment a command exits, and again on the way to disk for a
  // call that never got to exit. Neither pass takes anything.
  const condenseRun = lift(['condenseRun', 'condense']);
  const output = `head\n${'x'.repeat(140_000)}\ntail`;
  const command = `cat <<'EOF'\n${'y'.repeat(20_000)}\nEOF`;
  const run = { command, purpose: 'read it', output, status: 'Exit 0', tone: 'ok' };

  const once = condenseRun(run);
  assert.equal(once.output, output, 'every character of the output');
  assert.equal(once.command, command, 'and of the command');
  assert.equal(once.clipped, undefined, 'with nothing said to be missing');
  assert.equal(once.status, 'Exit 0');
  assert.deepEqual(condenseRun(once), once, 'a second pass changes nothing');

  // A record written before D343 still says what it lost.
  const old = condenseRun({ command: 'ls', output: 'a\n… 9,000 characters not kept …\nb', clipped: 9_000 });
  assert.equal(old.clipped, 9_000, 'the cut is carried, not recounted');

  // And it goes out whole: what the record holds is what the wire carries.
  const wire = lift(['recordOf', 'runBlocks', 'arrivalBlocks'])({ role: 'assistant', content: 'done', tools: [once] });
  assert.ok(wire.includes(output));
  assert.doesNotMatch(wire, /not kept/);
});

test("the agent's own record of a run is whole too, as the panel's is (D343)", () => {
  const output = `head
${'x'.repeat(140_000)}
tail`;
  const command = `printf '${'y'.repeat(20_000)}'`;
  const kept = runRecord({ jobId: 'j-1', command, state: 'finished', exitCode: 0 }, output);
  assert.equal(kept.output, output);
  assert.equal(kept.command, command);
  assert.equal(kept.clipped, undefined);
  assert.equal(kept.status, 'Exit 0');
});

test('a reply carries what it ran, and the model can read it', () => {
  const withEvidence = lift(['withEvidence', 'disarm', 'madeUpRecord']);
  const recordOf = lift(['recordOf', 'runBlocks', 'arrivalBlocks']);

  const message = {
    role: 'assistant',
    content: 'Node is up to date.',
    thinking: 'I should check the installed version before answering.',
    tools: [
      { command: 'node --version', purpose: 'check the version', status: 'Exit 0', output: 'v22.14.0' },
      { command: 'npm --version', status: 'Exit 0', output: '10.9.2', clipped: 900 },
    ],
  };

  // AIDA's record of it (D456), which leads the next user line.
  const content = recordOf(message);
  assert.match(content, /^\[record\] What AIDA ran/, 'said to be AIDA\'s');
  assert.match(content, /\[ran\] node --version/);
  assert.match(content, /\[why\] check the version/);
  assert.match(content, /\[result\] Exit 0/);
  assert.match(content, /v22\.14\.0/, 'the fact the command established');
  assert.match(content, /\[ran\] npm --version/, 'both calls, in the order they were made');
  assert.ok(content.indexOf('node --version') < content.indexOf('npm --version'));
  // A model that cannot tell a clipped output from a short one reads four
  // thousand characters of a build log as the whole of it.
  assert.match(content, /900 characters of this run were not kept/);
  // Not in the reply's own words (D456): a model reading its earlier replies
  // opening with `[ran]` blocks wrote one more for a command it never ran.
  const reply = withEvidence(message);
  assert.equal(reply, 'Node is up to date.');
  assert.ok(!content.includes('Node is up to date.'), 'and the record is not the reply');

  // Reasoning is not on the wire by default: it is the working the model
  // already spent to produce the prose, and replaying it pays twice for the
  // least reusable part of a reply.
  assert.ok(!reply.includes('I should check'), 'reasoning stays off the ordinary wire');
  assert.match(withEvidence(message, { thinking: true }), /\[reasoning\]\nI should check/);

  // And it is still content a provider will take.
  assert.equal(contentProblem(content), null);
});

test('a user turn is passed through untouched, pictures and all', () => {
  const withEvidence = lift(['withEvidence', 'runBlocks', 'disarm', 'madeUpRecord']);
  const text = { role: 'user', content: 'what version is node?' };
  assert.equal(withEvidence(text), 'what version is node?');

  const picture = { role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }] };
  assert.deepEqual(withEvidence(picture), picture.content, 'an array content shape is not stringified');
});

test('the evidence is counted against the size limit, because it is in the content', () => {
  // The reason it goes into `content` rather than into a field beside it.
  // `validateTranscript` counts `contentChars(m.content)` — evidence in a
  // sibling field would ride to the vendor without ever being counted, which is
  // a budget that does not measure what is actually sent ([D147]).
  const recordOf = lift(['recordOf', 'runBlocks', 'arrivalBlocks']);
  const message = {
    role: 'assistant',
    content: 'Done.',
    tools: [{ command: 'npm run build', status: 'Exit 0', output: 'y'.repeat(3_000) }],
  };

  const counted = contentChars(recordOf(message));
  assert.ok(counted > 3_000, `the output is counted (${counted})`);
  assert.ok(counted > contentChars(message.content), 'and it is more than the prose alone');
});

test('the live pane still shows the whole of what a command printed', () => {
  // Condensing is about what is *kept*, not about what you can see. The pane
  // you watched is the pane that stays on screen.
  const output = panelJs.slice(panelJs.indexOf("case 'tool_output'"));
  const body = output.slice(0, output.indexOf('case ', 1));
  assert.match(body, /renderAnsi\(pre, raw\)/);
  assert.ok(!/condense/.test(body), 'nothing is cut on the way to the screen');
});

test('a run keeps the id it was given, however many times it is condensed', () => {
  // The id is minted where the run first exists and only carried through here.
  // One generated on the way to disk would be a different id on every save,
  // and a compaction covering the previous one would point at nothing a moment
  // later.
  const condenseRun = lift(['condenseRun', 'condense']);
  const run = {
    id: 't-abc',
    jobId: 'job-1',
    command: 'node --version',
    output: 'v22.14.0',
    status: 'Exit 0',
  };
  const once = condenseRun(run);
  assert.equal(once.id, 't-abc');
  assert.equal(once.jobId, 'job-1', 'the job is remembered, so a live one can be found again');
  assert.equal(condenseRun(once).id, 't-abc', 'and it survives being condensed again');
});

test('a collapsed run sends what it established, and says that is what it is', () => {
  const withEvidence = lift(['recordOf', 'runBlocks', 'arrivalBlocks']);
  const message = {
    role: 'assistant',
    content: 'Node is up to date.',
    tools: [
      { id: 't-1', command: 'node --version', status: 'Exit 0', output: 'v22.14.0' },
      { id: 't-2', compactId: 'k-1', command: 'npm run build', status: 'Exit 0', output: 'x'.repeat(2_000) },
    ],
  };

  // The run says which record describes it; the lookup only resolves the id.
  const describedBy = (run) => (run.compactId === 'k-1' ? { id: 'k-1', summary: 'the build succeeded in 41s' } : null);
  const wire = withEvidence(message, { describedBy });

  // The one that was not collapsed is untouched.
  assert.match(wire, /\[ran\] node --version/);
  assert.match(wire, /v22\.14\.0/);
  // The one that was carries its line instead of its output.
  assert.match(wire, /\[ran, compacted\] the build succeeded in 41s/);
  assert.ok(!wire.includes('npm run build'), 'the command goes with the output');
  assert.ok(!wire.includes('x'.repeat(100)), 'and the output is not on the wire');
  assert.ok(wire.length < 650, 'which is the entire point');

  // Marked, never passed off as the whole record: a model that cannot tell a
  // summary from an output answers about the wrong thing.
  assert.ok(!/\[ran\] the build succeeded/.test(wire));

  // A run covered by a group that says nothing is still sent whole. Losing the
  // evidence *and* the description would be the worst of both.
  const empty = withEvidence(message, { describedBy: () => ({ id: 'k-1', summary: '' }) });
  assert.match(empty, /npm run build/);
});

test('a run that names no record is never treated as collapsed', () => {
  // Every run written before any of this existed. A message whose runs point
  // at nothing must read as a message with nothing collapsed rather than as
  // one where everything is.
  const withEvidence = lift(['recordOf', 'runBlocks', 'arrivalBlocks']);
  const message = {
    role: 'assistant',
    content: 'done',
    tools: [{ command: 'node --version', status: 'Exit 0', output: 'v22.14.0' }],
  };
  const wire = withEvidence(message, { describedBy: () => ({ id: 'k-1', summary: 'nope' }) });
  assert.match(wire, /\[ran\] node --version/);
  assert.ok(!wire.includes('compacted'));
});

test('one record covering many runs says its piece once', () => {
  // The eight-hundred-round turn. A group covering every run in it is one
  // description of what the turn established; repeating it per run would
  // rebuild the wall it was written to replace.
  const withEvidence = lift(['recordOf', 'runBlocks', 'arrivalBlocks']);
  const tools = Array.from({ length: 300 }, (_, i) => ({
    id: `t-${i}`,
    compactId: 'k-1',
    command: `step ${i}`,
    status: 'Exit 0',
    output: 'x'.repeat(500),
  }));
  const message = { role: 'assistant', content: 'All done.', tools };

  const group = { id: 'k-1', summary: 'built 300 targets; no failures' };
  const wire = withEvidence(message, { describedBy: () => group });

  assert.equal((wire.match(/\[ran, compacted/g) ?? []).length, 1, 'one block, not three hundred');
  assert.match(wire, /300 commands\] built 300 targets; no failures/);
  assert.ok(wire.length < 450, `${wire.length} characters for a turn that carried 150,000`);
});
