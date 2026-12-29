import { randomUUID } from 'node:crypto';

import {
  agentLimits, attachedAgents, agentName, hintOf, LIST_AGENTS_TOOL, listAgentsTool, agentReads,
} from './delegate.js';
import { SchedulerError } from './scheduler.js';
import { sessionMeta } from '../sessions/meta.js';
import { log } from '../logger.js';
import { IMAGE_TOOL, conversationPictures, imageTool, makeImage, pictureRoute } from './images.js';
import {
  BOARD_PLACE_TOOL, BOARD_TICK_TOOL, boardImageTool, boardTools, makeBoardImages, placeOnBoard, tickOnBoard, trayPictures,
} from './board.js';
import {
  BOARD_READ_TOOL, BOARD_LAYER_TOOL, BOARD_GENERATOR_TOOL, BOARD_SIZE_TOOL, BOARD_TRAY_TOOL, BOARD_ADD_TOOL, BOARD_DRAW_TOOL,
  BOARD_EXPORT_TOOL, boardChatTools, drawOnBoard, exportBoard,
  readBoardFor, changeLayer, changeGenerator, changeSize, changeTray, addToBoard,
} from './board-tools.js';
import { BOARD_MAKE_TOOLS, BOARD_MAPS_TOOL, BOARD_SPLIT_TOOL, boardMakeTools, makeMaps, splitLayer } from './board-make.js';
import { sessionWorkdir } from '../sessions/workdir.js';
import { withPending } from '../sessions/store.js';

/**
 * A conversation's agent rows as the model changes them (D471): the held
 * rows when the user has changed them and not applied, so neither edit is
 * lost; written as applied, with the held rows cleared, since the model's own
 * change goes into effect at once.
 */
const rowsOf = (session) => {
  const shown = withPending(session);
  return Array.isArray(shown?.agents) ? shown.agents : [];
};
const writeRows = (session, next) => {
  const pending = session?.pending && Object.hasOwn(session.pending, 'agents')
    ? (({ agents: _held, ...rest }) => (Object.keys(rest).length ? rest : null))(session.pending)
    : undefined;
  return { agents: next, ...(pending !== undefined ? { pending } : {}) };
};

/** How far back an attached picture still counts as chosen for `reference_images` (D408). */
const ATTACHED_ALLOWED = 100;
import { PACK_TOOL, packTool, packFiles, packOffered } from './pack.js';
import { SHOW_TOOL, showTool, showFiles, rememberShown, canSee } from './show.js';
import { READY_TOOL, readyOffered, readyTool, readyImages } from './ready.js';
import { pictureLimits } from './picture-limits.js';
import { MEMORY_TOOLS, memoryTools, createMemoryCalls } from './memory-tools.js';
import { MANAGE_SKILLS_TOOL, createSkillCalls, manageSkillsTool, skillsOffered } from './skill-tools.js';
import { TELL_PARENT_TOOL, createTellParent } from './tell-parent.js';
import { PART_CHARS, READ_HANDOVER, WRITE_HANDOVER, newHandoverId, readHandover, saveHandover } from './handover.js';
import { AGY_PART_CHARS } from '../agy/fit.js';

/**
 * Tools that change the conversation itself, not the machine (D313).
 *
 * Each is behind a tick on its own tab, off until the user turns it on:
 *
 *   - **`list_agents`** (no tick, wherever `ask_agent` is offered): the
 *     agents' whole instructions and memories, to choose one by (D446).
 *   - **`add_agent`**, **`update_agent`** and **`remove_agent`** (Agents tab,
 *     `session.autoAgents`): create a new conversation as an agent (the
 *     default, D350) or attach one the user names; point a row at another conversation
 *     or change the model it answers with; take a row off the tab (D342). The
 *     conversation itself is never renamed or deleted by any of them. The
 *     turn's `ask_agent` is rebuilt at once, so the model can ask an agent in
 *     its next round.
 *   - **`schedule_task`**, **`list_tasks`**, **`update_task`** and
 *     **`cancel_task`** (Scheduler tab, `session.autoTasks`): add, read,
 *     change or remove this conversation's tasks. A prompt or ping task (D366)
 *     is saved on and fires on its time. **A command task follows the shell
 *     mode for the model** (D479, D313 before it saved every one off): where
 *     the model's own `run_shell` would run that command unattended — auto,
 *     or an allowlist match — the task is saved on (`armedBy`) and fires on
 *     its time, checked again then; anywhere else it is saved off and only
 *     the user's tick in the Scheduler tab turns it on. A change the model
 *     makes to its command, shell or time is decided again the same way.
 *   - **`list_memory`**, **`add_memory`**, **`update_memory`**,
 *     **`remove_memory`** and **`toggle_memory`** (Memory tab,
 *     `session.autoMemory`, on unless turned off): read and change long-term
 *     and short-term memory (D399), tick short-term lines on or off (D448,
 *     chat/memory-tools.js).
 *   - **`manage_skills`** (Skills tab, `session.autoSkills`, on unless
 *     turned off): list, read, make, change and remove skills (D618,
 *     chat/skill-tools.js). It never ticks one, so it never changes a
 *     conversation's prompt by itself.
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
/**
 * The time now, asked for when a task needs it (D465), rather than written
 * into every message: a clock on every line was text the model rarely needed.
 */
export const TIME_TOOL = 'current_time';
export const UPDATE_AGENT_TOOL = 'update_agent';
export const REMOVE_AGENT_TOOL = 'remove_agent';
export const HOUSE_TOOLS = new Set([
  ADD_AGENT_TOOL, UPDATE_AGENT_TOOL, REMOVE_AGENT_TOOL, LIST_AGENTS_TOOL, SCHEDULE_TOOL, LIST_TOOL, UPDATE_TOOL, CANCEL_TOOL, TIME_TOOL, IMAGE_TOOL, PACK_TOOL, SHOW_TOOL,
  READY_TOOL, BOARD_PLACE_TOOL, BOARD_TICK_TOOL, BOARD_READ_TOOL, BOARD_LAYER_TOOL, BOARD_GENERATOR_TOOL, BOARD_SIZE_TOOL,
  BOARD_TRAY_TOOL, BOARD_ADD_TOOL, BOARD_DRAW_TOOL, BOARD_EXPORT_TOOL, ...BOARD_MAKE_TOOLS, ...MEMORY_TOOLS, TELL_PARENT_TOOL,
  WRITE_HANDOVER, READ_HANDOVER, MANAGE_SKILLS_TOOL,
]);

/** How many tasks one turn may add: a scheduled prompt must not breed. */
export const TASKS_PER_TURN = 5;
/** How many conversations `add_agent` lists to choose from, newest first. */
export const AGENT_CHOICES = 30;
const TEXT_IN_LIST = 80;
/** How much of each task's text `list_tasks` hands back. */
const TEXT_IN_READ = 4_000;
const TITLE_CHARS = 120;
const INSTRUCTION_CHARS = 20_000;
/** How many models of each provider `update_agent` names in its description. */
const MODELS_LISTED = 12;

/** The most of a house call's input its card shows (D411). */
export const COMMAND_MAX = 64 * 1024;

const capped = (text, max) => (text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text);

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

/**
 * A conversation the model named: by id, or by its exact title when exactly
 * one visible conversation has it. Models given a list of titles sometimes
 * answer with the title.
 */
function findConversation(ctx, session, asked) {
  const byId = ctx.sessions?.get?.(asked);
  if (byId) return byId;
  const wanted = asked.toLowerCase();
  const same = (ctx.sessions?.list?.() ?? []).filter((s) => s.id !== session.id && String(s.title ?? '').trim().toLowerCase() === wanted);
  return same.length === 1 ? ctx.sessions.get(same[0].id) ?? same[0] : null;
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
    // Create first (D350): a list of titles is too thin to pick an existing
    // conversation by, so the model attaches one only when the user names it.
    description:
      'Create a new conversation for a task and attach it to this one as an agent, so you can hand '
      + 'it tasks with ask_agent. Creating is the default: `mode: "create"` with a `title` and an '
      + '`instruction` (what it is for and how it should work). It answers with this conversation\'s '
      + 'model. Only when the user asks for one of their existing conversations, `mode: "attach"` '
      + 'with its id from the list below as `conversation`. '
      + `At most ${maxAttached} agents. Once added it can be asked straight away, by the name `
      + 'this returns.\n\nExisting conversations, to attach only when the user asks for one:\n'
      + listed,
    input_schema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['create', 'attach'],
          description: 'create (the default): a new conversation. attach: an existing one, only when the user asks for it.',
        },
        title: {
          type: 'string',
          description: 'For create: the new conversation\'s title.',
        },
        instruction: {
          type: 'string',
          description: 'For create: its standing instruction — what it is for and how it should work.',
        },
        // No `enum`: a decoder held to one would have to fill this with an
        // existing id even when creating (D342). Checked when called.
        conversation: {
          type: 'string',
          description: 'For attach: the id of a conversation from the list.',
        },
      },
      required: ['mode'],
    },
  };
}

/** The models `update_agent` may choose, by provider: working ones only. */
function modelChoices(ctx) {
  const out = [];
  for (const p of ctx.providers?.list?.() ?? []) {
    if (!p.ok || p.connected === false) continue;
    const models = (p.models ?? []).map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
    out.push({ provider: p.name, models: models.length ? models : (p.model ? [p.model] : []) });
  }
  return out;
}

function updateAgentTool(ctx, session) {
  const agents = attachedAgents(ctx, session);
  if (!agents.length) return null;
  const choices = agentChoices(ctx, session);
  const rows = agents.map((a) => `- ${a.name}: "${oneLine(a.child.title, TITLE_CHARS)}" (${a.id}) — `
    + (a.provider ? `${a.model ?? 'its default model'} via ${a.provider}` : 'its own model')
    + (a.off ? ' (switched off by the user)' : '')).join('\n');
  const others = choices.length
    ? choices.map((s) => `- ${s.id}: "${oneLine(s.title, TITLE_CHARS)}"`).join('\n')
    : '(none)';
  const models = modelChoices(ctx)
    .map((m) => `- ${m.provider}: ${m.models.slice(0, MODELS_LISTED).join(', ')}${m.models.length > MODELS_LISTED ? ', …' : ''}`)
    .join('\n') || '(none)';
  return {
    name: UPDATE_AGENT_TOOL,
    description:
      'Change one of this conversation\'s agents. Pass `conversation` to point it at another '
      + 'conversation from the list below (it keeps its name and its model choice). Pass `provider` '
      + 'and `model` to change the model it answers with, or `own_model: true` to go back to the '
      + 'conversation\'s own model — change the model only when the user asks you to. It cannot '
      + 'rename a conversation or change its instruction.\n\nAgents now:\n'
      + rows
      + '\n\nOther conversations it can point at:\n'
      + others
      + '\n\nModels:\n'
      + models,
    input_schema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: agents.map((a) => a.name), description: 'The agent to change.' },
        conversation: { type: 'string', description: 'The id of the conversation it should be instead.' },
        provider: { type: 'string', description: 'The provider of the model it should answer with.' },
        model: { type: 'string', description: 'The model it should answer with.' },
        own_model: { type: 'boolean', description: 'true: answer with the conversation\'s own model again.' },
      },
      required: ['agent'],
    },
  };
}

function removeAgentTool(ctx, session) {
  const agents = attachedAgents(ctx, session);
  if (!agents.length) return null;
  return {
    name: REMOVE_AGENT_TOOL,
    description:
      'Take an agent off this conversation\'s Agents tab, only when the user asks for it. The '
      + 'conversation itself is kept, with its history: it is only no longer an agent here. The '
      + 'agents after it move up a number (#a3 becomes #a2); the new names come back.\n\nAgents now:\n'
      + agents.map((a) => `- ${a.name}: "${oneLine(a.child.title, TITLE_CHARS)}"`).join('\n'),
    input_schema: {
      type: 'object',
      properties: { agent: { type: 'string', enum: agents.map((a) => a.name), description: 'The agent to remove.' } },
      required: ['agent'],
    },
  };
}

/**
 * The model a prompt or ping is sent with, in words (D368): its own choice
 * (D363), else this conversation's. Null for a command, which runs none.
 */
function taskModelWords(task) {
  if (task.kind === 'command') return null;
  return task.provider ? `${task.model ?? 'its default model'} via ${task.provider}` : 'this conversation\'s model';
}

/** When a task runs, in words (D567: a next task runs after another). */
function taskWhenWords(task) {
  if (task.when === 'next') return task.after ? `next after ${task.after}` : 'next after nothing (runs only when the user presses Send now)';
  if (task.when === 'every') return `every \`${task.cron}\``;
  // A time gone by stays a task, but never runs at it (D594).
  return `at ${localStamp(task.at)}${task.at <= Date.now() ? ' (passed: runs only with a later time, or Send now)' : ''}`;
}

function taskLine(task) {
  const when = taskWhenWords(task);
  const what = task.kind;
  const label = task.description ? `${task.description}: ` : '';
  // Only a model the task chose: the rest go with this conversation's.
  const model = task.provider ? ` with ${taskModelWords(task)}` : '';
  const then = task.then ? `, then ${task.then}` : '';
  return `- ${task.id}: ${when} — ${what} ${label}"${oneLine(task.text, TEXT_IN_LIST)}"${model} (${task.enabled === false ? 'off' : 'on'}${then})`;
}

/** A task as `list_tasks` and `update_task` hand it to the model: times local, text whole. */
/**
 * Whether a command the model sets up may run with nobody asked (D479): the
 * answer its own `run_shell` would get, for the same origin. `{ unattended,
 * origin, mode }`.
 */
function commandVerdict(ctx, provider, command) {
  const origin = provider?.type === 'local' ? 'local' : 'hosted';
  const verdict = typeof command === 'string' && command.trim() ? ctx.policy?.decide?.(command, origin) ?? null : null;
  return { unattended: verdict?.decision === 'allow', origin, mode: verdict?.mode ?? null };
}

/** Why a command the model set up was saved off, in words the model reads. */
function offBecause(mode) {
  return mode === 'off'
    ? 'Running commands is turned off in the shell settings'
    : `The shell mode for your commands (${mode ?? 'approve'}) asks before running this one`;
}

function taskRead(task) {
  const text = String(task.text ?? '');
  return {
    id: task.id,
    kind: task.kind,
    text: text.length > TEXT_IN_READ ? `${text.slice(0, TEXT_IN_READ - 1)}…` : text,
    ...(task.kind === 'command' ? { shell: task.shell ?? null } : { model: taskModelWords(task) }),
    when: task.when,
    ...(task.when === 'at' ? { at: localStamp(task.at) } : task.when === 'every' ? { cron: task.cron } : { after: task.after ?? null }),
    // What runs when it ends (D567), and a prompt's compaction before it (D619).
    ...(task.kind === 'prompt' ? { compactAfter: task.compactAfter === true } : {}),
    then: task.then ?? null,
    next: Number.isFinite(task.next) ? localStamp(task.next) : null,
    enabled: task.enabled !== false,
    ...(task.kind === 'command' && task.enabled !== false ? { switchedOnBy: task.armedBy?.by === 'model' ? 'model' : 'user' } : {}),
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
      + 'A ping task sends only its text to the model, with no instructions, history, memory or tools, '
      + 'and its reply is written here: for checking that the model answers. An empty ping sends "ping". '
      + (shells.length
        ? 'A command task runs a shell command in a window at the time, as your run_shell would: where '
          + 'the shell settings let that command run without asking (auto mode, or an allowlist match) '
          + 'it is saved on and runs then; otherwise it is saved switched off and only the user can turn '
          + 'it on in the Scheduler tab. The answer says which. '
        : '')
      + '`when: "at"` runs once at `at`, a local time like 2026-10-14T09:00 (call current_time for '
      + 'the time now); `when: "every"` repeats on a five-field cron line in local time, like '
      + `"0 9 * * 1-5"; \`when: "next"\` has no time and runs when the task \`after\` names ends, done or failed `
      + '(not after a Stop). A task has at most one next, and a chain never holds a task twice. '
      + `A time already past is refused. At most ${TASKS_PER_TURN} per turn. `
      + 'Check the list below, or a newer one in an [update], first rather than adding the same task twice; to change one, use '
      + 'update_task.\n\nTasks here now:\n'
      + listed,
    input_schema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: shells.length ? ['prompt', 'ping', 'command'] : ['prompt', 'ping'],
          description: 'prompt (the default), ping or command.',
        },
        text: { type: 'string', description: 'The prompt or ping to send, or the command to run.' },
        ...(shells.length
          ? { shell: { type: 'string', enum: shells, description: `For a command: which shell. Defaults to ${ctx.shells?.defaultId ?? shells[0]}.` } }
          : {}),
        when: { type: 'string', enum: ['at', 'every', 'next'], description: 'Once at a time, repeating, or next after another task.' },
        at: { type: 'string', description: 'For "at": the local time, like 2026-10-14T09:00.' },
        cron: { type: 'string', description: 'For "every": minute hour day-of-month month day-of-week.' },
        after: { type: 'string', description: 'For "next": the task it runs after, by its id; that task must have no next yet.' },
        compactAfter: { type: 'boolean', description: 'For a prompt: compact this conversation once its run is over, before any next task runs. Off unless the user asks.' },
        description: { type: 'string', description: 'A short label the user sees on the task.' },
      },
      required: ['text', 'when'],
    },
  };
}

/** The local time now, for working out a task's time (D465). */
function timeTool() {
  return {
    name: TIME_TOOL,
    description:
      'The local date, time, weekday and time zone now. Call it before scheduling or changing a task '
      + 'whose time depends on now ("in two hours", "tomorrow at 9"), and use the time it gives.',
    input_schema: { type: 'object', properties: {} },
  };
}

function listTool(ctx, session) {
  // Offered whenever scheduling is (D462): appearing with the first task
  // changed the tools, which resets the conversation's cache.
  return {
    name: LIST_TOOL,
    description:
      'Read this conversation\'s scheduled tasks in full: the whole text, the model a prompt or ping '
      + 'is sent with, when each runs next, '
      + 'whether it is on, when it last ran and any error it hit, and whether it is running now.',
    input_schema: { type: 'object', properties: {} },
  };
}

function updateTool(ctx, session) {
  const shells = ctx.shells?.ids ?? [];
  return {
    name: UPDATE_TOOL,
    description:
      'Change a scheduled task in this conversation, by its id. Pass only what changes; the rest is '
      + 'kept. Times are as for schedule_task; a time already past is saved, but the task never runs at '
      + 'it (the answer says so): give a later time for it to run. A prompt task can '
      + 'be switched on or off. `then` names the task (set to "next") that runs when this one ends, '
      + 'or "" for none; a chain never holds a task twice. '
      + (shells.length
        ? 'A command task can be switched on only where the shell settings let that command run '
          + 'without asking, as for schedule_task; otherwise only the user can turn it on. Changing a '
          + 'command task\'s command, shell or time is decided again the same way, and switches it off '
          + 'where it would ask. '
        : ''),
    input_schema: {
      type: 'object',
      properties: {
        // No `enum` (D462): the list moves with every task added, and the
        // tools are held still between resets. An unknown id is refused.
        id: { type: 'string', description: 'The task to change, by its id from list_tasks.' },
        kind: { type: 'string', enum: shells.length ? ['prompt', 'ping', 'command'] : ['prompt', 'ping'], description: 'prompt, ping or command.' },
        text: { type: 'string', description: 'The new prompt or ping, or the new command.' },
        ...(shells.length ? { shell: { type: 'string', enum: shells, description: 'For a command: which shell.' } } : {}),
        when: { type: 'string', enum: ['at', 'every', 'next'], description: 'Once at a time, repeating, or next after another task.' },
        at: { type: 'string', description: 'For "at": the local time, like 2026-10-14T09:00.' },
        cron: { type: 'string', description: 'For "every": minute hour day-of-month month day-of-week.' },
        then: { type: 'string', description: 'The task that runs when this one ends, by its id, or "" for none.' },
        compactAfter: { type: 'boolean', description: 'For a prompt: compact this conversation once its run is over, before any next task runs. Off unless the user asks.' },
        description: { type: 'string', description: 'A short label the user sees on the task.' },
        enabled: { type: 'boolean', description: 'On or off.' },
      },
      required: ['id'],
    },
  };
}

function cancelTool(ctx, session) {
  return {
    name: CANCEL_TOOL,
    description: 'Remove a scheduled task from this conversation, by its id (the list is in schedule_task).',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The task to remove, by its id from list_tasks.' } },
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
  // Reading the agents in full (D446): wherever ask_agent is offered, no tick,
  // as asking one needs none.
  const readAgents = listAgentsTool(ctx, session, { delegated, provider });
  if (readAgents) out.push(readAgents);
  if (session.autoAgents === true) {
    out.push(addAgentTool(ctx, session));
    // Change and remove only once there is something to.
    for (const tool of [updateAgentTool(ctx, session), removeAgentTool(ctx, session)]) {
      if (tool) out.push(tool);
    }
  }
  if (session.autoTasks === true && ctx.scheduler) {
    out.push(scheduleTool(ctx, session), timeTool());
    // Read, change and remove whenever scheduling is on (D462), with or
    // without a task yet: the tools stay the same from one reset to the next.
    for (const tool of [listTool(ctx, session), updateTool(ctx, session), cancelTool(ctx, session)]) {
      if (tool) out.push(tool);
    }
  }
  // Memory (D399): on unless the Memory tab turned it off.
  out.push(...memoryTools(ctx, session));
  // Skills (D618): on unless the Skills tab turned it off.
  if (skillsOffered(session)) out.push(manageSkillsTool());
  // Wherever something can draw for this chat (D378, D385): its own provider,
  // or the key its Settings chose. No tick: asking for a picture is asking
  // for this, and the Tools tab only says whether it is offered.
  const pictures = pictureRoute(ctx, session, provider);
  // A drawboard's Generator sections draw instead, each its own model (D441),
  // whether or not the chat itself draws; else this chat's pictures listed by
  // path, for a picture plus a prompt (D408).
  const board = provider?.supportsTools ? boardImageTool(ctx, session, provider) : null;
  if (board) out.push(board);
  else if (pictures.offered) out.push(imageTool(pictures.imageProvider, { pictures: conversationPictures(session), model: pictures.model }));
  // Putting a Tray picture on the board, and choosing what is ticked (D441).
  // The drawboard from the chat (D452), behind the Tools tab's tick: read
  // this board or another's, and change this one.
  out.push(...boardChatTools(ctx, session));
  out.push(...boardMakeTools(ctx, session));
  out.push(...boardTools(ctx, session));
  // Files made into one download (D390): offered wherever this chat could run
  // commands, shown in the Tools tab without a tick.
  // Files shown in the chat where they are, unread by the model (D392): the
  // same gate, since it reads the disk.
  // With `see` where this chat's model reads pictures (D418).
  if (packOffered(ctx, provider).offered) {
    out.push(packTool(), showTool({ see: canSee(provider), pictures: canSee(provider) ? conversationPictures(session) : [], limits: pictureLimits(provider) }));
  }
  // Pictures sent to the chat's own model to look at (D429): wherever it reads
  // pictures. No tick, as for generate_image: it reads only where that does.
  if (readyOffered(provider).offered) out.push(readyTool({ provider, pictures: conversationPictures(session) }));
  return out;
}

/** Why this chat cannot draw right now, as the model is told it (D385). */
export function pictureRefusal(route) {
  return {
    off: 'Pictures are switched off in this conversation\'s Settings.',
    no_model: 'This conversation has no model.',
    no_tools: 'This conversation\'s model cannot call tools.',
    cannot_draw: 'This conversation\'s model cannot make pictures; a picture model can be chosen in its Settings.',
    none_ticked: `No picture model is ticked on ${route.label ?? 'this key'}.`,
    gone: `${route.label ?? 'The key'} chosen for pictures is gone.`,
    unticked: `${route.model} is no longer ticked on ${route.label ?? 'its key'}.`,
    switched_off: `${route.label ?? 'The key'} chosen for pictures is switched off on its card in Model → Keys.`,
  }[route.reason] ?? 'Pictures cannot be made here.';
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
export function createHouseCalls(ctx, { turn, sessionId, refresh = () => {}, provider = null, asked = () => '', delegated = null }) {
  let added = 0;

  const call = (name, input, fn) => {
    const jobId = `h-${randomUUID()}`;
    // Whole (D411; was cut at 300 characters): the open card shows every
    // field the model sent, the prompt and the paths included. The folded line
    // still ends in an ellipsis, by its CSS. Capped only against a runaway.
    const command = `${name} ${capped(JSON.stringify(input ?? {}), COMMAND_MAX)}`;
    turn.emit({ type: 'tool_started', jobId, command });
    // `extra` rides on the end event: a picture's record (D378). `images`
    // ride on the result only, to the model, never on an event (D418).
    const done = (payload, note, extra = {}, images = null) => {
      const ok = ['added', 'created', 'scheduled', 'listed', 'updated', 'removed', 'shown', 'sent', 'written', 'read'].includes(payload.status);
      const output = JSON.stringify(payload, null, 2);
      // The answer drawn in the card as a command's output is, and carried on
      // the end for the record, which has no job to read it from.
      turn.emit({ type: 'tool_output', jobId, stream: 'stdout', text: output });
      turn.emit({ type: 'tool_finished', jobId, exitCode: ok ? 0 : 1, note, output, ...extra });
      log.info('house_tool', { tool: name, sessionId, status: payload.status });
      return { content: output, isError: !ok, ...(images?.length ? { images } : {}) };
    };
    return fn(done, jobId);
  };

  async function addAgent(input) {
    return call(ADD_AGENT_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session) return done({ status: 'missing', detail: 'This conversation is gone.' }, 'Not added');
      if (session.autoAgents !== true) return done({ status: 'refused', detail: 'Adding agents is switched off for this conversation.' }, 'Not added');
      const { maxAttached } = agentLimits(ctx.config);
      const rows = rowsOf(session);
      if (rows.length >= maxAttached) {
        return done({ status: 'limit', detail: `This conversation already has ${maxAttached} agents.` }, 'Not added: the agents are full');
      }
      const title = typeof input?.title === 'string' ? input.title.trim() : '';
      // The mode says which. Without one it is a new conversation, unless the
      // call names only an existing one (D350). A call that passes both used
      // to be refused, and a model asked for "a new agent" often fills
      // `conversation` too (D342).
      const named = typeof input?.conversation === 'string' && input.conversation.trim() !== '';
      const mode = input?.mode === 'attach' || input?.mode === 'create'
        ? input.mode
        : (!title && named ? 'attach' : 'create');
      const asked = mode === 'attach' && typeof input?.conversation === 'string' ? input.conversation.trim() : '';
      const wanted = asked ? (findConversation(ctx, session, asked)?.id ?? asked) : '';
      if (mode === 'attach' && !wanted) {
        return done({ status: 'refused', detail: 'To attach, pass `conversation`: an id from the list. To make a new one, pass `mode: "create"` and a `title`.' }, 'Not added');
      }
      if (mode === 'create' && !title) {
        return done({ status: 'refused', detail: 'To create one, pass `mode: "create"` with its `title` and an `instruction`.' }, 'Not added');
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
      ctx.sessions.update(session.id, writeRows(session, next));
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
      const kind = input?.kind === 'command' || input?.kind === 'ping' ? input.kind : 'prompt';
      const when = ['at', 'every', 'next'].includes(input?.when) ? input.when : null;
      if (!when) return done({ status: 'refused', detail: '`when` must be "at", "every" or "next".' }, 'Not scheduled');
      const after = typeof input?.after === 'string' ? input.after.trim() : '';
      if (when === 'next' && !after) return done({ status: 'refused', detail: 'A "next" task needs `after`: the id of the task it runs after.' }, 'Not scheduled: after what?');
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
      const verdict = kind === 'command' ? commandVerdict(ctx, provider, input?.text) : null;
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
          after: when === 'next' ? after : null,
          // Compact after (D619): a prompt's, when the model was asked for it.
          compactAfter: kind === 'prompt' && input?.compactAfter === true,
          // A command the model adds runs only where its run_shell would
          // run it unattended (D479); anywhere else it waits for the user.
          enabled: kind !== 'command' || verdict.unattended,
          armedBy: verdict?.unattended ? { by: 'model', origin: verdict.origin } : null,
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
      const where = taskWhenWords(task);
      return done({
        status: 'scheduled',
        id: task.id,
        kind: task.kind,
        when: task.when,
        ...(task.when === 'at' ? { at: localStamp(task.at) } : task.when === 'every' ? { cron: task.cron } : { after: task.after }),
        next,
        enabled: task.enabled,
        ...(task.kind === 'command'
          ? {
            detail: task.enabled
              ? 'Saved switched on: the shell settings let this command run without asking, so it runs at its time (checked again then).'
              : `Saved switched off. ${offBecause(verdict?.mode)}, so it runs only after the user turns it on in the Scheduler tab.`,
          }
          : {}),
      }, `Scheduled ${task.kind === 'command' ? (task.enabled ? 'command (on: the shell mode lets it run)' : 'command (off until you turn it on)') : task.kind} · ${where}`);
    });
  }

  async function listAgents(input) {
    return call(LIST_AGENTS_TOOL, input, async (done) => {
      const session = ctx.sessions.get(sessionId);
      if (!session) return done({ status: 'missing', detail: 'This conversation is gone.' }, 'Not listed');
      const names = Array.isArray(input?.agents) ? input.agents.filter((n) => typeof n === 'string') : null;
      const agents = agentReads(ctx, session, names);
      if (!agents.length) {
        return done({ status: 'missing', detail: names?.length ? `No agent ${names.join(', ')} is switched on here.` : 'This conversation has no agents switched on.' }, 'Not listed');
      }
      return done({ status: 'listed', count: agents.length, agents }, `Listed ${agents.length} agent${agents.length === 1 ? '' : 's'}`);
    });
  }

  async function currentTime(input) {
    return call(TIME_TOOL, input, async (done) => {
      const now = Date.now();
      return done({
        status: 'now',
        now: localStamp(now),
        weekday: new Date(now).toLocaleDateString('en-US', { weekday: 'long' }),
        timeZone: zoneName(now),
        note: 'Times for schedule_task and update_task are in this time zone.',
      }, 'Read the time');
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
      let passed = null;
      if (given('kind')) {
        if (!['prompt', 'ping', 'command'].includes(input.kind)) return done({ status: 'refused', detail: '`kind` must be "prompt", "ping" or "command".' }, 'Not changed');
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
        if (!['at', 'every', 'next'].includes(input.when)) return done({ status: 'refused', detail: '`when` must be "at", "every" or "next".' }, 'Not changed');
        patch.when = input.when;
      }
      if (given('then')) {
        if (typeof input.then !== 'string') return done({ status: 'refused', detail: '`then` must be a task id, or "" for none.' }, 'Not changed');
        patch.then = input.then.trim() || null;
      }
      if (given('at')) {
        const at = parseTaskTime(input.at);
        if (at === null) return done({ status: 'invalid_time', detail: 'Give `at` as a local time like 2026-10-14T09:00.' }, 'Not changed: no time');
        // Saved as the Scheduler tab saves it (D594): it never runs at it.
        if (at <= Date.now()) passed = `${localStamp(at)} has already passed (it is ${localStamp(Date.now())} now), so the task is saved but will not run at it. Give a later time for it to run, or the user can press Send now.`;
        patch.at = at;
      }
      if (given('cron')) patch.cron = input.cron;
      if (given('compactAfter')) {
        if (typeof input.compactAfter !== 'boolean') return done({ status: 'refused', detail: '`compactAfter` must be true or false.' }, 'Not changed');
        patch.compactAfter = input.compactAfter;
      }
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
      // A command switched on was switched on as it stood: what it runs,
      // where, and when. Any of those changing is decided again (D479).
      const differs = (key, value) => value !== undefined && value !== (task[key] ?? null);
      const armedChange = kind === 'command' && (
        kind !== task.kind
        || differs('text', patch.text)
        || differs('shell', patch.shell)
        || differs('when', patch.when)
        || (patch.at !== undefined && Math.floor(patch.at / 1_000) * 1_000 !== task.at)
        || differs('cron', patch.cron)
      );
      // On after this change, and switched on or changed by the model: its
      // yes, where the shell mode for it lets the command run unattended. A
      // command the user switched on and the model leaves as it is stays theirs.
      const wasOn = task.kind === 'command' && task.enabled !== false;
      const on = patch.enabled ?? (task.enabled !== false);
      let armedBy = wasOn && !armedChange ? (task.armedBy ?? null) : null;
      let switchedOff = false;
      let verdict = null;
      if (kind === 'command' && on && (armedChange || !wasOn)) {
        verdict = commandVerdict(ctx, provider, patch.text ?? task.text);
        if (verdict.unattended) armedBy = { by: 'model', origin: verdict.origin };
        else if (patch.enabled === true) {
          return done({ status: 'refused', detail: `${offBecause(verdict.mode)}, so only the user can turn it on, in the Scheduler tab.` }, 'Not changed: only you can turn this command on');
        } else {
          patch.enabled = false;
          switchedOff = task.enabled !== false;
        }
      }

      let fresh;
      try {
        fresh = ctx.scheduler.update(task.id, patch, { by: 'model', armedBy });
      } catch (err) {
        if (err instanceof SchedulerError) return done({ status: err.code, detail: err.message }, 'Not changed');
        throw err;
      }
      refresh();
      const where = taskWhenWords(fresh);
      return done({
        status: 'updated',
        ...taskRead(fresh),
        ...(switchedOff || passed
          ? { detail: [passed, switchedOff ? `The command changed and ${offBecause(verdict?.mode).replace(/^The/, 'the').replace(/^Running/, 'running')}, so it is switched off. It runs again only after the user turns it on in the Scheduler tab.` : null].filter(Boolean).join(' ') }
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

  /** This conversation, with adding agents switched on, and its rows; or why not. */
  const agentRows = (verb) => {
    const session = ctx.sessions.get(sessionId);
    if (!session) return { refused: { status: 'missing', detail: 'This conversation is gone.' } };
    if (session.autoAgents !== true) {
      return { refused: { status: 'refused', detail: `${verb} agents is switched off for this conversation.` } };
    }
    return { session, rows: rowsOf(session) };
  };
  /** The row an `agent` name points at, by the same numbering `ask_agent` uses. */
  const rowOf = (session, rows, name) => {
    const agent = attachedAgents(ctx, session).find((a) => a.name === name);
    return agent ? { agent, index: rows.findIndex((r) => r.id === agent.id) } : null;
  };
  const saveRows = async (session, next) => {
    const metaAtBefore = session.metaAt;
    ctx.sessions.update(session.id, writeRows(session, next));
    await announceSettings(ctx, session.id, metaAtBefore);
    refresh();
    return attachedAgents(ctx, ctx.sessions.get(session.id));
  };

  async function updateAgent(input) {
    return call(UPDATE_AGENT_TOOL, input, async (done) => {
      const { session, rows, refused } = agentRows('Changing');
      if (refused) return done(refused, 'Not changed');
      const name = typeof input?.agent === 'string' ? input.agent.trim() : '';
      const found = rowOf(session, rows, name);
      if (!found) {
        return done({ status: 'missing', detail: `No agent ${name || '(none given)'} here.`, agents: attachedAgents(ctx, session).map((a) => a.name) }, 'Not changed');
      }
      const row = { ...rows[found.index] };
      const changed = [];

      const asked = typeof input?.conversation === 'string' ? input.conversation.trim() : '';
      if (asked && asked !== row.id) {
        const target = findConversation(ctx, session, asked);
        if (!target) return done({ status: 'missing', detail: `No conversation ${asked} to point it at.` }, 'Not changed');
        if (target.id === session.id) return done({ status: 'refused', detail: 'A conversation cannot be its own agent.' }, 'Not changed');
        const taken = rows.findIndex((r) => r.id === target.id);
        if (taken !== -1) {
          return done({ status: 'already_attached', agent: agentName(taken), detail: `That conversation is attached already, as ${agentName(taken)}.` }, 'Not changed');
        }
        row.id = target.id;
        changed.push('conversation');
      }

      if (input?.own_model === true) {
        if (row.provider || row.model) changed.push('model');
        row.provider = null;
        row.model = null;
        delete row.effort;
        delete row.cacheTtl;
      } else if (input?.provider || input?.model) {
        const providerName = typeof input?.provider === 'string' && input.provider.trim()
          ? input.provider.trim()
          : (row.provider ?? found.agent.child.provider ?? null);
        if (!providerName) return done({ status: 'refused', detail: 'Name the `provider` of the model.' }, 'Not changed');
        const offered = modelChoices(ctx).find((m) => m.provider === providerName);
        if (!offered) return done({ status: 'refused', detail: `No working provider named "${providerName}".`, providers: modelChoices(ctx).map((m) => m.provider) }, 'Not changed');
        const model = typeof input?.model === 'string' && input.model.trim() ? input.model.trim() : null;
        if (model && offered.models.length && !offered.models.includes(model)) {
          return done({ status: 'refused', detail: `${providerName} does not offer "${model}".`, models: offered.models }, 'Not changed');
        }
        if (row.provider !== providerName || (row.model ?? null) !== model) {
          // A rung and a cache length belong to the model they were set for.
          delete row.effort;
          delete row.cacheTtl;
          changed.push('model');
        }
        row.provider = providerName;
        row.model = model;
      }

      if (!changed.length) {
        return done({ status: 'refused', detail: 'Nothing to change: pass `conversation`, a `provider` and `model`, or `own_model: true`.' }, 'Not changed');
      }
      const next = rows.map((r, i) => (i === found.index ? row : r));
      const agents = await saveRows(session, next);
      const now = agents.find((a) => a.id === row.id);
      const answers = row.provider ? `${row.model ?? 'its default model'} via ${row.provider}` : 'its own model';
      return done({
        status: 'updated',
        agent: now?.name ?? name,
        changed,
        conversation: { id: row.id, title: now?.child.title ?? null },
        model: answers,
      }, `Changed agent ${now?.name ?? name} · ${oneLine(now?.child.title ?? '', 50)} · ${answers}`);
    });
  }

  async function removeAgent(input) {
    return call(REMOVE_AGENT_TOOL, input, async (done) => {
      const { session, rows, refused } = agentRows('Removing');
      if (refused) return done(refused, 'Not removed');
      const name = typeof input?.agent === 'string' ? input.agent.trim() : '';
      const found = rowOf(session, rows, name);
      if (!found) {
        return done({ status: 'missing', detail: `No agent ${name || '(none given)'} here.`, agents: attachedAgents(ctx, session).map((a) => a.name) }, 'Not removed');
      }
      // Off the tab only. The conversation stays, history and all.
      const agents = await saveRows(session, rows.filter((_, i) => i !== found.index));
      return done({
        status: 'removed',
        agent: name,
        conversation: { id: found.agent.id, title: found.agent.child.title, kept: true },
        agents: agents.map((a) => ({ name: a.name, title: a.child.title })),
      }, `Removed agent ${name} · ${oneLine(found.agent.child.title, 60)} (the conversation is kept)`);
    });
  }

  /** A picture, made by the conversation's own provider or the key its Settings chose (D378, D385). */
  async function generateImage(input) {
    return call(IMAGE_TOOL, input, async (done) => {
      // Asked again at the call: a tick taken off since the turn began, or a
      // setting changed, is said rather than drawn through.
      const current = ctx.sessions?.get?.(sessionId);
      const workdir = sessionWorkdir(ctx.config, sessionId);
      const attached = conversationPictures(current, ATTACHED_ALLOWED).filter((p) => p.from === 'attached').map((p) => p.path);
      // A drawboard's sections, all at once (D441).
      if (boardImageTool(ctx, current, provider)) {
        const made = await makeBoardImages({ ctx, session: current, provider, input, signal: turn.signal, workdir, attached });
        if (made.image) log.info('board_images_made', { sessionId, count: made.madeImages?.length ?? 1 });
        return done(made.payload, made.note, made.image ? { image: made.image, ...(made.madeImages ? { madeImages: made.madeImages } : {}) } : {});
      }
      const route = pictureRoute(ctx, current, provider);
      if (!route.offered) {
        return done({ status: 'refused', detail: pictureRefusal(route) }, 'No picture');
      }
      // A picture plus a prompt (D408): the chat's own folder and the
      // pictures attached in it are usable references, as well as uploads
      // and downloads, and a board conversation's layers (D441).
      const { payload, image, madeImages, note } = await makeImage({
        provider: route.imageProvider, model: route.model, input, signal: turn.signal, home: ctx.config.home, sessionId,
        workdir, attached, board: sessionId,
        // Its effort, from Settings → Image (D656): the user's, not the model's.
        effort: current?.imageEffort ?? null,
      });
      if (image) log.info('image_made', { sessionId, bytes: image.bytes, model: image.model, edited: Boolean(image.edited), count: madeImages?.length ?? 1 });
      // In a board conversation, every picture made goes to its Tray (D441).
      trayPictures(ctx, sessionId, (madeImages ?? (image ? [image] : [])).map((p) => ({
        stored: p.stored, path: p.path, name: p.name, mediaType: p.mediaType, bytes: p.bytes, width: p.width ?? null, height: p.height ?? null,
        section: null, model: p.model ?? route.model, provider: route.label ?? route.provider, prompt: typeof input?.prompt === 'string' ? input.prompt : '',
        seconds: payload.seconds ?? null, cost: Number.isFinite(payload.cost) ? payload.cost : null, references: [],
      })));
      // Several (D436): every one rides on the run, the first as `image` too.
      return done(payload, note, image ? { image, ...(madeImages ? { madeImages } : {}) } : {});
    });
  }

  /** Files made into one download, in `.aida/downloads/` (D390). */
  async function pack(input) {
    return call(PACK_TOOL, input, async (done, jobId) => {
      // Asked again at the call: execution switched off since the turn began.
      if (!packOffered(ctx, provider).offered) {
        return done({ status: 'refused', detail: 'Running commands is switched off in the Tools tab, so files are not read or packed.' }, 'Nothing packed');
      }
      const { payload, pack: made, note } = await packFiles({
        input,
        home: ctx.config.home,
        sessionId,
        signal: turn.signal,
        // How far it has got, for the card while it runs.
        onProgress: (p) => turn.emit({ type: 'pack_progress', jobId, ...p }),
      });
      if (made) log.info('pack_made', { sessionId, bytes: made.bytes, files: made.files, kind: made.kind, skipped: made.skipped });
      return done(payload, note, made ? { pack: made } : {});
    });
  }

  /** Files shown in the chat from where they are; the model sees the pictures only when it asks (D392, D418). */
  async function show(input) {
    return call(SHOW_TOOL, input, async (done) => {
      if (!packOffered(ctx, provider).offered) {
        return done({ status: 'refused', detail: 'Running commands is switched off in the Tools tab, so files are not read or shown.' }, 'Nothing shown');
      }
      const { payload, shown, note, images } = await showFiles({ input, home: ctx.config.home, canSee: canSee(provider), limits: pictureLimits(provider) });
      if (shown) {
        rememberShown(sessionId, shown.files);
        log.info('files_shown', { sessionId, files: shown.files.length, kinds: [...new Set(shown.files.map((f) => f.kind))], seen: images?.length ?? 0 });
      }
      return done(payload, note, shown ? { shown } : {}, images);
    });
  }

  /** Pictures sent to the chat's own model to look at, in this turn (D429). */
  async function ready(input) {
    return call(READY_TOOL, input, async (done) => {
      if (!readyOffered(provider).offered) {
        return done({ status: 'refused', detail: 'This conversation\'s model does not read pictures.' }, 'No pictures sent');
      }
      const current = ctx.sessions?.get?.(sessionId);
      const { payload, shown, note, images } = await readyImages({
        input, home: ctx.config.home, provider, sessionId,
        workdir: sessionWorkdir(ctx.config, sessionId),
        attached: conversationPictures(current, ATTACHED_ALLOWED).filter((p) => p.from === 'attached').map((p) => p.path),
        // A board conversation's layers and masks, to look at (D441).
        board: sessionId,
      });
      if (shown) {
        rememberShown(sessionId, shown.files);
        log.info('pictures_ready', { sessionId, sent: images?.length ?? 0, notSent: payload.notSent?.length ?? 0 });
      }
      return done(payload, note, shown ? { shown } : {}, images);
    });
  }

  /** The drawboard's tools (D441, D452): each answers `{ payload, note, images }`. */
  // The Tools tab's tick is read again at the call, as memory's is (D452).
  const boardGate = (name, act) => (input) => call(name, input, async (done) => {
    const current = ctx.sessions?.get?.(sessionId);
    if (current?.autoBoard !== true) return done({ status: 'refused', detail: 'The drawboard tools are switched off for this conversation (Tools tab).' }, 'Not done');
    const { payload, note, images } = await act(ctx, sessionId, input, provider);
    return done(payload, note, {}, images);
  });
  const boardPlace = boardGate(BOARD_PLACE_TOOL, placeOnBoard);
  const boardTick = boardGate(BOARD_TICK_TOOL, tickOnBoard);
  const boardActs = new Map([
    [BOARD_READ_TOOL, boardGate(BOARD_READ_TOOL, readBoardFor)],
    [BOARD_LAYER_TOOL, boardGate(BOARD_LAYER_TOOL, changeLayer)],
    [BOARD_GENERATOR_TOOL, boardGate(BOARD_GENERATOR_TOOL, changeGenerator)],
    [BOARD_SIZE_TOOL, boardGate(BOARD_SIZE_TOOL, changeSize)],
    [BOARD_TRAY_TOOL, boardGate(BOARD_TRAY_TOOL, changeTray)],
    [BOARD_ADD_TOOL, boardGate(BOARD_ADD_TOOL, addToBoard)],
    [BOARD_DRAW_TOOL, boardGate(BOARD_DRAW_TOOL, drawOnBoard)],
    [BOARD_EXPORT_TOOL, boardGate(BOARD_EXPORT_TOOL, exportBoard)],
    [BOARD_SPLIT_TOOL, boardGate(BOARD_SPLIT_TOOL, splitLayer)],
    [BOARD_MAPS_TOOL, boardGate(BOARD_MAPS_TOOL, makeMaps)],
  ]);

  /**
   * `write_handover` (D525): the parent writes what an agent needs, as a
   * `.md` in its own folder, before `ask_agent`. Shown in the turn as a file
   * card, whatever the Tools tab says about show_files: it is what the agent
   * was given, and the person reads it there.
   */
  async function writeHandover(input) {
    return call(WRITE_HANDOVER, { agent: input?.agent, chars: typeof input?.markdown === 'string' ? input.markdown.length : 0 }, async (done) => {
      const session = ctx.sessions.get(sessionId);
      const agent = typeof input?.agent === 'string' ? input.agent.trim() : '';
      const markdown = typeof input?.markdown === 'string' ? input.markdown.trim() : '';
      const found = session ? attachedAgents(ctx, session).find((a) => a.name === agent && !a.off) : null;
      if (!found) return done({ status: 'refused', detail: `No agent "${agent}" is on: write the handover for one ask_agent lists.` }, 'No handover written');
      if (!markdown) return done({ status: 'refused', detail: '`markdown` is empty: put in everything the agent needs for the task.' }, 'No handover written');
      const dir = sessionWorkdir(ctx.config, sessionId);
      if (!dir) return done({ status: 'refused', detail: 'This conversation has no folder to keep a handover in.' }, 'No handover written');
      const saved = saveHandover(dir, { id: newHandoverId(dir, agent), text: `${markdown}\n` });
      const { shown } = await showFiles({ input: { paths: [saved.path] }, home: ctx.config.home });
      if (shown) rememberShown(sessionId, shown.files);
      log.info('handover_written', { sessionId, agent, chars: saved.chars });
      return done({
        status: 'written',
        handover: saved.id,
        agent,
        path: saved.path,
        chars: saved.chars,
        detail: `Now call ask_agent with agent "${agent}", handover "${saved.id}" and a one-line task. The user sees this file in the chat.`,
      }, `Handover for ${agent} · ${saved.chars.toLocaleString('en-US')} characters`, shown ? { shown } : {});
    });
  }

  /**
   * `read_handover` (D525), in a turn working on another conversation's task:
   * the handover it was given, from the parent's folder, part by part. Parts
   * an `agy` model can see whole (D524), else up to 100,000 characters.
   */
  async function readGivenHandover(input) {
    return call(READ_HANDOVER, input, async (_done, jobId) => {
      const given = delegated?.handover;
      const id = String(input?.id ?? '').trim().replace(/\.md$/i, '');
      const answer = (result, note) => {
        turn.emit({ type: 'tool_finished', jobId, exitCode: result.isError ? 1 : 0, note, output: result.content.length > 600 ? `${result.content.slice(0, 600)}…` : result.content });
        log.info('house_tool', { tool: READ_HANDOVER, sessionId, status: result.isError ? 'refused' : 'read' });
        return result;
      };
      if (!given?.dir || !given.id) return answer({ content: 'No handover was given to this turn.', isError: true }, 'No handover');
      if (id !== given.id) return answer({ content: `Read the handover this task gave you: id "${given.id}".`, isError: true }, 'Not this handover');
      const result = readHandover(given.dir, input, { partChars: provider?.type === 'agy' ? AGY_PART_CHARS : PART_CHARS });
      const part = Number.isInteger(input?.part) ? input.part : 1;
      return answer(result, result.isError ? 'Not read' : `Read the handover · part ${part}`);
    });
  }

  // `asked`: what the user said this turn, which may name the summary to refine (D484).
  const memory = createMemoryCalls(ctx, { sessionId, call, refresh, asked });
  const skillCalls = createSkillCalls(ctx, { sessionId, call });
  // A note to the conversation that gave this turn its task (D487).
  const tellParent = createTellParent(ctx, { sessionId, delegated, call });

  return {
    /** Run a house tool by name, or null when the name is not one. */
    run(name, input) {
      const remembered = memory.run(name, input);
      if (remembered) return remembered;
      const skilled = skillCalls.run(name, input);
      if (skilled) return skilled;
      if (name === TELL_PARENT_TOOL) return tellParent(input);
      if (name === WRITE_HANDOVER) return writeHandover(input);
      if (name === READ_HANDOVER) return readGivenHandover(input);
      if (name === SHOW_TOOL) return show(input);
      if (name === READY_TOOL) return ready(input);
      if (name === IMAGE_TOOL) return generateImage(input);
      if (name === BOARD_PLACE_TOOL) return boardPlace(input);
      if (name === BOARD_TICK_TOOL) return boardTick(input);
      if (boardActs.has(name)) return boardActs.get(name)(input);
      if (name === PACK_TOOL) return pack(input);
      if (name === ADD_AGENT_TOOL) return addAgent(input);
      if (name === UPDATE_AGENT_TOOL) return updateAgent(input);
      if (name === REMOVE_AGENT_TOOL) return removeAgent(input);
      if (name === LIST_AGENTS_TOOL) return listAgents(input);
      if (name === SCHEDULE_TOOL) return scheduleTask(input);
      if (name === LIST_TOOL) return listTasks(input);
      if (name === TIME_TOOL) return currentTime(input);
      if (name === UPDATE_TOOL) return updateTask(input);
      if (name === CANCEL_TOOL) return cancelTask(input);
      return null;
    },
  };
}
