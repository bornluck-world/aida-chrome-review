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
 *
 * ---
 *
 * **What this client is watching is this client's state, not its socket's.**
 * That is the correction this file exists in its present shape for. `watch`
 * used to be sent from one place — the panel opening a conversation — and a
 * socket that was not up at that instant simply lost it. Every connection
 * opened afterwards was in no room, so the agent had nobody to tell; and
 * because that connection still delivered heartbeats, the panel believed it
 * was live and silenced the poll that would otherwise have covered for it.
 * Live, in the room, and stale are three states, and only the first two used
 * to be distinguishable.
 *
 * So the intent outlives the connection: `setWatch` records it whether or not
 * there is a socket to send it on, every fresh connection re-sends it without
 * anybody above being told a reconnect happened, and the agent's `watching`
 * ack is what turns "connected" into "connected and in the room".
 */

const WS_PATH = '/ws/chat';

/** How the token travels, since a browser cannot set a header on a handshake. */
const BEARER_PROTOCOL = 'aida.bearer.';

/** Long enough for a loopback handshake; short enough to fall back promptly. */
const OPEN_TIMEOUT_MS = 4_000;

/** How long the agent has to answer `/health` before a handshake is tried (D580). */
const PROBE_TIMEOUT_MS = 2_000;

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
 * How long to stop trying after an upgrade that has **never** worked here.
 *
 * Falling back is already handled — a null connection means "use SSE this
 * time" — but without a cooldown every single turn would first sit through
 * `OPEN_TIMEOUT_MS` waiting for a handshake that is not going to happen. An
 * agent too old to serve `/ws/chat`, a proxy that eats upgrades, a
 * locked-down network: each would turn into four seconds of nothing before
 * every reply started.
 *
 * It applies only until the first success. A socket that opened once and then
 * dropped is a different fact entirely — the transport works here, something
 * interrupted it — and waiting a minute to find that out is how a panel ends
 * up stale. That case takes the backoff below instead.
 */
const RETRY_AFTER_MS = 60_000;

/**
 * Reconnect delays for a connection that was working and went.
 *
 * Quick at first because the overwhelmingly common cause is the other end
 * restarting — an agent being relaunched, an MV3 worker collected — and that
 * is over in a second or two. Capped at half a minute so a genuinely absent
 * agent costs one handshake a minute rather than a storm, and the index is
 * reset by the next success rather than by time.
 */
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/**
 * How long a silent connection is believed.
 *
 * The agent sends an application-level heartbeat every 15 seconds, so three
 * missed ones is evidence rather than suspicion. It is needed because
 * `readyState === OPEN` is not: a socket across a slept laptop, a dropped
 * NAT mapping or a collected worker reports itself open and delivers nothing
 * for as long as anybody is willing to wait.
 */
const SILENCE_MS = 45_000;

/** How often that evidence is checked. Also the self-heal tick. */
const WATCHDOG_EVERY_MS = 20_000;

/**
 * What this client wants, independently of whether it currently has it.
 *
 * `watch` is the conversation the panel has open — one at a time, which is
 * the whole of "a different device can be on a different topic". `readers` is
 * how many callers are draining the connection; between them they answer
 * "should this keep reconnecting?", which is a question a socket cannot
 * answer about itself.
 */
const desired = { watch: null, readers: 0 };

/** What the agent has confirmed this client is in the room for. */
let joined = null;

/** How to open, remembered so a reconnect needs no caller. */
let openArgs = null;

/** Whether a socket has ever opened with these args — the two failure kinds. */
let everOpened = false;

/** Consecutive failures since the last success; indexes `BACKOFF_MS`. */
let attempts = 0;

/** Not trying again before this, for an upgrade that has never worked. */
let closedUntil = 0;

/** When any frame last arrived. The watchdog's only evidence. */
let lastFrameAt = 0;

let reconnectTimer = null;
let watchdog = null;

/** Told on every state change, so a reader can wait for the next connection. */
const listeners = new Set();

let clock = () => Date.now();

function socketUrl(base) {
  const origin = base || globalThis.location?.origin || '';
  return `${origin.replace(/^http/, 'ws')}${WS_PATH}`;
}

/** Whether anything still wants a connection. */
function wanted() {
  return desired.readers > 0 || desired.watch !== null;
}

function announce() {
  for (const fn of [...listeners]) {
    try {
      fn(liveState());
    } catch { /* a listener's problem, not the connection's */ }
  }
}

/**
 * Where this client stands, in the three states that are actually different.
 *
 * `live` means in the room and hearing from it. A connection whose `watch`
 * has not been acknowledged is deliberately **not** live: that is the exact
 * state this whole file was rewritten over, and reporting it as live is what
 * made it invisible.
 */
export function liveState() {
  if (holder?.conn?.open) {
    if (desired.watch === null || joined === desired.watch) return 'live';
    return 'connecting';
  }
  if (holder?.pending || reconnectTimer) return 'connecting';
  if (wanted() && everOpened) return 'connecting';
  return 'off';
}

/** Watch state changes. Returns the unsubscribe. */
export function onLive(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Say which conversation this client has open.
 *
 * Recorded first and sent second, which is the point: an id given while there
 * is no socket is not lost, it is what the next socket joins with.
 */
export function setWatch(sessionId) {
  const id = sessionId ?? null;
  desired.watch = id;
  joined = null;
  holder?.conn?.send({ type: 'watch', sessionId: id });
  announce();
  return id;
}

/** Register or release a caller draining the connection. */
export function holdLive(delta) {
  desired.readers = Math.max(0, desired.readers + delta);
  return desired.readers;
}

function clearReconnect() {
  if (!reconnectTimer) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function scheduleReconnect() {
  if (reconnectTimer || !wanted() || !openArgs) return;
  const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)];
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    open().catch(() => {});
  }, wait);
  reconnectTimer.unref?.();
  announce();
}

/**
 * The tick that makes every other timer optional.
 *
 * Two jobs, both of them recoveries rather than routine: replace a socket that
 * is open and has gone quiet, and re-attempt a connection nothing else is
 * going to ask for — a cooldown that has expired with no caller behind it,
 * or a reconnect whose timer was lost with the page that held it.
 */
function startWatchdog() {
  if (watchdog) return;
  watchdog = setInterval(() => {
    const now = clock();
    if (holder?.conn?.open) {
      if (now - lastFrameAt > SILENCE_MS) {
        // Not "close and hope": closing is what triggers the reconnect below,
        // and a socket this quiet has already stopped being a connection.
        attempts = 0;
        holder.conn.close();
      }
      return;
    }
    if (!holder && wanted() && !reconnectTimer && now >= closedUntil) open().catch(() => {});
  }, WATCHDOG_EVERY_MS);
  watchdog.unref?.();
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
    /**
     * Frames for the whole connection that arrived before anyone was reading.
     *
     * There is a gap, and it is unavoidable rather than careless: the socket
     * becomes usable when the agent's `ready` lands, and the caller that
     * attaches a reader learns about that a microtask later, through a
     * promise. A `session_changed` arriving in between has nowhere to go.
     *
     * That is a small window and an expensive loss — the change it carries is
     * the one saying the conversation moved while this client was away, and a
     * lost one is silent and permanent. So the connection holds them until
     * somebody reads, which is all a queue is for anywhere else in this file.
     *
     * Heartbeats are not kept: a `ping` is evidence of the moment it arrives
     * and worth nothing afterwards.
     */
    const early = [];
    const EARLY_MAX = 32;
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
    timer.unref?.();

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
        // Whatever was said before there was anybody to say it to. The first
        // reader takes them; there is no second delivery.
        if (early.length) {
          for (const missed of early.splice(0)) reader.push(missed);
        }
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

      // Anything at all is proof the connection is a connection.
      lastFrameAt = clock();

      if (frame.type === 'ready') {
        clientId = frame.clientId ?? null;
        /*
         * Rejoin, every time, without being asked.
         *
         * This is the line the stale panel was missing. The caller that first
         * said which conversation it had open may have said it minutes ago to
         * a socket that no longer exists; re-sending here is what makes a
         * reconnect invisible to everything above this file.
         */
        if (desired.watch !== null) conn.send({ type: 'watch', sessionId: desired.watch });
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(conn);
        }
        announce();
        return;
      }

      // The room is confirmed, which is a different fact from being connected.
      // Recorded here *and* passed on: the panel draws the difference, and it
      // decides whether to keep polling on it — a connection in no room has
      // to leave the fallback running, which is the failure that started all
      // of this.
      if (frame.type === 'watching') {
        joined = frame.id ?? null;
        announce();
      }

      // Addressed to a subscription, or to the connection as a whole. The
      // heartbeat and `session_changed` are the latter, and both go to every
      // reader: `ping` because forwarding it is what keeps an MV3 worker
      // alive, and `session_changed` because it is the panel's business.
      if (frame.sub === undefined || frame.sub === null) {
        if (subs.size === 0 && frame.type !== 'ping') {
          early.push(frame);
          if (early.length > EARLY_MAX) early.shift();
        }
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
      joined = null;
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
      // A connection that worked and went is reopened, because this client
      // still wants one. Nothing above has to know it happened.
      scheduleReconnect();
      announce();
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
 * Whether the agent is there to take a handshake (D580).
 *
 * Asked before every one, because a refused WebSocket is not this file's to
 * keep quiet: Chrome logs "WebSocket connection to … failed" in the
 * extension's Errors page whatever the code does with the failure, once per
 * attempt, so an agent being restarted — or simply not running — filled that
 * page with one entry per retry. A refused `fetch` is not logged there. Any
 * answer at all counts as there; only no answer, in `PROBE_TIMEOUT_MS`, is
 * not. It costs one loopback request per connect, never one per frame.
 */
async function answers(base) {
  if (typeof fetch !== 'function') return true;
  const origin = base || globalThis.location?.origin || '';
  try {
    const res = await fetch(`${origin}/health`, {
      cache: 'no-store',
      ...(typeof AbortSignal?.timeout === 'function' ? { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) } : {}),
    });
    res.body?.cancel?.().catch?.(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * The handshake, once the agent has answered (D580). Nothing answering is a
 * failed attempt like any other — the same backoff, or the same cooldown — and
 * no socket was made to be logged.
 */
async function reach(args) {
  if (!(await answers(args.base))) throw new LiveError('agent_down', 'nothing answered at /health');
  // Dropped or pointed elsewhere while it asked: this attempt is not wanted.
  if (openArgs !== args) throw new LiveError('ws_dropped', 'the connection was dropped while it was asked for');
  return connect(args);
}

/** Open, reusing or awaiting whatever this client already has in hand. */
async function open() {
  if (holder?.conn?.open) return holder.conn;
  if (holder?.pending) {
    try {
      return await holder.pending;
    } catch {
      return null;
    }
  }
  if (!openArgs) return null;

  clearReconnect();
  const pending = reach(openArgs);
  holder = { pending, conn: null };
  announce();
  try {
    const conn = await pending;
    holder = { pending: null, conn };
    everOpened = true;
    attempts = 0;
    closedUntil = 0;
    lastFrameAt = clock();
    announce();
    return conn;
  } catch (err) {
    // Dropped while the agent was asked (D580): not a failure of this
    // connection, and a newer one may already be on its way.
    if (err?.code === 'ws_dropped') {
      if (holder?.pending === pending) holder = null;
      announce();
      return null;
    }
    holder = null;
    attempts += 1;
    // The two failure kinds. One has never worked here and is not worth
    // four seconds before every reply; the other worked a moment ago.
    if (everOpened) scheduleReconnect();
    else closedUntil = clock() + RETRY_AFTER_MS;
    announce();
    return null;
  }
}

/**
 * The shared connection, opening it if this client has none.
 *
 * Returns null rather than throwing when the socket cannot be had, because
 * every caller's answer to that is the same: use SSE this time.
 */
export async function live({ base, token, csrf, enabled = true, now = null }) {
  if (!enabled) return null;
  if (typeof WebSocket === 'undefined') return null;
  if (now) clock = now;
  openArgs = { base, token, csrf };
  startWatchdog();
  if (holder?.conn?.open) return holder.conn;
  if (holder?.pending) {
    try {
      return await holder.pending;
    } catch {
      return null;
    }
  }
  // Not trying again yet. The caller uses SSE, and does not wait to be told.
  if (!everOpened && clock() < closedUntil) return null;
  return open();
}

/**
 * The user is here — check the connection is real, and hurry it if not.
 *
 * Called from whatever says somebody is present: the page becoming visible, a
 * click, a key, the mouse moving. It exists because the two ways a socket
 * fails silently are both invisible from the page: one that is open and dead,
 * and one that is waiting out a backoff nobody is watching.
 *
 * An upgrade that has **never** worked here still serves its cooldown. The
 * user being present is not evidence that a network which eats upgrades has
 * stopped, and honouring a poke there would mean a four-second handshake on
 * every wake for as long as the page is open.
 */
export function pokeLive() {
  if (!openArgs) return liveState();
  if (holder?.conn?.open) {
    if (clock() - lastFrameAt > SILENCE_MS) {
      // Closing schedules a reconnect; somebody is here, so it happens now
      // instead of a second from now.
      attempts = 0;
      holder.conn.close();
      clearReconnect();
      open().catch(() => {});
    }
    return liveState();
  }
  if (holder?.pending) return liveState();
  if (!wanted()) return liveState();
  if (everOpened) {
    attempts = 0;
    clearReconnect();
    open().catch(() => {});
  }
  return liveState();
}

/**
 * Wait for the next connection, for a reader that means to span reconnects.
 *
 * Resolves with the connection, or null when the wait is abandoned — an
 * aborted caller, or nothing wanting a connection any more.
 */
export function waitForLive({ signal } = {}) {
  if (holder?.conn?.open) return Promise.resolve(holder.conn);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      off();
      signal?.removeEventListener?.('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish(null);
    const off = onLive(() => {
      if (holder?.conn?.open) finish(holder.conn);
      else if (!wanted()) finish(null);
    });
    if (signal) {
      if (signal.aborted) return finish(null);
      signal.addEventListener('abort', onAbort, { once: true });
    }
    // Nothing is going to ask on this reader's behalf if the cooldown has
    // passed with no caller behind it; the watchdog is the other half of this.
    if (!holder && wanted()) open().catch(() => {});
  });
}

/**
 * Drop the connection — a signed-out panel, a changed port, a test.
 *
 * Everything is cleared, including what was being watched: every caller has
 * changed something about how the agent is reached, so the last failure says
 * nothing about what the next attempt will do, and the room this client was
 * in belonged to a session that is over.
 */
export function dropLive() {
  clearReconnect();
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  const conn = holder?.conn;
  holder = null;
  desired.watch = null;
  desired.readers = 0;
  joined = null;
  everOpened = false;
  attempts = 0;
  closedUntil = 0;
  openArgs = null;
  lastFrameAt = 0;
  // Including a clock a caller supplied: `now` belongs to one run of this
  // connection, and a frozen one outliving it makes every later cooldown and
  // every silence check answer about a moment that has passed.
  clock = () => Date.now();
  conn?.close();
  announce();
}

/** The connection this client already holds, without opening one. */
export function currentLive() {
  return holder?.conn?.open ? holder.conn : null;
}
