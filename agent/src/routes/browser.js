import { Router } from 'express';
import { log } from '../logger.js';

/**
 * Tabs, over CDP rather than over the extension's host permissions.
 *
 * Both routes take an optional `port`, because a debug port *is* the browser
 * here — the panel names one when it wants tabs from a browser other than its
 * own, which an extension can never reach.
 */
export function browserRoutes(ctx) {
  const router = Router();

  const failed = (res, err) => {
    log.warn('browser_tabs_failed', { code: err?.code, message: err?.message });
    return res.status(err?.code === 'browser_not_connected' ? 503 : 502).json({
      error: err?.code ?? 'tabs_failed',
      detail: err?.message ?? 'could not read tabs',
    });
  };

  router.get('/browser/tabs', async (req, res) => {
    try {
      res.json(await ctx.browser.list({ port: req.query.port }));
    } catch (err) {
      failed(res, err);
    }
  });

  router.post('/browser/page', async (req, res) => {
    const id = req.body?.id;
    if (id !== undefined && id !== null && typeof id !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'id must be a string' });
    }
    if (req.body?.text !== undefined && typeof req.body.text !== 'boolean') {
      return res.status(400).json({ error: 'invalid_request', detail: 'text must be a boolean' });
    }
    try {
      res.json(await ctx.browser.read({
        port: req.body?.port,
        id: id ?? null,
        // Defaults to including the text, so an older caller keeps what it had.
        text: req.body?.text ?? true,
      }));
    } catch (err) {
      failed(res, err);
    }
  });

  /**
   * Hand the pointer to the user and wait.
   *
   * A cancel comes back as a **200 with `cancelled`**, not an error: pressing
   * Escape is a legitimate answer to "which element?", and a 4xx would make the
   * panel draw a red card for a decision the user made on purpose.
   */
  router.post('/browser/pick', async (req, res) => {
    const id = req.body?.id;
    if (id !== undefined && id !== null && typeof id !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'id must be a string' });
    }
    try {
      res.json(await ctx.browser.pick({ port: req.body?.port, id: id ?? null }));
    } catch (err) {
      failed(res, err);
    }
  });

  /**
   * A picture of the page — a dragged box, or the whole scrolling thing.
   *
   * A cancel is a 200 with `cancelled`, for the reason `/browser/pick` gives.
   */
  router.post('/browser/shot', async (req, res) => {
    const id = req.body?.id;
    const mode = req.body?.mode ?? 'rect';
    if (id !== undefined && id !== null && typeof id !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'id must be a string' });
    }
    if (mode !== 'rect' && mode !== 'page') {
      return res.status(400).json({ error: 'invalid_request', detail: 'mode must be rect or page' });
    }
    try {
      res.json(await ctx.browser.shot({ port: req.body?.port, id: id ?? null, mode }));
    } catch (err) {
      failed(res, err);
    }
  });

  return router;
}
