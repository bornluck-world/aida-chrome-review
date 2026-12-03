import { estimateTokens } from '../providers/tokenizer.js';
import { flatten } from '../providers/content.js';

/**
 * A compaction too big for one request, done in parts (D434).
 *
 * A compaction sends the whole conversation to the model in one request. Past
 * the model's window — one turn that read a large file can take a
 * conversation from 60% to past a million tokens — that request is refused
 * as too long, on Antigravity, Claude and GPT alike, and the conversation can
 * neither be sent to nor compacted.
 *
 * So the conversation is divided in two at the turn nearest its middle, and
 * compacted twice: the first part, then the first part's summary with the
 * second part. A part still too big is divided the same way, so it is done in
 * as many parts as it needs, in order, each written from the summary before
 * it. One that fits is one request, as before.
 */

/**
 * At most this many requests for one compaction; past it, it is refused in
 * words. Large (D467): a conversation of a million tokens moved onto a model
 * with a 32k window needs about seventy parts, and a compaction to fit a new
 * model has to be able to finish. It is a guard against a runaway, not a size.
 */
export const SUMMARY_PARTS_MAX = 1_000;

/** Room for the instruction and the request's own wrapping, in tokens (the instruction is ~250). */
const SYSTEM_ROOM = 2_048;

/**
 * The estimate is a count of the text, not the model's own: a margin for the
 * difference. Small (D558): a part a model refuses as too long all the same is
 * divided and asked again, so a miss costs one more request, not the compaction.
 */
const SAFETY = 0.95;

/**
 * A summary's own length, as a share of the window it is written in (D558).
 * The room kept for the reply, and for the summary carried into the next
 * part, which is one reply long: it was 80% of the model's output ceiling,
 * 210k tokens on a 1M Gemini, for a summary of a few thousand, and a 2M
 * conversation took 4-5 parts on 1M instead of 3.
 */
const SUMMARY_SHARE = 0.05;

/** A summary is never given less room than this, nor more than the model's output ceiling. */
const SUMMARY_FLOOR = 4_096;

/**
 * The reply a summarising request allows: 5% of the window, at least 4,096,
 * and never more than the model may write (80% of its ceiling, as before).
 * About 52k tokens on a 1M window and 10k on 200k.
 */
export function summaryTokens({ window, ceiling }) {
  const most = Math.max(1_024, Math.floor(ceiling * 0.8));
  return Math.min(most, Math.max(SUMMARY_FLOOR, Math.floor(window * SUMMARY_SHARE)));
}

/** No part is made smaller than this; a model that cannot take it says so. */
const MIN_PART = 1_000;

/**
 * How many tokens one summarising request may carry in: the model's window,
 * less the reply it is allowed, less the instruction, with the margin.
 */
export function inputBudget({ window, maxTokens }) {
  return Math.max(MIN_PART, Math.floor((window - maxTokens - SYSTEM_ROOM) * SAFETY));
}

/**
 * How big one part may be when it has to be split: the budget, less room for
 * the summary it is written from — the earlier one, or a part's summary,
 * which is at most a reply long (D558: one reply, no longer half the budget).
 * So a conversation N windows long takes about N + 1 parts: 2M on 1M is 3,
 * 1M on 200k is 6.
 */
export function partLimit({ window, maxTokens, earlierTokens = 0 }) {
  const input = inputBudget({ window, maxTokens });
  const carry = Math.max(earlierTokens, maxTokens);
  return Math.max(MIN_PART, input - carry);
}

/**
 * The conversation as the summariser reads it: one entry per message, with its
 * size, which message it is (`line`), and whether it is the whole of it or its
 * last piece (`whole`) — what a compaction stopped partway keeps (D468).
 */
export function transcriptEntries(messages) {
  return (messages ?? []).map((m, line) => {
    const speaker = m.role === 'user' ? 'User' : 'Assistant';
    // `flatten`, not the value: content may be parts rather than a string.
    const text = flatten(m.content);
    return { speaker, text, turn: m.role === 'user', tokens: estimateTokens(`${speaker}: ${text}`), line, whole: true };
  });
}

/**
 * How many messages the parts done so far stand for whole (D468): up to the
 * last entry of the part just finished, less that message when only its first
 * pieces are done.
 */
export function wholeLines(part, before = 0) {
  const end = part?.at(-1);
  if (!end || !Number.isInteger(end.line)) return before;
  return Math.max(before, end.whole === false ? end.line : end.line + 1);
}

/**
 * The last line the parts done so far touched (D472), a first piece of one
 * included: past `wholeLines` exactly when a part ended on half a message.
 * -1 before any.
 */
export function reachedLine(part, before = -1) {
  const end = part?.at(-1);
  return Number.isInteger(end?.line) ? Math.max(before, end.line) : before;
}

/** The entries as one transcript. */
export function entriesText(entries) {
  return entries.map((e) => `${e.speaker}: ${e.text}`).join('\n\n');
}

export function entriesTokens(entries) {
  return entries.reduce((sum, e) => sum + e.tokens, 0);
}

/**
 * One message too big for a part on its own, cut in two at the line break
 * nearest its middle (or at the middle, with none), each half saying it is
 * one piece of a message.
 */
function cutMessage(entry, share = 0.5) {
  // At `share` of it (D558: what is left of a part), else the middle.
  const middle = Math.max(1, Math.floor(entry.text.length * share));
  const before = entry.text.lastIndexOf('\n', middle);
  const after = entry.text.indexOf('\n', middle);
  const near = [before, after].filter((i) => i > 0 && i < entry.text.length - 1)
    .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0];
  const at = near ?? middle;
  // The same message either way; only the last piece finishes it.
  const make = (speaker, text, turn, whole) => ({
    speaker, text, turn, tokens: estimateTokens(`${speaker}: ${text}`), line: entry.line, whole,
  });
  return [
    make(entry.speaker, `${entry.text.slice(0, at)}\n[This message continues in the next part.]`, entry.turn, false),
    make(`${entry.speaker.replace(/ \(continued\)$/, '')} (continued)`, entry.text.slice(at).replace(/^\s+/, ''), false, entry.whole),
  ];
}

/**
 * Entries divided in two: at the start of the turn nearest the middle by size,
 * so a turn stays whole; at any message when no turn starts inside; and one
 * message on its own is cut in two. Null when there is nothing left to cut.
 */
export function splitInTwo(entries) {
  if (entries.length === 0) return null;
  if (entries.length === 1) {
    if (entries[0].text.length < 2) return null;
    const [first, second] = cutMessage(entries[0]);
    return [[first], [second]];
  }
  const total = entriesTokens(entries);
  const cuts = (onTurn) => {
    let best = null;
    let before = 0;
    for (let i = 1; i < entries.length; i += 1) {
      before += entries[i - 1].tokens;
      if (onTurn && !entries[i].turn) continue;
      const off = Math.abs(before - total / 2);
      if (best === null || off < best.off) best = { at: i, off };
    }
    return best;
  };
  const best = cuts(true) ?? cuts(false);
  return [entries.slice(0, best.at), entries.slice(best.at)];
}

/** A part this full or more may end at the last turn that starts in it rather than mid-turn (D558). */
const TURN_CUT_SHARE = 0.8;

/**
 * The entries in parts no bigger than `limit`, in order, each filled as far as
 * it goes (D558): halving made 4 parts of 500k where 3 of 667k fit. A part
 * ends where a turn starts when one starts in its last fifth, so a question
 * and its answer stay together; otherwise at a message. One message bigger
 * than a part on its own is cut in two until its pieces fit. A piece that
 * cannot be cut further is kept as it is, for the model to take or refuse.
 */
export function fitParts(entries, limit) {
  const parts = [];
  let current = [];
  let size = 0;
  const queue = [...entries];
  while (queue.length) {
    const entry = queue.shift();
    if (size + entry.tokens <= limit) {
      current.push(entry);
      size += entry.tokens;
      continue;
    }
    // A message too big for any part: its first piece fills what is left of
    // this one, so a short question goes with the start of its answer.
    if (entry.tokens > limit && current.length && entry.text.length >= 2) {
      const room = limit - size;
      const [first, second] = cutMessage(entry, (room / entry.tokens) * 0.95);
      if (first.tokens <= room && first.text.length < entry.text.length) {
        parts.push([...current, first]);
        queue.unshift(second);
        current = [];
        size = 0;
        continue;
      }
    }
    if (current.length) {
      // Back to the last turn that starts in the part's last fifth, if any.
      let cut = current.length;
      if (!entry.turn) {
        let before = size;
        for (let k = current.length - 1; k > 0; k -= 1) {
          before -= current[k].tokens;
          if (before < limit * TURN_CUT_SHARE) break;
          if (current[k].turn) { cut = k; break; }
        }
      }
      parts.push(current.slice(0, cut));
      queue.unshift(...current.slice(cut), entry);
      current = [];
      size = 0;
      continue;
    }
    // Alone and too big: cut in two, and each piece goes round again.
    if (entry.text.length < 2) {
      parts.push([entry]);
      continue;
    }
    queue.unshift(...cutMessage(entry));
  }
  if (current.length) parts.push(current);
  return parts;
}

/**
 * Whether a model refused a request as too long for its window. The words
 * each vendor uses: Anthropic "prompt is too long: N tokens > M maximum",
 * OpenAI `context_length_exceeded` / "exceeds the context window", Gemini
 * "The input token count (N) exceeds the maximum number of tokens allowed",
 * and a 413 from any of them.
 */
const TOO_LONG = new RegExp([
  'prompt is too long',
  'context[_ ]length[_ ]exceeded',
  'exceeds? the context window',
  'maximum context length',
  'input token count.{0,40}exceeds',
  'exceeds the maximum number of tokens',
  'too many (?:input )?tokens',
  'input is too long',
  'request (?:entity )?too large',
  'HTTP 413',
].join('|'), 'i');

export function tooLongForModel(answer) {
  return Boolean(answer?.error) && (answer.tooLong === true || TOO_LONG.test(`${answer.error} ${answer.detail ?? ''}`));
}
