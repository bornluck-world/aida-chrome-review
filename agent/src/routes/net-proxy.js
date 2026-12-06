import { Router } from 'express';

/**
 * Manage → Net Proxy (D588). Reads from anywhere signed in; changes only
 * from this PC (the remote guard refuses them to a network caller), since
 * turning a proxy on or pointing AIDA's traffic elsewhere is this PC's to
 * decide.
 */
export function netProxyRoutes(ctx) {
  const router = Router();
  const refuse = (res, detail) => res.status(400).json({ error: 'invalid_request', detail });

  router.get('/net-proxy', (req, res) => {
    res.json(ctx.net.view({ local: req.aidaRemote !== true }));
  });

  router.get('/net-proxy/firewall', async (_req, res) => {
    res.json({ lines: await ctx.net.firewallStatus() });
  });

  router.put('/net-proxy/out', async (req, res) => {
    const done = await ctx.net.saveOut(req.body ?? {});
    if (done.error) return refuse(res, done.error);
    res.json({ ...done, ...ctx.net.view() });
  });

  router.put('/net-proxy/in', async (req, res) => {
    const done = await ctx.net.saveIn(req.body ?? {});
    if (done.error) return refuse(res, done.error);
    res.json({ ...done, ...ctx.net.view() });
  });

  /** Check: one request through the proxy, made only when pressed. */
  router.post('/net-proxy/out/check', async (req, res) => {
    res.json(await ctx.net.check(req.body ?? {}));
  });

  router.get('/net-proxy/in/recent', (_req, res) => {
    res.json({ recent: ctx.net.recent(), incoming: ctx.net.view().incoming });
  });

  router.post('/net-proxy/firewall/add', async (_req, res) => {
    res.json(await ctx.net.firewallAdd());
  });

  router.post('/net-proxy/firewall/remove', async (_req, res) => {
    res.json(await ctx.net.firewallRemove());
  });

  return router;
}
