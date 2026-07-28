import { Router } from 'express';
import { openStream } from '../sse.js';

/**
 * The extension's half of the bridge. Authenticated like every other route —
 * these are just the two endpoints the service worker uses to hold a
 * request channel open.
 */
export function bridgeRoutes(ctx) {
  const router = Router();

  router.get('/bridge/stream', (req, res) => {
    // Which browser this is. Several extensions can be connected at once — one
    // per Chrome instance — and a relay peer lives in a specific one, so
    // requests are addressed rather than broadcast.
    const instance = typeof req.query.instance === 'string' && req.query.instance.trim()
      ? req.query.instance.trim().slice(0, 64)
      : 'default';

    const stream = openStream(req, res, { heartbeatMs: 10_000 });
    const detach = ctx.bridge.attach(stream, { instance });
    stream.send({ type: 'ready', instance });
    req.on('close', detach);
  });

  router.post('/bridge/response', (req, res) => {
    const { id, result, error } = req.body ?? {};
    if (typeof id !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'id is required' });
    }
    const matched = ctx.bridge.settle({ id, result, error });
    res.json({ ok: true, matched });
  });

  return router;
}
