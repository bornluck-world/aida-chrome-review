import { Router } from 'express';
import { originGuard } from '../middleware/origin.js';
import { addPairedOrigin } from '../token.js';
import { log } from '../logger.js';

/**
 * Pairing (§6.3). The one route that hands out the bearer token.
 *
 * For an **unknown** origin it is fenced three ways: a single-use code, a time
 * window that starts at agent startup, and an origin that must look like a
 * Chrome extension. On success the origin is pinned — every later request is
 * checked against it, so pairing narrows the allowlist rather than widening it.
 *
 * For an origin **already pinned**, the code and the window are skipped
 * ([D49](../../../SUMMARIZE.md#d49)). That decision was made once, and the
 * token is one value shared by every client — so a second Chrome profile
 * running the same extension is not a new trust question, only a profile
 * missing its copy. Requiring the code again answered a question nobody was
 * asking, and answered it by making the user restart the agent for a fresh one.
 *
 * What this does not do is let a *new* origin in. A different extension cannot
 * present a pinned origin — Chrome sets it. A non-browser local process can
 * forge the header, but that process can already read the token off disk, so
 * it gains nothing it did not have.
 */
export function pairRoutes(ctx) {
  const router = Router();

  router.post('/pair', originGuard(ctx, { allowUnpaired: true }), (req, res) => {
    const origin = req.aidaOrigin;
    if (!origin) {
      // A pairing request with no Origin isn't a browser extension, and the
      // whole point is to learn which extension to trust.
      return res.status(400).json({ error: 'origin_required' });
    }

    if (ctx.pairedOrigins().includes(origin)) {
      log.info('paired', { origin, known: true });
      return res.json({ token: ctx.token, origin, known: true });
    }

    const status = ctx.pairing.status();
    if (status !== 'open') {
      log.warn('pair_rejected', { reason: status, origin });
      return res.status(410).json({ error: `pairing_${status}` });
    }

    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!code) {
      // The extension's auto-attempt, from an origin never pinned here. Not an
      // attack and not worth a warning — it repeats on every bridge reconnect,
      // and a `pair_rejected` line every 30 seconds would bury the real ones.
      // It is still a refusal: a missing code is not a way around the code.
      return res.status(403).json({ error: 'code_required' });
    }
    if (!ctx.pairing.consume(code)) {
      log.warn('pair_rejected', { reason: 'bad_code', origin });
      return res.status(403).json({ error: 'invalid_code' });
    }

    addPairedOrigin(ctx.config.home, origin);
    ctx.refreshOrigins();
    log.info('paired', { origin, known: false });

    return res.json({ token: ctx.token, origin, known: false });
  });

  return router;
}
