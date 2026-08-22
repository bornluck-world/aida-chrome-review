import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { createLocalProvider } from '../src/providers/local.js';
import { startTestAgent } from './helpers.js';

/**
 * Overview says it shows "the body that goes out" and showed no parameter of
 * it: no `max_tokens`, no reasoning effort, no thinking toggle.
 *
 * It could not have shown them honestly either — every value was resolved
 * inside the request literal in `stream`, so a pane would have had to restate
 * the expressions. `describe()` is the seam that makes one resolution serve
 * both, and the assertions below compare it against a **recorded request**
 * rather than against a restatement of the expression, or the test would be the
 * bug it is meant to catch ([D139](../../SUMMARIZE.md#d139)).
 */

function sse(chunks) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const delta = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });

/** Swap global fetch and keep what was sent. */
async function recordRequest(provider, options = {}) {
  const real = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return sse([delta({ content: 'ok' }), delta({}, 'stop')]);
  };
  try {
    for await (const _event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], ...options })) {
      // drained for its side effect: the request
    }
  } finally {
    globalThis.fetch = real;
  }
  return sent;
}

test('the parameters shown are the parameters sent', async () => {
  const provider = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'm',
      models: [{ id: 'm', maxOutputTokens: 65_500, efforts: ['low', 'high'], thinkingToggle: true }],
      efforts: { m: 'high' },
      enableThinking: true,
    },
  });

  const described = provider.describe();
  const sent = await recordRequest(provider);

  assert.equal(described.maxOutputTokens, sent.max_tokens, 'the output cap is one number, not two');
  assert.equal(described.maxOutputTokens, 65_500, "and it is the model's own cap, not a flat default");
  assert.equal(described.model, sent.model);
  assert.equal(described.stream, sent.stream);
  assert.equal(described.effort, sent.reasoning.effort);
  assert.equal(described.thinking, sent.chat_template_kwargs.enable_thinking);
});

test('an effort the model does not offer is not shown, because it is not sent', () => {
  // Six rungs on one model, three on another: a setting left over from the
  // first is dropped on the way to the second. Reporting the stored value
  // would say the request carries something it does not — which is exactly the
  // divergence D77 records, in the direction where the request is right.
  const provider = createOpenAICompatProvider({
    name: 'test',
    apiKey: 'k',
    config: {
      baseUrl: 'https://example.test/v1',
      model: 'm',
      models: [{ id: 'm', efforts: ['low', 'high'] }],
      efforts: { m: 'xhigh' },
    },
  });

  assert.equal(provider.describe().effort, null, 'none sent, and none claimed');
  assert.equal(provider.describe({ effort: 'low' }).effort, 'low', 'an override the model offers is');
});

test('describing a local model does not load it', async () => {
  // A pane that opened a 700MB model onto the GPU because somebody looked at
  // Overview would be a preview with a side effect, which is the one thing a
  // preview cannot have.
  const provider = createLocalProvider({ name: 'local', config: { catalog: 'qwen3.5-0.8b' } });
  const before = provider.state;

  const described = provider.describe();
  assert.equal(provider.state, before, 'nothing was loaded to answer the question');
  assert.equal(described.model, provider.model);
  assert.ok(Number.isFinite(described.maxOutputTokens));
  // The window AIDA opens, not the number on the model card — they are far
  // apart, and only one of them is what this turn gets.
  assert.equal(described.contextSize, provider.contextSize);
  assert.notEqual(described.contextSize, provider.meta?.contextTokens ?? null);

  const local = readFileSync(new URL('../src/providers/local.js', import.meta.url), 'utf8');
  const fn = local.slice(local.indexOf('function describe('));
  assert.ok(!/ensureLoaded/.test(fn.slice(0, fn.indexOf('\n  }'))), 'and it cannot start doing so');
});

test('the Anthropic request is built from the same resolution it reports', () => {
  // No fake client stands in for the vendor SDK here, so this is the weaker
  // check: that the request literal reads its two values off `describe` rather
  // than resolving them a second time beside it. A second `?? config.maxTokens
  // ?? DEFAULT` in the literal is the exact shape of drift this seam exists to
  // remove.
  const source = readFileSync(new URL('../src/providers/anthropic.js', import.meta.url), 'utf8');
  const from = source.indexOf('async function* stream(');
  const literal = source.slice(from, source.indexOf('for await', from));
  assert.match(literal, /const params = describe\(\{ maxTokens, effort \}\);/);
  assert.match(literal, /max_tokens: params\.maxOutputTokens/);
  assert.match(literal, /output_config: \{ effort: params\.effort \}/);
  assert.ok(!/DEFAULT_MAX_TOKENS|DEFAULT_EFFORT/.test(literal), 'nothing is resolved twice');
});

test('the preview carries them, and says so when a provider will not', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const withProvider = (provider) => {
    agent.ctx.providers = {
      size: 1,
      default: provider,
      resolve: () => provider,
      list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
    };
  };
  const preview = async () => {
    const res = await agent.fetch('/chat/preview', {
      method: 'POST',
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stub' }),
    });
    return res.json();
  };

  withProvider({
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    supportsTools: true,
    describe: () => ({ model: 'stub-1', maxOutputTokens: 4_096, stream: true, effort: 'low', thinking: null }),
    async *stream() {},
  });
  const shown = await preview();
  assert.equal(shown.parameters.maxOutputTokens, 4_096);
  assert.equal(shown.parameters.effort, 'low');
  // The count belongs to the composition rather than to the adapter: it is what
  // this turn was narrowed to, after every rule that narrows it.
  assert.equal(shown.parameters.tools, shown.tools.length);

  // An adapter that does not answer gets null, and the panel says so rather
  // than drawing an empty block — an unreported parameter must not read as an
  // absent one.
  withProvider({ name: 'stub', type: 'stub', model: 'stub-1', async *stream() {} });
  assert.equal((await preview()).parameters, null);

  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /This provider does not report what it sends\./);
  // Above the body and outside the count: these are fields on the request, not
  // text inside it, and adding them to the character total would overstate what
  // the conversation spends.
  const render = panelJs.slice(panelJs.indexOf('function renderSentBody()'));
  const body = render.slice(0, render.indexOf('\n}\n'));
  assert.match(body, /sentSource = head \+ \(body/);
  assert.match(body, /blocks\.reduce\(\(n, \[, text\]\) => n \+ text\.length, 0\)/);
  // And the rendered view is composed from the same parts rather than parsed
  // back out of the string above: a message that quotes a `── label ──` rule
  // would split into blocks that were never sent.
  assert.match(body, /sentBlocks = \[/);
  assert.match(body, /\.\.\.blocks\.map\(/);
});
