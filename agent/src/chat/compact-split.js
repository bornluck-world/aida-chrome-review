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

/** Room for the instruction and the request's own wrapping, in tokens. */
const SYSTEM_ROOM = 4_096;

/** The estimate is a count of the text, not the model's own: a margin for the difference. */
const SAFETY = 0.85;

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
 * which is at most a reply long.
 */
export function partLimit({ window, maxTokens, earlierTokens = 0 }) {
  const input = inputBudget({ window, maxTokens });
  const carry = Math.max(earlierTokens, Math.min(maxTokens, Math.floor(input / 2)));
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
function cutMessage(entry) {
  const middle = Math.floor(entry.text.length / 2);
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

/** The entries' length as one transcript, in characters (D557). */
export function entriesChars(entries) {
  return entriesText(entries).length;
}

/** Halved until each part fits; one that cannot be cut further is kept as it is. */
function halveToFit(entries, limit, size = entriesTokens) {
  if (size(entries) <= limit) return [entries];
  const halves = splitInTwo(entries);
  if (!halves) return [entries];
  return [...halveToFit(halves[0], limit, size), ...halveToFit(halves[1], limit, size)];
}

/**
 * The entries in parts no bigger than `limit`, in order: halved until each
 * fits, then neighbours that fit together joined again, so a short question
 * before one huge reply is not a request of its own. A part that cannot be
 * cut further is kept as it is, for the model to take or refuse.
 */
export function fitParts(entries, limit, size = entriesTokens) {
  const parts = [];
  for (const part of halveToFit(entries, limit, size)) {
    const last = parts.at(-1);
    if (last && size([...last, ...part]) <= limit) parts[parts.length - 1] = [...last, ...part];
    else parts.push(part);
  }
  return parts;
}

/*
 * A model that takes one message of at most so many characters (D557):
 * `agy` keeps the first ~192,000 of a message and drops the rest unsaid, so
 * AIDA sends one over 150,000 as a file to read 9,000 at a time (D524). A
 * summarising request sized for a 1M window is millions of characters, so
 * hundreds of reads, under an instruction that says to call no tool. Parts
 * are sized to go in as one message instead.
 */
/** Room in one message for the transcript's framing and the instruction's lines around it. */
export const FRAME_CHARS = 1_000;

/** No part is cut smaller than this by the message cap. */
export const MIN_PART_CHARS = 4_000;

/**
 * How long one part may be, in characters, when a message cap divides the
 * conversation: the cap less the framing, less room for the summary carried
 * from the part before (the earlier one, or a third of the room, whichever is
 * more). A running summary longer than that is caught as each part is sent.
 */
export function messagePartChars({ cap, earlierChars = 0 }) {
  const room = cap - FRAME_CHARS;
  return Math.max(MIN_PART_CHARS, room - Math.max(earlierChars, Math.floor(room / 3)));
}

/** Parts already sized by tokens, each divided again until it is no longer than `limit` characters. */
export function fitChars(parts, limit) {
  return parts.flatMap((part) => fitParts(part, limit, entriesChars));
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
  return Boolean(answer?.error) && TOO_LONG.test(`${answer.error} ${answer.detail ?? ''}`);
}
