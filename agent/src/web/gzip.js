import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

/**
 * Compression for what the agent sends (D480): a JSON answer, the web panel's
 * page and the extension files it loads. Over a slow link the bytes are the
 * wait; JSON and code shrink to a quarter or less.
 *
 * Only to a client that says it takes gzip, only above `MIN_BYTES`, and never
 * a stream: `/chat`'s server-sent events are written as they come, and a
 * compressor would sit on them. Node's own zlib, off the event loop.
 */

const gzipAsync = promisify(gzip);

/** Below this the header costs about what it saves. */
export const MIN_BYTES = 1024;
/** Fast, and close to the best ratio on JSON and code. */
const LEVEL = 5;

/** Whether the request's `Accept-Encoding` takes gzip (and not with `q=0`). */
export function takesGzip(req) {
  const header = String(req.headers?.['accept-encoding'] ?? '');
  return header.split(',').some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (name !== 'gzip' && name !== '*') return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return !q || Number(q.slice(2)) > 0;
  });
}

/** Gzip a body: a Buffer back. */
export function gzipBody(body) {
  return gzipAsync(Buffer.isBuffer(body) ? body : Buffer.from(body), { level: LEVEL });
}

/**
 * Send `body` (a string or Buffer) as `type`, gzipped when the client takes it
 * and it is big enough. Says `Vary: Accept-Encoding` either way, so a cache
 * between never hands the gzipped copy to a client that cannot read it.
 */
export async function sendMaybeGzipped(req, res, body, type) {
  res.vary('Accept-Encoding');
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.type(type);
  if (buffer.length < MIN_BYTES || !takesGzip(req)) return res.send(buffer);
  const packed = await gzipBody(buffer);
  if (res.headersSent) return undefined;
  res.setHeader('Content-Encoding', 'gzip');
  return res.send(packed);
}

/**
 * Middleware: every `res.json` gzipped when the client takes it. The JSON is
 * written as Express would (its replacer and spacing settings), then packed
 * off the loop; a failure to pack sends it plain rather than not at all.
 */
export function gzipJson() {
  return (req, res, next) => {
    if (!takesGzip(req)) return next();
    const plain = res.json.bind(res);
    res.json = (value) => {
      const app = req.app;
      const text = JSON.stringify(value, app?.get?.('json replacer'), app?.get?.('json spaces'));
      if (text === undefined || Buffer.byteLength(text) < MIN_BYTES) return plain(value);
      res.vary('Accept-Encoding');
      gzipBody(text).then((packed) => {
        if (res.headersSent) return;
        res.setHeader('Content-Encoding', 'gzip');
        if (!res.get('Content-Type')) res.type('application/json; charset=utf-8');
        res.send(packed);
      }, () => {
        if (!res.headersSent) plain(value);
      });
      return res;
    };
    return next();
  };
}
