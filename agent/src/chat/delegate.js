import { randomUUID } from 'node:crypto';

import { DEFAULT_INSTRUCTION } from './default-instruction.js';
import { headlessBody, runHeadless } from './headless-turn.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { condense } from './compact-tools.js';
import { ensureWorkdir, sessionWorkdir } from '../sessions/workdir.js';
import { estimateTokens } from '../providers/tokenizer.js';
import { log } from '../logger.js';
import { SUB_IDS, accountSwitchedOff, switchedOffText } from '../subs/index.js';
import { accountHandle } from '../subs/accounts.js';
import { wantsCompact } from './auto-compact.js';
import { WRITE_HANDOVER, handoverFor, handoverText, writeHandoverTool } from './handover.js';

/**
 * Another conversation, asked as a subagent.
 *
 * **A conversation is already an agent.** It has a model, an instruction,
 * skills, tools, memory, a working directory and a history, so there is no
 * separate definition to write: a conversation names others in its `agents`
 * list, and its model is offered one tool, `ask_agent`, to hand any of them a
 * task. The call is an ordinary turn *in* the other conversation — written
 * there, answered there, visible there — and only the final reply comes back,
 * as the tool result. Everything the child read or ran on the way stays in the
 * child, which is the point: the parent's context pays for an answer, not for
 * the work.
 *
 * Four rules, each one a thing that otherwise goes wrong quietly:
 *
 *   - **Only a free conversation is asked.** One running a turn answers
 *     `busy` at once rather than queueing, so the parent's model is told and
 *     can decide; a queue would hold the parent's turn open on somebody else's
 *     work with nothing on screen saying why. Two exceptions: a conversation
 *     working as an agent is its parent's **while that task runs** (D444,
 *     D458), and that parent waits for it; and a summary being written after
 *     a task is nobody's, so every caller waits for it (D458).
 *   - **Depth one.** A turn running as a child is never offered `ask_agent`,
 *     so A asking B asking A is not a thing that can be built.
 *   - **Never more than the parent.** The child's tools are cut to the ones
 *     the parent's turn was offered, so attaching a conversation is not a way
 *     to reach a shell the parent was not given.
 *   - **A failure is an answer.** Every way this can go wrong returns a status
 *     the parent's model can read; nothing here throws into its turn.
 */

export const AGENT_TOOL_NAME = 'ask_agent';
/** Reads the agents `ask_agent` offers in full, to choose by (D446). */
export const LIST_AGENTS_TOOL = 'list_agents';

const TERMINAL = new Set(['done', 'stopped', 'failed']);
/**
 * How much of an agent's instruction the parent's model is shown: the first
 * line, cut here with an ellipsis. Exported so the instruction writer in
 * `routes/chat.js` asks for a first line that fits, from the same number.
 */
export const HINT_CHARS = 160;
const PROGRESS_EVERY_MS = 400;
/**
 * A reply longer than this is also written whole to a `.md` file in the asking
 * conversation's workdir, and its path comes back as `replyFile` (D341).
 *
 * The call's saved record keeps the reply whole (D343), so this is no longer
 * where the rest of a record is; it is a copy of a long answer kept beside the
 * conversation, for you, and for a reply cut to the room the turn has left.
 */
export const REPLY_FILE_CHARS = 30_000;
/**
 * The share of the asking turn's free room one reply may fill (D342). Not all
 * of it: the model still has to read the reply, answer, and maybe run more.
 */
export const REPLY_ROOM_SHARE = 0.5;

/**
 * The child's final answer: the text after its last command, not every round's
 * (D342).
 *
 * `text` is the whole turn joined, and `marks` are where it stood each time
 * the child started a command. What came before the last mark is the child
 * thinking aloud between commands, already in its own conversation; the
 * caller asked for the result. A turn whose last round wrote nothing (it ended
 * on a command, or was stopped) answers with the last block that said
 * something.
 */
export function finalAnswer(text, marks = []) {
  const whole = typeof text === 'string' ? text : '';
  const cuts = [0, ...marks.filter((m) => m > 0 && m < whole.length), whole.length];
  for (let i = cuts.length - 1; i > 0; i -= 1) {
    const block = whole.slice(cuts[i - 1], cuts[i]).trim();
    if (block) return block;
  }
  return '';
}

/**
 * The limits, with `config.agents` able to move each (D414).
 *
 * - `maxAttached`: agents one conversation may have (was 8).
 * - `maxRunning`: calls running at once on one subscription account — codex
 *   #m1 has its own, codex #m2 its own (was 3, for every call together).
 * - `maxRunningOther`: calls running at once on every other model together
 *   (a key, an endpoint, a local model). It follows `maxAttached` unless set.
 */
export function agentLimits(config) {
  const set = config?.agents ?? {};
  const whole = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
  const maxAttached = whole(set.maxAttached, 32);
  return {
    maxAttached,
    maxRunning: whole(set.maxRunning, 4),
    maxRunningOther: whole(set.maxRunningOther, maxAttached),
    // How long a child sits idle after a task before its summary (D458); 0
    // writes it right after every task, as before.
    idleCompactMs: Number.isInteger(set.idleCompactMs) && set.idleCompactMs >= 0 ? set.idleCompactMs : IDLE_COMPACT_MS,
  };
}

/** Ten minutes idle after a task, then the child's summary (D458). */
export const IDLE_COMPACT_MS = 10 * 60_000;

/**
 * Where a call is counted while it runs (D414): a subscription account by its
 * provider name (`codex`, `codex-2`), so each account has its own cap; any
 * other model in one shared count. `cap` is that count's limit and `said` how
 * a refusal names it.
 */
export function runningBucket(provider, limits) {
  if (SUB_IDS.has(provider?.type)) {
    const label = provider.label ?? provider.type;
    return { key: `sub:${provider.name}`, cap: limits.maxRunning, said: `${label} ${accountHandle(provider.name)}` };
  }
  return { key: 'other', cap: limits.maxRunningOther, said: 'models other than a subscription' };
}

/**
 * What a conversation is called when it is offered as a subagent: `#a1`,
 * `#a2`, `#a3`, by its row in the Agents tab.
 *
 * Derived, never stored. A handle made from the title needed a `-2` the
 * moment two titles matched and became `agent` for one with nothing in
 * `[a-z0-9]`; a row number is unique by construction and is the same number
 * the panel prints beside the row. The title and the hint still reach the
 * model in the tool's description, which is what it chooses by.
 *
 * Numbered by position in `session.agents`, not among the ones still there,
 * so a deleted conversation leaves a gap rather than renaming the rest.
 */
export function agentName(index) {
  return `#a${index + 1}`;
}

export function hintOf(child) {
  const instruction = typeof child.instruction === 'string' && child.instruction.trim()
    ? child.instruction
    : DEFAULT_INSTRUCTION;
  const first = instruction.trim().split('\n')[0].trim();
  return first.length > HINT_CHARS ? `${first.slice(0, HINT_CHARS - 1)}…` : first;
}

/**
 * The attached conversations that still exist, each with its handle.
 *
 * A deleted or hidden conversation drops out here rather than failing a call:
 * the tool's list is built from this, so the model is never offered a name
 * that cannot answer.
 */
export function attachedAgents(ctx, session) {
  const list = Array.isArray(session?.agents) ? session.agents : [];
  const out = [];
  list.forEach((entry, index) => {
    if (!entry?.id || entry.id === session.id) return;
    const child = ctx.sessions?.get(entry.id);
    if (!child) return;
    out.push({
      id: entry.id,
      provider: entry.provider ?? null,
      model: entry.model ?? null,
      effort: entry.effort ?? null,
      cacheTtl: entry.cacheTtl ?? null,
      off: entry.off === true,
      child,
      name: agentName(index),
      hint: hintOf(child),
    });
  });
  return out;
}

/** Which model an attached conversation answers with, in words. */
function modelLabel(agent) {
  if (agent.provider) return `${agent.model ?? 'its default model'} via ${agent.provider}`;
  if (agent.child.provider) return `${agent.child.model ?? 'its default model'} via ${agent.child.provider}`;
  return 'no model chosen yet';
}

/**
 * The `ask_agent` definition for a turn, or null when it has nothing to offer.
 *
 * Null for a child turn, always — that is the whole of the depth rule — and
 * for a model that cannot call a tool, which could only describe the call.
 */
export function agentTool(ctx, session, { delegated = false, provider = null } = {}) {
  if (delegated || !session || !provider?.supportsTools) return null;
  // Only the ones switched on. Each keeps its row's name, so with #a2 off the
  // model is offered #a1 and #a3, and "#a3" earlier in the transcript is still
  // the same conversation.
  const agents = attachedAgents(ctx, session).filter((a) => !a.off);
  if (agents.length === 0) return null;
  const listed = agents
    .map((a) => `- ${a.name}: "${a.child.title}" — ${a.hint} (${modelLabel(a)})`)
    .join('\n');
  return {
    name: AGENT_TOOL_NAME,
    description:
      'Hand a task to another of the user\'s conversations and get its answer back. '
      + 'Each is a separate conversation with its own model, instructions, tools and history: '
      + 'it does the task in its own context, which this conversation never sees, and returns '
      + 'only its final answer. Use one when the task fits it, or when the user asks for it by name. '
      + 'One running a turn of its own, being compacted, or working on another conversation\'s task is '
      + 'waited for in its queue, shown in this conversation\'s Queue (D528, D577). '
      + 'Set `queue` to true when you do not need the answer to go on: the task joins that agent\'s queue, '
      + 'this call returns at once, and the answer comes back to this conversation later as a message of '
      + 'its own, with a turn to handle it. Queue several to have them work while you do. '
      + `When the line below is not enough to choose by, ${LIST_AGENTS_TOOL} reads each one's `
      + 'whole instruction and memory.\n\nAvailable:\n'
      + listed,
    input_schema: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          enum: agents.map((a) => a.name),
          description: 'Which conversation to ask.',
        },
        task: {
          type: 'string',
          description: 'The task in one line. Everything it needs goes in the handover.',
        },
        handover: {
          type: 'string',
          description: `The id ${WRITE_HANDOVER} returned for this agent. Required: write the handover first.`,
        },
        queue: {
          type: 'boolean',
          description: 'True: queue it and go on without waiting; its answer arrives later as its own message (D459). Leave out to wait for the answer.',
        },
      },
      required: ['agent', 'task', 'handover'],
    },
  };
}

/**
 * `write_handover` (D525), offered exactly where `ask_agent` is, for the
 * same agents: every hand-off goes through a handover the parent writes.
 */
export function handoverWriteTool(ctx, session, { delegated = false, provider = null } = {}) {
  if (!agentTool(ctx, session, { delegated, provider })) return null;
  return writeHandoverTool(attachedAgents(ctx, session).filter((a) => !a.off).map((a) => a.name));
}

/**
 * The `list_agents` definition (D446), offered exactly where `ask_agent` is:
 * the agents' whole instructions and memories, read when the parent's model
 * chooses, not carried in `ask_agent`'s description. That description is
 * part of the tools every round sends ahead of the cached prompt, and an
 * agent's memory changes on each of its compactions: in the description, each
 * would cost the parent its cache; here, nothing until it is read.
 */
export function listAgentsTool(ctx, session, { delegated = false, provider = null } = {}) {
  if (delegated || !session || !provider?.supportsTools) return null;
  const agents = attachedAgents(ctx, session).filter((a) => !a.off);
  if (agents.length === 0) return null;
  return {
    name: LIST_AGENTS_TOOL,
    description:
      `Read the agents ${AGENT_TOOL_NAME} can ask, in full, to choose which fits a task: each one's `
      + 'title, whole instruction, its own memory (the summary of its conversation so far and '
      + 'its notes), its shared memory when that differs from yours, and whether it is free now. '
      + 'Pass `agents` to read only some.',
    input_schema: {
      type: 'object',
      properties: {
        agents: {
          type: 'array',
          items: { type: 'string', enum: agents.map((a) => a.name) },
          description: 'Which to read. Leave it out for all of them.',
        },
      },
    },
  };
}

/** Whether an agent can be asked now, in words, for `list_agents`. */
function agentState(ctx, session, id) {
  const state = runningCalls(ctx);
  const held = state.holds.get(id);
  if (held?.parent === session.id) return 'working for you';
  if (held) return `busy: working as an agent for "${workingFor(ctx, id)?.title ?? 'another conversation'}"`;
  // A summary is nobody's (D458): asking now waits for it, which takes seconds.
  if (state.summaries.has(id)) return 'free once its summary is written; asking now waits for it';
  if (isClaimed(ctx, id) || !isFree(ctx, id)) return 'busy: running a turn of its own; asking now waits in its queue';
  return 'free';
}

/**
 * The agents as `list_agents` hands them back (D446): the ones `ask_agent`
 * offers, or those of them `names` asks for. Memory is what each one's own
 * turns are sent: its short-term memory whole, and long-term memory only
 * where it differs from the asker's, since that list is shared. Nothing is
 * cut (D447), and the model is left out: it does not say what an agent is for.
 */
export function agentReads(ctx, session, names = null) {
  const wanted = Array.isArray(names) && names.length ? new Set(names) : null;
  const agents = attachedAgents(ctx, session).filter((a) => !a.off && (!wanted || wanted.has(a.name)));
  const mine = ctx.sessions?.memoryFor?.(session.id)?.long ?? '';
  return agents.map((a) => {
    const own = typeof a.child.instruction === 'string' && a.child.instruction.trim() ? a.child.instruction.trim() : '';
    const memory = ctx.sessions?.memoryFor?.(a.id) ?? { long: '', short: '' };
    return {
      agent: a.name,
      title: a.child.title ?? '',
      state: agentState(ctx, session, a.id),
      instruction: own || `(none of its own; the default) ${DEFAULT_INSTRUCTION.trim()}`,
      memory: memory.short || '(none)',
      sharedMemory: memory.long === mine ? 'the same as yours' : (memory.long || '(none)'),
    };
  });
}

/**
 * A child's summary after a task (D365), written by nobody's call (D458).
 *
 * While it is written the child belongs to no parent: every caller waits for
 * it (`settling`, or `idle_compacting` for one the idle countdown started),
 * and no one can stop it: a stop ends a caller's wait, not the summary. When
 * it ends, whichever waiting call claims the child first runs; the rest find
 * that task running. With the child's own model, or with the one that last
 * answered when it has none. A failure is logged and leaves the child as it
 * was; "nothing to compact" is not one. Never rejects.
 */
function summarise(ctx, state, childId, kind, { compact, writer }) {
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  const entry = { kind, ended };
  state.summaries.set(childId, entry);
  state.announce(childId);
  // Called in this same step, so the compaction lock is taken before
  // anything can slip into the child.
  let done;
  try {
    done = Promise.resolve(compact(childId, writer));
  } catch (err) {
    done = Promise.reject(err);
  }
  return done
    .then((result) => {
      if (result?.ok) log.info('agent_compacted', { sessionId: childId, kind, covers: result.replaced });
      else if (result?.error !== 'nothing_to_compact') log.warn('agent_compact_failed', { sessionId: childId, kind, error: result?.error ?? null, detail: result?.detail ?? null });
    })
    .catch((err) => log.warn('agent_compact_failed', { sessionId: childId, kind, message: err?.message }))
    .finally(() => {
      if (state.summaries.get(childId) === entry) state.summaries.delete(childId);
      state.announce(childId);
      end();
    });
}

/**
 * What follows a task the child finished (D458): a window at the scheduler's
 * line (`wantsCompact`, 70%) is summarised now; anything less waits for the
 * child to sit idle for `idleCompactMs`, so a parent asking again within it
 * finds the child as it left it, with no summary to wait for.
 */
function afterTask(ctx, state, childId, { compact, writer, usage, provider, model }) {
  const { idleCompactMs } = agentLimits(ctx.config);
  if (idleCompactMs === 0 || wantsCompact(usage, provider, model)) {
    cancelCountdown(state, childId);
    summarise(ctx, state, childId, 'settling', { compact, writer });
    return;
  }
  startCountdown(ctx, state, childId, idleCompactMs, { compact, writer });
}

/**
 * The idle countdown (D458): when it runs out with the child free, its
 * summary. A child doing anything when it runs out is left as it is; its next
 * finished task starts another. In memory only: a restart forgets it.
 */
function startCountdown(ctx, state, childId, ms, how) {
  const old = state.timers.get(childId);
  if (old) clearTimeout(old.timer);
  const timer = setTimeout(() => {
    if (state.timers.get(childId)?.timer !== timer) return;
    state.timers.delete(childId);
    const busy = !ctx.sessions?.get(childId) || state.holds.has(childId) || state.summaries.has(childId)
      || state.claimed.has(childId) || !isFree(ctx, childId);
    if (busy) {
      state.announce(childId);
      return;
    }
    summarise(ctx, state, childId, 'idle', how);
  }, ms);
  timer.unref?.();
  state.timers.set(childId, { at: Date.now() + ms, timer });
  state.announce(childId);
}

/** Drop a child's countdown, if it has one; whether it had. */
function cancelCountdown(state, childId) {
  const running = state.timers.get(childId);
  if (!running) return false;
  clearTimeout(running.timer);
  state.timers.delete(childId);
  state.announce(childId);
  return true;
}

/**
 * Any turn starting in a conversation cancels its idle countdown (D458): the
 * parent asking again, another parent, the person typing in it, a scheduled
 * task. The chat route calls this for every turn it starts.
 */
export function cancelIdleCompact(ctx, id) {
  const state = runningByCtx.get(ctx);
  return state ? cancelCountdown(state, id) : false;
}

/**
 * The summary side of a conversation as an agent (D458), for the Agents tab
 * and the Chat List: `{ compactAt }` while its idle countdown runs,
 * `{ summary: 'settling' | 'idle' }` while one is written, or null.
 */
export function summaryState(ctx, id) {
  const state = runningByCtx.get(ctx);
  if (!state) return null;
  const writing = state.summaries.get(id);
  if (writing) return { summary: writing.kind };
  const running = state.timers.get(id);
  return running ? { compactAt: running.at } : null;
}

/**
 * A conversation working as an agent for one parent (D444), **while that
 * parent's task runs** (D458): taken when the call goes for it, before the
 * slot, and let go when the task ends. In memory only: nothing of it is
 * saved, and a restart starts with none.
 *
 * Another conversation asking it meanwhile is answered `busy`. Its own parent
 * waits for it instead, and is first: a waiting call wakes when the hold
 * ends and takes the next one within a few microtasks, with nothing awaited
 * between, so a request arriving later cannot get in first.
 */
function holdFor(state, childId, parent) {
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  const held = { parent: parent.id, parentTitle: parent.title, ended, end };
  state.holds.set(childId, held);
  state.announce(childId);
  return held;
}

/**
 * Which conversation this one is working for as an agent (D445), or null:
 * for the Chat List's row. The parent's title as it is now, so a rename shows.
 */
export function workingFor(ctx, id) {
  const held = runningCalls(ctx).holds.get(id);
  if (!held) return null;
  return { id: held.parent, title: ctx.sessions?.get(held.parent)?.title ?? held.parentTitle ?? null };
}

/** End a hold, and wake whoever waits for it. */
function letGo(state, childId, held) {
  if (state.holds.get(childId) === held) {
    state.holds.delete(childId);
    state.announce(childId);
  }
  held.end();
}

/** Until `promise` settles, or `signal` aborts, whichever is first. */
function untilStopped(promise, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener('abort', resolve, { once: true });
    promise.finally(() => {
      signal.removeEventListener('abort', resolve);
      resolve();
    });
  });
}

/**
 * Held for a parent's task, or writing its summary after one (D444, D458):
 * the two states a conversation is in as an agent that `isFree` cannot see.
 */
export function agentOccupied(ctx, id) {
  const state = runningByCtx.get(ctx);
  return Boolean(state && (state.holds.has(id) || state.summaries.has(id)));
}

/** Not running a turn and not compacting. */
export function isFree(ctx, id) {
  if (!ctx.sessions?.get(id)) return false;
  const running = ctx.turns.list().some((t) => t.sessionId === id && !TERMINAL.has(t.state));
  if (running) return false;
  return !ctx.compactions?.busy?.(id);
}

/**
 * What is running, per agent: each call and the parent turn that made it, the
 * conversations currently being asked, and anyone waiting for a slot.
 *
 * `claimed` exists because a round's agent calls now start together
 * (`runToolRound`). The same conversation named twice in one round passed the
 * "is it free" check twice before either call had started a turn, and ran two
 * turns in one conversation at once. Checking and claiming in the same
 * synchronous step closes that; the second call is answered `busy`.
 */
const runningByCtx = new WeakMap();
function runningCalls(ctx) {
  let state = runningByCtx.get(ctx);
  if (!state) {
    // `holds`: each conversation working as an agent, for which parent,
    // while its task runs (D444, D458, `holdFor`). `summaries`: the ones
    // writing their summary after a task, nobody's (D458, `summarise`).
    // `timers`: the idle countdowns to that summary (D458).
    // `announce`: every device, that a hold began or ended, so the Chat List's
    // "working for" is redrawn (D445).
    // `waits`: per conversation, the children its running turn's calls are
    // waiting for, by call (D528): what `waitsInCircle` follows.
    state = { calls: new Map(), claimed: new Set(), waiters: new Set(), holds: new Map(), summaries: new Map(), timers: new Map(), waits: new Map(), announce: (id) => {
      ctx.live?.announceActivity?.(id, 'working');
      // A hold or a summary ending may free a child or a parent for its queue (D459).
      ctx.agentQueue?.wake?.();
    } };
    runningByCtx.set(ctx, state);
  }
  return state;
}

/** Note that `from`'s call `callId` waits for `childId` (D528). */
function waitOn(state, from, callId, childId) {
  if (!from) return;
  const mine = state.waits.get(from) ?? new Map();
  mine.set(callId, childId);
  state.waits.set(from, mine);
}

/** The wait is over, however it ended. */
function unwait(state, from, callId) {
  const mine = state.waits.get(from);
  if (!mine) return;
  mine.delete(callId);
  if (mine.size === 0) state.waits.delete(from);
}

/**
 * Whether `me` waiting for `childId` closes a circle (D528): `childId`'s
 * turn waits for a conversation whose turn waits … for `me`. Each would wait
 * for the other for ever. Before D528 a call into a busy child was refused at
 * once, so no wait could form one. None can today either — a task's turn is
 * not offered `ask_agent`, so a held child waits on nobody — and this is what
 * keeps it so if that changes.
 */
export function waitsInCircle(state, me, childId) {
  const seen = new Set();
  const next = [childId];
  while (next.length) {
    const id = next.pop();
    if (id === me) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const to of state.waits.get(id)?.values() ?? []) next.push(to);
  }
  return false;
}

/**
 * Whether a conversation is held by a subagent call or a scheduled turn.
 *
 * One set for both, because both start a turn in a conversation nobody is
 * driving, and each must see the other: a subagent call into a conversation a
 * scheduled task is running in answers `busy`, and a waiting task does not
 * start under a subagent call.
 */
export function isClaimed(ctx, id) {
  return runningCalls(ctx).claimed.has(id);
}

/**
 * Hold a conversation, or say it is already held. Checking and taking are one
 * synchronous step, for the reason `runningCalls` gives.
 */
export function claim(ctx, id) {
  const { claimed } = runningCalls(ctx);
  if (claimed.has(id)) return false;
  claimed.add(id);
  return true;
}

/** Let go of a conversation taken with `claim`. */
export function unclaim(ctx, id) {
  runningCalls(ctx).claimed.delete(id);
  // Let go, it may be the turn of what waits in its line (D475).
  ctx.agentQueue?.wake?.();
}

/**
 * Give back a slot, and the claim on a conversation when this call held one.
 *
 * `childId` is null for a call that took a slot and then never started — it
 * was refused as busy, or its body did not validate. Such a call never held a
 * claim, and the conversation it named may be claimed by a *sibling* that is
 * running right now; deleting that claim would let a third call in.
 */
function release(state, callId, childId = null) {
  state.calls.delete(callId);
  if (childId) state.claimed.delete(childId);
  for (const wake of [...state.waiters]) wake();
}

/**
 * A slot in a call's bucket (D414: per subscription account, or the shared
 * one), waiting for one only when this turn holds the rest of that bucket.
 *
 * A round that asks four conversations against a cap of three used to have its
 * fourth refused as `limit` — refused by its own siblings, which would be done
 * in a moment. So a call whose turn already holds a slot waits for one of them
 * to finish. A full cap held by *other* conversations is still `limit` at
 * once: waiting on someone else's work is the queue D265 declined.
 *
 * **Checking and taking are one step.** This used to answer `'ok'` and leave
 * the taking to the caller, after the `await` — so three calls from one round
 * all saw nothing running, all answered `ok`, and three ran under a cap of
 * two. The slot is now reserved here, synchronously, before anything yields.
 * Whoever gets `'ok'` holds it and must `release` it on every way out.
 *
 * Answers `'ok'`, `'limit'`, or `'stopped'` when the parent turn was stopped
 * while this call waited and so never started.
 */
async function takeSlot(state, callId, parentTurn, bucket) {
  for (;;) {
    const held = [...state.calls.values()].filter((c) => c.bucket === bucket.key);
    if (held.length < bucket.cap) {
      state.calls.set(callId, { turn: parentTurn.id, bucket: bucket.key });
      return 'ok';
    }
    if (!held.some((c) => c.turn === parentTurn.id)) return 'limit';
    await new Promise((resolve) => {
      const wake = () => {
        state.waiters.delete(wake);
        resolve();
      };
      state.waiters.add(wake);
    });
    if (parentTurn.stopped) return 'stopped';
  }
}

/** `1st`, `2nd`, `3rd`, `4th`: a place in a queue. */
function ordinal(n) {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${tail}`;
}

/** The asking turn's free tokens, or null when it cannot say. */
function roomFor(room) {
  if (typeof room !== 'function') return null;
  try {
    const value = room();
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
  } catch {
    return null;
  }
}

/**
 * Write a long reply whole to `<asking conversation's workdir>/agent-replies/`,
 * named by time and agent so a second call never overwrites the first. Returns
 * the absolute path, or `null` when there is no workdir or the write fails:
 * the reply still reaches the model whole either way, so a failed file is a
 * log line, never a failed call.
 */
function saveReply(ctx, { parentSession, who, task, reply, callId }) {
  const root = sessionWorkdir(ctx.config, parentSession?.id);
  if (!root) return null;
  try {
    const dir = ensureWorkdir(join(root, 'agent-replies'));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const path = join(dir, `${stamp}-${who.name.replace(/[^a-z0-9]+/gi, '') || 'agent'}-${callId.slice(2, 10)}.md`);
    const head = [
      `# Reply from ${who.name}${who.title ? ` (${who.title})` : ''}`,
      '',
      `- Model: ${who.model ?? 'unknown'}${who.provider ? ` via ${who.provider}` : ''}`,
      `- Task: ${task.replace(/\s+/g, ' ')}`,
      '',
      '---',
      '',
    ].join('\n');
    writeFileSync(path, `${head}${reply}\n`, { mode: 0o600 });
    return path;
  } catch (err) {
    log.warn('agent_reply_file_failed', { callId, agent: who.name, message: err?.message });
    return null;
  }
}

/**
 * Run one `ask_agent` call to the end and say what came of it.
 *
 * `runTurn` and `validate` are `runChatTurn` and the chat route's body check,
 * passed in rather than imported: they live in `routes/chat.js`, which imports
 * this file.
 */
export async function askAgent(ctx, { parentTurn, parentSession, parentTools = [], input, runTurn, validate, compact = null, room = null, fromQueue = false, taskId = null }) {
  const name = typeof input?.agent === 'string' ? input.agent.trim() : '';
  const task = typeof input?.task === 'string' ? input.task.trim() : '';
  const handoverId = typeof input?.handover === 'string' ? input.handover.trim().replace(/\.md$/i, '') : '';
  const callId = `a-${randomUUID()}`;
  const agents = attachedAgents(ctx, parentSession);
  const found = agents.find((a) => a.name === name) ?? null;
  const who = {
    name: name || '?',
    sessionId: found?.id ?? null,
    title: found?.child.title ?? null,
    turnId: null,
    provider: null,
    model: null,
  };

  parentTurn.emit({ type: 'tool_started', jobId: callId, command: `${AGENT_TOOL_NAME} ${who.name}: ${task}`, agent: { ...who } });

  // This call's place in the child's queue, when it had to join one (D459).
  let ticket = null;
  const finish = (payload) => {
    ticket?.done();
    // The file's path goes last, after the reply.
    const saved = payload.replyFile ? `\n\n[The whole reply is saved at ${payload.replyFile}]` : '';
    const output = `${payload.reply ?? payload.detail ?? ''}${saved}`;
    parentTurn.emit({
      type: 'tool_finished',
      jobId: callId,
      exitCode: payload.status === 'done' || payload.status === 'queued' ? 0 : 1,
      status: payload.status,
      output,
      agent: { ...who },
    });
    log.info('agent_call', { callId, agent: who.name, sessionId: who.sessionId, status: payload.status });
    return { content: JSON.stringify(payload, null, 2), isError: payload.status !== 'done' && payload.status !== 'queued' };
  };

  if (!task) return finish({ status: 'refused', agent: who.name, detail: 'The task is empty: say what the other conversation should do.' });
  if (!found) {
    // A model told to use "a new agent" tends to ask for one by a name it made
    // up. Say how to get one rather than only that this one is not there.
    const adding = parentSession?.autoAgents === true
      ? ' To get a new one, create it with add_agent, then ask it by the name that returns.'
      : ' Only the conversations in the Agents tab can be asked; the user adds them there.';
    return finish({
      status: 'missing',
      agent: who.name,
      detail: `No attached conversation is called "${who.name}".${adding}`,
      attached: agents.map((a) => a.name),
    });
  }
  if (found.off) {
    return finish({
      status: 'off',
      agent: who.name,
      detail: `"${found.child.title}" is switched off in the Agents tab. Only the user switches it on.`,
    });
  }
  // The handover (D525): written by this conversation with write_handover,
  // for this agent, before the call. A queued task's was checked when it was
  // queued, and the agent may have been renumbered since; one queued before
  // handovers existed (a saved queue) has none, and runs as it was asked.
  const handoverDir = sessionWorkdir(ctx.config, parentSession?.id);
  const legacy = fromQueue && !handoverId;
  if (!handoverId && !legacy) {
    return finish({ status: 'refused', agent: who.name, detail: `Write the handover first with ${WRITE_HANDOVER} (agent and markdown), then call ${AGENT_TOOL_NAME} again with its id as \`handover\` and a one-line task.` });
  }
  const handoverMarkdown = legacy ? null : (handoverDir ? handoverText(handoverDir, handoverId) : null);
  if (!legacy && handoverMarkdown === null) {
    return finish({ status: 'refused', agent: who.name, detail: `No handover "${handoverId}" in this conversation. Write one with ${WRITE_HANDOVER} and use the id it returns.` });
  }
  if (!fromQueue && !handoverFor(handoverId, found.name)) {
    return finish({ status: 'refused', agent: who.name, detail: `Handover "${handoverId}" was written for another agent. Write one for ${found.name} with ${WRITE_HANDOVER}.` });
  }
  const child = found.child;

  // The model the attachment chose, else the conversation's own binding.
  const providerName = found.provider ?? child.provider ?? null;
  let provider = null;
  if (providerName) {
    try {
      provider = ctx.providers.resolve(providerName);
    } catch {
      provider = null;
    }
  }
  if (!provider) {
    return finish({ status: 'no_model', agent: who.name, detail: `"${child.title}" has no model to answer with.` });
  }
  // Switched off on its card (D550): the agent answers nothing until its
  // model is changed or the account is enabled.
  if (accountSwitchedOff(provider.name, ctx.config?.home ? { home: ctx.config.home } : {})) {
    return finish({ status: 'no_model', agent: who.name, detail: `"${child.title}" can't answer. ${switchedOffText(provider.name)}` });
  }
  const own = !found.provider;
  const model = (own ? child.model : found.model) ?? provider.model;
  who.provider = provider.name;
  who.model = model;

  const bucket = runningBucket(provider, agentLimits(ctx.config));
  const state = runningCalls(ctx);
  const me = parentSession?.id ?? null;

  // Queued (D459): into the child's queue, and the parent goes on. Its answer
  // comes back later as a message of its own in this conversation.
  if (input?.queue === true && !fromQueue) {
    if (!ctx.agentQueue || !me) {
      return finish({ status: 'failed', agent: who.name, detail: 'Queuing needs a saved conversation to send the answer back to.' });
    }
    const placed = ctx.agentQueue.queueTask({
      parentId: me,
      parentTitle: parentSession?.title ?? null,
      childId: child.id,
      task,
      handover: handoverId,
      parentTools,
      // A scheduled run's turn, or an answer turn of one (D584): its next task waits for this.
      chain: typeof parentTurn?.chain === 'string' ? parentTurn.chain : null,
    });
    return finish({
      status: 'queued',
      agent: who.name,
      conversation: { id: child.id, title: child.title },
      position: placed.position,
      ...(placed.paused ? { paused: true } : {}),
      detail: `Queued, ${ordinal(placed.position)} in "${child.title}"'s queue. Its answer comes back to this conversation as a message of its own, with a turn to handle it; nothing to wait for now.${placed.paused
        ? ' The queue is paused until the person resumes it, so it does not start before then.'
        : ''}`,
    });
  }

  // A waiting call into a child with a queue joins the end of it (D459), and
  // goes when its place comes up and the child is free. So does one into a
  // child being compacted, or working on another conversation's task (D528),
  // or running a turn of its own (D577; was `busy` at once): it waits its
  // turn instead of being refused, a row in the asker's Queue. The child's
  // own summary after a task is waited for below, as before (D458).
  const holder = state.holds.get(child.id);
  const otherTask = Boolean(holder && holder.parent !== me);
  const compacting = ctx.compactions?.busy?.(child.id) === true && !state.summaries.has(child.id);
  const ownTurn = !holder && !compacting && !state.summaries.has(child.id) && !isFree(ctx, child.id);
  if (!fromQueue && ctx.agentQueue && (ctx.agentQueue.hasWork(child.id) || compacting || otherTask || ownTurn)) {
    // Waiting where the wait leads back here would never end (D528).
    if (waitsInCircle(state, me, child.id)) {
      return finish({ status: 'busy', agent: who.name, detail: `${who.name} is waiting on this conversation; waiting for it would never end. Do it another way, or ask again once this turn is over.` });
    }
    ticket = ctx.agentQueue.joinBlocking({ parentId: me, childId: child.id, task });
    parentTurn.emit({
      type: 'agent_progress',
      callId,
      agent: { ...who },
      phase: 'in_queue',
      position: ticket.position,
      ...(compacting ? { reason: 'compacting' } : otherTask ? { reason: 'task', for: holder.parentTitle ?? null } : ownTurn ? { reason: 'turn' } : {}),
    });
    waitOn(state, me, callId, child.id);
    try {
      await untilStopped(ticket.ready, parentTurn.signal);
    } finally {
      unwait(state, me, callId);
    }
    if (parentTurn.stopped || parentTurn.signal?.aborted) {
      return finish({ status: 'stopped', agent: who.name, detail: `This conversation was stopped while waiting in "${child.title}"'s queue.` });
    }
  }
  const someoneElse = (held) => finish({
    status: 'busy',
    agent: who.name,
    detail: `"${child.title}" is working as an agent for "${held.parentTitle ?? 'another conversation'}" until its task ends. Try again later, or do it another way.`,
  });
  // Working as an agent (D444): while its task runs, it is `busy` for another
  // conversation, and waited for by this one. A summary after a task is
  // nobody's (D458): every caller waits for it. Each wait is said on the card,
  // and a stop ends the wait, not what it waits for. Taken for this parent
  // before the slot, which can wait, so a sibling asking it meanwhile waits
  // behind this call and nobody else gets in.
  let mine = null;
  for (;;) {
    const held = state.holds.get(child.id);
    if (held && held.parent !== me) return someoneElse(held);
    const writing = held ? null : state.summaries.get(child.id);
    if (held || writing) {
      const phase = held ? 'queued' : (writing.kind === 'idle' ? 'idle_compacting' : 'settling');
      parentTurn.emit({ type: 'agent_progress', callId, agent: { ...who }, phase });
      waitOn(state, me, callId, child.id);
      try {
        await untilStopped(held ? held.ended : writing.ended, parentTurn.signal);
      } finally {
        unwait(state, me, callId);
      }
      if (parentTurn.stopped || parentTurn.signal?.aborted) {
        return finish({ status: 'stopped', agent: who.name, detail: `This conversation was stopped while waiting for "${child.title}".` });
      }
      continue;
    }
    mine = holdFor(state, child.id, { id: me, title: parentSession?.title ?? null });
    break;
  }
  // The child is this call's now: no idle summary starts under it (D458).
  cancelCountdown(state, child.id);
  const slot = await takeSlot(state, callId, parentTurn, bucket);
  if (slot === 'limit') {
    letGo(state, child.id, mine);
    return finish({ status: 'limit', agent: who.name, detail: `${bucket.cap} subagents are already running on ${bucket.said}; at most ${bucket.cap} run there at once.` });
  }
  if (slot === 'stopped') {
    letGo(state, child.id, mine);
    return finish({ status: 'stopped', agent: who.name, detail: 'This conversation was stopped before the call started.' });
  }

  // The slot is held from here: every return before the `try` gives it back,
  // and the hold. And from here to the claim below nothing awaits, so the
  // check and the claim are one step: no sibling call can slip between them.
  if (state.claimed.has(child.id)) {
    release(state, callId);
    letGo(state, child.id, mine);
    return finish({ status: 'busy', agent: who.name, detail: `"${child.title}" is already answering another request. Ask it once with everything, or wait for that answer.` });
  }
  if (!isFree(ctx, child.id)) {
    release(state, callId);
    letGo(state, child.id, mine);
    return finish({ status: 'busy', agent: who.name, detail: `"${child.title}" is busy with a turn or a compaction. Try again later, or do it another way.` });
  }

  const parentTitle = parentSession?.title ?? 'another conversation';
  // How the child gets the handover (D525): it reads it with read_handover
  // where its model can call tools; else the whole of it is in the message.
  const reads = !legacy && Boolean(provider.supportsTools);
  const asked = legacy ? task : reads
    ? `${task}\n\nRead the handover first with read_handover (id "${handoverId}"): it holds everything this task needs. Read every part.`
    : `${task}\n\nThe handover, everything this task needs:\n\n${handoverMarkdown}`;
  const framed = `${asked}\n\n(Asked by another of the user's conversations, "${parentTitle}". `
    + 'Do the task, then end with a short answer for it: the result, not how you got there. '
    // D485: an agent once posted its progress into the parent's queue as
    // steers. D487: tell_parent is the way to say something before the end.
    + 'Your answer reaches it when you finish. To tell it something it needs before then, use tell_parent; '
    + 'don\'t post to it any other way.)';
  // Compacted first when it no longer fits its model (D467).
  const fittedChild = ((await ctx.fitForModel?.(child, provider, model)) ?? child);
  const body = headlessBody(fittedChild, {
    provider,
    model,
    // A model the row chose comes with the row's rung; with its own model,
    // the conversation's own.
    effort: own ? child.effort : found.effort,
    ask: asked,
    wire: framed,
    question: { from: { sessionId: parentSession.id, title: parentTitle } },
  });
  const invalid = validate(body);
  if (invalid) {
    release(state, callId);
    letGo(state, child.id, mine);
    return finish({ status: 'failed', agent: who.name, detail: `"${child.title}" could not be asked: ${invalid}.` });
  }

  state.claimed.add(child.id);
  const held = mine;
  const started = Date.now();
  let childTurn = null;
  let mirrored = false;
  let chars = 0;
  let lastTick = 0;
  // Where the child's text stood at each command it started: `finalAnswer`.
  const marks = [];
  // The last round's usage: how full the child's window is (D458).
  let usage = null;

  const progress = (phase, extra = {}) => parentTurn.emit({ type: 'agent_progress', callId, agent: { ...who }, phase, ...extra });

  // The child is read whenever the parent is: an approval the child asks for
  // is shown on the parent's card, so the parent's readers are the ones who
  // can answer it, and the child parks exactly when they leave.
  const mirror = () => {
    if (!childTurn) return;
    const want = parentTurn.subscribers > 0 && !TERMINAL.has(childTurn.state);
    if (want && !mirrored) {
      ctx.turns.attach(childTurn);
      mirrored = true;
    } else if (!want && mirrored) {
      ctx.turns.detach(childTurn);
      mirrored = false;
    }
  };
  const stopChild = () => {
    if (childTurn) ctx.turns.stop(childTurn.id, { by: 'parent' });
  };
  const forward = (event) => {
    switch (event.type) {
      case 'text': {
        chars += event.text?.length ?? 0;
        const now = Date.now();
        if (now - lastTick >= PROGRESS_EVERY_MS) {
          lastTick = now;
          progress('writing', { chars });
        }
        break;
      }
      case 'approval_required':
        progress('approval', {
          request: {
            jobId: event.jobId,
            command: event.command,
            shell: event.shell ?? null,
            shellLabel: event.shellLabel ?? null,
            purpose: event.purpose ?? null,
            mode: event.mode ?? null,
          },
        });
        break;
      case 'tool_started':
      case 'tool_finished':
      case 'tool_denied':
        if (event.type === 'tool_started') marks.push(chars);
        progress('tool', {
          jobId: event.jobId,
          command: event.command ?? childTurn?.runs.get(event.jobId)?.command ?? null,
          state: event.type.slice('tool_'.length),
          ...(Number.isInteger(event.exitCode) ? { exitCode: event.exitCode } : {}),
        });
        break;
      case 'error':
        progress('error', { message: event.message ?? null });
        break;
      case 'done':
        if (event.usage) usage = event.usage;
        break;
      default:
        break;
    }
  };

  parentTurn.events.on('readers', mirror);
  parentTurn.signal.addEventListener('abort', stopChild, { once: true });
  try {
    await runHeadless({
      body,
      provider,
      runTurn,
      // The row's cache length goes with the row's model. With its own model
      // the child's record decides, as for any of its turns.
      // Who asked (D487), for tell_parent: the conversation, and the queued task.
      delegated: {
        parentTurnId: parentTurn.id,
        parentTools,
        parentId: parentSession?.id ?? null,
        taskId: fromQueue ? taskId : null,
        // The handover the child reads, from the parent's folder (D525).
        ...(reads ? { handover: { dir: handoverDir, id: handoverId } } : {}),
        ...(own ? {} : { cacheTtl: found.cacheTtl }),
      },
      onTurn: (turn) => {
        childTurn = turn;
        who.turnId = turn.id;
        turn.events.on('event', forward);
        progress('started', { turnId: turn.id });
        mirror();
        if (parentTurn.stopped) stopChild();
      },
    });
  } catch (err) {
    log.warn('agent_call_failed', { callId, agent: who.name, message: err?.message });
  } finally {
    release(state, callId, child.id);
    parentTurn.events.off('readers', mirror);
    parentTurn.signal.removeEventListener('abort', stopChild);
    if (childTurn) childTurn.events.off('event', forward);
    if (mirrored && childTurn) ctx.turns.detach(childTurn);
  }

  if (!childTurn) {
    letGo(state, child.id, held);
    return finish({ status: 'failed', agent: who.name, detail: `"${child.title}" did not start.` });
  }
  const snap = ctx.turns.snapshot(childTurn);
  const status = snap.state === 'done' ? 'done' : (snap.state === 'stopped' ? 'stopped' : 'failed');
  // The hold ends with the task, once the reply is handed over below (D458).
  // The final answer, whole when it fits the room the asking turn has left
  // (D341, D342). When it does not, as much of its start and end as fits,
  // and the whole of it in a file the model can read with a command.
  const whole = finalAnswer(snap.text ?? '', marks);
  const replyTokens = estimateTokens(whole);
  const roomTokens = roomFor(room);
  const allowed = roomTokens === null ? null : Math.floor(roomTokens * REPLY_ROOM_SHARE);
  const tooLong = allowed !== null && replyTokens > allowed;
  const replyFile = (tooLong || whole.length > REPLY_FILE_CHARS)
    ? saveReply(ctx, { parentSession, who, task, reply: whole, callId })
    : null;
  let reply = whole;
  let cutNote = null;
  if (tooLong) {
    // Characters for tokens at this reply's own ratio, so dense text is not
    // let through on an average.
    const keep = Math.max(200, Math.floor(whole.length * (allowed / Math.max(1, replyTokens))));
    reply = condense(whole, keep).text;
    cutNote = `The reply is about ${replyTokens.toLocaleString()} tokens and this conversation has room for about `
      + `${roomTokens.toLocaleString()}, so only its start and end are here. `
      + (replyFile
        ? `The whole reply is in ${replyFile}; read the parts you need from it with a command.`
        : `The whole reply is in the conversation "${child.title}".`);
  }
  progress('ended', { state: status });
  const answered = finish({
    status,
    agent: who.name,
    conversation: { id: child.id, title: child.title },
    model: `${model} via ${provider.name}`,
    reply,
    ...(tooLong ? { replyCut: true } : {}),
    ...(replyFile ? { replyFile } : {}),
    context: { replyTokens, ...(roomTokens === null ? {} : { roomTokens }) },
    ...(cutNote || snap.error
      ? { detail: [cutNote, snap.error ? (snap.error.message ?? String(snap.error.code ?? 'failed')) : null].filter(Boolean).join(' ') }
      : {}),
    workdir: sessionWorkdir(ctx.config, child.id),
    usage: { rounds: snap.rounds ?? 0, seconds: Math.round((Date.now() - started) / 1000) },
  });
  // The task is over, and the hold with it (D458). The reply is the
  // parent's first (D374); a finished task is then summarised now at 70%, or
  // after the idle countdown. The summary is taken before the hold ends, so a
  // call woken by that finds it and waits. The parent goes on without waiting
  // for either (D443).
  if (status === 'done' && compact) {
    afterTask(ctx, state, child.id, {
      compact,
      writer: child.provider ? {} : { provider: provider.name, model },
      usage,
      provider,
      model,
    });
  }
  letGo(state, child.id, held);
  return answered;
}
