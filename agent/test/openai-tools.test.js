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


/** Swap global fetch and capture full requests including headers. */
function withFetchReq(responses, fn) {
  const real = globalThis.fetch;
  const requests = [];
  let call = 0;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return responses[Math.min(call++, responses.length - 1)]();
  };
  return Promise.resolve(fn(requests)).finally(() => {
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

test('an API model that says nothing about tools is offered them (D253)', () => {
  // Every model under Models → API: the catalogue's were measured calling
  // tools, and anything else was added by a person for this agent. Off is a
  // stated `tools: false`, never an absence.
  const p = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: { baseUrl: 'https://example.test/v1', model: 'plain', models: [{ id: 'plain' }, { id: 'off', tools: false }] },
  });
  assert.equal(p.supportsTools, true);
  p.setModel('off');
  assert.equal(p.supportsTools, false);
  const bare = createOpenAICompatProvider({ name: 't', apiKey: 'k', config: { baseUrl: 'https://example.test/v1', model: 'x' } });
  assert.equal(bare.supportsTools, true, 'no shortlist at all is on too');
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

/*
 * Retrying, which is now every 4xx and 5xx rather than only a 429.
 *
 * The waits are real and the ladder is `[400ms, 2s]`, so a test that exhausts
 * three attempts costs 2.4 seconds of wall clock. That is the price of testing
 * the thing rather than a mock of it, and it is why these live at the end.
 */

/** A failing response, with whatever body and headers the endpoint felt like. */
const failing = (status, body = '', headers = {}) => () => new Response(body, { status, headers });

/** Cloudflare's shape: an HTML page, and the whole answer in its <title>. */
const cloudflare = (status, what) => failing(
  status,
  `<!DOCTYPE html><html lang="en-US"><head><title>api.example.test | ${status}: ${what}</title>`
  + `<style>body{margin:0}</style></head><body><h1>Error ${status}</h1></body></html>`,
  { 'content-type': 'text/html; charset=UTF-8' },
);

test('a gateway error is asked again, and the turn survives it', async () => {
  // A 502 is a proxy that missed the origin: the request never reached a model,
  // so replaying it costs a round trip and duplicates nothing.
  let calls = 0;
  const retries = [];
  await withFetch(
    [() => (++calls <= 2
      ? new Response('{"error":{"message":"upstream unavailable"}}',
        { status: 502, headers: { 'content-type': 'application/json' } })
      : sse([delta({ content: 'hello' }, 'stop')]))],
    async () => {
      const events = [];
      for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) {
        if (e.type === 'retrying') retries.push(e);
        events.push(e);
      }
      assert.equal(calls, 3, 'it asked again, twice');
      assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'hello');
      assert.equal(events.at(-1).type, 'done');
    },
  );
  // Said out loud, and said as what it is. Calling a 502 `rate_limited` would
  // put a sentence on screen that is untrue about what happened.
  assert.equal(retries.length, 2);
  assert.deepEqual(retries.map((e) => e.attempt), [1, 2]);
  assert.equal(retries[0].status, 502);
  assert.match(retries[0].message, /upstream unavailable/);
  // The short ladder, not the rate-limit one: nothing here said to wait.
  assert.equal(retries[0].waitMs, 400);
  assert.equal(retries[1].waitMs, 2_000);
});

test('a connection that never lands is asked again too', async () => {
  // DNS, a reset, a TLS failure. The safest thing in the file to replay,
  // because nothing reached the model at all.
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    if (++calls === 1) throw new TypeError('fetch failed');
    return sse([delta({ content: 'back' }, 'stop')]);
  };
  try {
    const events = await drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(calls, 2);
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'back');
    const said = events.find((e) => e.type === 'retrying');
    // No response, so no status — and the panel words that case differently.
    assert.equal(said.status, 0);
    assert.match(said.message, /Could not reach/);
  } finally {
    globalThis.fetch = real;
  }
});

test('a Cloudflare page is reported as its reason, not as its markup', async () => {
  // The transcript used to get the first 300 characters of an HTML document,
  // which is `<!DOCTYPE html><html lang="en-US"><head><title>` and nothing
  // else — a slab of markup where the reason should be.
  let calls = 0;
  await withFetch(
    [(...args) => { calls += 1; return cloudflare(522, 'Connection timed out')(...args); }],
    async () => {
      await assert.rejects(
        drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] })),
        (err) => {
          assert.equal(err.code, 'http_522');
          // No `HTTP 522:` in front of it: the title already says 522, and
          // saying it twice reads as a bug in the panel.
          assert.equal(err.message, 'api.example.test | 522: Connection timed out');
          assert.ok(!err.message.includes('<'), 'no markup reaches the reader');
          assert.equal(err.retryable, true, 'and it is still worth a Retry by hand');
          return true;
        },
      );
    },
  );
  assert.equal(calls, 3, 'three attempts, so at most two waits');
});

test('a key that will never be accepted is retried too, and cheaply', async () => {
  // The rule is every 4xx and 5xx with no exceptions, so a 401 spends the
  // ladder like everything else. What keeps that affordable is the ladder
  // itself: 400ms + 2s, not the rate limit's 15s + 30s.
  let calls = 0;
  const started = Date.now();
  await withFetch(
    [() => { calls += 1; return new Response('{"error":{"message":"Invalid API key"}}',
      { status: 401, headers: { 'content-type': 'application/json' } }); }],
    async () => {
      await assert.rejects(
        drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] })),
        (err) => {
          assert.equal(err.code, 'http_401');
          assert.match(err.message, /Invalid API key/);
          return true;
        },
      );
    },
  );
  assert.equal(calls, 3);
  const spent = Date.now() - started;
  assert.ok(spent < 6_000, `the whole ceremony cost ${spent}ms, which is meant to be about 2.4s`);
});

test('a stated wait is honoured on a 503, not only on a 429', async () => {
  // A gateway that sends `Retry-After` knows something we do not, and the
  // ladder is only for the silence.
  let waited = null;
  await withFetch(
    [(() => { let n = 0; return () => (n++ === 0
      ? new Response('busy', { status: 503, headers: { 'retry-after': '0.05' } })
      : sse([delta({ content: 'ok' }, 'stop')])); })()],
    async () => {
      for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) {
        if (e.type === 'retrying') waited = e;
      }
    },
  );
  assert.ok(waited, 'the failure was noticed');
  assert.equal(waited.waitMs, 50, 'what the server asked for, not the ladder');
});

test('a page served with a 200 is a failure, not an empty reply', async () => {
  // A Cloudflare challenge, a captive portal, an interstitial. `parseSSE`
  // finds no frames in one and used to yield nothing at all — a turn that
  // ended with an empty bubble and no error, indistinguishable from a model
  // that chose to say nothing.
  let calls = 0;
  await withFetch(
    [() => { calls += 1; return new Response(
      '<html><head><title>Just a moment...</title></head><body>checking your browser</body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } }); }],
    async () => {
      await assert.rejects(
        drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] })),
        (err) => {
          assert.equal(err.code, 'not_a_stream');
          assert.match(err.message, /Just a moment/);
          assert.equal(err.retryable, true);
          return true;
        },
      );
    },
  );
  // Retried like anything else: a challenge is exactly the kind of thing that
  // is gone by the next request. It was not — the 200 hid it from the retry
  // loop — until failures inside the stream were asked again too (D457).
  assert.equal(calls, 3, 'asked three times, on the short ladder');
});

test('a stream with no frames in it is a broken response, not a short answer', async () => {
  // The other half of the same problem: a body that claims to be a stream and
  // carries nothing. Reported rather than returned as an empty turn.
  await withFetch(
    [() => new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } })],
    async () => {
      await assert.rejects(
        drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] })),
        (err) => {
          assert.equal(err.code, 'empty_response');
          assert.equal(err.retryable, true);
          return true;
        },
      );
    },
  );
});

test('a reply already begun is never asked for twice', async () => {
  // The one rule the whole mechanism rests on: retrying is safe before the
  // first token and impossible after it, because the second attempt would say
  // the first half again.
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    calls += 1;
    // One frame, and then a body that dies. Enqueued from `pull` rather than
    // `start`, because `controller.error()` discards whatever is still queued
    // — erroring in the same tick would deliver no frame at all and test
    // something else entirely.
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (sent) return controller.error(new Error('socket closed'));
        sent = true;
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta({ content: 'half' }))}\n\n`));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const events = [];
    await assert.rejects(
      (async () => {
        for await (const e of provider().stream({ messages: [{ role: 'user', content: 'hi' }] })) events.push(e);
      })(),
      () => true,
    );
    assert.equal(calls, 1, 'asked once, because half an answer was already out');
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'half');
  } finally {
    globalThis.fetch = real;
  }
});

test('Setup reports a bad key at once rather than after the ladder', async () => {
  // `test()` is the Setup pane asking whether a provider works. An answer that
  // took three attempts to arrive at is the same answer, and this is the one
  // place a person is waiting on a single request.
  let calls = 0;
  await withFetch(
    [() => { calls += 1; return new Response('{"error":{"message":"Invalid API key"}}',
      { status: 401, headers: { 'content-type': 'application/json' } }); }],
    async () => {
      const result = await provider().test();
      assert.equal(result.ok, false);
      assert.equal(result.code, 'http_401');
      assert.match(result.detail, /Invalid API key/);
    },
  );
  assert.equal(calls, 1);
});

test('the request asks for the usage, and reads it off the final chunk', async () => {
  // In this dialect a streamed response carries `usage: null` on every chunk
  // unless the request opts in. Without the opt-in the turn is charged for and
  // reports nothing - and a total that stays blank looks like a panel that
  // forgot to add up rather than a request that never asked.
  await withFetch([() => sse([
    delta({ content: 'hi' }),
    delta({}, 'stop'),
    // The shape the opt-in produces: no choices at all, just the count.
    { choices: [], usage: { prompt_tokens: 41, completion_tokens: 7 } },
  ])], async (seen) => {
    const events = await drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] }));

    assert.deepEqual(seen[0].stream_options, { include_usage: true });
    const done = events.at(-1);
    assert.equal(done.type, 'done');
    // A chunk with an empty `choices` must not be skipped before its usage is
    // taken off it, which is the one thing that ordering can get wrong.
    assert.equal(done.usage.prompt_tokens, 41);
    assert.equal(done.usage.completion_tokens, 7);
  });
});

test('a turn is counted across the rounds this adapter runs itself', async () => {
  // The route's loop runs *once* for this dialect: a `tool_calls` reply is
  // answered here rather than handed back. So the route cannot see the rounds
  // and cannot add them up - a two-command turn made three requests and
  // reported the third, which is the same failure the route was fixed for.
  const tool = [{
    name: 'run_shell', description: 'run', parameters: { type: 'object', properties: {} },
  }];
  const call = (id, n) => delta({
    tool_calls: [{ index: 0, id, type: 'function', function: { name: 'run_shell', arguments: '{}' } }],
  }, null);

  await withFetch([
    () => sse([call('a'), delta({}, 'tool_calls'), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } }]),
    () => sse([call('b'), delta({}, 'tool_calls'), { choices: [], usage: { prompt_tokens: 200, completion_tokens: 20 } }]),
    () => sse([delta({ content: 'both done' }), delta({}, 'stop'), { choices: [], usage: { prompt_tokens: 300, completion_tokens: 30 } }]),
  ], async (seen) => {
    const events = await drain(provider().stream({
      messages: [{ role: 'user', content: 'go' }],
      tools: tool,
      executeTool: async () => 'ok',
    }));

    assert.equal(seen.length, 3, 'three requests for one turn');
    const done = events.at(-1);
    assert.equal(done.type, 'done');

    // The occupancy reading stays the last request's - that is the one the
    // window was fullest for, and it is what the context line asks about.
    assert.equal(done.usage.prompt_tokens, 300);
    // And the turn total is all three. Without it the first two requests -
    // three hundred and thirty tokens that were charged for - reach nobody.
    assert.equal(done.usage.turnPrompt, 600);
    assert.equal(done.usage.turnCompletion, 60);
    assert.equal(done.usage.turnCalls, 3);
  });
});

test('a server that reports no usage leaves the count absent, not zero', async () => {
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async () => {
    const events = await drain(provider().stream({ messages: [{ role: 'user', content: 'hi' }] }));
    const done = events.at(-1);
    // Zero is a measurement and nobody took it. A total drawn from zeroes would
    // claim a turn was free.
    assert.equal(done.usage, null);
  });
});

test("a turn's own model is the one on the wire, not the provider's selection", async () => {
  // Every other adapter resolved `reqModel || currentModel()`; this one
  // destructured no `model` at all, so a conversation bound to a second model
  // was answered by the first and nothing said so. Measured against a stub
  // before it was fixed: asked for `b`, sent `a`
  // ([D189](../../SUMMARIZE.md#d189)).
  const p = provider([{ id: 'a' }, { id: 'b' }]);
  p.setModel('a');
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }], model: 'b' }));
    assert.equal(sent[0].model, 'b', 'the turn named b, so b answers');
  });
  // And naming it is not a switch: the provider is shared, and a turn that
  // repointed it would move every other conversation on it.
  assert.equal(p.model, 'a');

  // A caller that names nothing still gets the provider's own choice.
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }] }));
    assert.equal(sent[0].model, 'a');
  });
});

test('the rungs and the caps belong to the model the turn named', async () => {
  // The knobs are per model — six rungs on one, three on another, none on a
  // third — so resolving them against the *selected* model while sending a
  // *named* one described a request that was not being made. Two ways for that
  // to go wrong, and this pins both: a rung the named model does not offer
  // must be dropped, and one it does offer must survive.
  const p = provider([
    { id: 'thinker', efforts: ['low', 'high'], maxOutputTokens: 64_000 },
    { id: 'plain', maxOutputTokens: 8_000 },
  ]);
  p.setModel('plain');

  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }], model: 'thinker', effort: 'high' }));
    assert.deepEqual(sent[0].reasoning, { effort: 'high' }, "the named model's own rung goes out");
    assert.equal(sent[0].max_tokens, 64_000, "and the named model's own output cap");
  });

  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    await drain(p.stream({ messages: [{ role: 'user', content: 'x' }], model: 'plain', effort: 'high' }));
    assert.equal(sent[0].reasoning, undefined, 'a model with no rungs is sent no rung');
    assert.equal(sent[0].max_tokens, 8_000);
  });

  // The preview says the same thing, because it is the same resolution — a
  // pane that computed its own would drift from the request it describes.
  assert.equal(p.describe({ model: 'thinker' }).model, 'thinker');
  assert.equal(p.describe({ model: 'thinker' }).maxOutputTokens, 64_000);
  assert.equal(p.describe().model, 'plain', 'and with nothing named it still answers for the selection');
});


test('OpenRouter prompt caching: the conversation id as session_id in the body, and top-level cache_control', async () => {
  const orProvider = createOpenAICompatProvider({
    name: 'openrouter',
    apiKey: 'sk-or-test',
    config: {
      baseUrl: 'https://openrouter.ai/api/v1',
      vendor: 'openrouter',
      model: 'openai/gpt-5.6-luna',
    },
  });

  await withFetchReq([() => sse([delta({ content: 'hello' }), delta({}, 'stop')])], async (reqs) => {
    await drain(orProvider.stream({
      messages: [{ role: 'user', content: 'test message' }],
      sessionId: 'c-muvnqsn5-9x30',
    }));
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].body.session_id, 'c-muvnqsn5-9x30');
    assert.deepEqual(reqs[0].body.cache_control, { type: 'ephemeral' });
    // The body is enough: no header carries it as well.
    assert.equal(reqs[0].headers['x-session-id'], undefined);
  });

  // Renewed (D501): the id Renew gave the conversation, in its place.
  assert.equal(orProvider.isOpenRouter, true);
  await withFetchReq([() => sse([delta({ content: 'hello' }), delta({}, 'stop')])], async (reqs) => {
    await drain(orProvider.stream({
      messages: [{ role: 'user', content: 'test message' }],
      sessionId: 'c-muvnqsn5-9x30',
      routerSessionId: '0b8f6d1e-2c3a-4f5b-9d6e-7a8b9c0d1e2f',
    }));
    assert.equal(reqs[0].body.session_id, '0b8f6d1e-2c3a-4f5b-9d6e-7a8b9c0d1e2f');
  });

  // When sessionId is missing, session_id and cache_control are omitted
  await withFetchReq([() => sse([delta({ content: 'hello' }), delta({}, 'stop')])], async (reqs) => {
    await drain(orProvider.stream({
      messages: [{ role: 'user', content: 'test message' }],
    }));
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].body.session_id, undefined);
    assert.equal(reqs[0].body.cache_control, undefined);
    assert.equal(reqs[0].headers['x-session-id'], undefined);
  });
});

test('Non-OpenRouter provider does not send session_id or cache_control', async () => {
  const customProvider = createOpenAICompatProvider({
    name: 'custom',
    apiKey: 'k',
    config: {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
    },
  });

  await withFetchReq([() => sse([delta({ content: 'hello' }), delta({}, 'stop')])], async (reqs) => {
    await drain(customProvider.stream({
      messages: [{ role: 'user', content: 'test' }],
      sessionId: 'c-muvnqsn5-9x30',
    }));
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].body.session_id, undefined);
    assert.equal(reqs[0].body.cache_control, undefined);
    assert.equal(reqs[0].headers['x-session-id'], undefined);
  });
});

test('cached tokens from prompt_tokens_details are normalized and tracked across rounds', async () => {
  const p = provider([{ id: 'm', tools: true }]);
  const chunksRound1 = [
    delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_powershell', arguments: '{"command":"ls"}' } }] }),
    delta({}, 'tool_calls'),
    { usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 200 } } },
  ];
  const chunksRound2 = [
    delta({ content: 'Done' }),
    delta({}, 'stop'),
    { usage: { prompt_tokens: 1200, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 950 } } },
  ];

  await withFetch([() => sse(chunksRound1), () => sse(chunksRound2)], async () => {
    const events = await drain(p.stream({
      messages: [{ role: 'user', content: 'run it' }],
      tools: [{ name: 'run_powershell', description: 'run', input_schema: { type: 'object' } }],
      executeTool: async () => ({ content: 'output' }),
    }));
    const done = events.at(-1);
    assert.equal(done.type, 'done');
    // Last request occupancy
    assert.equal(done.usage.prompt_tokens, 1200);
    assert.equal(done.usage.cache_read_input_tokens, 950);
    // Preserves original prompt_tokens_details
    assert.equal(done.usage.prompt_tokens_details.cached_tokens, 950);
    // Cumulative across all requests
    assert.equal(done.usage.turnPrompt, 2200);
    assert.equal(done.usage.turnCompletion, 80);
    assert.equal(done.usage.turnCalls, 2);
    assert.equal(done.usage.turnCached, 1750, '800 + 950 cached tokens banked');
    assert.equal(done.usage.turnCacheWrite, 200, '200 cache write tokens banked');
  });
});

test("a caller's cache_control on a text content block survives asContent", async () => {
  const p = provider([{ id: 'm', images: true }]);
  await withFetch([() => sse([delta({ content: 'hi' }), delta({}, 'stop')])], async (sent) => {
    await drain(p.stream({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'cached prefix', cache_control: { type: 'ephemeral' } },
            { type: 'text', text: 'turn query' },
          ],
        },
      ],
    }));
    assert.equal(sent.length, 1);
    const content = sent[0].messages[0].content;
    assert.equal(content[0].text, 'cached prefix');
    assert.deepEqual(content[0].cache_control, { type: 'ephemeral' });
    assert.equal(content[1].text, 'turn query');
    assert.equal(content[1].cache_control, undefined);
  });
});
