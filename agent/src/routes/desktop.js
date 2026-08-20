import { Router } from 'express';
import { MODES } from '../desktop/capture.js';
import { log } from '../logger.js';

/**
 * Photographs of the screen, for the panel and only the panel.
 *
 * Nothing here is a tool. A desktop capture takes in whatever is visible —
 * other people's windows, a password manager, a notification — so it happens
 * because a person pressed a button, not because a model decided it wanted to
 * look. A model that wants a screenshot still has to ask for the shell and go
 * through the approval card, which is the right gate for it.
 */
export function desktopRoutes(ctx) {
  const router = Router();

  // 503, not 502, for the three "this machine cannot" answers: nothing failed,
  // the capability is absent. A 502 says the capture was attempted and went
  // wrong, which sends someone looking for a fault that is not there.
  const UNAVAILABLE = new Set(['no_powershell', 'no_capture_shell', 'capture_unsupported']);

  const failed = (res, err) => {
    log.warn('desktop_capture_failed', { code: err?.code, message: err?.message });
    return res.status(UNAVAILABLE.has(err?.code) ? 503 : 502).json({
      error: err?.code ?? 'capture_failed',
      detail: err?.message ?? 'could not capture the screen',
    });
  };

  /** What there is to choose from. One display means the panel offers no choice. */
  router.get('/desktop/monitors', async (_req, res) => {
    try {
      res.json(await ctx.desktop.monitors());
    } catch (err) {
      failed(res, err);
    }
  });

  /**
   * Take one. A cancelled drag is a **200 with `cancelled`**, the same as the
   * browser's — pressing Escape is an answer, not a failure.
   */
  router.post('/desktop/shot', async (req, res) => {
    const mode = req.body?.mode ?? 'desktop';
    const monitor = req.body?.monitor ?? 0;
    if (!MODES.includes(mode)) {
      return res.status(400).json({ error: 'invalid_request', detail: `mode must be one of ${MODES.join(', ')}` });
    }
    if (!Number.isInteger(monitor) || monitor < 0) {
      return res.status(400).json({ error: 'invalid_request', detail: 'monitor must be a non-negative integer' });
    }
    try {
      res.json(await ctx.desktop.shot({ mode, monitor }));
    } catch (err) {
      failed(res, err);
    }
  });

  return router;
}
