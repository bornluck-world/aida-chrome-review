import { log } from '../logger.js';

/**
 * The move of a conversation's older compactions' messages to its `.jsonl`
 * (D583), run under the conversation's compaction lock, so a move at start
 * and a compaction never run on the same conversation together. A
 * conversation already compacting is left alone: its compaction checks it
 * when it ends. Every open panel is told, as a save tells them.
 */
export async function moveOlder(ctx, sessionId) {
  if (!ctx?.sessions?.moveCompacted || !sessionId) return null;
  if (ctx.compactions?.busy?.(sessionId)) return null;
  const held = ctx.compactions?.start?.(null, { sessionId }) ?? null;
  let moved = null;
  try {
    moved = await ctx.sessions.moveCompacted(sessionId);
  } catch (err) {
    log.warn('session_move_failed', { id: sessionId, message: err?.message });
    moved = null;
  } finally {
    if (held) ctx.compactions.done(held);
  }
  if (moved) ctx.live?.announce?.(sessionId, moved.at, null);
  return moved;
}

/** Every visible conversation checked, one at a time (at the agent's start). */
export async function moveOlderAll(ctx) {
  let records = 0;
  for (const { id } of ctx.sessions.list()) {
    const moved = await moveOlder(ctx, id);
    if (moved) records += moved.records;
  }
  return records;
}
