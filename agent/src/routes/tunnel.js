import { Router } from 'express';

/**
 * Manage → Tunnel (D649): the web panel through Cloudflare. Read and changed
 * from any signed-in panel, as Manage → MCP is (D621), one that came in
 * through the tunnel included.
 */
export function tunnelRoutes(ctx) {
  const router = Router();
  const answer = (res, done) => {
    if (done.error) return res.status(400).json({ error: 'invalid_request', detail: done.error });
    res.json({ ...(done.warning ? { warning: done.warning } : {}), ...ctx.tunnel.view() });
  };

  router.get('/tunnel', (_req, res) => res.json(ctx.tunnel.view()));
  router.put('/tunnel', async (req, res) => answer(res, await ctx.tunnel.savePort(req.body?.port)));
  router.put('/tunnel/named', async (req, res) => answer(res, await ctx.tunnel.saveNamed(req.body ?? {})));
  router.delete('/tunnel/named', async (_req, res) => answer(res, await ctx.tunnel.removeNamed()));
  router.post('/tunnel/named/secret', (_req, res) => answer(res, ctx.tunnel.renewSecret()));
  router.post('/tunnel/:kind/start', async (req, res) => answer(res, await ctx.tunnel.start(req.params.kind)));
  router.post('/tunnel/:kind/stop', async (req, res) => answer(res, await ctx.tunnel.stop(req.params.kind)));

  return router;
}
