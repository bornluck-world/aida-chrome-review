import { Router } from 'express';
import { openStream } from '../sse.js';

export function flowRoutes(ctx) {
  const router = Router();

  router.get('/flow', (_req, res) => res.json({ runs: ctx.flow.list() }));

  router.post('/flow/start', async (req, res) => {
    try {
      const instance = typeof req.body?.instance === 'string'
        ? req.body.instance.trim().slice(0, 64)
        : null;
      const run = await ctx.flow.start({
        mode: req.body?.mode ?? 'approve',
        instance,
        visiblePowerShell: req.body?.visiblePowerShell ?? ctx.config.visiblePowerShell,
      });
      res.status(201).json(ctx.flow.snapshot(run));
    } catch (err) {
      const status = err.code === 'flow_already_active' ? 409
        : err.code === 'flow_mode_not_allowed' ? 403
          : err.code === 'conversation_required' ? 409
          : err.code?.startsWith('invalid_') ? 400
            : 503;
      res.status(status).json({ error: err.code ?? 'flow_start_failed', detail: err.message });
    }
  });

  router.get('/flow/:id', (req, res) => {
    const run = ctx.flow.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'unknown_flow' });
    res.json(ctx.flow.snapshot(run));
  });

  router.get('/flow/:id/stream', (req, res) => {
    const run = ctx.flow.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'unknown_flow' });
    const stream = openStream(req, res, { heartbeatMs: 10_000 });
    stream.send({ type: 'snapshot', run: ctx.flow.snapshot(run) });
    const onEvent = (event) => stream.send(event);
    run.events.on('event', onEvent);
    req.on('close', () => run.events.off('event', onEvent));
  });

  for (const action of ['pause', 'stop']) {
    router.post(`/flow/:id/${action}`, (req, res) => {
      const run = ctx.flow[action](req.params.id);
      if (!run) return res.status(404).json({ error: 'unknown_flow' });
      res.json(ctx.flow.snapshot(run));
    });
  }

  router.post('/flow/:id/resume', async (req, res) => {
    try {
      const run = await ctx.flow.resume(req.params.id);
      if (!run) return res.status(404).json({ error: 'unknown_flow' });
      res.json(ctx.flow.snapshot(run));
    } catch (err) {
      res.status(409).json({ error: err.code ?? 'resume_failed', detail: err.message });
    }
  });

  router.post('/flow/:id/decision', (req, res) => {
    const run = ctx.flow.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'unknown_flow' });
    if (typeof req.body?.approved !== 'boolean') {
      return res.status(400).json({ error: 'invalid_request', detail: 'approved must be boolean' });
    }
    if (!run.currentJobId) return res.status(409).json({ error: 'no_pending_approval' });
    const ok = ctx.jobs.decide(run.currentJobId, { approved: req.body.approved, by: 'flow_user' });
    if (!ok) return res.status(409).json({ error: 'not_awaiting_approval', state: run.state });
    res.json(ctx.flow.snapshot(run));
  });

  return router;
}
