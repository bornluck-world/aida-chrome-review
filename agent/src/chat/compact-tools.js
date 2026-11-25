import { estimateTokens } from '../providers/tokenizer.js';
/**
 * Keeping a tool loop's history sendable while the loop is still running.
 *
 * A tool loop has no round cap by design ([D126](../../../SUMMARIZE.md#d126)) —
 * a model working through a directory a file at a time is not malfunctioning at
 * the ninth file. But nothing bounded what those rounds *weigh*. Each round
 * appends two entries to the in-flight conversation, and each tool result
 * carries a command's whole output (D343), up to the job's 256 KB capture.
 * Twenty shell calls at 24,000 characters is around 480 KB — roughly 120,000
 * tokens — inside a single turn.
 *
 * The panel's compaction cannot help here. It is driven by `done`, which the
 * route deliberately withholds on every round that made a tool call, so the one
 * moment a long agentic run needs compacting is the moment nothing is watching.
 *
 * So: the most recent results stay whole — they are the working set the model is
 * reasoning over — and everything older is condensed to what its output
 * established.
 *
 * ## What this may not touch, and why
 *
 * Two constraints decide the whole design, and both are measured facts rather
 * than caution:
 *
 *   1. **A model turn is replayed byte for byte.** Gemini 3 signs its reasoning
 *      into `thoughtSignature` and refuses a continuation that has lost it —
 *      echoing the parts unchanged answers 200, the same request with the
 *      signatures stripped answers **400**
 *      ([D181](../../../SUMMARIZE.md#d181)). Anthropic states the same rule
 *      about thinking blocks. So assistant turns are never rewritten, reordered
 *      or dropped here.
 *   2. **A result is paired to its call by id.** Anthropic requires every
 *      `tool_use` to be answered, and the Gemini adapter names a
 *      `functionResponse` from the call it answers. So every result keeps its
 *      slot and its id; only the text inside it changes.
 *
 * That is why "one summary plus the last five" is delivered as five whole
 * results and a set of one-line digests rather than as a single merged message:
 * collapsing entries would break pairing, and rewriting a model turn is a hard
 * 400. The weight saved is the same; this is the version that is legal on the
 * wire.
 *
 * Mechanical rather than model-written, deliberately. `askForSummary` exists and
 * would give better prose, but it would put a whole request and its latency in
 * front of every fifth tool call, spend tokens against the window it is meant to
 * protect, and add a failure path in the middle of a live turn.
 */

/**
 * How many of the most recent results stay whole.
 *
 * The working set: what the model is actually reasoning over right now. Older
 * results have already done their work — the model read them, acted, and moved
 * on — so what survives of them is what they established.
 */
export const KEEP_VERBATIM = 5;

/**
 * What an aged-out result is condensed to.
 *
 * Sized between the 300 characters `/chat/describe-run` allows a one-command
 * description and the 4,000 the panel keeps of a *current* command's output. Big
 * enough to carry what a command established — a version, a path, an error line
 * — and small enough that fifty of them are still a rounding error against the
 * five whole results above them.
 */
export const COMPACTED_RESULT_CHARS = 800;

/**
 * How many over-budget results may age out before they are condensed, all
 * together (D278).
 *
 * Every vendor caches a prompt by its prefix, and condensing a result rewrites
 * the request from that result on. Condensing each one the round it aged out
 * moved that point every round, so each round re-read the five whole results
 * after it at full price. In threes, two rounds in three are pure appends that
 * read everything back, and the third re-reads eight. The cost is at most two
 * more whole results in the window, a few thousand tokens at the 24,000-character
 * cap.
 */
export const AGED_BATCH = 3;

/** Text `condense` has already been through: it says what it cut. */
const CONDENSED = /\n… [\d,]+ characters not kept …\n/;

/**
 * Estimate approximate token volume of a conversation or item list.
 */
export function estimateVolume(conversationOrItems) {
  let tokens = 0;
  for (const item of conversationOrItems ?? []) {
    if (typeof item?.content === 'string') {
      tokens += estimateTokens(item.content);
    } else if (Array.isArray(item?.content)) {
      for (const p of item.content) {
        const text = String(p?.text || p?.content || '');
        if (text) tokens += estimateTokens(text);
      }
    } else if (typeof item?.output === 'string') {
      tokens += estimateTokens(item.output);
    }
  }
  return tokens;
}

/**
 * Check if the total conversation volume reaches or exceeds 1/2 of context window.
 */
export function isHalfContext(conversationOrItems, contextLimit = 128000) {
  if (!contextLimit || !Number.isFinite(contextLimit)) return false;
  return estimateVolume(conversationOrItems) >= Math.floor(contextLimit / 2);
}


/**
 * Head and tail, with the cut stated.
 *
 * A port of the panel's `condense` ([D164](../../../SUMMARIZE.md#d164)), kept
 * character-for-character identical in behaviour — `tool-compaction.test.js`
 * lifts the panel's copy and asserts the two agree, because two implementations
 * of one rule that drift are worse than either.
 *
 * The middle is what goes: a command's last lines say what happened and its
 * first say what it was doing, and the identical progress lines between them are
 * the part nobody reads twice. Weighted towards the tail two to one.
 *
 * The cut is **said** rather than implied. Text holding part of an output looks
 * exactly like a command that produced only that much, and there is nothing else
 * in it to say otherwise.
 */
export function condense(text, keep) {
  const whole = typeof text === 'string' ? text : '';
  if (whole.length <= keep) return { text: whole, cut: 0 };
  const note = (n) => `\n… ${n.toLocaleString()} characters not kept …\n`;
  // The note counts against the budget rather than being added on top of it, so
  // condensing something already condensed does not take another bite. This is
  // what makes the pass safe to run on every round.
  const room = Math.max(0, keep - note(whole.length).length);
  const head = Math.floor(room / 3);
  const tail = room - head;
  const cut = whole.length - room;
  return {
    // `slice(-0)` is the whole string, which is the wrong answer at every size
    // where it matters.
    text: `${whole.slice(0, head)}${note(cut)}${whole.slice(whole.length - tail)}`,
    cut,
  };
}

/**
 * Condense every result but the last `keep`, in place, and say what it cost.
 *
 * The shared half of both shapes. `slots` arrives in conversation order and each
 * entry knows how to read and write one result's text; this decides *which* of
 * them to touch and leaves the how to the caller.
 *
 * Idempotent: a result already at or under budget is skipped, and `condense` is
 * itself idempotent. So it runs once per round, and a round with nothing to do
 * changes nothing.
 *
 * **Each result changes as few times as possible**, because every change moves
 * the point a cached prefix ends (D278):
 *
 *   - By budget, aged results are condensed in batches of `AGED_BATCH`, not one
 *     a round.
 *   - By window — past half of it — a result is halved **once**. It used to be
 *     halved again on every round, from the turn's first result, which broke
 *     the cache there every round and wore old results down towards nothing.
 *     Only when the turn is still past half with every fresh result halved do
 *     the halved ones go, once, to the fixed `budget`; condensing to a fixed
 *     size is a no-op the second time.
 */
function condenseOlder(slots, { keep, budget, contextLimit, container, tokenBudget }) {
  let compacted = 0;
  let freed = 0;
  const shrink = (slot, text, size) => {
    const { text: kept, cut } = condense(text, size);
    slot.write(kept);
    compacted += 1;
    freed += cut;
  };

  // By window: nothing is touched until the turn reaches half of it.
  if (contextLimit && !isHalfContext(container, contextLimit)) {
    return { compacted: 0, freed: 0 };
  }

  const effectiveKeep = contextLimit ? Math.min(keep, 2) : keep;
  const aged = slots.slice(0, Math.max(0, slots.length - effectiveKeep));

  if (contextLimit || tokenBudget) {
    const halved = [];
    for (const slot of aged) {
      const text = slot.read();
      if (typeof text !== 'string') continue;
      if (CONDENSED.test(text)) { halved.push(slot); continue; }
      const currentTokens = estimateTokens(text);
      if (currentTokens <= 50) continue; // Already minimal, leave untouched

      // Half of it, in tokens, or the caller's budget if that is smaller.
      let targetTokens = Math.max(30, Math.floor(currentTokens / 2));
      if (tokenBudget && tokenBudget < targetTokens) targetTokens = tokenBudget;
      const targetChars = Math.max(40, Math.floor(text.length * (targetTokens / currentTokens)));
      if (text.length <= targetChars) continue;
      shrink(slot, text, targetChars);
    }
    // Still past half with everything fresh halved: the halved ones go to the
    // fixed size, once.
    if (contextLimit && halved.length && isHalfContext(container, contextLimit)) {
      for (const slot of halved) {
        const text = slot.read();
        if (text.length > budget) shrink(slot, text, budget);
      }
    }
    return { compacted, freed };
  }

  // By budget, in batches.
  const over = aged.filter((slot) => {
    const text = slot.read();
    return typeof text === 'string' && text.length > budget;
  });
  if (over.length < AGED_BATCH) return { compacted: 0, freed: 0 };
  for (const slot of over) shrink(slot, slot.read(), budget);
  return { compacted, freed };
}

/**
 * The house shape: `tool_result` blocks inside a user message's content array.
 *
 * Used by the route's own loop, which is the one anthropic and antigravity run
 * through — the two adapters that hand `tool_use` back rather than executing it
 * themselves.
 *
 * Mutates the blocks in place rather than rebuilding the array. A map would copy
 * every assistant turn through a new object, and those turns are exactly what
 * must arrive unchanged; not copying them is the cheapest way to be sure.
 */
export function compactHouseTools(conversation, { keep = KEEP_VERBATIM, budget = COMPACTED_RESULT_CHARS, contextLimit, tokenBudget, from = 0 } = {}) {
  const slots = [];
  // From `from` on: a turn's own results (D466). Earlier turns' results are
  // in the history as they were sent (D463) and change only at a compaction;
  // shrinking them here changed lines already sent, and the next turn, sent
  // them whole again from the record, missed the cache from there. The whole
  // conversation still measures how full the window is.
  for (const message of (conversation ?? []).slice(from)) {
    // Assistant turns are not read, not copied, not touched.
    if (message?.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type !== 'tool_result' || typeof block.content !== 'string') continue;
      slots.push({
        read: () => block.content,
        write: (text) => { block.content = text; },
      });
    }
  }
  return condenseOlder(slots, { keep, budget, contextLimit, container: conversation, tokenBudget });
}

/**
 * The OpenAI dialect: `{ role: 'tool', tool_call_id, content }` messages.
 *
 * Its own entry point because that adapter owns its tool loop — a `tool_calls`
 * reply is answered inside the adapter rather than handed back — so the route
 * cannot reach the conversation this walks
 * ([D173](../../../SUMMARIZE.md#d173)).
 */
export function compactOpenAiTools(conversation, { keep = KEEP_VERBATIM, budget = COMPACTED_RESULT_CHARS, contextLimit, tokenBudget, from = 0 } = {}) {
  const slots = [];
  // From `from` on, as in the house shape (D466): earlier turns' results go
  // back as they were sent (D477) and are not shrunk again here.
  for (const message of (conversation ?? []).slice(from)) {
    if (message?.role !== 'tool' || typeof message.content !== 'string') continue;
    slots.push({
      read: () => message.content,
      write: (text) => { message.content = text; },
    });
  }
  return condenseOlder(slots, { keep, budget, contextLimit, container: conversation, tokenBudget });
}

/**
 * The OpenAI Responses API dialect: `{ type: 'function_call_output', call_id, output }` items.
 *
 * Used by the Codex subscription adapter (/backend-api/codex/responses), which
 * runs its own tool loop over flat `input` item lists.
 */
export function compactResponsesTools(items, { keep = KEEP_VERBATIM, budget = COMPACTED_RESULT_CHARS, contextLimit, tokenBudget, from = 0 } = {}) {
  const slots = [];
  // From `from` on: the turn's own outputs (D477), as above.
  for (const item of (items ?? []).slice(from)) {
    if (item?.type !== 'function_call_output' || typeof item.output !== 'string') continue;
    slots.push({
      read: () => item.output,
      write: (text) => { item.output = text; },
    });
  }
  return condenseOlder(slots, { keep, budget, contextLimit, container: items, tokenBudget });
}
