import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';

/**
 * Function calling on the OpenAI dialect, tested against a fake endpoint.
 *
 * The part worth pinning is the accumulation: a streamed tool call arrives as
 * fragments keyed by `index`, and `arguments` is a run of string slices that
 * only parses once the last one lands. Parsing early does not throw — it
 * produces plausible, truncated arguments and runs the wrong command.
 */

/** Build an SSE body from a list of chunk objects. */
function sse(chunks) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const delta = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });

/** Swap global fetch for a scripted sequence of responses. */
function withFetch(responses, fn) {
  const real = globalThis.fetch;
  const seen = [];
  let call = 0;
  globalThis.fetch = async (url, init) => {
    seen.push(JSON.parse(init.body));
    return responses[Math.min(call++, responses.length - 1)]();
  };
  return Promise.resolve(fn(seen)).finally(() => {
    globalThis.fetch = real;
  });
}

const provider = (models) => createOpenAICompatProvider({
  name: 'test',
  apiKey: 'k',
  config: { baseUrl: 'https://example.test/v1', model: 'm', models },
});

async function drain(iterator) {
  const events = [];
  for await (const event of iterator) events.push(event);
  return events;
}

test('arguments split across chunks are joined before they are parsed', async () => {
  const ran = [];
  await withFetch(
    [
      () => sse([
        delta({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'run_powershell', arguments: '{"comm' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'and":"Get-' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'Date"}' } }] }),
        delta({}, 'tool_calls'),
      ]),
      () => sse([delta({ content: 'It is Friday.' }), delta({}, 'stop')]),
    ],
    async (sent) => {
      const p = provider([{ id: 'm', tools: true }]);
      const events = await drain(p.stream({
        messages: [{ role: 'user', content: 'what day is it' }],
        tools: [{ name: 'run_powershell', description: 'run', input_schema: { type: 'object' } }],
        executeTool: async ({ name, input }) => {
          ran.push({ name, input });
          return { content: 'Friday, August 15, 2026' };
        },
      }));

      assert.deepEqual(ran, [{ name: 'run_powershell', input: { command: 'Get-Date' } }],
        'the three fragments make one whole command');
      assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'It is Friday.');
      assert.equal(events.at(-1).type, 'done');

      // The replay the second request carried.
      const replay = sent[1].messages;
      assert.equal(replay.at(-2).role, 'assistant');
      assert.equal(replay.at(-2).tool_calls[0].function.arguments, '{"command":"Get-Date"}');
      assert.deepEqual(replay.at(-1), {
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'Friday, August 15, 2026',
      });
    },
  );
});

test('two calls in one turn stay separate', async () => {
  const ran = [];
  await withFetch(
    [
      () => sse([
        delta({ tool_calls: [
          { index: 0, id: 'a', function: { name: 'run_powershell', arguments: '{"command":"' } },
          { index: 1, id: 'b', function: { name: 'run_powershell', arguments: '{"command":"' } },
        ] }),
        delta({ tool_calls: [
          { index: 1, function: { arguments: 'Get-Location"}' } },
          { index: 0, function: { arguments: 'Get-Date"}' } },
        ] }),
        delta({}, 'tool_calls'),
      ]),
      () => sse([delta({ content: 'done' }), delta({}, 'stop')]),
    ],
    async () => {
      const p = provider([{ id: 'm', tools: true }]);
      await drain(p.stream({
        messages: [{ role: 'user', content: 'two things' }],
        tools: [{ name: 'run_powershell', description: 'run', input_schema: { type: 'object' } }],
        executeTool: async ({ input }) => {
          ran.push(input.command);
          return { content: 'ok' };
        },
      }));
      // Interleaved fragments, and the second chunk arrives out of order.
      assert.deepEqual(ran, ['Get-Date', 'Get-Location']);
    },
  );
});

test('unparseable arguments go back to the model instead of killing the turn', async () => {
  let executed = 0;
  await withFetch(
    [
      () => sse([
        delta({ tool_calls: [{ index: 0, id: 'x', function: { name: 'run_powershell', arguments: '{"command": ' } }] }),
        delta({}, 'tool_calls'),
      ]),
      () => sse([delta({ content: 'Sorry, retrying.' }), delta({}, 'stop')]),
    ],
    async (sent) => {
      const p = provider([{ id: 'm', tools: true }]);
      const events = await drain(p.stream({
        messages: [{ role: 'user', content: 'go' }],
        tools: [{ name: 'run_powershell', description: 'run', input_schema: { type: 'object' } }],
        executeTool: async () => {
          executed += 1;
          return { content: 'should not run' };
        },
      }));
      assert.equal(executed, 0, 'nothing ran on a half-written argument string');
      assert.match(sent[1].messages.at(-1).content, /not valid JSON/);
      assert.equal(events.at(-1).type, 'done', 'and the turn still finished');
    },
  );
});

test('no tools offered means no tools field on the request', async () => {
  await withFetch(
    [() => sse([delta({ content: 'hi' }), delta({}, 'stop')])],
    async (sent) => {
      const p = provider([{ id: 'm', tools: true }]);
      await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }] }));
      assert.equal(sent[0].tools, undefined);
    },
  );
});

test('tool support is read per model, and follows a switch', () => {
  const p = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'clever',
      models: [
        { id: 'clever', tools: true, contextTokens: 1_050_000 },
        { id: 'simple', tools: false, contextTokens: 8_000 },
      ],
    },
  });
  assert.equal(p.supportsTools, true);
  assert.equal(p.contextTokens, 1_050_000);
  p.setModel('simple');
  assert.equal(p.supportsTools, false, 'a getter, not a value snapshotted at build time');
  assert.equal(p.contextTokens, 8_000);
});

test('per-model knobs reach the wire in the vendor shape', async () => {
  // `reasoning: { effort }` is OpenRouter's, `chat_template_kwargs` is Agnes's.
  // Neither is a house convention, so neither is invented for a model that
  // does not declare it.
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    const p = createOpenAICompatProvider({
      name: 'test',
      apiKey: 'k',
      config: {
        baseUrl: 'https://example.test/v1',
        model: 'thinky',
        effort: 'low',
        enableThinking: true,
        models: [{ id: 'thinky', efforts: ['low', 'high'], defaultEffort: 'high', thinkingToggle: true }],
      },
    });
    await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }] }));
    assert.deepEqual(sent[0].reasoning, { effort: 'low' });
    assert.deepEqual(sent[0].chat_template_kwargs, { enable_thinking: true });
  });
});

test("an effort the selected model does not offer gives way to the model's own", async () => {
  // Switching model can strand a setting: six rungs on one, three on another.
  // The stale rung is never posted to a vendor that would reject it — and the
  // model's declared default takes its place, rather than the field being
  // dropped and the vendor quietly choosing.
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    const p = createOpenAICompatProvider({
      name: 'test',
      apiKey: 'k',
      config: {
        baseUrl: 'https://example.test/v1',
        model: 'narrow',
        effort: 'xhigh',
        models: [{ id: 'narrow', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' }],
      },
    });
    await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }] }));
    assert.deepEqual(sent[0].reasoning, { effort: 'high' });
  });
});

test('a per-request effort overrides the stored one, for that request only', async () => {
  // Why it exists: `max_tokens` counts reasoning tokens on this dialect, so a
  // summarisation turn under Luna's standing `max` effort spent its whole
  // budget thinking and returned empty content — "the model returned nothing".
  await withFetch(
    [
      () => sse([delta({ content: 'a' }), delta({}, 'stop')]),
      () => sse([delta({ content: 'b' }), delta({}, 'stop')]),
    ],
    async (sent) => {
      const p = createOpenAICompatProvider({
        name: 'test',
        apiKey: 'k',
        config: {
          baseUrl: 'https://example.test/v1',
          model: 'wide',
          models: [{ id: 'wide', efforts: ['none', 'low', 'max'], defaultEffort: 'max' }],
        },
      });

      await drain(p.stream({ messages: [{ role: 'user', content: 'x' }], effort: 'none' }));
      assert.deepEqual(sent[0].reasoning, { effort: 'none' });

      // And the next ordinary turn is untouched — an override is for one
      // request, not a setting change made behind the user's back.
      await drain(p.stream({ messages: [{ role: 'user', content: 'x' }] }));
      assert.deepEqual(sent[1].reasoning, { effort: 'max' });
      assert.equal(p.options.effort, 'max');
    },
  );
});

test('the lowest rung is found by ladder, not by list order', async () => {
  const { lowestEffort } = await import('../src/providers/api-catalog.js');
  // The two real ladders start at different rungs, which is the whole reason a
  // caller asking for "as little thinking as possible" must not index into the
  // array it happens to be given.
  assert.equal(lowestEffort(['none', 'low', 'medium', 'high', 'xhigh', 'max']), 'none');
  assert.equal(lowestEffort(['low', 'medium', 'high']), 'low');
  assert.equal(lowestEffort(['max', 'low', 'high']), 'low', 'order in the array does not decide');
  assert.equal(lowestEffort([]), null);
  assert.equal(lowestEffort(null), null, 'a model with no ladder gets no override');
});

test("a provider-wide effort never overrides a model that lacks that rung", () => {
  // The shape that produced the bug: one `effort` field, written before the
  // setting was per model, inherited by all of them. Gemini offers three rungs
  // and none of them is `max`, so its own `high` has to win — the panel drew
  // this row from `byModel`, found nothing selectable, and showed the first
  // option as though it had been chosen.
  const p = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'wide',
      effort: 'max',
      models: [
        { id: 'wide', efforts: ['none', 'max'], defaultEffort: 'max' },
        { id: 'narrow', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
      ],
    },
  });
  assert.equal(p.options.byModel.wide.effort, 'max', 'offered, so it applies');
  assert.equal(p.options.byModel.narrow.effort, 'high', 'not offered, so the model default');
});

test('only chosen efforts are persisted, never resolved defaults', () => {
  const p = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'wide',
      models: [
        { id: 'wide', efforts: ['none', 'max'], defaultEffort: 'max' },
        { id: 'narrow', efforts: ['low', 'high'], defaultEffort: 'high' },
      ],
    },
  });
  assert.deepEqual(p.chosenEfforts, {}, 'nothing chosen yet');
  p.setOptions({ effort: 'none', model: 'wide' });
  // `narrow` is absent, not recorded as `high`: writing the resolved map froze
  // every catalogue default into config.json the first time one was saved.
  assert.deepEqual(p.chosenEfforts, { wide: 'none' });
});

test('a model with no knobs gets neither field', async () => {
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    const p = provider([{ id: 'm' }]);
    await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }] }));
    assert.equal(sent[0].reasoning, undefined);
    assert.equal(sent[0].chat_template_kwargs, undefined);
  });
});

test("a model's own output cap beats the flat default", async () => {
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    const p = provider([{ id: 'm', maxOutputTokens: 65_500 }]);
    await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }] }));
    assert.equal(sent[0].max_tokens, 65_500, 'not the 4,096 that silently truncated it');
  });
});

test('options follow the selected model', () => {
  const p = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'wide',
      models: [
        { id: 'wide', efforts: ['none', 'max'], defaultEffort: 'max' },
        { id: 'narrow', efforts: ['low', 'high'], defaultEffort: 'high' },
      ],
    },
  });
  assert.deepEqual(p.options.efforts, ['none', 'max']);
  assert.equal(p.options.effort, 'max', 'the model default until one is chosen');
  p.setModel('narrow');
  assert.deepEqual(p.options.efforts, ['low', 'high']);
  assert.equal(p.options.effort, 'high');
});

/** One tool call per response, so the adapter's own loop keeps going. */
const callsTool = (command) => sse([
  delta({ tool_calls: [{ index: 0, id: `c${Math.random()}`, function: { name: 'run_powershell', arguments: JSON.stringify({ command }) } }] }),
  delta({}, 'tool_calls'),
]);

test('this dialect no longer stops a tool loop for being long', async () => {
  // "test kept calling tools after 8 rounds" — the error that started this. A
  // model working through a list a step at a time was killed at the ninth step.
  let round = 0;
  await withFetch(
    [() => (round++ < 12 ? callsTool(`Get-Item file${round}.txt`) : sse([delta({ content: 'done' }, 'stop')]))],
    async () => {
      const events = await drain(provider().stream({
        messages: [{ role: 'user', content: 'go' }],
        tools: [{ name: 'run_powershell', description: 'd', input_schema: { type: 'object' } }],
        executeTool: async () => ({ content: 'ok' }),
      }));
      assert.equal(events.at(-1).type, 'done');
      assert.deepEqual(
        events.filter((e) => e.type === 'tool_round').map((e) => e.round),
        [8, 9, 10, 11, 12],
        'the panel is told the round from the eighth on, and not before',
      );
    },
  );
});

test('this dialect stops on the third identical call', async () => {
  // The deadlock a round cap never caught: stuck in three, and the other five
  // rounds spent before anything noticed.
  let calls = 0;
  await withFetch(
    [() => { calls += 1; return callsTool('Get-Location'); }],
    async () => {
      const events = [];
      await assert.rejects(
        (async () => { for await (const e of provider().stream({
          messages: [{ role: 'user', content: 'go' }],
          tools: [{ name: 'run_powershell', description: 'd', input_schema: { type: 'object' } }],
          executeTool: async () => ({ content: 'ok' }),
        })) events.push(e); })(),
        (err) => {
          assert.equal(err.code, 'tool_loop_stuck');
          assert.match(err.message, /run_powershell/);
          return true;
        },
      );
      assert.equal(calls, 3, 'stopped on the third identical round, not the fourth');
    },
  );
});

/** A 429 with whatever headers the vendor felt like sending. */
const limited = (headers = {}) => new Response(
  JSON.stringify({ error: { message: 'Rate limit exceeded: new-account-rpm.', code: 429 } }),
  { status: 429, headers: { 'content-type': 'application/json', ...headers } },
);

test('a 429 is waited out and the turn survives it', async () => {
  // The request was fine and the timing was not. Failing here throws away a
  // turn over a condition that clears on its own.
  let calls = 0;
  const slept = [];
  await withFetch(
    [() => { calls += 1; return calls === 1 ? limited({ 'retry-after': '0.05' }) : sse([delta({ content: 'hello' }, 'stop')]); }],
    async () => {
      const events = [];
      for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) {
        if (e.type === 'rate_limited') slept.push(e);
        events.push(e);
      }
      assert.equal(calls, 2, 'it asked again');
      assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'hello');
      assert.equal(events.at(-1).type, 'done');
    },
  );
  // Said out loud: a wait nobody can see is indistinguishable from a hang.
  assert.equal(slept.length, 1);
  assert.equal(slept[0].stated, true);
  assert.equal(slept[0].waitMs, 50);
});

test('the wait comes from the response, not from a constant', async () => {
  // Ten requests a minute on one model was the report; nothing about that
  // number is a constant worth hard-coding.
  let waited = null;
  await withFetch(
    [(() => { let n = 0; return () => (n++ === 0
      ? limited({ 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.now() + 80) })
      : sse([delta({ content: 'ok' }, 'stop')])); })()],
    async () => {
      for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) {
        if (e.type === 'rate_limited') waited = e;
      }
    },
  );
  assert.ok(waited, 'the limit was noticed');
  assert.equal(waited.stated, true);
  assert.ok(waited.waitMs > 0 && waited.waitMs <= 200, `read the reset as ms, got ${waited.waitMs}`);
});

test('a limit that will not clear is reported, not waited on forever', async () => {
  let calls = 0;
  await withFetch(
    [() => { calls += 1; return limited({ 'retry-after': '0.01' }); }],
    async () => {
      await assert.rejects(
        (async () => { for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) void e; })(),
        (err) => {
          assert.equal(err.code, 'rate_limited');
          assert.equal(err.retryable, true);
          return true;
        },
      );
    },
  );
  assert.equal(calls, 3, 'three attempts, so at most two waits');
});

test('a quota measured in hours fails at once and says how long', async () => {
  // Waiting is not the answer to a daily limit, and "try later" is useless
  // without "how much later".
  let calls = 0;
  await withFetch(
    [() => { calls += 1; return limited({ 'retry-after': String(5 * 3600) }); }],
    async () => {
      await assert.rejects(
        (async () => { for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) void e; })(),
        (err) => {
          assert.equal(err.code, 'rate_limited');
          assert.match(err.message, /about 5 hours/);
          return true;
        },
      );
    },
  );
  assert.equal(calls, 1, 'it did not sit through an hours-long window first');
});

test('Stop during a wait ends the turn like any other abort', async () => {
  // Otherwise the route reports a crash for something the user chose.
  const controller = new AbortController();
  await withFetch(
    [() => limited({ 'retry-after': '30' })],
    async () => {
      setTimeout(() => controller.abort(), 60);
      await assert.rejects(
        (async () => { for await (const e of provider().stream({
          messages: [{ role: 'user', content: 'hi' }], signal: controller.signal,
        })) void e; })(),
        (err) => { assert.equal(err.code, 'aborted'); return true; },
      );
    },
  );
});

const PIXEL = Buffer.alloc(24, 3).toString('base64');
const seeing = () => createOpenAICompatProvider({
  name: 'test', apiKey: 'k',
  config: { baseUrl: 'https://example.test/v1', model: 'm', models: [{ id: 'm', images: true }] },
});
const blind = () => createOpenAICompatProvider({
  name: 'test', apiKey: 'k',
  config: { baseUrl: 'https://example.test/v1', model: 'm', models: [{ id: 'm' }] },
});

test('a picture reaches a model that can see it, as a data URI', async () => {
  await withFetch([() => sse([delta({ content: 'a cat' }, 'stop')])], async (seen) => {
    await drain(seeing().stream({
      messages: [{ role: 'user', content: [
        { type: 'image', mediaType: 'image/png', data: PIXEL },
        { type: 'text', text: 'what is this?' },
      ] }],
    }));
    const parts = seen[0].messages.at(-1).content;
    assert.equal(parts[0].type, 'image_url');
    assert.equal(parts[0].image_url.url, `data:image/png;base64,${PIXEL}`);
    assert.deepEqual(parts[1], { type: 'text', text: 'what is this?' });
  });
});

test('a model that cannot see gets the words and a note, not a rejected request', async () => {
  // The panel will not let you attach one to such a model — but a model can be
  // *switched* after the image is already in the transcript, and the vendor
  // refuses the whole request rather than the part it does not understand.
  await withFetch([() => sse([delta({ content: 'ok' }, 'stop')])], async (seen) => {
    await drain(blind().stream({
      messages: [{ role: 'user', content: [
        { type: 'image', mediaType: 'image/png', data: PIXEL },
        { type: 'text', text: 'what is this?' },
      ] }],
    }));
    const content = seen[0].messages.at(-1).content;
    assert.equal(typeof content, 'string');
    assert.match(content, /\[an image was attached here\]/);
    assert.match(content, /what is this\?/);
    assert.ok(!content.includes(PIXEL), 'the bytes must not be sent as prose');
  });
});

test('a turn with no picture is sent exactly as it always was', async () => {
  // Wrapping every message in a one-element array to support a minority of
  // them changes every request; the plain form is what every server agrees on.
  await withFetch([() => sse([delta({ content: 'hi' }, 'stop')])], async (seen) => {
    await drain(seeing().stream({ messages: [{ role: 'user', content: 'hello' }] }));
    assert.equal(seen[0].messages.at(-1).content, 'hello');
  });
});

/**
 * A reply cut off at the output cap is asked for the rest.
 *
 * The cap is not the context window and is nowhere near it, so a long answer
 * meets it while the conversation is nowhere near full. Before this the turn
 * simply stopped mid-sentence and the only sign was a `stopReason` the panel
 * had to explain.
 */
test('a truncated reply is continued, and the halves arrive as one run of text', async () => {
  await withFetch(
    [
      () => sse([delta({ content: 'function handle(req, r' }), delta({}, 'length')]),
      () => sse([delta({ content: 'es) { return 1; }' }), delta({}, 'stop')]),
    ],
    async (sent) => {
      const p = provider([{ id: 'm', maxOutputTokens: 128_000 }]);
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'write it' }] }));

      const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
      assert.equal(text, 'function handle(req, res) { return 1; }', 'joined, and in order');

      // One `done`, and it reports why it *actually* ended rather than the
      // truncation that was recovered from.
      const done = events.filter((e) => e.type === 'done');
      assert.equal(done.length, 1);
      assert.equal(done[0].stopReason, 'stop');

      const said = events.find((e) => e.type === 'continued');
      assert.ok(said, 'the panel is told, so the hint can say it is still going');
      assert.equal(said.times, 1);
      assert.equal(said.cap, 128_000);

      // The second request carries the half already written and asks for the
      // rest — an assistant message left trailing reads as a finished turn on
      // this dialect rather than as something to extend.
      assert.equal(sent.length, 2);
      const tail = sent[1].messages.slice(-2);
      assert.deepEqual(tail[0], { role: 'assistant', content: 'function handle(req, r' });
      assert.equal(tail[1].role, 'user');
      assert.match(tail[1].content, /cut off at the output limit/);
      assert.match(tail[1].content, /Do not repeat anything/);
    },
  );
});

test('continuing is unbounded, and stops when a continuation adds nothing', async () => {
  // No round cap, by decision: what ends it is the model finishing, the user
  // pressing Stop, or a continuation that adds nothing — the one case where
  // asking again cannot help. A count would have to be wrong in one direction
  // or the other, which is the argument loop-guard already makes for tools.
  await withFetch(
    [
      () => sse([delta({ content: 'a' }), delta({}, 'length')]),
      () => sse([delta({ content: 'b' }), delta({}, 'length')]),
      () => sse([delta({ content: 'c' }), delta({}, 'length')]),
      () => sse([delta({ content: 'd' }), delta({}, 'length')]),
      () => sse([delta({}, 'length')]),          // nothing further — give up
    ],
    async (sent) => {
      const p = provider([{ id: 'm' }]);
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'go' }] }));

      assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'abcd');
      assert.equal(events.filter((e) => e.type === 'continued').length, 4, 'past any round cap');
      assert.equal(sent.length, 5);

      // And it says so: the turn ended truncated, which is what the panel's
      // note is for.
      const done = events.find((e) => e.type === 'done');
      assert.equal(done.stopReason, 'length');
    },
  );
});

test('an ordinary reply is not continued', async () => {
  await withFetch(
    [() => sse([delta({ content: 'short answer' }), delta({}, 'stop')])],
    async (sent) => {
      const p = provider([{ id: 'm' }]);
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(events.filter((e) => e.type === 'continued').length, 0);
      assert.equal(sent.length, 1);
    },
  );
});

test('a model with no published cap no longer gets a flat 4,096', async () => {
  // Every OpenRouter model fell through to it, on windows of a million tokens:
  // 4,096 against Luna's real 128,000 is a thirty-first of what it will write.
  await withFetch(
    [() => sse([delta({ content: 'ok' }), delta({}, 'stop')])],
    async (sent) => {
      const p = provider([{ id: 'm', maxOutputTokens: 128_000 }]);
      await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(sent[0].max_tokens, 128_000);
    },
  );
});
