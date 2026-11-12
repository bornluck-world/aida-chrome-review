import { STATE } from '../shell/jobs.js';
import { stripAnsi } from '../shell/ansi.js';
import { commandScriptName } from '../shell/scripts.js';
import { ensureWorkdir } from '../sessions/workdir.js';
import { SHOWN_BYTES } from '../shell/capture.js';

/**
 * The `run_shell` tool, and the approval round trip that gates it.
 *
 * The tool definition is deliberately plain. It is read by a model, so it
 * describes what the tool does and when to reach for it — and says nothing
 * that could be mistaken for an instruction to the caller.
 *
 * **The definition is built from what the machine has**, rather than written
 * down. A tool that offers a shell this machine cannot run is a tool that
 * produces a command in the wrong dialect and an error the model cannot act
 * on; the enum is the one place that can be prevented, because it is the only
 * part of the request a model cannot argue with.
 */
export const SHELL_TOOL_NAME = 'run_shell';

/**
 * `run_powershell` was this tool's name until there was a second shell.
 *
 * Kept as an accepted alias rather than a rename with a sweep, because the name
 * appears in three places outside this repository's control: a `tools` array in
 * a skill manifest a user may have written, a `config.json` a user may have
 * edited, and the tick-boxes of a saved session ([D96](../../../SUMMARIZE.md#d96)).
 * All three narrow rather than grant, so the worst a stale name can do is
 * silently switch a capability *off* — which is precisely the failure
 * [D116](../../../SUMMARIZE.md#d116) is about: something that stops happening,
 * with nothing to trace.
 */
export const TOOL_ALIASES = new Map([['run_powershell', SHELL_TOOL_NAME]]);

/** Resolve any name a caller may still be using to the one the tool has now. */
export function canonicalToolName(name) {
  return TOOL_ALIASES.get(name) ?? name;
}

/**
 * How the shell is described to the model.
 *
 * Naming the dialect is the point of the field, more than choosing between
 * two. The commonest way for this tool to fail is a model writing PowerShell
 * at a bash machine — `Get-ChildItem` is not a typo bash can recover from, it
 * is a command that does not exist — and a model that can *see* which shells
 * are on the table writes for one of them. On a machine with a single shell
 * there is nothing to pick and the field still earns its place by saying which
 * language to write.
 */
function shellField(available, defaultId) {
  const ids = available.map((s) => s.id);
  const names = available.map((s) => `${s.id} (${s.label})`).join(', ');
  return {
    type: 'string',
    enum: ids,
    description: ids.length > 1
      ? `Which shell to run the command in: ${names}. Defaults to ${defaultId}. `
        + 'Write the command in that shell\'s own language — they do not share syntax.'
      : `The shell on this machine: ${names}. Write the command in that shell's own language.`,
  };
}

/**
 * @param {{ list: () => Array<{id,label}>, defaultId: string|null }} shells
 * @returns {object|null} the tool as a model sees it, or null when the machine
 *   has no shell at all — in which case there is no tool to offer rather than
 *   one that always fails.
 */
export function buildShellTool(shells) {
  const available = shells?.list?.() ?? [];
  if (!available.length) return null;
  const defaultId = shells.defaultId ?? available[0].id;
  const defaultLabel = available.find((s) => s.id === defaultId)?.label ?? defaultId;

  return {
    name: SHELL_TOOL_NAME,
    description:
      `Run a ${defaultLabel} command on the user's machine and return its output. `
      + 'Use this when the task needs local system state or local files — for example '
      + 'listing a directory, checking a version, or inspecting a config file. '
      + 'The user reviews and approves each command before it runs, so prefer one '
      + 'clear command over several speculative ones. At most 256 KB of output comes back; when a command prints more, '
      + 'all of it is kept in a log file and you are told where, to read the rest in parts of at most 256 KB. '
      + 'A command must finish: one that keeps running, such as a development server or a '
      + 'file watcher, holds the conversation until it times out — start those with '
      + 'background set to true.',
    input_schema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: `The command to run, written for ${defaultLabel} unless another shell is named.`,
        },
        shell: shellField(available, defaultId),
        purpose: {
          type: 'string',
          description: 'One short sentence explaining why this command is needed, shown to the user with the approval prompt.',
        },
        background: {
          type: 'boolean',
          description: 'True for a command that keeps running and does not finish on its own, such as a '
            + 'local server or a watcher. It is started, its first few seconds of output are returned '
            + 'with its process id, and it is left running.',
        },
      },
      required: ['command'],
    },
  };
}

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

  // A shell the model invented is refused by name rather than run in whatever
  // the default happens to be. Silently substituting means a PowerShell command
  // handed to bash, whose errors read as a broken command rather than as a
  // wrong shell — and the model then rewrites a command that was never wrong,
  // which is [D53](../../../SUMMARIZE.md#d53)'s treadmill in a different coat.
  const shell = typeof input?.shell === 'string' && input.shell.trim() ? input.shell.trim() : null;
  if (shell && !ctx.shells?.found?.[shell]) {
    const have = (ctx.shells?.ids ?? []).join(', ') || 'none';
    return {
      content: `Error: ${shell} is not available on this machine. Shells here: ${have}.`,
      isError: true,
    };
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

  // Every command is written to a script file and run from there, the way Flow
  // has always run its calls. Not decoration: the command used to be handed to
  // the shell as an argv entry, and Windows caps a process command line at
  // 32,767 characters — measured at 32,439 characters of command with the
  // encoding preamble in front, and about 1,019 with a visible console, whose
  // launcher base64s the command twice. POSIX has its own `ARG_MAX` a little
  // further out. Past either the spawn is refused outright and the turn dies
  // with `ENAMETOOLONG`. That was survivable while a reply could only be 4,096
  // tokens long; a model that may now write 128,000 of them can put a whole
  // file in a here-string.
  //
  // The extension follows the shell, so the file is not a `.ps1` full of bash
  // ([D160](../../../SUMMARIZE.md#d160)) — a filename is a claim about its
  // contents, and these files exist to be read afterwards.
  //
  // The script goes in the conversation's own directory, beside the files the
  // commands act on, so a run leaves a trail that can be read afterwards. A
  // caller with no conversation falls back to the shared root, which is where
  // Flow's own scripts sat before runs were given a directory each. MCP does
  // the same thing at its own call site rather than through here — it never
  // reaches this function, which is why the ceiling this removes was still
  // there for an MCP peer until it was closed separately.
  //
  // Named after the round it ran in and what the model said it was for, since
  // Chat has no call id to use as Flow does: `r02-get-todays-date` rather than
  // a UUID written out twice. `purpose` is already required reading — it is
  // what the approval card shows — so this costs the model nothing new.
  const scriptDirectory = cwd ?? ctx.config?.flowScriptDirectory ?? null;
  const job = ctx.jobs.create({
    command,
    shell,
    origin,
    cwd: cwd ?? undefined,
    scriptDirectory,
    scriptName: commandScriptName({ round, purpose: input?.purpose }),
    background: input?.background === true,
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

  // A machine with no shell at all. `start` fails the job before anything is
  // written or spawned, so this is reachable only here and is worth answering
  // in words the model can act on — there is nothing to retry and no command
  // that would work.
  if (job.state === STATE.FAILED) {
    emit({ type: 'tool_denied', jobId: job.id, command, reason: job.error });
    return { content: `Command not run: ${job.error}.`, isError: true };
  }

  if (job.state === STATE.AWAITING_APPROVAL) {
    emit({
      type: 'approval_required',
      jobId: job.id,
      command,
      // Which shell is on the card, not only in the log. The same text means
      // different things to each, so an approval that does not say which one
      // is not an informed one.
      shell: job.shellId,
      shellLabel: job.shellLabel,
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

  emit({ type: 'tool_started', jobId: job.id, command, shell: job.shellId, shellLabel: job.shellLabel });

  const onEvent = (event) => {
    if (event.type === 'stdout' || event.type === 'stderr') {
      emit({ type: 'tool_output', jobId: job.id, stream: event.type, text: event.text });
    }
    // Past 256 KB the card shows how much more it has printed, and where (D389).
    if (event.type === 'truncated' && event.log) emit({ type: 'tool_output_logged', jobId: job.id, log: event.log });
    if (event.type === 'output_size') emit({ type: 'tool_output_size', jobId: job.id, bytes: event.bytes });
  };
  job.events.on('event', onEvent);

  // Stop ends the command as well as the turn (D312). A turn that was stopped
  // used to leave its command running, still holding whatever port it had,
  // until the timeout came for it minutes later. A background job that has
  // been handed back is past this: it was started to outlive the turn.
  const onStop = () => ctx.jobs.kill(job.id);
  if (signal?.aborted) onStop();
  else signal?.addEventListener('abort', onStop, { once: true });

  // `awaitCommandExit`, not `awaitExit` — the same choice Flow made in D41.
  // A visible job's console sits at "press Enter to close" after the command
  // has finished, and `awaitExit` waits for that keypress. The exit code and
  // the whole output are already known at `awaiting_close`, so a chat turn has
  // no business being held hostage to a window nobody is looking at.
  const result = await ctx.jobs.awaitCommandExit(job);
  job.events.off('event', onEvent);
  signal?.removeEventListener('abort', onStop);

  emit({
    type: 'tool_finished',
    jobId: job.id,
    exitCode: result.exitCode,
    truncated: result.truncated,
    // Where the whole output is, once it passed 256 KB (D389).
    ...(result.log ? { log: result.log } : {}),
    // Still running, and which process, so the card can say so rather than
    // reading "Exit none" for a server that is up.
    ...(result.released ? { background: true, pid: result.pid } : {}),
  });

  // A job still running is not a failed one.
  if (result.released) return { content: formatResult(ctx, job, result), isError: false };

  return { content: formatResult(ctx, job, result), isError: result.exitCode !== 0 };
}

/** "3.4 MB", "512 KB", "1.2 GB": a size as a person reads it. */
export function sizeWords(bytes) {
  if (!Number.isFinite(bytes)) return null;
  const units = [['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024]];
  for (const [unit, size] of units) {
    if (bytes >= size) return `${Math.round((bytes / size) * 10) / 10} ${unit}`;
  }
  return `${bytes} bytes`;
}

/**
 * What the model is told when a command printed more than it is handed
 * (D389): the size, where all of it is, and to read the rest itself in parts
 * no bigger than the shown one — with a read for the shell it used.
 */
export function overflowLine(ctx, job, result) {
  const shown = ctx.config?.maxOutputBytes ?? SHOWN_BYTES;
  const kb = `${Math.round(shown / 1024)} KB`;
  const log = result.log;
  if (!log?.path) return `the output passed ${kb} and only the first ${kb} is shown; it could not be kept in a log`;
  const size = sizeWords(log.bytes);
  const parts = log.parts > 1
    ? ` and ${log.parts - 1} more file${log.parts > 2 ? 's' : ''} of up to 1 GB each, named like it with .2, .3 … before .log`
    : '';
  const powershell = /powershell|pwsh/i.test(job.shellId ?? '');
  const example = powershell
    ? `$f=[IO.File]::OpenRead('${log.path}'); $f.Position=${shown}; $b=New-Object byte[] ${shown}; $n=$f.Read($b,0,$b.Length); $f.Close(); [Text.Encoding]::UTF8.GetString($b,0,$n)`
    : `dd if='${log.path}' bs=${shown} skip=1 count=1 2>/dev/null`;
  return `the output is ${size ? `${size}` : `over ${kb} so far`}; only the first ${kb} is shown below. `
    + `All of it is in ${log.path}${parts}. Read the rest yourself in parts of at most ${kb}, by byte offset — `
    + `for the second part: ${example}. A read that prints more than ${kb} is cut the same way.`;
}

/**
 * How to stop a background job, in the words of the machine it runs on. On
 * POSIX the job leads its own process group, so the group is what to signal —
 * the shell's pid alone would leave the server it started running.
 */
function stopHint(pid) {
  return process.platform === 'win32' ? `taskkill /PID ${pid} /T /F` : `kill -- -${pid}`;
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
  //
  // Bash reaches this too. Most Unix tools drop colour into a pipe on their
  // own, but `CLICOLOR_FORCE`/`FORCE_COLOR` are set for the panel's benefit
  // and the ones that honour them arrive here coloured.
  //
  // Whole (D343): what bounds it is the job's capture (`maxOutputBytes`), and
  // what keeps a long turn inside the window is compact-tools.js.
  const output = stripAnsi(ctx.jobs.output(job)).trim();

  // The shell leads the result for the same reason it leads the approval card.
  // A model that asked for one shell and reads output from another has no way
  // to tell from the text, and the failure it produces — rewriting a correct
  // command — is expensive and silent.
  const lines = [
    `shell: ${job.shellLabel ?? job.shellId ?? 'unknown'}`,
    `exit code: ${result.exitCode ?? 'none'}`,
  ];
  // A job that never became a process has no exit code and no output, which on
  // its own reads as a command that ran and said nothing. The model has to be
  // told the difference or it reports an empty answer as a result.
  if (result.error) lines.push(`the command could not be started: ${result.error}`);
  if (result.released) {
    lines.push(`still running in the background as process ${result.pid}; `
      + 'output after this point is not returned', `to stop it: ${stopHint(result.pid)}`);
  }
  if (result.lingering) {
    lines.push('the shell has exited, but a process it started is still running; '
      + 'its output after this point is not returned');
  }
  if (result.timedOut) {
    lines.push(`the command did not finish within ${Math.round((result.timeoutMs ?? 0) / 1000)} seconds and was stopped; `
      + 'run a command that keeps running with background set to true');
  } else if (result.killed) lines.push('the command was stopped before finishing');
  if (result.truncated) lines.push(overflowLine(ctx, job, result));
  lines.push('', output || '(no output)');
  return lines.join('\n');
}
