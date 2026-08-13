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
      // Pause and Retry both park the run at PAUSED, and the panel polls this
      // snapshot rather than the event stream — so without this flag the two
      // are indistinguishable on screen, which is exactly how they read to
      // someone using them. True means the last turn was dropped and `baton`
      // still points at the peer that owes an answer.
      interrupted: run.interrupted,
      peers: run.peers,
      turn: run.turn,
      maxTurns: run.limits.maxTurns,
      baton: run.baton,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      stopReason: run.stopReason,
      error: run.error,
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
      // The prompt the next turn will send. It has to live on the run, not in
      // a local: pause and stop both unwind the loop, and resume restarts it
      // from the top. A local would reset to the goal every time, silently
      // rewinding the exchange to its opening message.
      pending: goal,
      limits: mergedLimits,
      state: RUN.RUNNING,
      turn: 0,
      // One loop per run, and a stop that the in-flight turn can observe.
      looping: false,
      stopping: false,
      // Whether the run was parked by Retry (turn dropped) rather than Pause
      // (turn completed). Reported in the snapshot so the panel can say which.
      interrupted: false,
      // site → conversation id, so every turn resumes the same chat.
      // Seeded from the request, which is what lets a run continue an
      // existing conversation rather than always opening a new one.
      conversations: { ...(options?.conversations ?? {}) },
      transcript: [],
      events: new EventEmitter(),
      startedAt: Date.now(),
      endedAt: null,
      stopReason: null,
      error: null,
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
    // What the polls actually saw, so a timeout can say why instead of only
    // that it happened. These three states have completely different causes
    // and the bare message sent you looking in the wrong place every time.
    const seen = { polls: 0, started: false, generating: false, everGenerating: false, chars: 0 };

    for (;;) {
      if (Date.now() > deadline) {
        const secs = Math.round(run.limits.turnTimeoutMs / 1000);
        let why;
        if (!seen.polls) {
          why = 'no poll ever returned — the browser side is not answering';
        } else if (!seen.started) {
          why = 'the site never began a reply, so the prompt probably never landed';
        } else if (seen.generating) {
          why = `still generating after ${secs}s — raise turnTimeoutMs for long answers`;
        } else if (!seen.chars) {
          // Exactly the signed-out-ChatGPT stall: the message element mounts,
          // shows a thinking placeholder, and no text ever arrives.
          why = 'the site opened a reply but produced no text — it accepted the prompt and stalled '
              + '(a throttled or signed-out session looks exactly like this)';
        } else {
          why = `the reply never settled (last saw ${seen.chars} chars)`;
        }
        throw Object.assign(new Error(`${site} did not finish within ${secs}s: ${why}.`), {
          code: 'turn_timeout',
        });
      }
      if (run.state === RUN.PAUSING || run.state === RUN.PAUSED) {
        // A pause requested mid-generation still lets the turn finish — the
        // checkpoint is the turn boundary, not the token.
      }

      // A stop is different: the peer's own stop control has been clicked, so
      // whatever is on screen is a half-answer. Abandon the turn rather than
      // settling on the truncated text and handing it to the partner as if it
      // were a finished thought.
      if (run.stopping) {
        throw Object.assign(new Error(`${site} was stopped mid-turn.`), { code: 'stopped' });
      }

      await sleep(run.limits.pollIntervalMs);
      const state = await bridge.call('webchat.poll', { site, before }, { timeoutMs: 20_000 });
      // On a fresh chat the id does not exist until the send navigates the
      // SPA, so the first poll is usually where it appears.
      noteConversation(run, site, state.conversationId);

      seen.polls += 1;
      seen.started ||= Boolean(state.started);
      seen.generating = Boolean(state.generating);
      seen.everGenerating ||= Boolean(state.generating);
      seen.chars = Math.max(seen.chars, state.text?.length ?? 0);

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
      // Two clauses make a turn complete: the site is not generating, and the
      // text has held still. Some sites have no busy affordance at all —
      // verified on DeepSeek, which shows nothing whatsoever while streaming
      // (sampled every 400ms across a 2,500-character reply). There the first
      // clause is vacuously true and text-stability is carrying the decision
      // alone, so a mid-stream pause longer than the window reads as a
      // finished answer.
      //
      // Infer it rather than configure it: if this turn never once observed
      // `generating`, that clause told us nothing, so demand a longer hold
      // before trusting the text. Sites that do report generating are
      // unaffected.
      const quietMs = seen.everGenerating ? run.limits.quietMs : run.limits.quietMs * 3;
      if (Date.now() - quietSince >= quietMs) return state.text;
    }
  }

  async function loop(run) {
    // Exactly one loop per run.
    //
    // `stop()` parks the run in PAUSED while the turn in flight is still
    // polling, so a resume arriving before that turn unwinds would otherwise
    // enter a second loop over the same run: two batons, a turn counter
    // climbing without replies, and both peers asked at once. `pause()` never
    // hits this — the loop observes PAUSING and exits itself — which is why
    // the pause path looked correct while the stop path was not.
    if (run.looping) return;
    run.looping = true;

    try {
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
          run.pending = `${run.steer}\n\n${run.pending}`;
          record(run, { role: 'operator', site: null, text: run.steer, turn: run.turn });
          run.steer = null;
        }

        const site = run.baton;
        run.turn += 1;
        emit(run, { type: 'turn_start', site, turn: run.turn });

        const reply = await askPeer(run, site, run.pending);
        record(run, { role: 'peer', site, text: reply, turn: run.turn });

        if (isRepetition(run, reply)) {
          return finish(run, RUN.DONE, 'repetition');
        }

        run.baton = run.peers.find((p) => p !== site);
        run.pending = reply;

        await sleep(run.limits.turnGapMs);
      }
    } catch (err) {
      if (err?.code === 'stopped') {
        // The turn was abandoned, so its prompt was never answered. Roll the
        // counter back and leave `pending` alone: resume re-asks the same peer
        // the same thing rather than passing a baton nobody earned.
        run.turn = Math.max(0, run.turn - 1);
        run.stopping = false;
        run.interrupted = true;
        run.state = RUN.PAUSED;
        run.pausedAt = Date.now();
        emit(run, { type: 'paused', turn: run.turn });
        return;
      }
      log.warn('relay_failed', { id: run.id, code: err?.code, message: err?.message });
      run.error = {
        code: err?.code ?? 'relay_failed',
        message: err?.message ?? 'Relay failed.',
      };
      emit(run, { type: 'error', code: err?.code ?? 'relay_failed', message: err?.message });
      finish(run, RUN.FAILED, err?.code ?? 'relay_failed');
    } finally {
      run.looping = false;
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
    run.interrupted = false;
    run.pausedAt = Date.now();
    emit(run, { type: 'pausing' });
    return true;
  }

  function resume(id, { steer } = {}) {
    const run = runs.get(id);
    if (!run || run.state !== RUN.PAUSED) return false;
    // A loop still unwinding owns this run. Starting another one here is the
    // concurrency bug itself; 409 is the honest answer, and the next click
    // works.
    if (run.looping) return false;
    run.pausedMs += Date.now() - (run.pausedAt ?? Date.now());
    run.steer = steer || null;
    // The flag described how the run was parked; once it is moving again it
    // would only mislabel the next pause.
    run.interrupted = false;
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
    // Tell the turn in flight to abandon itself, then click the peer's own
    // stop control. The turn notices on its next poll.
    run.stopping = true;
    run.interrupted = true;
    run.state = RUN.PAUSED;
    try {
      await bridge.call('webchat.stop', { site }, { timeoutMs: 10_000 });
    } catch {
      // The peer may already have finished; stopping is best-effort.
    }

    // Do not report the run stopped until the loop has actually unwound.
    // Returning early is what let a quick resume start a second loop on top
    // of a turn that was still polling.
    const deadline = Date.now() + run.limits.pollIntervalMs * 4 + 2_000;
    while (run.looping && Date.now() < deadline) await sleep(50);
    run.stopping = false;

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
