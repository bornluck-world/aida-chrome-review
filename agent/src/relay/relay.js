import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { log } from '../logger.js';

/**
 * Two-peer relay (D4): `chatgpt web ⇄ aida ⇄ claude web`.
 *
 * AIDA holds the baton. Exactly one side is generating at a time, and every
 * handover passes through here — which is what makes stop, pause, and steer
 * possible at all.
 *
 * Control is unusually simple in this topology because both peers keep their
 * own conversation state server-side: **pause is "don't send", stop is
 * "click their stop button"**. There is no worker process to checkpoint.
 *
 * What is *not* simple is termination. Neither peer can see the loop — each
 * sees only its own turns and a partner that keeps replying agreeably. Two
 * models being polite at each other for forty turns is the default failure
 * mode, not an edge case, and AIDA is the only party holding both sides. The
 * caps below are the actual safety net; the human Stop button is a
 * convenience on top of them.
 */

export const RUN = {
  RUNNING: 'running',
  PAUSING: 'pausing',
  PAUSED: 'paused',
  DONE: 'done',
  FAILED: 'failed',
};

export const MAX_TURNS = 2_147_483_646;

const DEFAULTS = {
  maxTurns: 12,
  maxWallMs: 20 * 60_000,
  turnTimeoutMs: 5 * 60_000,
  pollIntervalMs: 1500,
  // A settle window after the stop control disappears. Without it a
  // mid-stream pause reads as completion and the partner sees half an answer.
  quietMs: 1200,
  // Machine-cadence traffic against two consumer chat UIs is exactly what
  // abuse detection looks for. Space the turns out.
  turnGapMs: 2500,
};

export function createRelay({ bridge, config }) {
  const runs = new Map();

  function snapshot(run) {
    return {
      id: run.id,
      state: run.state,
      peers: run.peers,
      turn: run.turn,
      maxTurns: run.limits.maxTurns,
      baton: run.baton,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      stopReason: run.stopReason,
      // Which conversation each peer is pinned to. Null means the site has no
      // id to resume — a signed-out ChatGPT, for instance.
      conversations: run.conversations,
      transcript: run.transcript,
    };
  }

  function create(options) {
    const { peers, opener, goal, limits = {} } = options;
    if (!Array.isArray(peers) || peers.length !== 2 || peers[0] === peers[1]) {
      throw Object.assign(new Error('exactly two distinct peers are required'), {
        code: 'invalid_peers',
      });
    }
    const mergedLimits = { ...DEFAULTS, ...config?.relay, ...limits };
    if (!Number.isInteger(mergedLimits.maxTurns) || mergedLimits.maxTurns < 0 || mergedLimits.maxTurns > MAX_TURNS) {
      throw Object.assign(new Error(`maxTurns must be 0 (unlimited) or an integer from 1 to ${MAX_TURNS}`), {
        code: 'invalid_limits',
      });
    }
    const run = {
      id: randomUUID(),
      peers,
      baton: opener ?? peers[0],
      goal,
      limits: mergedLimits,
      state: RUN.RUNNING,
      turn: 0,
      // site → conversation id, so every turn resumes the same chat.
      // Seeded from the request, which is what lets a run continue an
      // existing conversation rather than always opening a new one.
      conversations: { ...(options?.conversations ?? {}) },
      transcript: [],
      events: new EventEmitter(),
      startedAt: Date.now(),
      endedAt: null,
      stopReason: null,
      pausedMs: 0,
      steer: null,
    };
    runs.set(run.id, run);
    return run;
  }

  function emit(run, event) {
    run.events.emit('event', event);
  }

  /** Pin the peer's conversation the first time the site reveals one. */
  function noteConversation(run, site, conversationId) {
    if (!conversationId || run.conversations[site] === conversationId) return;
    run.conversations[site] = conversationId;
    log.info('relay_conversation', { id: run.id, site, conversationId });
    emit(run, { type: 'conversation', site, conversationId });
  }

  function record(run, entry) {
    run.transcript.push(entry);
    emit(run, { type: 'turn', ...entry });
  }

  function finish(run, state, stopReason) {
    run.state = state;
    run.stopReason = stopReason;
    run.endedAt = Date.now();
    emit(run, { type: 'ended', state, stopReason });
    log.info('relay_ended', { id: run.id, state, stopReason, turns: run.turn });
  }

  /** Drive one peer: submit, then poll until it settles or the deadline passes. */
  async function askPeer(run, site, prompt) {
    // Keep every turn in the same conversation. Without this a turn can land
    // in whatever chat the tab is showing — the user clicked away, the SPA
    // reset, a previous run left it elsewhere — and the peer answers with no
    // memory of the exchange it is meant to be continuing.
    //
    // Sites that have no conversation id (a signed-out ChatGPT never leaves
    // `/`) simply carry null: resume is unavailable there, not broken.
    const submitted = await bridge.call(
      'webchat.submit',
      { site, prompt, conversationId: run.conversations[site] ?? null },
      { timeoutMs: 60_000 },
    );
    const { before } = submitted;
    noteConversation(run, site, submitted.conversationId);

    if (submitted.warning) {
      // The submit fell through to the Enter fallback, so the prompt was
      // probably never sent. Say so now — otherwise the only symptom is a turn
      // timeout minutes later with nothing pointing at the cause.
      log.warn('relay_submit_suspect', { id: run.id, site, warning: submitted.warning });
      emit(run, { type: 'warning', site, message: submitted.warning });
    }

    const deadline = Date.now() + run.limits.turnTimeoutMs;
    let quietSince = null;
    let last = '';

    for (;;) {
      if (Date.now() > deadline) {
        throw Object.assign(new Error(`${site} did not finish within the turn timeout.`), {
          code: 'turn_timeout',
        });
      }
      if (run.state === RUN.PAUSING || run.state === RUN.PAUSED) {
        // A pause requested mid-generation still lets the turn finish — the
        // checkpoint is the turn boundary, not the token.
      }

      await sleep(run.limits.pollIntervalMs);
      const state = await bridge.call('webchat.poll', { site, before }, { timeoutMs: 20_000 });
      // On a fresh chat the id does not exist until the send navigates the
      // SPA, so the first poll is usually where it appears.
      noteConversation(run, site, state.conversationId);

      if (state.generating) {
        quietSince = null;
        if (state.text !== last) {
          last = state.text;
          emit(run, { type: 'progress', site, chars: state.text.length });
        }
        continue;
      }

      if (!state.started) continue; // submitted, not yet rendering

      // An empty reply is never a finished turn — it is a message element that
      // exists but has not rendered text yet.
      //
      // Without this the settle window opens immediately: `last` starts as ''
      // and the first empty poll compares equal to it, so a turn "settles" on
      // no text at all. The peer is then handed '' as its prompt and the run
      // dies with invalid_prompt. It only stayed hidden because generation had
      // usually started by the first poll, which resets the window.
      if (!state.text) continue;

      // Not generating: require the text to hold still before accepting it.
      if (state.text !== last) {
        last = state.text;
        quietSince = Date.now();
        continue;
      }
      quietSince ??= Date.now();
      if (Date.now() - quietSince >= run.limits.quietMs) return state.text;
    }
  }

  async function loop(run) {
    try {
      let message = run.goal;

      for (;;) {
        if (run.state === RUN.PAUSING) {
          run.state = RUN.PAUSED;
          emit(run, { type: 'paused', turn: run.turn });
          return;
        }
        if (run.state !== RUN.RUNNING) return;

        // A zero cap means the operator chose an unbounded relay. Other
        // circuit breakers (wall clock, per-turn timeout, repetition) still
        // apply, so "unlimited" never means unattended forever.
        if (run.limits.maxTurns > 0 && run.turn >= run.limits.maxTurns) {
          return finish(run, RUN.DONE, 'max_turns');
        }
        if (Date.now() - run.startedAt - run.pausedMs > run.limits.maxWallMs) {
          return finish(run, RUN.DONE, 'wall_clock');
        }

        // A steer injected on resume becomes part of the next prompt, so the
        // human can correct course without either peer seeing the seam.
        if (run.steer) {
          message = `${run.steer}\n\n${message}`;
          record(run, { role: 'operator', site: null, text: run.steer, turn: run.turn });
          run.steer = null;
        }

        const site = run.baton;
        run.turn += 1;
        emit(run, { type: 'turn_start', site, turn: run.turn });

        const reply = await askPeer(run, site, message);
        record(run, { role: 'peer', site, text: reply, turn: run.turn });

        if (isRepetition(run, reply)) {
          return finish(run, RUN.DONE, 'repetition');
        }

        run.baton = run.peers.find((p) => p !== site);
        message = reply;

        await sleep(run.limits.turnGapMs);
      }
    } catch (err) {
      if (err?.code === 'stopped') return; // deliberate stop, already recorded
      log.warn('relay_failed', { id: run.id, code: err?.code, message: err?.message });
      emit(run, { type: 'error', code: err?.code ?? 'relay_failed', message: err?.message });
      finish(run, RUN.FAILED, err?.code ?? 'relay_failed');
    }
  }

  /** Near-identical replies mean the loop is spinning without progressing. */
  function isRepetition(run, reply) {
    const prior = run.transcript.filter((t) => t.role === 'peer').map((t) => t.text);
    const normalized = reply.replace(/\s+/g, ' ').trim().toLowerCase();
    if (normalized.length < 40) return false;
    return prior.slice(0, -1).some((p) => p.replace(/\s+/g, ' ').trim().toLowerCase() === normalized);
  }

  function start(options) {
    const run = create(options);
    log.info('relay_started', { id: run.id, peers: run.peers, maxTurns: run.limits.maxTurns });
    loop(run);
    return run;
  }

  function pause(id) {
    const run = runs.get(id);
    if (!run || run.state !== RUN.RUNNING) return false;
    run.state = RUN.PAUSING;
    run.pausedAt = Date.now();
    emit(run, { type: 'pausing' });
    return true;
  }

  function resume(id, { steer } = {}) {
    const run = runs.get(id);
    if (!run || run.state !== RUN.PAUSED) return false;
    run.pausedMs += Date.now() - (run.pausedAt ?? Date.now());
    run.steer = steer || null;
    run.state = RUN.RUNNING;
    emit(run, { type: 'resumed', steer: run.steer });
    loop(run);
    return true;
  }

  /** Hard stop: click the generating peer's own stop control. */
  async function stop(id, { reason = 'user' } = {}) {
    const run = runs.get(id);
    if (!run || run.endedAt) return false;
    const site = run.baton;
    run.state = RUN.PAUSED;
    try {
      await bridge.call('webchat.stop', { site }, { timeoutMs: 10_000 });
    } catch {
      // The peer may already have finished; stopping is best-effort.
    }
    emit(run, { type: 'stopped', site, reason });
    return true;
  }

  function end(id, { reason = 'user' } = {}) {
    const run = runs.get(id);
    if (!run || run.endedAt) return false;
    finish(run, RUN.DONE, reason);
    return true;
  }

  return {
    start,
    pause,
    resume,
    stop,
    end,
    snapshot,
    get: (id) => runs.get(id),
    list: () => [...runs.values()].map(snapshot),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export { DEFAULTS };
