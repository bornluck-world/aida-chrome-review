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
 */

/**
 * The longest one line may be: 8,000 characters for a line the person writes
 * or copies (a compaction summary is often 3,000–6,000), 2,000 for one the
 * model writes (D400).
 */
export const FRAGMENT_MAX = 8_000;
export const MODEL_FRAGMENT_MAX = 2_000;
/** The most lines one list may hold, its first line included (D401: 1,000, was 100). */
export const FRAGMENTS_MAX = 1_000;
/** Long-term's first line. */
export const CORE_ID = 'core';
/** Short-term's first line: the conversation's `shortMemory`. */
export const SUMMARY_ID = 'summary';

const FRAGMENT_ID = /^f-[0-9a-f]{12}$/;

export const newFragmentId = () => `f-${randomBytes(6).toString('hex')}`;
export const isFragmentId = (id) => typeof id === 'string' && FRAGMENT_ID.test(id);
export const isFirstLine = (id) => id === CORE_ID || id === SUMMARY_ID;

const by = (value) => (value === 'model' ? 'model' : 'you');
const stamp = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);

/** A fragment as it is kept: only the fields this module knows, of the types it expects. */
function kept(raw, { long }) {
  if (!raw || typeof raw !== 'object' || !isFragmentId(raw.id) || typeof raw.text !== 'string') return null;
  return {
    id: raw.id,
    text: raw.text.slice(0, FRAGMENT_MAX),
    at: stamp(raw.at),
    by: by(raw.by),
    ...(long
      ? (typeof raw.from === 'string' && raw.from ? { from: raw.from } : {})
      : { on: raw.on !== false }),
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
  return [core, ...rest].slice(0, FRAGMENTS_MAX);
}

/** A session's other short-term lines, read as `readLong` reads the shared ones. */
export function readShort(session) {
  const seen = new Set();
  return (Array.isArray(session?.shortFragments) ? session.shortFragments : [])
    .map((f) => kept(f, { long: false }))
    .filter((f) => {
      if (!f || seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    })
    .slice(0, FRAGMENTS_MAX - 1);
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
    long: long.map((f) => ({ ...f, first: f.id === CORE_ID, on: f.id === CORE_ID || !off.has(f.id) })),
    short: [
      { id: SUMMARY_ID, text: typeof session?.shortMemory === 'string' ? session.shortMemory : '', at: 0, by: 'you', first: true, on: true },
      ...readShort(session).map((f) => ({ ...f, first: false })),
    ],
  };
}

/** One list as the system prompt carries it: the first line as it is, every other line ticked on as a bullet. */
export function listText(list) {
  const lines = [];
  for (const f of list) {
    if (!f.on) continue;
    const text = f.text.trim();
    if (!text) continue;
    lines.push(f.first ? text : `- ${text.replace(/\n+/g, ' ')}`);
  }
  return lines.join('\n');
}

/** What a chat's turn is told: `{ long, short }`, each '' when nothing in it is sent. */
export function memoryText(session, long) {
  const lists = memoryLists(session, long);
  return { long: listText(lists.long), short: listText(lists.short) };
}

/** A fragment's text, checked: `{ text }` or `{ error }` in words a model or a person can read. */
export function fragmentText(value, max = FRAGMENT_MAX) {
  if (typeof value !== 'string' || !value.trim()) return { error: 'The text is empty.' };
  const text = value.trim();
  if (text.length > max) return { error: `A memory line is at most ${max.toLocaleString('en-US')} characters; this is ${text.length.toLocaleString('en-US')}.` };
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
