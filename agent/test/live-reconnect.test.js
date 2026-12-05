import test from 'node:test';
import assert from 'node:assert/strict';

/*
 * The connection, driven as itself.
 *
 * `live.js` is the one piece of the extension free of `chrome.*`, so it can be
 * run rather than asserted about as a string ([D139]). What is run here is the
 * lifecycle, which is the part that was wrong: a socket that dropped was never
 * reopened, and an id given to a socket that did not exist was thrown away —
 * so every connection made afterwards was in no room, delivered heartbeats
 * forever, and looked from the panel exactly like a working one.
 *
 * A fake socket rather than the agent's: opening, failing, closing and going
 * quiet are all states a real connection reaches on its own schedule, and the
 * whole subject here is what this end does about each of them.
 *
 * [D139]: ../../SUMMARIZE.md#d139
 */

/** Every socket the client has constructed, in order. */
const opened = [];

class FakeSocket {
  static OPEN = 1;

  constructor(url, protocols = null) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = 0;
    this.sent = [];
    this.handlers = new Map();
    opened.push(this);
  }

  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  send(raw) {
    this.sent.push(JSON.parse(raw));
  }

  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', { code });
  }

  emit(type, event) {
    for (const fn of this.handlers.get(type) ?? []) fn(event);
  }

  /* ---- what the other end does ---- */

  /** The handshake succeeds and the agent names the connection. */
  accept(clientId = 'client-1') {
    this.readyState = FakeSocket.OPEN;
    this.emit('open', {});
    this.deliver({ type: 'ready', clientId });
  }

  /** The handshake is refused. A browser says nothing about why. */
  refuse() {
    this.emit('error', {});
  }

  deliver(frame) {
    this.emit('message', { data: JSON.stringify(frame) });
  }

  /** What this socket was told to watch, most recently. */
  get watched() {
    return this.sent.filter((f) => f.type === 'watch').at(-1) ?? null;
  }
}

globalThis.WebSocket = FakeSocket;

/*
 * The agent's `/health`, asked before every handshake (D580). Faked, so no
 * test here ever reaches a real agent on 8787; `agentUp` false is an agent
 * that is not running, whose port refuses.
 */
let agentUp = true;
/** Every `/health` asked, in order. */
const probed = [];
globalThis.fetch = async (url) => {
  probed.push(String(url));
  if (!agentUp) throw new TypeError('Failed to fetch');
  return { ok: true, status: 200, body: null };
};

const {
  live,
  dropLive,
  setWatch,
  pokeLive,
  liveState,
  currentLive,
  holdLive,
} = await import('../../extension/lib/live.js');

/*
 * Enough of the extension for `agent-client.js` to load: it is the half that
 * turns "this panel has a conversation open" into a frame, and the half that
 * keeps one reader running across however many sockets that takes.
 */
globalThis.chrome = {
  storage: {
    local: {
      get: async () => ({ chatTransport: 'ws', token: 'a-token', port: 8787 }),
      set: async () => {},
      remove: async () => {},
    },
  },
};

const { watchSession, liveEvents } = await import('../../extension/lib/agent-client.js');

const ARGS = { base: 'http://127.0.0.1:8787', token: 'a-token' };
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** Open a connection and hand back the socket behind it. */
async function connect(args = ARGS) {
  const pending = live(args);
  await wait(0);
  const socket = opened.at(-1);
  socket.accept();
  const conn = await pending;
  return { conn, socket };
}

test.beforeEach(() => {
  dropLive();
  opened.length = 0;
  probed.length = 0;
  agentUp = true;
});

test.after(() => dropLive());

test('a connection that drops is reopened, and rejoins its room unasked', async () => {
  setWatch('conv-1');
  const { conn, socket } = await connect();
  assert.ok(conn, 'the first connection opened');
  assert.deepEqual(socket.watched, { type: 'watch', sessionId: 'conv-1' },
    'the id given before there was a socket is what the socket joined with');

  socket.close(1006);
  assert.equal(currentLive(), null, 'and it is gone');

  // The backoff's first rung. Nothing above this file asked for any of it.
  await wait(1_300);
  assert.equal(opened.length, 2, 'the connection came back on its own');
  opened[1].accept();
  await wait(0);
  assert.deepEqual(opened[1].watched, { type: 'watch', sessionId: 'conv-1' },
    'a reconnect is in the room it was in — the whole of the stale-panel bug');
});

test('an id given with no connection is not lost', async () => {
  // The old `watchSession` answered `{ watching: null }` here and forgot it,
  // which is how a panel ended up connected to an agent that had nobody to
  // tell. Nothing is open at this point at all.
  setWatch('conv-2');
  assert.equal(currentLive(), null);

  const { socket } = await connect();
  assert.deepEqual(socket.watched, { type: 'watch', sessionId: 'conv-2' });
});

test('connected and in the room are two different states', async () => {
  setWatch('conv-3');
  const { socket } = await connect();
  assert.equal(liveState(), 'connecting',
    'a connection whose watch is unacknowledged must not report itself live');

  socket.deliver({ type: 'watching', id: 'conv-3' });
  assert.equal(liveState(), 'live');

  // And a room the agent did not put this client in stays unclaimed.
  setWatch('conv-4');
  assert.equal(liveState(), 'connecting');
  socket.deliver({ type: 'watching', id: 'conv-9' });
  assert.equal(liveState(), 'connecting', 'somebody else’s room is not this one');
});

test('an upgrade that has never worked is not retried before every reply', async () => {
  let at = 0;
  const now = () => at;

  const first = live({ ...ARGS, now });
  await wait(0);
  opened.at(-1).refuse();
  assert.equal(await first, null, 'the caller is told to use SSE');
  assert.equal(opened.length, 1);

  assert.equal(await live({ ...ARGS, now }), null);
  assert.equal(opened.length, 1, 'and no second handshake inside the cooldown');

  at = 61_000;
  const third = live({ ...ARGS, now });
  await wait(0);
  assert.equal(opened.length, 2, 'one after it, though');
  opened.at(-1).accept();
  assert.ok(await third);
});

test('a socket that is open and has gone quiet is replaced, not believed', async () => {
  let at = 1_000;
  const now = () => at;
  setWatch('conv-5');
  const pending = live({ ...ARGS, now });
  await wait(0);
  const socket = opened.at(-1);
  socket.accept();
  await pending;

  // Inside the window: three heartbeats have not been missed yet.
  at = 1_000 + 30_000;
  pokeLive();
  assert.equal(opened.length, 1, 'a quiet connection is not a dead one');
  assert.equal(socket.readyState, FakeSocket.OPEN);

  // Past it. `readyState` still says OPEN here, which is exactly the problem:
  // a slept laptop or a collected worker leaves a socket that reports itself
  // open and delivers nothing for as long as anyone will wait.
  at = 1_000 + 46_000;
  pokeLive();
  assert.equal(socket.readyState, 3, 'the dead one was closed');
  await wait(0);
  assert.equal(opened.length, 2, 'and replaced at once, because somebody is here');
  opened[1].accept();
  await wait(0);
  assert.deepEqual(opened[1].watched, { type: 'watch', sessionId: 'conv-5' });
});

test('a poke during a backoff reconnects now rather than at the end of it', async () => {
  setWatch('conv-6');
  const { socket } = await connect();
  socket.close(1006);
  assert.equal(opened.length, 1, 'the retry is a second away');

  pokeLive();
  await wait(0);
  assert.equal(opened.length, 2, 'and the person waiting does not wait for it');
  opened[1].accept();
  await wait(0);
  assert.equal(liveState(), 'connecting', 'connected, not yet acknowledged');
});

test('a poke does not reopen an upgrade that has never worked', async () => {
  // The user being present is not evidence that a network which eats upgrades
  // has stopped eating them. Honouring it would mean a four-second handshake
  // on every wake for as long as the page is open.
  setWatch('conv-7');
  const first = live({ ...ARGS, now: () => 0 });
  await wait(0);
  opened.at(-1).refuse();
  assert.equal(await first, null);
  const made = opened.length;

  pokeLive();
  pokeLive();
  await wait(0);
  assert.equal(opened.length, made, 'still serving the cooldown');
});

test('nothing reconnects once nothing wants a connection', async () => {
  const { socket } = await connect();
  assert.equal(holdLive(0), 0, 'no readers');
  // No watch and no reader: this client has said it is done.
  socket.close(1006);
  await wait(1_300);
  assert.equal(opened.length, 1, 'a connection nobody wants is not chased');
});

test('every reader is told when the connection goes, rather than left hanging', async () => {
  setWatch('conv-8');
  const { conn, socket } = await connect();
  const reader = conn.listen();

  socket.deliver({ type: 'session_changed', id: 'conv-8', at: '20260923010203.4567' });
  assert.deepEqual(await reader.next(), {
    value: { type: 'session_changed', id: 'conv-8', at: '20260923010203.4567' },
    done: false,
  });

  socket.close(1006);
  const last = await reader.next();
  assert.equal(last.value?.code, 'ws_closed', 'the gap is reported, not hidden');
  assert.equal((await reader.next()).done, true);
});


/* ---------- and the two callers above it ---------- */

test('the panel saying what it has open is remembered, not answered with null', async () => {
  // `watchSession` used to give up when there was no socket, which is how a
  // panel came to hold a connection the agent had put in no room.
  const asked = watchSession('conv-a');
  await wait(0);
  const socket = opened.at(-1);
  assert.ok(socket, 'asking opens one rather than waiting to be needed');
  socket.accept();

  const answer = await asked;
  assert.equal(answer.watching, 'conv-a', 'the id is kept whatever the socket is doing');
  assert.deepEqual(socket.watched, { type: 'watch', sessionId: 'conv-a' });
  assert.equal(answer.state, 'connecting', 'and it is not live until the agent says so');

  socket.deliver({ type: 'watching', id: 'conv-a' });
  assert.equal(liveState(), 'live');
});

test('the standing reader spans a reconnect instead of ending with one socket', async () => {
  const events = liveEvents({});
  const first = events.next();
  await wait();
  opened.at(-1).accept();
  /*
   * Said before anybody pulls, which is the case that has to work.
   *
   * The reader is registered when the connection opens and not when the
   * consumer next asks, so a change arriving while this generator is still
   * suspended on its own `live` event is queued rather than dropped — and a
   * change arriving right then is precisely the one saying the conversation
   * moved while this client was reconnecting.
   */
  opened.at(-1).deliver({ type: 'session_changed', id: 'conv-b', at: '20260923010203.4567' });

  assert.deepEqual((await first).value, { type: 'live', up: true },
    'the connection reports itself, because silence and absence are not the same');
  assert.deepEqual((await events.next()).value, { type: 'session_changed', id: 'conv-b', at: '20260923010203.4567' },
    'and nothing said in the meantime was lost');

  opened.at(-1).close(1006);
  assert.equal((await events.next()).value?.code, 'ws_closed', 'the gap is reported');
  assert.deepEqual((await events.next()).value, { type: 'live', up: false });

  // And the reader carries on into the next socket, which is the whole point:
  // it used to return here, closing the port, and the panel's own retry was a
  // null and a shrug — so one collected worker took the live feed for good.
  const resumed = events.next();
  await wait();
  opened.at(-1).accept();
  assert.deepEqual((await resumed).value, { type: 'live', up: true });
  assert.ok(opened.length >= 2, 'on a connection it opened itself');

  await events.return();
});


/* ---------- an agent that is not there (D580) ---------- */

test('with no agent answering, no socket is made: the attempt fails quietly and SSE is used', async () => {
  agentUp = false;
  let at = 0;
  const now = () => at;
  assert.equal(await live({ ...ARGS, now }), null, 'the caller is told to use SSE');
  assert.deepEqual(probed, ['http://127.0.0.1:8787/health'], 'the agent was asked first');
  assert.equal(opened.length, 0, 'and no handshake for Chrome to log as refused');

  // The cooldown an upgrade that never worked gets, unchanged.
  assert.equal(await live({ ...ARGS, now }), null);
  assert.equal(probed.length, 1, 'not asked again inside it');
  agentUp = true;
  at = 61_000;
  const back = live({ ...ARGS, now });
  await wait(0);
  assert.equal(opened.length, 1, 'asked, answered, and only then the handshake');
  opened[0].accept();
  assert.ok(await back);
});

test('an agent restarting: the reconnects ask first, and the socket comes back once it answers', async () => {
  setWatch('conv-d');
  const { socket } = await connect();
  agentUp = false;
  socket.close(1006);

  // The backoff's first two rungs (1 s, 2 s), both while it is down.
  await wait(1_300);
  assert.equal(opened.length, 1, 'down: asked, and no socket made');
  assert.equal(probed.length, 2);
  assert.equal(liveState(), 'connecting', 'still trying, as before');

  agentUp = true;
  await wait(2_200);
  assert.equal(opened.length, 2, 'back: the next rung reconnects');
  opened[1].accept();
  await wait(0);
  assert.deepEqual(opened[1].watched, { type: 'watch', sessionId: 'conv-d' }, 'into the room it was in');
});

test('an agent that answers but refuses the upgrade still falls back as before', async () => {
  let at = 0;
  const pending = live({ ...ARGS, now: () => at });
  await wait(0);
  opened.at(-1).refuse();
  assert.equal(await pending, null);
  assert.equal(opened.length, 1);
});

test('dropped while the agent was asked: no socket, and no cooldown left for the next one', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { probed.push(String(url)); await held; return { ok: true, status: 200, body: null }; };
  try {
    const first = live(ARGS);
    await wait(0);
    dropLive();
    release();
    assert.equal(await first, null);
    assert.equal(opened.length, 0, 'the dropped attempt made nothing');
  } finally {
    globalThis.fetch = real;
  }
  const { conn } = await connect();
  assert.ok(conn, 'the next call opens at once, with no cooldown from the dropped one');
});
