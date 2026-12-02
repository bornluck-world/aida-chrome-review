import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { callOf, MAX_CALLS } from '../src/chat/spend.js';

/**
 * Each call's cache, as its provider counted it, kept on the reply and drawn
 * in Overview (D461).
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

test('one call, read off each dialect the adapters report in', () => {
  // Claude: `prompt_tokens` is the whole prompt; a read of 0 is a read.
  assert.deepEqual(
    callOf({ prompt_tokens: 5003, input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5000 } }),
    { in: 5003, read: 0, write: 5000, write1h: 5000, out: 7 },
  );
  // Anthropic's own names only: the whole prompt is the three added up.
  assert.deepEqual(callOf({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 }), { in: 950, read: 900, write: 40, out: 2 });
  // OpenAI-shaped, the cached part inside the prompt.
  assert.deepEqual(callOf({ prompt_tokens: 1000, completion_tokens: 5, cache_read_input_tokens: 800 }), { in: 1000, read: 800, out: 5 });
  // Says nothing about its cache: no read, rather than a read of 0.
  assert.deepEqual(callOf({ prompt_tokens: 1000, completion_tokens: 5 }), { in: 1000, out: 5 });
  // An adapter that ran its own loop: the loop's sums, and how many calls.
  assert.deepEqual(
    callOf({ prompt_tokens: 1100, cache_read_input_tokens: 900, turnPrompt: 2100, turnCompletion: 10, turnCalls: 2, turnCached: 900, turnCacheWrite: 900 }),
    { in: 2100, read: 900, write: 900, out: 10, n: 2, last: 1100 },
  );
  assert.equal(callOf(null), null);
  assert.equal(callOf({ contextUsed: 4 }), null, 'no prompt count, no call');
});

function scripted(rounds) {
  let round = 0;
  return {
    name: 'p',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream() {
      const step = rounds[round];
      round += 1;
      if (step.text) yield { type: 'text', text: step.text };
      for (const [i, call] of (step.calls ?? []).entries()) {
        yield { type: 'tool_use', id: `call-${round}-${i}`, name: call.name, input: call.input };
      }
      yield { type: 'done', stopReason: step.calls?.length ? 'tool_use' : 'end_turn', usage: step.usage };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, provider) {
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

test('a turn keeps each call it made, rounds and all, on the reply', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  use(agent, scripted([
    {
      text: 'Looking.',
      calls: [{ name: 'run_shell', input: { command: 'dir', purpose: 'look' } }],
      usage: { prompt_tokens: 5003, input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000 },
    },
    { text: 'Done.', usage: { prompt_tokens: 5110, input_tokens: 2, output_tokens: 9, cache_read_input_tokens: 5000, cache_creation_input_tokens: 108 } },
  ]));
  const s = agent.ctx.sessions.create({ title: 'Cache' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId: s.id, messageId: 'm-reply', question: { id: 'm-ask', content: 'look' }, messages: [{ role: 'user', content: 'look' }] }),
  });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
  const done = events.find((e) => e.type === 'done');
  assert.deepEqual(done.spend.calls, [
    { in: 5003, read: 0, write: 5000, out: 20 },
    { in: 5110, read: 5000, write: 108, out: 9 },
  ]);
  assert.equal(done.spend.in, 10_113, 'the totals are as they were');
  const reply = agent.ctx.sessions.get(s.id).messages.find((m) => m.role === 'assistant');
  assert.deepEqual(reply.spend.calls, done.spend.calls, 'stored with the reply');
});

test('the store takes calls of counts, and nothing else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth(agent), body: '{}' })).json();
  const patch = async (spend) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [{ id: 'm-1', role: 'assistant', content: 'x', spend }] }),
  })).status;
  assert.equal(await patch({ in: 10, out: 1, calls: [{ in: 10, read: 0, write: 8, write1h: 8, out: 1, n: 2 }] }), 200);
  assert.equal(await patch({ in: 10, calls: [{ in: 10, secret: 'x' }] }), 400, 'a field AIDA does not keep');
  assert.equal(await patch({ in: 10, calls: [{ in: -1 }] }), 400);
  assert.equal(await patch({ in: 10, calls: 'all' }), 400);
  assert.equal(await patch({ in: 10, calls: Array.from({ length: MAX_CALLS + 1 }, () => ({ in: 1 })) }), 400);
});

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function lastCacheLines() {
  const from = panelJs.indexOf('function lastCacheLines(');
  assert.ok(from > 0);
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  return new Function('messages', `${body}\nreturn lastCacheLines;`)([]);
}

test('Overview draws the last reply’s calls, and says a miss plainly', () => {
  const lines = lastCacheLines();
  assert.equal(lines([{ role: 'user', content: 'hi' }]), null, 'nothing before a reply');
  assert.equal(lines([{ role: 'assistant', content: 'x', spend: { in: 5, out: 1 } }]), 'Not reported for the last reply.');
  const drawn = lines([
    { role: 'assistant', content: 'older', spend: { in: 1, calls: [{ in: 1, read: 1 }] } },
    { role: 'assistant', content: 'x', spend: { in: 10_113, rounds: 2, calls: [{ in: 5003, read: 0, write: 5000, write1h: 5000, out: 20 }, { in: 5110, read: 5000, write: 108, out: 9 }] } },
    { role: 'assistant', content: 'ping', aside: 'ping', spend: { in: 3, calls: [{ in: 3 }] } },
  ]);
  assert.equal(drawn, [
    'call 1: read 0 · wrote 5,000 (1h) · uncached 3 · out 20 · 0% from cache',
    'call 2: read 5,000 · wrote 108 · uncached 2 · out 9 · 98% from cache',
    'all 2: read 5,000 · wrote 5,108 (5,000 for 1h) · uncached 5 · out 29 · 49% from cache',
  ].join('\n'));
  assert.equal(
    lines([{ role: 'assistant', content: 'x', spend: { rounds: 3, calls: [{ in: 40, out: 2 }] } }]),
    'call 1: in 40 · cache not reported · out 2\n2 later calls not kept',
  );
  assert.match(panelJs, /── last reply · cache ──/);
  assert.match(panelJs, /\['last reply · cache', cached, true\]/, 'and in the rendered view');
});
