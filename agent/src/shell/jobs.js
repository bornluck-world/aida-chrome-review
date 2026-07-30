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
      ms: job.ms,
      createdAt: job.createdAt,
      approvalPaused: job.approvalPaused,
      visiblePowerShell: job.visiblePowerShell,
      awaitingWindowClose: job.awaitingWindowClose,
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
      ms: null,
      createdAt: Date.now(),
      finishedAt: null,
      handle: null,
      resolveDecision: null,
      approvalTimer: null,
      approvalDeadline: null,
      approvalRemainingMs: APPROVAL_TIMEOUT_MS,
      approvalPaused: false,
      visiblePowerShell: visiblePowerShell ?? config.visiblePowerShell ?? true,
      awaitingWindowClose: false,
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

  function start(job) {
    if (job.state !== STATE.RUNNING) return job;
    if (job.scriptPath) {
      try {
        materializePowerShellScript(job.scriptPath, job.command);
        job.scriptCreated = true;
      } catch (err) {
        job.state = STATE.FAILED;
        job.finishedAt = Date.now();
        job.error = `script_write_failed: ${err.message}`;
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
          error: 'script_write_failed',
        });
        return job;
      }
    }

    if (!powershell) {
      job.state = STATE.FAILED;
      job.finishedAt = Date.now();
      job.error = 'powershell_not_found';
      emit(job, { type: 'exit', exitCode: null, error: job.error });
      return job;
    }

    job.handle = runCommand({
      bin: powershell.bin,
      command: job.command,
      cwd: job.cwd,
      timeoutMs: config.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT,
      visible: job.visiblePowerShell,
      scriptPath: job.scriptPath,
    });

    job.handle.emitter.on('event', (event) => {
      if (event.type === 'truncated') job.truncated = true;
      if (event.type === 'awaiting_close') job.awaitingWindowClose = true;
      if (event.type === 'exit') {
        job.awaitingWindowClose = false;
        job.state = STATE.DONE;
        job.exitCode = event.exitCode;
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
