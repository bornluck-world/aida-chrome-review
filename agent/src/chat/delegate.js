import { randomUUID } from 'node:crypto';

import { DEFAULT_INSTRUCTION } from './default-instruction.js';
import { headlessBody, runHeadless } from './headless-turn.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { condense } from './compact-tools.js';
import { ensureWorkdir, sessionWorkdir } from '../sessions/workdir.js';
import { estimateTokens } from '../providers/tokenizer.js';
import { log } from '../logger.js';
import { SUB_IDS } from '../subs/index.js';
import { accountHandle } from '../subs/accounts.js';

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
 *   - **Only a free conversation is asked.** One running a turn or compacting
 *     answers `busy` at once rather than queueing, so the parent's model is
 *     told and can decide; a queue would hold the parent's turn open on
 *     somebody else's work with nothing on screen saying why. The one
 *     exception is its own parent (D444): a conversation working as an agent
 *     is that parent's until the summary after its task is written, and only
 *     that parent waits for it, first in line.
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
/** The most of one agent's instruction, and of its memory, `list_agents` hands back. */
export const AGENT_READ_CHARS = 12_000;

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
  };
}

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
      + 'One that is busy answers "busy" at once. '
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
          description: 'Everything it needs to do the task. It cannot see this conversation.',
        },
      },
      required: ['agent', 'task'],
    },
  };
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
      + 'title, model, whole instruction, its own memory (the summary of its conversation so far and '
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

const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text);

/** Whether an agent can be asked now, in words, for `list_agents`. */
function agentState(ctx, session, id) {
  const held = runningCalls(ctx).holds.get(id);
  if (held?.parent === session.id) return held.compacting ? 'free for you once its summary after your task is written' : 'working for you';
  if (held) return `busy: working as an agent for "${workingFor(ctx, id)?.title ?? 'another conversation'}"`;
  if (isClaimed(ctx, id) || !isFree(ctx, id)) return 'busy: running a turn of its own';
  return 'free';
}

/**
 * The agents as `list_agents` hands them back (D446): the ones `ask_agent`
 * offers, or those of them `names` asks for. Memory is what each one's own
 * turns are sent: its short-term memory whole, and long-term memory only
 * where it differs from the asker's, since that list is shared.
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
      model: modelLabel(a),
      state: agentState(ctx, session, a.id),
      instruction: own ? cut(own, AGENT_READ_CHARS) : `(none of its own; the default) ${cut(DEFAULT_INSTRUCTION.trim(), AGENT_READ_CHARS)}`,
      memory: memory.short ? cut(memory.short, AGENT_READ_CHARS) : '(none)',
      sharedMemory: memory.long === mine ? 'the same as yours' : (memory.long ? cut(memory.long, AGENT_READ_CHARS) : '(none)'),
    };
  });
}

/**
 * Compact a child after a task it finished (D365), so being asked again and
 * again does not fill its window: what it did becomes its summary, as the
 * Chat List's Compact makes one.
 *
 * Started once the parent has been handed the reply (D374), in the same step,
 * so the lock is taken before anything can slip into the child. The parent
 * goes on at once (D443). The child stays held for that parent until the
 * summary is written (D444, `holdFor`): its next call waits for it, anyone
 * else's is `busy`. With the child's own model, or with the one that just
 * answered when it has none.
 * A failure is logged and leaves the child as it was; "nothing to compact" is
 * not one. Answers the compaction, which never rejects.
 */
function compactAfterTask(state, compact, child, held, { provider, model }) {
  const writer = child.provider ? {} : { provider: provider.name, model };
  held.compacting = true;
  for (const told of held.told) told();
  return Promise.resolve(compact(child.id, writer))
    .then((done) => {
      if (done?.ok) log.info('agent_compacted', { sessionId: child.id, covers: done.replaced });
      else if (done?.error !== 'nothing_to_compact') log.warn('agent_compact_failed', { sessionId: child.id, error: done?.error ?? null, detail: done?.detail ?? null });
    })
    .catch((err) => log.warn('agent_compact_failed', { sessionId: child.id, message: err?.message }))
    .finally(() => letGo(state, child.id, held));
}

/**
 * A conversation working as an agent for one parent (D444): taken when that
 * parent's call goes for it, before the slot, kept through the task and the
 * summary after it, and let go when that is written, or at once when the
 * call ends with nothing to compact. In memory only: nothing of it is saved,
 * and a restart starts with none.
 *
 * Another conversation asking it meanwhile is answered `busy`. Its own parent
 * waits for it instead, and is first: a waiting call wakes when the hold
 * ends and takes the next one within a few microtasks, with nothing awaited
 * between, so a request arriving later cannot get in first. `told` is who
 * to tell when the summary starts.
 */
function holdFor(state, childId, parent) {
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  const held = { parent: parent.id, parentTitle: parent.title, ended, end, compacting: false, told: new Set() };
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
    // until the summary after its task is written (D444, `holdFor`).
    // `announce`: every device, that a hold began or ended, so the Chat List's
    // "working for" is redrawn (D445).
    state = { calls: new Map(), claimed: new Set(), waiters: new Set(), holds: new Map(), announce: (id) => ctx.live?.announceActivity?.(id, 'working') };
    runningByCtx.set(ctx, state);
  }
  return state;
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
export async function askAgent(ctx, { parentTurn, parentSession, parentTools = [], input, runTurn, validate, compact = null, room = null }) {
  const name = typeof input?.agent === 'string' ? input.agent.trim() : '';
  const task = typeof input?.task === 'string' ? input.task.trim() : '';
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

  const finish = (payload) => {
    // The file's path goes last, after the reply.
    const saved = payload.replyFile ? `\n\n[The whole reply is saved at ${payload.replyFile}]` : '';
    const output = `${payload.reply ?? payload.detail ?? ''}${saved}`;
    parentTurn.emit({
      type: 'tool_finished',
      jobId: callId,
      exitCode: payload.status === 'done' ? 0 : 1,
      status: payload.status,
      output,
      agent: { ...who },
    });
    log.info('agent_call', { callId, agent: who.name, sessionId: who.sessionId, status: payload.status });
    return { content: JSON.stringify(payload, null, 2), isError: payload.status !== 'done' };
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
  const own = !found.provider;
  const model = (own ? child.model : found.model) ?? provider.model;
  who.provider = provider.name;
  who.model = model;

  const bucket = runningBucket(provider, agentLimits(ctx.config));
  const state = runningCalls(ctx);
  const me = parentSession?.id ?? null;
  const someoneElse = (held) => finish({
    status: 'busy',
    agent: who.name,
    detail: `"${child.title}" is working as an agent for "${held.parentTitle ?? 'another conversation'}" until its summary is written. Try again later, or do it another way.`,
  });
  // Working as an agent (D444): for another conversation it is `busy`; for
  // this one, through its task and the summary after it, it is waited for,
  // said on the card, and a stop ends the wait. Taken for this parent before
  // the slot, which can wait, so a sibling asking it meanwhile waits behind
  // this call and nobody else gets in.
  let mine = null;
  for (;;) {
    const held = state.holds.get(child.id);
    if (held && held.parent !== me) return someoneElse(held);
    if (held) {
      const say = () => parentTurn.emit({ type: 'agent_progress', callId, agent: { ...who }, phase: held.compacting ? 'settling' : 'queued' });
      held.told.add(say);
      say();
      await untilStopped(held.ended, parentTurn.signal);
      held.told.delete(say);
      if (parentTurn.stopped || parentTurn.signal?.aborted) {
        return finish({ status: 'stopped', agent: who.name, detail: `This conversation was stopped while waiting for "${child.title}".` });
      }
      continue;
    }
    mine = holdFor(state, child.id, { id: me, title: parentSession?.title ?? null });
    break;
  }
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
  const framed = `${task}\n\n(Asked by another of the user's conversations, "${parentTitle}". `
    + 'Do the task, then end with a short answer for it: the result, not how you got there.)';
  const body = headlessBody(child, {
    provider,
    model,
    // A model the row chose comes with the row's rung; with its own model,
    // the conversation's own.
    effort: own ? child.effort : found.effort,
    ask: task,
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
      delegated: { parentTurnId: parentTurn.id, parentTools, ...(own ? {} : { cacheTtl: found.cacheTtl }) },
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
  // Nothing to compact after a task that did not finish: the hold ends here.
  const compacting = status === 'done' && Boolean(compact);
  if (!compacting) letGo(state, child.id, held);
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
  // The reply is the parent's before the summary starts (D374), and the
  // parent goes on without waiting for it (D443): a later call waits instead.
  if (compacting) compactAfterTask(state, compact, child, held, { provider, model });
  return answered;
}
