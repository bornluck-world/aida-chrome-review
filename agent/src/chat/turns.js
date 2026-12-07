import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

import { log } from '../logger.js';

/**
 * A chat turn, as a thing the agent owns rather than a thing a request does.
 *
 * `POST /chat` used to *be* the turn: the agentic loop ran inside the handler,
 * read `stream.closed` at four points, and passed `stream.signal` to the
 * provider — so the socket dying and the user pressing Stop were the same
 * event, and a closed side panel ended an hour of work. That was the right
 * shape when a turn was a question and an answer. It is the wrong shape for
 * the runs PLAN.md §17.7 is about.
 *
 * So the loop moves here, driven fire-and-forget the way `flow.js` drives
 * `loop(run)`, and the HTTP stream becomes an *observer* of it. This file owns
 * only the record and its lifetime; the loop itself stays in `routes/chat.js`
 * where the provider and the tools already are.
 *
 * **A disconnect no longer ends a turn.** It means only that a reader left;
 * ending one is asked for at `POST /chat/turns/:id/stop`, which the panel's
 * Stop button calls. Those two were a single event until 2026-08-25, which is
 * why closing a side panel used to end an hour of work — and `chat.test.js`
 * carried the old rule as an assertion, *"a closed client must stop the
 * upstream stream, not keep billing"*, which is now rewritten to the new one.
 *
 * The cost is taken deliberately: a hosted model keeps billing with nobody
 * attached, and there is no detached deadline.
 *
 * Named `ctx.turns`, never `ctx.jobs` — that one is the shell registry, a
 * turn's tool calls each become one of those, and conflating them would make
 * "which id is this" unanswerable in the audit log.
 */

/**
 * Terminal states are the ones the sweep may collect.
 *
 * `stopped` and `failed` are kept apart deliberately: one is a person deciding
 * and the other is the turn breaking, and a run that ended at 3am should say
 * which.
 */
export const TURN_STATE = {
  RUNNING: 'running',
  /**
   * Waiting on a person who is not there.
   *
   * A turn may work unattended for as long as it likes — that is the point of
   * all this — but it may never run a command that needed a human while nobody
   * is watching. So a pending approval with no reader parks the turn, and
   * coming back asks again.
   *
   * Nothing is armed while parked: `jobs.create` decides and `jobs.start`
   * spawns, and a job awaiting approval has not been started. Pausing its
   * timer is what stops the five-minute deadline from auto-denying a command
   * nobody has been shown yet — which would reach the model as "the user
   * declined", about a command no user ever saw.
   */
  PAUSED: 'paused',
  DONE: 'done',
  STOPPED: 'stopped',
  FAILED: 'failed',
};

const TERMINAL = new Set([TURN_STATE.DONE, TURN_STATE.STOPPED, TURN_STATE.FAILED]);

/** How long a finished turn stays readable. Matches `jobs.js`'s JOB_TTL_MS. */
const TURN_TTL_MS = 30 * 60_000;
const SWEEP_MS = 60_000;

/**
 * Ids are `n-` for turn.
 *
 * `c-` is a conversation, `m-` a message, `t-` a turn marker in the panel and
 * `k-` a compaction, so the obvious letters are taken. A prefix at all because
 * these ids travel in logs and audit lines beside job ids, and two bare uuids
 * in one line are two things nobody can tell apart.
 */
export const newTurnId = () => `n-${randomUUID()}`;

// `onChange(sessionId)` is told when a conversation's turn starts or ends, so
// a list of every conversation can show which ones are working (Manage).
export function createTurns({ jobs = null, awake = null, onChange = null, onStop = null } = {}) {
  const turns = new Map();

  /**
   * How long a turn runs before it is worth keeping the machine up for.
   *
   * Matches the SSE heartbeat, and for the same reason the panel's own hold
   * used it: a question answered in three seconds should never touch the power
   * state, and anything still going after fifteen is the kind of run that gets
   * left alone.
   */
  const HOLD_AFTER_MS = 15_000;

  /**
   * The level a turn holds the machine at (D302): the screen stays on while it
   * runs, and only the machine while it is parked on an approval nobody is
   * reading. Only once the turn has taken its hold.
   */
  function holdAt(turn) {
    if (!awake || !turn.holding || TERMINAL.has(turn.state)) return;
    turn.keepAwake = awake.hold(turn.id, turn.state === TURN_STATE.PAUSED ? 'system' : 'display');
  }

  /**
   * Park or unpark a turn according to whether anyone is reading it.
   *
   * Only ever about a command awaiting approval. A turn with nothing pending
   * carries on with no reader at all — that is the whole feature — and this is
   * the one carve-out from it.
   *
   * Scoped to the turn's own jobs, deliberately: chat and Flow share one job
   * registry, and a chat panel closing must not freeze a Flow run's approval.
   */
  function reconsiderPause(turn) {
    if (!jobs || TERMINAL.has(turn.state)) return;
    const pending = [...turn.runs.values()].find((run) => run.state === 'awaiting_approval');
    if (!pending) return;

    if (turn.subscribers === 0 && turn.state === TURN_STATE.RUNNING) {
      if (jobs.pauseApproval(pending.jobId)) {
        turn.state = TURN_STATE.PAUSED;
        log.info('turn_parked', { id: turn.id, jobId: pending.jobId });
        // Nobody is there to answer, so nobody needs the screen (D302).
        holdAt(turn);
      }
      return;
    }

    if (turn.subscribers > 0 && turn.state === TURN_STATE.PAUSED) {
      jobs.resumeApproval(pending.jobId);
      turn.state = TURN_STATE.RUNNING;
      holdAt(turn);
      log.info('turn_resumed', { id: turn.id, jobId: pending.jobId });
      // Asked again rather than left as a card that was drawn before you went
      // away: the reader coming back is a different person from the one who
      // left, as far as this is concerned.
      turn.events.emit('event', { ...pending.request, type: 'approval_required' });
    }
  }

  /**
   * Collect finished turns.
   *
   * Keyed on the state being terminal *and* `finishedAt` being set, rather
   * than on `finishedAt` alone. `jobs.js` sweeps on the timestamp only, which
   * means a job that reaches a terminal path without stamping one is immortal
   * — a leak that cannot happen here as long as `finish()` is the single way
   * out, and this check is what makes that assumption visible if it ever stops
   * being true.
   *
   * A *running* turn is never swept, whatever its age. That is the point of
   * the feature: an unattended turn runs until it finishes or is stopped.
   */
  const sweep = setInterval(() => {
    const deadline = Date.now() - TURN_TTL_MS;
    for (const [id, turn] of turns) {
      if (!TERMINAL.has(turn.state)) continue;
      if (turn.finishedAt && turn.finishedAt < deadline) turns.delete(id);
    }
  }, SWEEP_MS);
  sweep.unref?.();

  /**
   * What a client gets. Deliberately not the record: `controller`, `events` and
   * `conversation` are machinery, and `conversation` in particular is the whole
   * prompt including every tool result — far too much to put on a status route.
   */
  function snapshot(turn) {
    return {
      id: turn.id,
      state: turn.state,
      sessionId: turn.sessionId,
      messageId: turn.messageId,
      provider: turn.provider,
      model: turn.model,
      // The rung this turn runs at, beside the model it runs on. A panel that
      // reattaches labels the reply from this, and "which model" without "at
      // what effort" is half of what produced the answer.
      effort: turn.effort,
      // The model it moved from, once the conversation's fallback took over (D385).
      ...(turn.fallback ? { fallback: turn.fallback } : {}),
      // Rounds whose words made up a command record (D456).
      ...(turn.madeUp ? { madeUp: turn.madeUp } : {}),
      // The rung asked and the one sent, when the model did not take it (D599).
      ...(turn.effortLowered ? { effortLowered: turn.effortLowered } : {}),
      ...(turn.scheduled ? { scheduled: true } : {}),
      ...(turn.aside ? { aside: turn.aside } : {}),
      startedAt: turn.startedAt,
      finishedAt: turn.finishedAt,
      // The agent's clock at the moment of the snapshot. A phone's clock is
      // not this machine's, so `startedAt` alone cannot say how long the turn
      // has run; the difference between the two stamps can.
      now: Date.now(),
      rounds: turn.rounds,
      // Joined rather than kept as segments: a reply is one string to whoever
      // reads it, and the segments only exist because `continueTurn` starts a
      // fresh bubble each round.
      text: turn.segments.join(''),
      thinking: turn.thoughts.join(''),
      // The part of it no command has claimed: the round still being thought,
      // or the reply's. Each command's own is on its run, as `thought`.
      replyThinking: turn.thoughts.slice(turn.thoughtMark).join(''),
      runs: [...turn.runs.values()],
      // Steers and answers it took at a round (D478).
      ...(turn.arrived?.length ? { arrived: turn.arrived } : {}),
      // Subagent calls still going, each with the approval it is waiting on if
      // any — so a panel arriving mid-call can draw the card it would have seen.
      agents: [...turn.agentCalls.values()],
      stopReason: turn.stopReason,
      usage: turn.usage,
      error: turn.error,
      subscribers: turn.subscribers,
      // Held, or not held and why. The reason is the point: a run that stopped
      // at 3am with `unavailable` on the record is answerable.
      keepAwake: turn.keepAwake ?? null,
    };
  }

  /**
   * The reasoning a command came from: everything thought since the last
   * command was first seen, given to the first command after it — the one
   * the round's thinking produced. Read once, when a run first appears; a
   * second command in the same round finds nothing new and carries none.
   * Whatever is thought after the last command is the reply's (`replyThinking`).
   */
  function reasonedFor(turn) {
    const thought = turn.thoughts.slice(turn.thoughtMark).join('');
    turn.thoughtMark = turn.thoughts.length;
    return thought ? { thought } : {};
  }

  /**
   * Record an event on the turn and hand it to whoever is attached.
   *
   * The accumulation is the part that matters. The old handler kept `textChars`
   * — a *count* — and nothing else, so the assistant's own prose existed only
   * as bytes already written to a socket. A turn that outlives its client has
   * to be able to say what it said.
   */
  function emit(turn, event) {
    switch (event.type) {
      case 'text':
        turn.segments.push(event.text);
        turn.textChars += event.text.length;
        break;
      case 'thinking':
        turn.thoughts.push(event.text);
        break;
      case 'arrived': {
        const { type: _t, ...entry } = event;
        turn.arrived.push(entry);
        break;
      }
      case 'done':
        if (event.stopReason) turn.stopReason = event.stopReason;
        if (event.usage) turn.usage = event.usage;
        break;
      // One entry per command, keyed by the job so a later event about the
      // same run updates it rather than appending a second card. The names are
      // `shell-tool.js`'s own: approval_required, tool_started, tool_output,
      // tool_finished, tool_denied.
      case 'approval_required':
      case 'tool_started':
        if (event.jobId) {
          turn.runs.set(event.jobId, {
            round: turn.rounds,
            ...(turn.runs.get(event.jobId) ?? reasonedFor(turn)),
            jobId: event.jobId,
            ...(event.command ? { command: event.command } : {}),
            ...(event.shellLabel ? { shellLabel: event.shellLabel } : {}),
            ...(event.shell ? { shell: event.shell } : {}),
            ...(event.agent ? { agent: event.agent } : {}),
            // Kept whole so the question can be asked again exactly as it was
            // first put, to whoever comes back to answer it.
            ...(event.type === 'approval_required' ? { request: { ...event } } : {}),
            state: event.type === 'tool_started' ? 'running' : 'awaiting_approval',
          });
        }
        break;
      case 'tool_finished':
      case 'tool_denied':
        if (event.jobId) {
          turn.runs.set(event.jobId, {
            round: turn.rounds,
            ...(turn.runs.get(event.jobId) ?? { jobId: event.jobId, ...reasonedFor(turn) }),
            ...(event.command ? { command: event.command } : {}),
            exitCode: event.exitCode ?? null,
            ...(event.reason ? { reason: event.reason } : {}),
            // Handed back while it runs on (D312).
            ...(event.background ? { background: true, pid: event.pid ?? null } : {}),
            // A house tool's line, said in words (D313).
            ...(typeof event.note === 'string' ? { note: event.note } : {}),
            // A subagent call has no job to read its output from, so it
            // carries what it answered and how it ended on the event itself.
            ...(event.agent ? { agent: event.agent } : {}),
            ...(typeof event.output === 'string' ? { output: event.output } : {}),
            ...(typeof event.status === 'string' ? { status: event.status } : {}),
            // A picture `generate_image` made (D378), for the card to draw.
            ...(event.image && typeof event.image === 'object' ? { image: event.image } : {}),
            // And all of them, when it made several (D436).
            ...(Array.isArray(event.madeImages) ? { madeImages: event.madeImages } : {}),
            // Files `pack_files` made into a download (D390), for its card.
            ...(event.pack && typeof event.pack === 'object' ? { pack: event.pack } : {}),
            // Files `show_files` put in the chat (D392): where they are, never their bytes.
            ...(event.shown && typeof event.shown === 'object' ? { shown: event.shown } : {}),
            // Where all of a command's output is, past 256 KB (D389).
            ...(event.log && typeof event.log === 'object' ? { log: event.log } : {}),
            state: event.type === 'tool_denied' ? 'denied' : 'finished',
          });
        }
        break;
      case 'agent_progress': {
        if (!event.callId) break;
        if (event.phase === 'ended') {
          turn.agentCalls.delete(event.callId);
          break;
        }
        const was = turn.agentCalls.get(event.callId) ?? { callId: event.callId, request: null };
        const next = { ...was, agent: event.agent, phase: event.phase };
        if (Number.isFinite(event.chars)) next.chars = event.chars;
        if (event.phase === 'approval') next.request = event.request ?? null;
        // Answered either way once the command it asked about starts or is refused.
        if (event.phase === 'tool' && was.request?.jobId === event.jobId) next.request = null;
        turn.agentCalls.set(event.callId, next);
        break;
      }
      default:
        break;
    }
    turn.events.emit('event', event);
  }

  /**
   * The one way a turn ends, so `finishedAt` cannot be missed.
   *
   * Idempotent: the loop's `finally` calls it, and so does `stop()` on a turn
   * that was already on its way out.
   */
  function finish(turn, state, error = null) {
    if (TERMINAL.has(turn.state)) return;
    turn.state = state;
    turn.finishedAt = Date.now();
    if (error) turn.error = error;
    clearTimeout(turn.holdTimer);
    // Given back whatever the ending was. The hold is counted, so this only
    // frees the machine when no other turn still wants it.
    if (turn.holding && awake) {
      awake.release(turn.id);
      turn.holding = false;
      // And said so on the record. Leaving the value from when it was taken
      // reads as a finished turn still holding the machine up, which is the
      // opposite of what happened and exactly the sort of thing somebody would
      // later go looking for a leak over.
      turn.keepAwake = { held: false, why: 'released when the turn ended' };
    }
    /*
     * How long it ran, as an ordinary event, before the stream is told to close.
     *
     * `finishedAt` has always been stamped here — for a turn that was stopped
     * or that failed exactly as much as for one that ended cleanly — and it
     * was never reaching anybody. A clean turn reports its own duration on
     * `done`; a cut one never sends `done` at all, so the one side that knew
     * how long it had run kept it to itself and the panel was left with a
     * reply it could not put a number against.
     *
     * On the `event` channel rather than only on `end`, because that is the
     * one both transports forward: the route subscribes to `event` and uses
     * `end` merely to close. Emitted before `end` so it is still going
     * somewhere when it arrives.
     */
    turn.events.emit('event', {
      type: 'ended',
      turnId: turn.id,
      state,
      ms: Math.max(0, turn.finishedAt - turn.startedAt),
    });
    turn.events.emit('end', snapshot(turn));
    changed(turn);
  }

  function changed(turn) {
    if (!turn.sessionId || !onChange) return;
    try {
      onChange(turn.sessionId);
    } catch (err) {
      log.warn('turn_change_not_told', { id: turn.id, message: err?.message });
    }
  }

  function create({ sessionId = null, messageId = null, provider, model, effort = null, scheduled = false, aside = null }) {
    const turn = {
      id: newTurnId(),
      state: TURN_STATE.RUNNING,
      sessionId,
      // Sent by a scheduled task (D394): the agent compacts after it, not a
      // panel watching. `aside`: a ping's turn, kept from the model and from
      // the conversation's count (D394).
      scheduled: Boolean(scheduled),
      aside: aside === 'ping' ? 'ping' : null,
      // Minted by the panel *before* the turn starts and passed in, so a
      // re-attaching client can say "replace the message with this id, or
      // append it" rather than guessing. Null when the caller did not offer
      // one — `/chat` is still usable without a session.
      messageId,
      provider,
      model,
      // Decided with the model and for the same reason: a conversation is
      // bound to both ([D188](../../../SUMMARIZE.md#d188)), and a turn that
      // recorded one without the other could not say what produced its reply.
      // Null when the model offers no rungs, which is most of them — an
      // absent rung and `none` are the same fact and only one of them is
      // worth putting in a transcript.
      effort,
      startedAt: Date.now(),
      finishedAt: null,
      rounds: 0,
      segments: [],
      thoughts: [],
      // What reached it while it ran (D478): the person's steers, the agents' answers.
      arrived: [],
      // How far into `thoughts` a command has already claimed (`reasonedFor`).
      thoughtMark: 0,
      textChars: 0,
      runs: new Map(),
      agentCalls: new Map(),
      stopReason: null,
      usage: null,
      error: null,
      keepAwake: null,
      subscribers: 0,
      events: new EventEmitter(),
      /**
       * The turn's own abort, not the client's.
       *
       * Everything downstream — the provider stream, every `runShellTool` —
       * takes this signal. What aborts it is a policy decision held by the
       * caller: today the request's own disconnect does, which preserves the
       * behaviour that shipped.
       */
      controller: new AbortController(),
    };
    // An EventEmitter with several attached clients is ordinary here, and the
    // default limit of 10 would start printing warnings at exactly the moment
    // this feature is working.
    turn.events.setMaxListeners(0);

    turn.emit = (event) => emit(turn, event);
    Object.defineProperty(turn, 'signal', { get: () => turn.controller.signal });
    Object.defineProperty(turn, 'stopped', { get: () => turn.controller.signal.aborted });

    /*
     * Hold the machine up — and the screen on, while it runs (D302) — once
     * this turn has proved it is not a quick one.
     *
     * On a timer rather than at `start` so an ordinary question never touches
     * the power state, and taken by the *turn* rather than by whoever is
     * watching it — which is the whole change. It used to ride on the chat
     * port's keepalive, so it needed a browser attached; a turn that outlived
     * Chrome was slept underneath with nothing on its record to say so.
     *
     * `keepAwake` is recorded either way, reason included, so a run that
     * stopped overnight is answerable rather than a mystery.
     */
    turn.holding = false;
    turn.holdTimer = setTimeout(() => {
      if (!awake || TERMINAL.has(turn.state)) return;
      turn.keepAwake = awake.hold(turn.id, turn.state === TURN_STATE.PAUSED ? 'system' : 'display');
      turn.holding = turn.keepAwake.held;
    }, HOLD_AFTER_MS);
    turn.holdTimer.unref?.();

    turns.set(turn.id, turn);
    changed(turn);
    return turn;
  }

  /**
   * Ask a turn to stop.
   *
   * Aborting the controller is what actually unwinds it: the provider stream
   * throws, the loop's `catch` swallows the abort, and its `finally` calls
   * `finish`. The state is set here as well as there because a caller that
   * asks for a snapshot in the same tick should not be told the turn is still
   * running.
   */
  function stop(id, { by = 'user' } = {}) {
    const turn = turns.get(id);
    if (!turn) return null;
    if (TERMINAL.has(turn.state)) return snapshot(turn);
    log.info('turn_stopped', { id: turn.id, by, rounds: turn.rounds, ms: Date.now() - turn.startedAt });
    // What the turn keeps of itself (D537) is said before `ended`, which
    // closes every reader's stream.
    try { turn.onStop?.(); } catch (err) { log.warn('turn_on_stop_failed', { id: turn.id, message: err?.message }); }
    turn.controller.abort();
    finish(turn, TURN_STATE.STOPPED);
    // What else the conversation set going stops with it (D570): its agents' tasks.
    if (turn.sessionId && onStop) {
      try { onStop(turn.sessionId, { by }); } catch (err) { log.warn('turn_on_stop_hook_failed', { id: turn.id, message: err?.message }); }
    }
    return snapshot(turn);
  }

  /**
   * A reader arriving or leaving.
   *
   * Paired with `reconsiderPause` in one call rather than left to each caller,
   * because a subscriber count that moves without the pause being reconsidered
   * is a turn that stays parked with somebody watching it, or works on with
   * nobody there to approve.
   */
  // `readers` is told so a subagent call can follow it: the child is read
  // exactly when the parent is (chat/delegate.js).
  function attach(turn) {
    turn.subscribers += 1;
    reconsiderPause(turn);
    turn.events.emit('readers', turn.subscribers);
  }

  function detach(turn) {
    turn.subscribers = Math.max(0, turn.subscribers - 1);
    reconsiderPause(turn);
    turn.events.emit('readers', turn.subscribers);
  }

  return {
    STATE: TURN_STATE,
    create,
    finish,
    emit,
    snapshot,
    stop,
    attach,
    detach,
    get: (id) => turns.get(id) ?? null,
    list: () => [...turns.values()].map(snapshot),
    get size() { return turns.size; },
  };
}
