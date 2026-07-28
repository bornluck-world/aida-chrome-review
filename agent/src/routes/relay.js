import { Router } from 'express';
import { openStream } from '../sse.js';

/**
 * Relay control surface (D4).
 *
 * Deliberately out-of-band from the peers themselves: you cannot click Stop
 * inside a chat UI that is mid-generation on AIDA's behalf, so the controls
 * live here and in the panel/portal instead.
 */
export function relayRoutes(ctx) {
  const router = Router();

  const guard = (req, res) => {
    if (!ctx.config.relay?.enabled) {
      res.status(404).json({ error: 'relay_disabled', detail: 'Set relay.enabled in ~/.aida/config.json.' });
      return false;
    }
    return true;
  };

  router.post('/relay', (req, res) => {
    if (!guard(req, res)) return;

    const { peers, opener, goal, limits, conversations } = req.body ?? {};
    if (typeof goal !== 'string' || !goal.trim()) {
      return res.status(400).json({ error: 'invalid_request', detail: 'goal is required' });
    }
    try {
      // `conversations` seeds each peer's chat id, so a run can continue an
      // existing conversation instead of always opening a new one.
      const run = ctx.relay.start({ peers, opener, goal, limits, conversations });
      res.status(201).json(ctx.relay.snapshot(run));
    } catch (err) {
      res.status(400).json({ error: err.code ?? 'invalid_request', detail: err.message });
    }
  });

  router.get('/relay', (req, res) => res.json({ runs: ctx.relay.list() }));

  /**
   * Probe each site adapter against the live page.
   *
   * Selectors are the most fragile thing in the relay and the one part that
   * cannot be covered by tests — third-party markup changes on someone else's
   * schedule. This makes that risk checkable on demand instead of surfacing
   * as a stalled run.
   */
  router.get('/relay/sites', async (req, res) => {
    if (!guard(req, res)) return;

    let sites;
    try {
      sites = await ctx.relayTransport.call('webchat.sites', {}, { timeoutMs: 10_000 });
    } catch (err) {
      return res.status(503).json({ error: err.code ?? 'browser_unavailable', detail: err.message });
    }

    const results = await Promise.all(
      sites.map(async (site) => {
        // Three distinct failures, three distinct reasons. Collapsing them
        // into one costs a debugging cycle every time.
        if (site.backendUnavailable) {
          // Name the browser. With several extensions attached, "the extension
          // backend failed" does not say which one you need to go and fix.
          return {
            ...site,
            ready: false,
            reason: site.instance
              ? `extension_not_connected:${site.instance}`
              : `${site.via}_backend_unavailable`,
          };
        }
        if (!site.granted) {
          // Over CDP 'granted' means the instance was reachable — there is no
          // permission to grant there.
          return {
            ...site,
            ready: false,
            reason: site.via === 'cdp' ? 'browser_not_connected' : 'permission_not_granted',
          };
        }
        if (!site.tabOpen) return { ...site, ready: false, reason: 'no_tab' };
        try {
          const probe = await ctx.relayTransport.call('webchat.probe', { site: site.id }, { timeoutMs: 15_000 });
          return {
            ...site,
            ready: Boolean(probe.ready),
            reason: probe.ready ? null : 'site_layout_changed',
            found: { composer: probe.composer, send: probe.send },
          };
        } catch (err) {
          return { ...site, ready: false, reason: err.code ?? 'probe_failed' };
        }
      }),
    );

    res.json({ sites: results });
  });

  router.get('/relay/:id', (req, res) => {
    const run = ctx.relay.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'unknown_run' });
    res.json(ctx.relay.snapshot(run));
  });

  for (const [path, fn] of [
    ['pause', (id) => ctx.relay.pause(id)],
    ['resume', (id, body) => ctx.relay.resume(id, { steer: body?.steer })],
    ['stop', (id) => ctx.relay.stop(id)],
    ['end', (id) => ctx.relay.end(id)],
  ]) {
    router.post(`/relay/:id/${path}`, async (req, res) => {
      const run = ctx.relay.get(req.params.id);
      if (!run) return res.status(404).json({ error: 'unknown_run' });
      const ok = await fn(req.params.id, req.body);
      res.status(ok ? 200 : 409).json(ctx.relay.snapshot(run));
    });
  }

  router.get('/relay/:id/stream', (req, res) => {
    const run = ctx.relay.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'unknown_run' });

    const stream = openStream(req, res);
    // Replay the transcript so a late viewer still sees the whole exchange.
    for (const entry of run.transcript) stream.send({ type: 'turn', ...entry });
    if (run.endedAt) return stream.close();

    const onEvent = (event) => {
      stream.send(event);
      if (event.type === 'ended') {
        run.events.off('event', onEvent);
        stream.close();
      }
    };
    run.events.on('event', onEvent);
    req.on('close', () => run.events.off('event', onEvent));
  });

  return router;
}
