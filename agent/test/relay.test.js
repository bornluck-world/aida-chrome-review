import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelay, MAX_TURNS, RUN } from '../src/relay/relay.js';

const FAST = { pollIntervalMs: 5, quietMs: 10, turnGapMs: 5, turnTimeoutMs: 4000 };

/**
 * A fake browser: each peer answers with scripted replies. Mirrors the real
 * submit/poll contract, including the "generating then settled" transition
 * the relay depends on.
 */
function fakeBridge({ replies = {}, onStop } = {}) {
  const state = {};
  const calls = [];

  return {
    calls,
    call(method, params) {
      calls.push({ method, ...params });
      const { site } = params;

      if (method === 'webchat.submit') {
        const queue = replies[site] ?? [];
        const n = (state[site]?.n ?? 0);
        state[site] = { n: n + 1, text: queue[n] ?? `${site} reply ${n + 1}`, phase: 'generating' };
        return Promise.resolve({ site, before: n });
      }

      if (method === 'webchat.poll') {
        const s = state[site];
        if (!s) return Promise.resolve({ generating: false, started: false, text: '' });
        if (s.phase === 'generating') {
          s.phase = 'settled'; // one tick of generating, then done
          return Promise.resolve({ generating: true, started: true, text: s.text });
        }
        return Promise.resolve({ generating: false, started: true, text: s.text });
      }

      if (method === 'webchat.stop') {
        onStop?.(site);
        return Promise.resolve({ stopped: true });
      }
      return Promise.resolve({});
    },
  };
}

const settled = (relay, id, ms = 6000) =>
  new Promise((resolve, reject) => {
    const deadline = Date.now() + ms;
    const tick = () => {
      const run = relay.get(id);
      if (run?.endedAt || run?.state === RUN.PAUSED) return resolve(relay.snapshot(run));
      if (Date.now() > deadline) return reject(new Error(`still ${run?.state}`));
      setTimeout(tick, 10);
    };
    tick();
  });

test('the baton alternates between the two peers', async () => {
  const bridge = fakeBridge();
  const relay = createRelay({ bridge, config: {} });
  const run = relay.start({
    peers: ['chatgpt', 'claude'],
    goal: 'discuss',
    limits: { ...FAST, maxTurns: 4 },
  });

  const final = await settled(relay, run.id);
  const order = final.transcript.filter((t) => t.role === 'peer').map((t) => t.site);

  assert.deepEqual(order, ['chatgpt', 'claude', 'chatgpt', 'claude']);
  assert.equal(final.stopReason, 'max_turns');
});

test('the opener can be either peer', async () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({
    peers: ['chatgpt', 'claude'],
    opener: 'claude',
    goal: 'go',
    limits: { ...FAST, maxTurns: 2 },
  });

  const final = await settled(relay, run.id);
  assert.equal(final.transcript.find((t) => t.role === 'peer').site, 'claude');
});

test('the turn cap terminates a loop neither peer would end', async () => {
  // The headline failure mode: two models agreeing forever. Only the broker
  // can see it, so only the broker can stop it.
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 3 } });

  const final = await settled(relay, run.id);
  assert.equal(final.turn, 3);
  assert.equal(final.stopReason, 'max_turns');
  assert.equal(final.state, RUN.DONE);
});

test('a zero turn cap leaves turn count unbounded', async () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 0 } });

  await new Promise((resolve) => setTimeout(resolve, 100));
  const snapshot = relay.snapshot(relay.get(run.id));
  assert.ok(snapshot.turn > 0, 'zero must not terminate before the first turn');
  assert.notEqual(snapshot.stopReason, 'max_turns');
  relay.end(run.id);
});

test('the maximum supported turn cap is accepted and larger values are rejected', () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: MAX_TURNS } });

  assert.equal(relay.snapshot(run).maxTurns, MAX_TURNS);
  assert.throws(
    () => relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: MAX_TURNS + 1 } }),
    { code: 'invalid_limits' },
  );
  relay.end(run.id);
});

test('repetition ends the run before the turn cap', async () => {
  const bridge = fakeBridge({
    replies: {
      a: ['We should carefully consider the tradeoffs involved here.', 'We should carefully consider the tradeoffs involved here.'],
      b: ['Yes, the tradeoffs are the important consideration to weigh.'],
    },
  });
  const relay = createRelay({ bridge, config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 20 } });

  const final = await settled(relay, run.id);
  assert.equal(final.stopReason, 'repetition');
  assert.ok(final.turn < 20, 'a livelock must not run to the turn cap');
});

test('the wall-clock ceiling applies independently of turn count', async () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({
    peers: ['a', 'b'],
    goal: 'x',
    limits: { ...FAST, maxTurns: 1000, maxWallMs: 60 },
  });

  const final = await settled(relay, run.id);
  assert.equal(final.stopReason, 'wall_clock');
});

test('pause takes effect at a turn boundary and resume continues', async () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 6 } });

  await new Promise((r) => setTimeout(r, 40));
  relay.pause(run.id);
  const paused = await settled(relay, run.id);

  assert.equal(paused.state, RUN.PAUSED);
  const turnsAtPause = paused.turn;

  // Nothing may advance while paused.
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(relay.snapshot(relay.get(run.id)).turn, turnsAtPause);

  assert.equal(relay.resume(run.id), true);
  const final = await settled(relay, run.id);
  assert.ok(final.turn > turnsAtPause, 'resume must continue rather than restart');
});

test('resume can inject an operator steer into the transcript', async () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 6 } });

  await new Promise((r) => setTimeout(r, 40));
  relay.pause(run.id);
  await settled(relay, run.id);

  relay.resume(run.id, { steer: 'Focus only on the timeout path.' });
  const final = await settled(relay, run.id);

  const operator = final.transcript.find((t) => t.role === 'operator');
  assert.ok(operator, 'the steer must be recorded, not applied invisibly');
  assert.match(operator.text, /timeout path/);
});

test('stop clicks the generating peer\'s own stop control', async () => {
  const stopped = [];
  const relay = createRelay({ bridge: fakeBridge({ onStop: (s) => stopped.push(s) }), config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 20 } });

  await new Promise((r) => setTimeout(r, 30));
  await relay.stop(run.id);

  assert.equal(stopped.length, 1, 'D4 has a real hard stop — the site\'s own button');
  assert.equal(relay.get(run.id).state, RUN.PAUSED, 'stop parks the run, it does not kill it');
});

test('a bridge failure fails the run instead of hanging', async () => {
  const bridge = {
    call: () => Promise.reject(Object.assign(new Error('no tab'), { code: 'tab_closed' })),
  };
  const relay = createRelay({ bridge, config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: FAST });

  const final = await settled(relay, run.id);
  assert.equal(final.state, RUN.FAILED);
  assert.equal(final.stopReason, 'tab_closed');
  assert.deepEqual(final.error, { code: 'tab_closed', message: 'no tab' });
});

test('two identical peers are rejected', () => {
  const relay = createRelay({ bridge: fakeBridge(), config: {} });
  assert.throws(
    () => relay.start({ peers: ['a', 'a'], goal: 'x' }),
    (err) => err.code === 'invalid_peers',
  );
});

test('turns are paced rather than fired at machine cadence', async () => {
  const bridge = fakeBridge();
  const relay = createRelay({ bridge, config: {} });
  const started = Date.now();
  const run = relay.start({
    peers: ['a', 'b'],
    goal: 'x',
    limits: { ...FAST, turnGapMs: 60, maxTurns: 3 },
  });

  await settled(relay, run.id);
  // Sustained machine-cadence traffic against two consumer chat UIs is what
  // abuse detection is built to notice.
  assert.ok(Date.now() - started >= 120, 'a gap must separate turns');
});

/* ---------- route gating ---------- */

test('the relay endpoint is disabled by default', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/relay', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ peers: ['chatgpt', 'claude'], goal: 'hi' }),
  });
  assert.equal(res.status, 404, 'driving two web UIs must be opted into explicitly');
});

test('the relay endpoint requires a token even when enabled', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent({ relay: { enabled: true } });
  t.after(() => agent.close());

  const res = await agent.fetch('/relay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ peers: ['chatgpt', 'claude'], goal: 'hi' }),
  });
  assert.equal(res.status, 401);
});

test('a stopped turn leaves a trace, since the counter comes back to where it was', async () => {
  // A peer that keeps generating, so Stop reliably lands *mid-turn*. Landing
  // between turns is a different path entirely: there is nothing in flight to
  // abandon, so nothing is rolled back and nothing is recorded.
  const neverSettles = {
    call(method, params) {
      if (method === 'webchat.submit') return Promise.resolve({ site: params.site, before: 0 });
      if (method === 'webchat.stop') return Promise.resolve({ stopped: true });
      return Promise.resolve({ generating: true, started: true, text: 'thinking…' });
    },
  };
  const relay = createRelay({ bridge: neverSettles, config: {} });
  const run = relay.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 20 } });
  await new Promise((r) => setTimeout(r, 40));

  const before = relay.snapshot(relay.get(run.id)).turn;
  await relay.stop(run.id);
  const stopped = relay.snapshot(relay.get(run.id));

  // Rolled back so resume re-asks the same peer the same prompt (D20). The
  // consequence is that resume puts the number straight back, so across a
  // stop/resume cycle the count never moves — which read as "nothing
  // happened". The transcript is what shows the abandoned attempt.
  assert.equal(stopped.turn, before - 1);
  const note = stopped.transcript.at(-1);
  assert.equal(note.role, 'operator');
  assert.match(note.text, /stopped mid-answer/i);
  assert.match(note.text, /re-asks/i);

  assert.equal(relay.resume(run.id), true);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(relay.snapshot(relay.get(run.id)).turn, before, 'back to the same turn, as designed');
  relay.stop(run.id);
});
