import { randomBytes } from 'node:crypto';

/**
 * Memory as lists of fragments (D399).
 *
 * **Long-term** is one list shared by every conversation, in
 * `.aida/memory.json` as `{ version: 2, long: [{ id, text, at, by, from }] }`.
 * Its first line, `core`, is always sent to every conversation; it holds what
 * the single long-term text held before. Each other line is ticked per chat:
 * a session's `longOff` names the lines that chat leaves out, so a new line is
 * on everywhere until somebody unticks it there.
 *
 * **Short-term** is one list per conversation. Its first line, `summary`, is
 * the session's `shortMemory`, which Compact writes — kept where it always was
 * so compaction, the wire and the cache order are untouched. The other lines
 * are the session's `shortFragments: [{ id, text, at, by, on }]`.
 *
 * A first line is never unticked or deleted, and the model never changes one:
 * Compact owns the summary, the person owns `core`.
 *
 * **Numbers** (D403): each line has `n`, shown as `#lmfN` (long-term) or
 * `#smfN` (short-term). A first line is 1; the others are numbered from 2 as
 * they are added and keep their number through edits, ticks and reordering,
 * so a `#smf3` said in the chat still names the same line later. A number is
 * never given twice in one list: the list keeps the next one to give (`next`
 * in memory.json, `shortNext` on a session), so removing the newest line does
 * not hand its number to the line after.
 */

/**
 * The longest a short-term line after the summary may be, whoever writes it
 * (D488): 10,000 characters. Long-term lines and the summary have no length
 * limit; each is sent whole with every turn it is ticked on, so its cost is
 * the reason to keep it short, not a cap.
 */
export const SHORT_LINE_MAX = 10_000;
/** Long-term's first line. */
export const CORE_ID = 'core';
/** Short-term's first line: the conversation's `shortMemory`. */
export const SUMMARY_ID = 'summary';

const FRAGMENT_ID = /^f-[0-9a-f]{12}$/;
const TAG = { long: 'lmf', short: 'smf' };
const LABEL = /^#?(lmf|smf)([1-9][0-9]{0,8})$/i;

/** A line's name as it is shown and as the model uses it: `#lmf3`, `#smf1`. */
export const memoryLabel = (scope, n) => `#${TAG[scope]}${n}`;

/** `{ scope, n }` for a label (`#smf3`, `smf3`, any case), or null. */
export function parseLabel(value) {
  const m = typeof value === 'string' ? LABEL.exec(value.trim()) : null;
  return m ? { scope: m[1].toLowerCase() === 'lmf' ? 'long' : 'short', n: Number(m[2]) } : null;
}

const isNumber = (n) => Number.isInteger(n) && n >= 2;

/**
 * A list's lines after its first, each with its number: a line that has a
 * number of its own keeps it, one that has none (written before D403) or one
 * already taken is given the next free one, in list order.
 */
function numbered(list, next) {
  const taken = new Set();
  const own = list.map((f) => {
    if (!isNumber(f.n) || taken.has(f.n)) return null;
    taken.add(f.n);
    return f.n;
  });
  let give = nextNumber(list.filter((f, i) => own[i] !== null), next);
  return list.map((f, i) => (own[i] !== null ? f : { ...f, n: give++ }));
}

/** The number the next line added gets: past every one the list has, and never below what it kept. */
export function nextNumber(list, kept) {
  const top = list.reduce((max, f) => (isNumber(f.n) && f.n > max ? f.n : max), 1);
  return Math.max(top + 1, isNumber(kept) ? kept : 2);
}

export const newFragmentId = () => `f-${randomBytes(6).toString('hex')}`;
export const isFragmentId = (id) => typeof id === 'string' && FRAGMENT_ID.test(id);
export const isFirstLine = (id) => id === CORE_ID || id === SUMMARY_ID;

/**
 * Who a line is by: the model's until the person saves it (D579), with new
 * words or the same ones. A line marked `edited` before D579 was saved by
 * the person, so it reads as theirs.
 */
const by = (raw) => (raw.by === 'model' && raw.edited !== true ? 'model' : 'you');
const stamp = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);

/** A fragment as it is kept: only the fields this module knows, of the types it expects. */
function kept(raw, { long }) {
  if (!raw || typeof raw !== 'object' || !isFragmentId(raw.id) || typeof raw.text !== 'string') return null;
  return {
    id: raw.id,
    ...(isNumber(raw.n) ? { n: raw.n } : {}),
    // Kept whole (D488): a cut here would drop text without a word.
    text: raw.text,
    at: stamp(raw.at),
    by: by(raw),
    ...(long
      ? (typeof raw.from === 'string' && raw.from ? { from: raw.from } : {})
      : {
        on: raw.on !== false,
        // When a compaction folded it into the summary and ticked it off (D568).
        ...(Number.isFinite(raw.folded) && raw.folded > 0 ? { folded: raw.folded } : {}),
      }),
  };
}

/**
 * The long-term list from what `memory.json` holds: version 2's list, or the
 * one text a file written before held, which becomes `core` as it was.
 * Always begins with `core`, empty when there is nothing yet.
 */
export function readLong(parsed) {
  const list = Array.isArray(parsed?.long) ? parsed.long : null;
  const coreRaw = list?.find((f) => f?.id === CORE_ID);
  const core = {
    id: CORE_ID,
    n: 1,
    text: typeof parsed?.long === 'string' ? parsed.long : (typeof coreRaw?.text === 'string' ? coreRaw.text : ''),
    at: stamp(coreRaw?.at),
    by: 'you',
  };
  const seen = new Set();
  const rest = (list ?? []).map((f) => kept(f, { long: true })).filter((f) => {
    if (!f || seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });
  // No cap on how many lines a list holds (D402): only ticked lines are sent.
  return [core, ...numbered(rest, parsed?.next)];
}

/** A session's other short-term lines, read as `readLong` reads the shared ones. */
export function readShort(session) {
  const seen = new Set();
  return numbered((Array.isArray(session?.shortFragments) ? session.shortFragments : [])
    .map((f) => kept(f, { long: false }))
    .filter((f) => {
      if (!f || seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    }), session?.shortNext);
}

/**
 * Which long-term lines a chat leaves out. A session written before D399 has
 * no `longOff`; one that had long-term memory switched off leaves out every
 * line but `core`, which is now always sent.
 */
export function longOffOf(session, long) {
  if (Array.isArray(session?.longOff)) return new Set(session.longOff.filter((id) => typeof id === 'string'));
  if (session?.useLongMemory === false) return new Set(long.filter((f) => f.id !== CORE_ID).map((f) => f.id));
  return new Set();
}

/**
 * Both lists as one chat sees them: every line, its tick, and which is first.
 * `on` is what this chat sends; a first line is always on.
 */
export function memoryLists(session, long) {
  const off = longOffOf(session, long);
  return {
    long: long.map((f) => ({ ...f, label: memoryLabel('long', f.n), first: f.id === CORE_ID, on: f.id === CORE_ID || !off.has(f.id) })),
    short: [
      { id: SUMMARY_ID, n: 1, label: memoryLabel('short', 1), text: typeof session?.shortMemory === 'string' ? session.shortMemory : '', at: 0, by: 'you', first: true, on: true },
      ...readShort(session).map((f) => ({ ...f, label: memoryLabel('short', f.n), first: false })),
    ],
  };
}

/**
 * One list as the system prompt carries it: the first line as it is, every
 * other line ticked on as a bullet led by its name (D403), so "refine #smf3"
 * names a line the model can see.
 */
export function listText(list) {
  const lines = [];
  for (const f of list) {
    if (!f.on) continue;
    const text = f.text.trim();
    if (!text) continue;
    lines.push(f.first ? text : `- ${f.label ? `${f.label} ` : ''}${text.replace(/\n+/g, ' ')}`);
  }
  return lines.join('\n');
}

/** What a chat's turn is told: `{ long, short }`, each '' when nothing in it is sent. */
export function memoryText(session, long) {
  const lists = memoryLists(session, long);
  return { long: listText(lists.long), short: listText(lists.short) };
}

/**
 * A fragment's text, checked: `{ text }` or `{ error }` in words a model or a
 * person can read. Only a short-term line has a `max` (D488).
 */
export function fragmentText(value, max = Infinity) {
  if (typeof value !== 'string' || !value.trim()) return { error: 'The text is empty.' };
  const text = value.trim();
  if (text.length > max) return { error: `A short-term memory line is at most ${max.toLocaleString('en-US')} characters; this is ${text.length.toLocaleString('en-US')}.` };
  return { text };
}

/**
 * A new order for a list's lines after its first (D400): `{ order }` when
 * `ids` names each of them exactly once, else `{ error, code: 'stale' }` — a
 * line was added or removed since the list was drawn.
 */
export function reordered(list, ids) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) return { error: 'The order must be a list of line ids.', code: 'invalid' };
  const byId = new Map(list.map((f) => [f.id, f]));
  const unique = new Set(ids);
  if (unique.size !== ids.length || ids.length !== list.length || ids.some((id) => !byId.has(id))) {
    return { error: 'The list changed since it was drawn; read it again.', code: 'stale' };
  }
  return { order: ids.map((id) => byId.get(id)) };
}
