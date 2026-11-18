import { Router } from 'express';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';

import {
  BoardError, fontFile, layerPath, lastBoard, listFonts, readBoard, saveBoard, saveExport, saveFont, saveLayer, checkBoardId, checkLayerId,
} from '../boards.js';
import { recordUsedImages } from '../images-used.js';
import { log } from '../logger.js';

/**
 * A drawboard's own calls (D440), behind the token or the web session like
 * every other: the board, each layer's pixels, what is downloaded from it,
 * and the fonts uploaded for its text. The page itself is served by the web
 * routes, at `/drawboard`.
 */
export function boardRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;

  const fail = (res, err) => {
    if (err instanceof BoardError) return res.status(err.status).json({ error: err.code, detail: err.message });
    if (err?.code === 'aborted' || err?.code === 'ERR_STREAM_PREMATURE_CLOSE') return undefined;
    log.warn('board_failed', { code: err?.code ?? null });
    return res.status(500).json({ error: 'board_failed', detail: err?.message ?? 'unknown error' });
  };
  // Pixels and fonts come as the body itself; a JSON body was already read.
  const rawOnly = (req, res) => {
    if (!req.is('application/json')) return true;
    res.status(415).json({ error: 'invalid_request', detail: 'Send the file itself as the body, not JSON.' });
    return false;
  };
  const send = async (res, path, type) => {
    const info = await stat(path);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', info.size);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(path).pipe(res);
  };

  /* ---------- fonts, before `/boards/:id` ---------- */

  router.get('/boards/fonts', async (_req, res) => {
    try {
      res.json({ fonts: await listFonts(home()) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/boards/fonts', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      const font = await saveFont(typeof req.query.name === 'string' ? req.query.name : '', req, home());
      log.info('board_font_saved', { mediaType: font.mediaType });
      return res.status(201).json(font);
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  router.get('/boards/fonts/:file', async (req, res) => {
    try {
      const font = await fontFile(req.params.file, home());
      if (!font) return res.status(404).json({ error: 'not_found', detail: 'No such font.' });
      return await send(res, font.path, font.mediaType);
    } catch (err) {
      return fail(res, err);
    }
  });

  /* ---------- the board ---------- */

  router.get('/boards/last', async (_req, res) => {
    res.json({ id: await lastBoard(home()) });
  });

  router.get('/boards/:id', async (req, res) => {
    try {
      const board = await readBoard(req.params.id, home());
      const session = ctx.sessions?.get?.(req.params.id) ?? null;
      res.json({ id: req.params.id, ...board, conversation: session ? { id: session.id, title: session.title } : null });
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/boards/:id', async (req, res) => {
    try {
      const board = await saveBoard(req.params.id, req.body, home());
      res.json({ id: req.params.id, ...board, saved: true });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/boards/:id/layers/:layer', async (req, res) => {
    try {
      const path = layerPath(req.params.id, req.params.layer, home());
      return await send(res, path, 'image/png');
    } catch (err) {
      if (err?.code === 'ENOENT') return res.status(404).json({ error: 'not_found', detail: 'This layer has no pixels saved.' });
      return fail(res, err);
    }
  });

  router.put('/boards/:id/layers/:layer', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      checkLayerId(req.params.layer);
      // The layer must be one the saved board has: its board is saved first.
      const board = await readBoard(req.params.id, home());
      if (!board.layers.some((l) => l.id === req.params.layer)) {
        res.set('Connection', 'close');
        return res.status(409).json({ error: 'unknown_layer', detail: 'Save the board with this layer before its pixels.' });
      }
      const bytes = await saveLayer(req.params.id, req.params.layer, req, home());
      return res.json({ ok: true, bytes });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  /**
   * Something downloaded from the board (D440): the page saves it on the
   * device, and sends it here too, kept with the board and listed in
   * Manage → Image under Layer.
   */
  router.post('/boards/:id/exports', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      const id = checkBoardId(req.params.id);
      const name = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim().slice(0, 200) : 'drawboard.png';
      const saved = await saveExport(id, req, home());
      // Recorded by its real path, the one Manage → Image reads it by.
      const real = await realpath(saved.path).catch(() => saved.path);
      recordUsedImages(home(), [{
        real, origin: 'layer', name, mediaType: 'image/png', bytes: saved.bytes, width: saved.width, height: saved.height,
      }], { sessionId: id });
      log.info('board_exported', { bytes: saved.bytes });
      return res.status(201).json({ name, bytes: saved.bytes, width: saved.width ?? null, height: saved.height ?? null });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  return router;
}
