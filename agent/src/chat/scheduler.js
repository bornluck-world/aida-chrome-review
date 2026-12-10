import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { log } from '../logger.js';
import { createWriter } from '../sessions/writer.js';
import { claim, unclaim } from './delegate.js';
import { headlessBody, runHeadless } from './headless-turn.js';
import { parseCron, matches, nextAfter, CronError } from './cron.js';
import { STATE } from '../shell/jobs.js';
import { sessionWorkdir, ensureWorkdir } from '../sessions/workdir.js';
import { startCommandLine } from './rerun.js';
import { wantsCompact } from './auto-compact.js';
import { accountSwitchedOff, switchedOffText } from '../subs/index.js';

/**
 * Tasks: a prompt and a time, sent into a conversation when the time comes.
 *
 * A task belongs to the conversation it was added in and sends nowhere else.
 * When it fires, its prompt goes in as an ordinary user message — answered by
 * the conversation's own model, effort, instruction, skills, tools, memory
 * and working directory, exactly as if the user had typed it then. The agent
 * sends it, not a panel, so a task fires with every panel closed.
 *
 * Five rules, each one a thing that otherwise goes wrong quietly:
 *
 *   - **A time is fired at most once.** `firedFor` holds the `at` it fired
 *     for; only a different `at` arms the task again.
 *   - **Late is missed, never sent late.** A tick fires what came due since
 *     the tick before, and only within `graceSeconds`. A time that passed
 *     while the agent was off, or the machine asleep, is simply not sent: a
 *     message about "today" arriving tomorrow is worse than none. A time
 *     already past when it is saved is kept and, for the same reason, never
 *     sent.
 *   - **One at a time per conversation.** Firing puts a copy of the prompt in
 *     the conversation's one line (D475, `ctx.agentQueue`), shared with the
 *     person's queued messages and its agents' answers, and an entry runs
 *     only when the conversation is free — no turn running or paused, not
 *     compacting, not held by a subagent call. Conversations run side by
 *     side. A copy waiting when the agent restarts is held, with the rest of
 *     that line, until the person resumes it.
 *   - **What fired is what is sent.** The queue holds the prompt as it was at
 *     the fire, so an edit made while the entry waits changes the next fire,
 *     not this one.
 *   - **A failure is written down, not thrown.** It lands on the task as
 *     `lastError`, which the panel shows in red on the task's chip.
 *
 * Two kinds of time and two kinds of text (D289):
 *
 *   - **`when: "at"`** fires once, at `at`. **`when: "every"`** fires on each
 *     minute its `cron` line names, in the machine's local time
 *     (`cron.js`), at second 0, under the same window and grace — an
 *     occurrence that passed while the agent was off is missed, and the next
 *     one fires as usual. An occurrence that comes while the task's last one
 *     is still waiting is skipped, not queued behind it.
 *   - **`enabled: false`** stops a task firing on its time (D291) — Send now
 *     still sends it. Turned back on, it fires from then on; what passed
 *     while it was off is missed, the same rule as the agent being off.
 *   - **`provider` / `model`** (D363): a prompt or ping task may name the
 *     model it is sent with. Null follows the conversation's own, as every
 *     task did before; a chosen one is used for this task's sends only and
 *     never changes the conversation's binding. One that is gone fails the
 *     send. Not the model's to set: a task `schedule_task` adds follows the
 *     conversation's model.
 *   - **`effort` / `cacheTtl`** (D375): the rung and the cache length that go
 *     with a chosen model, as an Agents row has them. Null is the model's
 *     own default rung and the 5-minute cache; with the conversation's model
 *     the conversation's own apply, so a task keeps neither. Choosing another
 *     model starts both over.
 *   - **`kind: "prompt"`** is sent into the conversation as a user message.
 *     **`kind: "ping"`** (D366, Prompt only before it) sends its text and
 *     nothing else — no instruction, history, memory, skills, tools, agents
 *     or working directory; an empty one sends `ping`. The question and the
 *     reply are still written into the conversation, so the result can be
 *     read there. A task stored with `bare: true` reads as a ping.
 *     **`kind: "command"`** is run by the chosen shell, with no model, in the
 *     background, or in a window the user can see when its `showWindow` is
 *     ticked (D595), with no approval asked (the task is the
 *     person's; execution off still refuses it). One the model switched on
 *     (`armedBy`, D479) runs only if the shell mode for the model still lets
 *     that command run unattended at the fire. What it prints is copied
 *     back and written into the conversation as the person's own line, with
 *     a card that ends on the exit code (D321), so a command waits for the
 *     conversation to be free, as a prompt does, but does not hold it.
 *
 * **`compactAfter`** (D619), prompt tasks only: once the run is over the
 * conversation is compacted, however full its window, and only then does
 * the chain go on — run, then compact, then `then`. After its agents'
 * answers are in when the turn queued any (D584). Not after a failed or
 * stopped turn; a compaction that fails, or finds nothing to compact, still
 * lets the chain go on.
 *
 * Chains (D567): any task may name one task to run after it, `then`, and
 * that task is set to `when: "next"`. When a run of the first ends — its
 * turn answered or failed, its command exited — the next is fired, as a time
 * would fire it, into the same line. Not after a Stop, a time missed or a
 * next task switched off. A chain never holds the same task twice: one next
 * per task, one task before each, and no loop (`checkThen`).
 *
 * The first task's work includes its agents' (D584): the agent tasks its
 * turn queued (`ask_agent` with `queue: true`, tagged with the run, as is
 * whatever their answer turns queue) are each answered, failed or cancelled,
 * and their answers taken in, before the next fires. A run the agent's
 * restart cut counts as failed: its next is queued, held for Resume.
 *
 * Only a prompt is part of the chat (D394). A ping's question and reply, and
 * a command's line, are written with `aside: 'ping' | 'command'`: shown in the
 * conversation, but never sent to its model, summarised by a compaction or
 * counted as its messages — the person's Reply puts one in the draft when
 * they want it used. A prompt is a turn like a typed one, and fills the
 * window like one: once it passes `AUTO_COMPACT_AT` the conversation is
 * compacted here, panel or not.
 */

const FILE = 'scheduler.json';
/**
 * The longest prompt a task may hold: the ceiling `/chat` puts on a whole
 * conversation (`MAX_CHARS` in routes/chat.js), so a task can never hold a
 * question the turn it starts would refuse for its size alone.
 */
export const PROMPT_LIMIT = 4_000_000;
const TICK_MS = 1_000;
/** Runs a task keeps note of at once (D584): more than one only while earlier ones wait for their agents. */
const RUNS_KEPT = 20;
const isRunId = (id) => typeof id === 'string' && /^r-[0-9a-f-]{36}$/.test(id);

/**
 * A task's runs not yet over for its chain (D584): `{ id, waiting }`, `id`
 * the tag its turn gives the agent tasks it queues, `waiting` once its own
 * turn has ended and those agents have not. Kept on disk, so a restart can
 * tell a run it cut.
 */
function runsOf(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((r) => isRunId(r?.id)).map((r) => ({
    id: r.id,
    waiting: r.waiting === true,
    // The compaction a Compact after run still owes once its agents are done (D619).
    ...(r.compact && typeof r.compact === 'object' ? { compact: compactWithOf(r.compact) } : {}),
  })).slice(-RUNS_KEPT);
}
/** A compaction's model as kept: the task's own `{ provider, model }`, or `{}` for the conversation's. */
function compactWithOf(value) {
  return typeof value?.provider === 'string' ? { provider: value.provider, model: typeof value.model === 'string' ? value.model : null } : {};
}
/** How long a scheduled command's window has to fail to open before the queue moves on. */
export const WINDOW_GRACE_MS = 1_500;
/** A task's description: a label for the person, never sent anywhere (D291). */
export const DESCRIPTION_LIMIT = 200;

/** The limits, with `config.scheduler` able to move each. */
export function schedulerLimits(config) {
  const set = config?.scheduler ?? {};
  const whole = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
  return {
    maxPerConversation: whole(set.maxPerConversation, 20),
    maxTasks: whole(set.maxTasks, 200),
    graceSeconds: whole(set.graceSeconds, 60),
  };
}

/** A refusal the routes turn into a status and a body. */
export class SchedulerError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** `t-`, the time in base 36, and four random characters: a conversation id's shape. */
export function newTaskId(now = Date.now, random = Math.random) {
  const salt = Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0');
  return `t-${now().toString(36)}-${salt}`;
}

export function isTaskId(id) {
  return typeof id === 'string' && /^t-[a-z0-9]{1,12}-[a-z0-9]{1,8}$/.test(id);
}

export const KINDS = ['prompt', 'ping', 'command'];
/** What an empty ping sends. */
export const PING_TEXT = 'ping';
/**
 * `next` (D567): no time of its own; it runs when the task before it in its
 * chain ends, done or failed.
 */
export const WHENS = ['at', 'every', 'next'];

/**
 * Who added a task, when it was not a person: `{ by: 'model', turnId }` for
 * one the conversation's model added with `schedule_task` (D313). Null for
 * every task added in the panel, and for one read from an older file.
 */
function createdByOf(value) {
  if (!value || typeof value !== 'object' || value.by !== 'model') return null;
  return { by: 'model', turnId: typeof value.turnId === 'string' ? value.turnId.slice(0, 80) : null };
}

/**
 * Who switched a command task on, when it was the model (D479): `{ by:
 * 'model', origin }`, `origin` the shell origin its `run_shell` has (`hosted`,
 * or `local` for a model on this machine). Null when the person switched it on
 * — their tick is the yes — and for every task that is not an armed command.
 */
function armedByOf(value) {
  if (!value || typeof value !== 'object' || value.by !== 'model') return null;
  return { by: 'model', origin: value.origin === 'local' ? 'local' : 'hosted' };
}

/** A task as stored: these fields and no others. */
function stored(task) {
  return {
    id: task.id,
    sessionId: task.sessionId,
    kind: task.kind,
    text: task.text,
    shell: task.kind === 'command' ? (task.shell ?? null) : null,
    // A command runs in the background unless this is ticked (D595).
    showWindow: task.kind === 'command' && task.showWindow === true,
    // A prompt compacts its conversation once its run is over (D619).
    compactAfter: task.kind === 'prompt' && task.compactAfter === true,
    // A command runs no model, so it has neither.
    provider: task.kind !== 'command' ? (task.provider ?? null) : null,
    model: task.kind !== 'command' && task.provider ? (task.model ?? null) : null,
    effort: task.kind !== 'command' && task.provider ? (task.effort ?? null) : null,
    // Null is the hour, the default (D604); five minutes is kept as `'5m'`.
    cacheTtl: task.kind !== 'command' && task.provider && task.cacheTtl === '5m' ? '5m' : null,
    when: task.when,
    at: task.when === 'at' ? task.at : null,
    cron: task.when === 'every' ? task.cron : null,
    // The task that runs when this one ends (D567).
    then: isTaskId(task.then) ? task.then : null,
    enabled: task.enabled !== false,
    description: typeof task.description === 'string' ? task.description : '',
    createdBy: createdByOf(task.createdBy),
    armedBy: task.kind === 'command' && task.enabled !== false ? armedByOf(task.armedBy) : null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    firedFor: task.firedFor ?? null,
    lastFiredAt: task.lastFiredAt ?? null,
    lastError: task.lastError ?? null,
    // Runs whose chain has not gone on yet (D584).
    runs: runsOf(task.runs),
  };
}

/**
 * A task read from disk, or null when it is not one. A task saved before
 * D289 has `prompt` and `at` and nothing else: it reads as a prompt at a time.
 * A prompt saved with `bare: true` (D363) is what a ping is now (D366).
 */
function readTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isTaskId(raw.id) || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  const named = KINDS.includes(raw.kind) ? raw.kind : 'prompt';
  const kind = named === 'prompt' && raw.bare === true ? 'ping' : named;
  const text = typeof raw.text === 'string' ? raw.text : raw.prompt;
  if (typeof text !== 'string' || !text.trim()) return null;
  const when = WHENS.includes(raw.when) ? raw.when : 'at';
  if (when === 'at' && !Number.isFinite(raw.at)) return null;
  if (when === 'every') {
    try {
      parseCron(raw.cron);
    } catch {
      return null;
    }
  }
  if (!Number.isFinite(raw.createdAt)) return null;
  const stamp = (v) => (Number.isFinite(v) ? v : null);
  return {
    ...stored({ ...raw, kind, text, when }),
    updatedAt: stamp(raw.updatedAt) ?? raw.createdAt,
    firedFor: stamp(raw.firedFor),
    lastFiredAt: stamp(raw.lastFiredAt),
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
  };
}

/**
 * The scheduler for one agent.
 *
 * `runTurn` and `validate` are `runChatTurn` and the chat route's body check,
 * passed in for the reason `askAgent` takes them: they live in
 * `routes/chat.js`. `now` and `every` are there so a test can step a fake
 * clock one tick at a time; `every: null` starts no loop at all, and the test
 * calls `tick()` itself.
 */
export function createScheduler(ctx, { runTurn, validate, compact = null, home = ctx.config?.home ?? aidaHome(), now = Date.now, every = TICK_MS } = {}) {
  const path = join(home, FILE);
  const writer = createWriter();
  /** Every task, by id. */
  const tasks = new Map();
  /**
   * The entry running in each conversation, at most one. What waits is in the
   * conversation's one line (D475), `ctx.agentQueue`, with the person's queued
   * messages and its agents' answers; that line says when, this runs it.
   */
  const running = new Map();
  /**
   * The previous tick: a task fires when its `at` falls after this and at or
   * before now. Starting it at creation is what makes anything due while the
   * agent was off fall outside the first window, and so be missed.
   */
  let previousTick = now();
  let timer = null;
  /** Runs read from disk, which a restart cut or left waiting (D584). */
  const cutRuns = new Set();

  load();

  function load() {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') log.warn('scheduler_unreadable', { message: err?.message });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      // Set aside rather than thrown, the session store's rule — and moved
      // rather than skipped, because the next save would otherwise write over
      // the only copy of whatever was in it.
      const aside = `${path}.unreadable-${now()}`;
      log.warn('scheduler_unreadable', { message: err?.message, aside });
      try {
        renameSync(path, aside);
      } catch (moveErr) {
        log.warn('scheduler_not_set_aside', { message: moveErr?.message });
      }
      return;
    }
    for (const raw of Array.isArray(parsed?.tasks) ? parsed.tasks : []) {
      const task = readTask(raw);
      if (task) tasks.set(task.id, task);
      else log.warn('scheduler_task_skipped', { id: typeof raw?.id === 'string' ? raw.id.slice(0, 40) : null });
    }
    tidyChains();
    // Runs the agent was in the middle of when it stopped (D584), told apart
    // from the ones this agent starts before its first tick.
    for (const task of tasks.values()) for (const run of task.runs ?? []) cutRuns.add(run.id);
  }

  /**
   * Chains as read from disk, held to `checkThen`'s rules (D567): a link to a
   * task that is gone, in another conversation, not a next task, already
   * after another, or back into its own chain is dropped, and logged.
   */
  function tidyChains() {
    const taken = new Set();
    for (const task of tasks.values()) {
      if (!task.then) continue;
      const next = tasks.get(task.then);
      if (!next || next.sessionId !== task.sessionId || next.when !== 'next' || next.id === task.id || taken.has(next.id)) {
        log.warn('scheduler_then_dropped', { id: task.id });
        task.then = null;
      } else {
        taken.add(next.id);
      }
    }
    for (const task of tasks.values()) {
      const seen = new Set([task.id]);
      for (let at = task; at?.then; at = tasks.get(at.then)) {
        if (seen.has(at.then)) {
          log.warn('scheduler_then_dropped', { id: at.id });
          at.then = null;
          break;
        }
        seen.add(at.then);
      }
    }
  }

  /** Written whole, atomically, at 0600: a prompt is the user's own words. */
  function save() {
    return writer.write(path, () => `${JSON.stringify({ tasks: [...tasks.values()].map(stored) }, null, 2)}\n`, { mode: 0o600 });
  }

  // The room hears it to redraw the conversation's own tab; everyone hears
  // `activity`, because Manage lists every conversation's tasks.
  function announce(sessionId) {
    ctx.live?.announceScheduler?.(sessionId);
    ctx.live?.announceActivity?.(sessionId, 'scheduler');
  }

  const waitingFor = (task) => Boolean(ctx.agentQueue?.hasScheduled?.(task.id));
  const runningFor = (task) => running.get(task.sessionId)?.taskId === task.id;

  /** Parsed cron lines, by line: a tick reads every `every` task's. */
  const specs = new Map();
  function specOf(line) {
    let spec = specs.get(line);
    if (!spec) {
      spec = parseCron(line);
      specs.set(line, spec);
    }
    return spec;
  }

  /** When it fires next, or null: an `at` not yet fired and ahead, or the cron line's next minute; never while it is off, nor a next task's. */
  function nextFire(task, t = now()) {
    if (task.enabled === false || task.when === 'next') return null;
    if (task.when === 'every') return nextAfter(specOf(task.cron), t);
    return task.firedFor !== task.at && task.at > t ? task.at : null;
  }

  /**
   * A task as the routes answer with it: stored fields, its live state, and
   * when it fires next. `approval` is always null since a scheduled command
   * stopped asking (D321); kept so a panel from before reads the same shape.
   */
  function view(task) {
    const entry = runningFor(task) ? running.get(task.sessionId) : null;
    return {
      ...stored(task),
      // The task it runs after (D567), or null.
      after: parentOf(task.id)?.id ?? null,
      // The agents the task before it still waits for, or null (D584).
      afterAgents: agentsBefore(task),
      state: entry ? 'running' : (waitingFor(task) ? 'queued' : null),
      next: nextFire(task),
      approval: entry?.approval ?? null,
    };
  }

  /**
   * Fire a task: copy its prompt into the queue, and record that it fired.
   *
   * `lastFiredAt` is the moment of firing, which is what the chip shows. If
   * the conversation is busy the message itself goes out later — the queue
   * is the answer to that, not the timestamp. A task already waiting is not
   * queued twice: one waiting entry per task.
   */
  function fire(task, how, dueAt = task.at) {
    const t = now();
    if (how === 'scheduled' && waitingFor(task)) {
      // Its last fire has not run yet: this one is skipped rather than queued
      // behind it, and only marked as seen so it is not tried again.
      task.firedFor = dueAt;
      log.info('scheduler_skipped', { id: task.id, sessionId: task.sessionId });
      save();
      return;
    }
    if (!waitingFor(task)) {
      // The kind and model as they were at the fire, like the text.
      const entry = {
        taskId: task.id, sessionId: task.sessionId, kind: task.kind, text: task.text, shell: task.shell ?? null,
        showWindow: stored(task).showWindow,
        compactAfter: stored(task).compactAfter,
        provider: task.provider ?? null, model: task.model ?? null,
        effort: task.effort ?? null, cacheTtl: task.cacheTtl ?? null, how, firedAt: t,
        // Switched on by the model (D479): checked against the shell mode for
        // it when it runs. Send now is the person's own yes.
        armedBy: how === 'now' ? null : (stored(task).armedBy ?? null),
      };
      // Into the conversation's one line (D475). Send now goes right after the
      // person's own queued messages: it was asked for by somebody watching.
      if (ctx.agentQueue?.queueScheduled) ctx.agentQueue.queueScheduled(entry, { front: how === 'now' });
      else log.warn('scheduler_no_queue', { id: task.id, sessionId: task.sessionId });
    }
    task.lastFiredAt = t;
    task.lastError = null;
    if (how === 'scheduled') task.firedFor = dueAt;
    log.info('scheduler_fired', { id: task.id, sessionId: task.sessionId, how });
    save();
    announce(task.sessionId);
  }

  /** The task whose `then` is this one, or null (D567). */
  function parentOf(id) {
    for (const t of tasks.values()) if (t.then === id) return t;
    return null;
  }

  /** The task that runs after this one, if it is still a next task, switched on, in a conversation that is there. */
  function nextOf(id) {
    const parent = tasks.get(id);
    const next = parent?.then ? tasks.get(parent.then) : null;
    if (!next || next.when !== 'next' || next.enabled === false) return null;
    if (!ctx.sessions?.get(next.sessionId)) return null;
    return next;
  }

  /**
   * A run of task `id` is over for its chain (D567): its next task, if it
   * has one that is still a next task and switched on, fires now. Done or
   * failed alike; the caller leaves out a Stop.
   */
  function fireThen(id) {
    const next = nextOf(id);
    if (!next) return;
    log.info('scheduler_then', { id, next: next.id, sessionId: next.sessionId });
    fire(next, 'after');
  }

  /** Note a run on its task, or mark it waiting (D584). */
  function noteRun(task, id, waiting, compact = undefined) {
    const run = task.runs?.find((r) => r.id === id);
    if (run) {
      run.waiting = waiting;
      if (compact) run.compact = compact;
    } else task.runs = [...(task.runs ?? []), { id, waiting, ...(compact ? { compact } : {}) }].slice(-RUNS_KEPT);
    save();
  }

  /** A run is over for its chain (D584): its note goes. */
  function endRun(task, run) {
    if (!task?.runs?.some((r) => r.id === run)) return;
    task.runs = task.runs.filter((r) => r.id !== run);
    save();
  }

  /** The agent tasks a run's turns queued that are not over yet: waiting, running, or answered and not yet taken in (D584). */
  const pendingFor = (run) => ctx.agentQueue?.chainPending?.(run) ?? 0;

  /** How many agents the task before this one waits for, or null when it waits for none (D584). */
  function agentsBefore(task) {
    const parent = task.when === 'next' ? parentOf(task.id) : null;
    const waiting = (parent?.runs ?? []).filter((r) => r.waiting);
    if (!waiting.length) return null;
    return waiting.reduce((n, r) => n + pendingFor(r.id), 0) || null;
  }

  /**
   * The run's own turn or command is over and was not stopped (D584): its
   * next task fires once every agent task its turns queued has answered,
   * failed or been cancelled, and those answers have been taken in — the
   * first task's work done. Until then the run waits, saved, and the queue
   * says when (`queueChanged`).
   */
  function settle(entry) {
    const task = tasks.get(entry.taskId);
    const pending = entry.run ? pendingFor(entry.run) : 0;
    if (pending && task) {
      // A next task chosen while it ran is waited for too, and a Compact
      // after waits for the answers with it (D619).
      noteRun(task, entry.run, true, entry.compactRun ?? undefined);
      log.info('scheduler_then_waits', { id: task.id, agents: pending });
      announce(task.sessionId);
      return;
    }
    endRun(task, entry.run);
    if (entry.compactRun && compact) {
      // Run, then compact, then the next task (D619).
      compactRun(entry.taskId, entry.sessionId, entry.compactRun).finally(() => fireThen(entry.taskId));
      return;
    }
    fireThen(entry.taskId);
  }

  /**
   * When the run is over: a prompt's turn at once, a command's when its
   * process exits. Stopped by the person — the turn's Stop, a command
   * killed — the chain ends there.
   */
  function afterRun(entry) {
    const cut = () => endRun(tasks.get(entry.taskId), entry.run);
    if (entry.exit) {
      entry.exit.then((snap) => (snap?.killed && !snap?.timedOut ? cut() : settle(entry)), () => settle(entry));
    } else if (entry.stopped) {
      cut();
    } else {
      settle(entry);
    }
  }

  /** What each waiting run last said it waits for, so a change redraws the tab. */
  const lastPending = new Map();
  let checking = false;

  /**
   * The agent queue changed (D584): a run waiting for its agents whose
   * agents are all over fires its next task; one still waiting redraws the
   * Scheduler tab when the count changed. Soon, not inside the queue's step.
   */
  function queueChanged() {
    if (checking) return;
    checking = true;
    setImmediate(() => {
      checking = false;
      for (const task of [...tasks.values()]) {
        for (const run of (task.runs ?? []).filter((r) => r.waiting)) {
          const pending = pendingFor(run.id);
          if (pending) {
            if (lastPending.get(run.id) !== pending) {
              lastPending.set(run.id, pending);
              announce(task.sessionId);
            }
            continue;
          }
          lastPending.delete(run.id);
          log.info('scheduler_then_agents_done', { id: task.id });
          endRun(task, run.id);
          // Its answers are in: a Compact after now, then the next (D619).
          if (run.compact && compact) compactRun(task.id, task.sessionId, run.compact).finally(() => fireThen(task.id));
          else fireThen(task.id);
          announce(task.sessionId);
        }
      }
    });
  }

  let recovered = false;

  /**
   * Once, on the first tick (D584): runs the last agent was in the middle
   * of when it stopped. A run whose turn or command was cut by the restart
   * counts as failed, and so does one whose agents are gone: its next task
   * fires into a line paused for the restart, so it waits for Resume as
   * everything queued then does (D475). A run still waiting for agents that
   * are queued goes on waiting.
   */
  function recover() {
    if (recovered) return;
    recovered = true;
    if (!cutRuns.size) return;
    for (const task of [...tasks.values()]) {
      for (const run of (task.runs ?? []).filter((r) => cutRuns.has(r.id))) {
        if (run.waiting && pendingFor(run.id)) continue;
        log.info('scheduler_run_cut', { id: task.id, waiting: run.waiting });
        endRun(task, run.id);
        if (!nextOf(task.id)) continue;
        ctx.agentQueue?.holdForRestart?.(task.sessionId);
        fireThen(task.id);
      }
    }
  }

  /** Write down why a fire failed, on the task if it is still there. */
  function failed(entry, message) {
    const task = tasks.get(entry.taskId);
    log.warn('scheduler_send_failed', { id: entry.taskId, sessionId: entry.sessionId, message });
    if (!task) return;
    task.lastError = message;
    save();
  }

  /**
   * Send one entry into its conversation, to the end of the turn.
   *
   * Through the panel-less runner `ask_agent` uses, with the prompt as it is
   * and `scheduled` naming the task on the stored question — kept on the
   * record so a message can be traced to the task that sent it, and drawn no
   * differently from a typed one.
   */
  async function runPrompt(entry) {
    const session = ctx.sessions?.get(entry.sessionId);
    if (!session) return failed(entry, 'The conversation is gone.');
    // The task's own model (D363), else the conversation's. Nothing is
    // answered on a guess (D188): a conversation with no model of its own is
    // not handed to whichever one happens to be the default.
    const chosen = Boolean(entry.provider);
    const providerName = chosen ? entry.provider : session.provider;
    if (!providerName) return failed(entry, 'This conversation has no model chosen, so nothing was sent.');
    let provider;
    try {
      provider = ctx.providers.resolve(providerName);
    } catch (err) {
      return failed(entry, `Its model is not available: ${err?.message ?? providerName}`);
    }
    // Switched off on its card (D550): the task fails as a send, and says why.
    if (accountSwitchedOff(provider.name, ctx.config?.home ? { home: ctx.config.home } : {})) {
      return failed(entry, `Nothing was sent. ${switchedOffText(provider.name)}`);
    }
    const model = (chosen ? entry.model : session.model) ?? provider.model;
    // A chosen model that is no longer offered fails the send rather than
    // falling back to another: the person chose this one.
    const offered = (provider.models ?? []).map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
    if (chosen && entry.model && offered.length && !offered.includes(entry.model)) {
      return failed(entry, `The task's model is not available: ${provider.name} no longer offers ${entry.model}.`);
    }
    // Compacted first when it no longer fits its model (D467), under the hold
    // `runEntry` took for it (D490), which would otherwise refuse it.
    const fitted = entry.kind === 'ping' ? session : ((await ctx.fitForModel?.(session, provider, model, { held: true })) ?? session);
    const body = headlessBody(fitted, {
      provider,
      model,
      // The conversation's rung goes with the conversation's model only; a
      // chosen model has the task's own (D375), else its default.
      effort: chosen ? (entry.effort ?? null) : (session.effort ?? null),
      ask: entry.text,
      bare: entry.kind === 'ping',
    });
    const invalid = validate(body);
    if (invalid) return failed(entry, `It could not be sent: ${invalid}.`);

    let turn = null;
    let usage = null;
    // Stopped is over the moment it is stopped (D308): `stop` marks the turn
    // finished at once, but the loop lets go only when the model next yields or
    // a running command ends — which can be minutes. Waiting for that kept the
    // task reading Running and the conversation held, so the person who
    // pressed Stop could not send, and the next task could not start.
    let stoppedNow;
    const stopped = new Promise((resolve) => { stoppedNow = resolve; });
    const going = runHeadless({
      body,
      provider,
      runTurn,
      scheduled: entry.taskId,
      // A ping is aside (D394): its lines are shown, not part of the chat.
      ...(entry.kind === 'ping' ? { aside: 'ping' } : {}),
      bare: entry.kind === 'ping',
      // Likewise the cache length: the task's with its own model.
      ...(chosen ? { cacheTtl: entry.cacheTtl ?? null } : {}),
      onTurn: (t) => {
        turn = t;
        // The agent tasks it queues belong to this run (D584).
        t.chain = entry.run;
        t.events.once('end', (snap) => {
          if (snap?.state !== ctx.turns.STATE.STOPPED) return;
          // Stopped: its chain goes no further (D567).
          entry.stopped = true;
          stoppedNow();
        });
        // The last round's usage, which is what says how full the window is.
        t.events.on('event', (event) => { if (event?.type === 'done' && event.usage) usage = event.usage; });
      },
    });
    // Still unwinding after a stop: whatever it ends with is not this entry's.
    going.catch(() => {});
    try {
      await Promise.race([going, stopped]);
    } catch (err) {
      return failed(entry, err?.message ?? 'The turn did not run.');
    }
    if (!turn) return failed(entry, 'The turn did not start.');
    const snap = ctx.turns.snapshot(turn);
    if (snap.state === 'failed') {
      return failed(entry, snap.error?.message ?? String(snap.error?.code ?? 'The turn failed.'));
    }
    // A prompt that filled the window past the panel's line is compacted once
    // the conversation is let go (D394), with the model that answered when it
    // was the task's own, else the conversation's.
    // Ticked to compact after (D619): however full, once the run is over,
    // before its next task — `settle` starts it, after any agents' answers.
    const compactWith = chosen ? { provider: provider.name, model } : {};
    if (entry.kind === 'prompt' && snap.state === 'done' && entry.compactAfter === true) {
      entry.compactRun = compactWith;
    } else if (entry.kind === 'prompt' && snap.state === 'done' && wantsCompact(usage, provider, model)) {
      entry.compactWith = compactWith;
    }
    return undefined;
  }

  /**
   * Run a command: the chosen shell, with what it prints copied back and
   * written into the conversation as the person's own line (D321).
   *
   * **In the background** unless the task's Show window is ticked (D595): no
   * window, no time limit, and Stop on its card ends it. Ticked, it opens in a
   * window of its own (PowerShell on Windows, Terminal on macOS), as D289 had
   * every command task do, and the window is the person's to close.
   *
   * **No approval.** The task is the person's, set up by them, so it runs as
   * a command they started themselves, as Rerun does: approve and allowlist
   * modes do not ask again, and the job is decided `by: 'task'` so the audit
   * says so. Execution switched off still refuses it. A command task the
   * model added is saved switched off (D313), so switching it on is the yes.
   *
   * **Switched on by the model** (`armedBy`, D479): the model's yes stands
   * only as far as its own `run_shell` would. It runs as the model's command
   * (`origin` hosted, or local for a model on this machine) and only if the
   * shell mode for that origin lets it run unattended now — auto, or an
   * allowlist match. Anything else is not run, with no window and no ask: no
   * one is there to answer, and the person's tick in the Scheduler tab makes
   * it theirs.
   *
   * The line is "Scheduled task ran a command" with a card — the output as it
   * comes, then the exit code — written when the command starts and when it
   * ends, and read by the model on the next turn as something the user did.
   * The queue moves on once the window is open; the line is finished by the
   * command, not by the task.
   */
  async function runCommand(entry) {
    const session = ctx.sessions?.get(entry.sessionId);
    if (!session) return failed(entry, 'The conversation is gone.');
    if (!ctx.jobs) return failed(entry, 'Commands cannot run on this agent.');
    const cwd = sessionWorkdir(ctx.config, session.id);
    try {
      ensureWorkdir(cwd);
    } catch (err) {
      return failed(entry, `Its working directory could not be made: ${err.message}`);
    }
    const armed = entry.armedBy?.by === 'model' ? entry.armedBy : null;
    if (armed) {
      const verdict = ctx.policy?.decide?.(entry.text, armed.origin) ?? null;
      if (verdict?.decision !== 'allow') {
        return failed(entry, verdict?.decision === 'deny'
          ? 'Not run: running commands is turned off in the shell settings.'
          : `Not run: the model switched it on, and the shell mode for its commands (${verdict?.mode ?? 'unknown'}) would ask before running it. Turn it on yourself in the Scheduler tab to run it.`);
      }
    }
    const job = ctx.jobs.create({
      command: entry.text,
      shell: entry.shell ?? null,
      origin: armed ? armed.origin : 'local',
      cwd,
      scriptDirectory: cwd,
      scriptName: 'scheduled',
      // In a window only when the task says so (D595); otherwise hidden,
      // whatever the PowerShell window setting for the model's commands is.
      visibleTerminal: entry.showWindow === true,
      visiblePowerShell: false,
      // No time limit, as in a window: Stop on its card ends it.
      untimed: true,
    });
    if (job.state === STATE.DENIED) {
      return failed(entry, job.reason === 'execution_disabled'
        ? 'Not run: running commands is turned off in the shell settings.'
        : `Not run: ${job.reason}.`);
    }
    // The task was the yes. `decide` starts the job and audits who said so.
    // The model's never is: checked above, and asked again by `create`.
    if (job.state === STATE.AWAITING_APPROVAL && armed) {
      ctx.jobs.decide(job.id, { approved: false, by: 'task' });
      return failed(entry, 'Not run: the shell mode for the model\'s commands would ask before running it. Turn it on yourself in the Scheduler tab to run it.');
    }
    if (job.state === STATE.AWAITING_APPROVAL) ctx.jobs.decide(job.id, { approved: true, by: 'task' });
    else if (job.state === STATE.RUNNING) ctx.jobs.start(job);
    if (job.state === STATE.FAILED) return failed(entry, `Not run: ${job.error}.`);

    startCommandLine(ctx, {
      sessionId: entry.sessionId,
      job,
      command: entry.text,
      shell: entry.shell ?? null,
      // Aside (D394): shown, never sent to the model unless the person replies.
      mark: { scheduled: entry.taskId, aside: 'command' },
    });

    // A window that could not open says so at once; one that opened is the
    // command's from here, and its line is finished when the command ends.
    // Its end, for the task that runs after it (D567).
    entry.exit = ctx.jobs.awaitCommandExit(job);
    const opened = await Promise.race([
      entry.exit,
      new Promise((resolve) => { setTimeout(resolve, WINDOW_GRACE_MS, null).unref?.(); }),
    ]);
    if (opened?.error) return failed(entry, `It could not run: ${opened.error}.`);
    return undefined;
  }

  const run = (entry) => (entry.kind === 'command' ? runCommand(entry) : runPrompt(entry));

  /**
   * Compact a conversation a prompt filled (D394). Logged, never thrown:
   * the prompt was answered either way, and a conversation compacted by a
   * panel meanwhile has nothing to compact.
   */
  function compactAfter(entry) {
    Promise.resolve(compact(entry.sessionId, entry.compactWith))
      .then((done) => {
        if (done?.ok) log.info('scheduler_compacted', { id: entry.taskId, sessionId: entry.sessionId, covers: done.replaced });
        else if (done?.error !== 'nothing_to_compact') log.warn('scheduler_compact_failed', { id: entry.taskId, sessionId: entry.sessionId, error: done?.error ?? null });
      })
      .catch((err) => log.warn('scheduler_compact_failed', { id: entry.taskId, sessionId: entry.sessionId, message: err?.message }))
      .finally(() => ctx.agentQueue?.wake?.());
  }

  /**
   * A Compact after (D619): the conversation compacted, however full, once a
   * prompt task's run is over. Resolves when it has ended, compacted or not,
   * never rejects: a failure is noted on the task and the chain goes on.
   */
  function compactRun(taskId, sessionId, compactWith) {
    // Called in the same step as the let-go, so the summary's lock is taken
    // before the next entry, or anyone, can start a turn here.
    let started;
    try {
      started = Promise.resolve(compact(sessionId, compactWithOf(compactWith)));
    } catch (err) {
      started = Promise.reject(err);
    }
    return started
      .then((done) => {
        if (done?.ok) log.info('scheduler_compacted_after', { id: taskId, sessionId, covers: done.replaced });
        else if (done?.error === 'nothing_to_compact') log.info('scheduler_compact_after_nothing', { id: taskId, sessionId });
        else {
          log.warn('scheduler_compact_after_failed', { id: taskId, sessionId, error: done?.error ?? null });
          noteCompactFailed(taskId, done?.detail ?? done?.error ?? null);
        }
      })
      .catch((err) => {
        log.warn('scheduler_compact_after_failed', { id: taskId, sessionId, message: err?.message });
        noteCompactFailed(taskId, err?.message ?? null);
      })
      .finally(() => ctx.agentQueue?.wake?.());
  }

  function noteCompactFailed(taskId, why) {
    const task = tasks.get(taskId);
    if (!task) return;
    task.lastError = `It ran, but compacting after it failed${why ? `: ${why}` : ''}.`;
    save();
    announce(task.sessionId);
  }

  /**
   * Run one fire the conversation's line handed over (D475): the line has
   * checked the conversation is free, and this claims it in the same step,
   * so nothing can start in it between. A prompt holds it to the end of its
   * turn; a command's line is written at once and does not hold it (D321).
   * Resolves when it has finished, its summary started (D394); never rejects.
   */
  function runEntry(entry) {
    const { sessionId } = entry;
    // Its tag, for the agent tasks its turn queues (D584). Noted on a task
    // with a next one, saved, so a restart in the middle can tell.
    entry.run = `r-${randomUUID()}`;
    const task = tasks.get(entry.taskId);
    if (task?.then) noteRun(task, entry.run, false);
    const holds = entry.kind !== 'command';
    if (holds) claim(ctx, sessionId);
    running.set(sessionId, entry);
    announce(sessionId);
    return Promise.resolve()
      .then(() => run(entry))
      .catch((err) => failed(entry, err?.message ?? 'The turn did not run.'))
      .finally(() => {
        if (holds) unclaim(ctx, sessionId);
        // Compacted in the same step as the let-go, so the summary's lock is
        // taken before the next entry, or anyone, can start a turn here.
        if (entry.compactWith && compact) compactAfter(entry);
        running.delete(sessionId);
        announce(sessionId);
        afterRun(entry);
      });
  }

  /**
   * One tick: fire what came due since the last one, then start whatever can
   * start. Tasks due on the same tick queue in order of `at`, then of when
   * they were added.
   */
  function tick() {
    recover();
    const t = now();
    const { graceSeconds } = schedulerLimits(ctx.config);
    // The minute this tick is in, at second 0: what an `every` line names.
    const minute = Math.floor(t / 60_000) * 60_000;
    const due = [];
    for (const task of tasks.values()) {
      // Off: its time passes unfired, and stays passed once it is back on.
      if (task.enabled === false) continue;
      // A next task has no time: the task before it fires it (D567).
      if (task.when === 'next') continue;
      const dueAt = task.when === 'every' ? minute : task.at;
      if (task.firedFor === dueAt || !(previousTick < dueAt && dueAt <= t)) continue;
      if (task.when === 'every') {
        let spec;
        try {
          spec = specOf(task.cron);
        } catch {
          continue;
        }
        if (!matches(spec, dueAt)) continue;
      }
      due.push({ task, dueAt });
    }
    due.sort((a, b) => (a.dueAt - b.dueAt) || (a.task.createdAt - b.task.createdAt));
    previousTick = t;
    for (const { task, dueAt } of due) {
      // Late past the grace: missed, and nothing on the task changes.
      if (t - dueAt > graceSeconds * 1_000) {
        log.info('scheduler_missed', { id: task.id, late: t - dueAt });
        continue;
      }
      if (!ctx.sessions?.get(task.sessionId)) continue;
      fire(task, 'scheduled', dueAt);
    }
    // What fired waits in the conversation's line (D475), which sends it.
  }

  /* ---------- what the routes call ---------- */

  function find(id) {
    const task = isTaskId(id) ? tasks.get(id) : null;
    if (!task) throw new SchedulerError('task_not_found', 'No such task.', 404);
    return task;
  }

  function checkText(text, kind = 'prompt') {
    if (kind === 'ping' && (text === undefined || text === null || (typeof text === 'string' && !text.trim()))) return PING_TEXT;
    const what = kind === 'command' ? 'command' : 'prompt';
    if (typeof text !== 'string' || !text.trim()) throw new SchedulerError(`empty_${what}`, `The ${what} is empty.`);
    if (text.length > PROMPT_LIMIT) {
      throw new SchedulerError(`${what}_too_long`, `The ${what} is longer than ${PROMPT_LIMIT.toLocaleString('en-US')} characters.`);
    }
    return text;
  }

  function checkShowWindow(showWindow) {
    if (typeof showWindow !== 'boolean') throw new SchedulerError('invalid_show_window', 'showWindow must be true or false.');
    return showWindow;
  }

  function checkCompactAfter(compactAfter) {
    if (typeof compactAfter !== 'boolean') throw new SchedulerError('invalid_compact_after', 'compactAfter must be true or false.');
    return compactAfter;
  }

  function checkEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new SchedulerError('invalid_enabled', 'enabled must be true or false.');
    return enabled;
  }

  function checkDescription(description) {
    if (typeof description !== 'string') throw new SchedulerError('invalid_description', 'The description must be text.');
    if (description.length > DESCRIPTION_LIMIT) {
      throw new SchedulerError('description_too_long', `The description is longer than ${DESCRIPTION_LIMIT} characters.`);
    }
    return description;
  }

  /**
   * A task's model: `provider` null for the conversation's own, or a provider
   * that is registered, with a model or null for its default (D363).
   */
  function checkModel(provider, model) {
    if (provider === null || provider === undefined || provider === '') {
      if (model !== null && model !== undefined && model !== '') {
        throw new SchedulerError('invalid_model', 'A model needs its provider.');
      }
      return { provider: null, model: null };
    }
    if (typeof provider !== 'string' || provider.length > 200) throw new SchedulerError('invalid_model', 'The provider must be a name.');
    try {
      ctx.providers.resolve(provider);
    } catch {
      throw new SchedulerError('unknown_provider', `No provider named "${provider}".`);
    }
    if (model === null || model === undefined || model === '') return { provider, model: null };
    if (typeof model !== 'string' || model.length > 200) throw new SchedulerError('invalid_model', 'The model must be a name.');
    return { provider, model };
  }

  /**
   * The rung and cache length a chosen model is sent with (D375): a rung's
   * name or null for the model's default, and `5m`, or null for the hour
   * (the default since D604).
   * With the conversation's model, neither.
   */
  function checkTuning(provider, effort, cacheTtl) {
    if (effort !== null && effort !== undefined && effort !== '') {
      if (typeof effort !== 'string' || effort.length > 40) throw new SchedulerError('invalid_effort', 'The effort must be a rung, or null.');
      if (!provider) throw new SchedulerError('invalid_effort', 'An effort needs a model chosen for the task.');
    }
    if (cacheTtl !== null && cacheTtl !== undefined && cacheTtl !== '' && cacheTtl !== '5m' && cacheTtl !== '1h') {
      throw new SchedulerError('invalid_cache', 'The cache length must be "5m", "1h" or null.');
    }
    return {
      effort: provider && effort ? effort : null,
      cacheTtl: provider && cacheTtl === '5m' ? '5m' : null,
    };
  }

  function checkKind(kind) {
    if (!KINDS.includes(kind)) throw new SchedulerError('invalid_kind', 'A task is a prompt, a ping or a command.');
    return kind;
  }

  /** A shell this machine has, or null for its default. Only a command has one. */
  function checkShell(shell) {
    if (shell === null || shell === undefined || shell === '') return null;
    if (typeof shell !== 'string' || !ctx.shells?.found?.[shell]) {
      const have = (ctx.shells?.ids ?? []).join(', ') || 'none';
      throw new SchedulerError('unknown_shell', `That shell is not on this machine. Shells here: ${have}.`);
    }
    return shell;
  }

  function checkCron(cron) {
    try {
      return parseCron(cron).line;
    } catch (err) {
      if (err instanceof CronError) throw new SchedulerError('invalid_cron', err.message);
      throw err;
    }
  }

  /** `when` and its time: an `at` in the future, a cron line that parses, or none for a next task. */
  function checkWhen(when, { at, cron }) {
    if (!WHENS.includes(when)) throw new SchedulerError('invalid_when', 'A task runs at a time, every so often, or next after another.');
    if (when === 'next') return { when, at: null, cron: null };
    return when === 'at' ? { when, at: checkAt(at), cron: null } : { when, at: null, cron: checkCron(cron) };
  }

  /**
   * What runs when `task` ends (D567): null for nothing, or a task of the
   * same conversation set to next, not already after another, and not
   * already in this chain — one chain never holds a task twice.
   */
  function checkThen(task, then) {
    if (then === null || then === undefined || then === '') return null;
    const next = isTaskId(then) ? tasks.get(then) : null;
    if (!next || next.sessionId !== task.sessionId) throw new SchedulerError('then_not_found', 'No such task in this conversation.');
    if (next.id === task.id) throw new SchedulerError('then_loop', 'A task cannot run after itself.');
    if (next.when !== 'next') throw new SchedulerError('then_not_next', 'Only a task set to Next can run after another.');
    const before = parentOf(next.id);
    if (before && before.id !== task.id) throw new SchedulerError('then_taken', 'That task already runs after another task.');
    // Down the chain from it: reaching this task means it is already in it.
    const seen = new Set();
    for (let at = next; at?.then && !seen.has(at.id); at = tasks.get(at.then)) {
      seen.add(at.id);
      if (at.then === task.id) throw new SchedulerError('then_loop', 'That task is already in this chain.');
    }
    return next.id;
  }

  /**
   * A time to the second. A past one is kept, not refused: refusing it meant a
   * prompt could not be saved once its time had gone by while it was typed —
   * and a draft starts a minute ahead. It never fires, because a tick fires
   * only what came due since the tick before; a later time arms it.
   */
  function checkAt(at) {
    if (!Number.isFinite(at)) throw new SchedulerError('invalid_time', 'The time must be a moment in milliseconds.');
    return Math.floor(at / 1_000) * 1_000;
  }

  function checkConversation(sessionId) {
    if (typeof sessionId !== 'string' || !ctx.sessions?.get(sessionId)) {
      throw new SchedulerError('unknown_conversation', 'No such conversation.', 404);
    }
  }

  function checkRoom(sessionId) {
    const { maxPerConversation, maxTasks } = schedulerLimits(ctx.config);
    const here = [...tasks.values()].filter((t) => t.sessionId === sessionId).length;
    if (here >= maxPerConversation) {
      throw new SchedulerError('limit_reached', `At most ${maxPerConversation} tasks per conversation.`, 409);
    }
    if (tasks.size >= maxTasks) throw new SchedulerError('limit_reached', `At most ${maxTasks} tasks in all.`, 409);
  }

  function created(sessionId, fields) {
    const t = now();
    const task = { id: newTaskId(now), sessionId, ...fields, createdAt: t, updatedAt: t, firedFor: null, lastFiredAt: null, lastError: null };
    while (tasks.has(task.id)) task.id = newTaskId(now);
    tasks.set(task.id, task);
    save();
    announce(sessionId);
    return view(task);
  }

  return {
    tick,

    /** A conversation's tasks, in the order they were added. */
    list(sessionId) {
      return [...tasks.values()]
        .filter((t) => t.sessionId === sessionId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(view);
    },

    /** Every task of every conversation still listed, oldest first: what Manage shows. */
    listAll() {
      return [...tasks.values()]
        .filter((t) => ctx.sessions?.get(t.sessionId))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(view);
    },

    /**
     * Add a task. `kind` (prompt, the default, ping or command), `text` — or
     * `prompt`, the name before D289 — `shell` and `showWindow` (D595) for a
     * command, and `when` (at,
     * the default, or every) with `at` or `cron`. `createdBy` and `armedBy`
     * are the agent's own to set (D313, D479): the route never passes them.
     */
    add({ sessionId, kind = 'prompt', text, prompt, shell = null, showWindow = false, compactAfter = false, provider = null, model = null, effort = null, cacheTtl = null, when = 'at', at, cron, enabled = true, description = '', createdBy = null, armedBy = null, after = null } = {}) {
      checkConversation(sessionId);
      // The task it runs after (D567): this conversation's, with no next yet.
      const before = after === null || after === undefined || after === '' ? null : (isTaskId(after) ? tasks.get(after) : null);
      if (after && (!before || before.sessionId !== sessionId)) throw new SchedulerError('after_not_found', 'No such task to run after in this conversation.');
      if (before && when !== 'next') throw new SchedulerError('then_not_next', 'Only a task set to Next can run after another.');
      if (before?.then) throw new SchedulerError('after_taken', 'That task already has a task that runs after it.');
      checkKind(kind);
      const words = checkText(text ?? prompt, kind);
      const timing = checkWhen(when, { at, cron });
      const picked = kind === 'command' ? checkShell(shell) : null;
      const shown = checkShowWindow(showWindow ?? false) && kind === 'command';
      const compacts = checkCompactAfter(compactAfter ?? false) && kind === 'prompt';
      const chosen = kind !== 'command' ? checkModel(provider, model) : { provider: null, model: null };
      const tuning = checkTuning(chosen.provider, effort, cacheTtl);
      const on = checkEnabled(enabled);
      const label = checkDescription(description);
      checkRoom(sessionId);
      const made = created(sessionId, { kind, text: words, shell: picked, showWindow: shown, compactAfter: compacts, ...chosen, ...tuning, ...timing, enabled: on, description: label, createdBy: createdByOf(createdBy), armedBy: armedByOf(armedBy) });
      if (!before) return made;
      before.then = made.id;
      before.updatedAt = now();
      save();
      announce(sessionId);
      return view(tasks.get(made.id));
    },

    /**
     * Change any of it: the kind, the text, the shell, when it runs. A later
     * time, or a different line, arms the task again, because `firedFor` no
     * longer matches — including a task that fired.
     *
     * Who changed it (D479): `by: 'model'` from the model's `update_task`,
     * which says who has switched it on (`armedBy`). Anyone else is the
     * person: switching a command on, or changing what it runs, makes it
     * theirs.
     */
    update(id, patch = {}, { by = 'user', armedBy = null } = {}) {
      const task = find(id);
      const has = (k) => Object.hasOwn(patch ?? {}, k);
      const keys = ['kind', 'text', 'prompt', 'shell', 'showWindow', 'compactAfter', 'provider', 'model', 'effort', 'cacheTtl', 'when', 'at', 'cron', 'enabled', 'description', 'then'];
      if (!keys.some(has)) throw new SchedulerError('nothing_to_change', `Send any of ${keys.join(', ')}.`);
      const kind = has('kind') ? checkKind(patch.kind) : task.kind;
      const text = has('text') || has('prompt') ? checkText(has('text') ? patch.text : patch.prompt, kind) : task.text;
      const shell = kind === 'command' ? (has('shell') ? checkShell(patch.shell) : (task.shell ?? null)) : null;
      const showWindow = (has('showWindow') ? checkShowWindow(patch.showWindow) : task.showWindow === true) && kind === 'command';
      const compactAfter = (has('compactAfter') ? checkCompactAfter(patch.compactAfter) : task.compactAfter === true) && kind === 'prompt';
      const when = has('when') ? patch.when : task.when;
      const timing = has('when') || has('at') || has('cron')
        ? checkWhen(when, { at: has('at') ? patch.at : task.at, cron: has('cron') ? patch.cron : task.cron })
        : { when: task.when, at: task.at, cron: task.cron };
      const enabled = has('enabled') ? checkEnabled(patch.enabled) : task.enabled !== false;
      const description = has('description') ? checkDescription(patch.description) : (task.description ?? '');
      const then = has('then') ? checkThen(task, patch.then) : (task.then ?? null);
      // Another provider without a model is that provider's default.
      const chosen = kind === 'command'
        ? { provider: null, model: null }
        : has('provider') || has('model')
          ? checkModel(has('provider') ? patch.provider : task.provider, has('model') ? patch.model : (has('provider') ? null : task.model))
          : { provider: task.provider ?? null, model: task.model ?? null };
      // Another model starts its rung and cache length over, unless they are
      // sent with it (D375).
      const sameModel = chosen.provider === (task.provider ?? null) && chosen.model === (task.model ?? null);
      const tuning = checkTuning(
        chosen.provider,
        has('effort') ? patch.effort : (sameModel ? task.effort : null),
        has('cacheTtl') ? patch.cacheTtl : (sameModel ? task.cacheTtl : null),
      );
      Object.assign(task, { kind, text, shell, showWindow, compactAfter, ...chosen, ...tuning, ...timing, enabled, description, then });
      // No longer a next task: the one before it lets it go (D567).
      if (task.when !== 'next') {
        const before = parentOf(task.id);
        if (before) before.then = null;
      }
      if (by === 'model') task.armedBy = armedByOf(armedBy);
      else if ((has('enabled') && patch.enabled === true) || has('text') || has('prompt') || has('shell') || has('kind')) task.armedBy = null;
      task.armedBy = stored(task).armedBy;
      task.updatedAt = now();
      save();
      announce(task.sessionId);
      return view(task);
    },

    /**
     * Duplicate: a new task in the same conversation, the same in every field
     * but one — it is off, as an added task is, so a duplicate never fires
     * twice on the original's time before it has been edited.
     */
    copy(id) {
      const task = find(id);
      checkConversation(task.sessionId);
      checkRoom(task.sessionId);
      const { kind, text, shell, when, at, cron } = task;
      return created(task.sessionId, {
        kind, text, shell, showWindow: task.showWindow === true, compactAfter: task.compactAfter === true, provider: task.provider ?? null, model: task.model ?? null,
        effort: task.effort ?? null, cacheTtl: task.cacheTtl ?? null,
        when, at, cron, enabled: false, description: task.description ?? '',
      });
    },

    /**
     * Send it now. The scheduled time is left as it is and still fires. A
     * task already waiting is not queued again: the button reads Queued.
     */
    sendNow(id) {
      const task = find(id);
      checkConversation(task.sessionId);
      if (!waitingFor(task)) fire(task, 'now');
      return view(task);
    },

    /** Remove it, and anything of it still waiting. An entry already running finishes. */
    remove(id) {
      const task = find(id);
      // The task before it runs nothing next now (D567); the one after it
      // has nothing before it, and runs only with Send now.
      const before = parentOf(task.id);
      if (before) before.then = null;
      tasks.delete(task.id);
      ctx.agentQueue?.dropScheduled?.(task.id);
      save();
      announce(task.sessionId);
      return { removed: true, id: task.id };
    },

    /** Run one fire the conversation's line handed over (D475). */
    runEntry,

    /** The agent queue changed: runs waiting for their agents may go on (D584). */
    queueChanged,

    limits() {
      return schedulerLimits(ctx.config);
    },

    /** The shells a command task can pick, and which one it gets when none is picked. */
    shells() {
      const found = ctx.shells?.found ?? {};
      return {
        options: (ctx.shells?.ids ?? []).map((id) => ({ id, label: found[id]?.label ?? id })),
        defaultId: ctx.shells?.defaultId ?? null,
      };
    },

    start() {
      if (timer || !every) return;
      timer = setInterval(() => {
        try {
          tick();
        } catch (err) {
          log.error('scheduler_tick_failed', { message: err?.message });
        }
      }, every);
      // Never what keeps the agent running.
      timer.unref?.();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    /** Resolves once the file holds everything changed so far. */
    flush() {
      return writer.flush(path);
    },
  };
}
