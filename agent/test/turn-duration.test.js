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

test('turns are not reliably paired, and the measurement holds when they are not', () => {
  const t = (n) => 1_700_000_000_000 + n * 1_000;

  const paired = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(12) },
  ];
  assert.equal(turnTook(paired, 1), 12_000);
  assert.equal(turnTook(paired, 0), null, 'a question has no duration of its own');

  // `u u a` — a question that ended before anything was written, then another.
  // This shape is in the repo's own transcripts; it is not hypothetical.
  const unanswered = [
    { role: 'user', at: t(0) },
    { role: 'user', at: t(40) },
    { role: 'assistant', at: t(55) },
  ];
  assert.equal(
    turnTook(unanswered, 2), 15_000,
    'measured from the question that actually got this reply, not from the abandoned one',
  );
  assert.equal(turnTook(unanswered, 0), null, 'and the abandoned question still says nothing');

  // `u a a` — two replies against one question. Measuring both from the
  // question would report the first reply's time inside the second.
  const twice = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(10) },
    { role: 'assistant', at: t(30) },
  ];
  assert.equal(turnTook(twice, 1), 10_000);
  assert.equal(turnTook(twice, 2), 20_000, 'the second reply reports its own time, not the pair');
});

test('the turn\'s own measurement wins over anything the stamps imply', () => {
  const t = (n) => 1_700_000_000_000 + n * 1_000;

  // A resumed turn is the case the stamps cannot answer. It began before this
  // panel connected, so the question it is answering may be minutes older than
  // the reattach — or, after a reload, the panel's stamps may not describe the
  // same run at all. `took` is measured end to end on the agent's clock from
  // the moment the turn was registered, so it is believed over the arithmetic.
  const resumed = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(30), took: 95_000 },
  ];
  assert.equal(turnTook(resumed, 1), 95_000, 'not the 30s the two stamps imply');

  // Zero is a measurement, not a missing one.
  assert.equal(turnTook([{ role: 'user', at: t(0) }, { role: 'assistant', at: t(9), took: 0 }], 1), 0);

  // And a turn that was cut never sent `done`, so there is nothing to believe
  // and the stamps are all there is.
  const cut = [
    { role: 'user', at: t(0) },
    { role: 'assistant', at: t(14) },
  ];
  assert.equal(turnTook(cut, 1), 14_000);

  // A nonsense value on the record is not preferred to arithmetic that works.
  for (const took of [-1, NaN, 'soon', null]) {
    assert.equal(
      turnTook([{ role: 'user', at: t(0) }, { role: 'assistant', at: t(14), took }], 1),
      14_000,
      `took=${String(took)} falls back to the stamps`,
    );
  }
});

test('what cannot be measured is not guessed', () => {
  const t = (n) => 1_700_000_000_000 + n * 1_000;

  // The first line of a branched conversation can be a reply, with nothing
  // before it. Counting from the epoch would report 54 years.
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

test('the transcript holds only questions and replies, which is what makes the previous line the right one', () => {
  // The premise the measurement rests on, asserted rather than assumed. An
  // earlier version of `turnTook` walked back to the nearest `role === 'user'`
  // because a compaction summary or a note might sit between — they cannot.
  // Summaries live in `compactions`, notes are drawn and never stored, and the
  // store refuses anything else outright. If that ever changes, the previous
  // line stops being the question and this test is where it is noticed.
  return (async () => {
    const { startTestAgent } = await import('./helpers.js');
    const agent = await startTestAgent();
    try {
      const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
      const created = await (await agent.fetch('/sessions', {
        method: 'POST', headers: auth, body: '{}',
      })).json();

      const patch = async (messages) => (await agent.fetch(`/sessions/${created.id}`, {
        method: 'PATCH', headers: auth, body: JSON.stringify({ messages }),
      })).status;

      assert.equal(
        await patch([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]),
        200,
        'the two roles a transcript is made of',
      );
      for (const role of ['note', 'system', 'tool', 'compaction', '', null]) {
        assert.equal(
          await patch([{ role, content: 'x' }]), 400,
          `a ${role ?? 'missing'} role must not reach the transcript`,
        );
      }
    } finally {
      await agent.close();
    }
  })();
});

test('the agent reports the duration it measured, and the store keeps it', async (t) => {
  // The other half, end to end: the route has to *send* the number and the
  // store has to accept it, and neither is visible from `panel.js`. A turn
  // that is slow on purpose, so a duration of zero would prove nothing.
  const { startTestAgent } = await import('./helpers.js');
  const { ProviderError } = await import('../src/providers/base.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const provider = {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    supportsTools: false,
    async *stream() {
      yield { type: 'text', text: 'hello' };
      await new Promise((r) => setTimeout(r, 120));
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', 'no');
      return provider;
    },
    list: () => [{ name: 'stub', type: 'stub', model: 'stub-1', ok: true, isDefault: true }],
  };

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
  });
  const body = await new Response(res.body).text();
  const done = body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
    .findLast((event) => event.type === 'done');

  assert.ok(done, 'the turn ended');
  assert.ok(Number.isFinite(done.ms), 'done carries how long the turn took');
  assert.ok(done.ms >= 100, `measured across the stream, not at its start (${done.ms}ms)`);
  assert.ok(done.ms < 60_000, `and is a duration, not a timestamp (${done.ms})`);

  // And it survives the trip to disk and back, because a number the panel
  // shows live and forgets on reload is the wrong half of a transcript's life.
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const reply = { role: 'assistant', content: 'hello', at: 1_700_000_000_000, took: done.ms };
  const patched = await (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }, reply] }),
  })).json();
  assert.equal(patched.messages[1].took, done.ms, 'stored as given');

  const read = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  assert.equal(read.messages[1].took, done.ms, 'and read back the same');

  // Checked like anything else written to disk.
  for (const took of [-1, 'soon', null, Infinity]) {
    const status = (await agent.fetch(`/sessions/${created.id}`, {
      method: 'PATCH', headers: auth,
      body: JSON.stringify({ messages: [{ role: 'assistant', content: 'x', took }] }),
    })).status;
    assert.equal(status, 400, `took=${String(took)} must not reach the file`);
  }
});
