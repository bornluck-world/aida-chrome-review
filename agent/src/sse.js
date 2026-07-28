/**
 * Shared Server-Sent Events writer.
 *
 * Used by /chat now and by /exec job output in Phase 2 — write it once so both
 * get the same heartbeat and the same disconnect cleanup. The failure mode this
 * guards against is a client that goes away while the producer keeps writing:
 * without the abort wiring, a closed tab leaks a provider stream and its cost.
 */

const HEARTBEAT_MS = 15_000;

export function openStream(req, res, { heartbeatMs = HEARTBEAT_MS } = {}) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    // Harmless locally; stops an intermediary from buffering the stream away.
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();

  const controller = new AbortController();
  let aborted = false; // client went away
  let ended = false; // we finished normally

  const heartbeat = setInterval(() => {
    if (!aborted && !ended) res.write(': keepalive\n\n');
  }, heartbeatMs);
  heartbeat.unref?.();

  // Listen on the *response*, not the request. `req` emits 'close' as soon as
  // its body has been consumed — which for a JSON POST is immediately — so
  // watching it there aborts every stream the instant it starts. `res` emits
  // 'close' when the response finishes or the socket dies, which is the
  // signal actually wanted.
  res.on('close', () => {
    clearInterval(heartbeat);
    if (ended) return; // normal completion, nothing to abort
    aborted = true;
    controller.abort();
  });

  return {
    signal: controller.signal,
    /** True once the client has gone away — producers should stop. */
    get closed() {
      return aborted;
    },
    /** Emit one StreamEvent. Silently drops writes after the client leaves. */
    send(event) {
      if (aborted || ended) return false;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      return true;
    },
    /** Finish the response. Safe to call more than once. */
    close() {
      clearInterval(heartbeat);
      if (ended || aborted) return;
      ended = true;
      res.end();
    },
  };
}
