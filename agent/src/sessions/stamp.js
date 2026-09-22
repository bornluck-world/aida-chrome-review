/**
 * One clock for every device: a conversation's timecode.
 *
 * A counter said only *that* something had been written, and it was the
 * agent's counter — two devices could agree on `rev: 7` and mean different
 * things if either had ever been out of step. A timecode says **when**, from
 * one clock, so anything stamped can be ordered against anything else stamped
 * without either device consulting its own clock. That is the whole idea: the
 * agent is the sync generator and the panels lock to it.
 *
 * `yyyyMMddHHmmss.ssss`, in UTC, to a ten-thousandth of a second. Fixed
 * width, so a plain string comparison is a time comparison — no parsing at any
 * reader, and no chance of a reader's own timezone entering into it.
 *
 * **Strictly increasing, always.** Two writes inside the same tenth of a
 * millisecond would otherwise tie, and a clock stepped back — NTP, a laptop
 * waking, the user fixing the date — would make a new write look older than
 * the one it replaces, which is the one thing a sync marker must never do. So
 * the next stamp is at least one tick past the last one this process issued.
 * The cost is that a stamp can run ahead of the wall clock by as many tenths
 * of a millisecond as there were writes in the gap, which is nothing.
 */

/** Ticks per second: 10,000, which is the `.ssss` in the format. */
const PER_SECOND = 10_000;
const PER_MS = 10;

/** The last tick issued or seen, so nothing is ever stamped at or below it. */
let floor = 0;

/** A timecode and nothing else — the shape every reader may assume. */
export const isStamp = (value) => typeof value === 'string' && /^\d{14}\.\d{4}$/.test(value);

const pad = (n, width) => String(n).padStart(width, '0');

/** Ticks since the epoch, as `yyyyMMddHHmmss.ssss` in UTC. */
function format(ticks) {
  const d = new Date(Math.floor(ticks / PER_SECOND) * 1000);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`
    + `${pad(d.getUTCHours(), 2)}${pad(d.getUTCMinutes(), 2)}${pad(d.getUTCSeconds(), 2)}`
    + `.${pad(ticks % PER_SECOND, 4)}`;
}

/** The stamp a moment in time has, with no claim that it is new. */
export const stampAt = (ms) => format(Math.round(ms * PER_MS));

/**
 * The next timecode: now, or one tick past the last, whichever is later.
 *
 * Every write of a transcript or of a conversation's settings takes one, and
 * no two writes can take the same.
 */
export function nextStamp(now = Date.now()) {
  floor = Math.max(Math.round(now * PER_MS), floor + 1);
  return format(floor);
}

/**
 * Take a stamp that already exists into account.
 *
 * A conversation read from disk was stamped by an earlier run of the agent,
 * possibly on a clock that has since been put back. Raising the floor to what
 * was read means the next write of that conversation is stamped above it, so
 * the file's own history stays in order even across a clock change.
 */
export function observeStamp(stamp) {
  if (!isStamp(stamp)) return false;
  const seconds = Date.UTC(
    Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6, 8)),
    Number(stamp.slice(8, 10)), Number(stamp.slice(10, 12)), Number(stamp.slice(12, 14)),
  ) / 1000;
  const ticks = seconds * PER_SECOND + Number(stamp.slice(15));
  if (!Number.isFinite(ticks) || ticks <= floor) return false;
  floor = ticks;
  return true;
}
