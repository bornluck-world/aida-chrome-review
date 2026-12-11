import { Router } from 'express';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { sep } from 'node:path';

import {
  BoardError, fontFile, layerPath, lastBoard, listFonts, readBoard, saveBoard, saveExport, saveSvgExport, saveFont, saveLayer, checkBoardId, checkLayerId, keepCutPart,
  saveSend, saveMap, saveInput, mapPath, readTray, removeFromTray, readOps, ackOps, boardSummary, notePageLook, setOpResult,
} from '../boards.js';
import { recordUsedImages } from '../images-used.js';
import { log } from '../logger.js';
import { downloadsDir } from '../downloads.js';
import { imageFileName } from '../chat/images.js';
import { generatorRows } from '../chat/board-tools.js';
import { createBoardJobs } from '../board-jobs.js';
import { cannotAsk, findObjects } from '../chat/board-objects.js';

/**
 * A drawboard's own calls (D440), behind the token or the web session like
 * every other: the board, each layer's pixels, what is downloaded from it,
 * and the fonts uploaded for its text. The page itself is served by the web
 * routes, at `/drawboard`.
 */
export function boardRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;
  ctx.boardJobs ??= createBoardJobs(ctx);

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
    // An SVG comes from outside (D622): opened by itself, it runs nothing and reaches nothing.
    if (/svg/.test(type)) res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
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

  /**
   * What a generator can set for one image model (D441): that
   * model's family's column of Settings → Image's table, the values it takes,
   * `count` only where a key draws several (D437).
   */
  router.get('/boards/params', (req, res) => {
    const name = typeof req.query.provider === 'string' ? req.query.provider : '';
    const model = typeof req.query.model === 'string' ? req.query.model : '';
    const found = generatorRows(ctx, name, model);
    if (found.error) return res.status(404).json({ error: 'unknown_model', detail: found.error });
    const { target, family, rows } = found;
    return res.json({ provider: target.name, label: target.label ?? target.name, model, family, rows });
  });

  /** The keys that make maps, splits and SVGs (D622), and about what each costs in dollars, by size. */
  router.get('/boards/drawers', (_req, res) => {
    res.json({ drawers: ctx.boardJobs.drawers(), prices: ctx.boardJobs.prices() });
  });

  /* ---------- the board ---------- */

  router.get('/boards/last', async (_req, res) => {
    res.json({ id: await lastBoard(home()) });
  });

  router.get('/boards/:id', async (req, res) => {
    try {
      const board = await readBoard(req.params.id, home());
      const session = ctx.sessions?.get?.(req.params.id) ?? null;
      res.json({
        id: req.params.id,
        ...board,
        // The agent's own (D441): every picture made for the board, and the model's actions not yet applied.
        tray: readTray(req.params.id, home()).pictures,
        ops: readOps(req.params.id, home()).ops,
        conversation: session ? { id: session.id, title: session.title } : null,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  /** What changed, cheaply, for the open board to look at every few seconds (D441). */
  router.get('/boards/:id/status', (req, res) => {
    try {
      checkBoardId(req.params.id);
      // The page has it open (D454): a drawing asked from the chat waits for it.
      notePageLook(req.params.id);
      const tray = readTray(req.params.id, home());
      const ops = readOps(req.params.id, home());
      res.json({ trayNext: tray.next, trayCount: tray.pictures.length, opsNext: ops.next, opsPending: ops.ops.length });
    } catch (err) {
      fail(res, err);
    }
  });

  /** For the side panel's line under its text box (D439). */
  router.get('/boards/:id/summary', (req, res) => {
    try {
      checkBoardId(req.params.id);
      res.json(boardSummary(req.params.id, home()));
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/boards/:id/tray', (req, res) => {
    try {
      checkBoardId(req.params.id);
      res.json({ pictures: readTray(req.params.id, home()).pictures });
    } catch (err) {
      fail(res, err);
    }
  });

  /** A Tray picture's bytes, for its tile and for adding it to the layers: only one the Tray holds, in downloads. */
  router.get('/boards/:id/tray/:n/picture', async (req, res) => {
    try {
      checkBoardId(req.params.id);
      const picture = readTray(req.params.id, home()).pictures.find((p) => String(p.n) === req.params.n);
      if (!picture?.path) return res.status(404).json({ error: 'not_found', detail: 'No such picture in the Tray.' });
      const real = await realpath(picture.path).catch(() => null);
      const root = await realpath(downloadsDir(home())).catch(() => null);
      if (!real || !root || !real.startsWith(`${root}${sep}`)) return res.status(404).json({ error: 'not_found', detail: 'The picture is no longer in Downloads.' });
      return await send(res, real, picture.mediaType || 'image/png');
    } catch (err) {
      return fail(res, err);
    }
  });

  /** A Tray picture's SVG (D622), where it was made as one. */
  router.get('/boards/:id/tray/:n/svg', async (req, res) => {
    try {
      checkBoardId(req.params.id);
      const picture = readTray(req.params.id, home()).pictures.find((p) => String(p.n) === req.params.n);
      const real = picture?.svg ? await realpath(picture.svg).catch(() => null) : null;
      const root = await realpath(downloadsDir(home())).catch(() => null);
      if (!real || !root || !real.startsWith(`${root}${sep}`)) return res.status(404).json({ error: 'not_found', detail: 'It has no SVG in Downloads.' });
      return await send(res, real, 'image/svg+xml');
    } catch (err) {
      return fail(res, err);
    }
  });

  /** A part Keep my pixels cut out (D633), into Made as Split's are: the PNG as the body, `?part=` what it is, `?of=` the layer it was cut from. */
  router.post('/boards/:id/tray/parts', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      const part = typeof req.query.part === 'string' ? req.query.part : '';
      const added = await keepCutPart(req.params.id, req, {
        part, of: typeof req.query.of === 'string' ? req.query.of : null, fileName: imageFileName(`Split ${part}`, 'image/png'),
      }, home());
      return res.status(201).json({ picture: added });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  /** Out of the Tray; the file stays in Manage → Image and Downloads. */
  router.delete('/boards/:id/tray/:n', (req, res) => {
    try {
      checkBoardId(req.params.id);
      const gone = removeFromTray(req.params.id, Number(req.params.n), home());
      return gone ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found', detail: 'No such picture in the Tray.' });
    } catch (err) {
      return fail(res, err);
    }
  });

  /** The page applied the model's actions up to `upTo`. */
  router.post('/boards/:id/ops/ack', (req, res) => {
    try {
      checkBoardId(req.params.id);
      const upTo = Number(req.body?.upTo);
      if (!Number.isInteger(upTo) || upTo < 0) return res.status(400).json({ error: 'invalid_request', detail: 'upTo is a whole number.' });
      const ops = ackOps(req.params.id, upTo, home());
      return res.json({ opsNext: ops.next, opsPending: ops.ops.length });
    } catch (err) {
      return fail(res, err);
    }
  });

  /**
   * What the page made of an action it drew (D454): `{ ok, error }`, for the
   * chat's call waiting on it. An export answers through its own upload. A
   * split (D622), which is paid for, says `started` first, and goes on only
   * if a call is still `waiting` for it.
   */
  router.post('/boards/:id/ops/:n/result', (req, res) => {
    try {
      checkBoardId(req.params.id);
      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: 'invalid_request', detail: 'n is the number of an action.' });
      const waiting = setOpResult(req.params.id, n, {
        ok: req.body?.ok === true,
        ...(req.body?.started === true ? { started: true } : {}),
        ...(typeof req.body?.error === 'string' ? { error: req.body.error.slice(0, 500) } : {}),
        ...(Number.isInteger(req.body?.drawn) ? { drawn: req.body.drawn } : {}),
        ...(typeof req.body?.group === 'string' ? { group: req.body.group.slice(0, 10) } : {}),
        ...(Array.isArray(req.body?.missing) ? { missing: req.body.missing.slice(0, 12).map((v) => String(v).slice(0, 60)) } : {}),
      });
      return res.json({ ok: true, waiting });
    } catch (err) {
      return fail(res, err);
    }
  });

  /** A ticked layer as it goes to the model, rendered by the page at the board's size (D441). */
  router.put('/boards/:id/send/:name', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      const bytes = await saveSend(req.params.id, req.params.name, req, home());
      return res.json({ ok: true, bytes });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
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

  /* ---------- Nano Banana 3 (D622): maps, splits, SVGs, a layer edited ---------- */

  /** What a job is to be made of, as the page drew it. */
  router.put('/boards/:id/input/:name', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      return res.json({ ok: true, bytes: await saveInput(req.params.id, req.params.name, req, home()) });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  router.get('/boards/:id/maps/:layer/:map', async (req, res) => {
    try {
      return await send(res, mapPath(req.params.id, req.params.layer, req.params.map, home()), 'image/png');
    } catch (err) {
      if (err?.code === 'ENOENT') return res.status(404).json({ error: 'not_found', detail: 'This map has not been made.' });
      return fail(res, err);
    }
  });

  router.put('/boards/:id/maps/:layer/:map', async (req, res) => {
    if (!rawOnly(req, res)) return undefined;
    try {
      return res.json({ ok: true, ...await saveMap(req.params.id, req.params.layer, req.params.map, req, home()) });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  router.get('/boards/:id/jobs', (req, res) => {
    try {
      res.json({ jobs: ctx.boardJobs.list(req.params.id) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/boards/:id/jobs', async (req, res) => {
    try {
      res.status(202).json({ job: await ctx.boardJobs.start(req.params.id, req.body ?? {}) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/boards/:id/jobs/:job', (req, res) => {
    try {
      res.json({ job: ctx.boardJobs.get(req.params.id, req.params.job) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/boards/:id/jobs/:job', (req, res) => {
    try {
      res.json({ job: ctx.boardJobs.stop(req.params.id, req.params.job) });
    } catch (err) {
      fail(res, err);
    }
  });

  /* ---------- Find them (D630): the objects in a picture, named by the chat's own model ---------- */

  /** Who would be asked, and why not. */
  router.get('/boards/:id/objects', (req, res) => {
    try {
      checkBoardId(req.params.id);
      const session = ctx.sessions?.get?.(req.params.id) ?? null;
      let provider = null;
      try {
        provider = session ? ctx.providers.resolve(session.provider) : null;
      } catch { /* gone: said below */ }
      const model = session ? (session.model ?? provider?.model ?? null) : null;
      const why = !session ? cannotAsk(null) : !provider ? 'This chat’s model cannot be reached.' : cannotAsk(provider);
      res.json({ model, why });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/boards/:id/objects', async (req, res) => {
    const stop = new AbortController();
    res.on('close', () => { if (!res.writableEnded) stop.abort(); });
    try {
      const body = req.body ?? {};
      res.json(await findObjects(ctx, req.params.id, { layer: body.layer, part: body.part === true, of: typeof body.of === 'string' ? body.of : null, signal: stop.signal }));
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/boards/:id/jobs/:job/files/:name', async (req, res) => {
    try {
      const { path, mediaType } = ctx.boardJobs.file(req.params.id, req.params.job, req.params.name);
      return await send(res, path, mediaType);
    } catch (err) {
      if (err?.code === 'ENOENT') return res.status(404).json({ error: 'not_found', detail: 'That file is gone.' });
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
      const asked = typeof req.query.name === 'string' ? req.query.name.trim().slice(0, 200) : '';
      // An SVG (D622) is kept in Downloads: no picture AIDA shows.
      if ((req.get('content-type') ?? '').startsWith('image/svg+xml')) {
        const name = asked || 'drawboard.svg';
        const saved = await saveSvgExport(id, req, name, home());
        log.info('board_exported', { bytes: saved.bytes });
        return res.status(201).json({ name, bytes: saved.bytes, width: null, height: null });
      }
      const name = asked || 'drawboard.png';
      const saved = await saveExport(id, req, home());
      // Recorded by its real path, the one Manage → Image reads it by.
      const real = await realpath(saved.path).catch(() => saved.path);
      recordUsedImages(home(), [{
        real, origin: 'layer', name, mediaType: 'image/png', bytes: saved.bytes, width: saved.width, height: saved.height,
      }], { sessionId: id });
      log.info('board_exported', { bytes: saved.bytes });
      // An export the chat asked for (D454): its path back to the call waiting on it.
      const op = Number(req.query.op);
      if (Number.isInteger(op) && op > 0) {
        setOpResult(id, op, { ok: true, export: { path: real, name, bytes: saved.bytes, width: saved.width ?? null, height: saved.height ?? null } });
      }
      return res.status(201).json({ name, bytes: saved.bytes, width: saved.width ?? null, height: saved.height ?? null });
    } catch (err) {
      res.set('Connection', 'close');
      return fail(res, err);
    }
  });

  return router;
}
