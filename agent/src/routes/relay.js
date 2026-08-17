import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { openStream } from '../sse.js';
import { persistSiteInstance } from '../config.js';
import { log } from '../logger.js';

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
      res.status(404).json({ error: 'relay_disabled', detail: 'Set relay.enabled in config.json.' });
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
  /**
   * The last reply currently on a site's page, without sending anything.
   *
   * Lets a run be seeded from a conversation already in progress: you have
   * been talking to one peer, and you want the other to pick that thread up.
   * Typing the message back in by hand is both tedious and lossy.
   *
   * Read through the same `webchat.poll` the relay itself uses, with a zeroed
   * baseline, so the text is extracted exactly as a relayed turn would be —
   * a separate read path would be free to disagree with the relay about what
   * the reply even is, which is the whole class of bug `text` selectors exist
   * to close ([D23](../../../SUMMARIZE.md#d23)).
   */
  //
  // The site is a **path segment, not a query parameter**, because the
  // extension proxies the panel's calls through a strict `/^[a-zA-Z0-9/_-]*$/`
  // path allowlist — `?site=` is rejected by it. Loosening that allowlist to
  // gain a query string would be the wrong trade: it guards a proxy that
  // forwards whatever it is handed to the agent.
  router.get('/relay/last/:site', async (req, res) => {
    if (!guard(req, res)) return;

    const site = req.params.site;
    if (!site) return res.status(400).json({ error: 'invalid_request', detail: 'site is required' });

    try {
      const state = await ctx.relayTransport.call(
        'webchat.poll',
        { site, before: { count: 0, text: '' } },
        { timeoutMs: 20_000 },
      );
      res.json({
        site,
        text: state.text ?? '',
        // Pass the id back so the caller can pin the run to this conversation
        // rather than starting the peer off in a fresh one.
        conversationId: state.conversationId ?? null,
        generating: Boolean(state.generating),
      });
    } catch (err) {
      res.status(503).json({ error: err.code ?? 'browser_unavailable', detail: err.message });
    }
  });

  /**
   * Open one model site on demand in the browser that owns that peer.
   *
   * Startup deliberately opens no chat sites. The Models tab calls this route
   * only when the user clicks a model name, and the routed transport ensures a
   * second-browser or CDP-backed peer opens in the correct browser.
   */
  router.post('/relay/open/:site', async (req, res) => {
    const site = req.params.site;
    if (!site) return res.status(400).json({ error: 'invalid_request', detail: 'site is required' });

    try {
      const opened = await ctx.relayTransport.call(
        'webchat.open',
        { site },
        { timeoutMs: 10_000 },
      );
      res.json(opened);
    } catch (err) {
      res.status(503).json({ error: err.code ?? 'browser_unavailable', detail: err.message });
    }
  });

  /**
   * Re-point one site at a different browser.
   *
   * Mutated **in place**: `createRelayTransport` captured `config.relay.sites`
   * by reference at startup, so setting a key on that same object takes effect
   * on the next call. Replacing `config.relay.sites` wholesale would leave the
   * transport holding the old object and the change would appear to do nothing.
   *
   * Also written back to config.json, because config is read at startup only
   * and a setting that silently reverts on restart is worse than one that
   * cannot be changed at all. A failed write is reported, not swallowed — the
   * change is live either way, and the caller needs to know it will not last.
   */
  router.post('/relay/site/:site/instance', (req, res) => {
    const site = req.params.site;
    const instance = typeof req.body?.instance === 'string'
      ? req.body.instance.trim().slice(0, 64)
      : '';
    if (!instance) {
      return res.status(400).json({ error: 'invalid_request', detail: 'instance is required' });
    }

    ctx.config.relay ??= {};
    ctx.config.relay.sites ??= {};
    const entry = ctx.config.relay.sites[site] ?? {};
    ctx.config.relay.sites[site] = { ...entry, via: entry.via ?? 'extension', instance };

    let persisted = true;
    let detail = null;
    try {
      persistSiteInstance({ site, instance, configFile: ctx.config.configFile });
    } catch (err) {
      persisted = false;
      detail = err.message;
      log.warn('relay_site_instance_not_persisted', { site, instance, error: err.message });
    }
    res.json({ site, instance, persisted, detail });
  });

  router.get('/relay/sites', async (req, res) => {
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
            reason: probe.ready ? null : probe.loggedOut ? 'login_required' : 'site_layout_changed',
            found: { composer: probe.composer, send: probe.send },
          };
        } catch (err) {
          return { ...site, ready: false, reason: err.code ?? 'probe_failed' };
        }
      }),
    );

    res.json({ sites: results });
  });

  /**
   * Ping-pong between two attached browsers.
   *
   * Answers one question the rest of this surface cannot: **is the browser leg
   * itself working?** `/relay/sites` probes chat-UI selectors, and a relay turn
   * exercises the transport, both browsers, a site adapter, and a third-party
   * model at once — so when a turn fails, the transport is guilty until proven
   * innocent and proving it took manual poking every time.
   *
   * This is a genuine round trip rather than two independent pings: the nonce
   * goes out to A, and what comes back is carried to B, which reports the hop
   * it came from. That distinguishes "both browsers are attached" from "both
   * browsers are attached *and* addressable as distinct peers" — the second is
   * what a relay actually needs, and the bug that motivated addressing
   * ([D15](../../../SUMMARIZE.md#d15)) looked fine under the first.
   */
  router.post('/relay/ping', async (req, res) => {
    const attached = ctx.bridge.instances();
    const from = typeof req.body?.from === 'string' ? req.body.from : attached[0];
    const to = typeof req.body?.to === 'string' ? req.body.to : attached.find((name) => name !== from);

    if (!from || !to || from === to) {
      return res.status(409).json({
        error: 'need_two_browsers',
        detail: `Ping-pong needs two distinct browsers. Connected: ${attached.join(', ') || 'none'}.`,
        attached,
      });
    }

    const nonce = randomUUID().slice(0, 8);
    const hops = [];
    const startedAt = Date.now();

    try {
      for (const [instance, params] of [
        [from, { nonce }],
        // The second hop carries the first browser's own answer, so a pass
        // means data actually crossed between them rather than each merely
        // being reachable from here.
        [to, { nonce, from }],
      ]) {
        const t0 = Date.now();
        const reply = await ctx.bridge.call('ping', params, { instance, timeoutMs: 8_000 });
        hops.push({
          instance,
          reportedAs: reply?.instance ?? null,
          nonceEchoed: reply?.nonce === nonce,
          from: reply?.from ?? null,
          tabs: reply?.tabs ?? null,
          ms: Date.now() - t0,
        });
      }
    } catch (err) {
      return res.status(503).json({
        error: err.code ?? 'ping_failed',
        detail: err.message,
        hops,
        nonce,
      });
    }

    // A browser reporting a name other than the one it was addressed by means
    // the routing table and the browsers disagree, which is exactly the state
    // that sends a prompt to the wrong peer.
    const misrouted = hops.filter((hop) => hop.reportedAs && hop.reportedAs !== hop.instance);
    const ok = hops.length === 2
      && hops.every((hop) => hop.nonceEchoed)
      && hops[1].from === from
      && misrouted.length === 0;

    res.json({
      ok,
      nonce,
      from,
      to,
      hops,
      roundTripMs: Date.now() - startedAt,
      ...(misrouted.length ? { misrouted: misrouted.map((h) => `${h.instance} reports as ${h.reportedAs}`) } : {}),
    });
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
