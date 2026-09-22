import test from 'node:test';
import assert from 'node:assert/strict';

import { WebSocket as NodeWebSocket } from 'ws';

import { startTestAgent, EXT_ORIGIN } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/*
 * A browser sets `Origin` on a handshake and gives a page no way to change
 * it. Node's WebSocket does not set one at all, and the agent refuses a
 * handshake without it — deliberately, because that is the check standing in
 * for the CORS a WebSocket does not get.
 *
 * So the browser's half is supplied here, before `live.js` is loaded: it reads
 * the global once, at construction, and this is the only difference between
 * running it in this file and running it in a panel.
 */
globalThis.WebSocket = class extends NodeWebSocket {
  constructor(url, protocols) {
    super(url, protocols, { origin: EXT_ORIGIN });
  }
};

const { live, dropLive, currentLive } = await import('../../extension/lib/live.js');

/**
 * The panel's half of the socket, driven directly.
 *
 * `live.js` is deliberately free of `chrome.*` — it is the one piece of the
 * extension that can be run as itself rather than asserted about as a string,
 * and the queueing in it is the part most worth running: a stream of text
 * deltas is nothing but events arriving faster than they are read.
 *
 * The handshake here does not send an `Origin`, which a browser always would.
 * Node's WebSocket cannot set one, so these tests pair the loopback origin the
 * agent always allows and connect as the web panel does — same-origin.
 */

function stubProvider(script, { pace = 2 } = {}) {
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream({ signal }) {
      for (const event of script) {
        if (signal?.aborted) return;
        yield event;
        // `pace: 0` writes the whole script into the socket as fast as the
        // agent can, which is what the queueing test needs: a reader cannot
        // fall behind a stream that is politely waiting for it.
        if (pace) await new Promise((r) => setTimeout(r, pace));
      }
    },
    async test() {
      return { ok: true };
    },
  };
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

/** Introduce the extension, which is what pins its origin. */
async function pair(agent) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 200);
}

/** Connect the way the extension does: loopback base, bearer subprotocol. */
const asExtension = (agent) => ({ base: agent.base, token: agent.token, csrf: null });

test('a turn read through the client generator arrives whole and in order', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);
  withProvider(agent, stubProvider([
    { type: 'thinking', text: 'considering' },
    { type: 'text', text: 'Hello' },
    { type: 'text', text: ' world' },
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const conn = await live(asExtension(agent));
  assert.ok(conn, 'the socket should open on loopback with the token');

  const events = [];
  for await (const event of conn.subscribe({
    type: 'start',
    messages: [{ role: 'user', content: 'hi' }],
  })) {
    events.push(event);
  }

  // The generator ends on the agent's end-of-subscription marker rather than
  // yielding it — `closed` is this returning, not an event anyone handles.
  assert.deepEqual(events.map((e) => e.type).filter((t2) => t2 !== 'ping'),
    ['start', 'thinking', 'text', 'text', 'done', 'ended']);
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello world');
});

test('events that arrive faster than they are read are queued, not dropped', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);
  // Sent as fast as the agent can write them; read with a pause on every one.
  const script = Array.from({ length: 60 }, (_, i) => ({ type: 'text', text: `${i} ` }));
  withProvider(agent, stubProvider([...script, { type: 'done', stopReason: 'end_turn' }], { pace: 0 }));

  const conn = await live(asExtension(agent));
  const texts = [];
  for await (const event of conn.subscribe({
    type: 'start',
    messages: [{ role: 'user', content: 'go' }],
  })) {
    if (event.type === 'text') {
      texts.push(event.text);
      // A slow consumer is the whole point: without the queue, everything that
      // landed during this await would be gone.
      await new Promise((r) => setTimeout(r, 1));
    }
  }
  assert.equal(texts.length, 60, 'every delta survived a reader slower than the stream');
  assert.equal(texts.join(''), script.map((e) => e.text).join(''));
});

test('two subscriptions on one connection do not read each other', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);
  withProvider(agent, stubProvider([
    { type: 'text', text: 'x' },
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const conn = await live(asExtension(agent));
  const drain = async (content) => {
    const seen = [];
    for await (const event of conn.subscribe({ type: 'start', messages: [{ role: 'user', content }] })) {
      seen.push(event);
    }
    return seen;
  };
  const [one, two] = await Promise.all([drain('one'), drain('two')]);

  for (const events of [one, two]) {
    assert.deepEqual(events.map((e) => e.type).filter((t2) => t2 !== 'ping'), ['start', 'text', 'done', 'ended']);
  }
  assert.notEqual(one[0].turnId, two[0].turnId, 'the envelope kept them apart');
});

test('aborting the signal ends the generator and leaves the turn to the agent', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);
  withProvider(agent, stubProvider([
    ...Array.from({ length: 40 }, (_, i) => ({ type: 'text', text: `${i}` })),
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const conn = await live(asExtension(agent));
  const controller = new AbortController();
  const seen = [];
  let turnId = null;
  for await (const event of conn.subscribe(
    { type: 'start', messages: [{ role: 'user', content: 'go' }] },
    { signal: controller.signal },
  )) {
    seen.push(event);
    if (event.type === 'start') turnId = event.turnId;
    if (seen.filter((e) => e.type === 'text').length === 2) controller.abort();
  }

  assert.ok(seen.length < 42, 'the reader stopped early');
  // Detaching is not stopping: the turn was never this reader's to end.
  assert.notEqual(agent.ctx.turns.get(turnId)?.stopped, true);
});

test('a bad credential is a null connection, which is the cue to use SSE', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);

  const conn = await live({ base: agent.base, token: 'not-the-token', csrf: null });
  assert.equal(conn, null, 'a refused handshake is reported as "no socket", never thrown');
  assert.equal(currentLive(), null);
});

test('the transport setting is honoured without a connection being attempted', async () => {
  // `enabled: false` is the SSE default reaching here; nothing is dialled.
  assert.equal(await live({ base: 'http://127.0.0.1:1', token: 'x', enabled: false }), null);
});

test('one socket is shared, and dropping it lets the next call open another', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);

  const first = await live(asExtension(agent));
  const second = await live(asExtension(agent));
  assert.equal(first, second, 'the connection is held, not reopened per call');
  assert.equal(currentLive(), first);
  assert.match(first.clientId, /^[0-9a-f-]{36}$/, 'the agent named the connection');

  dropLive();
  assert.equal(currentLive(), null);
  const third = await live(asExtension(agent));
  assert.notEqual(third, first);
  assert.notEqual(third.clientId, first.clientId);
});

test('a refused upgrade is not retried on every turn', async (t) => {
  const agent = await startTestAgent();
  t.after(() => {
    dropLive();
    return agent.close();
  });
  await pair(agent);

  // A clock the test owns, so a minute passes without one being waited for.
  let clock = 1_000_000;
  const now = () => clock;
  const refused = { base: agent.base, token: 'not-the-token', csrf: null, now };

  let attempts = 0;
  const Real = globalThis.WebSocket;
  globalThis.WebSocket = class extends Real {
    constructor(...args) {
      attempts += 1;
      super(...args);
    }
  };
  t.after(() => { globalThis.WebSocket = Real; });

  assert.equal(await live(refused), null);
  assert.equal(attempts, 1);

  // This is the point of the cooldown: with the socket as the default, every
  // turn asks, and without it every turn would sit through the open timeout
  // waiting for a handshake that is not going to happen.
  for (let i = 0; i < 5; i += 1) assert.equal(await live(refused), null);
  assert.equal(attempts, 1, 'nothing was dialled again while the cooldown stood');

  // A minute later it is willing to look again — an agent that was not running
  // when the panel opened should not stay ruled out for the session.
  clock += 60_001;
  assert.equal(await live(refused), null);
  assert.equal(attempts, 2);

  // And a credential that works still connects, rather than being held out by
  // a cooldown the good attempt had nothing to do with.
  dropLive();
  const conn = await live({ ...asExtension(agent), now });
  assert.ok(conn, 'dropping the connection clears the cooldown');
});
