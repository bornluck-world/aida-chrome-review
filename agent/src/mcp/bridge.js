import { randomUUID } from 'node:crypto';
import { log } from '../logger.js';

/**
 * Agent → extension request bridge (§12.3).
 *
 * The agent cannot call the extension, so the extension holds an SSE stream
 * open and the agent pushes requests down it; replies come back as ordinary
 * POSTs. MV3 kills idle workers, so "connected" is a transient property and
 * the extension reconnects on wake.
 *
 * The hard requirement: **never hang.** A stalled browser tool blocks the
 * calling model's entire turn, so every path here ends in a result or a fast,
 * explicit failure.
 */

const REQUEST_TIMEOUT_MS = 8_000;

export class BridgeError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
  }
}

export function createBridge() {
  const clients = new Set(); // active SSE writers
  const pending = new Map(); // requestId → {resolve, reject, timer}

  function attach(stream) {
    clients.add(stream);
    log.info('bridge_attached', { clients: clients.size });
    return () => {
      clients.delete(stream);
      log.info('bridge_detached', { clients: clients.size });
    };
  }

  /** Send a request to the extension and await its reply. */
  function call(method, params = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (clients.size === 0) {
      // Fail fast and say which of the three states this is — a model that
      // gets "not connected" can stop retrying a tool that cannot work.
      return Promise.reject(
        new BridgeError(
          'browser_not_connected',
          'AIDA browser tools require Chrome running with the extension connected.',
        ),
      );
    }

    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new BridgeError('browser_timeout', 'The browser did not respond in time.'));
      }, timeoutMs);
      timer.unref?.();

      pending.set(id, { resolve, reject, timer });

      const payload = { type: 'request', id, method, params };
      let delivered = false;
      for (const stream of clients) delivered = stream.send(payload) || delivered;

      if (!delivered) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new BridgeError('browser_not_connected', 'The extension connection closed.'));
      }
    });
  }

  /** Called by the extension's POST /bridge/response. */
  function settle({ id, result, error }) {
    const entry = pending.get(id);
    if (!entry) return false; // late reply after a timeout — drop it
    clearTimeout(entry.timer);
    pending.delete(id);
    if (error) entry.reject(new BridgeError(error.code ?? 'browser_error', error.message));
    else entry.resolve(result);
    return true;
  }

  return {
    attach,
    call,
    settle,
    get connected() {
      return clients.size > 0;
    },
    get pendingCount() {
      return pending.size;
    },
  };
}
