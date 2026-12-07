import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { runCommand, DEFAULT_TIMEOUT_MS, DEFAULT_MAX_OUTPUT } from './runner.js';
import { DECISION } from './policy.js';
import { log } from '../logger.js';
import { flowScriptPath, materializeScript } from './scripts.js';
import { visibleFor } from './shells.js';
import { RUN_LOGS_DIR } from './capture.js';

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
/**
 * When a background job is handed back while it runs on (D312): at least
 * `minMs` in, once its output has been quiet for `quietMs`, and never later
 * than `maxMs`. A server prints its "listening on" line and goes quiet, which
 * is the moment its first output says what the caller needs to know.
 */
const RELEASE = { minMs: 2_000, quietMs: 1_500, maxMs: 15_000, pollMs: 250 };

/**
 * @param {{ shells: import('./resolve.js').ResolvedShells }} deps
 *   `shells` is what the machine actually has, resolved once at startup. A job
 *   names the shell it wants and gets that one; a job that names nothing gets
 *   the machine's default. Naming a shell that is not installed is a *job*
 *   failure with a reason, never a silent fall back to a different shell —
 *   running `Get-ChildItem` through bash would report a shell error as a
 *   command error, and the model would go and debug its command.
 */
export function createJobs({ config, policy, audit, shells }) {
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
      ...(job.log ? { log: job.log } : {}),
      killed: job.killed,
      timedOut: job.timedOut,
      background: job.background,
      released: job.released,
      lingering: job.lingering,
      pid: job.handle?.pid ?? null,
      timeoutMs: job.timeoutMs,
      ms: job.ms,
      createdAt: job.createdAt,
      approvalPaused: job.approvalPaused,
      shell: job.shellId,
      shellLabel: job.shellLabel,
      visiblePowerShell: job.visiblePowerShell,
      visibleTerminal: job.visibleTerminal,
      awaitingWindowClose: job.awaitingWindowClose,
      commandExitCode: job.commandExitCode,
      scriptPath: job.scriptPath,
      scriptCreated: job.scriptCreated,
      error: job.error,
      errorCode: job.errorCode,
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
    shell = null,
    visiblePowerShell = null,
    visibleTerminal = false,
    scriptDirectory = null,
    scriptName = null,
    background = false,
    untimed = false,
  }) {
    const verdict = policy.decide(command, origin, mode);
    const id = randomUUID();
    // Resolved here rather than at `start`, so the shell is on the job before
    // the approval card is drawn. A person approving a command is approving it
    // *in a shell* — the same text means different things to each — and an
    // approval that does not say which one is not an informed one.
    const resolved = shells?.get?.(shell) ?? null;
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
      // Started to keep running: no timeout, and handed back while it runs.
      background: Boolean(background),
      // Handed back to its caller while still running.
      released: false,
      // Ended, but something it started still runs (D312).
      lingering: false,
      ms: null,
      createdAt: Date.now(),
      finishedAt: null,
      handle: null,
      resolveDecision: null,
      approvalTimer: null,
      approvalDeadline: null,
      approvalRemainingMs: APPROVAL_TIMEOUT_MS,
      approvalPaused: false,
      shell: resolved,
      // What was asked for, kept beside what resolved, so `shell_not_found`
      // can name the shell the caller wanted rather than reporting that some
      // unspecified shell is missing.
      requestedShell: shell ?? null,
      shellId: resolved?.id ?? shell ?? null,
      shellLabel: resolved?.label ?? null,
      visiblePowerShell: visibleFor(resolved, visiblePowerShell ?? config.visiblePowerShell ?? false),
      // A window on any platform, for a command a person scheduled (D289).
      visibleTerminal: Boolean(visibleTerminal),
      // No time limit (D595): a scheduled command, which has a Stop of its own.
      untimed: Boolean(untimed),
      awaitingWindowClose: false,
      // The command's own exit, which for a visible job happens well before
      // the job's: the console stays alive at its "press Enter to close"
      // prompt. Tracked separately so a caller can report a finished command
      // without waiting for a human to dismiss a window.
      commandExitCode: null,
      commandFinishedAt: null,
      scriptPath: scriptDirectory
        ? flowScriptPath(scriptDirectory, scriptName ?? id, id, new Date(), resolved ?? undefined)
        : null,
      scriptCreated: false,
      error: null,
      errorCode: null,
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
      // Which shell, in the audit line, for the same reason it is on the
      // approval card: the record has to answer what ran, and the command text
      // alone stopped being that answer the moment there were two shells.
      shell: job.shellId,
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
    // Two fields, because two different readers want two different things.
    // `error` is prose and reaches a model, which needs the detail to know that
    // `ENAMETOOLONG` is not something to retry; `errorCode` is the bare reason
    // and is what a route or a caller branches on. Joining them into one field
    // and matching it with a regex is how a code stops being a code.
    job.errorCode = reason;
    job.error = detail ? `${reason}: ${detail}` : reason;
    emit(job, {
      type: 'exit',
      exitCode: null,
      signal: null,
      error: job.error,
      errorCode: reason,
      truncated: false,
      killed: false,
    });
    audit.finished({
      id: job.id,
      origin: job.origin,
      // Which shell it would have been. Present even here, because a job that
      // never became a process still answers "what was going to run".
      shell: job.shellId,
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
    // The shell is checked before the script is written, not after. A file
    // materialized for a shell that is not there is a `.sh` or `.ps1` left on
    // disk for a call that never ran, which reads as a call that did.
    // Through the same path as every other failure before the spawn, so a job
    // that never became a process always ends the same way: an `exit` event
    // that releases whoever is awaiting it, and a `finished` line that closes
    // the audit trail. The old `powershell_not_found` did neither — it emitted
    // an event with no `truncated`/`killed` and wrote nothing to the log, so a
    // machine with no shell produced a log full of dangling requests.
    if (!job.shell) {
      return failBeforeStart(job, 'shell_not_found', job.requestedShell
        ? `${job.requestedShell} is not installed on this machine`
        : 'no supported shell is installed on this machine');
    }

    if (job.scriptPath) {
      try {
        materializeScript(job.scriptPath, job.command, job.shell);
        job.scriptCreated = true;
      } catch (err) {
        return failBeforeStart(job, 'script_write_failed', err.message);
      }
    }

    // A spawn does not always fail asynchronously, and the runner's
    // `child.on('error')` only ever sees the ones that do. Windows caps a
    // process command line at 32,767 characters and POSIX has its own `ARG_MAX`;
    // libuv rejects a longer one before any process exists, and Node reports
    // that by *throwing*. Left unwrapped it escapes through `decide`, which then
    // never resolves the promise the chat turn is waiting on — the approval
    // request 500s and the turn hangs forever. Materializing the script is what
    // stops that case arising at all; this is the backstop for whatever else a
    // spawn refuses.
    try {
      job.handle = runCommand({
        shell: job.shell,
        bin: job.shell.bin,
        command: job.command,
        cwd: job.cwd,
        timeoutMs: job.background || job.untimed ? null : (config.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS),
        maxOutputBytes: config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT,
        // Everything past the shown part, whole, in `.aida/run-logs` (D389).
        logPath: config.home ? join(config.home, RUN_LOGS_DIR, `${job.id}.log`) : null,
        background: job.background,
        visible: job.visiblePowerShell,
        terminal: job.visibleTerminal,
        scriptPath: job.scriptPath,
      });
    } catch (err) {
      return failBeforeStart(job, 'spawn_failed', err.code ?? err.message);
    }

    job.handle.emitter.on('event', (event) => {
      if (event.type === 'truncated') {
        job.truncated = true;
        if (event.log) job.log = { path: event.log, parts: 1, bytes: null };
      }
      if (event.type === 'output_size') job.outputBytes = event.bytes;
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
        job.outputBytes = event.bytes ?? job.outputBytes ?? null;
        // Where the whole output is, once it passed the shown part (D389).
        if (event.log) job.log = event.log;
        job.killed = event.killed;
        job.ms = event.ms;
        job.error = event.error ?? null;
        job.lingering = Boolean(event.lingering);
        job.finishedAt = Date.now();
        audit.finished({
          id: job.id,
          origin: job.origin,
          shell: job.shellId,
          exitCode: job.exitCode,
          signal: job.signal,
          ms: job.ms,
          truncated: job.truncated,
          killed: job.killed,
          error: job.error,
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
   *
   * A background job also resolves while it is still running, by `RELEASE`,
   * with `released` set: the caller has what it was waiting for, and the job
   * runs on in the registry until it exits or is killed.
   */
  function awaitCommandExit(job, { release = job.background ? RELEASE : null } = {}) {
    if (job.commandFinishedAt ||
        job.state === STATE.DONE || job.state === STATE.DENIED || job.state === STATE.FAILED) {
      return Promise.resolve(snapshot(job));
    }
    return new Promise((resolve) => {
      const started = Date.now();
      let heard = started;
      let poll = null;
      const end = () => {
        clearInterval(poll);
        job.events.off('event', onEvent);
        resolve(snapshot(job));
      };
      const onEvent = (event) => {
        if (event.type === 'stdout' || event.type === 'stderr') heard = Date.now();
        if (event.type === 'awaiting_close' || event.type === 'exit' || event.type === 'denied') end();
      };
      job.events.on('event', onEvent);
      if (!release) return;
      poll = setInterval(() => {
        // Still waiting on a person, not on the command: nothing to hand back.
        if (job.state !== STATE.RUNNING) return;
        const now = Date.now();
        const ran = now - started;
        if (ran >= release.maxMs || (ran >= release.minMs && now - heard >= release.quietMs)) {
          job.released = true;
          end();
        }
      }, release.pollMs ?? RELEASE.pollMs);
      poll.unref?.();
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

export { APPROVAL_TIMEOUT_MS, RELEASE };
