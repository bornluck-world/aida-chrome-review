import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * What a turn cost, and what a text would cost.
 *
 * Two numbers that look alike and are not. `usage` is what the *last* round
 * reported and stands for how full the window is; `spend` is what the whole
 * turn cost and is summed over every round of it. The second could not be
 * derived from the first from outside, which is the reason it exists: `done`
 * is withheld on every round that made a tool call, so a five-round turn
 * reported one round and the client had no way of knowing.
 */

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

/** A provider whose script changes per call, so a tool loop can actually end. */
function roundsProvider(scripts, { name = 'stub', type = 'stub' } = {}) {
  let call = 0;
  return {
    name,
    type,
    model: 'stub-1',
    supportsTools: true,
    async *stream() {
      const script = scripts[Math.min(call, scripts.length - 1)];
      call += 1;
      for (const event of script) yield event;
    },
    async test() { return { ok: true }; },
    get calls() { return call; },
  };
}

async function collect(agent, body) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()));
      }
    }
  }
  return events;
}

const post = (agent, path, body) => agent.fetch(path, {
  method: 'POST',
  headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('a turn reports what all of its rounds cost, not what its last one did', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // An unknown tool name loops the route without needing a shell or an
  // approval - the round ends with `Unknown tool`, which is a result like any
  // other and sends the conversation back for another go.
  withProvider(agent, roundsProvider([
    [
      { type: 'tool_use', id: 't1', name: 'not_a_tool', input: {} },
      { type: 'done', stopReason: 'tool_use', usage: { prompt_tokens: 100, completion_tokens: 10 } },
    ],
    [
      { type: 'text', text: 'done' },
      { type: 'done', stopReason: 'end_turn', usage: { prompt_tokens: 150, completion_tokens: 20 } },
    ],
  ]));

  const events = await collect(agent, { messages: [{ role: 'user', content: 'go' }] });

  // Exactly one `done` reaches the client: the first round's is withheld so the
  // turn is not marked complete halfway through.
  const dones = events.filter((e) => e.type === 'done');
  assert.equal(dones.length, 1, 'one done for one turn, however many rounds');

  // `usage` is the last round's, unchanged - it is the occupancy reading, and
  // the last round's prompt is the fullest the window got.
  assert.equal(dones[0].usage.prompt_tokens, 150);

  // `spend` is both rounds. Without this the first round - a hundred and ten
  // tokens that were charged for - was reported by nobody.
  // And each call on its own, for Overview (D461); this provider says nothing
  // about its cache, so neither does a call.
  assert.deepEqual(dones[0].spend, {
    in: 250, out: 30, moved: 0, rounds: 2,
    calls: [{ in: 100, out: 10 }, { in: 150, out: 20 }],
  });
});

test('a local runtime is counted by how far its sequence moved', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // No prompt or completion count exists here and none can be invented. What
  // the runtime does report is where the sequence stands, and for a persistent
  // session the distance it moved is exactly what the turn added: nothing
  // already in the sequence is processed twice.
  withProvider(agent, roundsProvider([[
    { type: 'text', text: 'hello' },
    { type: 'done', stopReason: 'end_turn', usage: { contextUsed: 412, contextSize: 4096, turnTokens: 137 } },
  ]], { type: 'local' }));

  const events = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });
  const done = events.filter((e) => e.type === 'done').at(-1);

  assert.deepEqual(done.spend, { in: 0, out: 0, moved: 137, rounds: 1 });
  // And the occupancy reading is untouched by any of it.
  assert.equal(done.usage.contextUsed, 412);
});

test('a provider that reports nothing gets no spend field, rather than a zero', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, roundsProvider([[
    { type: 'text', text: 'hello' },
    { type: 'done', stopReason: 'end_turn', usage: null },
  ]]));

  const events = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });
  const done = events.filter((e) => e.type === 'done').at(-1);
  // Zero is a measurement and nobody took it. A conversation on this provider
  // shows no total at all, which is the true answer.
  assert.equal(done.spend, undefined);
});

test('a text is counted only where there is a tokenizer to ask', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // A local model tokenizes with the vocabulary the turn will use, so the
  // number is exact rather than estimated.
  const counter = roundsProvider([[]], { type: 'local' });
  counter.count = (text) => text.length; // stands in for the real tokenizer
  withProvider(agent, counter);

  const ok = await (await post(agent, '/chat/count', { text: 'four' })).json();
  assert.equal(ok.tokens, 4);
  assert.equal(ok.why, null);

  // A model that is not resident answers null. Counting must never load one -
  // a number above the composer is not worth 700MB onto a GPU.
  counter.count = () => null;
  const cold = await (await post(agent, '/chat/count', { text: 'four' })).json();
  assert.equal(cold.tokens, null);
  assert.equal(cold.why, 'model_not_loaded');
});

test('a provider with no tokenizer says so, and does not guess', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // The OpenAI dialect has no counting endpoint at all. An estimate returned
  // from a route called `count` would be a guess wearing a measurement's name,
  // and on screen the two are indistinguishable.
  withProvider(agent, roundsProvider([[]], { type: 'openai-compat' }));

  const body = await (await post(agent, '/chat/count', { text: 'anything at all' })).json();
  assert.equal(body.tokens, null);
  assert.equal(body.why, 'provider_cannot_count');
});

test('count refuses what it cannot measure', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, roundsProvider([[]]));

  const missing = await post(agent, '/chat/count', {});
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).detail, /text must be a string/);

  // Tokenizing is synchronous, which is the argument for a bound rather than
  // against one: unbounded, this route blocks the event loop for as long as a
  // caller cares to make it - and it is called on a debounce while typing.
  const huge = await post(agent, '/chat/count', { text: 'x'.repeat(4_000_001) });
  assert.equal(huge.status, 400);
  assert.match((await huge.json()).detail, /at most/);
});
