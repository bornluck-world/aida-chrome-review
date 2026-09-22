/**
 * The chat socket, client side.
 *
 * One connection carries every subscription this client has open, and each
 * one comes back out as an async generator of the same StreamEvents the SSE
 * reader yields. That is the whole design constraint: `servePort` forwards
 * whatever the generator produces, and the panel's `switch (event.type)` is
 * seventeen cases that must not know which wire they came off.
 *
 * So nothing above this file changes. What this buys is the direction SSE
 * does not have — stop, an approval and a kill go back up the connection that
 * is already open — and being *told* when another device changes the
 * conversation, instead of asking every three seconds.
 *
 * **Opening is the only place a fallback is allowed.** If the upgrade fails
 * the caller uses SSE for that attempt and everything works as it did. Once a
 * turn is streaming on the socket it stays there: falling back halfway would
 * mean replaying a turn whose first half has already been drawn.
 */

const WS_PATH = '/ws/chat';

/** How the token travels, since a browser cannot set a header on a handshake. */
const BEARER_PROTOCOL = 'aida.bearer.';

/** Long enough for a loopback handshake; short enough to fall back promptly. */
const OPEN_TIMEOUT_MS = 4_000;

class LiveError extends Error {
  constructor(code, detail = null) {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * A sub id unique within this connection.
 *
 * A counter rather than a uuid: it is scoped to one socket, it is read in
 * logs, and two clients cannot collide because neither sees the other's.
 */
let nextSub = 0;

/** The one connection this client holds, as a promise, or null. */
let holder = null;

/**
 * How long to stop trying after a failed upgrade.
 *
 * This exists because the socket is the *default* now. Falling back is
 * already handled — a null connection means "use SSE this time" — but without
 * a cooldown every single turn would first sit through `OPEN_TIMEOUT_MS`
 * waiting for a handshake that is not going to happen. An agent too old to
 * serve `/ws/chat`, a proxy that eats upgrades, a locked-down network: each
 * would turn into four seconds of nothing before every reply started.
 *
 * So the first failure is paid once and then remembered. A minute is long
 * enough that a broken setup costs almost nothing, and short enough that
 * starting the agent means the next turn or two picks the socket back up.
 */
const RETRY_AFTER_MS = 60_000;
let closedUntil = 0;

function socketUrl(base) {
  const origin = base || globalThis.location?.origin || '';
  return `${origin.replace(/^http/, 'ws')}${WS_PATH}`;
}

/**
 * Open the connection, or throw.
 *
 * `csrf` is present for the web panel and absent for the extension, and
 * decides which of the two credentials is used: the extension offers the
 * bearer token as a subprotocol, the panel lets its cookie ride along on the
 * handshake and then proves itself with a `hello` frame. That second step is
 * not ceremony — a WebSocket handshake is exempt from CORS, so the cookie
 * alone says only that *a* page in this browser opened it.
 */
function connect({ base, token, csrf }) {
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = csrf
        ? new WebSocket(socketUrl(base))
        : new WebSocket(socketUrl(base), [`${BEARER_PROTOCOL}${token}`]);
    } catch (err) {
      return reject(new LiveError('ws_unavailable', err?.message));
    }

    /** sub id → the reader waiting on it. */
    const subs = new Map();
    let clientId = null;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch { /* never opened */ }
      reject(new LiveError('ws_timeout', `no answer in ${OPEN_TIMEOUT_MS}ms`));
    }, OPEN_TIMEOUT_MS);

    const conn = {
      socket,
      get clientId() {
        return clientId;
      },
      get open() {
        return socket.readyState === WebSocket.OPEN;
      },
      send(frame) {
        if (socket.readyState !== WebSocket.OPEN) return false;
        socket.send(JSON.stringify(frame));
        return true;
      },
      /**
       * Receive what the connection says, without asking it for anything.
       *
       * The standing subscription the panel keeps open is *only* a reader —
       * the heartbeat, and another device changing the conversation. It used
       * to be opened with a `watch` frame naming no conversation, which was a
       * real instruction: on a reconnect it would have cleared the room the
       * panel had just joined, and the device would have gone quiet for
       * exactly the changes it was waiting for.
       */
      listen({ signal } = {}) {
        return conn.subscribe(null, { signal });
      },
      subscribe(frame, { signal } = {}) {
        const sub = (nextSub += 1);
        const reader = createReader(() => {
          // Leaving is this reader's business only — the turn is the agent's
          // and outlives whoever is watching it.
          conn.send({ type: 'detach', sub });
          subs.delete(sub);
        });
        subs.set(sub, reader);
        if (signal) {
          if (signal.aborted) reader.end();
          else signal.addEventListener('abort', () => reader.end(), { once: true });
        }
        // A null frame is a reader with nothing to ask for — see `listen`.
        if (frame) conn.send({ ...frame, sub });
        return reader.events;
      },
      close() {
        try {
          socket.close();
        } catch { /* already gone */ }
      },
    };

    socket.addEventListener('message', (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }

      if (frame.type === 'ready') {
        clientId = frame.clientId ?? null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(conn);
        }
        return;
      }

      // Addressed to a subscription, or to the connection as a whole. The
      // heartbeat and `session_changed` are the latter, and both go to every
      // reader: `ping` because forwarding it is what keeps an MV3 worker
      // alive, and `session_changed` because it is the panel's business.
      if (frame.sub === undefined || frame.sub === null) {
        for (const reader of subs.values()) reader.push(frame);
        conn.onBroadcast?.(frame);
        return;
      }
      const reader = subs.get(frame.sub);
      if (!reader) return;
      const { sub: _sub, ...rest } = frame;
      reader.push(rest);
    });

    socket.addEventListener('open', () => {
      // The panel proves who it is before it may do anything else.
      if (csrf) conn.send({ type: 'hello', csrf });
    });

    socket.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A browser deliberately tells a page nothing about *why* a handshake
      // failed, so there is no status to report here — only that it did.
      reject(new LiveError('ws_unavailable', 'the socket could not be opened'));
    });

    socket.addEventListener('close', (event) => {
      clearTimeout(timer);
      if (holder?.conn === conn) holder = null;
      if (!settled) {
        settled = true;
        return reject(new LiveError('ws_closed', `closed with ${event.code}`));
      }
      // Every reader still waiting is told, rather than hanging on a socket
      // that is not coming back.
      for (const reader of subs.values()) {
        reader.push({ type: 'error', code: 'ws_closed', message: `the connection closed (${event.code})` });
        reader.end();
      }
      subs.clear();
    });
  });
}

/**
 * A queue with a generator on the end of it.
 *
 * The socket pushes whenever a frame arrives; the consumer pulls at its own
 * pace. Without the queue, an event that arrived while the panel was between
 * `yield`s would be dropped — and a stream of text deltas is nothing but
 * events arriving faster than they are read.
 */
function createReader(onLeave) {
  const queue = [];
  let wake = null;
  let ended = false;

  const push = (event) => {
    queue.push(event);
    wake?.();
    wake = null;
  };
  const end = () => {
    ended = true;
    wake?.();
    wake = null;
  };

  async function* events() {
    try {
      for (;;) {
        while (queue.length) {
          const event = queue.shift();
          // The agent's end-of-subscription marker, which is this generator
          // returning rather than an event anyone handles.
          if (event.type === 'closed') return;
          yield event;
        }
        if (ended) return;
        await new Promise((resolve) => { wake = resolve; });
      }
    } finally {
      if (!ended) onLeave?.();
    }
  }

  return { push, end, events: events() };
}

/**
 * The shared connection, opening it if this client has none.
 *
 * Returns null rather than throwing when the socket cannot be had, because
 * every caller's answer to that is the same: use SSE this time.
 */
export async function live({ base, token, csrf, enabled = true, now = Date.now }) {
  if (!enabled) return null;
  if (typeof WebSocket === 'undefined') return null;
  if (holder?.conn?.open) return holder.conn;
  if (holder?.pending) {
    try {
      return await holder.pending;
    } catch {
      return null;
    }
  }
  // Not trying again yet. The caller uses SSE, and does not wait to be told.
  if (now() < closedUntil) return null;

  const pending = connect({ base, token, csrf });
  holder = { pending, conn: null };
  try {
    const conn = await pending;
    holder = { pending: null, conn };
    closedUntil = 0;
    return conn;
  } catch {
    holder = null;
    closedUntil = now() + RETRY_AFTER_MS;
    return null;
  }
}

/**
 * Drop the connection — a signed-out panel, a changed port, a test.
 *
 * Clears the cooldown too: everything that calls this has changed something
 * about how the agent is reached, so the last failure says nothing about what
 * the next attempt will do.
 */
export function dropLive() {
  holder?.conn?.close();
  holder = null;
  closedUntil = 0;
}

/** The connection this client already holds, without opening one. */
export function currentLive() {
  return holder?.conn?.open ? holder.conn : null;
}
