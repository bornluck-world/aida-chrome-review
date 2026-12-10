import { Router } from 'express';

import { TURN_STATE } from '../chat/turns.js';
import { liveTail, wireMessages } from '../chat/wire.js';
import { workingFor, summaryState } from '../chat/delegate.js';
import { movedTotals } from '../sessions/moved.js';
import { compactionsSpend } from '../chat/spend.js';

const ENDED = new Set([TURN_STATE.DONE, TURN_STATE.STOPPED, TURN_STATE.FAILED]);

/**
 * What a conversation has spent, over every reply it has ever had (D460):
 * each reply's `spend`, summed across its rounds by the chat route (D173).
 * Over the whole archive, compacted lines included, so it only goes up, as
 * the Chat tab's own total does, and its compactions' calls (D620). A local model's figure is how far its
 * sequence moved. Null when nothing was counted.
 */
export function spentOf(session) {
  let input = 0;
  let output = 0;
  let total = 0;
  let replies = 0;
  for (const m of Array.isArray(session?.messages) ? session.messages : []) {
    const s = m?.spend;
    if (!s || typeof s !== 'object') continue;
    const inn = Number.isFinite(s.in) ? s.in : 0;
    const out = Number.isFinite(s.out) ? s.out : 0;
    const counted = inn + out || (Number.isFinite(s.moved) ? s.moved : 0);
    if (!counted) continue;
    input += inn;
    output += out;
    total += counted;
    replies += 1;
  }
  // What moved to the `.jsonl` keeps counting (D583): the totals only go up.
  const moved = movedTotals(session?.compactions).spend;
  input += moved.in;
  output += moved.out;
  total += moved.total;
  replies += moved.replies;
  // And what its compactions spent (D620): each summary is its own model call.
  const compacted = compactionsSpend(session);
  input += compacted.in;
  output += compacted.out;
  total += compacted.total;
  return total ? { in: input, out: output, total, replies, ...(compacted.total ? { compacted: compacted.total } : {}) } : null;
}

/**
 * Manage: every conversation and every scheduled task, in one read.
 *
 * One route rather than `/sessions` plus a `/scheduler` per conversation,
 * because the tab redraws on every `activity` frame and the two halves have to
 * agree — a task's chip on a conversation row and its row in the Scheduler
 * list are the same count. A conversation row carries only what the list
 * draws: no transcript, no instruction, no memory.
 */
export function manageRoutes(ctx) {
  const router = Router();

  router.get('/manage', (_req, res) => {
    const working = new Set(ctx.turns.list().filter((t) => t.sessionId && !ENDED.has(t.state)).map((t) => t.sessionId));
    const tasks = ctx.scheduler?.listAll?.() ?? [];
    const sessions = ctx.sessions.list().map((s) => {
      const own = tasks.filter((t) => t.sessionId === s.id);
      const whole = ctx.sessions.get(s.id);
      const groups = Array.isArray(whole?.compactions) ? whole.compactions : [];
      const tail = whole ? liveTail(whole) : [];
      // Its summary as an agent: being written, or the countdown to it (D458).
      const after = summaryState(ctx, s.id);
      return {
        id: s.id,
        title: s.title,
        provider: s.provider ?? null,
        model: s.model ?? null,
        // The rest of the model row, which the list edits in place (D351).
        effort: s.effort ?? null,
        fast: s.fast === true,
        // Null is the hour, the default (D604).
        cacheTtl: s.cacheTtl === '5m' ? '5m' : null,
        // A summary being written for it, on any device: its Compact waits.
        compacting: ctx.compactions?.busy?.(s.id) === true,
        createdAt: s.createdAt ?? null,
        updatedAt: s.updatedAt ?? null,
        running: working.has(s.id),
        // Held as an agent for another conversation (D444), in memory only:
        // while its task runs (D445, D458).
        workingFor: workingFor(ctx, s.id),
        // Its summary as an agent being written after 10 min idle (D458),
        // and how long is left on the countdown before it (D476).
        idleCompacting: after?.summary === 'idle',
        ...(after?.compactAt ? { compactInMs: Math.max(0, after.compactAt - Date.now()) } : {}),
        // What waits in its queue (D624): messages, scheduled fires and agents'
        // answers for its next turn, and tasks handed to it as an agent.
        waiting: Object.values(ctx.agentQueue?.counts?.(s.id) ?? {}).reduce((n, c) => n + c, 0),
        agents: Array.isArray(s.agents) ? s.agents.length : 0,
        tasks: own.length,
        tasksOn: own.filter((t) => t.enabled !== false).length,
        messageCount: s.messageCount ?? 0,
        // When it was last chatted in, which the list is ordered by (D371).
        chattedAt: s.chattedAt ?? null,
        // Its Compact's state (D371): how often, when last, what is new since,
        // and the compaction route's own `nothing_to_compact` rule, so the
        // button never offers what the agent would refuse.
        compactions: groups.length,
        compactedAt: groups.at(-1)?.at ?? null,
        // Lines of the chat only (D394).
        toCompact: tail.filter((m) => !m.aside).length,
        compactable: tail.length > 0 && wireMessages(whole).length > 0,
        // Tokens spent, over every reply (D460).
        spent: spentOf(whole),
      };
    });
    const titles = new Map(sessions.map((s) => [s.id, s.title]));
    res.json({
      sessions,
      tasks: tasks.map((t) => ({ ...t, sessionTitle: titles.get(t.sessionId) ?? null })),
      now: Date.now(),
    });
  });

  return router;
}
