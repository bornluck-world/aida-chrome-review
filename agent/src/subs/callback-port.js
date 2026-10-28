import { createServer } from 'node:http';
import express from 'express';

/**
 * A loopback port opened for one sign-in, for a registration that will only
 * send the browser back to a port of its own choosing.
 *
 * OpenAI's Codex client accepts `http://localhost:1455/auth/callback` and
 * nothing else, so the agent's own server cannot catch that callback. This
 * listens on the port the redirect URI names while a sign-in is in flight, the
 * way the Codex CLI does, and closes when the callback has been answered, when
 * the sign-in is cancelled, or after `ttlMs`.
 *
 * It answers two paths:
 * - the callback path, handed to `onCallback(req, res)`;
 * - `/cancel`, which the Codex CLI sends to whoever holds 1455 before it opens
 *   the port itself. Honouring it means a `codex login` started while AIDA is
 *   waiting takes the port, rather than failing on it.
 *
 * Bound to 127.0.0.1 only, as the CLI binds it. One listener per port; asking
 * again for a port this process already holds swaps the handlers in and
 * restarts the clock, so pressing Connect twice is the second sign-in.
 */

const open = new Map();

const TTL_MS = 10 * 60_000;

function shut(port) {
  const held = open.get(port);
  if (!held) return false;
  open.delete(port);
  clearTimeout(held.timer);
  held.server.close();
  held.server.closeAllConnections?.();
  return true;
}

/** Whether this process is holding `port` for a sign-in. */
export function holdsCallbackPort(port) {
  return open.has(Number(port));
}

/** Release `port`; `onCancel` is called, since the sign-in it served is over. */
export function closeCallbackPort(port) {
  const held = open.get(Number(port));
  if (!held) return false;
  shut(Number(port));
  held.handlers.onCancel?.();
  return true;
}

/** Release every port, for shutdown and tests. */
export function closeCallbackPorts() {
  for (const port of [...open.keys()]) closeCallbackPort(port);
}

/**
 * Listen on `port` for one callback to `path`. Resolves once listening.
 * Rejects with `code: 'callback_port_busy'` when something else holds it.
 */
export async function openCallbackPort({ port, path, onCallback, onCancel, ttlMs = TTL_MS }) {
  port = Number(port);
  const handlers = { onCallback, onCancel };
  const restart = (held) => {
    clearTimeout(held.timer);
    held.timer = setTimeout(() => closeCallbackPort(port), ttlMs);
    held.timer.unref?.();
  };

  const existing = open.get(port);
  if (existing) {
    existing.handlers = handlers;
    restart(existing);
    return { port, reused: true };
  }

  const app = express();
  app.disable('x-powered-by');
  const held = { server: null, timer: null, handlers };

  app.get(path, async (req, res) => {
    // Only a request that ends the sign-in closes the port: a stray request
    // with neither a code nor an error is answered and the port stays open.
    const final = Boolean(req.query.code || req.query.error);
    if (final) res.on('finish', () => setImmediate(() => { if (open.get(port) === held) shut(port); }));
    try {
      await held.handlers.onCallback(req, res);
    } catch {
      if (!res.headersSent) res.status(500).type('text').send('Sign-in failed.');
    }
  });

  app.get('/cancel', (_req, res) => {
    res.on('finish', () => setImmediate(() => { if (open.get(port) === held) closeCallbackPort(port); }));
    res.type('text').send('Login cancelled');
  });

  app.use((_req, res) => res.status(404).type('text').send('Not found'));

  const server = createServer(app);
  held.server = server;
  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err?.code === 'EADDRINUSE') {
        const busy = new Error(`Port ${port} is in use.`);
        busy.code = 'callback_port_busy';
        reject(busy);
      } else {
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1', resolve);
  });
  server.unref();
  open.set(port, held);
  restart(held);
  return { port, reused: false };
}
