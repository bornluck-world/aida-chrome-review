import { Router } from 'express';
import { stat } from 'node:fs/promises';
import { isAbsolute, basename, extname } from 'node:path';
import { log } from '../logger.js';

/**
 * Does this path exist, and what is it?
 *
 * **Metadata only. This route never returns file contents**, and that is the
 * whole of its security story: attaching a file in Chat attaches its *path*,
 * and the model reads what it needs through `run_powershell` — behind the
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
 */
export function fileRoutes(ctx) {
  const router = Router();

  router.post('/files/stat', async (req, res) => {
    const path = req.body?.path;
    if (typeof path !== 'string' || !path.trim()) {
      return res.status(400).json({ error: 'invalid_request', detail: 'path must be a non-empty string' });
    }
    const target = path.trim();
    if (!isAbsolute(target)) {
      return res.status(400).json({
        error: 'not_absolute',
        detail: 'Give the full path — a relative one would be resolved against the agent, not against you.',
      });
    }

    try {
      const info = await stat(target);
      if (info.isDirectory()) {
        return res.status(400).json({ error: 'is_directory', detail: `${target} is a folder, not a file.` });
      }
      log.info('file_stat', { bytes: info.size, ext: extname(target) || null });
      return res.json({
        path: target,
        name: basename(target),
        bytes: info.size,
        // The extension, not a guess at the type from the bytes: the panel uses
        // it for a label, and claiming to know a format without reading the
        // file would be a claim this route is deliberately unable to make.
        ext: extname(target).replace(/^\./, '').toLowerCase() || null,
      });
    } catch (err) {
      // Not found and not permitted are different problems with different
      // fixes, and "could not attach" covers up which one you have.
      const known = { ENOENT: 'not_found', EACCES: 'not_permitted', EPERM: 'not_permitted' };
      const code = known[err?.code] ?? 'stat_failed';
      log.warn('file_stat_failed', { code, errno: err?.code });
      return res.status(code === 'not_found' ? 404 : 502).json({
        error: code,
        detail: code === 'not_found'
          ? `Nothing at ${target}.`
          : code === 'not_permitted'
            ? `${target} exists but this agent may not read it.`
            : `Could not read ${target}: ${err?.message ?? 'unknown error'}`,
      });
    }
  });

  return router;
}
