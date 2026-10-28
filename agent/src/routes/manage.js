import { Router } from 'express';

import { TURN_STATE } from '../chat/turns.js';

const ENDED = new Set([TURN_STATE.DONE, TURN_STATE.STOPPED, TURN_STATE.FAILED]);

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
      return {
        id: s.id,
        title: s.title,
        provider: s.provider ?? null,
        model: s.model ?? null,
        // The rest of the model row, which the list edits in place (D351).
        effort: s.effort ?? null,
        fast: s.fast === true,
        cacheTtl: s.cacheTtl === '1h' ? '1h' : null,
        // A summary being written for it, on any device: its Compact waits.
        compacting: ctx.compactions?.busy?.(s.id) === true,
        createdAt: s.createdAt ?? null,
        updatedAt: s.updatedAt ?? null,
        running: working.has(s.id),
        agents: Array.isArray(s.agents) ? s.agents.length : 0,
        tasks: own.length,
        tasksOn: own.filter((t) => t.enabled !== false).length,
        messageCount: s.messageCount ?? 0,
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
