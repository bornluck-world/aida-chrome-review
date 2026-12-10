import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { createWriter } from '../sessions/writer.js';
import { log } from '../logger.js';
import { headlessBody, runHeadless } from './headless-turn.js';
import { askAgent, attachedAgents, agentOccupied, claim, unclaim, isClaimed, isFree } from './delegate.js';
import { noteText } from './wire.js';

/**
 * Queued agent tasks (D459): a parent hands a task to a subagent and does not
 * wait for it.
 *
 * Two queues, both kept here and saved to `agent-queue.json`:
 *
 *   - **A child's task queue.** `ask_agent` with `queue: true` puts the task
 *     at the end and answers at once. Tasks run first in, first out, one at a
 *     time, whenever the child is free: no turn, no summary, not held, not
 *     claimed. Parents share it. A waiting (ordinary) `ask_agent` into a
 *     child with anything queued joins the end too (`joinBlocking`) and its
 *     parent's turn waits for its go. No limit on how many wait.
 *   - **A parent's queue.** A finished task's answer always goes to the
 *     parent that queued it, and the child is free at once. Answers go to
 *     the parent's running turn at its next round, or, when it is free,
 *     those waiting together as one turn (D478), in arrival order. The person's own messages queued while a
 *     turn runs (`queuePrompt`) go first.
 *
 * A queued task runs with no parent turn reading it: the child's approvals
 * are asked in the child's own conversation, as a scheduled turn's are, and
 * the parent's card says so. A failed or stopped task still answers.
 *
 * **Stop on the parent (D570; was its turn only, D459).** A turn stopped in a
 * conversation stops the tasks it queued that are running — their child turns
 * end, and answer "stopped" — and pauses the conversation's queue when it had
 * any tasks: none of the rest starts, and nothing is sent into it, until the
 * person resumes it, as after a restart. The child's turn ending stops its own
 * queued tasks the same way, so it goes down the tree.
 *
 * **One line per conversation (D475).** A scheduled task's fire waits here
 * too (`queueScheduled`), as a `scheduled` item, instead of in a queue of the
 * scheduler's own: the person's messages first, then fires and answers in the
 * order they arrived, Send now right after the person's messages. The
 * scheduler still runs what it fired (`ctx.scheduler.runEntry`).
 *
 * **Steer, and answers into a running turn (D478).** The person's message
 * can be a steer (`queuePrompt(…, { steer: true })`): the conversation's
 * running turn takes it at its next round (`takeForTurn`), at the end of
 * that round's tool result, and so does every answer waiting for it. A steer
 * no round took is sent as its own turn, as a queued message is. Answers
 * still waiting when the conversation is free go in together, as one turn.
 *
 * **An agent's note (D487).** `tell_parent` in a turn working on a task puts
 * a `note` in the asker's line (`queueNote`), in arrival order with the
 * answers. A running turn takes it at its next round, as a steer. With none
 * running it does not start one: a queued task's note waits while its task
 * waits or runs and goes in with its answer; a waiting call's note goes only
 * into the turn that waited, and is dropped once that turn is over.
 *
 * **Paused by a restart (D475).** Every conversation with anything queued when
 * the agent starts is paused: nothing is sent into it and none of its tasks
 * starts, a task the restart stopped included, until the person resumes it
 * (`resume`). The pause is saved, so it outlasts another restart.
 */

const FILE = 'agent-queue.json';
/** The backstop pump; turns ending, holds and summaries ending wake it sooner. */
export const PUMP_MS = 1_000;
/** Done rows kept on a parent's card while anything else is still pending. */
const DONE_KEPT = 50;

const isQueueId = (id) => typeof id === 'string' && /^q-[0-9a-f-]{36}$/.test(id);

/**
 * What a held message's fit depends on (D591): the conversation as stored
 * (saved at, how many lines) and the model it goes to. A message held under
 * one key is not measured again until the key changes.
 */
const fitKey = (session, provider, model) => `${provider?.name ?? ''}|${model ?? ''}|${session?.at ?? ''}|${session?.messages?.length ?? 0}`;

/** A conversation's newest compaction of its transcript, or null. */
const lastCompaction = (session) => (Array.isArray(session?.compactions) ? session.compactions : []).filter((g) => (g.kind ?? 'transcript') === 'transcript').at(-1) ?? null;

/** "gpt-4o's 128,000-token window". */
const windowOf = (model, window) => `${model ?? 'this model'}'s ${Number.isFinite(window) ? `${window.toLocaleString('en-US')}-token ` : ''}window`;

export function createAgentQueue(ctx, { runTurn, validate, compact = null, home = ctx.config?.home ?? aidaHome(), every = PUMP_MS } = {}) {
  const path = join(home, FILE);
  const writer = createWriter();
  /**
   * Every task, in the order queued. `state`: `waiting`, `running`,
   * `answered` (its answer waits for the parent), `handled` (the parent has
   * had its turn on it). A blocking entry (`blocking: true`) is an ordinary
   * call holding its place; it is never saved.
   */
  let tasks = [];
  /** Per parent, what waits to be sent to it: the person's prompts, then answers. */
  const inbox = new Map();
  /** Per parent, the item being sent now. */
  const sending = new Map();
  /** Per parent, paused until the person resumes it (D475): `{ since, reason }`. */
  const paused = new Map();
  /**
   * Per parent, how its last compaction to fit ended (D591), for the panel's
   * note: `{ at, outcome: 'done' | 'stopped' | 'failed', model, window,
   * covers, parts, of }`. Not saved: it is news, not state.
   */
  const fitted = new Map();
  let timer = null;
  let pumping = false;
  let woken = false;

  load();

  /* ---------- the file ---------- */

  function stored(task) {
    const { control: _c, go: _g, release: _r, progress: _p, ...kept } = task;
    return kept;
  }

  function load() {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      const aside = `${path}.unreadable-${Date.now()}`;
      log.warn('agent_queue_unreadable', { message: err?.message, aside });
      try { renameSync(path, aside); } catch { /* left where it is */ }
      return;
    }
    const raw = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
    // A task that was running when the agent stopped goes back to the front
    // of its child's queue: it never finished, and nobody had its answer. It
    // says the restart stopped it (D475), and waits for Resume.
    const restarted = raw.filter((t) => t?.state === 'running').map((t) => ({ ...t, state: 'waiting', stopped: true }));
    const rest = raw.filter((t) => t?.state !== 'running');
    tasks = [...restarted, ...rest].filter((t) => isQueueId(t?.id) && t.childId && t.parentId && typeof t.task === 'string');
    for (const [parentId, items] of Object.entries(parsed?.inbox ?? {})) {
      if (Array.isArray(items) && items.length) inbox.set(parentId, items.filter((i) => isQueueId(i?.id)));
    }
    for (const [parentId, why] of Object.entries(parsed?.paused ?? {})) {
      if (Number.isFinite(why?.since)) paused.set(parentId, { since: why.since, reason: why.reason ?? 'restart' });
    }
    // Everything still queued waits for the person after a restart (D475).
    const since = Date.now();
    const pending = new Set([
      ...inbox.keys(),
      ...tasks.filter((t) => t.state === 'waiting' || t.state === 'answered').map((t) => t.parentId),
    ]);
    for (const parentId of pending) if (!paused.has(parentId)) paused.set(parentId, { since, reason: 'restart' });
  }

  function save() {
    const kept = tasks.filter((t) => !t.blocking).map(stored);
    const written = writer.write(path, () => `${JSON.stringify({ tasks: kept, inbox: Object.fromEntries(inbox), paused: Object.fromEntries(paused) }, null, 2)}\n`, { mode: 0o600 });
    // Every change is saved: the scheduler hears it, for a chain waiting on agents (D584).
    ctx.scheduler?.queueChanged?.();
    return written;
  }

  /**
   * The agent tasks a scheduled run's turns queued that are not over (D584):
   * waiting, running, or answered and not yet taken in by a turn. Cancelled
   * and handled ones are over.
   */
  function chainPending(chain) {
    if (!chain) return 0;
    return tasks.filter((t) => t.chain === chain && !t.blocking && (t.state === 'waiting' || t.state === 'running' || t.state === 'answered')).length;
  }

  /**
   * Hold a conversation's line as a restart does (D475): what the scheduler
   * puts in it for a run the restart cut (D584) waits for Resume too.
   */
  function holdForRestart(sessionId) {
    if (!sessionId || paused.has(sessionId)) return;
    paused.set(sessionId, { since: Date.now(), reason: 'restart' });
    save();
    announce(sessionId);
  }

  /** The Scheduler tab and Manage redraw too: a fire's copy came or went (D475). */
  function tellScheduler(sessionId) {
    ctx.live?.announceScheduler?.(sessionId);
    ctx.live?.announceActivity?.(sessionId, 'scheduler');
  }

  /** Every device: this conversation's queue changed (its card, its badges). */
  function announce(...ids) {
    for (const id of new Set(ids.filter(Boolean))) ctx.live?.announceActivity?.(id, 'queue');
  }

  /* ---------- free ---------- */

  /** Nothing in it and nothing about to be: the one test both runners use. */
  function free(id) {
    // `isFree` is false while it is compacted too; a compaction's end wakes this (D490).
    return Boolean(ctx.sessions?.get(id)) && isFree(ctx, id) && !isClaimed(ctx, id) && !agentOccupied(ctx, id);
  }

  /* ---------- the child's task queue ---------- */

  const forChild = (childId) => tasks.filter((t) => t.childId === childId && (t.state === 'waiting' || t.state === 'running'));

  /** Whether a child has anything queued or running from its queue. */
  function hasWork(childId) {
    return forChild(childId).length > 0;
  }

  /**
   * Queue a task. `parentTools` are the names the parent's turn was offered,
   * which the child's tools are cut to when it runs, as for a waiting call.
   * Answers its id and its place: 1 is next.
   */
  function queueTask({ parentId, parentTitle = null, childId, task, handover = null, parentTools = [], chain = null }) {
    const entry = {
      id: `q-${randomUUID()}`,
      parentId,
      parentTitle,
      childId,
      task,
      // The handover the parent wrote for it (D525), read when it runs.
      ...(typeof handover === 'string' && handover ? { handover } : {}),
      parentTools: Array.isArray(parentTools) ? parentTools.filter((n) => typeof n === 'string') : [],
      // The scheduled run whose turn queued it (D584): that run's next task waits for it.
      ...(typeof chain === 'string' && chain ? { chain } : {}),
      state: 'waiting',
      queuedAt: Date.now(),
    };
    tasks.push(entry);
    save();
    announce(parentId, childId);
    wake();
    return {
      id: entry.id,
      position: forChild(childId).filter((t) => t.state === 'waiting').length,
      paused: paused.has(parentId),
    };
  }

  /**
   * An ordinary call into a child with a queue (D459): it holds a place at
   * the end, and `go` resolves when that place comes up and the child is
   * free. `done()` gives the place back when the call ends, however it ends;
   * `position` is its place when it joined.
   */
  function joinBlocking({ parentId, childId, task }) {
    let go;
    const ready = new Promise((resolve) => { go = resolve; });
    const entry = { id: `q-${randomUUID()}`, parentId, childId, task, state: 'waiting', queuedAt: Date.now(), blocking: true, go };
    tasks.push(entry);
    announce(parentId, childId);
    wake();
    const position = forChild(childId).filter((t) => t.state === 'waiting').length;
    let ended = false;
    return {
      ready,
      position,
      done() {
        if (ended) return;
        ended = true;
        tasks = tasks.filter((t) => t !== entry);
        announce(parentId, childId);
        wake();
      },
    };
  }

  /** A queued task's run, as a parent turn the call reports to. */
  function turnFor(task) {
    const control = new AbortController();
    task.control = control;
    return {
      id: `n-queue-${task.id}`,
      signal: control.signal,
      get stopped() { return control.signal.aborted; },
      // Nobody reads it: the child's approvals stay in the child (D459).
      subscribers: 0,
      events: new EventEmitter(),
      emit(event) {
        if (event?.type !== 'agent_progress') return;
        const next = { phase: event.phase };
        if (Number.isFinite(event.chars)) next.chars = event.chars;
        if (event.phase === 'approval') next.approval = event.request?.command ?? true;
        if (event.phase === 'tool' && event.state === 'started') next.command = event.command ?? null;
        task.progress = { ...(task.progress ?? {}), ...next };
        if (event.phase !== 'approval') delete task.progress.approval;
        if (event.phase === 'approval' || event.phase === 'started' || event.phase === 'ended') announce(task.parentId);
      },
    };
  }

  function start(task) {
    if (task.blocking) {
      task.state = 'running';
      task.go();
      announce(task.parentId, task.childId);
      return;
    }
    const parentSession = ctx.sessions?.get(task.parentId);
    if (!parentSession) {
      // The asker is gone: nobody to answer, nothing to do.
      tasks = tasks.filter((t) => t !== task);
      save();
      return;
    }
    const found = attachedAgents(ctx, parentSession).find((a) => a.id === task.childId);
    task.state = 'running';
    task.startedAt = Date.now();
    delete task.progress;
    save();
    announce(task.parentId, task.childId);
    if (!found) {
      deliver(task, { status: 'missing', detail: 'It is no longer attached to this conversation.' }, null);
      return;
    }
    const parentTurn = turnFor(task);
    Promise.resolve()
      .then(() => askAgent(ctx, {
        parentTurn,
        parentSession,
        parentTools: task.parentTools ?? [],
        input: { agent: found.name, task: task.task, ...(task.handover ? { handover: task.handover } : {}) },
        runTurn,
        validate,
        compact,
        room: null,
        fromQueue: true,
        taskId: task.id,
      }))
      .then((result) => {
        let payload = {};
        try { payload = JSON.parse(result?.content ?? '{}'); } catch { payload = {}; }
        if (task.cancelled) return;
        // Not started after all: back to its place, tried again when free.
        if (payload.status === 'limit' || payload.status === 'busy') {
          task.state = 'waiting';
          delete task.startedAt;
          delete task.control;
          save();
          announce(task.parentId, task.childId);
          return;
        }
        deliver(task, payload, found);
      })
      .catch((err) => {
        if (!task.cancelled) deliver(task, { status: 'failed', detail: err?.message ?? 'The task did not run.' }, found);
      });
  }

  /** The answer goes to the parent that queued it, always (D459). */
  function deliver(task, payload, found) {
    task.state = 'answered';
    task.answeredAt = Date.now();
    task.status = payload.status ?? 'failed';
    delete task.control;
    delete task.progress;
    const child = ctx.sessions?.get(task.childId);
    // Its notes (D487) move up to just before it, so nothing that came
    // between them (a scheduled fire) sends a note without its answer.
    const all = inbox.get(task.parentId) ?? [];
    const own = all.filter((i) => i.kind === 'note' && i.taskId === task.id);
    const items = [...all.filter((i) => !own.includes(i)), ...own];
    items.push({
      id: `q-${randomUUID()}`,
      kind: 'answer',
      taskId: task.id,
      childId: task.childId,
      agent: found?.name ?? null,
      title: child?.title ?? payload.conversation?.title ?? null,
      task: task.task,
      status: task.status,
      reply: typeof payload.reply === 'string' ? payload.reply : '',
      ...(payload.replyFile ? { replyFile: payload.replyFile } : {}),
      ...(payload.detail ? { detail: payload.detail } : {}),
      at: task.answeredAt,
    });
    inbox.set(task.parentId, items);
    save();
    announce(task.parentId, task.childId);
    wake();
  }

  /* ---------- the parent's queue ---------- */

  /**
   * The person's message, queued while a turn runs: ahead of every answer. A
   * steer (D478) is taken by the running turn at its next round, or sent as
   * its own turn when none comes.
   */
  function queuePrompt(sessionId, text, { steer = false } = {}) {
    const items = inbox.get(sessionId) ?? [];
    const item = { id: `q-${randomUUID()}`, kind: 'prompt', text, at: Date.now(), ...(steer ? { steer: true } : {}) };
    const firstAnswer = items.findIndex((i) => i.kind !== 'prompt');
    if (firstAnswer === -1) items.push(item);
    else items.splice(firstAnswer, 0, item);
    inbox.set(sessionId, items);
    save();
    announce(sessionId);
    wake();
    return item;
  }

  /**
   * An agent's note to the conversation that gave it a task (D487): at the
   * end of the line, with the answers. Named as the asker names the agent.
   * Null when the asker is gone.
   */
  function queueNote(parentId, { text, childId, taskId = null }) {
    const parent = ctx.sessions?.get(parentId);
    if (!parent) return null;
    const found = attachedAgents(ctx, parent).find((a) => a.id === childId);
    const item = {
      id: `q-${randomUUID()}`,
      kind: 'note',
      text,
      childId,
      taskId,
      agent: found?.name ?? null,
      title: ctx.sessions?.get(childId)?.title ?? null,
      at: Date.now(),
    };
    inbox.set(parentId, [...(inbox.get(parentId) ?? []), item]);
    save();
    announce(parentId);
    wake();
    return item;
  }

  /** Whether a note waits for its task (D487): one still waiting or running. */
  const noteWaits = (i) => i.kind === 'note' && Boolean(i.taskId)
    && tasks.some((t) => t.id === i.taskId && (t.state === 'waiting' || t.state === 'running'));

  /**
   * A scheduled task's fire (D475): `entry` is what the scheduler runs, the
   * text as it was at the fire. In arrival order after the person's
   * messages; Send now (`front`) right after them.
   */
  function queueScheduled(entry, { front = false } = {}) {
    const sessionId = entry.sessionId;
    const items = inbox.get(sessionId) ?? [];
    const item = { id: `q-${randomUUID()}`, kind: 'scheduled', entry, at: Date.now() };
    const firstOther = items.findIndex((i) => i.kind !== 'prompt');
    if (front && firstOther !== -1) items.splice(firstOther, 0, item);
    else items.push(item);
    inbox.set(sessionId, items);
    save();
    announce(sessionId);
    wake();
    return item;
  }

  /** Whether a fire of this scheduled task waits here: one copy per task. */
  function hasScheduled(taskId) {
    for (const items of inbox.values()) if (items.some((i) => i.kind === 'scheduled' && i.entry?.taskId === taskId)) return true;
    return false;
  }

  /** A scheduled task removed: its waiting copy goes with it. */
  function dropScheduled(taskId) {
    for (const [sessionId, items] of [...inbox.entries()]) {
      const next = items.filter((i) => !(i.kind === 'scheduled' && i.entry?.taskId === taskId));
      if (next.length === items.length) continue;
      if (next.length) inbox.set(sessionId, next);
      else inbox.delete(sessionId);
      save();
      announce(sessionId);
    }
  }

  /**
   * Take back a queued message of the person's, drop a scheduled fire's
   * copy (the task stays), or an agent's note (D487); whether there was one.
   */
  function removeItem(sessionId, id) {
    const items = inbox.get(sessionId) ?? [];
    const gone = items.find((i) => (i.kind === 'prompt' || i.kind === 'scheduled' || i.kind === 'note') && i.id === id);
    if (!gone) return false;
    const next = items.filter((i) => i !== gone);
    if (next.length) inbox.set(sessionId, next);
    else inbox.delete(sessionId);
    save();
    announce(sessionId);
    if (gone.kind === 'scheduled') tellScheduler(sessionId);
    return true;
  }

  /** Resume a conversation's queue the restart paused (D475); whether it was. */
  function resume(sessionId) {
    if (!paused.delete(sessionId)) return false;
    save();
    announce(sessionId, ...tasks.filter((t) => t.parentId === sessionId).map((t) => t.childId));
    wake();
    return true;
  }

  /**
   * What a running turn in this conversation takes at its next round (D478):
   * the person's steers and the agents' answers, in the line's order, taken
   * out of it, an answer's task handled. Nothing while a restart holds it.
   */
  function takeForTurn(sessionId) {
    if (paused.has(sessionId)) return [];
    const items = inbox.get(sessionId) ?? [];
    // An agent's note too (D487), whether or not its task has answered.
    const taken = items.filter((i) => (i.kind === 'prompt' && i.steer) || i.kind === 'answer' || i.kind === 'note');
    if (!taken.length) return [];
    const rest = items.filter((i) => !taken.includes(i));
    if (rest.length) inbox.set(sessionId, rest);
    else inbox.delete(sessionId);
    for (const item of taken.filter((i) => i.kind === 'answer')) {
      const task = tasks.find((t) => t.id === item.taskId);
      if (task) task.state = 'handled';
    }
    prune(sessionId);
    save();
    announce(sessionId);
    return taken.map((i) => {
      if (i.kind === 'answer') return { kind: 'answer', id: i.id, text: answerText(i), agent: i.agent ?? null, title: i.title ?? null, sessionId: i.childId ?? null, status: i.status ?? null };
      if (i.kind === 'note') return { kind: 'note', id: i.id, text: i.text, agent: i.agent ?? null, title: i.title ?? null, sessionId: i.childId ?? null };
      return { kind: 'steer', id: i.id, text: i.text };
    });
  }

  /** What an answer says to the parent's model, and on its line. */
  function answerText(item) {
    const who = `${item.agent ?? 'An agent'}${item.title ? ` ("${item.title}")` : ''}`;
    const head = `${who} answered the task you queued:\n> ${item.task.split('\n').join('\n> ')}`;
    const ended = item.status === 'done' ? '' : `\n\nIt ended ${item.status}${item.detail ? `: ${item.detail}` : '.'}`;
    const body = item.reply ? `\n\n${item.reply}` : '';
    const file = item.replyFile ? `\n\n[The whole reply is saved at ${item.replyFile}]` : '';
    return `${head}${ended}${body}${file}`;
  }

  function sendNext(parentId) {
    let items = inbox.get(parentId);
    // A waiting call's note (D487) went only into the turn that waited, and
    // that turn is over: the conversation is free.
    const loose = (items ?? []).filter((i) => i.kind === 'note' && !i.taskId);
    if (loose.length) {
      log.info('agent_note_dropped', { sessionId: parentId, notes: loose.length });
      items = items.filter((i) => !loose.includes(i));
      if (items.length) inbox.set(parentId, items);
      else inbox.delete(parentId);
      save();
      announce(parentId);
    }
    // A note whose task still waits or runs waits for its answer (D487).
    const ready = (items ?? []).filter((i) => !noteWaits(i));
    const item = ready[0];
    if (!item) return;
    const session = ctx.sessions?.get(parentId);
    if (!session) {
      inbox.delete(parentId);
      save();
      return;
    }
    // A scheduled fire is the scheduler's to run (D475): its model, its
    // approvals, a command that does not hold the conversation, the summary
    // after. This line only says when.
    if (item.kind === 'scheduled') {
      items.splice(items.indexOf(item), 1);
      if (items.length) inbox.set(parentId, items);
      else inbox.delete(parentId);
      sending.set(parentId, item);
      save();
      announce(parentId);
      const ran = ctx.scheduler?.runEntry
        ? ctx.scheduler.runEntry(item.entry)
        : Promise.reject(new Error('no scheduler'));
      Promise.resolve(ran)
        .catch((err) => log.warn('agent_queue_scheduled_failed', { sessionId: parentId, message: err?.message }))
        .finally(() => {
          sending.delete(parentId);
          save();
          announce(parentId);
          wake();
        });
      return;
    }
    let provider = null;
    try {
      provider = session.provider ? ctx.providers.resolve(session.provider) : null;
    } catch {
      provider = null;
    }
    // No model to answer with: it waits, and the card says why.
    if (!provider) {
      if (!item.blocked) {
        item.blocked = 'This conversation has no model chosen, so nothing was sent.';
        save();
        announce(parentId);
      }
      return;
    }
    const model = session.model ?? provider.model;
    /*
     * Held (D591): its compaction to fit was stopped or failed, and the
     * conversation is still too big for the model. Not compacted again from
     * here — that is the person's to start — only measured, and only when
     * something that could change the answer has: the conversation (a
     * Compact finished, a line removed) or its model. It goes once it fits.
     */
    if (item.unfit) {
      const key = fitKey(session, provider, model);
      if (item.unfit.key === key) return;
      const measured = ctx.fitOf?.(session, provider, model) ?? { fits: true };
      if (!measured.fits) {
        const last = lastCompaction(session);
        // The words it was held with stay until there is something new to
        // say: another model, or another compaction since.
        const same = item.unfit.model === model && item.unfit.window === measured.window && (last?.id ?? null) === (item.unfit.last ?? null);
        const said = same && item.blocked ? item.blocked : stillTooBig(model, measured.window, Number.isInteger(last?.of) ? last : null);
        item.unfit = { ...item.unfit, key, model, window: measured.window };
        if (said !== item.blocked) {
          item.blocked = said;
          save();
          announce(parentId);
        }
        return;
      }
      delete item.unfit;
      log.info('agent_queue_released', { sessionId: parentId, model });
    }
    delete item.blocked;
    // Answers waiting at the front go in together, as one turn (D478), with
    // the agents' notes among them that are ready (D487).
    const fromAgent = (i) => i?.kind === 'answer' || i?.kind === 'note';
    let batch = 1;
    if (fromAgent(item)) while (fromAgent(ready[batch])) batch += 1;
    const group = ready.slice(0, batch);
    const answers = group.filter((i) => i.kind === 'answer');
    const notes = group.filter((i) => i.kind === 'note');
    const who = (i) => ({ agent: i.agent, sessionId: i.childId, title: i.title, taskId: i.taskId, status: i.status });
    const lead = answers[0] ?? notes[0];
    const answer = fromAgent(item)
      ? {
        ...who(lead),
        ...(answers.length > 1 ? { more: answers.slice(1).map(who) } : {}),
        ...(notes.length ? { notes: notes.length } : {}),
        ...(answers.length ? {} : { kind: 'notes' }),
      }
      : null;
    const text = !answer ? item.text
      : group.length === 1 && item.kind === 'answer' ? answerText(item)
        : `${batchHead(answers.length, notes.length)}\n\n${group.map((i) => (i.kind === 'note' ? noteText(i) : answerText(i))).join('\n\n---\n\n')}`;
    const body = headlessBody(session, { provider, model, effort: session.effort ?? null, ask: text });
    const invalid = validate(body);
    if (invalid) {
      item.blocked = `It could not be sent: ${invalid}.`;
      save();
      announce(parentId);
      return;
    }
    const chain = answers.map((a) => tasks.find((t) => t.id === a.taskId)?.chain).find(Boolean) ?? null;
    // Claimed in the same step as the check, as the scheduler does.
    claim(ctx, parentId);
    items = items.filter((i) => !group.includes(i));
    if (items.length) inbox.set(parentId, items);
    else inbox.delete(parentId);
    const now = answers.length > 1 ? { ...item, taskIds: answers.map((i) => i.taskId) } : item;
    // Compacted to fit first (D591): the card and the line under the box say so.
    const measured = ctx.fitOf?.(session, provider, model) ?? { fits: true };
    if (!measured.fits) now.fitting = { model, window: measured.window };
    sending.set(parentId, now);
    save();
    announce(parentId);
    /*
     * Compacted first when it no longer fits its model (D490), as a scheduled
     * prompt is (D467): the panel's Send hands a message here when it needs
     * that, and one queued behind a long turn may need it too. Under the hold
     * just taken, and sent on what is stored after.
     *
     * Not sent when that compaction did not finish (D591): stopped or failed
     * partway, the conversation is still too big for the model, and sending
     * it anyway sent every message to a model that cannot take them. It goes
     * back to the front of the line, held, and the card says why.
     */
    let held = false;
    Promise.resolve(ctx.fitForModel ? ctx.fitForModel(session, provider, model, { held: true, report: true }) : null)
      .catch((err) => {
        log.warn('agent_queue_fit_failed', { sessionId: parentId, message: err?.message });
        return null;
      })
      .then((got) => {
        // A caller's own `fitForModel` may answer the conversation alone.
        const result = got && typeof got === 'object' && 'fits' in got ? got : { session: got ?? session, fits: true, compacted: false };
        const ended = result.compacted || !result.fits
          ? (result.fits ? 'done' : (result.stopped ? 'stopped' : 'failed'))
          : null;
        if (ended) {
          fitted.set(parentId, {
            at: Date.now(),
            outcome: ended,
            model: result.model ?? model,
            window: result.window ?? measured.window ?? null,
            ...(Number.isInteger(result.covers) ? { covers: result.covers } : {}),
            ...(Number.isInteger(result.parts) ? { parts: result.parts } : {}),
            ...(Number.isInteger(result.of) ? { of: result.of } : {}),
            ...(result.compaction ? { compaction: result.compaction } : {}),
          });
          // Said now, before the turn it was for: the panel's note goes above its reply.
          announce(parentId);
        }
        if (!result.fits) {
          held = true;
          hold(parentId, group, provider, model, result);
          return null;
        }
        const fittedSession = result.session;
        return runHeadless({
          // Built again on what is stored now: the store changes the conversation in place.
          body: fittedSession ? headlessBody(fittedSession, { provider, model, effort: fittedSession.effort ?? null, ask: text }) : body,
          provider,
          runTurn,
          answer,
          // Answers to a scheduled run's agents are that run's work: what this
          // turn queues belongs to it too (D584).
          ...(chain ? { onTurn: (t) => { t.chain = chain; } } : {}),
        });
      })
      .catch((err) => log.warn('agent_queue_send_failed', { sessionId: parentId, message: err?.message }))
      .finally(() => {
        unclaim(ctx, parentId);
        sending.delete(parentId);
        delete now.fitting;
        if (answer && !held) {
          for (const sent of answers) {
            const done = tasks.find((t) => t.id === sent.taskId);
            if (done) done.state = 'handled';
          }
          prune(parentId);
        }
        save();
        announce(parentId);
        wake();
      });
  }

  /**
   * Back to the front of the line, unsent (D591), after a compaction to fit
   * that did not finish. The first of what was taken carries the reason and
   * what it is waiting for: the conversation and model as they are now, so
   * it is measured again only once one of them changes.
   */
  function hold(parentId, group, provider, model, result) {
    for (const i of group) delete i.fitting;
    const [first] = group;
    const now = ctx.sessions?.get(parentId) ?? null;
    first.unfit = { key: fitKey(now, provider, model), model: result.model ?? model, window: result.window ?? null, last: lastCompaction(now)?.id ?? null };
    first.blocked = heldText(result, model);
    inbox.set(parentId, [...group, ...(inbox.get(parentId) ?? [])]);
    log.info('agent_queue_held', {
      sessionId: parentId, model, stopped: Boolean(result.stopped), error: result.error ?? null, parts: result.parts ?? 0, of: result.of ?? null,
    });
  }

  /** What a held message's card says (D591): why it was not sent, and what sends it. */
  function heldText(result, model) {
    const what = `compacting to fit ${windowOf(result.model ?? model, result.window)}`;
    const kept = Number.isInteger(result.of) ? ` (${result.parts} of ${result.of} parts kept)` : '';
    const then = 'Press Compact to carry on, or choose a model with a bigger window, and it goes.';
    if (result.stopped) return `Not sent: ${what} was stopped${kept || ' before a part was done'}. ${then}`;
    const why = String(result.detail || result.error || 'it failed').trim().replace(/\.$/, '');
    return `Not sent: ${what} could not finish — ${why}${kept}. ${then}`;
  }

  /** Said once a held message has been measured again and still does not fit (D591). */
  function stillTooBig(model, window, last) {
    const kept = last ? ` (the last compaction kept ${last.parts ?? 0} of ${last.of} parts)` : '';
    return `Not sent: the conversation is still too big for ${windowOf(model, window)}${kept}. Press Compact to carry on, or choose a model with a bigger window, and it goes.`;
  }

  /** What a batch of answers and notes says first (D478, D487). */
  function batchHead(answered, noted) {
    const notes = noted === 1 ? 'a note' : `${noted} notes`;
    if (!answered) return `${noted === 1 ? 'A note' : `${noted} notes`} from agents working on tasks you queued.`;
    const tasksSaid = answered === 1 ? 'An agent answered a task you queued' : `${answered} agents answered tasks you queued`;
    return noted ? `${tasksSaid}, with ${notes} sent while working.` : `${tasksSaid}.`;
  }

  /** Done rows stay on the card while anything else is pending, then go. */
  function prune(parentId) {
    const mine = tasks.filter((t) => t.parentId === parentId && !t.blocking);
    const pending = mine.some((t) => t.state !== 'handled');
    if (!pending) {
      tasks = tasks.filter((t) => !(t.parentId === parentId && t.state === 'handled'));
      return;
    }
    const handled = mine.filter((t) => t.state === 'handled');
    const over = handled.length - DONE_KEPT;
    if (over > 0) {
      const drop = new Set(handled.slice(0, over));
      tasks = tasks.filter((t) => !drop.has(t));
    }
  }

  /**
   * A turn in `parentId` was stopped (D570): its running queued tasks are
   * stopped, and its queue is paused when it had any tasks, so the stopped
   * answers and the rest wait for Resume. Answers what it did.
   */
  function stopFor(parentId, { by = null } = {}) {
    const mine = tasks.filter((t) => t.parentId === parentId && !t.blocking && (t.state === 'running' || t.state === 'waiting'));
    if (!mine.length) return { stopped: 0, paused: false };
    let stopped = 0;
    for (const task of mine) {
      if (task.state !== 'running') continue;
      task.control?.abort();
      stopped += 1;
    }
    if (!paused.has(parentId)) paused.set(parentId, { since: Date.now(), reason: 'stopped' });
    log.info('agent_queue_stopped', { parentId, stopped, waiting: mine.length - stopped, by });
    save();
    announce(parentId, ...mine.map((t) => t.childId));
    return { stopped, paused: true };
  }

  /* ---------- cancel ---------- */

  /**
   * Cancel a parent's task, or all of them with no id. Waiting ones are
   * dropped, a running one is stopped in the child and answers nothing, and
   * an answer not yet sent is taken back. Answers how many.
   */
  function cancel(parentId, taskId = null) {
    let count = 0;
    for (const task of tasks) {
      if (task.parentId !== parentId || task.blocking) continue;
      if (taskId && task.id !== taskId) continue;
      if (task.state === 'handled') continue;
      if (task.state === 'running') {
        task.cancelled = true;
        task.control?.abort();
      }
      task.state = 'cancelled';
      count += 1;
    }
    const ids = new Set(tasks.filter((t) => t.state === 'cancelled').map((t) => t.id));
    // An agent's note goes with its task (D487).
    const items = (inbox.get(parentId) ?? []).filter((i) => !((i.kind === 'answer' || i.kind === 'note') && ids.has(i.taskId)));
    if (items.length) inbox.set(parentId, items);
    else inbox.delete(parentId);
    const touched = tasks.filter((t) => t.state === 'cancelled').map((t) => t.childId);
    tasks = tasks.filter((t) => t.state !== 'cancelled');
    prune(parentId);
    save();
    announce(parentId, ...touched);
    wake();
    return count;
  }

  /* ---------- the pump ---------- */

  /** Start whatever can start. Synchronous: each check and its claim are one step. */
  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      // A paused parent's tasks wait (D475); an ordinary call is never paused.
      const ready = (t) => t.state === 'waiting' && (t.blocking || !paused.has(t.parentId));
      const children = [...new Set(tasks.filter(ready).map((t) => t.childId))];
      for (const childId of children) {
        if (!ctx.sessions?.get(childId)) {
          // Deleted: what waited for it answers that it is gone.
          for (const task of tasks.filter((t) => t.childId === childId && t.state === 'waiting')) {
            if (task.blocking) { task.state = 'running'; task.go(); continue; }
            deliver(task, { status: 'missing', detail: 'That conversation no longer exists.' }, null);
          }
          continue;
        }
        if (tasks.some((t) => t.childId === childId && t.state === 'running')) continue;
        if (!free(childId)) continue;
        const head = tasks.find((t) => t.childId === childId && ready(t));
        if (head) start(head);
      }
      for (const parentId of [...inbox.keys()]) {
        // Hidden or deleted: what waited to be sent into it goes (D475).
        if (!ctx.sessions?.get(parentId)) {
          const had = inbox.get(parentId) ?? [];
          inbox.delete(parentId);
          paused.delete(parentId);
          save();
          announce(parentId);
          if (had.some((i) => i.kind === 'scheduled')) tellScheduler(parentId);
          continue;
        }
        if (paused.has(parentId) || sending.has(parentId) || !free(parentId)) continue;
        sendNext(parentId);
      }
    } finally {
      pumping = false;
    }
  }

  /** Pump soon: after whatever just happened has finished its own step. */
  function wake() {
    if (woken) return;
    woken = true;
    setImmediate(() => {
      woken = false;
      try {
        pump();
      } catch (err) {
        log.error('agent_queue_pump_failed', { message: err?.message });
      }
    });
  }

  /* ---------- what the routes read ---------- */

  /**
   * A parent's card (D459): each task it queued and where it is, the answers
   * waiting for its turn, and the person's queued messages. A waiting call
   * (D577) is a row too, `call: true`, while it waits and while it runs.
   */
  function view(parentId) {
    const session = ctx.sessions?.get(parentId);
    const names = new Map(session ? attachedAgents(ctx, session).map((a) => [a.id, a.name]) : []);
    const rows = tasks.filter((t) => t.parentId === parentId).map((t) => {
      const child = ctx.sessions?.get(t.childId);
      const waiting = t.state === 'waiting'
        ? forChild(t.childId).filter((x) => x.state === 'waiting').indexOf(t) + 1
        : null;
      return {
        id: t.id,
        agent: names.get(t.childId) ?? null,
        childId: t.childId,
        title: child?.title ?? null,
        task: t.task,
        state: t.state,
        ...(t.blocking ? { call: true } : {}),
        ...(waiting ? { position: waiting } : {}),
        ...(t.progress ? { progress: t.progress } : {}),
        ...(t.status ? { status: t.status } : {}),
        ...(t.stopped ? { stopped: true } : {}),
        queuedAt: t.queuedAt,
        ...(t.answeredAt ? { answeredAt: t.answeredAt } : {}),
      };
    });
    const items = inbox.get(parentId) ?? [];
    const now = sending.get(parentId);
    // What waits to be sent into it, in the order it will be (D475), with
    // whether it is held after a compaction to fit, or being fitted (D591).
    const lineOf = (i) => ({
      ...lineBase(i),
      ...(i.unfit ? { held: { model: i.unfit.model ?? null, window: i.unfit.window ?? null } } : {}),
      ...(i.fitting ? { fitting: i.fitting } : {}),
    });
    const lineBase = (i) => {
      if (i.kind === 'prompt') return { id: i.id, kind: 'prompt', text: i.text, at: i.at, ...(i.steer ? { steer: true } : {}) };
      if (i.kind === 'note') {
        return {
          id: i.id, kind: 'note', text: i.text, agent: i.agent ?? null, childId: i.childId ?? null, title: i.title ?? null,
          taskId: i.taskId ?? null, at: i.at, ...(noteWaits(i) ? { waits: true } : {}),
        };
      }
      if (i.kind === 'scheduled') {
        const e = i.entry ?? {};
        return { id: i.id, kind: 'scheduled', taskId: e.taskId ?? null, taskKind: e.kind ?? 'prompt', text: e.text ?? '', how: e.how ?? null, firedAt: e.firedAt ?? i.at, at: i.at };
      }
      return {
        id: i.id, kind: 'answer', taskId: i.taskId, agent: i.agent ?? null, childId: i.childId ?? null,
        title: i.title ?? null, task: i.task ?? '', status: i.status ?? null, at: i.at,
        // Sent together with the answers after it (D478).
        ...(Array.isArray(i.taskIds) ? { taskIds: i.taskIds } : {}),
      };
    };
    // Its scheduled tasks, for the Scheduler tab's `#t` numbers.
    const scheduled = (ctx.scheduler?.list?.(parentId) ?? []).map((t) => ({ id: t.id, createdAt: t.createdAt, description: t.description ?? null }));
    const pause = paused.get(parentId);
    return {
      line: items.map(lineOf),
      tasks: rows,
      prompts: items.filter((i) => i.kind === 'prompt').map((i) => ({ id: i.id, text: i.text, at: i.at })),
      answers: items.filter((i) => i.kind === 'answer').length,
      sending: now ? lineOf(now) : null,
      blocked: items[0]?.blocked ?? null,
      paused: pause ? { since: pause.since, reason: pause.reason } : null,
      // How its last compaction to fit ended (D591), for the note in the chat.
      fitted: fitted.get(parentId) ?? null,
      scheduledTasks: scheduled,
    };
  }

  /** For the lists' badges: how many wait for a child, and for a parent. */
  function counts(id) {
    const queued = forChild(id).filter((t) => t.state === 'waiting' && !t.blocking).length;
    const items = inbox.get(id) ?? [];
    return {
      queued,
      answersWaiting: items.filter((i) => i.kind === 'answer').length,
      promptsQueued: items.filter((i) => i.kind === 'prompt').length,
      scheduledQueued: items.filter((i) => i.kind === 'scheduled').length,
      notesWaiting: items.filter((i) => i.kind === 'note').length,
    };
  }

  return {
    queueTask,
    joinBlocking,
    hasWork,
    queuePrompt,
    queueNote,
    takeForTurn,
    removeItem,
    // The name it had before scheduled fires shared the line.
    removePrompt: removeItem,
    queueScheduled,
    hasScheduled,
    dropScheduled,
    chainPending,
    holdForRestart,
    resume,
    isPaused: (id) => paused.has(id),
    stopFor,
    cancel,
    view,
    counts,
    wake,
    pump,
    answerText,
    start() {
      if (timer || !every) return;
      timer = setInterval(() => {
        try { pump(); } catch (err) { log.error('agent_queue_pump_failed', { message: err?.message }); }
      }, every);
      timer.unref?.();
      wake();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    flush() {
      return writer.flush(path);
    },
  };
}
