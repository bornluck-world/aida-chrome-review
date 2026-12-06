import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A conversation's older messages, moved out of its `.json` (D583).
 *
 * Past 32 transcript compactions, every compaction but the newest 16 has the
 * messages it covers moved to `.aida/conversation/<c-id>.jsonl`, one message
 * per line as it was stored, and is marked `moved`. The record itself — its
 * `covers` and its summary — stays in the `.json`, so what a turn sends is
 * unchanged: those messages were covered already.
 *
 * The file is only ever added to. A move appends its lines in order and
 * flushes them before the `.json` is saved without them, so a crash between
 * the two leaves the messages in both, and the next move skips the ones the
 * file already has (by id) rather than writing them twice.
 */

export const MOVED_DIR = 'conversation';
/** A conversation is checked once it has more transcript compactions than this. */
export const MOVE_OVER = 32;
/** The newest compactions whose messages stay in the `.json`. */
export const MOVE_KEEP = 16;

export const movedPath = (home, id) => join(home, MOVED_DIR, `${id}.jsonl`);

/** A transcript compaction (`k-…`, agy's `kagy-…`); a run record is not one. */
export const isTranscriptGroup = (g) => (g?.kind ?? 'transcript') === 'transcript';

/** The message ids the moved records of this conversation cover. */
export function movedIds(compactions) {
  const ids = new Set();
  for (const g of Array.isArray(compactions) ? compactions : []) {
    if (!g?.moved || !Array.isArray(g.covers)) continue;
    for (const id of g.covers) ids.add(id);
  }
  return ids;
}

/** Every message in a conversation's `.jsonl`, in order; a line that will not parse is skipped. */
export function readMoved(home, id) {
  let text;
  try {
    text = readFileSync(movedPath(home, id), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (m && typeof m === 'object' && typeof m.id === 'string') out.push(m);
    } catch { /* a torn last line from a crash mid-write: the next move writes it again */ }
  }
  return out;
}

/** Add lines to the end of a conversation's `.jsonl`, flushed to the disk before this returns. */
export function appendMoved(home, id, lines) {
  if (!lines.length) return;
  mkdirSync(join(home, MOVED_DIR), { recursive: true, mode: 0o700 });
  const path = movedPath(home, id);
  // A torn last line (a crash mid-write) is closed first, so the new lines start on their own.
  let lead = '';
  try {
    const before = readFileSync(path, 'utf8');
    if (before && !before.endsWith('\n')) lead = '\n';
  } catch { /* not there yet */ }
  const fd = openSync(path, 'a', 0o600);
  try {
    writeSync(fd, lead + lines.map((m) => JSON.stringify(m)).join('\n') + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A branch gets a copy of where it came from's `.jsonl` (D583); nothing when there is none. */
export function copyMoved(home, from, to) {
  const source = movedPath(home, from);
  if (!existsSync(source)) return false;
  mkdirSync(join(home, MOVED_DIR), { recursive: true, mode: 0o700 });
  copyFileSync(source, movedPath(home, to));
  return true;
}

/**
 * The moved messages' spend, added up the way the totals add it
 * (`spentOf`): `in` + `out`, else a local model's own figure, in `total`;
 * and the cost (D540) when any was priced.
 */
export function spendOfLines(lines) {
  let input = 0;
  let output = 0;
  let total = 0;
  let replies = 0;
  let usd = 0;
  let priced = false;
  let approx = false;
  for (const m of lines) {
    const s = m?.spend;
    if (!s || typeof s !== 'object') continue;
    const inn = Number.isFinite(s.in) ? s.in : 0;
    const out = Number.isFinite(s.out) ? s.out : 0;
    const counted = inn + out || (Number.isFinite(s.moved) ? s.moved : 0);
    if (counted) {
      input += inn;
      output += out;
      total += counted;
      replies += 1;
    }
    if (s.cost && Number.isFinite(s.cost.usd)) {
      usd += s.cost.usd;
      priced = true;
      approx ||= s.cost.approx === true;
    }
  }
  return {
    in: input, out: output, total, replies,
    ...(priced ? { cost: { usd, ...(approx ? { approx: true } : {}) } } : {}),
  };
}

/** What the moved records add to a conversation's totals: chat lines and spend. */
export function movedTotals(compactions) {
  let chat = 0;
  const spend = { in: 0, out: 0, total: 0, replies: 0 };
  let usd = 0;
  let priced = false;
  let approx = false;
  for (const g of Array.isArray(compactions) ? compactions : []) {
    const m = g?.moved;
    if (!m) continue;
    if (Number.isFinite(m.chat)) chat += m.chat;
    const s = m.spend ?? {};
    for (const k of ['in', 'out', 'total', 'replies']) if (Number.isFinite(s[k])) spend[k] += s[k];
    if (s.cost && Number.isFinite(s.cost.usd)) {
      usd += s.cost.usd;
      priced = true;
      approx ||= s.cost.approx === true;
    }
  }
  return { chat, spend: { ...spend, ...(priced ? { cost: { usd, ...(approx ? { approx: true } : {}) } } : {}) } };
}

/** Where a conversation's `.json` is kept as it was, before its first move. */
export function backupOnce(home, dir, id, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const folder = join(home, dir, `backup-${day}`);
  const target = join(folder, `${id}.json`);
  if (existsSync(target)) return target;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  copyFileSync(join(home, dir, `${id}.json`), target);
  return target;
}
