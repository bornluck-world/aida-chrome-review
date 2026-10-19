import { randomUUID } from 'node:crypto';

import { agentLimits, attachedAgents, agentName, hintOf } from './delegate.js';
import { SchedulerError } from './scheduler.js';
import { sessionMeta } from '../sessions/meta.js';
import { log } from '../logger.js';

/**
 * Tools that change the conversation itself, not the machine (D313).
 *
 * Each is behind a tick on its own tab, off until the user turns it on:
 *
 *   - **`add_agent`** (Agents tab, `session.autoAgents`): attach another
 *     conversation as an agent, or create a new one for the purpose. The
 *     turn's `ask_agent` is rebuilt at once, so the model can ask it in its
 *     next round.
 *   - **`schedule_task`**, **`list_tasks`**, **`update_task`** and
 *     **`cancel_task`** (Scheduler tab, `session.autoTasks`): add, read,
 *     change or remove this conversation's tasks. A prompt task is saved on
 *     and fires on its time. **A command task is saved off**: the model can
 *     write one, never run one — only the user's tick in the Scheduler tab
 *     turns it on, and a change the model makes to its command, shell or time
 *     turns it off again.
 *
 * The rules `ask_agent` keeps, kept here too: never offered to a turn running
 * as another conversation's subagent, never offered to a model that cannot
 * call a tool, and every failure is an answer the model can read rather than
 * a throw into its turn.
 */

export const ADD_AGENT_TOOL = 'add_agent';
export const SCHEDULE_TOOL = 'schedule_task';
export const CANCEL_TOOL = 'cancel_task';
export const LIST_TOOL = 'list_tasks';
export const UPDATE_TOOL = 'update_task';
export const HOUSE_TOOLS = new Set([ADD_AGENT_TOOL, SCHEDULE_TOOL, LIST_TOOL, UPDATE_TOOL, CANCEL_TOOL]);

/** How many tasks one turn may add: a scheduled prompt must not breed. */
export const TASKS_PER_TURN = 5;
/** How many conversations `add_agent` lists to choose from, newest first. */
export const AGENT_CHOICES = 30;
const TEXT_IN_LIST = 80;
/** How much of each task's text `list_tasks` hands back. */
const TEXT_IN_READ = 4_000;
const TITLE_CHARS = 120;
const INSTRUCTION_CHARS = 20_000;

const oneLine = (text, max) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** `2026-10-13 09:00` in this machine's local time. */
export function localStamp(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * A time the model wrote, as epoch milliseconds, or null.
 *
 * `2026-10-14T09:00` (or with a space, or seconds) is this machine's local
 * time, which is what the clock line in the instructions gives and what a
 * cron line means. A time with `Z` or an offset is taken as written.
 */
export function parseTaskTime(text) {
  if (typeof text !== 'string') return null;
  const value = text.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (local) {
    const [y, mo, d, h, mi, s] = local.slice(1).map((n) => Number(n ?? 0));
    const date = new Date(y, mo - 1, d, h, mi, s);
    // `new Date` rolls 2026-02-31 into March; a date that moved was not a date.
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d
      || date.getHours() !== h || date.getMinutes() !== mi) return null;
    return date.getTime();
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** The machine's time zone by name, or its offset when it has none. */
function zoneName(now) {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) return zone;
  } catch {
    /* fall through */
  }
  const minutes = -new Date(now).getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * The line that tells a model what time it is, for a turn offered
 * `schedule_task` — or null.
 *
 * In the instructions, after the cached prefix, rather than in the tool's
 * description: a description that changed every minute would put the whole
 * prefix, tools included, out of the provider's cache on every turn.
 */
export function clockLine(tools, now = Date.now()) {
  if (!tools.some((t) => t.name === SCHEDULE_TOOL)) return null;
  const day = new Date(now).toLocaleDateString('en-US', { weekday: 'long' });
  return `Local time now: ${localStamp(now)} (${day}, ${zoneName(now)}). Times for schedule_task and update_task are in this time zone.`;
}

/** Conversations `add_agent` may attach: visible, not this one, not attached already. */
function agentChoices(ctx, session) {
  const taken = new Set((session.agents ?? []).map((a) => a.id));
  return (ctx.sessions?.list?.() ?? [])
    .filter((s) => s.id !== session.id && !taken.has(s.id))
    .slice(0, AGENT_CHOICES);
}

function addAgentTool(ctx, session) {
  const { maxAttached } = agentLimits(ctx.config);
  const choices = agentChoices(ctx, session);
  const listed = choices.length
    ? choices.map((s) => `- ${s.id}: "${oneLine(s.title, TITLE_CHARS)}" — ${hintOf(s)}`).join('\n')
    : '(none: every other conversation is attached already, or there are none)';
  return {
    name: ADD_AGENT_TOOL,
    description:
      'Attach another of the user\'s conversations to this one as an agent, so you can hand it '
      + 'tasks with ask_agent; or create a new conversation for the purpose. Pass `conversation` '
      + 'to attach one that exists, or `title` and `instruction` to create a new one, which answers '
      + `with this conversation's model. At most ${maxAttached} agents. Once added it can be asked `
      + 'straight away.\n\nConversations you can attach:\n'
      + listed,
    input_schema: {
      type: 'object',
      properties: {
        conversation: {
          type: 'string',
          ...(choices.length ? { enum: choices.map((s) => s.id) } : {}),
          description: 'The id of an existing conversation to attach.',
        },
        title: {
          type: 'string',
          description: 'To create a new conversation instead: its title.',
        },
        instruction: {
          type: 'string',
          description: 'For a new conversation: its standing instruction — what it is for and how it should work.',
        },
      },
    },
  };
}

function taskLine(task) {
  const when = task.when === 'every' ? `every \`${task.cron}\`` : `at ${localStamp(task.at)}`;
  const what = task.kind === 'command' ? 'command' : 'prompt';
  const label = task.description ? `${task.description}: ` : '';
  return `- ${task.id}: ${when} — ${what} ${label}"${oneLine(task.text, TEXT_IN_LIST)}" (${task.enabled === false ? 'off' : 'on'})`;
}

/** A task as `list_tasks` and `update_task` hand it to the model: times local, text whole. */
function taskRead(task) {
  const text = String(task.text ?? '');
  return {
    id: task.id,
    kind: task.kind,
    text: text.length > TEXT_IN_READ ? `${text.slice(0, TEXT_IN_READ - 1)}…` : text,
    ...(task.kind === 'command' ? { shell: task.shell ?? null } : {}),
    when: task.when,
    ...(task.when === 'at' ? { at: localStamp(task.at) } : { cron: task.cron }),
    next: Number.isFinite(task.next) ? localStamp(task.next) : null,
    enabled: task.enabled !== false,
    description: task.description ?? '',
    addedBy: task.createdBy?.by === 'model' ? 'model' : 'user',
    lastRun: Number.isFinite(task.lastFiredAt) ? localStamp(task.lastFiredAt) : null,
    lastError: task.lastError ?? null,
    state: task.state ?? null,
  };
}

function scheduleTool(ctx, session) {
  const tasks = ctx.scheduler?.list?.(session.id) ?? [];
  const shells = ctx.shells?.ids ?? [];
  const listed = tasks.length ? tasks.map(taskLine).join('\n') : '(none yet)';
  return {
    name: SCHEDULE_TOOL,
    description:
      'Schedule a task in this conversation. A prompt task sends its text into this conversation '
      + 'at the time, answered then by this conversation\'s model as if the user had typed it. '
      + (shells.length
        ? 'A command task runs a shell command in a window at the time — it is saved switched off, '
          + 'and only the user can turn it on in the Scheduler tab: you cannot run it. '
        : '')
      + '`when: "at"` runs once at `at`, a local time like 2026-10-14T09:00 (the time now is in the '
      + 'instructions); `when: "every"` repeats on a five-field cron line in local time, like '
      + `"0 9 * * 1-5". A time already past is refused. At most ${TASKS_PER_TURN} per turn. `
      + 'Check the list below first rather than adding the same task twice; to change one, use '
      + 'update_task.\n\nTasks here now:\n'
      + listed,
    input_schema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: shells.length ? ['prompt', 'command'] : ['prompt'],
          description: 'prompt (the default) or command.',
        },
        text: { type: 'string', description: 'The prompt to send, or the command to run.' },
        ...(shells.length
          ? { shell: { type: 'string', enum: shells, description: `For a command: which shell. Defaults to ${ctx.shells?.defaultId ?? shells[0]}.` } }
          : {}),
        when: { type: 'string', enum: ['at', 'every'], description: 'Once at a time, or repeating.' },
        at: { type: 'string', description: 'For "at": the local time, like 2026-10-14T09:00.' },
        cron: { type: 'string', description: 'For "every": minute hour day-of-month month day-of-week.' },
        description: { type: 'string', description: 'A short label the user sees on the task.' },
      },
      required: ['text', 'when'],
    },
  };
}

function listTool(ctx, session) {
  const tasks = ctx.scheduler?.list?.(session.id) ?? [];
  if (!tasks.length) return null;
  return {
    name: LIST_TOOL,
    description:
      'Read this conversation\'s scheduled tasks in full: the whole text, when each runs next, '
      + 'whether it is on, when it last ran and any error it hit, and whether it is running now.',
    input_schema: { type: 'object', properties: {} },
  };
}

function updateTool(ctx, session) {
  const tasks = ctx.scheduler?.list?.(session.id) ?? [];
  if (!tasks.length) return null;
  const shells = ctx.shells?.ids ?? [];
  return {
    name: UPDATE_TOOL,
    description:
      'Change a scheduled task in this conversation, by its id. Pass only what changes; the rest is '
      + 'kept. Times are as for schedule_task, and a time already past is refused. A prompt task can '
      + 'be switched on or off. '
      + (shells.length
        ? 'A command task can be switched off but never on: only the user can turn one on. Changing '
          + 'a command task\'s command, shell or time switches it off until the user turns it on again. '
        : ''),
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', enum: tasks.map((t) => t.id), description: 'The task to change.' },
        ...(shells.length ? { kind: { type: 'string', enum: ['prompt', 'command'], description: 'prompt or command.' } } : {}),
        text: { type: 'string', description: 'The new prompt, or the new command.' },
        ...(shells.length ? { shell: { type: 'string', enum: shells, description: 'For a command: which shell.' } } : {}),
        when: { type: 'string', enum: ['at', 'every'], description: 'Once at a time, or repeating.' },
        at: { type: 'string', description: 'For "at": the local time, like 2026-10-14T09:00.' },
        cron: { type: 'string', description: 'For "every": minute hour day-of-month month day-of-week.' },
        description: { type: 'string', description: 'A short label the user sees on the task.' },
        enabled: { type: 'boolean', description: 'On or off.' },
      },
      required: ['id'],
    },
  };
}

function cancelTool(ctx, session) {
  const tasks = ctx.scheduler?.list?.(session.id) ?? [];
  if (!tasks.length) return null;
  return {
    name: CANCEL_TOOL,
    description: 'Remove a scheduled task from this conversation, by its id (the list is in schedule_task).',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', enum: tasks.map((t) => t.id), description: 'The task to remove.' } },
      required: ['id'],
    },
  };
}

/**
 * The house tools a turn is offered, in a fixed order, or none.
 *
 * Rebuilt by the turn after each call that changes what they list, so a task
 * just added can be cancelled and an agent just attached asked, in the same
 * turn.
 */
export function houseTools(ctx, session, { delegated = false, provider = null } = {}) {
  if (delegated || !session?.id || !provider?.supportsTools) return [];
  const out = [];
  if (session.autoAgents === true) out.push(addAgentTool(ctx, session));
  if (session.autoTasks === true && ctx.scheduler) {
    out.push(scheduleTool(ctx, session));
    // Read, change and remove only once there is something to.
    for (const tool of [listTool(ctx, session), updateTool(ctx, session), cancelTool(ctx, session)]) {
      if (tool) out.push(tool);
    }
  }
  return out;
}

/** A settings change told to every device, as the PATCH route tells it. */
async function announceSettings(ctx, id, metaAtBefore) {
  await ctx.sessions.flush?.(id);
  const session = ctx.sessions.get(id);
  if (session && session.metaAt !== metaAtBefore) {
    ctx.live?.announceMeta?.(id, { ...sessionMeta(session), metaAt: session.metaAt }, null);
  }
  ctx.live?.announceActivity?.(id, 'agents');
}

/**
 * One turn's runner for the house tools.
 *
 * `refresh` rebuilds the turn's tool list after a change. The per-turn task
 * count lives here, so it is one turn's and not the conversation's.
 */
export function createHouseCalls(ctx, { turn, sessionId, refresh = () => {} }) {
  let added = 0;

  const call = (name, input, fn) => {
    const jobId = `h-${randomUUID()}`;
    const command = `${name} ${oneLine(JSON.stringify(input ?? {}), 300)}`;
    turn.emit({ type: 'tool_started', jobId, command });
    const done = (payload, note) => {
      const ok = ['added', 'created', 'scheduled', 'listed', 'updated', 'removed'].includes(payload.status);
      const output = JSON.stringify(payload, null, 2);
      // The answer drawn in the card as a command's output is, and carried on
      // the end for the record, which has no job to read it from.
      turn.emit({ type: 'tool_output', jobId, stream: 'stdout', text: output });
      turn.emit({ type: 'tool_finished', jobId, exitCode: ok ? 0 : 1, note, output });
      log.info('house_tool', { tool: name, sessionId, status: payload.status });
      return { content: output, isError: !ok };
    };
    return fn(done);
  };

  async function addAgent(input) {
    return call(ADD_AGENT_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session) return done({ status: 'missing', detail: 'This conversation is gone.' }, 'Not added');
      if (session.autoAgents !== true) return done({ status: 'refused', detail: 'Adding agents is switched off for this conversation.' }, 'Not added');
      const { maxAttached } = agentLimits(ctx.config);
      const rows = Array.isArray(session.agents) ? session.agents : [];
      if (rows.length >= maxAttached) {
        return done({ status: 'limit', detail: `This conversation already has ${maxAttached} agents.` }, 'Not added: the agents are full');
      }
      const wanted = typeof input?.conversation === 'string' ? input.conversation.trim() : '';
      const title = typeof input?.title === 'string' ? input.title.trim() : '';
      if (Boolean(wanted) === Boolean(title)) {
        return done({ status: 'refused', detail: 'Pass either `conversation` to attach one, or `title` to create one.' }, 'Not added');
      }

      let child;
      let created = false;
      if (wanted) {
        if (wanted === session.id) return done({ status: 'refused', detail: 'A conversation cannot be its own agent.' }, 'Not added');
        child = ctx.sessions.get(wanted);
        if (!child) return done({ status: 'missing', detail: `No conversation ${wanted}.` }, 'Not added');
        if (rows.some((r) => r.id === wanted)) {
          const name = agentName(rows.findIndex((r) => r.id === wanted));
          return done({ status: 'already_attached', agent: name, detail: `It is attached already, as ${name}.` }, `Already attached as ${name}`);
        }
      } else {
        const instruction = typeof input?.instruction === 'string' ? input.instruction.trim().slice(0, INSTRUCTION_CHARS) : '';
        child = ctx.sessions.create({ title: title.slice(0, TITLE_CHARS) });
        // It answers with this conversation's model: a conversation with none
        // could only ever say `no_model`.
        child = ctx.sessions.update(child.id, {
          ...(instruction ? { instruction } : {}),
          provider: session.provider ?? null,
          model: session.model ?? null,
          effort: session.effort ?? null,
        }) ?? child;
        await ctx.sessions.flush?.(child.id);
        ctx.live?.announceSessions?.(child.id, 'created', null);
        created = true;
      }

      const metaAtBefore = session.metaAt;
      const next = [...rows, { id: child.id, provider: null, model: null }];
      ctx.sessions.update(session.id, { agents: next });
      await announceSettings(ctx, session.id, metaAtBefore);
      refresh();

      const fresh = ctx.sessions.get(session.id);
      const agent = attachedAgents(ctx, fresh).find((a) => a.id === child.id);
      const name = agent?.name ?? agentName(next.length - 1);
      return done({
        status: created ? 'created' : 'added',
        agent: name,
        conversation: { id: child.id, title: child.title },
        detail: `Ask it with ask_agent, agent "${name}".`,
      }, `${created ? 'Created and added' : 'Added'} agent ${name} · ${oneLine(child.title, 60)}`);
    });
  }

  async function scheduleTask(input) {
    return call(SCHEDULE_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session) return done({ status: 'missing', detail: 'This conversation is gone.' }, 'Not scheduled');
      if (session.autoTasks !== true) return done({ status: 'refused', detail: 'Adding tasks is switched off for this conversation.' }, 'Not scheduled');
      if (added >= TASKS_PER_TURN) {
        return done({ status: 'limit', detail: `At most ${TASKS_PER_TURN} tasks may be added in one turn.` }, 'Not scheduled: too many this turn');
      }
      const kind = input?.kind === 'command' ? 'command' : 'prompt';
      const when = input?.when === 'every' ? 'every' : (input?.when === 'at' ? 'at' : null);
      if (!when) return done({ status: 'refused', detail: '`when` must be "at" or "every".' }, 'Not scheduled');
      let at;
      if (when === 'at') {
        at = parseTaskTime(input?.at);
        if (at === null) {
          return done({ status: 'invalid_time', detail: 'Give `at` as a local time like 2026-10-14T09:00.' }, 'Not scheduled: no time');
        }
        if (at <= Date.now()) {
          return done({ status: 'past_time', detail: `${localStamp(at)} has already passed; it is ${localStamp(Date.now())} now.` }, 'Not scheduled: that time has passed');
        }
      }
      let task;
      try {
        task = ctx.scheduler.add({
          sessionId: session.id,
          kind,
          text: input?.text,
          shell: kind === 'command' ? (input?.shell ?? null) : null,
          when,
          at,
          cron: when === 'every' ? input?.cron : undefined,
          // A command the model adds is never armed by it.
          enabled: kind !== 'command',
          description: typeof input?.description === 'string' ? input.description.trim().slice(0, 200) : '',
          createdBy: { by: 'model', turnId: turn.id },
        });
      } catch (err) {
        if (err instanceof SchedulerError) return done({ status: err.code, detail: err.message }, 'Not scheduled');
        throw err;
      }
      added += 1;
      refresh();
      const next = Number.isFinite(task.next) ? localStamp(task.next) : null;
      const where = task.when === 'every' ? `every ${task.cron}` : `at ${localStamp(task.at)}`;
      return done({
        status: 'scheduled',
        id: task.id,
        kind: task.kind,
        when: task.when,
        ...(task.when === 'at' ? { at: localStamp(task.at) } : { cron: task.cron }),
        next,
        enabled: task.enabled,
        ...(task.kind === 'command'
          ? { detail: 'Saved switched off. It runs only after the user turns it on in the Scheduler tab; you cannot run it.' }
          : {}),
      }, `Scheduled ${task.kind === 'command' ? 'command (off until you turn it on)' : 'prompt'} · ${where}`);
    });
  }

  async function listTasks(input) {
    return call(LIST_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session || session.autoTasks !== true) {
        return done({ status: 'refused', detail: 'Reading tasks is switched off for this conversation.' }, 'Not listed');
      }
      const tasks = (ctx.scheduler.list(session.id) ?? []).map(taskRead);
      return done({ status: 'listed', count: tasks.length, tasks }, `Listed ${tasks.length} task${tasks.length === 1 ? '' : 's'}`);
    });
  }

  async function updateTask(input) {
    return call(UPDATE_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session || session.autoTasks !== true) {
        return done({ status: 'refused', detail: 'Changing tasks is switched off for this conversation.' }, 'Not changed');
      }
      const id = typeof input?.id === 'string' ? input.id.trim() : '';
      const task = (ctx.scheduler.list(session.id) ?? []).find((t) => t.id === id);
      // Only this conversation's, as cancel_task.
      if (!task) return done({ status: 'missing', detail: `No task ${id || '(none given)'} in this conversation.` }, 'Not changed');

      const given = (key) => input?.[key] !== undefined && input?.[key] !== null;
      const patch = {};
      if (given('kind')) {
        if (input.kind !== 'prompt' && input.kind !== 'command') return done({ status: 'refused', detail: '`kind` must be "prompt" or "command".' }, 'Not changed');
        patch.kind = input.kind;
      }
      if (given('text')) patch.text = input.text;
      if (given('shell')) patch.shell = input.shell;
      if (given('description')) {
        if (typeof input.description !== 'string') return done({ status: 'refused', detail: '`description` must be text.' }, 'Not changed');
        patch.description = input.description.trim().slice(0, 200);
      }
      if (given('enabled')) {
        if (typeof input.enabled !== 'boolean') return done({ status: 'refused', detail: '`enabled` must be true or false.' }, 'Not changed');
        patch.enabled = input.enabled;
      }
      if (given('when')) {
        if (input.when !== 'at' && input.when !== 'every') return done({ status: 'refused', detail: '`when` must be "at" or "every".' }, 'Not changed');
        patch.when = input.when;
      }
      if (given('at')) {
        const at = parseTaskTime(input.at);
        if (at === null) return done({ status: 'invalid_time', detail: 'Give `at` as a local time like 2026-10-14T09:00.' }, 'Not changed: no time');
        if (at <= Date.now()) {
          return done({ status: 'past_time', detail: `${localStamp(at)} has already passed; it is ${localStamp(Date.now())} now.` }, 'Not changed: that time has passed');
        }
        patch.at = at;
      }
      if (given('cron')) patch.cron = input.cron;
      if (!Object.keys(patch).length) {
        return done({ status: 'refused', detail: 'Nothing to change: pass at least one field besides `id`.' }, 'Not changed');
      }
      const when = patch.when ?? task.when;
      if (when === 'at' && task.when !== 'at' && patch.at === undefined) {
        return done({ status: 'invalid_time', detail: 'A task moved to "at" needs `at`, a local time like 2026-10-14T09:00.' }, 'Not changed: no time');
      }
      if (when === 'every' && task.when !== 'every' && patch.cron === undefined) {
        return done({ status: 'invalid_cron', detail: 'A task moved to "every" needs `cron`.' }, 'Not changed: no cron line');
      }

      const kind = patch.kind ?? task.kind;
      if (kind === 'command' && patch.enabled === true) {
        return done({ status: 'refused', detail: 'A command task can only be turned on by the user, in the Scheduler tab.' }, 'Not changed: only you can turn a command on');
      }
      // A command the user turned on was turned on as it stood: what it runs,
      // where, and when. Any of those changing turns it off again.
      const differs = (key, value) => value !== undefined && value !== (task[key] ?? null);
      const armedChange = kind === 'command' && (
        kind !== task.kind
        || differs('text', patch.text)
        || differs('shell', patch.shell)
        || differs('when', patch.when)
        || (patch.at !== undefined && Math.floor(patch.at / 1_000) * 1_000 !== task.at)
        || differs('cron', patch.cron)
      );
      const switchedOff = armedChange && task.enabled !== false && patch.enabled !== false;
      if (armedChange) patch.enabled = false;

      let fresh;
      try {
        fresh = ctx.scheduler.update(task.id, patch);
      } catch (err) {
        if (err instanceof SchedulerError) return done({ status: err.code, detail: err.message }, 'Not changed');
        throw err;
      }
      refresh();
      const where = fresh.when === 'every' ? `every ${fresh.cron}` : `at ${localStamp(fresh.at)}`;
      return done({
        status: 'updated',
        ...taskRead(fresh),
        ...(switchedOff
          ? { detail: 'The command changed, so it is switched off. It runs again only after the user turns it on in the Scheduler tab.' }
          : {}),
      }, `Changed task · ${oneLine(fresh.description || fresh.text, 60)} · ${where}${switchedOff ? ' (command switched off)' : ''}`);
    });
  }

  async function cancelTask(input) {
    return call(CANCEL_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session || session.autoTasks !== true) {
        return done({ status: 'refused', detail: 'Changing tasks is switched off for this conversation.' }, 'Not removed');
      }
      const id = typeof input?.id === 'string' ? input.id.trim() : '';
      const task = (ctx.scheduler.list(session.id) ?? []).find((t) => t.id === id);
      // Only this conversation's: an id from anywhere else is not one it has.
      if (!task) return done({ status: 'missing', detail: `No task ${id || '(none given)'} in this conversation.` }, 'Not removed');
      ctx.scheduler.remove(task.id);
      refresh();
      return done({ status: 'removed', id: task.id }, `Removed task · ${oneLine(task.description || task.text, 60)}`);
    });
  }

  return {
    /** Run a house tool by name, or null when the name is not one. */
    run(name, input) {
      if (name === ADD_AGENT_TOOL) return addAgent(input);
      if (name === SCHEDULE_TOOL) return scheduleTask(input);
      if (name === LIST_TOOL) return listTasks(input);
      if (name === UPDATE_TOOL) return updateTask(input);
      if (name === CANCEL_TOOL) return cancelTask(input);
      return null;
    },
  };
}
