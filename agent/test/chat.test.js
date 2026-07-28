import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/** Drive /chat and collect the normalized event stream. */
async function collect(agent, body, init = {}) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  });
  if (!res.ok) return { status: res.status, body: await res.json(), events: [] };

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
  return { status: res.status, events };
}

/** A provider that yields scripted events — keeps tests off the network. */
function stubProvider(script, { onAbort } = {}) {
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream({ signal }) {
      for (const event of script) {
        if (signal?.aborted) {
          onAbort?.();
          return;
        }
        if (event instanceof Error) throw event;
        yield event;
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    async test() {
      return { ok: true };
    },
  };
}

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

test('streams text deltas then done', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'thinking', text: 'considering' },
    { type: 'text', text: 'Hello' },
    { type: 'text', text: ' world' },
    { type: 'done', stopReason: 'end_turn', usage: { output_tokens: 2 } },
  ]));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });

  assert.deepEqual(events.map((e) => e.type), ['thinking', 'text', 'text', 'done']);
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello world');
  assert.equal(events.at(-1).stopReason, 'end_turn');
});

test('a provider failure arrives as an error event, not a dropped stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'text', text: 'partial' },
    new ProviderError('rate_limited', 'Rate limited.', { retryable: true }),
  ]));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });
  const error = events.at(-1);

  assert.equal(error.type, 'error');
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.retryable, true, 'clients need to know whether retrying could help');
});

test('client disconnect aborts the provider stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let aborted = false;
  const script = Array.from({ length: 100 }, (_, i) => ({ type: 'text', text: `${i} ` }));
  withProvider(agent, stubProvider(script, { onAbort: () => { aborted = true; } }));

  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });

  const reader = res.body.getReader();
  await reader.read();
  controller.abort();

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(aborted, true, 'a closed client must stop the upstream stream, not keep billing');
});

test('chat requires a token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(res.status, 401);
});

test('malformed conversations are rejected before reaching a provider', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([{ type: 'done', stopReason: 'end_turn' }]));

  const cases = [
    [{}, 'no messages'],
    [{ messages: [] }, 'empty messages'],
    [{ messages: [{ role: 'system', content: 'x' }] }, 'bad role'],
    [{ messages: [{ role: 'user', content: '' }] }, 'empty content'],
    [{ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }, 'last turn not user'],
  ];

  for (const [body, label] of cases) {
    const { status } = await collect(agent, body);
    assert.equal(status, 400, `expected 400 for ${label}`);
  }
});

test('an unknown provider name is a 400, not a stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([{ type: 'done', stopReason: 'end_turn' }]));

  const { status, body } = await collect(agent, {
    provider: 'nope',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(status, 400);
  assert.equal(body.error, 'unknown_provider');
});
