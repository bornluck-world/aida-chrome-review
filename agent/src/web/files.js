import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

import { gzipBody, takesGzip, MIN_BYTES } from './gzip.js';

/**
 * The extension's files for the web panel (D480), in place of
 * `express.static`: each file kept in memory as read and as gzipped, keyed by
 * its size and modification time so an edit on disk is served at once, and
 * sent gzipped to a client that takes it. An ETag from the same two, so a
 * revalidation is a 304 and no body.
 */

/** What gzip shrinks. Pictures and fonts are packed already. */
const PACKABLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt', '.map', '.md']);

/**
 * A relative path inside `root`, or null: no empty, dot or dot-dot segment,
 * no backslash or NUL, and resolved under the root, so `..` can never reach
 * past it in any spelling.
 */
export function safeRelative(root, raw) {
  let rel;
  try {
    rel = decodeURIComponent(String(raw ?? '')).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (!rel || rel.includes('\\') || rel.includes('\0')) return null;
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return null;
  const full = resolve(root, ...parts);
  if (!full.startsWith(resolve(root) + sep)) return null;
  return { rel: parts.join('/'), full };
}

export function createFileServer(root) {
  /** full path → { key, raw, gz (a promise, made on first ask), etag } */
  const cache = new Map();

  async function load(full) {
    const info = await stat(full);
    if (!info.isFile()) return null;
    const key = `${info.size}-${Math.floor(info.mtimeMs)}`;
    const held = cache.get(full);
    if (held?.key === key) return held;
    const raw = await readFile(full);
    const entry = { key, raw, gz: null, etag: `"${key}"` };
    cache.set(full, entry);
    return entry;
  }

  /**
   * Send `rel` (already checked by `safeRelative`) with `headers` set on it.
   * A missing file is 404 JSON, as `fallthrough: false` was.
   */
  async function send(req, res, { full }, headers = {}) {
    let entry;
    try {
      entry = await load(full);
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
      entry = null;
    }
    if (!entry) return res.status(404).json({ error: 'not_found' });
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.setHeader('ETag', entry.etag);
    res.vary('Accept-Encoding');
    res.type(extname(full) || 'application/octet-stream');
    const match = String(req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (match.includes(entry.etag)) return res.status(304).end();
    const packable = PACKABLE.has(extname(full).toLowerCase()) && entry.raw.length >= MIN_BYTES;
    if (packable && takesGzip(req)) {
      entry.gz ??= gzipBody(entry.raw);
      const packed = await entry.gz;
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', packed.length);
      return req.method === 'HEAD' ? res.end() : res.end(packed);
    }
    res.setHeader('Content-Length', entry.raw.length);
    return req.method === 'HEAD' ? res.end() : res.end(entry.raw);
  }

  return { send, cache };
}
