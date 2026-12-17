import { Router } from 'express';
import { stat, open } from 'node:fs/promises';
import { isAbsolute, basename, extname, dirname } from 'node:path';
import { log } from '../logger.js';
import { lastFileDir, setLastFileDir } from '../panel-state.js';
import { saveUpload, UPLOAD_MAX_BYTES } from '../uploads.js';
import { textEncoding } from '../../../extension/lib/text-encoding.js';

/**
 * Does this path exist, and what is it?
 *
 * **Metadata only. This route never returns file contents**, and that is the
 * whole of its security story: attaching a file in Chat attaches its *path*,
 * and the model reads what it needs through `run_shell` — behind the
 * approval card and the `shellMode` ceiling, where a file read belongs. A route
 * that handed back contents would be a way around that gate, reachable by
 * anything holding the token, and it is not needed for what the panel does.
 *
 * It exists because the alternative is worse than it looks: a mistyped path
 * attaches silently, and you find out a turn later when the model reports that
 * PowerShell could not find it — having spent a request and an approval to
 * learn about a typo. The size comes back for the same reason, since "read this
 * for me" means something different for 4KB and for 400MB.
 *
 * Absolute paths only. A relative one has no meaning here — the agent's working
 * directory is its own, not the panel's and not the conversation's — so
 * resolving one would produce a confident answer about the wrong file.
 *
 * **One exception, for the person and not the model: `/files/preview`**
 * (D328). The panel's preview button on an attachment shows the file in a new
 * tab, and a file picked by the agent's dialog or typed as a path never passed
 * through the browser, so its bytes have to come from here. It is held as
 * narrow as it can be: only a path this agent has itself described as
 * attached (by stat, the dialog or an upload) since it started; only a raster
 * image or text, the text always sent as text. Any size since D433: past
 * `PREVIEW_INLINE_BYTES` the bytes come by a one-use link. A token holder
 * could stat a path first, so the first rule narrows reach rather than drawing
 * a boundary. The model never calls it: it is no tool, and the model still
 * reads through the shell and its approval.
 */

/**
 * The most a preview sends inline, as base64 in its JSON (D433; was the most
 * any preview showed, 10 MB). In the extension the reply crosses the
 * worker's messaging, which Chrome holds to 64 MB, and base64 is a third
 * larger. Past this a preview answers with the file's facts and a one-use
 * link, and the panel fetches the file itself, at any size.
 */
export const PREVIEW_INLINE_BYTES = 32 * 1024 * 1024;

/** A file's first bytes, enough to say what it is, without reading the rest. */
export async function headOf(path, size = 8192) {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buf, 0, size, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A whole file. */
export async function wholeOf(path) {
  const handle = await open(path, 'r');
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Pictures a browser shows as pictures, by extension and then by their first bytes. */
const RASTER = {
  png: { type: 'image/png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  jpg: { type: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  jpeg: { type: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  gif: { type: 'image/gif', magic: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8' },
  webp: { type: 'image/webp', magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  bmp: { type: 'image/bmp', magic: (b) => b[0] === 0x42 && b[1] === 0x4d },
  avif: { type: 'image/avif', magic: (b) => b.subarray(4, 12).toString('latin1').startsWith('ftypavi') },
};

/**
 * What a preview may show the bytes as, or null.
 *
 * A raster image whose bytes agree with its name (or name another picture
 * type, then shown as what the bytes say), or text: UTF-8, UTF-16 with its
 * mark, or an older Chinese, Japanese or Korean encoding (D652), named in the
 * `charset`. The bytes go as they are; the panel converts them. Text goes as
 * `text/plain` whatever its extension, so an `.html` or `.svg` is shown as its
 * source and never run — a page opened from a blob runs with the panel's own
 * origin.
 */
export function previewType(path, head) {
  const ext = extname(path).replace(/^\./, '').toLowerCase();
  if (RASTER[ext]) {
    if (RASTER[ext].magic(head)) return RASTER[ext].type;
    // Named one picture and holding another (D435) — a JPEG saved as `.png`,
    // as chat apps and screenshot tools do: shown as what its bytes are,
    // still only ever a picture.
    return Object.values(RASTER).find((r) => r.magic(head))?.type ?? null;
  }
  const charset = textEncoding(head);
  return charset ? `text/plain; charset=${charset}` : null;
}

/**
 * One file, as the panel gets to know it. Throws with a `code` and nothing else.
 *
 * Shared by the two routes on purpose: a file that arrives from the dialog and
 * a file that arrives typed must be the same object by the time the panel sees
 * it, or the composer line and the badge would quietly differ depending on how
 * it was attached.
 */
async function describe(target) {
  if (!isAbsolute(target)) {
    throw Object.assign(
      new Error('Give the full path — a relative one would be resolved against the agent, not against you.'),
      { code: 'not_absolute', status: 400 },
    );
  }

  let info;
  try {
    info = await stat(target);
  } catch (err) {
    // Not found and not permitted are different problems with different
    // fixes, and "could not attach" covers up which one you have.
    const known = { ENOENT: 'not_found', EACCES: 'not_permitted', EPERM: 'not_permitted' };
    const code = known[err?.code] ?? 'stat_failed';
    log.warn('file_stat_failed', { code, errno: err?.code });
    throw Object.assign(
      new Error(code === 'not_found'
        ? `Nothing at ${target}.`
        : code === 'not_permitted'
          ? `${target} exists but this agent may not read it.`
          : `Could not read ${target}: ${err?.message ?? 'unknown error'}`),
      { code, status: code === 'not_found' ? 404 : 502 },
    );
  }

  if (info.isDirectory()) {
    throw Object.assign(
      new Error(`${target} is a folder, not a file.`),
      { code: 'is_directory', status: 400 },
    );
  }

  log.info('file_stat', { bytes: info.size, ext: extname(target) || null });
  return {
    path: target,
    name: basename(target),
    bytes: info.size,
    // The extension, not a guess at the type from the bytes: the panel uses
    // it for a label, and claiming to know a format without reading the
    // file would be a claim this route is deliberately unable to make.
    ext: extname(target).replace(/^\./, '').toLowerCase() || null,
  };
}

/**
 * `issueLink` (D433): the uploads routes' one-use links, so a preview past
 * `PREVIEW_INLINE_BYTES` can be fetched at `/uploads/download/:ticket`.
 */
export function fileRoutes(ctx, { issueLink = null } = {}) {
  const router = Router();
  const home = ctx?.config?.home;
  const at = home ? { home } : {};

  /** Paths described as attached since the agent started: what `/files/preview` may show. */
  const attached = new Set();
  const remember = (file) => {
    if (attached.size >= 2_000) attached.delete(attached.values().next().value);
    attached.add(file.path);
    return file;
  };

  /**
   * Take a file from another computer and attach it by the path it lands at.
   *
   * For the web panel, whose files are on the computer it is open on: a path
   * there means nothing here. The bytes are written into `.aida/uploads/`,
   * beside its `index.json`, and the reply is the same description `stat`
   * gives, so the panel attaches the result exactly as it attaches a file
   * picked on this machine — and the model reads it the same way, through the
   * shell and its approval.
   *
   * **Writes, never reads.** Nothing here returns contents, so the rule the
   * route above keeps is kept: the bytes go in, only metadata comes back.
   *
   * **The body is the file**, streamed to disk: `?name=…` says what it was
   * called. Not JSON with base64 in it — a gigabyte would have
   * to be one string on both sides, and V8 refuses a string that long.
   */
  router.post('/files/upload', async (req, res) => {
    const refuse = (status, error, detail) => {
      // The body may still be arriving; closing is cheaper than reading a
      // gigabyte to throw it away.
      res.set('Connection', 'close');
      return res.status(status).json({ error, detail });
    };
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    // A JSON body has already been consumed by the parser, so there is no
    // stream left to save.
    if (req.is('application/json')) {
      return refuse(415, 'invalid_request', 'Send the file itself as the body, not JSON.');
    }
    const tooLarge = `The most an upload can be is ${UPLOAD_MAX_BYTES / 1073741824} GB.`;
    const declared = Number(req.get('content-length'));
    if (Number.isFinite(declared) && declared > UPLOAD_MAX_BYTES) {
      return refuse(413, 'too_large', tooLarge);
    }

    try {
      const saved = await saveUpload({ ...at, name, stream: req });
      log.info('file_upload', { bytes: saved.bytes, ext: extname(saved.path) || null });
      // Described like any file here, but *named* as it was sent: the stored
      // name is for the shell, the original is for the person reading the tag.
      return res.json({ ...remember(await describe(saved.path)), name: saved.name, stored: saved.stored });
    } catch (err) {
      if (err?.code === 'too_large') return refuse(413, 'too_large', tooLarge);
      log.warn('file_upload_failed', { code: err?.code });
      if (err?.code === 'aborted') return undefined;
      return refuse(502, 'upload_failed', `Could not save the upload: ${err?.message ?? 'unknown error'}`);
    }
  });

  router.post('/files/stat', async (req, res) => {
    const path = req.body?.path;
    if (typeof path !== 'string' || !path.trim()) {
      return res.status(400).json({ error: 'invalid_request', detail: 'path must be a non-empty string' });
    }
    try {
      return res.json(remember(await describe(path.trim())));
    } catch (err) {
      return res.status(err.status ?? 502).json({ error: err.code ?? 'stat_failed', detail: err.message });
    }
  });

  /**
   * Open the machine's file dialog and attach whatever comes back.
   *
   * The panel cannot do this itself and never could: a browser file input
   * hands back a name with no directory, on purpose, and a name is not
   * something the shell can read. So the dialog belongs to the agent, which is
   * already the party trusted with the disk.
   *
   * **Still metadata only.** Picking a file in a dialog attaches its path,
   * exactly as typing that path does — the route above's rule is not relaxed
   * because the route below put the dialog up.
   *
   * A dismissed dialog is a **200 with `cancelled`**, like a cancelled screen
   * capture and a cancelled element pick: pressing Escape is an answer.
   */
  router.post('/files/pick', async (_req, res) => {
    let picked;
    try {
      picked = await ctx.picker.pick({ startIn: lastFileDir(at) });
    } catch (err) {
      log.warn('file_pick_failed', { code: err?.code });
      // 503 for "this machine cannot", 502 for "it tried and went wrong" —
      // the panel offers the typed box for the first and a retry for the
      // second, and collapsing them sends people to fix the wrong thing.
      // The picker marks a missing capability rather than the route keeping a
      // list of codes that mean one. The two named codes stay for a caller —
      // a test stub — that throws the code without the flag.
      const absent = err?.absent === true
        || err?.code === 'picker_unsupported' || err?.code === 'no_powershell';
      return res.status(absent ? 503 : 502).json({
        error: err?.code ?? 'picker_failed',
        detail: err?.message ?? 'could not open a file dialog',
      });
    }

    if (picked.cancelled) return res.json({ files: [], cancelled: picked.cancelled });

    const files = [];
    const failed = [];
    for (const path of picked.paths) {
      try {
        files.push(remember(await describe(path)));
      } catch (err) {
        // One unreadable file out of four does not lose the other three. It is
        // named, because silently attaching three of the four you chose is the
        // kind of thing you notice a turn later.
        failed.push({ path, error: err.code ?? 'stat_failed', detail: err.message });
      }
    }

    // Where the dialog was left, taken from a file that actually resolved —
    // remembering the folder of something unreadable would send the next
    // dialog somewhere that failed.
    if (files.length) {
      try {
        setLastFileDir(dirname(files[0].path), at);
      } catch {
        // A folder that cannot be remembered is not a reason to lose the
        // attachment: the next dialog just starts where Windows chooses.
      }
    }

    return res.json({ files, ...(failed.length ? { failed } : {}) });
  });

  /**
   * An attached file's bytes, for the panel's preview button (D328). The
   * exception the head of this file describes, and only that: an attached
   * path, a raster image or text. JSON with the bytes in base64, since in the
   * extension the reply crosses the worker's messaging, which carries no
   * binary; past `PREVIEW_INLINE_BYTES`, its facts and a one-use `path` to
   * fetch it from instead (D433; it was refused past 10 MB).
   */
  router.post('/files/preview', async (req, res) => {
    const path = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (!path) return res.status(400).json({ error: 'invalid_request', detail: 'path must be a non-empty string' });
    if (!attached.has(path)) {
      return res.status(403).json({ error: 'not_attached', detail: 'Only a file attached in this session of the agent can be previewed. Attach it again.' });
    }
    let file;
    try {
      file = await describe(path);
    } catch (err) {
      return res.status(err.status ?? 502).json({ error: err.code ?? 'stat_failed', detail: err.message });
    }
    const failed = (err) => res.status(502).json({ error: 'read_failed', detail: `Could not read ${file.name}: ${err?.message ?? 'unknown error'}` });
    // What it is, from its first bytes; the rest read only to send inline.
    let mediaType;
    try {
      mediaType = previewType(path, await headOf(path));
    } catch (err) {
      return failed(err);
    }
    if (!mediaType) {
      return res.status(415).json({ error: 'not_previewable', detail: `${file.name} is not a picture or text, so it is not shown here.` });
    }
    const kind = mediaType.startsWith('image/') ? 'image' : 'text';
    if (file.bytes > PREVIEW_INLINE_BYTES && issueLink) {
      log.info('file_preview', { bytes: file.bytes, kind, linked: true });
      return res.json({ name: file.name, mediaType, bytes: file.bytes, path: issueLink({ kind: 'file', path, name: file.name }).path });
    }
    let bytes;
    try {
      bytes = await wholeOf(path);
    } catch (err) {
      return failed(err);
    }
    log.info('file_preview', { bytes: bytes.length, kind });
    return res.json({ name: file.name, mediaType, bytes: bytes.length, data: bytes.toString('base64') });
  });

  return router;
}
