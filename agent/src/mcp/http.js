import { Router } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { createMcpServer } from './server.js';
import { log } from '../logger.js';

/**
 * Streamable HTTP transport, mounted at /mcp.
 *
 * This is the transport that reopens a listening port to external callers, so
 * it sits behind the same bearer token and origin allowlist as everything
 * else — there is no anonymous MCP access (§12.4.4).
 */
export function mcpHttpRoutes(ctx) {
  const router = Router();
  const sessions = new Map(); // sessionId → transport

  router.all('/mcp', async (req, res) => {
    // Manage → MCP's switch (D613), or `config.mcp.enabled` until it is used.
    const enabled = ctx.mcpServer ? ctx.mcpServer.localEnabled() : ctx.config.mcp?.enabled === true;
    if (!enabled) {
      return res.status(404).json({ error: 'mcp_disabled' });
    }

    try {
      const sessionId = req.get('mcp-session-id');
      let transport = sessionId ? sessions.get(sessionId) : null;

      if (!transport) {
        const clientName = req.body?.params?.clientInfo?.name ?? req.get('x-mcp-client') ?? null;
        const { server } = createMcpServer(ctx, { clientName });

        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => sessions.set(id, transport),
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
        };
        await server.connect(transport);
      }

      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      log.error('mcp_http_failed', { message: err.message });
      if (!res.headersSent) res.status(500).json({ error: 'mcp_error' });
    }
  });

  return router;
}
