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
  // instance name → SSE writer. A Map, not a Set, because requests have to be
  // *addressed*: with two browsers connected, broadcasting a webchat.submit
  // would make both of them send the prompt.
  const clients = new Map();
  const pending = new Map(); // requestId → {resolve, reject, timer}
  // instance name → what that browser told us about itself when it attached.
  // Kept beside `clients` rather than on the stream so a caller can ask about a
  // browser without holding its writer.
  const traits = new Map();

  function attach(stream, { instance = 'default', headless = false } = {}) {
    // Last connection wins. A reconnecting worker must replace its own stale
    // entry, or the instance name would be permanently bound to a dead stream.
    clients.get(instance)?.close?.();
    clients.set(instance, stream);
    traits.set(instance, { headless: Boolean(headless) });
    log.info('bridge_attached', { instance, headless: Boolean(headless), clients: clients.size });
    return () => {
      if (clients.get(instance) === stream) {
        clients.delete(instance);
        // Only drop the traits alongside the writer they describe. A reconnect
        // that has already replaced this entry must keep its own.
        traits.delete(instance);
      }
      log.info('bridge_detached', { instance, clients: clients.size });
    };
  }

  /**
   * Send a request to one extension and await its reply.
   *
   * `instance` names the browser. Omitted, it means "the only one connected" —
   * which is the single-browser case and stays convenient. It is deliberately
   * *not* a broadcast: with two browsers attached there is no such thing as a
   * correct broadcast for a side-effecting call.
   */
  function call(method, params = {}, { timeoutMs = REQUEST_TIMEOUT_MS, instance } = {}) {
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

    let target;
    if (instance) {
      target = clients.get(instance);
      if (!target) {
        return Promise.reject(
          new BridgeError(
            'instance_not_connected',
            `No extension connected as "${instance}". Connected: ${[...clients.keys()].join(', ') || 'none'}.`,
          ),
        );
      }
    } else if (clients.size === 1) {
      target = clients.values().next().value;
    } else {
      // Guessing here would silently pick a browser. For a submit that means
      // the prompt goes to the wrong peer, which is worse than an error.
      return Promise.reject(
        new BridgeError(
          'instance_required',
          `${clients.size} extensions are connected (${[...clients.keys()].join(', ')}); the call must name one.`,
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

      if (!target.send({ type: 'request', id, method, params })) {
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
    /** Which browsers are attached right now — surfaced by /health and the panel. */
    instances: () => [...clients.keys()],
    /**
     * The same list with what each browser said about itself.
     *
     * Separate from `instances()` because that one is a plain array of names
     * that /health has always returned and the panel already reads; changing
     * its shape would break both for the sake of one extra field.
     */
    instanceDetails: () =>
      [...clients.keys()].map((instance) => ({
        instance,
        headless: Boolean(traits.get(instance)?.headless),
      })),
    has: (instance) => clients.has(instance),
    get connected() {
      return clients.size > 0;
    },
    get pendingCount() {
      return pending.size;
    },
  };
}
