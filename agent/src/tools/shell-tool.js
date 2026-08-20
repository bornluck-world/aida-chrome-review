import { STATE } from '../shell/jobs.js';
import { stripAnsi } from '../shell/ansi.js';
import { commandScriptName } from '../shell/scripts.js';
import { ensureWorkdir } from '../sessions/workdir.js';

/**
 * The `run_powershell` tool, and the approval round trip that gates it.
 *
 * The tool definition is deliberately plain. It is read by a model, so it
 * describes what the tool does and when to reach for it — and says nothing
 * that could be mistaken for an instruction to the caller.
 */
export const shellToolDefinition = {
  name: 'run_powershell',
  description:
    'Run a PowerShell command on the user\'s machine and return its output. ' +
    'Use this when the task needs local system state or local files — for example ' +
    'listing a directory, checking a version, or inspecting a config file. ' +
    'The user reviews and approves each command before it runs, so prefer one ' +
    'clear command over several speculative ones. Output is truncated if very large.',
  input_schema: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'The PowerShell command to run.',
      },
      purpose: {
        type: 'string',
        description: 'One short sentence explaining why this command is needed, shown to the user with the approval prompt.',
      },
    },
    required: ['command'],
  },
};

const MAX_RESULT_CHARS = 24_000;

/**
 * Execute one tool call end to end: policy, approval, run, collect.
 *
 * `emit` publishes progress onto the caller's stream so the panel can render
 * the approval prompt and live output. The returned value is the tool_result
 * content the model sees.
 */
export async function runShellTool({ ctx, input, emit, signal, origin = 'local', cwd = null, round = null }) {
  const command = typeof input?.command === 'string' ? input.command : '';
  if (!command.trim()) {
    return { content: 'Error: no command supplied.', isError: true };
  }

  // One directory per conversation, created on first use rather than when the
  // session is made — a conversation that never runs a command leaves nothing
  // on disk. Without a session the job falls back to the agent's own working
  // directory, exactly as before.
  if (cwd) {
    try {
      ensureWorkdir(cwd);
    } catch (err) {
      return { content: `Error: could not create the working directory ${cwd} (${err.message}).`, isError: true };
    }
  }

  // Every command is written to a `.ps1` and run from there, the way Flow has
  // always run its calls. Not decoration: the command used to be handed to
  // PowerShell as an argv entry, and Windows caps a process command line at
  // 32,767 characters — measured here at 32,439 characters of command with the
  // encoding preamble in front, and about 1,019 with a visible console, whose
  // launcher base64s the command twice. Past that the spawn is refused outright
  // and the turn dies with `ENAMETOOLONG`. That was survivable while a reply
  // could only be 4,096 tokens long; a model that may now write 128,000 of them
  // can put a whole file in a here-string.
  //
  // The script goes in the conversation's own directory, beside the files the
  // commands act on, so a run leaves a trail that can be read afterwards. A
  // caller with no conversation — MCP — gets the shared root instead, which is
  // where Flow's own scripts sat before runs were given a directory each.
  //
  // Named after the round it ran in and what the model said it was for, since
  // Chat has no call id to use as Flow does: `r02-get-todays-date` rather than
  // a UUID written out twice. `purpose` is already required reading — it is
  // what the approval card shows — so this costs the model nothing new.
  const scriptDirectory = cwd ?? ctx.config?.flowScriptDirectory ?? null;
  const job = ctx.jobs.create({
    command,
    origin,
    cwd: cwd ?? undefined,
    scriptDirectory,
    scriptName: commandScriptName({ round, purpose: input?.purpose }),
  });

  // `create` decides; it does not spawn. Approval calls `start` for us when the
  // user says yes, but a job that is allowed outright — auto mode, or an
  // allowlist hit — arrives already RUNNING with nothing having started it.
  //
  // Without this the turn hangs forever: the audit log shows the command
  // "requested" and "allow" and then nothing, because `awaitCommandExit` is
  // waiting on a process that was never spawned. Latent until now because the
  // Chat tab had no button and the documented default is `approve`, which goes
  // through the path that does start it. `routes/exec.js` has always done this.
  if (job.state === STATE.RUNNING) ctx.jobs.start(job);

  if (job.state === STATE.DENIED) {
    emit({ type: 'tool_denied', jobId: job.id, command, reason: job.reason });
    return {
      content:
        job.reason === 'execution_disabled'
          ? 'Command not run: local execution is disabled. The user must enable it before shell commands can run.'
          : `Command not run: ${job.reason}.`,
      isError: true,
    };
  }

  if (job.state === STATE.AWAITING_APPROVAL) {
    emit({
      type: 'approval_required',
      jobId: job.id,
      command,
      purpose: typeof input.purpose === 'string' ? input.purpose : null,
      mode: job.mode,
    });

    // If the client goes away mid-approval, deny — never leave a job that
    // could still run once nobody is watching.
    const onAbort = () => ctx.jobs.decide(job.id, { approved: false, by: 'disconnect' });
    signal?.addEventListener('abort', onAbort, { once: true });

    const approved = await ctx.jobs.awaitDecision(job);
    signal?.removeEventListener('abort', onAbort);

    if (!approved) {
      emit({ type: 'tool_denied', jobId: job.id, command, reason: 'user_denied' });
      return { content: 'The user declined to run this command.', isError: true };
    }
    // `decide` starts an approved job itself, so nothing to do here.
  }

  emit({ type: 'tool_started', jobId: job.id, command });

  const onEvent = (event) => {
    if (event.type === 'stdout' || event.type === 'stderr') {
      emit({ type: 'tool_output', jobId: job.id, stream: event.type, text: event.text });
    }
  };
  job.events.on('event', onEvent);

  // `awaitCommandExit`, not `awaitExit` — the same choice Flow made in D41.
  // A visible job's console sits at "press Enter to close" after the command
  // has finished, and `awaitExit` waits for that keypress. The exit code and
  // the whole output are already known at `awaiting_close`, so a chat turn has
  // no business being held hostage to a window nobody is looking at.
  const result = await ctx.jobs.awaitCommandExit(job);
  job.events.off('event', onEvent);

  emit({ type: 'tool_finished', jobId: job.id, exitCode: result.exitCode, truncated: result.truncated });

  return { content: formatResult(ctx, job, result), isError: result.exitCode !== 0 };
}

function formatResult(ctx, job, result) {
  // Stripped for the model, kept for the panel.
  //
  // `$PSStyle.OutputRendering = 'ANSI'` is set deliberately in the runner
  // because the panel renders those colours. The model cannot, and the codes
  // are not free: measured on `Get-PSDrive C`, 503 characters of output carry
  // 136 characters of escape sequence — 27% of the payload, spent out of a
  // window a 230M model has 32k of. The `tool_output` events the panel draws
  // are emitted above, untouched; only the tool_result text is cleaned.
  let output = stripAnsi(ctx.jobs.output(job)).trim();
  if (output.length > MAX_RESULT_CHARS) {
    output = `${output.slice(0, MAX_RESULT_CHARS)}\n…[output truncated]`;
  }

  const lines = [`exit code: ${result.exitCode ?? 'none'}`];
  // A job that never became a process has no exit code and no output, which on
  // its own reads as a command that ran and said nothing. The model has to be
  // told the difference or it reports an empty answer as a result.
  if (result.error) lines.push(`the command could not be started: ${result.error}`);
  if (result.killed) lines.push('the command was stopped before finishing');
  if (result.truncated) lines.push('output exceeded the limit and was truncated');
  lines.push('', output || '(no output)');
  return lines.join('\n');
}
