import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  condense,
  compactHouseTools,
  compactOpenAiTools,
  KEEP_VERBATIM,
  COMPACTED_RESULT_CHARS,
} from '../src/chat/compact-tools.js';

/**
 * A tool loop's history, compacted while the loop is still running.
 *
 * The two things these assert are the two things that break silently: that the
 * newest results survive untouched, and that nothing the model *signed* is
 * rewritten on the way past.
 */

const long = (n, fill = 'x') => fill.repeat(n);

/** One house-shaped round: a model turn, then the results answering it. */
function houseRound(index, { output = long(5_000), signature = true } = {}) {
  return [
    {
      role: 'assistant',
      content: [
        { text: `thinking about ${index}` },
        ...(signature ? [{ thoughtSignature: `sig-${index}` }] : []),
        { functionCall: { id: `call-${index}`, name: 'run_shell' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: `call-${index}`, content: output }],
    },
  ];
}

const houseConversation = (rounds) =>
  [{ role: 'user', content: 'do the thing' }, ...Array.from({ length: rounds }, (_, i) => houseRound(i)).flat()];

const resultsOf = (conversation) =>
  conversation.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((b) => b?.type === 'tool_result');

/* ---------- the budget rule ---------- */

test('the newest results are kept whole and older ones shrink to what they established', () => {
  const conversation = houseConversation(8);
  const { compacted, freed } = compactHouseTools(conversation);

  const results = resultsOf(conversation);
  assert.equal(results.length, 8, 'every result keeps its slot — a dropped one breaks the pairing');
  assert.equal(compacted, 3, 'eight results, five kept whole');
  assert.ok(freed > 0, 'and the cut is counted');

  // The working set: what the model is reasoning over right now.
  for (const kept of results.slice(-KEEP_VERBATIM)) {
    assert.equal(kept.content.length, 5_000, `${kept.tool_use_id} was touched and should not have been`);
  }
  for (const old of results.slice(0, -KEEP_VERBATIM)) {
    assert.ok(old.content.length <= COMPACTED_RESULT_CHARS, `${old.tool_use_id} is still over budget`);
    assert.match(old.content, /characters not kept/, 'the cut is stated rather than implied');
  }
});

test('a loop shorter than the working set is left entirely alone', () => {
  const conversation = houseConversation(KEEP_VERBATIM);
  const before = resultsOf(conversation).map((b) => b.content);
  const { compacted, freed } = compactHouseTools(conversation);

  assert.deepEqual({ compacted, freed }, { compacted: 0, freed: 0 });
  assert.deepEqual(resultsOf(conversation).map((b) => b.content), before);
});

test('a result already under budget is not rewritten', () => {
  const conversation = houseConversation(7).map((m) => m);
  for (const block of resultsOf(conversation)) block.content = 'exit 0';
  const { compacted } = compactHouseTools(conversation);

  assert.equal(compacted, 0, 'nothing to gain, so nothing is touched');
  assert.deepEqual(new Set(resultsOf(conversation).map((b) => b.content)), new Set(['exit 0']));
});

/* ---------- what must not be touched ---------- */

test('a model turn is left byte for byte, which is what the next request is refused for losing', () => {
  // Gemini 3 signs its reasoning into `thoughtSignature` and answers 400 to a
  // continuation that has lost it — measured, not assumed ([D181]). The whole
  // design exists to make this assertion true.
  const conversation = houseConversation(9);
  const before = conversation
    .filter((m) => m.role === 'assistant')
    .map((m) => JSON.stringify(m));

  compactHouseTools(conversation);

  const after = conversation.filter((m) => m.role === 'assistant').map((m) => JSON.stringify(m));
  assert.deepEqual(after, before, 'an assistant turn was altered');
  // Object identity too: a rebuilt-but-equal turn would pass the check above
  // while having lost anything a serialiser drops.
  assert.equal(conversation[1].content[1].thoughtSignature, 'sig-0');
});

test('every result keeps the id that pairs it to its call', () => {
  const conversation = houseConversation(9);
  compactHouseTools(conversation);

  assert.deepEqual(
    resultsOf(conversation).map((b) => b.tool_use_id),
    Array.from({ length: 9 }, (_, i) => `call-${i}`),
    'ids, and their order, are what a result is attached by',
  );
});

test('ordinary prose in the conversation is not mistaken for a tool result', () => {
  const conversation = [
    { role: 'user', content: long(9_000) },
    ...houseConversation(7).slice(1),
  ];
  compactHouseTools(conversation);
  assert.equal(conversation[0].content.length, 9_000, 'a string content is not a result array');
});

/* ---------- idempotency: this runs on every round ---------- */

test('running the pass again changes nothing, because it runs on every round', () => {
  const conversation = houseConversation(12);
  const first = compactHouseTools(conversation);
  const afterFirst = resultsOf(conversation).map((b) => b.content);

  const second = compactHouseTools(conversation);
  assert.deepEqual({ compacted: second.compacted, freed: second.freed }, { compacted: 0, freed: 0 });
  assert.deepEqual(resultsOf(conversation).map((b) => b.content), afterFirst, 'a second pass took another bite');
  assert.ok(first.compacted > 0, 'the first pass did do something');
});

test('a growing loop compacts what has aged out in batches, so the cached prefix moves once in three rounds', () => {
  // What actually happens in the route: append a round, run the pass, repeat.
  const conversation = houseConversation(0);
  const seen = [];
  const firstChanged = [];
  for (let round = 0; round < 11; round += 1) {
    conversation.push(...houseRound(round));
    const before = resultsOf(conversation).map((b) => b.content);
    seen.push(compactHouseTools(conversation).compacted);
    const after = resultsOf(conversation).map((b) => b.content);
    firstChanged.push(after.findIndex((text, i) => text !== before[i]));
  }
  // Nothing until three have aged out of the working set of five; then the
  // three at once, and the next three three rounds later (D278). It was one a
  // round, which rewrote the request from that result every round.
  assert.deepEqual(seen, [0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 3]);
  // On the rounds between, nothing earlier changed: the request only grew.
  assert.deepEqual(firstChanged, [-1, -1, -1, -1, -1, -1, -1, 0, -1, -1, 3]);
  // At most two more than the working set are ever whole.
  const results = resultsOf(conversation);
  assert.equal(results.filter((b) => b.content.length === 5_000).length, KEEP_VERBATIM);
});

test('past half the window, a result is halved once, not again on every round', () => {
  // Two whole results of 20,000 characters, ~5,000 tokens each, in a window of
  // 12,000 tokens: past half from the first pass.
  const conversation = [{ role: 'user', content: 'go' }];
  const contextLimit = 12_000;
  const sizes = [];
  for (let round = 0; round < 6; round += 1) {
    conversation.push(...houseRound(round, { output: long(20_000, 'ab ') }));
    compactHouseTools(conversation, { contextLimit });
    sizes.push(resultsOf(conversation).map((b) => b.content.length));
  }
  const first = sizes.map((row) => row[0]);
  // Halved when it aged out, then once to the fixed floor when halving the
  // fresh ones was not enough — and after that, never touched again.
  const distinct = [...new Set(first.filter((n) => n !== 60_000))];
  assert.ok(distinct.length <= 2, `the first result changed ${distinct.length} times: ${first.join(', ')}`);
  assert.equal(first.at(-1), first.at(-2), 'settled');
  assert.ok(first.at(-1) <= COMPACTED_RESULT_CHARS, 'at the floor, not worn down below it');
  assert.ok(first.at(-1) > 100, 'and not towards nothing');
});

/* ---------- the OpenAI dialect ---------- */

test('the OpenAI dialect compacts on the same rule and leaves its assistant turns alone', () => {
  const conversation = [{ role: 'system', content: 'be helpful' }];
  for (let i = 0; i < 8; i += 1) {
    conversation.push({ role: 'assistant', content: null, tool_calls: [{ id: `c-${i}`, function: { name: 'run_shell' } }] });
    conversation.push({ role: 'tool', tool_call_id: `c-${i}`, content: long(5_000) });
  }
  const before = conversation.filter((m) => m.role === 'assistant').map((m) => JSON.stringify(m));

  const { compacted } = compactOpenAiTools(conversation);

  assert.equal(compacted, 3);
  const tools = conversation.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 8, 'every result keeps its slot');
  assert.deepEqual(tools.map((m) => m.tool_call_id), Array.from({ length: 8 }, (_, i) => `c-${i}`));
  for (const kept of tools.slice(-KEEP_VERBATIM)) assert.equal(kept.content.length, 5_000);
  for (const old of tools.slice(0, -KEEP_VERBATIM)) assert.ok(old.content.length <= COMPACTED_RESULT_CHARS);
  assert.deepEqual(conversation.filter((m) => m.role === 'assistant').map((m) => JSON.stringify(m)), before);
  assert.equal(conversation[0].content, 'be helpful', 'the system turn is not a tool result');
});

/* ---------- the two copies of one rule ---------- */

test('the agent condenses exactly the way the panel does, or the two have drifted', () => {
  // `condense` exists twice — here and in panel.js ([D164]) — because the panel
  // cannot import from the agent. Two implementations of one rule that disagree
  // are worse than either, so the panel's is lifted and run against this one
  // rather than described ([D139](../../SUMMARIZE.md#d139)).
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const from = panelJs.indexOf('function condense(');
  assert.ok(from > 0, 'condense is not in panel.js under that name');
  const panelCondense = new Function(
    `${panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2)}\nreturn condense;`,
  )();

  const cases = [
    ['', 800],
    ['short', 800],
    [long(799), 800],
    [long(800), 800],
    [long(801), 800],
    [long(50_000), 800],
    [long(24_000), COMPACTED_RESULT_CHARS],
    // The boundary the note's own length decides, where an off-by-one between
    // the two would hide.
    [long(1_000), 60],
    [long(1_000_000), 4_000],
  ];
  for (const [text, keep] of cases) {
    assert.deepEqual(
      condense(text, keep),
      panelCondense(text, keep),
      `the two condense implementations disagree at ${text.length}/${keep}`,
    );
  }
});

test('the cut is stated, counted inside the budget, and never overruns it', () => {
  const { text, cut } = condense(long(50_000), COMPACTED_RESULT_CHARS);
  assert.ok(text.length <= COMPACTED_RESULT_CHARS, 'the note pushed the result over its own budget');
  assert.equal(cut, 50_000 - text.replace(/\n… [\d,]+ characters not kept …\n/, '').length);
  assert.match(text, /… [\d,]+ characters not kept …/);
  // Weighted towards the tail two to one: the end of an output is where the
  // error and the exit are.
  const [head, tail] = text.split(/\n… [\d,]+ characters not kept …\n/);
  assert.ok(tail.length > head.length, 'the tail should carry more than the head');
});

test('a non-string is condensed to nothing rather than throwing mid-turn', () => {
  assert.deepEqual(condense(undefined, 800), { text: '', cut: 0 });
  assert.deepEqual(condense(null, 800), { text: '', cut: 0 });
  assert.deepEqual(condense({ output: 'x' }, 800), { text: '', cut: 0 });
});

test('a conversation with nothing in it is not a special case', () => {
  assert.deepEqual(compactHouseTools([]), { compacted: 0, freed: 0 });
  assert.deepEqual(compactHouseTools(undefined), { compacted: 0, freed: 0 });
  assert.deepEqual(compactOpenAiTools([]), { compacted: 0, freed: 0 });
  assert.deepEqual(compactOpenAiTools(undefined), { compacted: 0, freed: 0 });
});

test("the budget is the window this turn's model has, not a flat 128,000", () => {
  // The route read `describe().contextSize || describe().maxTokens || 128000`,
  // and every link in it was dead: `contextSize` is hardcoded `null` in all
  // five hosted adapters, and `describe()` has no `maxTokens` — the field is
  // `maxOutputTokens`. So a careful-looking fallback resolved to 128,000 for
  // every hosted provider, and this pass ran against a number that had nothing
  // to do with the model. Measured before the fix
  // ([D190](../../SUMMARIZE.md#d190)).
  const routeSrc = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  const at = routeSrc.indexOf('function contextWindowFor(');
  assert.ok(at > 0, 'the route resolves the window in one named place');
  const fn = routeSrc.slice(at, routeSrc.indexOf('\n}\n', at) + 2);
  const contextWindowFor = new Function(`${fn}\nreturn contextWindowFor;`)();

  // The named model's own window wins, because one provider serves several and
  // they differ by an order of magnitude.
  const router = {
    models: [
      { id: 'openai/gpt-5.6-luna', contextTokens: 1_050_000 },
      { id: 'google/gemini-3.7-flash', contextTokens: 1_048_576 },
    ],
    contextTokens: 1_050_000,
    describe: () => ({ contextSize: null }),
  };
  assert.equal(contextWindowFor(router, 'google/gemini-3.7-flash'), 1_048_576);
  assert.notEqual(contextWindowFor(router, 'google/gemini-3.7-flash'), 128_000, 'and not the old flat number');

  // Then the provider's current one, for a subscription that publishes one
  // window rather than a list.
  assert.equal(
    contextWindowFor({ models: null, contextTokens: 200_000, describe: () => ({ contextSize: null }) }, 'claude-opus-5'),
    200_000,
  );

  // Then what a local runtime actually opened. `contextSize` means that there,
  // and it is the real ceiling rather than a number off a model card.
  assert.equal(
    contextWindowFor({ models: null, contextTokens: null, describe: () => ({ contextSize: 32_768 }) }, 'lfm'),
    32_768,
  );

  // A model listed with no window of its own falls through rather than
  // resolving to zero and compacting everything on every round.
  assert.equal(contextWindowFor({ models: [{ id: 'x' }], contextTokens: 512_000, describe: () => ({}) }, 'x'), 512_000);

  // And the flat default survives only for a provider that states nothing.
  assert.equal(
    contextWindowFor({ models: null, contextTokens: null, describe: () => ({ contextSize: null }) }, 'mystery'),
    128_000,
  );

  // A provider with no `describe` at all is a legal stub, and asking it must
  // not throw in the middle of a tool round.
  assert.equal(contextWindowFor({ models: null, contextTokens: null }, 'stub'), 128_000);

  // The dead reads are gone rather than left beside the new call.
  assert.ok(!routeSrc.includes('pDesc.maxTokens'), 'describe() has no maxTokens to read');
});
