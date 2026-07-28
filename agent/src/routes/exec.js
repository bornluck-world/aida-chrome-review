import { Router } from 'express';
import { openStream } from '../sse.js';
import { STATE } from '../shell/jobs.js';

export function execRoutes(ctx) {
  const router = Router();

  router.post('/exec', (req, res) => {
    const command = req.body?.command;
    if (typeof command !== 'string' || !command.trim()) {
      return res.status(400).json({ error: 'invalid_request', detail: 'command must be a non-empty string' });
    }
    if (command.length > 64_000) {
      return res.status(400).json({ error: 'invalid_request', detail: 'command too long' });
    }

    const job = ctx.jobs.create({ command, origin: 'local' });

    // A denial is not an error — the policy worked. Report it as state so the
    // caller can tell "refused" from "failed".
    if (job.state === STATE.DENIED) {
      return res.status(403).json({ ...ctx.jobs.snapshot(job), error: job.reason });
    }
    if (job.state === STATE.RUNNING) ctx.jobs.start(job);

    return res.status(201).json(ctx.jobs.snapshot(job));
  });

  router.get('/exec/:id', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'unknown_job' });
    res.json({ ...ctx.jobs.snapshot(job), output: ctx.jobs.output(job) });
  });

  router.post('/exec/:id/decision', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'unknown_job' });
    if (typeof req.body?.approved !== 'boolean') {
      return res.status(400).json({ error: 'invalid_request', detail: 'approved must be a boolean' });
    }
    const ok = ctx.jobs.decide(job.id, { approved: req.body.approved, by: 'user' });
    if (!ok) return res.status(409).json({ error: 'not_awaiting_approval', state: job.state });
    res.json(ctx.jobs.snapshot(job));
  });

  router.post('/exec/:id/kill', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'unknown_job' });
    const ok = ctx.jobs.kill(job.id);
    res.status(ok ? 200 : 409).json(ctx.jobs.snapshot(job));
  });

  router.get('/exec/:id/stream', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'unknown_job' });

    const stream = openStream(req, res);

    // Replay what already happened before the client attached, so a stream
    // opened a moment late still shows the whole job.
    for (const event of job.buffer) stream.send(event);

    if (job.finishedAt) return stream.close();

    const onEvent = (event) => {
      stream.send(event);
      if (event.type === 'exit' || event.type === 'denied') {
        job.events.off('event', onEvent);
        stream.close();
      }
    };
    job.events.on('event', onEvent);
    req.on('close', () => job.events.off('event', onEvent));
  });

  return router;
}
