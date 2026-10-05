import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub } from '../src/subs/store.js';
import { emailFingerprint } from '../src/subs/claude/auth.js';
import { createClaudeSubProvider, thinksAdaptively } from '../src/providers/claude.js';

/**
 * Two dialects of the same request, and a model speaks exactly one of them.
 *
 * Older families take a fixed budget — `thinking: { type: 'enabled',
 * budget_tokens }`. Opus 4.7 and later, the 5 family and Fable take adaptive
 * thinking, where the model decides how long to reason and
 * `output_config.effort` is the only dial.
 *
 * **The wrong dialect is not an error, which is why this went unnoticed.** A
 * fixed budget on an adaptive-only model is accepted and answered with a
 * thinking block carrying a signature and no text — indistinguishable, from
 * the panel, from a model that did not reason at all. Opus 5 was thinking on
 * every turn and the panel had nothing to show for it.
 */

function signedIn(t, models) {
  const home = mkdtempSync(join(tmpdir(), 'aida-thinking-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveSub('claude', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    expiresAt: Date.now() + 3_600_000,
    email: 'fixture@example.test',
    // Fresh, so `accessToken` does not fire a profile fetch that would eat the
    // scripted response — the trap `signedInClaude` records next door.
    emailFrom: emailFingerprint('r-fixture'),
    models,
  }, { home });
  return home;
}

/** One turn, with whatever the model is scripted to say, and the body it was asked with. */
async function turn(provider, request, frames = ['data: {"type":"message_stop"}']) {
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(`${frames.join('\n\n')}\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const events = [];
  try {
    for await (const event of provider.stream(request)) events.push(event);
  } finally {
    globalThis.fetch = original;
  }
  return { body: sent[0], events };
}

const SIGNED_AND_EMPTY = [
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"CAIS-SIG"}}',
  'data: {"type":"content_block_stop","index":0}',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
  'data: {"type":"message_stop"}',
];

test('the dialect is decided by the model, and the boundary is a version rather than a list', () => {
  for (const id of ['claude-opus-5', 'claude-5-opus', 'claude-sonnet-5', 'claude-fable-5-1', 'claude-fable-5']) {
    assert.equal(thinksAdaptively(id), true, `${id} reasons adaptively`);
  }
  // 4.7 and later, including a point release nobody here has heard of — which
  // is the whole reason this is arithmetic and not a list of ids.
  assert.equal(thinksAdaptively('claude-opus-4-7'), true);
  assert.equal(thinksAdaptively('claude-opus-4-8'), true);
  assert.equal(thinksAdaptively('claude-opus-4-9'), true);
  // 4.6 and earlier take a budget, and `claude-4-5-haiku` is not a 5 model
  // however much its name looks like one.
  for (const id of ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-5-20251101', 'claude-haiku-4-5-20251001', 'claude-4-5-haiku']) {
    assert.equal(thinksAdaptively(id), false, `${id} takes a budget`);
  }
  assert.equal(thinksAdaptively(null), false, 'and nothing is not a model');
});

test('an adaptive model is asked in its own dialect, and asked to say it out loud', async (t) => {
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { body } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }], effort: 'high' });

  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' });
  // `summarized` is what makes the reasoning arrive as words. Without it the
  // blocks come back signed and empty, which is the bug this is about.
  assert.deepEqual(body.output_config, { effort: 'high' });
  assert.equal(body.thinking.budget_tokens, undefined, 'a fixed budget is refused on this family');
  assert.equal(body.temperature, undefined, 'and no temperature beside thinking, which is a 400');
});

test('a budget model is still asked in the dialect it speaks', async (t) => {
  const home = signedIn(t, ['claude-sonnet-4-6']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { body } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }], effort: 'medium' });

  assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal(body.output_config, undefined, 'which has no effort dial');
});

test('a stated budget still beats the rung, where the wire takes a number', async (t) => {
  const home = signedIn(t, ['claude-sonnet-4-6']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { body } = await turn(provider, {
    messages: [{ role: 'user', content: 'hi' }], effort: 'low', thinkingBudget: 32_000,
  });
  assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 32_000 });
  // And the reply ceiling is lifted clear of it, or the budget eats the answer.
  assert.ok(body.max_tokens > 32_000);
});

test("'none' on an adaptive model reasons quietly rather than pretending not to", async (t) => {
  /*
   * There is no way to turn adaptive thinking off, so `none` cannot mean what
   * it means on a budget model. It means the rung it has always meant on
   * screen: do not show me the working. The model still reasons — it is going
   * to regardless — and nothing is streamed for the panel to draw a box round.
   */
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { body } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }], effort: 'none' });

  assert.deepEqual(body.thinking, { type: 'adaptive' }, 'no display, so no summary is streamed');
  assert.deepEqual(body.output_config, { effort: 'low' });
});

test("'none' on a budget model sends no thinking at all, as it always has", async (t) => {
  const home = signedIn(t, ['claude-sonnet-4-6']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { body } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }], effort: 'none' });

  assert.equal(body.thinking, undefined);
  assert.equal(body.temperature, undefined, 'unchanged: it was never sent unless a caller asked');
});

test('a signed, empty block is reported as reasoning nobody was shown', async (t) => {
  // The symptom, and the one case where silence has to be explained: from the
  // panel, a model that thought and would not say and a model that did not
  // think are the same thing.
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { events } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }] }, SIGNED_AND_EMPTY);

  const thoughts = events.filter((e) => e.type === 'thinking');
  assert.equal(thoughts.length, 1);
  assert.equal(thoughts[0].text, '', 'not a word of the model, because there was not one');
  assert.match(thoughts[0].stated, /Reasoned/);

  // And the block itself still rides back verbatim: the signature is what the
  // next round of a tool loop has to echo, and it is not this remark's to drop.
  const done = events.find((e) => e.type === 'done');
  assert.equal(done.content.find((b) => b.type === 'thinking').signature, 'CAIS-SIG');
});

test('a model that says its reasoning is not also reported as silent', async (t) => {
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { events } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }] }, [
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Weighing it up."}}',
    'data: {"type":"content_block_stop","index":0}',
    'data: {"type":"message_stop"}',
  ]);

  const thoughts = events.filter((e) => e.type === 'thinking');
  assert.deepEqual(thoughts.map((e) => e.text), ['Weighing it up.']);
  assert.ok(thoughts.every((e) => e.stated === undefined));
});

test('two silent blocks in one turn are remarked on once', async (t) => {
  // A turn that reasons three times and shows none of it would otherwise
  // write the same line three times in the same box.
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { events } = await turn(provider, { messages: [{ role: 'user', content: 'hi' }] }, [
    ...SIGNED_AND_EMPTY.slice(0, 3),
    'data: {"type":"content_block_start","index":1,"content_block":{"type":"thinking","thinking":"","signature":"CAIS-2"}}',
    'data: {"type":"content_block_stop","index":1}',
    'data: {"type":"message_stop"}',
  ]);
  assert.equal(events.filter((e) => e.type === 'thinking').length, 1);
});

test("on the quiet rung, an empty block is the arrangement and is not remarked on", async (t) => {
  // `none` asks for no display, so every block comes back empty by design. A
  // remark here would put a Thinking box on screen on exactly the rung that
  // exists to have none.
  const home = signedIn(t, ['claude-opus-5']);
  const provider = createClaudeSubProvider({ config: { home } });
  const { events } = await turn(
    provider,
    { messages: [{ role: 'user', content: 'hi' }], effort: 'none' },
    SIGNED_AND_EMPTY,
  );
  assert.equal(events.filter((e) => e.type === 'thinking').length, 0);
});

test('the panel writes the remark beside the reasoning, never into it', () => {
  /*
   * `continueTurn` banks `think.body.textContent` as the round's reasoning and
   * that is what reaches the record. A remark written into that body would be
   * saved, reread, and shown on every later open as something the model said —
   * the panel quoting itself back as the model.
   */
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const from = panelJs.indexOf("      case 'thinking':");
  assert.ok(from > 0, 'the thinking case moved');
  const body = panelJs.slice(from, panelJs.indexOf('\n        break;', from));

  assert.match(body, /if \(event\.stated\) \{/);
  assert.match(body, /think\.details\.append\(note\)/, 'beside the body, not inside it');
  assert.doesNotMatch(body, /think\.body\.append\(note\)/);
  // And a model that speaks after all takes the remark back down.
  assert.match(body, /think\.details\.querySelector\('\.thinking-note'\)\?\.remove\(\)/);
});

test('Overview reads the dialect the request is actually built in', async (t) => {
  // It said `adaptive` for every model on every rung — a claim about the
  // family rather than a reading of the request, and wrong in both directions
  // at once while the request went out with a fixed budget.
  const home = signedIn(t, ['claude-opus-5', 'claude-sonnet-4-6']);
  const provider = createClaudeSubProvider({ config: { home } });

  assert.equal(provider.describe({ effort: 'high' }).thinking, 'adaptive · summarized');
  assert.equal(provider.describe({ effort: 'none' }).thinking, 'adaptive · quiet');
  assert.equal(provider.describe({ model: 'claude-sonnet-4-6', effort: 'high' }).thinking, 'budget 4096 · summarized');
  assert.equal(provider.describe({ model: 'claude-sonnet-4-6', effort: 'none' }).thinking, 'off');
  assert.equal(provider.describe({ effort: 'high' }).temperature, null, 'never sent beside thinking');
});
