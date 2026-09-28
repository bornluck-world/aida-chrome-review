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

  /**
   * A tab hint from the extension, or null.
   *
   * Which tab Chrome last had active in its last-focused window — the one fact
   * CDP cannot see — used only to break a tie between tabs that are all visible.
   */
  const hintOf = (body) => {
    const hint = body?.hint;
    if (!hint || typeof hint !== 'object' || typeof hint.url !== 'string') return null;
    return { url: hint.url, title: typeof hint.title === 'string' ? hint.title : '' };
  };

  /**
   * The same work as a plain route, reported step by step as it happens.
   *
   * Page and Tabs were one request each, and the whole of what the panel could
   * show while they ran was that it was waiting. The wait was real — one tab
   * that will not answer the focus probe holds everything behind it — and it
   * was invisible, so it read as a panel that had hung. These say what is
   * happening, in order, down to which tab has not answered.
   *
   * Server-sent events over POST: `step` frames while it runs, then exactly one
   * `result` or `error`, then the response ends. A client that goes away stops
   * receiving; the work is short and is not cancelled for it.
   */
  const streamed = (work) => async (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const started = Date.now();
    const frame = (event) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const onStep = (text) => frame({ type: 'step', text, ms: Date.now() - started });
    try {
      frame({ type: 'result', data: await work(req, onStep), ms: Date.now() - started });
    } catch (err) {
      log.warn('browser_tabs_failed', { code: err?.code, message: err?.message });
      frame({
        type: 'error',
        error: err?.code ?? 'tabs_failed',
        detail: err?.message ?? 'could not read tabs',
        ms: Date.now() - started,
      });
    }
    res.end();
  };

  router.post('/browser/tabs/stream', streamed((req, onStep) => ctx.browser.list({
    port: req.body?.port,
    onStep,
  })));

  router.post('/browser/page/stream', streamed((req, onStep) => {
    const id = req.body?.id;
    if (id !== undefined && id !== null && typeof id !== 'string') {
      throw Object.assign(new Error('id must be a string'), { code: 'invalid_request' });
    }
    return ctx.browser.read({
      port: req.body?.port,
      id: id ?? null,
      text: req.body?.text ?? true,
      hint: hintOf(req.body),
      onStep,
    });
  }));

  router.get('/browser/tabs', async (req, res) => {
    try {
      res.json(await ctx.browser.list({ port: req.query.port }));
    } catch (err) {
      failed(res, err);
    }
  });

  /** Close a tab from the Tabs picker; the browser is never left with none (D261). */
  router.post('/browser/tabs/close', async (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !id) {
      return res.status(400).json({ error: 'invalid_request', detail: 'id must be a tab id' });
    }
    try {
      const out = await ctx.browser.close({ port: req.body?.port, id });
      log.info('browser_tab_closed', { id, opened: Boolean(out.opened) });
      res.json(out);
    } catch (err) {
      if (err?.code === 'no_tab') return res.status(404).json({ error: err.code, detail: err.message });
      if (err?.code === 'not_a_tab' || err?.code === 'invalid_request') {
        return res.status(400).json({ error: err.code, detail: err.message });
      }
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
        hint: hintOf(req.body),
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
      res.json(await ctx.browser.pick({ port: req.body?.port, id: id ?? null, hint: hintOf(req.body) }));
    } catch (err) {
      failed(res, err);
    }
  });

  /** End the pick that is waiting, as Escape would. A 200 either way. */
  router.post('/browser/pick/cancel', async (_req, res) => {
    res.json(await ctx.browser.cancelPick());
  });

  /**
   * Find a picked element again: its tab to the front, the element scrolled to
   * and outlined, its mark restored if the page had dropped it.
   *
   * `{ found: false }` is a 200 — the element or the tab is gone, which is an
   * answer the panel acts on by removing the tag.
   */
  router.post('/browser/reselect', async (req, res) => {
    const { id, picked } = req.body ?? {};
    if (typeof id !== 'string' || !id) {
      return res.status(400).json({ error: 'invalid_request', detail: 'id must be a string' });
    }
    if (!picked || typeof picked !== 'object' || !Number.isInteger(picked.index)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'picked.index must be a whole number' });
    }
    /*
     * The frame the element was picked in, when it was not the top one.
     *
     * Shape-checked rather than trusted: it comes back from the panel, it is
     * used to choose which document to look in, and `findFrame` takes either an
     * index or a url fragment — so a number where a string was meant silently
     * looks somewhere else.
     */
    if (picked.frame !== undefined) {
      const { frame } = picked;
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
        return res.status(400).json({ error: 'invalid_request', detail: 'picked.frame must be an object' });
      }
      if (!Number.isInteger(frame.index) || frame.index < 0) {
        return res.status(400).json({ error: 'invalid_request', detail: 'picked.frame.index must be a whole number' });
      }
      for (const field of ['url', 'name', 'kind']) {
        if (frame[field] === undefined) continue;
        if (typeof frame[field] !== 'string' || frame[field].length > 2048) {
          return res.status(400).json({ error: 'invalid_request', detail: `picked.frame.${field} must be a string` });
        }
      }
    }
    try {
      res.json(await ctx.browser.reselect({ port: req.body?.port, id, picked }));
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
