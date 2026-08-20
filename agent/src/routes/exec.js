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

    // A shell the caller named must exist. Refused here rather than resolved
    // to the default, because substituting silently means running a command in
    // a language it was not written in, and the error that produces reads as a
    // broken command rather than as a wrong shell.
    const shell = req.body?.shell ?? null;
    if (shell !== null && (typeof shell !== 'string' || !ctx.shells.found[shell])) {
      return res.status(400).json({
        error: 'unknown_shell',
        detail: `shell must be one of ${ctx.shells.ids.join(', ') || 'none — no shell is installed'}`,
        shells: ctx.shells.ids,
      });
    }

    const job = ctx.jobs.create({ command, shell, origin: 'local' });

    // A denial is not an error — the policy worked. Report it as state so the
    // caller can tell "refused" from "failed".
    if (job.state === STATE.DENIED) {
      return res.status(403).json({ ...ctx.jobs.snapshot(job), error: job.reason });
    }
    if (job.state === STATE.RUNNING) ctx.jobs.start(job);

    // `start` fails a job outright when the machine has no shell at all. A 201
    // carrying a failed job would read as accepted work.
    if (job.state === STATE.FAILED) {
      // The stable code goes in `error` and the prose in `detail`, matching
      // every other route here: a caller branches on the first and shows the
      // second. `job.error` is already the two joined, which is the right shape
      // for a model reading a tool result and the wrong one for a switch.
      return res.status(503).json({ ...ctx.jobs.snapshot(job), error: job.errorCode, detail: job.error });
    }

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
