import { Router } from 'express';
import { openStream } from '../sse.js';

export function flowRoutes(ctx) {
  const router = Router();

  router.get('/flow', (_req, res) => res.json({
    runs: ctx.flow.list(),
    // What the Start form may offer. Sent with the runs rather than fetched
    // separately because the panel already polls this — and because a picker
    // built from a hardcoded list is one that offers a shell the machine does
    // not have, which is a run that fails at `shell_not_found` after the setup
    // prompt has already been typed into somebody's conversation.
    shells: ctx.shells.list(),
    defaultShell: ctx.shells.defaultId,
  }));

  router.post('/flow/start', async (req, res) => {
    try {
      const instance = typeof req.body?.instance === 'string'
        ? req.body.instance.trim().slice(0, 64)
        : null;
      const run = await ctx.flow.start({
        site: req.body?.site ?? 'chatgpt',
        mode: req.body?.mode ?? 'approve',
        instance,
        // Null means "this machine's default", which is the common case and the
        // one a panel that has never heard of shells still produces.
        shell: typeof req.body?.shell === 'string' ? req.body.shell : null,
        visiblePowerShell: req.body?.visiblePowerShell ?? ctx.config.visiblePowerShell,
        keepAwake: req.body?.keepAwake ?? ctx.config.flowKeepAwake,
        resultAsFile: req.body?.resultAsFile ?? ctx.config.flowResultAsFile,
      });
      res.status(201).json(ctx.flow.snapshot(run));
    } catch (err) {
      const status = err.code === 'flow_already_active' ? 409
        : err.code === 'flow_mode_not_allowed' ? 403
          : err.code === 'conversation_required' ? 409
          : err.code === 'shell_not_found' ? 400
          : err.code?.startsWith('invalid_') ? 400
            : 503;
      res.status(status).json({ error: err.code ?? 'flow_start_failed', detail: err.message });
    }
  });

  /**
   * Detect the conversation on the active ChatGPT tab, without starting a run.
   *
   * POST rather than GET because it carries `instance`, and the extension
   * proxies panel calls through a strict `/^[a-zA-Z0-9/_-]*$/` path allowlist
   * that rejects `?instance=`. Loosening that guard to gain a query string
   * would be the wrong trade — it fronts a proxy that forwards what it is
   * handed. Registered above `/flow/:id` so the literal segment cannot be read
   * as a run id if that route ever gains a POST.
   */
  router.post('/flow/conversation', async (req, res) => {
    const instance = typeof req.body?.instance === 'string'
      ? req.body.instance.trim().slice(0, 64)
      : null;
    try {
      res.json(await ctx.flow.detectConversation({ site: req.body?.site ?? 'chatgpt', instance }));
    } catch (err) {
      const status = err.code === 'unknown_site' ? 400
        : err.code === 'permission_not_granted' ? 403
          : err.code === 'not_chatgpt_tab' || err.code === 'site_layout_changed' ? 409
            : 503;
      res.status(status).json({ error: err.code ?? 'detect_failed', detail: err.message });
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
      // Optional mode and window changes, applied while the run is still paused.
      const mode = typeof req.body?.mode === 'string' ? req.body.mode : null;
      const visiblePowerShell = typeof req.body?.visiblePowerShell === 'boolean'
        ? req.body.visiblePowerShell
        : null;
      const run = await ctx.flow.resume(req.params.id, { mode, visiblePowerShell });
      if (!run) return res.status(404).json({ error: 'unknown_flow' });
      res.json(ctx.flow.snapshot(run));
    } catch (err) {
      const status = err.code === 'flow_mode_not_allowed' ? 403
        : err.code?.startsWith('invalid_') ? 400
          : 409;
      res.status(status).json({ error: err.code ?? 'resume_failed', detail: err.message });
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
