import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { estimateTokens } from '../src/providers/tokenizer.js';
import { fitForModel, nextPromptTokens } from '../src/routes/chat.js';

/**
 * Compacted first when a conversation no longer fits the model it goes to
 * (D467): moved from a 1M-window model to a 200k or 500k one, it is compacted
 * in as many parts as that model needs, the parts announced as they go, and
 * only then sent.
 */

/** A model with a stated window that summarises each part it is given and counts them. */
function summariser(name, window, { maxOutputTokens = 2_000 } = {}) {
  const seen = { parts: 0, longest: 0 };
  return {
    seen,
    name,
    type: 'stub',
    model: `${name}-1`,
    models: [{ id: `${name}-1`, contextTokens: window, maxOutputTokens }],
    contextTokens: window,
    supportsTools: true,
    async *stream({ messages }) {
      seen.parts += 1;
      const text = JSON.stringify(messages);
      // In tokens as the estimate counts them: parts are filled to the window now (D558).
      seen.longest = Math.max(seen.longest, estimateTokens(text));
      yield { type: 'text', text: `Summary of part ${seen.parts}.` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, providers) {
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve: (name) => {
      const p = byName.get(name ?? providers[0].name);
      if (!p) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return p;
    },
    list: () => providers.map((p) => ({ name: p.name, type: p.type, model: p.model, ok: true })),
  };
}

/** A conversation of `turns` exchanges, each reply `chars` long: about chars / 4 tokens a reply. */
function bigConversation(agent, { turns, chars, provider }) {
  const s = agent.ctx.sessions.create({ title: 'Long one' });
  const messages = [];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i}`, at: 1_000 + i * 2 });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: `${'word '.repeat(chars / 5)}`, at: 1_001 + i * 2 });
  }
  agent.ctx.sessions.update(s.id, { provider, model: `${provider}-1`, messages });
  return agent.ctx.sessions.get(s.id);
}

test('moved onto a 50k-window model, a ~150k conversation is compacted in parts, announced, and then fits', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const small = summariser('small', 50_000);
  use(agent, [small]);
  const told = [];
  agent.ctx.live = { ...(agent.ctx.live ?? {}), announceCompacting: (id, on, progress) => told.push({ on, ...(progress ?? {}) }), announceActivity: () => {} };
  const before = bigConversation(agent, { turns: 30, chars: 20_000, provider: 'small' });
  assert.ok(nextPromptTokens(agent.ctx, before) > 100_000, 'about 150k tokens before');

  const after = await fitForModel(agent.ctx, before, small, 'small-1');
  assert.ok(small.seen.parts > 2, `in parts: ${small.seen.parts}`);
  assert.ok(small.seen.longest < 50_000, `each part fits the window: ${small.seen.longest}`);
  // Each part said, in order, while it ran.
  const parts = told.filter((x) => x.on && x.part);
  assert.deepEqual(parts.map((x) => x.part), parts.map((_, i) => i + 1));
  assert.equal(parts.at(-1).part, parts.at(-1).parts);
  // The conversation now fits, on its summary.
  assert.match(after.shortMemory ?? '', /Summary of part/);
  assert.ok(nextPromptTokens(agent.ctx, after) < 50_000 * 0.7);
});

test('1M to 500k: only past the line of the new window, and not on a model whose window nobody stated', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const half = summariser('half', 500_000, { maxOutputTokens: 8_000 });
  const unstated = { ...summariser('quiet', 1), models: [{ id: 'quiet-1' }], contextTokens: undefined };
  use(agent, [half, unstated]);
  // ~100k tokens: well inside 500k, nothing done.
  const fits = bigConversation(agent, { turns: 20, chars: 20_000, provider: 'half' });
  assert.equal(await fitForModel(agent.ctx, fits, half, 'half-1'), fits);
  assert.equal(half.seen.parts, 0);
  // ~480k tokens: past 70% of 500k, compacted.
  const over = bigConversation(agent, { turns: 120, chars: 20_000, provider: 'half' });
  assert.ok(nextPromptTokens(agent.ctx, over) > 350_000);
  const after = await fitForModel(agent.ctx, over, half, 'half-1');
  assert.ok(half.seen.parts >= 1);
  assert.ok(nextPromptTokens(agent.ctx, after) < 500_000 * 0.7);
  // A window nobody stated is not guessed at.
  const unknown = bigConversation(agent, { turns: 80, chars: 20_000, provider: 'quiet' });
  assert.equal(await fitForModel(agent.ctx, unknown, unstated, 'quiet-1'), unknown);
});

test('the turns no panel drives fit first, a fallback too small is not moved to, and the cap is a guard', async () => {
  const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
  assert.match(src('chat/scheduler.js'), /await ctx\.fitForModel\?\.\(session, provider, model, \{ held: true \}\)/, 'under the hold its fire took (D490)');
  assert.match(src('chat/agent-queue.js'), /ctx\.fitForModel \? ctx\.fitForModel\(session, provider, model, \{ held: true, report: true \}\) : null/, 'and what the queue sends (D490), told whether it fits (D591)');
  assert.match(src('chat/delegate.js'), /await ctx\.fitForModel\?\.\(child, provider, model\)/);
  assert.match(src('routes/api.js'), /await ctx\.fitForModel\?\.\(session, provider, model\)/);
  assert.match(src('server.js'), /ctx\.fitForModel = \(session, provider, model, options\) => fitForModel\(ctx, session, provider, model, options\);/);
  assert.match(src('routes/chat.js'), /log\.warn\('fallback_too_small'/);
  const { SUMMARY_PARTS_MAX } = await import('../src/chat/compact-split.js');
  assert.ok(SUMMARY_PARTS_MAX >= 1_000, 'a million tokens onto a 32k model still finishes');
});

test('the panel compacts before Send when the next request would not fit, says how, and keeps the message when it cannot', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /const fit = needsFit\(\);\n\s+if \(fit\) \{/);
  assert.match(panelJs, /if \(await queueMessage\(text, \{ quiet: true \}\)\) \{/, 'to the agent\'s queue (D490), attachments by path too (D528)');
  assert.match(panelJs, /const fitted = await compactUnderLock\(\{ fit \}\);/);
  assert.match(panelJs, /Not sent: the conversation is too big for/);
  assert.match(panelJs, /return used > size \* AUTO_COMPACT_AT \? \{ model, size, used \} : null;/);
  assert.match(panelJs, /const part = at \? ` · part \$\{at\.part\}\/\$\{at\.parts\}` : '';/, 'the button says which part');
  assert.match(panelJs, /to fit \$\{fit\.model \?\? 'this model'\}'s \$\{fit\.size\.toLocaleString\(\)\}-token window before sending/);
  const ws = readFileSync(new URL('../src/ws/server.js', import.meta.url), 'utf8');
  assert.match(ws, /announceCompacting\(sessionId, compacting, progress = null\)/);
});
