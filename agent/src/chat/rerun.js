import { randomUUID } from 'node:crypto';
import { log } from '../logger.js';
import { STATE } from '../shell/jobs.js';
import { commandScriptName } from '../shell/scripts.js';
import { sessionWorkdir, ensureWorkdir } from '../sessions/workdir.js';
import { isFree } from './delegate.js';
import { runRecord } from './scribe.js';

/**
 * Run a command from a conversation again, because the person clicked Rerun
 * on its card (D318).
 *
 * **No model call.** The command is run exactly as it was recorded: in the
 * conversation's own working directory, in the same shell, started to keep
 * running if it was. The click is the approval, so approve and allowlist
 * modes do not ask a second time. Execution switched off still refuses it.
 *
 * **Written down by the agent, as a turn is.** The run goes in the
 * conversation as a line of the person's own: a user line with no words,
 * `rerun: { of }`, and the run in `tools`. It is written when the command
 * starts and again when it ends, and the other devices are told both times.
 * A model reads it on the next turn as evidence the user produced, not as
 * something it ran itself.
 *
 * The command comes from the record, named by its job id, never from the
 * request: this reruns what the conversation shows, and nothing else.
 */

/** Statuses of a run that never ran, so there is nothing to run again. */
const NEVER_RAN = /^(Denied\.|Not run|Never ran)/;
/** A command cut on its way to disk, which is no longer the command. */
const CUT = /… [\d,.\s]+ characters not kept …/;

export class RerunError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The run a conversation recorded under this job id, or null. */
export function findRun(session, jobId) {
  for (const m of session?.messages ?? []) {
    for (const run of m?.tools ?? []) {
      if (run?.jobId === jobId) return run;
    }
  }
  return null;
}

/**
 * A run a person can ask for again: a shell command that ran. Not a subagent
 * call or a house tool, which have no command to run, and not one that was
 * refused or never started.
 */
export function rerunnable(run) {
  if (!run || typeof run.command !== 'string' || !run.command.trim()) return false;
  if (run.agent || typeof run.jobId !== 'string' || /^[ah]-/.test(run.jobId)) return false;
  if (typeof run.status !== 'string' || !run.status || NEVER_RAN.test(run.status)) return false;
  return !CUT.test(run.command);
}

/** Started to keep running: recorded so, or by a card written before it was. */
const wasBackground = (run) => run.background === true || /^Running in the background/.test(run.status ?? '');

/**
 * Start the rerun and write its line. Returns the line as first written, with
 * the new job's id; the rest happens after the reply.
 *
 * @throws {RerunError}
 */
export function rerunCommand(ctx, { sessionId, jobId }) {
  const session = ctx.sessions.get(sessionId);
  if (!session) throw new RerunError(404, 'unknown_session', 'No such conversation.');
  const run = findRun(session, jobId);
  if (!run) throw new RerunError(404, 'unknown_run', 'This conversation has no such command.');
  if (!rerunnable(run)) throw new RerunError(400, 'not_rerunnable', 'This card has no command that can be run again.');
  // A line written mid-turn would land between a question and its answer.
  if (!isFree(ctx, sessionId)) {
    throw new RerunError(409, 'busy', 'This conversation is busy. Rerun once the turn has finished.');
  }
  const shell = typeof run.shell === 'string' && run.shell ? run.shell : null;
  if (shell && !ctx.shells?.found?.[shell]) {
    throw new RerunError(400, 'unknown_shell', `${shell} is not available on this machine.`);
  }

  const cwd = sessionWorkdir(ctx.config, sessionId);
  try {
    ensureWorkdir(cwd);
  } catch (err) {
    throw new RerunError(500, 'workdir_failed', `Could not create the working directory (${err.message}).`);
  }
  const background = wasBackground(run);
  const job = ctx.jobs.create({
    command: run.command,
    shell,
    origin: 'local',
    cwd,
    scriptDirectory: cwd,
    scriptName: commandScriptName({ purpose: `rerun ${run.purpose ?? ''}` }),
    background,
  });
  if (job.state === STATE.DENIED) {
    throw new RerunError(403, job.reason ?? 'denied', job.reason === 'execution_disabled'
      ? 'Not run: execution is disabled.'
      : `Not run: ${job.reason}.`);
  }
  // The click was the yes. `decide` starts the job and audits who said so.
  if (job.state === STATE.AWAITING_APPROVAL) ctx.jobs.decide(job.id, { approved: true, by: 'user' });
  else if (job.state === STATE.RUNNING) ctx.jobs.start(job);
  if (job.state === STATE.FAILED) throw new RerunError(503, job.errorCode ?? 'failed', job.error ?? 'Could not start the command.');

  const message = startCommandLine(ctx, {
    sessionId,
    job,
    command: run.command,
    shell,
    background,
    purpose: run.purpose ?? null,
    mark: { rerun: { of: jobId } },
  });
  log.info('command_rerun', { sessionId, of: jobId, jobId: job.id, background });
  return { jobId: job.id, message };
}

/**
 * Write a command the person started — a Rerun, or a task they scheduled
 * (D321) — into the conversation as their own line, and keep it up to date.
 *
 * A user line with no words, `mark` saying what started it, and the run in
 * `tools` with a `t-` id its card can be found by. Written when the command
 * starts and again when it ends, through `writeMessage` (the agent's clock),
 * and the other devices are told both times. Returns the line as first
 * written.
 */
export function startCommandLine(ctx, { sessionId, job, command, shell = null, background = false, purpose = null, mark }) {
  const messageId = `m-${randomUUID()}`;
  const runId = `t-${randomUUID()}`;
  const line = (record) => ({
    id: messageId,
    role: 'user',
    content: '',
    ...mark,
    tools: [{ id: runId, ...(purpose ? { purpose } : {}), ...record }],
  });
  const write = (record) => {
    try {
      const written = ctx.sessions.writeMessage(sessionId, line(record));
      if (!written) return null;
      ctx.sessions.flush?.(sessionId)?.catch?.(() => {});
      ctx.live?.announce?.(sessionId, written.at);
      return written.messages.find((m) => m.id === messageId) ?? null;
    } catch (err) {
      log.warn('command_line_not_written', { sessionId, jobId: job.id, message: err?.message });
      return null;
    }
  };

  const base = { jobId: job.id, command, shell: job.shellId ?? shell, background };
  const first = write(runRecord({ ...base, state: 'running' }, ''));

  ctx.jobs.awaitCommandExit(job).then((result) => {
    write(runRecord({
      ...base,
      state: 'finished',
      exitCode: result.exitCode,
      background: Boolean(result.released),
      pid: result.pid ?? null,
      // A window that could not open, or never said how it ended: said in
      // words, since there is no exit code to show.
      ...(result.error ? { note: `Not run to the end: ${result.error}`, failed: true } : {}),
    }, ctx.jobs.output?.(job) ?? ''));
  }).catch((err) => log.warn('command_line_not_finished', { sessionId, jobId: job.id, message: err?.message }));

  return first ?? line(runRecord({ ...base, state: 'running' }, ''));
}
