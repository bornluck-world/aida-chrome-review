import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { extname } from 'node:path';

import { readIndex, readHidden, uploadPath, hideUpload } from '../uploads.js';
import { readDownloads, downloadPath, removeDownload } from '../downloads.js';
import { PREVIEW_INLINE_BYTES, headOf, previewType, wholeOf } from './files.js';
import { shownRecord, reachShown, kindOf } from '../chat/show.js';
import { isSessionId } from '../sessions/store.js';
import { imageDimensions } from '../chat/image-dims.js';
import { readUsedImages } from '../images-used.js';
import { log } from '../logger.js';

/**
 * Manage → Files: what is in `.aida/uploads/`, for the person to look through.
 *
 * Every file is named by its **stored name**, and a stored name reaches the
 * disk only through `uploadPath`, which answers for a key the index holds and
 * nothing else. No path is ever taken from a request.
 *
 * Previews follow `/files/preview` (D328): an image whose bytes agree with its
 * name, text (always sent as text, so an `.html` is shown and never run), or a
 * PDF, as base64 for a blob in a new tab. Any size since D433: past
 * `PREVIEW_INLINE_BYTES` a preview answers with its facts and a one-use link,
 * fetched by the panel itself as a download is.
 *
 * Delete hides, as a conversation's does: the file stays on the disk and in
 * the index, and leaves the list (`hidden.json`).
 *
 * A download is any size up to the 1 GB an upload can be, so it does not cross
 * as base64. The panel asks for a link — a random ticket, good for one use
 * within a minute — and the browser fetches that as a plain download. The
 * extension cannot put its bearer token on a navigation, and a token in a URL
 * would end up in history; a ticket that is spent on first use is neither.
 *
 * **Downloads** (D390) sit beside: what `pack_files` and `generate_image`
 * (D396) made, in `.aida/downloads/`, listed with the conversation that asked,
 * previewed and downloaded as uploads are, and deleted for real — it is a copy
 * the agent made, not something the person brought.
 *
 * **Shown files** (D392): what `show_files` put in a chat, read from where
 * they are. Only a path a conversation recorded as shown, and only while it
 * still resolves to the same real file outside the agent's own folder;
 * anything else answers `unloaded`, which the card draws empty.
 */

/** How long a download link is good for: long enough to be clicked, no longer. */
export const LINK_TTL_MS = 60_000;

/** A PDF by its name and its first bytes, the one kind shown here and not in `/files/preview`. */
function isPdf(path, head) {
  return extname(path).toLowerCase() === '.pdf' && head.subarray(0, 5).toString('latin1') === '%PDF-';
}

/** `filename` for a header: ASCII as a fallback, the real name as `filename*`. */
function disposition(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]|["\\]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Which conversations have this upload in a message, by its stored name.
 *
 * The index records no conversation, and an attachment is a line of text that
 * carries the file's path, so the transcripts are where the answer is. Read
 * from memory, where every conversation already is.
 */
function transcriptsOf(ctx) {
  return ctx.sessions.list().map((s) => ({
    id: s.id,
    title: s.title,
    // And the messages moved to its `.jsonl` (D583).
    text: JSON.stringify(ctx.sessions.get(s.id)?.messages ?? []) + JSON.stringify(ctx.sessions.allMovedLines?.(s.id) ?? []),
  }));
}

export function uploadRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;
  /**
   * ticket → what it fetches, and when it expires. Spent on first use. `kind`
   * is `upload` or `download` (`stored`), `image` (a recorded `path`, D432),
   * `shown` (a `record`), or `file` (an attached `path` and its `name`, D433).
   */
  const links = new Map();
  const issueLink = (entry) => {
    sweep();
    const id = randomBytes(24).toString('hex');
    const expires = Date.now() + LINK_TTL_MS;
    links.set(id, { ...entry, expires });
    return { path: `/uploads/download/${id}`, expires };
  };
  const ticket = (kind, stored) => issueLink({ kind, stored });

  const sweep = (now = Date.now()) => {
    for (const [ticket, link] of links) if (link.expires <= now) links.delete(ticket);
  };

  /** The upload a request names, or a 404 answered for it. */
  const named = (req, res) => {
    const path = uploadPath(req.params.stored, home());
    if (!path) res.status(404).json({ error: 'not_found', detail: 'No upload by that name.' });
    return path;
  };

  router.get('/uploads', async (_req, res) => {
    const index = readIndex(home());
    const hidden = readHidden(home());
    const transcripts = transcriptsOf(ctx);
    const files = (await Promise.all(Object.entries(index).filter(([stored]) => !hidden.has(stored)).map(async ([stored, name]) => {
      const path = uploadPath(stored, home());
      if (!path) return null;
      let info = null;
      try {
        info = await stat(path);
      } catch { /* gone from the disk: listed as missing, so it can be cleared */ }
      return {
        stored,
        name: typeof name === 'string' && name ? name : stored,
        path,
        ext: extname(stored).replace(/^\./, '').toLowerCase() || null,
        bytes: info?.size ?? null,
        at: info ? Math.round(info.mtimeMs) : null,
        missing: !info,
        usedIn: transcripts.filter((t) => t.text.includes(stored)).map(({ id, title }) => ({ id, title })),
      };
    }))).filter(Boolean);
    // Newest first; a missing one has no time and goes last.
    files.sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.stored.localeCompare(b.stored));
    res.json({ files, totalBytes: files.reduce((sum, f) => sum + (f.bytes ?? 0), 0) });
  });

  /**
   * A file's bytes for a preview, as `/files/preview` sends them (D328): a
   * picture, text or a PDF, base64. An upload's, and a download's since a
   * made picture is one (D396). Any size since D433: what it is comes from
   * its first bytes, and past `PREVIEW_INLINE_BYTES` the answer is its facts
   * and a one-use `path` (`link`, the ticket's entry) the panel fetches it from.
   */
  const sendPreview = async (res, path, name, event, link) => {
    const missing = (err) => {
      const gone = err?.code === 'ENOENT';
      return res.status(gone ? 404 : 502).json({
        error: gone ? 'missing' : 'read_failed',
        detail: gone ? `${name} is no longer on the disk.` : `Could not read ${name}: ${err?.message ?? 'unknown error'}`,
      });
    };
    let info;
    let head;
    try {
      info = await stat(path);
      head = await headOf(path);
    } catch (err) {
      return missing(err);
    }
    const mediaType = isPdf(path, head) ? 'application/pdf' : previewType(path, head);
    if (!mediaType) {
      return res.status(415).json({ error: 'not_previewable', detail: `${name} is not a picture, text or a PDF; download it instead.` });
    }
    if (info.size > PREVIEW_INLINE_BYTES) {
      log.info(event, { bytes: info.size, kind: mediaType.split('/')[0], linked: true });
      return res.json({ name, mediaType, bytes: info.size, path: issueLink(link).path });
    }
    let bytes;
    try {
      bytes = await wholeOf(path);
    } catch (err) {
      return missing(err);
    }
    log.info(event, { bytes: bytes.length, kind: mediaType.split('/')[0] });
    return res.json({ name, mediaType, bytes: bytes.length, data: bytes.toString('base64') });
  };

  router.post('/uploads/:stored/preview', async (req, res) => {
    const path = named(req, res);
    if (!path) return undefined;
    return sendPreview(res, path, readIndex(home())[req.params.stored] || req.params.stored, 'upload_preview', { kind: 'upload', stored: req.params.stored });
  });

  router.post('/uploads/:stored/link', (req, res) => {
    if (!named(req, res)) return undefined;
    return res.json(ticket('upload', req.params.stored));
  });

  /** Manage → Files → Downloads (D390): every pack, newest first, with the conversation that asked. */
  router.get('/downloads', async (_req, res) => {
    const index = readDownloads(home());
    const files = (await Promise.all(Object.entries(index).map(async ([stored, line]) => {
      const path = downloadPath(stored, home());
      if (!path) return null;
      let info = null;
      try {
        info = await stat(path);
      } catch { /* gone from the disk: listed as missing, so it can be cleared */ }
      const session = typeof line.sessionId === 'string' ? ctx.sessions.get(line.sessionId) : null;
      return {
        stored,
        name: typeof line.name === 'string' && line.name ? line.name : stored,
        path,
        ext: extname(stored).replace(/^\./, '').toLowerCase() || null,
        kind: line.kind === 'zip' || line.kind === 'image' ? line.kind : 'file',
        files: Number.isFinite(line.files) ? line.files : null,
        skipped: Number.isFinite(line.skipped) ? line.skipped : 0,
        sources: Array.isArray(line.sources) ? line.sources.filter((s) => typeof s === 'string') : [],
        bytes: info?.size ?? null,
        at: Number.isFinite(line.at) ? line.at : (info ? Math.round(info.mtimeMs) : null),
        missing: !info,
        conversation: session ? { id: session.id, title: session.title } : null,
      };
    }))).filter(Boolean);
    files.sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.stored.localeCompare(b.stored));
    res.json({ files, totalBytes: files.reduce((sum, f) => sum + (f.bytes ?? 0), 0) });
  });

  /**
   * Manage → Image (D420): the pictures an image model made (`generate_image`,
   * `kind: 'image'` in the downloads index), newest first, with what made each,
   * its size and the conversation that asked. A picture made before its size
   * was kept is measured from its file. Facts only: each tile reads its
   * picture through the preview below, when it comes into view. A picture whose
   * file is gone is left out; Manage → Files → Downloads still lists it.
   *
   * Since D428 also the pictures sent to a model (`images-used.json`), each
   * once, tagged by where it came from (`origin`: `generated`, `uploaded` or
   * `folder`), under the chat that last sent it. A made picture sent again
   * stays one tile, the made one. These have a `path` and no `stored`, and are
   * read through `/images/preview`.
   */
  /**
   * A picture's width and height from the head of its file (D420), for one
   * made before they were kept in the index. 256 KB reaches a JPEG's frame
   * header past a large EXIF block; null when it says none.
   */
  const measure = async (path) => {
    try {
      const handle = await open(path, 'r');
      try {
        const head = Buffer.alloc(256 * 1024);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        return imageDimensions(head.subarray(0, bytesRead));
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  };

  router.get('/images', async (_req, res) => {
    const index = readDownloads(home());
    const pixels = (n) => (Number.isInteger(n) && n > 0 ? n : null);
    const images = (await Promise.all(Object.entries(index).map(async ([stored, line]) => {
      if (line.kind !== 'image') return null;
      const path = downloadPath(stored, home());
      if (!path) return null;
      let info;
      try {
        info = await stat(path);
      } catch {
        return null;
      }
      const session = typeof line.sessionId === 'string' ? ctx.sessions.get(line.sessionId) : null;
      const kept = pixels(line.width) && pixels(line.height) ? { width: line.width, height: line.height } : await measure(path);
      return {
        stored,
        origin: 'generated',
        real: await realpath(path).catch(() => path),
        name: typeof line.name === 'string' && line.name ? line.name : stored,
        model: typeof line.model === 'string' && line.model ? line.model : null,
        mediaType: typeof line.mediaType === 'string' ? line.mediaType : null,
        bytes: info.size,
        width: kept?.width ?? null,
        height: kept?.height ?? null,
        at: Number.isFinite(line.at) ? line.at : Math.round(info.mtimeMs),
        conversation: session ? { id: session.id, title: session.title } : null,
      };
    }))).filter(Boolean);
    const made = new Set(images.map((i) => i.real));
    for (const image of images) delete image.real;
    const used = (await Promise.all(Object.entries(readUsedImages(home())).map(async ([path, line]) => {
      if (made.has(path)) return null;
      let info;
      try {
        info = await stat(path);
      } catch {
        return null;
      }
      // Only a file at its own real path, as recorded: what the preview will read.
      if (!info.isFile() || (await realpath(path).catch(() => null)) !== path) return null;
      const session = typeof line.sessionId === 'string' ? ctx.sessions.get(line.sessionId) : null;
      const kept = pixels(line.width) && pixels(line.height) ? { width: line.width, height: line.height } : await measure(path);
      return {
        path,
        origin: ['generated', 'uploaded', 'folder', 'layer'].includes(line.origin) ? line.origin : 'folder',
        name: typeof line.name === 'string' && line.name ? line.name : path,
        model: null,
        mediaType: typeof line.mediaType === 'string' ? line.mediaType : null,
        bytes: info.size,
        width: kept?.width ?? null,
        height: kept?.height ?? null,
        at: Number.isFinite(line.at) ? line.at : Math.round(info.mtimeMs),
        conversation: session ? { id: session.id, title: session.title } : null,
      };
    }))).filter(Boolean);
    const all = [...images, ...used];
    all.sort((a, b) => b.at - a.at || (a.stored ?? a.path).localeCompare(b.stored ?? b.path));
    res.json({ images: all });
  });

  /**
   * A picture sent to a model, for its tile (D428): only a path the record
   * holds, and only while it is still that same real file. No other path is
   * read, so this is not a way to read a file on the machine.
   */
  /**
   * A recorded picture's line, if `path` is one the record holds and it is
   * still that same real file: `{ line }`, or `{ status, error, detail }` to
   * answer with. For the preview, the link and the link's fetch alike.
   */
  const recordedImage = async (path) => {
    const index = readUsedImages(home());
    const line = typeof path === 'string' && Object.hasOwn(index, path) ? index[path] : null;
    if (!line) return { status: 404, error: 'not_found', detail: 'No picture sent to a model at that path.' };
    const real = await realpath(path).catch(() => null);
    if (real !== path) return { status: 404, error: 'missing', detail: `${line.name || 'The picture'} is no longer there.` };
    return { line };
  };

  router.post('/images/preview', async (req, res) => {
    const path = req.body?.path;
    const found = await recordedImage(path);
    if (!found.line) return res.status(found.status).json({ error: found.error, detail: found.detail });
    return sendPreview(res, path, found.line.name || path, 'image_preview', { kind: 'image', path });
  });

  /** A one-use link to download a recorded picture (D432), as a download's is. */
  router.post('/images/link', async (req, res) => {
    const path = req.body?.path;
    const found = await recordedImage(path);
    if (!found.line) return res.status(found.status).json({ error: found.error, detail: found.detail });
    return res.json(issueLink({ kind: 'image', path }));
  });

  /** A download's preview (D396): a picture `generate_image` made is drawn from here. */
  router.post('/downloads/:stored/preview', async (req, res) => {
    const path = downloadPath(req.params.stored, home());
    if (!path) return res.status(404).json({ error: 'not_found', detail: 'No download by that name.' });
    return sendPreview(res, path, readDownloads(home())[req.params.stored]?.name || req.params.stored, 'download_preview', { kind: 'download', stored: req.params.stored });
  });

  router.post('/downloads/:stored/link', (req, res) => {
    if (!downloadPath(req.params.stored, home())) return res.status(404).json({ error: 'not_found', detail: 'No download by that name.' });
    return res.json(ticket('download', req.params.stored));
  });

  /** A shown file's record for a request, or an answer already sent. */
  const shownFor = (req, res) => {
    if (!isSessionId(req.params.id)) {
      res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
      return null;
    }
    const record = shownRecord(ctx, req.params.id, req.body?.path);
    if (!record) res.status(404).json({ error: 'unloaded', detail: 'This conversation showed no file at that path.' });
    return record;
  };

  /**
   * A shown file's bytes for its card, as the preview of an upload is: base64,
   * with its kind as it is now. Any size since D433 (was 10 MB): past
   * `PREVIEW_INLINE_BYTES`, its facts and a one-use `path` to fetch it from.
   * A kind with no inline view: the card offers Download instead.
   */
  router.post('/sessions/:id/shown/preview', async (req, res) => {
    const record = shownFor(req, res);
    if (!record) return undefined;
    const reached = await reachShown(record, home());
    if (reached.unloaded) return res.status(404).json({ error: 'unloaded', detail: reached.unloaded });
    let head;
    try {
      head = await headOf(reached.real);
    } catch {
      return res.status(404).json({ error: 'unloaded', detail: 'It could not be read.' });
    }
    const { kind, mediaType } = kindOf(reached.real, head);
    if (kind === 'file') {
      return res.status(415).json({ error: 'not_previewable', detail: `${record.name} has no view here; download it instead.` });
    }
    const facts = { name: record.name, kind, mediaType, at: Math.round(reached.info.mtimeMs) };
    if (reached.info.size > PREVIEW_INLINE_BYTES) {
      log.info('shown_preview', { bytes: reached.info.size, kind, linked: true });
      return res.json({ ...facts, bytes: reached.info.size, path: issueLink({ kind: 'shown', record }).path });
    }
    let bytes;
    try {
      bytes = await wholeOf(reached.real);
    } catch {
      return res.status(404).json({ error: 'unloaded', detail: 'It could not be read.' });
    }
    log.info('shown_preview', { bytes: bytes.length, kind });
    return res.json({ ...facts, bytes: bytes.length, data: bytes.toString('base64') });
  });

  router.post('/sessions/:id/shown/link', async (req, res) => {
    const record = shownFor(req, res);
    if (!record) return undefined;
    const reached = await reachShown(record, home());
    if (reached.unloaded) return res.status(404).json({ error: 'unloaded', detail: reached.unloaded });
    return res.json(issueLink({ kind: 'shown', record }));
  });

  router.delete('/downloads/:stored', async (req, res) => {
    try {
      const held = await removeDownload(req.params.stored, home());
      if (!held) return res.status(404).json({ error: 'not_found', detail: 'No download by that name.' });
      log.info('download_removed', { stored: req.params.stored });
      return res.json({ removed: req.params.stored });
    } catch (err) {
      return res.status(502).json({ error: 'delete_failed', detail: `Could not delete it: ${err?.message ?? 'unknown error'}` });
    }
  });

  router.delete('/uploads/:stored', async (req, res) => {
    try {
      const held = await hideUpload(req.params.stored, home());
      if (!held) return res.status(404).json({ error: 'not_found', detail: 'No upload by that name.' });
      log.info('upload_hidden', { stored: req.params.stored });
      return res.json({ hidden: req.params.stored });
    } catch (err) {
      return res.status(502).json({ error: 'delete_failed', detail: `Could not delete it: ${err?.message ?? 'unknown error'}` });
    }
  });

  /**
   * The download itself, mounted before the token check: the ticket is the
   * credential. One use, then it is gone, and an expired one is refused.
   * Always sent as an attachment of no particular type, so nothing a file
   * contains is ever rendered from the agent's own origin.
   */
  const publicRouter = Router();
  publicRouter.get('/uploads/download/:ticket', async (req, res) => {
    const link = links.get(req.params.ticket);
    links.delete(req.params.ticket);
    if (!link || link.expires <= Date.now()) {
      return res.status(404).json({ error: 'link_expired', detail: 'This download link has been used or has expired. Press Download again.' });
    }
    let path;
    let info;
    let name;
    if (link.kind === 'image') {
      // A recorded picture (D432), checked again at the fetch as a shown file is.
      const found = await recordedImage(link.path);
      if (!found.line) return res.status(found.status).json({ error: found.error, detail: found.detail });
      path = link.path;
      try {
        info = await stat(path);
        if (!info.isFile()) throw new Error('not a file');
      } catch {
        return res.status(404).json({ error: 'missing', detail: `${found.line.name || 'The picture'} is no longer there.` });
      }
      name = found.line.name || 'picture';
    } else if (link.kind === 'file') {
      // An attached file's preview past what goes inline (D433).
      path = link.path;
      try {
        info = await stat(path);
        if (!info.isFile()) throw new Error('not a file');
      } catch {
        return res.status(404).json({ error: 'missing', detail: `${link.name || 'That file'} is no longer there.` });
      }
      name = link.name || 'file';
    } else if (link.kind === 'shown') {
      // Checked again at the fetch: the file may have moved since the link.
      const reached = await reachShown(link.record, home());
      if (reached.unloaded) return res.status(404).json({ error: 'unloaded', detail: reached.unloaded });
      ({ real: path, info } = reached);
      name = link.record.name || 'file';
    } else {
      const pack = link.kind === 'download';
      path = pack ? downloadPath(link.stored, home()) : uploadPath(link.stored, home());
      try {
        if (!path) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        info = await stat(path);
      } catch {
        return res.status(404).json({ error: 'missing', detail: `That ${pack ? 'download' : 'upload'} is no longer on the disk.` });
      }
      name = (pack ? readDownloads(home())[link.stored]?.name : readIndex(home())[link.stored]) || link.stored;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(info.size));
    res.setHeader('Content-Disposition', disposition(name));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    log.info(`${link.kind}_download`, { bytes: info.size });
    const stream = createReadStream(path);
    stream.once('error', () => res.destroy());
    return stream.pipe(res);
  });

  return { router, publicRouter, issueLink };
}
