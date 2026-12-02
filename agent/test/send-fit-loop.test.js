import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { callOf, windowOfCall, CALL_FIELDS } from '../src/chat/spend.js';
import { nextPromptTokens, fitForModel } from '../src/routes/chat.js';

/**
 * D529: a conversation is compacted before Send only past 70% of its
 * window. A turn on Codex, an endpoint or `agy` runs its own tool loop and is
 * kept as one entry whose `in` is every call's prompt added up; read as the
 * size of one request, a parent's six-call turn at 30k each was 180k, past
 * 70% of 200k, and compacted it at 15%.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is in panel.js`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
};
const callWindow = new Function(`${lift('callWindow')}\nreturn callWindow;`)();

/** Six calls of 30k, the last 31k: what Codex, an endpoint and agy report on `done`. */
const SIX = { prompt_tokens: 31_000, completion_tokens: 400, turnPrompt: 181_000, turnCompletion: 2_000, turnCalls: 6 };

test('a looped entry keeps its last call\'s prompt; the window is that, not the sum', () => {
  assert.ok(CALL_FIELDS.includes('last'), 'stored and accepted back');
  const looped = callOf(SIX);
  assert.deepEqual(looped, { in: 181_000, out: 2_000, n: 6, last: 31_000 });
  // agy's shape: input_tokens per call is not there, prompt_tokens is the last.
  assert.equal(callOf({ turnCalls: 3, turnPrompt: 90_000, turnCompletion: 30, prompt_tokens: 32_000, completion_tokens: 30 }).last, 32_000);
  assert.equal(callOf({ turnCalls: 1, turnPrompt: 30_000, prompt_tokens: 30_000 }).last, undefined, 'one call: in is already its size');
  assert.equal(callOf({ prompt_tokens: 1000, completion_tokens: 5 }).last, undefined);

  for (const [name, fn] of [['agent', windowOfCall], ['panel', callWindow]]) {
    assert.equal(fn(looped), 31_000, `${name}: the last call`);
    assert.equal(fn({ in: 181_000, out: 2_000, n: 6 }), 0, `${name}: kept before D529, no measurement`);
    assert.equal(fn({ in: 30_000, out: 500 }), 30_500, `${name}: one call as before`);
    assert.equal(fn({ in: 30_000, out: 500, n: 1 }), 30_500, `${name}: n of 1 is one call`);
    assert.equal(fn({ in: 30_000 }), 30_000, `${name}: no reply count`);
    assert.equal(fn(null), 0);
    assert.equal(fn({ out: 3 }), 0);
  }
});

/** A model with a 200k window that writes a summary when asked. */
function summariser() {
  const seen = { parts: 0 };
  return {
    seen,
    name: 'loop',
    type: 'stub',
    model: 'loop-1',
    models: [{ id: 'loop-1', contextTokens: 200_000, maxOutputTokens: 2_000 }],
    contextTokens: 200_000,
    supportsTools: true,
    async *stream() {
      seen.parts += 1;
      yield { type: 'text', text: 'Summary.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', 'no');
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true }],
  };
}

function conversation(agent, call) {
  const s = agent.ctx.sessions.create({ title: 'Parent' });
  agent.ctx.sessions.update(s.id, {
    provider: 'loop',
    model: 'loop-1',
    messages: [
      { id: 'm-u1', role: 'user', content: 'hand it to #a1', at: 1_000 },
      { id: 'm-a1', role: 'assistant', content: 'Done: #a1 wrote it.', at: 1_001, spend: { in: call.in, out: call.out ?? 0, rounds: call.n ?? 1, calls: [call] } },
    ],
  });
  return agent.ctx.sessions.get(s.id);
}

test('before a turn: a six-call turn at 30k each is not compacted on a 200k model; a last call at 150k is', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = summariser();
  use(agent, model);

  const parent = conversation(agent, callOf(SIX));
  assert.equal(nextPromptTokens(agent.ctx, parent) < 140_000, true, `about 31k, not 181k: ${nextPromptTokens(agent.ctx, parent)}`);
  assert.equal(await fitForModel(agent.ctx, parent, model, 'loop-1'), parent, 'left as it is');
  assert.equal(model.seen.parts, 0);

  // Kept before D529: no `last`, and the text decides — a few tokens.
  const old = conversation(agent, { in: 181_000, out: 2_000, n: 6 });
  assert.ok(nextPromptTokens(agent.ctx, old) < 1_000);
  await fitForModel(agent.ctx, old, model, 'loop-1');
  assert.equal(model.seen.parts, 0);

  // Really past 70%: the last call alone was 150k.
  const full = conversation(agent, callOf({ ...SIX, prompt_tokens: 150_000 }));
  assert.equal(nextPromptTokens(agent.ctx, full), 150_000);
  await fitForModel(agent.ctx, full, model, 'loop-1');
  assert.ok(model.seen.parts >= 1, 'compacted');

  // One call of 150k, as before.
  model.seen.parts = 0;
  const single = conversation(agent, { in: 145_000, out: 5_000 });
  assert.equal(nextPromptTokens(agent.ctx, single), 150_000);
  await fitForModel(agent.ctx, single, model, 'loop-1');
  assert.ok(model.seen.parts >= 1);
});

test('the panel\'s Send check reads the last call as the agent does', () => {
  const fit = lift('needsFit');
  assert.match(fit, /const measured = callWindow\(reply\?\.spend\.calls\.at\(-1\)\);/);
  assert.doesNotMatch(fit, /last\.in \+ \(last\.out/);
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /const measured = windowOfCall\(reply\?\.spend\.calls\.at\(-1\)\);/);
});
