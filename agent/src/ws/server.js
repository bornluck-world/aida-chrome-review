import { randomUUID } from 'node:crypto';

import { WebSocketServer } from 'ws';

import { runChatTurn, followTurn, busyReason, fillTurnPictures } from '../routes/chat.js';
import { createRooms } from '../chat/rooms.js';
import { isSameOrigin, isAllowed } from '../middleware/origin.js';
import { isRemote } from '../middleware/remote.js';
import { safeEqual } from '../token.js';
import { log } from '../logger.js';
import { wsChannel } from './channel.js';

/**
 * Chat over one duplex connection.
 *
 * Everything here is a second way to reach what `routes/chat.js` already does
 * — `runChatTurn` and `followTurn` are imported, not reimplemented — plus the
 * two things a one-way stream could not do at all:
 *
 *   - **the reverse direction.** Stop, an approval and a kill are `POST`s
 *     today, sent alongside a stream that only ever talks. Here they are
 *     frames on the connection that is already open.
 *   - **being told.** A conversation open on two devices stays in step by
 *     polling for a revision every three seconds ([D216]). A socket is told in
 *     the tick the transcript moved, by the room it is in (`chat/rooms.js`).
 *
 * SSE is untouched and remains the default. This is opt-in, and a failed
 * upgrade falls back to it — a transport preference must never be the reason
 * chat stops working.
 *
 * ---
 *
 * **The upgrade is not behind the middleware, and that is the whole risk.**
 * An `upgrade` event never enters Express, so `remoteGuard`, `originGuard` and
 * `requireAuth` do not run. All three are applied by hand below, and two of
 * them need a *stricter* rule here than they have on HTTP:
 *
 *   - `originGuard` lets a request with no `Origin` through, because a caller
 *     with no `Origin` is curl or MCP and is still token-gated. A browser
 *     always sends `Origin` on a handshake, so here an absent one is refused
 *     rather than waved past.
 *   - a WebSocket is **not subject to CORS**. A hostile page's connection is
 *     made by the browser and carries the cookie; nothing refuses it unless
 *     this does. So the Origin check is the control, not a courtesy.
 *
 * And the bearer token cannot be a header, because `new WebSocket(url)` sets
 * none. It travels as a subprotocol instead of in the query string: a URL
 * reaches logs, process lists and error reports, and the token is the
 * credential for a port that runs a shell.
 *
 * [D216]: ../../../SUMMARIZE.md#d216
 */

/** The path a panel connects to. One socket, every subscription. */
export const WS_PATH = '/ws/chat';

/**
 * How the token travels, since a header cannot.
 *
 * `Sec-WebSocket-Protocol` is the one request header the browser API lets a
 * page set, through the `protocols` argument. The server must echo the value
 * it accepted or the browser fails the connection, which is handled below.
 */
const BEARER_PROTOCOL = 'aida.bearer.';

/**
 * The same 15 seconds SSE uses, and for the same reason.
 *
 * Not a protocol ping. `ws` can send one and the browser answers it in C++
 * without waking any JavaScript — which is exactly what must *not* happen
 * here, because the point of the heartbeat is to be an event. An MV3 service
 * worker is collected after ~30s with no extension API activity, the panel's
 * port forwards whatever arrives, and a port message is that activity. A turn
 * that shells out sends nothing else for as long as the command runs.
 *
 * So the heartbeat is an ordinary application message and reaches the panel as
 * the `ping` it already knows. `ws`'s own ping/pong is kept as well, for
 * noticing a peer that has gone without saying so.
 */
const HEARTBEAT_MS = 15_000;

/** Long enough for a first frame; short enough that a silent opener is not free. */
const HELLO_GRACE_MS = 10_000;

/** What the handshake refused, as a close code and a reason. */
const REFUSALS = {
  origin_missing: 'a WebSocket handshake from a browser always names its origin',
  origin_not_allowed: 'origin is not paired with this agent',
  invalid_token: 'the bearer token is not this agent\'s',
  sign_in_required: 'no session and no token',
  token_not_accepted_remotely: 'a token is a local credential',
};

export function createWsServer(ctx, { peerAddress = (req) => req.socket.remoteAddress } = {}) {
  const wss = new WebSocketServer({ noServer: true, clientTracking: true });
  const rooms = createRooms();

  /**
   * Decide the handshake.
   *
   * Returns `{ ok: true, auth, protocol }` or `{ error }`. Separated from the
   * upgrade plumbing so it can be tested as the decision it is, rather than
   * through a socket.
   */
  function admit(req) {
    const remote = isRemote(req, peerAddress);
    const origin = req.headers.origin ?? '';

    // Stricter than `originGuard` on purpose — see the head of this file.
    if (!origin) return { error: 'origin_missing' };
    // `isSameOrigin` reads one header through Express's accessor, which a raw
    // upgrade request does not have.
    const shim = { get: (name) => req.headers[String(name).toLowerCase()] };
    if (!isSameOrigin(shim, origin) && !isAllowed(ctx, origin, false)) {
      return { error: 'origin_not_allowed' };
    }

    // The token, as a subprotocol. `Sec-WebSocket-Protocol` is a list.
    const offered = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const bearer = offered.find((p) => p.startsWith(BEARER_PROTOCOL));
    if (bearer) {
      // A token is the extension's and a CLI's credential, and neither is on
      // another machine (`middleware/remote.js`).
      if (remote) return { error: 'token_not_accepted_remotely' };
      if (!safeEqual(bearer.slice(BEARER_PROTOCOL.length), ctx.token)) return { error: 'invalid_token' };
      return { ok: true, auth: 'token', protocol: bearer };
    }

    // Otherwise the web panel's cookie, which rides along on the handshake by
    // itself. It proves the session and nothing about who opened it, so the
    // connection is not usable until its first frame carries the CSRF token.
    const session = ctx.web?.sessionFor?.(req) ?? null;
    if (session) return { ok: true, auth: 'session', csrf: session.csrf, protocol: null };

    return { error: 'sign_in_required' };
  }

  /** Drive one connection until it goes. */
  function serve(socket, { auth, csrf }) {
    /**
     * This connection's name, told to it and sent back by it.
     *
     * A panel saves its transcript over HTTP while holding this socket, so
     * without a name the agent cannot tell the device that wrote a change from
     * the devices that need to hear about it — and announcing to the writer
     * makes it re-open the conversation it just saved. The panel puts this in
     * `x-aida-client` on the save, and `announce` skips it.
     */
    socket.aidaClientId = randomUUID();
    /** Live subscriptions on this socket, by the id the client gave them. */
    const subs = new Map();
    /**
     * Whether this connection may do anything yet.
     *
     * A token connection proved itself in the handshake. A cookie one has
     * not: the cookie is sent by the browser whoever opened the page, so the
     * first frame has to be `hello` with the CSRF token the panel was served
     * with. Anything else, or nothing at all, and the socket is closed.
     */
    let ready = auth === 'token';
    // On the socket as well, so a broadcast can skip a connection that has
    // not proved itself yet.
    socket.aidaReady = ready;
    const readyFrame = () => JSON.stringify({ type: 'ready', clientId: socket.aidaClientId });
    // A token connection proved itself in the handshake, so it is usable now
    // and is told its name without having to ask.
    if (ready) socket.send(readyFrame());

    const hello = ready ? null : setTimeout(() => {
      if (!ready) socket.close(1008, 'hello expected');
    }, HELLO_GRACE_MS);
    hello?.unref?.();

    const beat = setInterval(() => {
      if (socket.readyState !== 1) return;
      // An ordinary message, deliberately — see HEARTBEAT_MS.
      socket.send(JSON.stringify({ type: 'ping' }));
      socket.ping();
    }, HEARTBEAT_MS);
    beat.unref?.();

    const fail = (sub, code, detail) => {
      if (socket.readyState !== 1) return;
      socket.send(JSON.stringify({ sub, type: 'error', code, error: code, message: detail, detail }));
    };

    /** End one subscription's producer and forget it. */
    function dropSub(id) {
      const channel = subs.get(id);
      if (!channel) return;
      subs.delete(id);
      channel.drop();
    }

    async function onFrame(frame) {
      const { type, sub = null } = frame;

      if (!ready) {
        // The one frame a half-open connection may send.
        if (type !== 'hello' || !safeEqual(String(frame.csrf ?? ''), csrf ?? '')) {
          return socket.close(1008, 'hello expected');
        }
        ready = true;
        socket.aidaReady = true;
        clearTimeout(hello);
        return socket.send(readyFrame());
      }

      switch (type) {
        case 'hello':
          // Already proved. Answered rather than ignored so a reconnecting
          // panel that always sends one does not have to know the difference.
          return socket.send(readyFrame());

        case 'start': {
          if (sub === null) return fail(sub, 'invalid_request', 'a subscription needs a sub id');
          if (subs.has(sub)) return fail(sub, 'invalid_request', 'that sub id is already running');
          let provider;
          try {
            provider = ctx.providers.resolve(frame.provider);
          } catch (err) {
            // The socket's version of the route's 400: there is no status code
            // here, so the refusal is a frame on the subscription that asked.
            return fail(sub, err.code ?? 'invalid_request', err.message);
          }
          // One turn at a time in a conversation (D310): the socket's 409.
          const busy = busyReason(ctx, frame.sessionId);
          if (busy) return fail(sub, 'busy', busy);
          const channel = wsChannel(socket, sub, { onClose: () => subs.delete(sub) });
          subs.set(sub, channel);
          const { sub: _sub, type: _type, ...body } = frame;
          // Pictures by link (D483), filled as the route fills them.
          const unfilled = fillTurnPictures(ctx, body);
          if (unfilled) {
            subs.delete(sub);
            return fail(sub, 'invalid_request', unfilled);
          }
          // The socket's own id is the writer, so this device is not told
          // about the lines it is already watching being written.
          await runChatTurn(ctx, { body, provider, stream: channel, client: socket.aidaClientId ?? null });
          return undefined;
        }

        case 'follow': {
          if (sub === null) return fail(sub, 'invalid_request', 'a subscription needs a sub id');
          if (subs.has(sub)) return fail(sub, 'invalid_request', 'that sub id is already running');
          const channel = wsChannel(socket, sub, { onClose: () => subs.delete(sub) });
          subs.set(sub, channel);
          if (!followTurn(ctx, frame.turnId, channel)) {
            subs.delete(sub);
            return fail(sub, 'unknown_turn', `No turn ${frame.turnId}.`);
          }
          return undefined;
        }

        case 'detach':
          // This reader leaving, which the turn survives — the port's
          // `detach`, by its own name.
          return dropSub(sub);

        case 'stop': {
          const stopped = ctx.turns.stop(frame.turnId, { by: 'socket' });
          if (!stopped) return fail(sub, 'unknown_turn', `No turn ${frame.turnId}.`);
          return undefined;
        }

        case 'decision': {
          const job = ctx.jobs.get(frame.jobId);
          if (!job) return fail(sub, 'unknown_job', `No job ${frame.jobId}.`);
          if (typeof frame.approved !== 'boolean') {
            return fail(sub, 'invalid_request', 'approved must be a boolean');
          }
          if (!ctx.jobs.decide(job.id, { approved: frame.approved, by: 'user' })) {
            return fail(sub, 'not_awaiting_approval', `Job ${job.id} is ${job.state}.`);
          }
          return undefined;
        }

        case 'kill': {
          const job = ctx.jobs.get(frame.jobId);
          if (!job) return fail(sub, 'unknown_job', `No job ${frame.jobId}.`);
          ctx.jobs.kill(job.id);
          return undefined;
        }

        case 'watch':
          // What this panel has open. Replaces whatever it had before, which
          // is what lets one device follow a conversation while another is
          // somewhere else entirely.
          rooms.watch(socket, frame.sessionId ?? null);
          /*
           * Answered, and that answer is load-bearing.
           *
           * "Connected" and "connected and in the room" are two different
           * states, and the whole of the stale-panel bug lived in the gap: a
           * socket whose `watch` never landed goes on sending heartbeats, so
           * the client believes it is live, silences its own fallback poll and
           * is told about nothing ever again. Without an ack there is no way
           * for a client to tell those two states apart, so it cannot notice.
           */
          return socket.send(JSON.stringify({ type: 'watching', id: rooms.openIn(socket) }));

        case 'pong':
          return undefined;

        default:
          return fail(sub, 'unknown_frame', `No frame type ${type}.`);
      }
    }

    socket.on('message', (raw) => {
      let frame;
      try {
        frame = JSON.parse(String(raw));
      } catch {
        return socket.close(1007, 'frames are JSON');
      }
      if (!frame || typeof frame.type !== 'string') return socket.close(1007, 'a frame names its type');
      // A frame that throws must not take the connection — or the agent — with
      // it. `onFrame` is async, so this covers both halves.
      Promise.resolve()
        .then(() => onFrame(frame))
        .catch((err) => {
          log.error('ws_frame_failed', { type: frame.type, message: err?.message });
          fail(frame.sub ?? null, 'failed', err?.message ?? 'the frame could not be handled');
        });
    });

    socket.on('close', () => {
      clearInterval(beat);
      clearTimeout(hello);
      rooms.leave(socket);
      // Every producer still writing to this socket is told its reader has
      // gone, which for a turn means only that — the turn itself carries on.
      for (const id of [...subs.keys()]) dropSub(id);
    });

    socket.on('error', (err) => log.warn('ws_socket_error', { message: err?.message }));
  }

  /** An HTTP upgrade: an app's DevTools socket, chat's, or refused. */
  function upgrade(req, socket, head) {
    let path;
    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch {
      path = req.url;
    }
    // An app's DevTools socket (D503), with checks of its own.
    if (ctx.electron?.upgrade?.(req, socket, head, path)) return undefined;
    if (path !== WS_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }

    const verdict = admit(req);
    if (!verdict.ok) {
      log.warn('ws_refused', { why: verdict.error, origin: req.headers.origin ?? null });
      // Refused at the handshake, so this is an HTTP response rather than
      // a close frame: the connection is not a WebSocket yet.
      const status = verdict.error === 'sign_in_required' ? '401 Unauthorized' : '403 Forbidden';
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nX-Aida-Error: ${verdict.error}\r\n\r\n`);
      return socket.destroy();
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      log.info('ws_open', { auth: verdict.auth, sockets: wss.clients.size });
      serve(ws, verdict);
    });
  }

  return {
    rooms,

    /** Hang the upgrade handler off a listening server. */
    attach(server) {
      server.on('upgrade', upgrade);
    },

    /** One handshake, for Manage → Tunnel's listener (D649), which checks it first. */
    upgrade,

    /**
     * Tell everyone with this conversation open that it moved.
     *
     * Wired to the store, which raises it on a write that changed what was
     * said. The panel does with it what the three-second poll makes it do
     * today — re-open the conversation and merge — so the behaviour [D216]
     * proved live is reused rather than rewritten, and only the thing that
     * triggers it has changed.
     */
    announce(sessionId, at, writer = null) {
      if (!sessionId) return 0;
      // The timecode it moved to, so a device that already has that one does
      // nothing, and one that is behind knows by how much (D233).
      const frame = JSON.stringify({ type: 'session_changed', id: sessionId, at });
      let told = 0;
      for (const member of rooms.others(sessionId)) {
        if (member.readyState !== 1) continue;
        // The device that made the change already has it.
        if (writer && member.aidaClientId === writer) continue;
        member.send(frame);
        told += 1;
      }
      if (told) log.info('session_announced', { id: sessionId, at, told });
      return told;
    },

    /**
     * Tell the room a turn has begun in its conversation.
     *
     * The question was saved before the turn started, so a device that hears
     * this catches up to show it and then picks the turn up, streaming the
     * reply as it is written rather than finding it at the first command or
     * at the end. Everyone in the room is told, the device that started it
     * included: that one is already drawing the turn and does nothing with it.
     */
    announceTurn(sessionId, turnId) {
      if (!sessionId) return 0;
      const frame = JSON.stringify({ type: 'turn_started', id: sessionId, turnId });
      let told = 0;
      for (const member of rooms.others(sessionId)) {
        if (member.readyState !== 1) continue;
        member.send(frame);
        told += 1;
      }
      if (told) log.info('turn_announced', { id: sessionId, turnId, told });
      return told;
    },

    /**
     * Tell the room a conversation is being compacted, or is not any more.
     *
     * A lock rather than news, which is why everyone in the room hears it
     * including the device that started it: a compaction replaces the live
     * transcript with a summary of itself, and a turn started against the old
     * one lands on lines that are about to stop existing. It carries the
     * state rather than a "go and look", because there is nothing to look at
     * — the conversation on disk has not changed yet (D236).
     */
    announceCompacting(sessionId, compacting, progress = null) {
      if (!sessionId) return 0;
      // Which part of a compaction in parts is being written (D467), while it runs.
      const parts = compacting && progress && Number.isInteger(progress.part) && Number.isInteger(progress.parts)
        ? { part: progress.part, parts: progress.parts } : {};
      const frame = JSON.stringify({ type: 'session_compacting', id: sessionId, compacting: Boolean(compacting), ...parts });
      let told = 0;
      for (const member of rooms.others(sessionId)) {
        if (member.readyState !== 1) continue;
        member.send(frame);
        told += 1;
      }
      if (told) log.info('compacting_announced', { id: sessionId, compacting: Boolean(compacting), told });
      return told;
    },

    /**
     * What a compaction is doing (D563): its reasoning, the summary as it is
     * written, its steps, as one snapshot for the chat's card. Everyone in
     * the room, the device that started it too. Not logged: it comes four
     * times a second.
     */
    announceCompactProgress(sessionId, progress) {
      if (!sessionId || !progress) return 0;
      const frame = JSON.stringify({ type: 'compact_progress', id: sessionId, progress });
      let told = 0;
      for (const member of rooms.others(sessionId)) {
        if (member.readyState !== 1) continue;
        member.send(frame);
        told += 1;
      }
      return told;
    },

    /**
     * Tell the room a conversation's scheduled tasks changed: one was added,
     * edited, copied or removed, or one fired, started or finished.
     *
     * Everyone in the room, the device that made the change included, because
     * the loop makes changes no device asked for and the frame is the same
     * either way. It names the conversation and nothing else: the list is
     * short and a panel reads it again, which is cheaper than keeping two
     * copies in step.
     */
    announceScheduler(sessionId) {
      if (!sessionId) return 0;
      const frame = JSON.stringify({ type: 'scheduler_changed', id: sessionId });
      let told = 0;
      for (const member of rooms.others(sessionId)) {
        if (member.readyState !== 1) continue;
        member.send(frame);
        told += 1;
      }
      return told;
    },

    /**
     * Tell every device what a conversation is now called and which model it
     * is on.
     *
     * Everyone, not only the room: a title is in every device's list of
     * conversations, so a rename is news to a device looking at some other
     * conversation too. The one that open it also puts it in its title field
     * and its model picker. It carries the values rather than a "go and look",
     * because four short strings are cheaper to send than the round trip they
     * would cause on every device at once.
     *
     * Not a transcript change, so it moves no transcript timecode and wakes
     * no redraw. It carries `metaAt`, the settings' own timecode, which is how
     * a device tells this event from an older one that overtook it.
     */
    announceMeta(sessionId, meta, writer = null) {
      if (!sessionId) return 0;
      const frame = JSON.stringify({ type: 'session_meta', id: sessionId, ...meta });
      let told = 0;
      for (const client of wss.clients) {
        if (client.readyState !== 1 || !client.aidaReady) continue;
        if (writer && client.aidaClientId === writer) continue;
        client.send(frame);
        told += 1;
      }
      if (told) log.info('session_meta_announced', { id: sessionId, told });
      return told;
    },

    /**
     * Tell every device the list of conversations changed: one was started,
     * or one was deleted (D258).
     *
     * Everyone, not only a room, for the reason `announceMeta` gives: the list
     * is on every device, whatever it has open. It carries the id and what
     * happened rather than the list, because a device re-reads its list
     * anyway and the list is the one thing it must not get half of. The
     * device that made the change is left out — it has its list already.
     */
    announceSessions(sessionId, change, writer = null) {
      if (!sessionId) return 0;
      const frame = JSON.stringify({ type: 'sessions_changed', id: sessionId, change });
      let told = 0;
      for (const client of wss.clients) {
        if (client.readyState !== 1 || !client.aidaReady) continue;
        if (writer && client.aidaClientId === writer) continue;
        client.send(frame);
        told += 1;
      }
      if (told) log.info('sessions_announced', { id: sessionId, change, told });
      return told;
    },

    /**
     * Tell every device a conversation's turn started or ended, its tasks
     * changed, or the agents it may ask did — `change` is `turn`,
     * `scheduler` or `agents`.
     *
     * Everyone, not only the room, and the device that caused it included:
     * Manage lists every conversation, whichever one is open, and the loop
     * makes changes no device asked for. It names the conversation and what
     * kind of thing moved; a device on Manage reads the list again.
     */
    announceActivity(sessionId, change) {
      if (!sessionId) return 0;
      const frame = JSON.stringify({ type: 'activity', id: sessionId, change });
      let told = 0;
      for (const client of wss.clients) {
        if (client.readyState !== 1 || !client.aidaReady) continue;
        client.send(frame);
        told += 1;
      }
      return told;
    },

    get connections() {
      return wss.clients.size;
    },

    close() {
      for (const client of wss.clients) client.close(1001, 'agent going away');
      wss.close();
    },

    // Tested directly: the handshake decision is the new security surface, and
    // it is worth asserting as a decision rather than through a socket.
    admit,
  };
}
