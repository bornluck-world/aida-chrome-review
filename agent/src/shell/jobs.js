import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { runCommand, DEFAULT_TIMEOUT_MS, DEFAULT_MAX_OUTPUT } from './runner.js';
import { DECISION } from './policy.js';
import { log } from '../logger.js';
import { flowScriptPath, materializePowerShellScript } from './scripts.js';

/**
 * Job registry.
 *
 * Commands take longer than a request should, so they get IDs and an event
 * stream rather than a blocking response. A job also holds the approval
 * decision, because "waiting for a human" is a state the job is in — not
 * something layered on top of it.
 */

export const STATE = {
  AWAITING_APPROVAL: 'awaiting_approval',
  RUNNING: 'running',
  DONE: 'done',
  DENIED: 'denied',
  FAILED: 'failed',
};

const JOB_TTL_MS = 30 * 60_000;
/** How long a job may sit unanswered before it fails closed. */
const APPROVAL_TIMEOUT_MS = 5 * 60_000;

export function createJobs({ config, policy, audit, powershell }) {
  const jobs = new Map();

  const sweep = setInterval(() => {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobs) {
      if (job.finishedAt && job.finishedAt < cutoff) jobs.delete(id);
    }
  }, 60_000);
  sweep.unref?.();

  function snapshot(job) {
    return {
      id: job.id,
      command: job.command,
      state: job.state,
      origin: job.origin,
      decision: job.decision,
      mode: job.mode,
      exitCode: job.exitCode,
      signal: job.signal,
      truncated: job.truncated,
      killed: job.killed,
      timedOut: job.timedOut,
      timeoutMs: job.timeoutMs,
      ms: job.ms,
      createdAt: job.createdAt,
      approvalPaused: job.approvalPaused,
      visiblePowerShell: job.visiblePowerShell,
      awaitingWindowClose: job.awaitingWindowClose,
      commandExitCode: job.commandExitCode,
      scriptPath: job.scriptPath,
      scriptCreated: job.scriptCreated,
      error: job.error,
    };
  }

  /**
   * Create a job and apply policy. Nothing is executed here — an allowed job
   * still has to be started by the caller, so the caller can attach a stream
   * first and not miss the opening output.
   */
  function create({
    command,
    origin = 'local',
    cwd,
    mode = null,
    visiblePowerShell = null,
    scriptDirectory = null,
    scriptName = null,
  }) {
    const verdict = policy.decide(command, origin, mode);
    const id = randomUUID();
    const job = {
      id,
      command,
      origin,
      cwd: cwd ?? config.workingDir ?? process.cwd(),
      decision: verdict.decision,
      mode: verdict.mode,
      reason: verdict.reason,
      state: verdict.decision === DECISION.ALLOW ? STATE.RUNNING : STATE.AWAITING_APPROVAL,
      events: new EventEmitter(),
      buffer: [],
      exitCode: null,
      signal: null,
      truncated: false,
      killed: false,
      timedOut: false,
      timeoutMs: null,
      ms: null,
      createdAt: Date.now(),
      finishedAt: null,
      handle: null,
      resolveDecision: null,
      approvalTimer: null,
      approvalDeadline: null,
      approvalRemainingMs: APPROVAL_TIMEOUT_MS,
      approvalPaused: false,
      visiblePowerShell: visiblePowerShell ?? config.visiblePowerShell ?? false,
      awaitingWindowClose: false,
      // The command's own exit, which for a visible job happens well before
      // the job's: the console stays alive at its "press Enter to close"
      // prompt. Tracked separately so a caller can report a finished command
      // without waiting for a human to dismiss a window.
      commandExitCode: null,
      commandFinishedAt: null,
      scriptPath: scriptDirectory
        ? flowScriptPath(scriptDirectory, scriptName ?? id, id)
        : null,
      scriptCreated: false,
      error: null,
    };

    if (verdict.decision === DECISION.DENY) {
      job.state = STATE.DENIED;
      job.finishedAt = Date.now();
    }

    jobs.set(job.id, job);
    audit.requested({
      id: job.id,
      command,
      origin,
      decision: verdict.decision,
      mode: verdict.mode,
      reason: verdict.reason,
    });

    if (job.state === STATE.AWAITING_APPROVAL) {
      // Fail closed: an unanswered request is a denial, not a queue entry.
      // Nobody watching must never mean "run it anyway".
      armApprovalTimer(job);
    }

    return job;
  }

  function armApprovalTimer(job) {
    if (job.state !== STATE.AWAITING_APPROVAL || job.approvalPaused) return;
    const delay = Math.max(1, job.approvalRemainingMs ?? APPROVAL_TIMEOUT_MS);
    job.approvalDeadline = Date.now() + delay;
    job.approvalTimer = setTimeout(() => {
      if (job.state === STATE.AWAITING_APPROVAL) {
        decide(job.id, { approved: false, by: 'timeout' });
      }
    }, delay);
    job.approvalTimer.unref?.();
  }

  function emit(job, event) {
    job.buffer.push(event);
    job.events.emit('event', event);
  }

  /**
   * End a job that never became a process.
   *
   * An `exit` event, not a silent state change: every caller learns that a job
   * is over by hearing one, and `awaitCommandExit` resolves on it. A failure
   * before the spawn that skipped the event would leave a chat turn waiting on
   * a process that is never coming.
   */
  function failBeforeStart(job, reason, detail = null) {
    job.state = STATE.FAILED;
    job.finishedAt = Date.now();
    job.error = detail ? `${reason}: ${detail}` : reason;
    emit(job, {
      type: 'exit',
      exitCode: null,
      signal: null,
      error: job.error,
      truncated: false,
      killed: false,
    });
    audit.finished({
      id: job.id,
      origin: job.origin,
      exitCode: null,
      signal: null,
      ms: Date.now() - job.createdAt,
      truncated: false,
      killed: false,
      error: reason,
    });
    return job;
  }

  function start(job) {
    if (job.state !== STATE.RUNNING) return job;
    if (job.scriptPath) {
      try {
        materializePowerShellScript(job.scriptPath, job.command);
        job.scriptCreated = true;
      } catch (err) {
        return failBeforeStart(job, 'script_write_failed', err.message);
      }
    }

    if (!powershell) {
      job.state = STATE.FAILED;
      job.finishedAt = Date.now();
      job.error = 'powershell_not_found';
      emit(job, { type: 'exit', exitCode: null, error: job.error });
      return job;
    }

    // A spawn does not always fail asynchronously, and the runner's
    // `child.on('error')` only ever sees the ones that do. Windows caps a
    // process command line at 32,767 characters; libuv rejects a longer one
    // before any process exists, and Node reports that by *throwing*. Left
    // unwrapped it escapes through `decide`, which then never resolves the
    // promise the chat turn is waiting on — the approval request 500s and the
    // turn hangs forever. Materializing the script is what stops that case
    // arising at all; this is the backstop for whatever else a spawn refuses.
    try {
      job.handle = runCommand({
        bin: powershell.bin,
        command: job.command,
        cwd: job.cwd,
        timeoutMs: config.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxOutputBytes: config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT,
        visible: job.visiblePowerShell,
        scriptPath: job.scriptPath,
      });
    } catch (err) {
      return failBeforeStart(job, 'spawn_failed', err.code ?? err.message);
    }

    job.handle.emitter.on('event', (event) => {
      if (event.type === 'truncated') job.truncated = true;
      // The runner announces the timeout and *then* kills the tree, so this is
      // set before the exit it causes. Without it the kill is indistinguishable
      // from any other non-zero exit: `killed` is also true when the user
      // stopped the job or the output cap was hit, and a caller reporting to a
      // model has to say which one happened or the model debugs the wrong thing.
      if (event.type === 'timeout') {
        job.timedOut = true;
        job.timeoutMs = event.ms;
      }
      if (event.type === 'awaiting_close') {
        job.awaitingWindowClose = true;
        job.commandExitCode = event.exitCode;
        job.commandFinishedAt = Date.now();
      }
      if (event.type === 'exit') {
        job.awaitingWindowClose = false;
        job.state = STATE.DONE;
        job.exitCode = event.exitCode;
        job.commandExitCode ??= event.exitCode;
        job.commandFinishedAt ??= Date.now();
        job.signal = event.signal ?? null;
        job.truncated = event.truncated;
        job.killed = event.killed;
        job.ms = event.ms;
        job.error = event.error ?? null;
        job.finishedAt = Date.now();
        audit.finished({
          id: job.id,
          origin: job.origin,
          exitCode: job.exitCode,
          signal: job.signal,
          ms: job.ms,
          truncated: job.truncated,
          killed: job.killed,
        });
      }
      emit(job, event);
    });

    return job;
  }

  /** Resolve a pending approval. Returns false if there was nothing to decide. */
  function decide(id, { approved, by = 'user' }) {
    const job = jobs.get(id);
    if (!job || job.state !== STATE.AWAITING_APPROVAL || job.approvalPaused) return false;

    clearTimeout(job.approvalTimer);
    job.approvalTimer = null;
    job.approvalDeadline = null;
    audit.decided({ id, origin: job.origin, approved, by });
    log.info('exec_decision', { id, approved, by, origin: job.origin });

    if (!approved) {
      job.state = STATE.DENIED;
      job.finishedAt = Date.now();
      emit(job, { type: 'denied', by });
    } else {
      job.state = STATE.RUNNING;
      emit(job, { type: 'approved', by });
      start(job);
    }

    job.resolveDecision?.(approved);
    return true;
  }

  /** Await a pending decision — used by the chat tool loop. */
  function awaitDecision(job) {
    if (job.state !== STATE.AWAITING_APPROVAL) {
      return Promise.resolve(job.state === STATE.RUNNING || job.state === STATE.DONE);
    }
    return new Promise((resolve) => {
      job.resolveDecision = resolve;
    });
  }

  /**
   * Resolve once the *command* has finished — not the whole job.
   *
   * For a visible job these are different moments. The console window stays
   * alive at its "press Enter to close" prompt after the command exits, and
   * `awaitExit` does not resolve until someone dismisses it. A caller chaining
   * work off the result (Flow) must not be held hostage to that keypress:
   * the exit code and the complete output are both known at `awaiting_close`,
   * because the runner drains the output file before emitting it.
   *
   * Hidden jobs have no such gap — they emit `exit` directly, and this
   * resolves there.
   */
  function awaitCommandExit(job) {
    if (job.commandFinishedAt ||
        job.state === STATE.DONE || job.state === STATE.DENIED || job.state === STATE.FAILED) {
      return Promise.resolve(snapshot(job));
    }
    return new Promise((resolve) => {
      const onEvent = (event) => {
        if (event.type === 'awaiting_close' || event.type === 'exit' || event.type === 'denied') {
          job.events.off('event', onEvent);
          resolve(snapshot(job));
        }
      };
      job.events.on('event', onEvent);
    });
  }

  /** Resolve once the process has exited (or immediately if it already has). */
  function awaitExit(job) {
    if (job.state === STATE.DONE || job.state === STATE.DENIED || job.state === STATE.FAILED) {
      return Promise.resolve(snapshot(job));
    }
    return new Promise((resolve) => {
      const onEvent = (event) => {
        if (event.type === 'exit' || event.type === 'denied') {
          job.events.off('event', onEvent);
          resolve(snapshot(job));
        }
      };
      job.events.on('event', onEvent);
    });
  }

  function kill(id) {
    const job = jobs.get(id);
    if (!job) return false;
    if (job.state === STATE.AWAITING_APPROVAL) {
      // Stop is stronger than a paused approval. A held prompt must not become
      // an immortal job just because normal user decisions are frozen.
      job.approvalPaused = false;
      return decide(id, { approved: false, by: 'kill' });
    }
    if (job.state !== STATE.RUNNING) return false;
    job.handle?.kill();
    return true;
  }

  /** Freeze a pending approval without turning the pause into a denial. */
  function pauseApproval(id) {
    const job = jobs.get(id);
    if (!job || job.state !== STATE.AWAITING_APPROVAL || job.approvalPaused) return false;
    if (job.approvalDeadline) {
      job.approvalRemainingMs = Math.max(1, job.approvalDeadline - Date.now());
    }
    clearTimeout(job.approvalTimer);
    job.approvalTimer = null;
    job.approvalDeadline = null;
    job.approvalPaused = true;
    return true;
  }

  function resumeApproval(id) {
    const job = jobs.get(id);
    if (!job || job.state !== STATE.AWAITING_APPROVAL || !job.approvalPaused) return false;
    job.approvalPaused = false;
    armApprovalTimer(job);
    return true;
  }

  /** Collected output, for feeding a tool result back to a model. */
  function output(job) {
    return job.buffer
      .filter((e) => e.type === 'stdout' || e.type === 'stderr')
      .map((e) => e.text)
      .join('');
  }

  return {
    STATE,
    create,
    start,
    decide,
    awaitDecision,
    awaitCommandExit,
    awaitExit,
    kill,
    pauseApproval,
    resumeApproval,
    output,
    snapshot,
    get: (id) => jobs.get(id),
    list: () => [...jobs.values()].map(snapshot),
    get size() {
      return jobs.size;
    },
  };
}

export { APPROVAL_TIMEOUT_MS };
