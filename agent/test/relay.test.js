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

test('a snapshot says which kind of pause parked the run', async () => {
  // Both controls land on PAUSED, so `state` alone cannot tell the panel
  // whether Resume will re-ask this peer or move on to the other one. The
  // buttons read as duplicates of each other until this flag distinguishes
  // them.
  const paused = createRelay({ bridge: fakeBridge(), config: {} });
  const a = paused.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 6 } });
  await new Promise((r) => setTimeout(r, 40));
  paused.pause(a.id);
  const afterPause = await settled(paused, a.id);
  assert.equal(afterPause.state, RUN.PAUSED);
  assert.equal(afterPause.interrupted, false, 'Pause banks the turn');

  const retried = createRelay({ bridge: fakeBridge(), config: {} });
  const b = retried.start({ peers: ['a', 'b'], goal: 'x', limits: { ...FAST, maxTurns: 20 } });
  await new Promise((r) => setTimeout(r, 30));
  await retried.stop(b.id);
  const afterRetry = retried.snapshot(retried.get(b.id));
  assert.equal(afterRetry.state, RUN.PAUSED);
  assert.equal(afterRetry.interrupted, true, 'Retry drops the turn');

  // Spent on resume: it described how the run was parked, and leaving it set
  // would mislabel the next pause as an interruption.
  retried.resume(b.id);
  assert.equal(retried.snapshot(retried.get(b.id)).interrupted, false);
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

test('a peer that opens a reply and says nothing fails fast, with the right reason', async (t) => {
  // Measured live on Gemini, twice: the prompt lands, a reply element mounts,
  // the stop control stays up, and no text ever arrives. Because the stop
  // control keeps `generating` true, the old ordering reported "still
  // generating — raise turnTimeoutMs for long answers", which is advice for a
  // completely different problem.
  const calls = [];
  const bridge = {
    call: async (method) => {
      calls.push(method);
      if (method === 'webchat.submit') return { ok: true, before: { count: 0, text: '' } };
      if (method === 'webchat.poll') {
        // Exactly the observed shape: started, generating, zero characters.
        return { started: true, generating: true, text: '', conversationId: 'c1' };
      }
      return {};
    },
  };

  const relay = createRelay({
    bridge,
    config: { relay: { enabled: true, sites: { chatgpt: {}, gemini: {} } } },
  });

  const run = relay.start({
    peers: ['chatgpt', 'gemini'],
    opener: 'chatgpt',
    goal: 'hello',
    // Small enough to finish the test quickly; the ordering is what matters.
    limits: { maxTurns: 2, stallTimeoutMs: 120, pollIntervalMs: 10, turnTimeoutMs: 60_000 },
  });

  await t.test('the run ends', async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const snap = relay.snapshot(run);
      if (snap.state !== 'running') {
        assert.equal(snap.error?.code ?? snap.stopReason, 'peer_stalled');
        assert.match(snap.error?.message ?? '', /produced no text/);
        assert.ok(!/raise turnTimeoutMs/.test(snap.error?.message ?? ''), 'not the long-answer advice');
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('the run never ended');
  });
});
