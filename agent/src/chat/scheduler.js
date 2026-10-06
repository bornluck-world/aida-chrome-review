import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { log } from '../logger.js';
import { createWriter } from '../sessions/writer.js';
import { isFree, isClaimed, claim, unclaim } from './delegate.js';
import { headlessBody, runHeadless } from './headless-turn.js';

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
 *     message about "today" arriving tomorrow is worse than none.
 *   - **One at a time per conversation.** Firing puts a copy of the prompt in
 *     the conversation's queue, and an entry runs only when the conversation
 *     is free — no turn running or paused, not compacting, not held by a
 *     subagent call. Conversations run side by side.
 *   - **What fired is what is sent.** The queue holds the prompt as it was at
 *     the fire, so an edit made while the entry waits changes the next fire,
 *     not this one.
 *   - **A failure is written down, not thrown.** It lands on the task as
 *     `lastError`, which the panel shows in red on the task's chip.
 */

const FILE = 'scheduler.json';
/**
 * The longest prompt a task may hold: the ceiling `/chat` puts on a whole
 * conversation (`MAX_CHARS` in routes/chat.js), so a task can never hold a
 * question the turn it starts would refuse for its size alone.
 */
export const PROMPT_LIMIT = 4_000_000;
const TICK_MS = 1_000;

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

/** A task as stored: these fields and no others. */
function stored(task) {
  return {
    id: task.id,
    sessionId: task.sessionId,
    prompt: task.prompt,
    at: task.at,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    firedFor: task.firedFor ?? null,
    lastFiredAt: task.lastFiredAt ?? null,
    lastError: task.lastError ?? null,
  };
}

/** A task read from disk, or null when it is not one. */
function readTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isTaskId(raw.id) || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return null;
  if (!Number.isFinite(raw.at) || !Number.isFinite(raw.createdAt)) return null;
  const stamp = (v) => (Number.isFinite(v) ? v : null);
  return {
    ...stored(raw),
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
export function createScheduler(ctx, { runTurn, validate, home = ctx.config?.home ?? aidaHome(), now = Date.now, every = TICK_MS } = {}) {
  const path = join(home, FILE);
  const writer = createWriter();
  /** Every task, by id. */
  const tasks = new Map();
  /** Entries waiting to run, per conversation, in the order they will run. */
  const queues = new Map();
  /** The entry running in each conversation, at most one. */
  const running = new Map();
  /**
   * The previous tick: a task fires when its `at` falls after this and at or
   * before now. Starting it at creation is what makes anything due while the
   * agent was off fall outside the first window, and so be missed.
   */
  let previousTick = now();
  let timer = null;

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
  }

  /** Written whole, atomically, at 0600: a prompt is the user's own words. */
  function save() {
    return writer.write(path, () => `${JSON.stringify({ tasks: [...tasks.values()].map(stored) }, null, 2)}\n`, { mode: 0o600 });
  }

  function announce(sessionId) {
    ctx.live?.announceScheduler?.(sessionId);
  }

  const waitingFor = (task) => (queues.get(task.sessionId) ?? []).some((e) => e.taskId === task.id);
  const runningFor = (task) => running.get(task.sessionId)?.taskId === task.id;

  /** A task as the routes answer with it: stored fields and its live state. */
  function view(task) {
    return { ...stored(task), state: runningFor(task) ? 'running' : (waitingFor(task) ? 'queued' : null) };
  }

  /**
   * Fire a task: copy its prompt into the queue, and record that it fired.
   *
   * `lastFiredAt` is the moment of firing, which is what the chip shows. If
   * the conversation is busy the message itself goes out later — the queue
   * is the answer to that, not the timestamp. A task already waiting is not
   * queued twice: one waiting entry per task.
   */
  function fire(task, how) {
    const t = now();
    if (!waitingFor(task)) {
      const entry = { taskId: task.id, sessionId: task.sessionId, prompt: task.prompt, how, firedAt: t };
      const queue = queues.get(task.sessionId) ?? [];
      // Send now goes to the front: it was asked for by somebody watching.
      if (how === 'now') queue.unshift(entry);
      else queue.push(entry);
      queues.set(task.sessionId, queue);
    }
    task.lastFiredAt = t;
    task.lastError = null;
    if (how === 'scheduled') task.firedFor = task.at;
    log.info('scheduler_fired', { id: task.id, sessionId: task.sessionId, how });
    save();
    announce(task.sessionId);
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
  async function run(entry) {
    const session = ctx.sessions?.get(entry.sessionId);
    if (!session) return failed(entry, 'The conversation is gone.');
    // Nothing is answered on a guess (D188): a conversation with no model of
    // its own is not handed to whichever one happens to be the default.
    if (!session.provider) return failed(entry, 'This conversation has no model chosen, so nothing was sent.');
    let provider;
    try {
      provider = ctx.providers.resolve(session.provider);
    } catch (err) {
      return failed(entry, `Its model is not available: ${err?.message ?? session.provider}`);
    }
    const body = headlessBody(session, {
      provider,
      model: session.model ?? provider.model,
      effort: session.effort ?? null,
      ask: entry.prompt,
    });
    const invalid = validate(body);
    if (invalid) return failed(entry, `It could not be sent: ${invalid}.`);

    let turn = null;
    try {
      await runHeadless({ body, provider, runTurn, scheduled: entry.taskId, onTurn: (t) => { turn = t; } });
    } catch (err) {
      return failed(entry, err?.message ?? 'The turn did not run.');
    }
    if (!turn) return failed(entry, 'The turn did not start.');
    const snap = ctx.turns.snapshot(turn);
    if (snap.state === 'failed') {
      return failed(entry, snap.error?.message ?? String(snap.error?.code ?? 'The turn failed.'));
    }
    return undefined;
  }

  /**
   * Start the next entry in a conversation if it is free.
   *
   * The check and the claim are one synchronous step, and `runChatTurn`
   * creates its turn before it first awaits — so nothing can start in this
   * conversation between deciding it is free and holding it.
   */
  function startNext(sessionId) {
    if (running.has(sessionId)) return;
    const queue = queues.get(sessionId);
    if (!queue?.length) return;
    // Hidden or deleted: its tasks stop firing, and what was waiting is dropped.
    if (!ctx.sessions?.get(sessionId)) {
      queues.delete(sessionId);
      announce(sessionId);
      return;
    }
    if (!isFree(ctx, sessionId) || isClaimed(ctx, sessionId)) return;
    const entry = queue.shift();
    if (queue.length === 0) queues.delete(sessionId);
    claim(ctx, sessionId);
    running.set(sessionId, entry);
    announce(sessionId);
    run(entry)
      .catch((err) => failed(entry, err?.message ?? 'The turn did not run.'))
      .finally(() => {
        unclaim(ctx, sessionId);
        running.delete(sessionId);
        announce(sessionId);
      });
  }

  /**
   * One tick: fire what came due since the last one, then start whatever can
   * start. Tasks due on the same tick queue in order of `at`, then of when
   * they were added.
   */
  function tick() {
    const t = now();
    const { graceSeconds } = schedulerLimits(ctx.config);
    const due = [...tasks.values()]
      .filter((task) => task.firedFor !== task.at && previousTick < task.at && task.at <= t)
      .sort((a, b) => (a.at - b.at) || (a.createdAt - b.createdAt));
    previousTick = t;
    for (const task of due) {
      // Late past the grace: missed, and nothing on the task changes.
      if (t - task.at > graceSeconds * 1_000) {
        log.info('scheduler_missed', { id: task.id, late: t - task.at });
        continue;
      }
      if (!ctx.sessions?.get(task.sessionId)) continue;
      fire(task, 'scheduled');
    }
    for (const sessionId of [...queues.keys()]) startNext(sessionId);
  }

  /* ---------- what the routes call ---------- */

  function find(id) {
    const task = isTaskId(id) ? tasks.get(id) : null;
    if (!task) throw new SchedulerError('task_not_found', 'No such task.', 404);
    return task;
  }

  function checkPrompt(prompt) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new SchedulerError('empty_prompt', 'The prompt is empty.');
    if (prompt.length > PROMPT_LIMIT) {
      throw new SchedulerError('prompt_too_long', `The prompt is longer than ${PROMPT_LIMIT.toLocaleString('en-US')} characters.`);
    }
    return prompt;
  }

  /**
   * A time to the second, and in the future. A past one could only ever be
   * missed, so it is refused when it is set rather than kept to do nothing.
   */
  function checkAt(at) {
    if (!Number.isFinite(at)) throw new SchedulerError('invalid_time', 'The time must be a moment in milliseconds.');
    const whole = Math.floor(at / 1_000) * 1_000;
    if (whole <= now()) throw new SchedulerError('time_in_past', 'That time has already passed.');
    return whole;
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

  function created(sessionId, prompt, at) {
    const t = now();
    const task = { id: newTaskId(now), sessionId, prompt, at, createdAt: t, updatedAt: t, firedFor: null, lastFiredAt: null, lastError: null };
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

    add({ sessionId, prompt, at } = {}) {
      checkConversation(sessionId);
      checkPrompt(prompt);
      const when = checkAt(at);
      checkRoom(sessionId);
      return created(sessionId, prompt, when);
    },

    /**
     * Change the prompt, the time, or both. A later time arms the task again,
     * because `firedFor` no longer matches it — including a task that fired.
     */
    update(id, patch = {}) {
      const task = find(id);
      const has = (k) => Object.hasOwn(patch ?? {}, k);
      if (!has('prompt') && !has('at')) throw new SchedulerError('nothing_to_change', 'Send prompt, at, or both.');
      const prompt = has('prompt') ? checkPrompt(patch.prompt) : task.prompt;
      const at = has('at') ? checkAt(patch.at) : task.at;
      task.prompt = prompt;
      task.at = at;
      task.updatedAt = now();
      save();
      announce(task.sessionId);
      return view(task);
    },

    /** A new task in the same conversation, with the same prompt and time, never fired. */
    copy(id) {
      const task = find(id);
      checkConversation(task.sessionId);
      checkRoom(task.sessionId);
      return created(task.sessionId, task.prompt, task.at);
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
      tasks.delete(task.id);
      const queue = queues.get(task.sessionId);
      if (queue) {
        const left = queue.filter((e) => e.taskId !== task.id);
        if (left.length) queues.set(task.sessionId, left);
        else queues.delete(task.sessionId);
      }
      save();
      announce(task.sessionId);
      return { removed: true, id: task.id };
    },

    limits() {
      return schedulerLimits(ctx.config);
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
