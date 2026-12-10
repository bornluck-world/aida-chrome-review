import { Router } from 'express';

/**
 * Manage → MCP → "As MCP Server" (D613). Read and changed from any signed-in
 * panel, the web panel's too, tunnel addresses and cloudflared's output
 * included (D621): a web panel that starts a tunnel needs its URL.
 */
export function mcpServerRoutes(ctx) {
  const router = Router();
  const view = (_req) => ctx.mcpServer.view();
  const answer = (req, res, done) => {
    if (done.error) return res.status(400).json({ error: 'invalid_request', detail: done.error });
    res.json({ ...(done.warning ? { warning: done.warning } : {}), ...view(req) });
  };

  router.get('/mcp-server', (req, res) => res.json(view(req)));
  router.put('/mcp-server/local', (req, res) => answer(req, res, ctx.mcpServer.saveLocal(req.body ?? {})));
  router.put('/mcp-server/tunnel', async (req, res) => answer(req, res, await ctx.mcpServer.saveTunnel(req.body ?? {})));
  router.put('/mcp-server/named', async (req, res) => answer(req, res, await ctx.mcpServer.saveNamed(req.body ?? {})));
  router.delete('/mcp-server/named', async (req, res) => answer(req, res, await ctx.mcpServer.removeNamed()));
  router.post('/mcp-server/named/secret', (req, res) => answer(req, res, ctx.mcpServer.renewSecret('named')));
  router.post('/mcp-server/:kind/start', async (req, res) => answer(req, res, await ctx.mcpServer.start(req.params.kind)));
  router.post('/mcp-server/:kind/stop', async (req, res) => answer(req, res, await ctx.mcpServer.stop(req.params.kind)));

  return router;
}
