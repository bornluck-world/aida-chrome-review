import { log } from '../logger.js';
import { sizeWords } from '../tools/shell-tool.js';

/**
 * The agent writes the turn down. Nothing waits for a panel to do it.
 *
 * Until now the conversation file was written by whoever was watching: the
 * panel accumulated the reply, the commands and their output, and PATCHed the
 * whole transcript back. A turn already survived its reader leaving — the loop
 * is the agent's ([D173](../../../SUMMARIZE.md#d173)) — but what it *said*
 * lived only in the turn record, in memory, for the thirty minutes a finished
 * turn stays readable. Close every panel and come back later, or restart the
 * agent, and an hour of work had never been written anywhere.
 *
 * So the writing moves here, where the turn already is. A turn with a
 * conversation behind it now keeps that conversation up to date as it runs,
 * with no reader attached and none required.
 *
 * **Written as it streams, about once a second.** The trade is disk churn for
 * a promise: whatever has been said is on disk within a second of being said,
 * so a killed agent, a power cut or a crash at 3am loses a second of prose
 * rather than a turn. The write is the store's own queued, atomic one, so ten
 * of them collapse into one file swap when the disk is slower than the model.
 *
 * **Quiet while it runs.** Only the first write and the last one tell the
 * other devices ([D216](../../../SUMMARIZE.md#d216)); the per-second ones do
 * not. A device watching this turn is streaming it already, and one that is
 * not would re-open the conversation on every announcement — which is the
 * redraw storm D216 exists to prevent. The end of the turn is the news.
 */

/*
 * A run's command and output are written whole, as the panel keeps them
 * (D343): they go back out on every later turn, and a cut record left the
 * model answering from part of what it had read. Output past 256 KB is in the
 * run's log (D389). Reasoning is kept whole too (D389); it is not on the wire.
 */
/** How often the file is rewritten while the reply is still arriving. */
const WRITE_EVERY_MS = 1_000;

/**
 * Head and tail, with the cut stated — the panel's `condense`, same rule.
 *
 * Said rather than implied: a record holding part of an output looks exactly
 * like a command that produced that much, and nothing in the text says
 * otherwise.
 */
export function condense(text, keep) {
  const whole = typeof text === 'string' ? text : '';
  if (whole.length <= keep) return { text: whole, cut: 0 };
  const note = (n) => `\n… ${n.toLocaleString()} characters not kept …\n`;
  const budget = keep - note(whole.length).length;
  if (budget <= 0) return { text: whole.slice(0, keep), cut: whole.length - keep };
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  const cut = whole.length - head - tail;
  return { text: `${whole.slice(0, head)}${note(cut)}${whole.slice(whole.length - tail)}`, cut };
}

/** How a finished run reads in the transcript, in the panel's own words. */
function agentRecord(agent) {
  const pick = {};
  for (const field of ['name', 'sessionId', 'title', 'turnId', 'provider', 'model']) {
    if (typeof agent?.[field] === 'string' && agent[field]) pick[field] = agent[field].slice(0, 200);
  }
  return pick;
}

/** A finished run's one line; the panel writes the same words (D312). */
function runStatus(run) {
  // A house tool (D313) says what it did, having no exit code of its own.
  if (run.note) return run.note;
  if (run.background) return `Running in the background${run.pid ? ` · pid ${run.pid}` : ''}`;
  return `Exit ${run.exitCode ?? 'none'}${logNote(run.log)}`;
}

/** " · 3.4 MB of output · all of it in …/run-logs/x.log" (D389), or nothing. */
export function logNote(log) {
  if (!log?.path) return '';
  const size = sizeWords(log.bytes);
  return ` · ${size ? `${size} of output` : 'over 256 KB of output'} · all of it in ${log.path}`;
}

/** A made picture as the transcript keeps it: where it is, never its bytes. */
function imageRecord(image) {
  // Its size kept too (D417), so a reopened card says it without measuring.
  const keep = ['stored', 'folder', 'path', 'name', 'mediaType', 'bytes', 'width', 'height', 'model', 'edited'];
  return Object.fromEntries(keep.filter((k) => image[k] !== undefined && image[k] !== null).map((k) => [k, image[k]]));
}

/** A pack as the transcript keeps it (D390): where it is and what is in it. */
function packRecord(pack) {
  const keep = ['stored', 'path', 'name', 'kind', 'files', 'bytes', 'skipped'];
  return Object.fromEntries(keep.filter((k) => pack[k] !== undefined && pack[k] !== null).map((k) => [k, pack[k]]));
}

/** Shown files as the transcript keeps them (D392): where each is and what it was, never its bytes. */
function shownRecordOf(shown) {
  // A picture's size (D417), and whether the model asked to see it (D418).
  const keep = ['path', 'real', 'name', 'kind', 'mediaType', 'bytes', 'width', 'height', 'seen', 'at'];
  const files = (Array.isArray(shown?.files) ? shown.files : [])
    .filter((f) => f && typeof f.path === 'string' && f.path)
    .map((f) => Object.fromEntries(keep.filter((k) => f[k] !== undefined && f[k] !== null).map((k) => [k, f[k]])));
  return { ...(typeof shown?.note === 'string' && shown.note ? { note: shown.note } : {}), files };
}

export function runRecord(run, output) {
  const denied = run.state === 'denied';
  // `failed`: it never got as far as an exit code — a window that would not
  // open (D321).
  const bad = denied || run.failed === true || (Number.isInteger(run.exitCode) && run.exitCode !== 0);
  return {
    jobId: run.jobId,
    command: run.command ?? '',
    // What a Rerun needs to ask for the same run again (D318): the shell it
    // ran in, and that it was started to keep running.
    ...(typeof run.shell === 'string' && run.shell ? { shell: run.shell } : {}),
    ...(run.background ? { background: true } : {}),
    // The reasoning this command came from, drawn above its card (turns.js).
    ...(run.thought ? { thought: run.thought } : {}),
    ...(output ? { output } : {}),
    // Only a run that has ended carries a status, which is what tells a
    // reopened transcript a finished command from one still going.
    ...(run.state === 'finished' || denied
      ? { status: denied ? 'Denied.' : runStatus(run), tone: bad ? 'bad' : 'ok' }
      : {}),
    // A subagent call: who answered, and how it ended in words rather than as
    // an exit code it never had (chat/delegate.js).
    ...(run.agent ? { agent: agentRecord(run.agent) } : {}),
    // A picture it made (D378): where it is kept, so a reopened transcript
    // draws it again.
    ...(run.image ? { image: imageRecord(run.image) } : {}),
    // Every one, when it made several (D436).
    ...(Array.isArray(run.madeImages) && run.madeImages.length ? { madeImages: run.madeImages.map(imageRecord) } : {}),
    // Files it made into a download (D390), so a reopened transcript offers it again.
    ...(run.pack ? { pack: packRecord(run.pack) } : {}),
    // Files it showed in the chat (D392), so a reopened transcript shows them again.
    ...(run.shown?.files?.length ? { shown: shownRecordOf(run.shown) } : {}),
    // Where the whole of its output is, past the 256 KB kept here (D389).
    ...(run.log?.path ? { log: { path: run.log.path, parts: run.log.parts ?? 1, bytes: run.log.bytes ?? null } } : {}),
    ...(run.agent && run.state === 'finished'
      ? { status: `Agent: ${run.status ?? (bad ? 'failed' : 'done')}`, tone: bad ? 'bad' : 'ok' }
      : {}),
  };
}

/**
 * Keep one turn's message on disk while the turn runs.
 *
 * Returns `{ note, close }`: `note` takes the turn's own events, and `close`
 * writes the last version and tells the other devices. Both are safe to call
 * when the turn has no conversation behind it — a `curl` or the gateway — in
 * which case nothing is written at all, because there is nowhere to write it.
 */
export function startScribe(ctx, turn, { client = null } = {}) {
  const sessionId = turn.sessionId;
  const messageId = turn.messageId;
  const nothingToDo = !sessionId || !messageId || !ctx.sessions?.writeMessage;
  if (nothingToDo) return { note: () => {}, close: async () => {} };

  let spend = null;
  // The turn's rounds as sent (D463), from its last `done`.
  let sent = null;
  let ending = null;
  let took = null;
  let timer = null;
  let dirty = false;
  let writing = null;

  /** The commands this turn ran, in the order it ran them. */
  const runs = new Map();
  /**
   * Rounds, counted the way the panel counts them: one per command that
   * ended.
   *
   * `turn.rounds` counts only the rounds the loop itself drove — the tool
   * calls a model hands back. An adapter that runs its own tools (Codex does)
   * produces the same boundaries without the loop ever seeing them, and a
   * turn that ran three commands would be written down as having had no
   * rounds at all.
   */
  let boundaries = 0;

  function message() {
    const prose = turn.segments.join('');
    // Whole (D389): reasoning is stored as it was thought, and never sent on.
    const thinking = turn.thoughts.join('');
    // Once a command carries its own reasoning, the reply's is kept apart, so
    // a reread draws each where it was thought. `thinking` stays the whole
    // turn's, which is what a compaction reads.
    const claimed = [...runs.values()].some((r) => r.thought);
    const replyThinking = claimed ? turn.thoughts.slice(turn.thoughtMark ?? 0).join('') : '';
    return {
      id: messageId,
      role: 'assistant',
      content: prose,
      // What actually answered, not what a picker was on: the turn pinned
      // these when it was created ([D188](../../../SUMMARIZE.md#d188)).
      ...(turn.provider ? { provider: turn.provider } : {}),
      ...(turn.model ? { model: turn.model } : {}),
      ...(turn.effort ? { effort: turn.effort } : {}),
      // The model it moved from, when the conversation's fallback answered (D385).
      ...(turn.fallback ? { fallback: turn.fallback } : {}),
      // How many of its rounds wrote a command record themselves (D456).
      ...(turn.madeUp ? { madeUp: turn.madeUp } : {}),
      // The rung asked and the one sent, when the key's model did not take it (D599).
      ...(turn.effortLowered ? { effortLowered: turn.effortLowered } : {}),
      // No time of its own. The store stamps a line with the agent's clock
      // when it first writes it down and holds it still afterwards, so every
      // message in a conversation is timed by one clock and the transcript
      // can be kept in the order it was said ([D242](../../../SUMMARIZE.md#d242)).
      ...(Math.max(turn.rounds ?? 0, boundaries) ? { rounds: Math.max(turn.rounds ?? 0, boundaries) } : {}),
      ...(Number.isFinite(took) ? { took } : {}),
      ...(ending ? { ending } : {}),
      ...(thinking ? { thinking } : {}),
      ...(claimed ? { replyThinking } : {}),
      ...(spend ? { spend } : {}),
      ...(sent ? { sent } : {}),
      ...(runs.size ? { tools: [...runs.values()] } : {}),
      // Steers and answers it took at a round (D478).
      ...(turn.arrived?.length ? { arrived: turn.arrived.map((a) => ({ ...a })) } : {}),
      // A ping's reply (D394): shown, never sent to the model or counted.
      ...(turn.aside ? { aside: turn.aside } : {}),
    };
  }

  async function write({ announce = false } = {}) {
    dirty = false;
    const record = message();
    // A turn that has said nothing and run nothing is not a record of
    // anything yet: writing it would put an empty reply in the conversation
    // for as long as the model takes to produce its first word.
    if (!record.content && !record.tools && !record.thinking) return;
    try {
      const session = ctx.sessions.writeMessage(sessionId, record);
      if (!session) return;
      await ctx.sessions.flush(sessionId);
      if (announce) ctx.live?.announce?.(sessionId, session.at, client);
    } catch (err) {
      // A turn must not die because its file could not be written. The model
      // is still answering and the panel still has the stream; the loss is
      // this version of the record, and the next tick tries again.
      log.warn('turn_not_written', { id: turn.id, sessionId, message: err?.message });
    }
  }

  /** One write at a time, so two ticks cannot interleave on one file. */
  function schedule() {
    dirty = true;
    if (timer || writing) return;
    timer = setTimeout(() => {
      timer = null;
      writing = write().finally(() => {
        writing = null;
        if (dirty) schedule();
      });
    }, WRITE_EVERY_MS);
    timer.unref?.();
  }

  function note(event) {
    switch (event.type) {
      case 'text':
      case 'thinking':
      case 'tool_round':
        schedule();
        break;
      case 'approval_required':
      case 'tool_started':
      case 'tool_finished':
      case 'tool_denied': {
        const run = turn.runs.get(event.jobId);
        if (!run) break;
        // Read from the job at the moment it ends: the registry holds the
        // output, and asking for it here is what puts a command's *result* in
        // the transcript rather than only the fact that it ran. A snapshot
        // has never carried it, which is how picking a turn up used to
        // overwrite a stored run with a blank one.
        const finished = event.type === 'tool_finished' || event.type === 'tool_denied';
        if (finished) boundaries += 1;
        const job = finished ? ctx.jobs?.get?.(event.jobId) : null;
        runs.set(event.jobId, runRecord(run, job ? ctx.jobs.output(job) : (run.output ?? '')));
        schedule();
        break;
      }
      case 'done':
        if (event.spend) spend = event.spend;
        if (Array.isArray(event.sent)) sent = event.sent;
        if (Number.isFinite(event.ms)) took = event.ms;
        schedule();
        break;
      case 'kept':
        // A stopped turn's finished rounds (D537), as `done` carries them.
        if (Array.isArray(event.sent)) sent = event.sent;
        schedule();
        break;
      case 'ended':
        // How it ended, where that changes what the duration means: the panel
        // writes the same field from the same event.
        if (event.state && event.state !== 'done') ending = event.state;
        if (!Number.isFinite(took) && Number.isFinite(event.ms)) took = event.ms;
        break;
      default:
        break;
    }
  }

  async function close() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (writing) await writing.catch(() => {});
    // Always, not only when something changed since the last tick: the last
    // write is the one that carries how long it took, how it ended and what
    // it cost, and it is the one the other devices are told about.
    await write({ announce: true });
  }

  return { note, close };
}
