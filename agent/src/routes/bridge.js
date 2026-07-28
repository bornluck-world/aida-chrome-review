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
    const stream = openStream(req, res, { heartbeatMs: 10_000 });
    const detach = ctx.bridge.attach(stream);
    stream.send({ type: 'ready' });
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
