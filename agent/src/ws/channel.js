/**
 * One subscription on a socket, wearing `openStream`'s shape.
 *
 * `runChatTurn` and `followTurn` want four members — `signal`, `closed`,
 * `send`, `close` — and do not care what is underneath them. That is the
 * entire seam: the turn loop is written once, and SSE and a WebSocket are two
 * things that satisfy it. See `agent/src/sse.js` for the other one.
 *
 * **What a socket adds is multiplexing.** An SSE response carries one
 * subscription, because the response *is* the subscription; a socket carries
 * as many as the panel opens, so every frame names its `sub` and the client
 * hands each event to the reader that asked for it. The turn loop never sees
 * the envelope.
 *
 * **Closing a subscription is not closing the socket.** `close()` here sends
 * an end-of-subscription frame and stops; the connection stays up for the
 * other subscriptions on it, and for the next turn. That is the difference
 * from SSE that actually matters to the code above — there, `close()` ended
 * the response, and a second turn meant a second request.
 */
export function wsChannel(socket, sub, { onClose = null } = {}) {
  const controller = new AbortController();
  let aborted = false;
  let ended = false;

  return {
    signal: controller.signal,

    /** True once the reader has gone — the socket died, or it unsubscribed. */
    get closed() {
      return aborted;
    },

    /**
     * The reader went away. Aborts `signal`, exactly as a dead SSE response
     * does, so a producer watching it stops.
     */
    drop() {
      if (aborted || ended) return;
      aborted = true;
      controller.abort();
    },

    /** Emit one StreamEvent, addressed to this subscription. */
    send(event) {
      if (aborted || ended) return false;
      // 1 is OPEN. Checked rather than trusted: a socket that died between the
      // producer's last event and this one throws on `send`, and a turn is not
      // the place to find out about it.
      if (socket.readyState !== 1) return false;
      socket.send(JSON.stringify({ sub, ...event }));
      return true;
    },

    /** Finish this subscription. Safe to call more than once. */
    close() {
      if (ended || aborted) return;
      ended = true;
      if (socket.readyState === 1) socket.send(JSON.stringify({ sub, type: 'closed' }));
      onClose?.();
    },
  };
}
