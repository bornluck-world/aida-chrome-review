import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * How long a reply took, beside the reply.
 *
 * Derived from two stamps already on the record rather than timed and stored,
 * so a conversation written before this existed reports its durations on the
 * next reread. That makes the interesting cases the ones where the two stamps
 * are not simply adjacent — a compaction summary between the question and the
 * answer, a branched conversation whose first line is a reply, a clock that
 * moved — and none of those can be read out of the source.
 *
 * `panel.js` cannot be imported, so the functions are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function lift(names) {
  const wanted = [].concat(names);
  const sources = wanted.map((name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  });
  return new Function(`${sources.join('\n')}\nreturn { ${wanted.join(', ')} };`)();
}

const { duration, elapsed, tookLabel, turnTook } = lift(['duration', 'elapsed', 'tookLabel', 'turnTook']);

test('the coarsest unit that is still true, and a sub-second reply says so', () => {
  assert.equal(duration(0), '<1s', 'answered instantly is a fact, not a failed measurement');
  assert.equal(duration(999), '<1s');
  assert.equal(duration(1_000), '1s');
  assert.equal(duration(45_000), '45s');
  // 59.6s rounds to 60, which is a minute and must not print as `60s`.
  assert.equal(duration(59_600), '1m 0s');
  assert.equal(duration(90_000), '1m 30s');
  assert.equal(duration(3_600_000), '1h 0m');
  assert.equal(duration(4_980_000), '1h 23m');

  assert.equal(duration(-1), '', 'a negative duration is unusable, not fast');
  assert.equal(duration(null), '');
  assert.equal(duration(undefined), '');
  assert.equal(duration(NaN), '');
});

test('the running hint keeps its floor while the ladder is shared', () => {
  // `elapsed` ticks on the composer hint during a turn. `<1s` becoming `1s` in
  // the first second is a counter reporting on itself, so that one still says
  // nothing until there is something to say — and above the floor the two
  // agree, which is the point of factoring the ladder out at all.
  assert.equal(elapsed(0), '');
  assert.equal(elapsed(999), '');
  assert.equal(elapsed(1_000), ' · 1s');
  for (const ms of [45_000, 59_600, 90_000, 3_600_000, 4_980_000]) {
    assert.equal(elapsed(ms), ` · ${duration(ms)}`);
  }
});

test('a reply is measured from the question, not from the line above it', () => {
  const t = (n) => 1_700_000_000_000 + n * 1_000;

  const plain = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(12) },
  ];
  assert.equal(turnTook(plain, 1), 12_000);
  assert.equal(turnTook(plain, 0), null, 'a question has no duration of its own');

  // What `index - 1` would get wrong: the panel draws a compaction summary
  // between the lines it covers, and a note is a line in the transcript too.
  const interrupted = [
    { role: 'user', at: t(0) },
    { role: 'note', at: t(1) },
    { role: 'assistant', at: t(95) },
  ];
  assert.equal(turnTook(interrupted, 2), 95_000);

  // Two replies to one question — a turn rewritten in place, or a continued
  // one — both measure from that question rather than from each other.
  const twice = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(10) },
    { role: 'assistant', at: t(30) },
  ];
  assert.equal(turnTook(twice, 1), 10_000);
  assert.equal(turnTook(twice, 2), 30_000);
});

test('what cannot be measured is not guessed', () => {
  const t = (n) => 1_700_000_000_000 + n * 1_000;

  // The first line of a branched conversation can be a reply. Counting from
  // the epoch would report 54 years.
  assert.equal(turnTook([{ role: 'assistant', at: t(5) }], 0), null);

  // A line written before messages carried a time at all.
  assert.equal(turnTook([{ role: 'user' }, { role: 'assistant', at: t(5) }], 1), null);
  assert.equal(turnTook([{ role: 'user', at: t(0) }, { role: 'assistant' }], 1), null);

  // The clock moved between the question and the answer.
  assert.equal(turnTook([{ role: 'user', at: t(90) }, { role: 'assistant', at: t(5) }], 1), null);

  assert.equal(turnTook([], 0), null);
  assert.equal(turnTook(undefined, 0), null);

  // And every one of those reaches the element as nothing rather than as a
  // label with a blank in it — the caller sets it without checking.
  assert.equal(tookLabel(null), '');
  assert.equal(tookLabel(12_000), 'Took 12s');
});

test('the line sits above the actions row, and only under a reply', () => {
  // Scoped to `turn()`'s own body: a file-wide search would match the element
  // being built, the two places it is filled, and the CSS comment.
  const from = panelJs.indexOf('function turn(role');
  assert.ok(from > 0);
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from));

  const took = body.indexOf("wrap.append(took)");
  const actions = body.indexOf('wrap.append(turnActions(wrap, bubble))');
  assert.ok(took > 0, 'the duration is appended to the turn');
  assert.ok(actions > 0, 'the actions row is still appended');
  assert.ok(took < actions, 'the duration goes in before the actions row');

  // A question shows no duration: the number is the distance from it to the
  // answer, so under the question it would describe something that has not
  // happened. The guard on the append is what enforces that.
  assert.match(body, /if \(role === 'assistant'\) wrap\.append\(took\);/);

  // Collapsed rather than left as an empty 3px row in `.turn`'s gap.
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.turn-took:empty \{ display: none; \}/);
});
