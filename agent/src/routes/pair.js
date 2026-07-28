import { Router } from 'express';
import { originGuard } from '../middleware/origin.js';
import { addPairedOrigin } from '../token.js';
import { log } from '../logger.js';

/**
 * Pairing (§6.3). The one route that hands out the bearer token, so it is
 * fenced three ways: a single-use code, a time window that starts at agent
 * startup, and an origin that must look like a Chrome extension.
 *
 * On success the calling origin is pinned — every later request is checked
 * against it, so pairing narrows the allowlist rather than widening it.
 */
export function pairRoutes(ctx) {
  const router = Router();

  router.post('/pair', originGuard(ctx, { allowUnpaired: true }), (req, res) => {
    const status = ctx.pairing.status();
    if (status !== 'open') {
      log.warn('pair_rejected', { reason: status, origin: req.aidaOrigin });
      return res.status(410).json({ error: `pairing_${status}` });
    }

    const origin = req.aidaOrigin;
    if (!origin) {
      // A pairing request with no Origin isn't a browser extension, and the
      // whole point is to learn which extension to trust.
      return res.status(400).json({ error: 'origin_required' });
    }

    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!ctx.pairing.consume(code)) {
      log.warn('pair_rejected', { reason: 'bad_code', origin });
      return res.status(403).json({ error: 'invalid_code' });
    }

    addPairedOrigin(ctx.config.home, origin);
    ctx.refreshOrigins();
    log.info('paired', { origin });

    return res.json({ token: ctx.token, origin });
  });

  return router;
}
