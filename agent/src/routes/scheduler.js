import { Router } from 'express';

import { SchedulerError } from '../chat/scheduler.js';

/**
 * A conversation's scheduled tasks (chat/scheduler.js).
 *
 * Every answer carries the task's live state — `queued`, `running` or null —
 * beside what is stored, so a panel can say "Queued" on Send now without a
 * second request. Every change is announced as `scheduler_changed` to
 * everyone with the conversation open, by the scheduler itself, so a change
 * made here and one made by the loop reach a panel the same way.
 */
export function schedulerRoutes(ctx) {
  const router = Router();

  const refuse = (res, err) => {
    if (err instanceof SchedulerError) return res.status(err.status).json({ error: err.code, detail: err.message });
    throw err;
  };
  const handle = (fn) => (req, res) => {
    try {
      return fn(req, res);
    } catch (err) {
      return refuse(res, err);
    }
  };

  router.get('/scheduler', handle((req, res) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    if (!sessionId || !ctx.sessions?.get(sessionId)) {
      return res.status(404).json({ error: 'unknown_conversation', detail: 'No such conversation.' });
    }
    return res.json({ tasks: ctx.scheduler.list(sessionId), limits: ctx.scheduler.limits(), shells: ctx.scheduler.shells() });
  }));

  router.post('/scheduler', handle((req, res) => {
    const { sessionId, kind, text, prompt, shell, showWindow, compactAfter, provider, model, effort, cacheTtl, when, at, cron, enabled, description, after } = req.body ?? {};
    // `after` (D567): the task it runs after, for a next task.
    return res.status(201).json(ctx.scheduler.add({ sessionId, kind, text, prompt, shell, showWindow, compactAfter, provider, model, effort, cacheTtl, when, at, cron, enabled, description, after }));
  }));

  router.patch('/scheduler/:id', handle((req, res) => {
    const patch = {};
    for (const key of ['kind', 'text', 'prompt', 'shell', 'showWindow', 'compactAfter', 'provider', 'model', 'effort', 'cacheTtl', 'when', 'at', 'cron', 'enabled', 'description', 'then']) {
      if (Object.hasOwn(req.body ?? {}, key)) patch[key] = req.body[key];
    }
    return res.json(ctx.scheduler.update(req.params.id, patch));
  }));

  router.post('/scheduler/:id/copy', handle((req, res) => res.status(201).json(ctx.scheduler.copy(req.params.id))));

  router.post('/scheduler/:id/send-now', handle((req, res) => res.json(ctx.scheduler.sendNow(req.params.id))));

  router.delete('/scheduler/:id', handle((req, res) => res.json(ctx.scheduler.remove(req.params.id))));

  return router;
}
