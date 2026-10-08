import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import { startTestAgent, EXT_ORIGIN } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * Chat driven over the socket.
 *
 * The one that matters is the first: the same turn, run down both transports,
 * produces the same events. `runChatTurn` is imported by the socket rather
 * than reimplemented, and this is what keeps that true — a second
 * implementation would pass every other test in this file.
 */

async function pair(agent) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 200);
}

function stubProvider(script) {
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream({ signal }) {
      for (const event of script) {
        if (signal?.aborted) return;
        if (event instanceof Error) throw event;
        yield event;
        await new Promise((r) => setTimeout(r, 5));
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

/** A connected, ready socket that records everything it is sent. */
async function open(agent) {
  const ws = new WebSocket(agent.wsUrl, [`aida.bearer.${agent.token}`], { origin: EXT_ORIGIN });
  const frames = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw));
    frames.push(frame);
    for (const waiter of [...waiters]) {
      if (waiter.match(frame)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(frame);
      }
    }
  });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  const until = (match, ms = 5_000) => new Promise((resolve, reject) => {
    const hit = frames.find(match);
    if (hit) return resolve(hit);
    const waiter = { match, resolve };
    waiters.push(waiter);
    const timer = setTimeout(() => {
      waiters.splice(waiters.indexOf(waiter), 1);
      reject(new Error(`waited ${ms}ms for a frame; saw ${JSON.stringify(frames.map((f) => f.type))}`));
    }, ms);
    timer.unref?.();
  });

  return {
    ws,
    frames,
    until,
    send: (frame) => ws.send(JSON.stringify(frame)),
    /** Everything for one subscription, in order, ping and envelope stripped. */
    events: (sub) => frames.filter((f) => f.sub === sub).map(({ sub: _s, ...rest }) => rest),
    close: () => ws.close(),
  };
}

const SCRIPT = [
  { type: 'thinking', text: 'considering' },
  { type: 'text', text: 'Hello' },
  { type: 'text', text: ' world' },
  { type: 'done', stopReason: 'end_turn', usage: { output_tokens: 2 } },
];

/** The same turn over SSE, for comparison. */
async function overSse(agent, body) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()));
      }
    }
  }
  return events;
}

test('a turn over the socket says exactly what the same turn over SSE says', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider(SCRIPT));

  const body = { messages: [{ role: 'user', content: 'hi' }] };
  const sse = await overSse(agent, body);

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'start', sub: 1, ...body });
  await panel.until((f) => f.sub === 1 && f.type === 'closed');

  const ws = panel.events(1).filter((e) => e.type !== 'closed');
  // Ids and timings differ between two runs of one turn; everything that
  // describes *what happened* must not.
  const shape = (events) => events.map(({ turnId, at, ms, ...rest }) => rest);
  assert.deepEqual(shape(ws), shape(sse));
  assert.deepEqual(ws.map((e) => e.type), ['start', 'thinking', 'text', 'text', 'done', 'ended']);
});

test('one socket carries two turns at once, and neither reads the other', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider(SCRIPT));

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'start', sub: 'a', messages: [{ role: 'user', content: 'one' }] });
  panel.send({ type: 'start', sub: 'b', messages: [{ role: 'user', content: 'two' }] });
  await panel.until((f) => f.sub === 'a' && f.type === 'closed');
  await panel.until((f) => f.sub === 'b' && f.type === 'closed');

  for (const sub of ['a', 'b']) {
    assert.deepEqual(
      panel.events(sub).map((e) => e.type),
      ['start', 'thinking', 'text', 'text', 'done', 'ended', 'closed'],
      `subscription ${sub} got its own turn whole`,
    );
  }
  // Two turns, two ids: the envelope is what keeps them apart, not luck.
  const [a] = panel.events('a');
  const [b] = panel.events('b');
  assert.notEqual(a.turnId, b.turnId);
});

test('a second socket follows a turn the first one started', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  // Long enough to still be running when the follower arrives.
  withProvider(agent, stubProvider([
    { type: 'text', text: 'one' },
    { type: 'text', text: ' two' },
    { type: 'text', text: ' three' },
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const first = await open(agent);
  t.after(() => first.close());
  first.send({ type: 'start', sub: 1, messages: [{ role: 'user', content: 'go' }] });
  const started = await first.until((f) => f.sub === 1 && f.type === 'start');

  const second = await open(agent);
  t.after(() => second.close());
  second.send({ type: 'follow', sub: 9, turnId: started.turnId });

  // Snapshot first, then live — never a replay of the whole stream.
  const snapshot = await second.until((f) => f.sub === 9 && f.type === 'snapshot');
  assert.equal(snapshot.turn.id, started.turnId);
  await second.until((f) => f.sub === 9 && f.type === 'done');
  await first.until((f) => f.sub === 1 && f.type === 'done');
});

test('following a turn this agent has never heard of is an error, not a silence', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'follow', sub: 3, turnId: 'n-nope' });
  const err = await panel.until((f) => f.sub === 3 && f.type === 'error');
  assert.equal(err.code, 'unknown_turn');
});

test('stop is a frame on the connection that is already open', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider([
    { type: 'text', text: 'start' },
    ...Array.from({ length: 40 }, (_, i) => ({ type: 'text', text: ` ${i}` })),
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'start', sub: 1, messages: [{ role: 'user', content: 'go' }] });
  const started = await panel.until((f) => f.sub === 1 && f.type === 'start');

  panel.send({ type: 'stop', turnId: started.turnId });
  await panel.until((f) => f.sub === 1 && f.type === 'closed');

  const turn = agent.ctx.turns.get(started.turnId);
  assert.equal(turn.stopped, true, 'the turn was stopped, not merely unsubscribed');
  // And it stopped early — the script would have run to 40.
  const texts = panel.events(1).filter((e) => e.type === 'text');
  assert.ok(texts.length < 41, `expected a cut stream, got ${texts.length} text events`);
});

test('stopped from another device, the device that started it is told at once — not when the model lets go (D308)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  // A model stream that does not notice the abort: it is still awaiting its
  // next chunk when Stop arrives, as a slow upstream does.
  let release;
  const gate = new Promise((r) => { release = r; });
  t.after(() => release());
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream() {
      yield { type: 'text', text: 'working' };
      await gate;
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const pc = await open(agent);
  t.after(() => pc.close());
  pc.send({ type: 'start', sub: 1, messages: [{ role: 'user', content: 'go' }] });
  const started = await pc.until((f) => f.sub === 1 && f.type === 'start');
  await pc.until((f) => f.sub === 1 && f.type === 'text');

  const phone = await open(agent);
  t.after(() => phone.close());
  phone.send({ type: 'follow', sub: 7, turnId: started.turnId });
  await phone.until((f) => f.sub === 7 && f.type === 'snapshot');
  phone.send({ type: 'stop', turnId: started.turnId });

  // Both readers hear how it ended and that it is over, while the model is
  // still holding its stream open.
  const ended = await pc.until((f) => f.sub === 1 && f.type === 'ended', 1_000);
  assert.equal(ended.state, 'stopped');
  await pc.until((f) => f.sub === 1 && f.type === 'closed', 1_000);
  await phone.until((f) => f.sub === 7 && f.type === 'closed', 1_000);
  assert.equal(agent.ctx.turns.get(started.turnId).state, 'stopped');
});

test('detaching leaves the turn running, and it can be picked up again', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider([
    { type: 'text', text: 'a' },
    { type: 'text', text: 'b' },
    { type: 'text', text: 'c' },
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'start', sub: 1, messages: [{ role: 'user', content: 'go' }] });
  const started = await panel.until((f) => f.sub === 1 && f.type === 'start');
  panel.send({ type: 'detach', sub: 1 });

  // Walking away is the ordinary case for a long run, so it must not stop it.
  const again = await open(agent);
  t.after(() => again.close());
  again.send({ type: 'follow', sub: 1, turnId: started.turnId });
  const snapshot = await again.until((f) => f.sub === 1 && f.type === 'snapshot');
  assert.ok(['running', 'done'].includes(snapshot.turn.state), `turn was ${snapshot.turn.state}`);
  await again.until((f) => f.sub === 1 && (f.type === 'done' || f.type === 'closed'));
  assert.notEqual(agent.ctx.turns.get(started.turnId).stopReason, 'aborted');
});

test('a frame the agent does not know is refused without taking the connection', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider(SCRIPT));

  const panel = await open(agent);
  t.after(() => panel.close());
  panel.send({ type: 'nonsense', sub: 1 });
  const err = await panel.until((f) => f.type === 'error' && f.code === 'unknown_frame');
  assert.match(err.message, /nonsense/);

  // Still usable, which is the point of refusing rather than closing.
  panel.send({ type: 'start', sub: 2, messages: [{ role: 'user', content: 'hi' }] });
  await panel.until((f) => f.sub === 2 && f.type === 'done');
});

test('a provider the agent does not have is an error frame, not a dropped socket', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  withProvider(agent, stubProvider(SCRIPT));

  const panel = await open(agent);
  t.after(() => panel.close());
  // Over HTTP this is a 400; on a socket there is no status code to use.
  panel.send({ type: 'start', sub: 1, provider: 'nope', messages: [{ role: 'user', content: 'hi' }] });
  const err = await panel.until((f) => f.sub === 1 && f.type === 'error');
  assert.equal(err.code, 'unknown_provider');
  assert.equal(panel.ws.readyState, 1, 'the connection survived');
});

test('the connection is named, so a device is not told about its own save', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);

  const panel = await open(agent);
  t.after(() => panel.close());
  const ready = await panel.until((f) => f.type === 'ready');
  assert.match(ready.clientId, /^[0-9a-f-]{36}$/);
});
