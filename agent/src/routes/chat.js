import { boardContextText } from '../chat/board.js';
import { randomUUID } from 'node:crypto';

import { Router } from 'express';
import { openStream } from '../sse.js';
import { errorEvent } from '../providers/base.js';
import { buildShellTool, canonicalToolName, runShellTool, SHELL_TOOL_NAME } from '../tools/shell-tool.js';
import { createLoopGuard, stuckMessage, REPEAT_LIMIT } from '../tools/loop-guard.js';
import { contentProblem, contentChars, flatten, hasImage } from '../providers/content.js';
import { skillsFor, composeSkills } from '../skills/index.js';
import { sessionWorkdir } from '../sessions/workdir.js';
import { pictureRoute } from '../chat/images.js';
import { readState as readAgyState } from '../agy/workspace.js';
import { runAgy } from '../agy/cli.js';
import { trajectoryIdFor, conversationIdsOf, cacheIdsOf, cacheIdNote } from '../sessions/keys.js';
import { sessionMeta } from '../sessions/meta.js';
import { compactHouseTools, estimateVolume } from '../chat/compact-tools.js';
import { AUTO_COMPACT_AT } from '../chat/auto-compact.js';
import { createCompactProgress } from '../chat/compact-progress.js';
import { estimateTokens } from '../providers/tokenizer.js';
// Imported, not re-declared. There were two of these — one here and one in the
// store — with the same value and nothing keeping them equal. `contentProblem`
// is shared between these two routes precisely so they cannot disagree about
// what a message is; the count was left duplicated, and a transcript one
// accepts and the other rejects is a conversation you can hold and never send.
import { isSessionId, isModelRef, pendingPatch, withPending } from '../sessions/store.js';
import { fillBody, linkPictures } from '../chat/pictures.js';
import { lowestEffort } from '../providers/api-catalog.js';
import { startScribe } from '../chat/scribe.js';
import { agentTool, askAgent, handoverWriteTool, AGENT_TOOL_NAME, HINT_CHARS, isFree, isClaimed, cancelIdleCompact } from '../chat/delegate.js';
import { readHandoverTool } from '../chat/handover.js';
import { houseTools, createHouseCalls, clockLine, HOUSE_TOOLS } from '../chat/house-tools.js';
import { tellParentTool } from '../chat/tell-parent.js';
import { runToolRound } from '../chat/tool-round.js';
import { wireMessages, liveTail, madeUpRecord, insertUpdate, sentOf, coversUpTo, partlyAfter, arrivalsText, clipArrival } from '../chat/wire.js';
import { headKey, newHead, resetReasons, updateFor } from '../chat/head.js';
import { addCounted, addUsage, billedOf, countedOf, newSpend, windowOfCall } from '../chat/spend.js';
import { billedCost, keyVendorOf, turnCost } from '../chat/cost.js';
import { readKey } from '../providers/api-keys.js';
import { accountSwitchedOff, switchedOffText } from '../subs/index.js';
import {
  SUMMARY_PARTS_MAX, entriesText, entriesTokens, fitParts, inputBudget, summaryTokens, partLimit, reachedLine, splitInTwo, tooLongForModel, transcriptEntries, wholeLines,
} from '../chat/compact-split.js';
import { log } from '../logger.js';
import { moveOlder } from '../chat/move-older.js';

/**
 * The weight of one request, images included — `contentChars` counts decoded
 * image *bytes*, so a screenshot spends this and not just its own space.
 *
 * Raised from 400,000, which one full-page capture could fill on its own, and
 * which then reported the whole conversation as too large. A backstop rather
 * than the working limit, and the one cap a turn keeps (D389): compaction at
 * 70% of the model's window is what keeps a long conversation sendable, and
 * it knows the model's real capacity where a character count cannot.
 *
 * Not removed, because that 90% needs a provider that reports a window. One
 * that reports none gets no usage line and no auto-compaction, and this is all
 * that stands between it and a request nothing will accept.
 */
const MAX_CHARS = 4_000_000;

/**
 * How many times one compaction divides a part that ended early with nothing
 * written, before it says so (D451). Each is a request that may have run for
 * minutes, so not the 1,000 a part too long may take (SUMMARY_PARTS_MAX).
 */
const DERAILED_SPLITS = 3;
/**
 * The largest text `/chat/count` will tokenize.
 *
 * Tokenizing is fast and **synchronous** - which is the reason for a bound
 * rather than a reason against one: an unbounded count blocks the event loop
 * for as long as the caller cares to make it, and this route is called on a
 * debounce as somebody types. `MAX_CHARS` is the size a whole conversation is
 * held to, and a count is asked of exactly that, so it is the same number.
 */
const COUNT_LIMIT = MAX_CHARS;
/**
 * From here on the panel says which round it is on, so a long agentic run is
 * visible rather than a Stop button and silence. Below it the count is noise —
 * three tool calls is an ordinary answer.
 */
const ROUNDS_WORTH_SAYING = 8;

/**
 * Compactions that are still running, by the id their caller gave them.
 *
 * There used to be a two-minute deadline here instead, because a summary has no
 * stream to disconnect — it is one POST that answers when it is done — so a
 * model that would never finish had nothing to stop it but a clock. The clock
 * was always the wrong instrument: it cannot tell a slow model from a stuck
 * one, and it cut off MiniCPM at 52s with barely any margin while a genuinely
 * hung provider looked identical to a working one for the full two minutes.
 *
 * A person can tell the difference, so a person stops it. A running
 * compaction is held in `ctx.compactions` — on the context rather than in
 * this file, because it is also what locks Send on every device while it runs
 * ([D236](../../../SUMMARIZE.md#d236)) and the session routes answer with it.
 * `POST /chat/compact/stop` ends it by name, and otherwise it takes as long
 * as it takes.
 */

/**
 * How long a single run's description may be.
 *
 * It replaces an output, so it has to be shorter than one to be worth having.
 * Long enough for a version string, a path and a count in one sentence; short
 * enough that collapsing forty runs does not rebuild the wall it removed.
 */
const MAX_DESCRIPTION = 300;

/**
 * How many runs may be described in one request.
 *
 * Above any turn anyone has run here and below a request that would not fit:
 * the records go up as one message, and the character limit is the real
 * ceiling. A turn with more runs than this collapses in more than one go,
 * which is a slower answer rather than a refusal.
 */
const MAX_RUNS_DESCRIBED = 1_000;
/** How much of a conversation a drafted instruction is written from: its start and its end. */
const DRAFT_RECORD_CHARS = 12_000;
/** The longest instruction a draft may be. The first line is what matters; the rest is guidance. */
const DRAFT_INSTRUCTION_CHARS = 2_000;

/**
 * Cut `text` to `max` characters at the last whole line, never mid-word.
 *
 * A drafted instruction is saved as written, and it was cut by `.slice()` —
 * so a long one was saved ending halfway through a sentence, with nothing to
 * say it had been cut. Lines are the unit an instruction is written in, so a
 * cut keeps whole ones. A single line longer than `max` falls back to the last
 * space; text with no break anywhere useful is cut where it must be.
 *
 * Exported for its test.
 */
export function cutAtLine(text, max) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const line = head.lastIndexOf('\n');
  if (line > 0) return head.slice(0, line).trimEnd();
  const space = head.lastIndexOf(' ');
  if (space > max / 2) return head.slice(0, space).trimEnd();
  return head;
}

/**
 * The checks every conversation must pass, whatever is being done with it.
 *
 * Deliberately without "the last message must be from the user": that rule
 * belongs to *asking* a model something, not to holding a transcript.
 *
 * `{ asText }` measures each message as the summariser reads it (D455):
 * compaction sends `flatten`ed text, each picture a one-line note, so the
 * pictures' bytes are never sent and must not count. Counting them refused
 * Compact in exactly the conversation it was the way out of — one whose
 * attached screenshots had filled the limit.
 */
function validateTranscript(body, { asText = false } = {}) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty array';

  let chars = 0;
  let pictureBytes = 0;
  for (const m of messages) {
    if (m?.role !== 'user' && m?.role !== 'assistant') return 'each message needs role user|assistant';
    // The history may carry a reply's rounds as they were sent (D463).
    const bad = contentProblem(m.content, { rounds: true, role: m.role });
    if (bad) return `each message needs valid content — ${bad}`;
    if (asText) {
      chars += flatten(m.content).length;
      continue;
    }
    chars += contentChars(m.content);
    if (Array.isArray(m.content)) pictureBytes += contentChars(m.content.filter((p) => p?.type === 'image'));
  }
  // Named, because "conversation too large" describes the conversation and the
  // cause is often one attachment: images are counted as decoded bytes and share
  // this budget with the words, so a couple of screenshots can fill it while the
  // transcript itself is short. A message about the wrong thing sends someone
  // deleting history that was never the problem.
  if (chars > MAX_CHARS) {
    const share = pictureBytes > chars / 2
      ? ` — most of it is attached images (${Math.round(pictureBytes / 1024)} KB of ${Math.round(chars / 1024)} KB)`
      : '';
    return `conversation too large: ${Math.round(chars / 1024)} KB against a ${Math.round(MAX_CHARS / 1024)} KB limit${share}`;
  }
  if (body.system !== undefined && typeof body.system !== 'string') return 'system must be a string';
  return null;
}

/**
 * A turn's history and question with their picture links filled from the
 * conversation (D483), before anything reads them: the model is sent the
 * pictures, never a link. Null when filled or there were none, else why not.
 */
export function fillTurnPictures(ctx, body) {
  if (!body || typeof body !== 'object') return null;
  const stored = isSessionId(body.sessionId) ? ctx.sessions?.get?.(body.sessionId) ?? null : null;
  return fillBody(body, 'messages', [stored]) ?? fillBody(body, 'question', [stored]);
}

export function validateBody(body) {
  const invalid = validateTranscript(body);
  if (invalid) return invalid;
  // A turn is a question: the model answers whatever came last, so the last
  // thing has to be the user's. Summarising has no such requirement — and a
  // finished conversation ends with the *assistant*, which is exactly when
  // Compact is pressed. Sharing this rule made the button fail every time it
  // was actually useful.
  if (body.messages.at(-1).role !== 'user') return 'the last message must be from the user';
  /*
   * The question as it is to be written down (D234).
   *
   * Optional, because a caller that is not a panel — the gateway, a `curl` —
   * has no conversation to write to. When it is there it is the *stored* line
   * and not the wire one: the wire copy of a user turn can carry attached
   * images and the evidence folded in beside them, and writing that into the
   * transcript would put a picture in the record twice.
   */
  if (body.question !== undefined) {
    const q = body.question;
    if (!q || typeof q !== 'object' || Array.isArray(q)) return 'question must be an object';
    if (typeof q.id !== 'string' || !q.id || q.id.length > 200) return 'question.id must be an id';
    const bad = contentProblem(q.content);
    if (bad) return `question needs valid content — ${bad}`;
    if (q.at !== undefined && !Number.isFinite(q.at)) return 'question.at must be a timestamp';
    if (q.wire !== undefined && (typeof q.wire !== 'string' || !q.wire)) return 'question.wire must be text';
  }
  return null;
}

/**
 * Only offer the shell tool when it could actually run *and* the provider can
 * use it. Handing tools to an adapter that drops them produces a model that
 * describes commands in prose instead of calling anything.
 *
 * `requested` is what the enabled skills asked for. It can only ever *narrow*
 * this list: a skill may request a tool and can never grant one, so the policy
 * ceiling and the provider's own capability still decide.
 */
/**
 * Which ceiling a turn's commands answer to.
 *
 * A local model runs in this process on weights on this disk; anything else is
 * a vendor's model on somebody else's machine composing commands for yours.
 * The distinction is the whole reason `hostedShellMode` exists.
 */
function shellOrigin(provider) {
  return provider.type === 'local' ? 'local' : 'hosted';
}

function toolsFor(ctx, provider, requested = null, selected = null) {
  // Built per call rather than held as a constant: the enum of shells is
  // measured from the machine, so the definition is a fact about *this* agent
  // and not a literal. `null` when nothing is installed, which is the honest
  // answer — a tool that can only ever fail is worse than an absent one.
  const shellTool = buildShellTool(ctx.shells);
  const enabled = ctx.config.shellMode !== 'off' && shellTool && provider.supportsTools;
  if (!enabled) return [];
  let available = [shellTool];
  // Names from a skill manifest or a saved session may predate the rename, and
  // both of these lists only ever *narrow*. A stale `run_powershell` matching
  // nothing would switch a capability off silently, which is the one failure
  // shape [D116](../../../SUMMARIZE.md#d116) exists to stop.
  const asked = requested?.map(canonicalToolName);
  const ticked = Array.isArray(selected) ? selected.map(canonicalToolName) : null;
  if (asked) available = available.filter((tool) => asked.includes(tool.name));
  // A session's tick-boxes, and the same rule as everywhere else: narrowing
  // only. `null` is "no opinion"; an empty array is "none", which is what
  // unticking every box means and must not be read as unset.
  if (ticked) available = available.filter((tool) => ticked.includes(tool.name));
  return available;
}

/** Every tool the panel could offer to tick, before any narrowing. */
export function allToolNames() {
  return [SHELL_TOOL_NAME];
}

/**
 * What a session remembers, as the model sees it.
 *
 * Long-term is the standing context and short-term is what just happened, so
 * they arrive in that order. Both are plain text under headings rather than a
 * format: this is read by a 230M local model as often as by a hosted one, and
 * anything structured would be spent on syntax it has to parse rather than on
 * facts.
 */
/**
 * Where this conversation's commands run, and the model being told so.
 *
 * A model that does not know its working directory writes to wherever the
 * agent happens to have been started — the repository root — and two
 * conversations working at once overwrite each other's `output.csv`. Saying it
 * costs three lines of prompt and turns the directory into somewhere work can
 * accumulate between turns, which is the actual point.
 *
 * Only when the shell tool is on the table: an instruction about a directory,
 * to a model with no way to write to one, is context spent on nothing.
 */
function workdirBlock(ctx, session, tools) {
  if (!session || tools.length === 0) return '';
  const dir = sessionWorkdir(ctx.config, session.id);
  return [
    `## Working directory\n`,
    `Commands run in ${dir}, which belongs to this conversation.`,
    'Anything written with a relative path lands there, and files you create stay for the next command.',
    'Use an absolute path when the user names somewhere else.',
    // D456: a model copying the record format wrote a listing for a command it
    // never ran, and deleted files on the strength of it.
    '',
    '## Command results',
    '',
    'A command\'s output exists only in the tool result you get back when you call the tool.',
    'Never write a [ran], [result] or [output] block yourself, and never say what a folder holds, what a file says or what a command printed unless a tool result in front of you says so. If you need to know, run the command.',
    'Lines between [record] and [/record] in the user\'s messages are AIDA\'s record of what you really ran in an earlier reply; you never write them.',
    'If a reply of yours writes a command record itself, AIDA runs none of the tool calls in that round.',
  ].join('\n');
}

/** What AIDA remembers, and the summary of what the conversation dropped, as two parts. */
function memoryParts(ctx, sessionId) {
  if (!sessionId || !ctx.sessions) return { long: '', short: '' };
  const { long, short } = ctx.sessions.memoryFor(sessionId);
  return {
    long: long ? `## What AIDA remembers\n\n${long}` : '',
    short: short ? `## Conversation so far\n\n${short}` : '',
  };
}

/**
 * The system prompt as the parts it is made of, in the order they are sent.
 *
 * **From what changes least to what changes most** (D276). Every vendor caches
 * a prompt by its prefix, and a change anywhere is a miss from there on. Memory
 * changes on every compaction and every long-memory edit — long memory is
 * shared, so an edit anywhere is a change in every conversation — and it used
 * to sit ahead of the skills, so each of those re-read the skills and the
 * working directory at full price. Now the instruction, the skills and the
 * working directory are one stable prefix, and memory follows it.
 *
 * `stable` marks the prefix. Claude puts a cache breakpoint at its end, so a
 * memory change still reads it back; Overview draws the breakpoint there.
 */
function systemPartsOf(parts) {
  return parts.filter((part) => part.text);
}

/** The parts joined, as every adapter but Claude's sends them. */
function joinParts(parts) {
  return parts.map((part) => part.text).join('\n\n');
}

/**
 * The system prompt the model actually sees: the caller's, plus the
 * instructions from every skill enabled for this surface and provider.
 *
 * Skills come *after* the caller's system text so a skill cannot silently
 * override what the front-end asked for.
 */
/**
 * The window a skill's floor is measured against, for the model a turn names.
 *
 * Not `contextWindowFor`, and the difference is deliberate: that one answers
 * "how much room should compaction assume" and falls back to 128,000, while a
 * floor must treat an unknown window as unknown — "unknown is not a pass" — or a
 * 32k model would be handed a skill written for 200k on a guess.
 *
 * **The named model's own entry first.** This read `provider.contextTokens`,
 * which is the model the provider is *pointed at*; a subscription serves
 * several, and a conversation bound to one of them was gated on another's
 * window — the [D200](../../../SUMMARIZE.md#d200) shape, in the skill gate. The
 * provider-wide number is only trusted when it is about this model: the model
 * is the active one, or the provider has no list and so only one model.
 * `contextSize` still leads for a local runtime, where it is the window
 * actually opened rather than a model card's claim (D75).
 */
function skillWindowFor(provider, model) {
  const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
  if (positive(provider.contextSize)) return positive(provider.contextSize);
  const list = provider.models ?? [];
  const listed = list.find((m) => (m.id ?? m) === model);
  if (positive(listed?.contextTokens)) return positive(listed.contextTokens);
  // The adapter, asked about this model by name. A subscription's `models` is
  // only what is *ticked*, so a model the backend sized but nobody ticked is
  // absent from it and still has a known window.
  const described = typeof provider.describe === 'function' ? provider.describe({ model }) : null;
  if (described?.model === model && positive(described?.contextTokens)) return positive(described.contextTokens);
  const aboutThisModel = !model || model === provider.model || list.length === 0;
  if (!aboutThisModel) return null;
  return positive(provider.contextTokens) ?? positive(provider.meta?.contextTokens) ?? null;
}

function composeSystem(ctx, provider, requestSystem, session = null, model = null) {
  const chosen = skillsFor({
    skills: ctx.skills.skills,
    config: ctx.config,
    surface: 'chat',
    provider: provider.name,
    // What this machine can run, so a skill whose commands are one shell's
    // language is left out on a machine that speaks the other.
    shells: ctx.shells.ids,
    // The session's own tick-boxes, when it has an opinion. Narrowing only.
    selected: session?.skills ?? null,
    // What this provider can actually do, so a skill can ask for a capability
    // rather than naming every model that happens to have it.
    //
    // **`contextSize` first, and that ordering is the whole correctness of the
    // gate.** A local provider exposes the window AIDA actually opens as
    // `contextSize` and only the *model card's* number on `meta.contextTokens`,
    // and D75 separates them deliberately because they are far apart: LFM2.5's
    // card says 128,000 against an allocated 32,768, MiniCPM5's says 131,072
    // against 16,384. Reading the card would measure a floor against a window
    // four to eight times larger than the one the model is running in — for
    // exactly the models a floor exists to keep a large skill away from. It
    // would also look right, because the hosted models the gate is *for* report
    // the same number either way.
    capability: {
      contextTokens: skillWindowFor(provider, model ?? provider.model),
      supportsTools: Boolean(provider.supportsTools),
    },
  });

  // Order matters, and it is: what the caller asked for, then how to do
  // things, then what AIDA remembers. The caller's text stays first so nothing
  // added here can quietly override it. Memory comes last because it changes
  // most, and a cached prefix ends at the first change (D276); the working
  // directory joins the stable part in `composeTurn`.
  const memory = memoryParts(ctx, session?.id);
  const tail = [
    { label: 'memory', text: memory.long, stable: false },
    { label: 'conversation so far', text: memory.short, stable: false },
  ];
  if (chosen.length === 0) {
    const parts = systemPartsOf([{ label: 'instruction', text: requestSystem ?? '', stable: true }, ...tail]);
    return { system: joinParts(parts), parts, tools: null, used: [], trimmed: [] };
  }

  const { text, tools, trimmed } = composeSkills(chosen);
  const parts = systemPartsOf([
    { label: 'instruction', text: requestSystem ?? '', stable: true },
    { label: 'skills', text, stable: true },
    ...tail,
  ]);
  const system = joinParts(parts);
  // `used` is what actually went in, not what was chosen. A skill over the
  // character budget is skipped whole — `composeSkills` does not truncate it —
  // so reporting the chosen list made Overview name a skill that was not in the
  // prompt it claimed to be showing. A preview that lies is worse than none.
  return {
    system,
    parts,
    tools,
    used: chosen.map((sk) => sk.id).filter((id) => !trimmed.includes(id)),
    trimmed,
  };
}

/**
 * A conversation's current run of turns on one head (D464): when it began,
 * how many questions have been sent in it, and the rung it holds.
 */
export function cacheRunOf(session, head = session?.head) {
  if (!head || !Number.isFinite(head.at)) return null;
  const turns = liveTail(session).filter((m) => m?.role === 'user' && !m.aside && Number.isFinite(m.at) && m.at >= head.at).length;
  return { since: head.at, turns, effort: head.effort ?? null };
}

/** A conversation as `GET /sessions/:id` answers it: no head, its workdir and run (`withWorkdir` in sessions.js). */
function withWorkdirOf(ctx, session) {
  const { head: _head, ...shown } = session;
  // Pictures by link, as the session routes send them (D483).
  if (Array.isArray(shown.messages)) shown.messages = linkPictures(shown.messages);
  const cacheRun = cacheRunOf(session);
  return { ...shown, workdir: sessionWorkdir(ctx.config, session.id), ...(cacheRun ? { cacheRun } : {}) };
}

/**
 * About how many tokens a conversation's next request takes (D467): its last
 * call's own count and answer when that reply is still sent, else its text.
 * The larger of the two, since a count from another model's tokenizer is
 * near enough and text alone misses pictures.
 */
export function nextPromptTokens(ctx, session) {
  const tail = liveTail(session).filter((m) => !m.aside);
  const reply = [...tail].reverse().find((m) => m.role === 'assistant' && Array.isArray(m.spend?.calls) && m.spend.calls.length);
  // The last call's own size, not a looped turn's sum of every call (D529).
  const measured = windowOfCall(reply?.spend.calls.at(-1));
  const memory = session?.id ? memoryParts(ctx, session.id) : { long: '', short: '' };
  const counted = estimateTokens(`${memory.long}\n${memory.short}`) + estimateVolume(wireMessages(session));
  return Math.max(measured, counted);
}

/**
 * A conversation compacted first when its next request would not fit the
 * model about to answer it (D467): past the auto-compact line of that
 * model's window, as when it moves from a 1M-window model to a 200k one. For
 * a turn no panel drives (a scheduled prompt, an agent's task, the API); the
 * panel does the same before Send. In parts as it needs. Returns the
 * conversation as it is after, or as it was when nothing was needed or the
 * compaction could not be done (logged; the turn then says what the model
 * said).
 *
 * `held` (D490): the caller holds the conversation already (the queue's
 * send, a scheduled prompt), so its own hold does not refuse the compaction.
 *
 * `report` (D591): answered as `{ session, fits, … }` instead, so the queue
 * can tell a compaction that finished from one stopped or failed partway,
 * and hold the person's message rather than send the whole conversation to a
 * model it does not fit. `fits` is false only when a compaction was needed
 * and did not finish; then `stopped`, `error`, `detail` (the compaction's
 * own words), and `parts` of `of` kept when some were.
 */
export async function fitForModel(ctx, session, provider, model, { held = false, report = false } = {}) {
  const answer = (extra) => (report ? { session: extra.session ?? session, fits: true, compacted: false, ...extra } : (extra.session ?? session));
  if (!session?.id || !provider) return answer({});
  const { window, used, fits } = fitOf(ctx, session, provider, model);
  if (fits) return answer({});
  log.info('compact_to_fit', { sessionId: session.id, provider: provider.name, model, used, window });
  const done = await compactStoredSession(ctx, session.id, { provider: provider.name, model, held });
  const now = ctx.sessions.get(session.id) ?? session;
  if (done?.error) {
    log.warn('compact_to_fit_failed', { sessionId: session.id, provider: provider.name, model, error: done.error, detail: done.detail });
    // The parts done were kept (D468): a caller that sends anyway goes on what is stored now.
    return answer({
      session: done.compaction ? now : session,
      fits: false,
      compacted: Boolean(done.compaction),
      window,
      model: model ?? provider.model ?? null,
      stopped: done.error === 'compact_stopped',
      error: done.error,
      detail: done.why ?? done.detail ?? null,
      ...(done.compaction && Number.isInteger(done.compaction.of) ? { parts: done.compaction.parts ?? 0, of: done.compaction.of } : {}),
      // What the parts kept stand for, and the record they are in.
      ...(done.compaction ? { covers: Array.isArray(done.compaction.covers) ? done.compaction.covers.length : 0, compaction: done.compaction.id } : {}),
    });
  }
  return answer({
    session: now,
    compacted: true,
    window,
    model: model ?? provider.model ?? null,
    covers: Array.isArray(done?.compaction?.covers) ? done.compaction.covers.length : 0,
    parts: done?.compaction?.parts ?? 1,
    compaction: done?.compaction?.id ?? null,
  });
}

/**
 * Whether a conversation's next request fits the model about to answer it
 * (D467): at or under the auto-compact line of the window it states. A model
 * that states none fits, as nothing can be measured against it. Measured
 * only, nothing compacted: the queue asks it of a message it holds (D591).
 */
export function fitOf(ctx, session, provider, model) {
  const window = provider ? statedWindowFor(provider, model) : null;
  if (!window || !session) return { window: window ?? null, used: 0, fits: true };
  const used = nextPromptTokens(ctx, session);
  return { window, used, fits: used <= window * AUTO_COMPACT_AT };
}

/** The session a request names, or null. A bad id is not an error here — it is no session. */
function sessionOf(ctx, id) {
  return id && ctx.sessions ? ctx.sessions.get(id) : null;
}

/**
 * The composition, in one place, so the preview and the real turn cannot differ.
 *
 * The working directory is appended *after* tools are resolved rather than
 * inside `composeSystem`, because whether to mention it depends on whether
 * there is a tool to use it — and that is only known once the skills have
 * asked and the policy has answered.
 */
/**
 * `delegated` is a turn running as another conversation's subagent
 * (chat/delegate.js): its tools are cut to the ones the parent's turn was
 * offered, and it is never offered `ask_agent` itself — depth one.
 */
/**
 * The tools that are about the conversation rather than the machine:
 * `ask_agent`, and the house tools its ticks turn on (D313). One function, so
 * the turn's first list and the list rebuilt after `add_agent` or
 * `schedule_task` cannot differ.
 */
function ownTools(ctx, session, { delegated = null, provider = null } = {}) {
  const agents = agentTool(ctx, session, { delegated: Boolean(delegated), provider });
  // Every hand-off is written first (D525): offered beside ask_agent.
  const handover = agents ? handoverWriteTool(ctx, session, { delegated: Boolean(delegated), provider }) : null;
  // A turn working on another conversation's task may send it a note (D487).
  const tell = delegated?.parentId && provider?.supportsTools && typeof ctx.agentQueue?.queueNote === 'function' ? [tellParentTool()] : [];
  // And reads the handover it was given (D525).
  const reading = delegated?.handover && provider?.supportsTools ? [readHandoverTool] : [];
  return [...(agents ? [agents] : []), ...(handover ? [handover] : []), ...houseTools(ctx, session, { delegated: Boolean(delegated), provider }), ...tell, ...reading];
}

function composeTurn(ctx, provider, requestSystem, session, model = null, { delegated = null, clock = true } = {}) {
  const { parts: composed, tools: requested, used, trimmed } = composeSystem(ctx, provider, requestSystem, session, model);
  let shellTools = toolsFor(ctx, provider, requested, session?.tools ?? null);
  if (delegated) {
    const allowed = new Set(delegated.parentTools ?? []);
    shellTools = shellTools.filter((tool) => allowed.has(tool.name));
  }
  // The working directory is about the shell, so it is said only when the
  // shell is on the table; asking another conversation writes nothing here.
  const workdir = workdirBlock(ctx, session, shellTools);
  const tools = [...shellTools, ...ownTools(ctx, session, { delegated, provider })];
  // The working directory is part of the stable prefix: it is fixed for the
  // conversation. It goes after the last stable part, ahead of memory.
  const lastStable = composed.reduce((at, part, i) => (part.stable ? i : at), -1);
  const parts = systemPartsOf([
    ...composed.slice(0, lastStable + 1),
    { label: 'working directory', text: workdir, stable: true },
    ...composed.slice(lastStable + 1),
    // Last of all, after the cached prefix: it changes every minute (D313). A
    // conversation's head leaves it out and dates each line instead (D462).
    { label: 'clock', text: clock ? clockLine(tools) ?? '' : '', stable: false },
    // The conversation's drawboard, as it is now (D441): what is ticked, the sections on.
    { label: 'drawboard', text: session ? boardContextText(ctx, session, provider) : '', stable: false },
  ]);
  return { system: joinParts(parts), systemParts: parts, tools, used, trimmed };
}

/**
 * The turn's tools and system text from the conversation's cached head (D462),
 * and the update its question carries.
 *
 * A head is composed when the conversation has none, or when its key moved —
 * a compaction, a tick, an agent attached or removed, another model — and is
 * stored with the conversation. Otherwise the stored one is sent as it is, and
 * what changed since is `update`: the text for the question's line, with
 * `told`, what the head has then been told, to store once the line is.
 *
 * `at` dates the line in the update when the turn can schedule (the clock no
 * longer sits in the system text). Without a conversation there is nothing to
 * hold still, and the turn is composed as it always was.
 */
function turnHead(ctx, provider, requestSystem, session, model = null, { delegated = null, at = Date.now(), store = true, effort = null } = {}) {
  if (!session?.id) return { ...composeTurn(ctx, provider, requestSystem, session, model, { delegated }), update: null, told: null, fresh: true };
  let current = ctx.sessions?.get?.(session.id) ?? session;
  const keyOf = (composed, of) => headKey({
    provider: provider.name,
    model,
    tools: composed.tools,
    skills: composed.used,
    session: of,
    parentTools: delegated ? delegated.parentTools ?? [] : null,
  });
  let now = composeTurn(ctx, provider, requestSystem, current, model, { delegated, clock: false });
  let key = keyOf(now, current);
  // No clock in the update (D465): the model asks `current_time` when a task
  // needs the time, and nothing else is told it on every line.
  const clock = null;
  let head = current.head;
  const stale = !head || head.key !== key || !Array.isArray(head.systemParts) || !Array.isArray(head.tools);
  // A reset anyway — a compaction, another model — brings the held ticks in
  // with it (D471): one fresh write for both. Stored when the turn is real;
  // a preview composes as if.
  if (stale && current.pending) {
    const patch = pendingPatch(current);
    if (store) current = ctx.sessions.update(session.id, patch) ?? current;
    else current = { ...withPending(current), pending: undefined };
    now = composeTurn(ctx, provider, requestSystem, current, model, { delegated, clock: false });
    key = keyOf(now, current);
  }
  if (stale) {
    // What resets it, in words, for Overview (D469).
    const resets = resetReasons(head, key, { applied: current.applied ?? null, title: (id) => ctx.sessions?.get?.(id)?.title ?? null });
    // Dated by the question that starts it, so the run counts that question (D464).
    head = newHead(key, now, at, effort);
    if (store) ctx.sessions.update(session.id, { head });
    const update = clock ? updateFor(head, now, { clock }) : { text: null, told: head.told };
    return { ...now, system: joinParts(head.systemParts), systemParts: head.systemParts, tools: head.tools.map((t) => ({ ...t })), update: update.text, told: update.told, head, fresh: true, resets, held: [] };
  }
  /*
   * Held ticks (D471): told now, in effect at Apply. The skills' text goes as
   * it will be — a skill ticked on is followed from this message — and the
   * tools and agents as a notice of what is pending, since the tool list the
   * model can call stays the applied one until then.
   */
  const held = heldOf(ctx, provider, requestSystem, current, model, now, { delegated });
  const withSkills = (parts) => (parts.some((p) => p.label === 'skills')
    ? parts.map((p) => (p.label === 'skills' ? held.skills : p))
    : [...parts, held.skills]);
  const fresh = held.skills ? { ...now, systemParts: withSkills(now.systemParts) } : now;
  const update = updateFor(head, fresh, { clock, held: held.notice });
  return { ...now, system: joinParts(head.systemParts), systemParts: head.systemParts, tools: head.tools.map((t) => ({ ...t })), update: update.text, told: update.told, head, fresh: false, held: held.lines };
}

/**
 * What a conversation's held ticks change (D471), against what is applied:
 * the skills part as it will be, the notice the model is told, and the lines
 * Overview lists. Nothing when nothing is held.
 */
function heldOf(ctx, provider, requestSystem, current, model, now, { delegated = null } = {}) {
  if (!current?.pending) return { skills: null, notice: null, lines: [] };
  const would = composeTurn(ctx, provider, requestSystem, withPending(current), model, { delegated, clock: false });
  const names = (list) => list.map((t) => t.name);
  const was = names(now.tools);
  const will = names(would.tools);
  const toolsOff = was.filter((n) => !will.includes(n)).sort();
  const toolsOn = will.filter((n) => !was.includes(n)).sort();
  const skillsOff = now.used.filter((s) => !would.used.includes(s)).sort();
  const skillsOn = would.used.filter((s) => !now.used.includes(s)).sort();
  const on = (list) => (Array.isArray(list) ? list : []).filter((a) => a && !a.off).map((a) => a.id);
  const pendingAgents = Object.hasOwn(current.pending, 'agents') ? current.pending.agents : current.agents;
  const agentsWere = on(current.agents);
  const agentsWill = on(pendingAgents);
  const title = (id) => ctx.sessions?.get?.(id)?.title || id;
  const agentsOff = agentsWere.filter((id) => !agentsWill.includes(id)).map(title);
  const agentsOn = agentsWill.filter((id) => !agentsWere.includes(id)).map(title);
  const lines = [
    ...(toolsOff.length ? [`tools off: ${toolsOff.join(', ')}`] : []),
    ...(toolsOn.length ? [`tools on: ${toolsOn.join(', ')}`] : []),
    ...(skillsOff.length ? [`skills off: ${skillsOff.join(', ')}`] : []),
    ...(skillsOn.length ? [`skills on: ${skillsOn.join(', ')}`] : []),
    ...(agentsOff.length ? [`agents removed or switched off: ${agentsOff.join(', ')}`] : []),
    ...(agentsOn.length ? [`agents attached or switched on: ${agentsOn.join(', ')}`] : []),
  ];
  const told = [
    ...(toolsOff.length ? [`- Tools the user turned off, which still work until then: ${toolsOff.join(', ')}. Do not use them unless the user asks.`] : []),
    ...(toolsOn.length ? [`- Tools the user turned on, which cannot be called until then: ${toolsOn.join(', ')}.`] : []),
    ...(agentsOff.length ? [`- Agents the user removed or switched off, which can still be asked until then: ${agentsOff.join(', ')}. Do not ask them unless the user asks.`] : []),
    ...(agentsOn.length ? [`- Agents the user attached or switched on, which cannot be asked until then: ${agentsOn.join(', ')}.`] : []),
  ];
  const notice = told.length
    ? `Pending — settings the user changed, in effect once the user presses Apply (or at the next compaction):\n${told.join('\n')}`
    : null;
  const skillsPart = would.systemParts.find((p) => p.label === 'skills') ?? null;
  const skills = skillsOff.length || skillsOn.length ? (skillsPart ?? { label: 'skills', text: '', stable: true }) : null;
  return { skills, notice, lines };
}

/**
 * One model call that comes back with a short piece of prose, or a reason it did not.
 *
 * Shared by the two routes that summarise: `/chat/compact`, which replaces a
 * run of conversation, and `/chat/describe-run`, which replaces one command's
 * output. Everything below is the same argument in both cases and was worth
 * having once — the wall-clock deadline, the lowest reasoning effort the model
 * offers, no tools, discarding a partial answer, and saying which kind of
 * nothing came back. Only the instruction differs, so only the instruction is
 * passed in.
 *
 * Returns `{ summary }`, or `{ error, status, detail }` for the caller to send
 * on. It never throws and never writes a response itself: two routes reporting
 * the same failure two ways is how a panel ends up with two error messages for
 * one cause.
 */
/**
 * The model a request names, or the provider's own when it names none.
 *
 * A conversation is bound to a model, so a call made on its behalf — a turn, a
 * compaction, a run description — should be made *as* that conversation and not
 * as whatever the shared provider was last pointed at
 * ([D188](../../../SUMMARIZE.md#d188)).
 */
function namedModel(body, provider) {
  return typeof body?.model === 'string' && body.model ? body.model : provider.model;
}

/**
 * The service tier a turn asks for: Codex's `priority`, only when this
 * conversation has it on for **this provider and this model**, and the
 * provider still offers it there (D277, D282). The panel's dropdown is bound
 * to the model the same way; reading the provider alone sent `priority` to a
 * subagent call made on another model, or after the model changed by any path
 * but Apply — and a model without the tier answers 400.
 */
function serviceTierFor(session, provider, model) {
  if (session?.fast !== true || session.provider !== provider.name || session.model !== model) return null;
  const offered = provider.options?.fastModels;
  return Array.isArray(offered) && offered.includes(model) ? 'priority' : null;
}

/**
 * The cache length a turn asks for: `1h` whenever the provider offers it on
 * **this model** (D306, D326), the default since D604, unless this
 * conversation chose five minutes for **this provider**. Claude alone offers
 * it, on the models in `cacheTtlModels`; a provider that lists none offers it
 * on all of its models. The five minutes is bound to the provider as the
 * service tier is to the model, so a subagent call answered elsewhere takes
 * that provider's default.
 */
function cacheTtlFor(session, provider, model = null) {
  if (session?.cacheTtl === '5m' && session.provider === provider.name) return null;
  return hourOffered(provider, model) ? '1h' : null;
}

/** Whether a provider offers the hour on this model (D326). */
function hourOffered(provider, model = null) {
  const offered = provider.options?.cacheTtls;
  if (!Array.isArray(offered) || !offered.includes('1h')) return false;
  const models = provider.options?.cacheTtlModels;
  return !Array.isArray(models) || models.includes(model ?? provider.model);
}

/**
 * A subagent call on a model its Agents row chose carries that row's cache
 * length instead of the conversation's (`delegated.cacheTtl`, set only then),
 * and a scheduled task on a model it chose carries the task's (`cacheTtl`,
 * likewise set only then, D375).
 */
function turnCacheTtl(session, provider, delegated, model = null, chosen = undefined) {
  const own = delegated && Object.hasOwn(delegated, 'cacheTtl') ? delegated.cacheTtl : chosen;
  if (own !== undefined) return own !== '5m' && hourOffered(provider, model) ? '1h' : null;
  return cacheTtlFor(session, provider, model);
}

/**
 * How much this turn's model can hold, for the in-turn tool compaction.
 *
 * This used to read `describe().contextSize || describe().maxTokens || 128000`,
 * and **every link in that chain was dead**: `contextSize` is hardcoded `null`
 * in all five hosted adapters, and `describe()` has no `maxTokens` at all — the
 * field is `maxOutputTokens`. So the fallback that looks careful resolved to a
 * flat 128,000 for every hosted provider, measured. A million-token model
 * condensed tool output it had eight times the room for, and anything below
 * 128k never compacted and overflowed instead
 * ([D190](../../../SUMMARIZE.md#d190)).
 *
 * The named model's own window first, because a provider serves several and
 * they differ by an order of magnitude. Then the provider's current one, then
 * what a local runtime actually opened — `contextSize` means that there, and it
 * is the real ceiling rather than a number off a model card. The flat default
 * survives only as the answer for a provider that states nothing.
 */
function contextWindowFor(provider, model) {
  const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
  const listed = (provider.models ?? []).find((m) => (m.id ?? m) === model);
  const described = typeof provider.describe === 'function' ? provider.describe({ model }) : {};
  return positive(listed?.contextTokens)
    ?? positive(provider.contextTokens)
    ?? positive(described?.contextSize)
    ?? 128_000;
}

/**
 * A model's window only where someone stated it (D467): the model's listed
 * one, the provider's, or what a local runtime opened. Null otherwise —
 * `contextWindowFor`'s 128k guess is a fair floor for shrinking a turn's own
 * results, and the wrong reason to compact a conversation or refuse a fallback.
 */
function statedWindowFor(provider, model) {
  const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
  const listed = (provider?.models ?? []).find((m) => (m?.id ?? m) === model);
  const described = typeof provider?.describe === 'function' ? provider.describe({ model }) : {};
  return positive(listed?.contextTokens) ?? positive(provider?.contextTokens) ?? positive(described?.contextSize);
}

/** The output ceiling is independent of the context window (D192). */
function outputCeilingFor(provider, model) {
  const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
  const listed = (provider.models ?? []).find((m) => (m.id ?? m) === model);
  const described = typeof provider.describe === 'function' ? provider.describe({ model }) : {};
  return positive(listed?.maxOutputTokens)
    ?? positive(provider.maxOutputTokens)
    ?? positive(described?.maxOutputTokens)
    ?? 8_192;
}

/**
 * What a count of calls cost through an API key (D540), at the key's tier
 * (Fast or standard); null for a subscription, a local model, or a model
 * with no price. A turn's and a compaction's (D620). Where the provider said
 * what it billed (`billed`, OpenRouter, D634), that amount, unpriced.
 */
function keyCostOf(ctx, provider, model, counted, where = {}, billed = null) {
  if (billed) return billedCost(billed, { model: model ?? provider.model });
  const vendor = keyVendorOf(provider);
  if (!vendor || !counted) return null;
  try {
    const fast = readKey(provider.name, ctx.config?.home ? { home: ctx.config.home } : {})?.fast === true;
    return turnCost(counted, { vendor, model: model ?? provider.model, fast });
  } catch (err) {
    log.warn('turn_cost_failed', { ...where, message: err?.message });
    return null;
  }
}

async function askForSummary(ctx, provider, { text, system, advice, maxTokens = 4_096, signal, model = null, effort = undefined, workdir = null, conversationIds = null, progress = null }) {
  let summary = '';
  let thought = 0;
  let failure = null;
  let stopReason = null;
  let stopDetail = null;
  /*
   * What the provider said the request used (D620), on every answer, a
   * failed one too: it was billed. A request cut off before the provider
   * said (a Stop, a dropped connection) has none, and nothing is guessed.
   */
  const used = [];
  const withUsage = (answer) => (used.length ? { ...answer, usage: used } : answer);
  // Whatever the caller gave us, or nothing at all. A compaction runs until it
  // finishes or until someone stops it; there is no clock here any more.
  const deadline = signal ?? new AbortController().signal;
  const startedAt = Date.now();
  // The model the request goes to, which is what a failure names: the
  // conversation's, not the provider's shared pick, which is whichever model
  // that provider was last pointed at, often for another chat.
  const asked = model ?? provider.model;
  const stopped = () => ({
    status: 409,
    error: 'compact_stopped',
    detail: `Stopped after ${Math.round((Date.now() - startedAt) / 1000)}s. ${advice}`,
  });

  try {
    for await (const event of provider.stream({
      signal: deadline,
      messages: [{ role: 'user', content: text }],
      system,
      // The conversation's own model, when the caller named one. Null falls
      // through to the provider's current choice, which is right for a caller
      // that never bound one.
      ...(model ? { model } : {}),
      // No tools: this is a summarising turn, and a model reaching for the
      // shell here would be acting on a conversation rather than describing it.
      tools: [],
      // `agy` runs in a folder, here as a one-off conversation apart from the
      // chat's own (D517): AIDA's summary from its record, when `agy` could
      // not write it in its conversation.
      ...(workdir ? { workdir, oneOff: true } : {}),
      // The conversation's ids, for a custom header that sends them (D527).
      ...(conversationIds ? { conversationIds } : {}),
      /**
       * The least reasoning the model offers, with the caller's output budget.
       *
       * `max_tokens` on this dialect counts **reasoning tokens too**. Luna's
       * standing effort is `max`, so a 1,024-token budget was spent thinking
       * about the summary and the request ended with `content` empty — which
       * surfaced as "openai/gpt-5.6-luna returned nothing", a true statement
       * about the wire and a useless one about the cause.
       *
       * Summarising is the wrong place to spend a reasoning budget anyway: the
       * facts are all in the text and the task is to compress them, not to work
       * anything out. An override, so the model's own setting is untouched for
       * the next real turn.
       *
       * Unless a compaction names one (D596): a rung, or null for the model's
       * own standing one. The lowest is the writing model's own, not the one
       * the provider was last pointed at.
       */
      effort: effort === undefined ? lowestEffort(effortsOf(provider, asked)) : (effort ?? undefined),
      maxTokens,
    })) {
      // Shown in the chat as it comes (D563): the reasoning, and the summary
      // being written; a model that shows no reasoning says how much, as a step.
      if (event.type === 'text') { summary += event.text; progress?.text(event.text); }
      if (event.type === 'thinking') {
        thought += event.text?.length ?? 0;
        progress?.thinking(event.text);
        if (event.stated) progress?.step(event.stated);
      }
      // Both of these were being dropped, which is why every failure here read
      // as "returned nothing" — a sentence that is true of the text and says
      // nothing about the cause. A 400, a refusal and a genuinely empty reply
      // are three different problems with three different fixes.
      if (event.type === 'error') failure = event;
      if (event.type === 'done') {
        if (event.usage && typeof event.usage === 'object') used.push(event.usage);
        stopReason = event.stopReason ?? stopReason;
        // Why it ended, in the adapter's words (D451): a reply that ended on a
        // tool call it could not make reads as empty without them.
        if (typeof event.stopDetail === 'string' && event.stopDetail) stopDetail = event.stopDetail;
      }
    }
  } catch (err) {
    // An abort here is the deadline, not the user: neither route has a client
    // stream to disconnect. Reporting it as a provider failure would blame the
    // model for a rule we imposed.
    if (deadline.aborted) {
      log.info('summarise_stopped', { provider: provider.name, model: asked, ms: Date.now() - startedAt });
      return withUsage(stopped());
    }
    log.warn('summarise_failed', { provider: provider.name, model: asked, code: err?.code, message: err?.message });
    return withUsage({ status: 502, error: err?.code ?? 'compact_failed', detail: err?.message });
  }

  // A local adapter turns an abort into a normal `done` rather than a throw, so
  // the deadline is checked on the way out as well as in the catch. Whatever it
  // wrote before the bell is *discarded*: this text replaces something, and half
  // a summary cut mid-sentence is worse than none — it looks complete and is
  // missing whatever came after the cut.
  if (deadline.aborted) {
    log.info('summarise_stopped', { provider: provider.name, model: asked, ms: Date.now() - startedAt });
    return withUsage(stopped());
  }

  // A provider that said what was wrong is quoted rather than summarised as
  // silence. `gpt-6-astra returned nothing` was the report for an HTTP 400
  // naming the parameter that caused it.
  if (failure) {
    log.warn('summarise_provider_error', { provider: provider.name, model: asked, code: failure.code });
    return withUsage({
      status: 502,
      error: failure.code ?? 'compact_failed',
      detail: `${asked}: ${failure.message ?? 'the provider reported an error'}`,
    });
  }

  summary = summary.trim();
  if (!summary) {
    // Say which kind of nothing. A model that thought and never answered has
    // run out of budget mid-reasoning; one that refused has decided not to; one
    // that produced nothing at all has a third problem. Three fixes, so three
    // messages — and the stop reason is what tells them apart.
    log.warn('summarise_empty', { provider: provider.name, model: asked, thoughtChars: thought, stopReason, stopDetail });
    // Ended for a reason of its own that is not a refusal (D451): said in the
    // adapter's words, not as thinking or silence, and the caller may split.
    if (stopReason === 'other') {
      return withUsage({ status: 502, error: 'empty_summary', endedEarly: true, detail: `${asked} wrote nothing. ${stopDetail ?? 'It ended the reply early.'}` });
    }
    const detail = stopReason === 'refusal'
      // Measured on claude-opus-5 over the claude-code path: the same request
      // is answered or refused depending on the *transcript*, not the
      // instruction — one mentioning a token file and a local port was refused
      // where a shorter one was summarised. So this is about the conversation
      // being compacted, and pointing at the prompt would send someone the
      // wrong way.
      ? `${asked} refused to summarise this conversation. That is a decision about the transcript rather than about the request — compact a different range, or use another model for this one.`
      : thought
        ? `${asked} spent the whole reply thinking (${thought.toLocaleString()} characters of reasoning) and wrote nothing. Lower its reasoning effort in Tools, or try a shorter one.`
        : `${asked} returned nothing${stopReason && stopReason !== 'end_turn' ? ` (${stopReason})` : ''}.`;
    return withUsage({ status: 502, error: stopReason === 'refusal' ? 'compact_refused' : 'empty_summary', detail });
  }
  return withUsage({ summary });
}

/**
 * Drive one turn, and say everything it does down `stream`.
 *
 * Lifted out of `POST /chat` unchanged so that the socket can run the same
 * turn the route does. `stream` is anything with `openStream`'s four
 * members — `signal`, `closed`, `send`, `close` — which is the whole of
 * what this needs from a transport, and the reason there is one
 * implementation of the loop rather than one per wire.
 *
 * The caller has already validated the body and resolved the provider,
 * because those two are answered differently on each transport: a route
 * has a status code to refuse with, and a socket has only a frame.
 */
/** A rate limit as a provider says it: waiting one out, or giving up on one. */
export function rateLimited(event) {
  return event?.type === 'rate_limited' || (event?.type === 'error' && event.code === 'rate_limited');
}

/** Spent credit (D542), as each adapter says it. */
const OUT_OF_CREDIT = new Set(['credits_exhausted', 'out_of_credit']);
/** A key or sign-in refused (D542): the fallback, with its own, still answers. */
const REFUSED = new Set(['key_refused', 'unauthorized', 'forbidden', 'signin_expired']);

/**
 * Why an event moves the turn to the conversation's fallback (D385), or null:
 * a rate limit at its first wait, or an overload once its own retries — 5 s,
 * 10 s, 15 s — are spent (D457). And (D542) spent credit, a key or sign-in
 * refused, or a server error after the adapter's own retries: a 5xx, or the
 * connection lost. A request refused as it stands (a 400, a model not
 * offered, a prompt too long) never moves: the fallback would be asked the
 * same thing.
 */
/**
 * A conversation as another vendor's model can be sent it (D667): an
 * assistant line in Gemini's own parts (a `functionCall`, a `text` part with
 * no `type`, a thought, its `thoughtSignature`) becomes the house blocks every
 * adapter reads, `tool_use` and `text`; a thinking block, signed for its own
 * vendor alone, is left out. Measured: OpenAI refused Gemini's parts with
 * "Missing required parameter: 'input[2].content[0].type'". A line already in
 * house blocks is kept as it is.
 */
export function forAnotherVendor(messages) {
  const geminiPart = (p) => Boolean(p) && typeof p === 'object' && !('type' in p)
    && ('functionCall' in p || 'thoughtSignature' in p || 'thought' in p || typeof p.text === 'string');
  return messages.map((m) => {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) return m;
    if (!m.content.some((p) => geminiPart(p) || p?.type === 'thinking' || p?.type === 'redacted_thinking')) return m;
    const content = [];
    for (const p of m.content) {
      if (p?.type === 'thinking' || p?.type === 'redacted_thinking') continue;
      if (!geminiPart(p)) { content.push(p); continue; }
      if (p.thought === true) continue;
      if (p.functionCall) {
        const call = p.functionCall;
        content.push({ type: 'tool_use', id: call.id ?? `fc-${content.length}-${call.name}`, name: call.name ?? '', input: call.args ?? {} });
      } else if (typeof p.text === 'string' && p.text) {
        content.push({ type: 'text', text: p.text });
      }
    }
    return { ...m, content: content.length ? content : [{ type: 'text', text: '' }] };
  });
}

export function fallbackReason(event) {
  if (rateLimited(event)) return 'rate_limited';
  if (event?.type !== 'error') return null;
  if (event.code === 'overloaded') return 'overloaded';
  if (OUT_OF_CREDIT.has(event.code)) return 'out_of_credit';
  if (REFUSED.has(event.code)) return 'refused';
  if (event.code === 'connection_failed') return 'server_error';
  if (event.code === 'backend_error' && (event.retryable === true || /\bHTTP 5\d\d\b/.test(String(event.message ?? '')))) return 'server_error';
  return null;
}

/**
 * A provider's stream with what it throws turned into one last `error`
 * event, carrying the original as `thrown`. The OpenAI-compatible adapter
 * throws where the others yield, and the fallback has to hear both (D457).
 */
export async function* asEvents(stream) {
  try {
    yield* stream;
  } catch (err) {
    if (!err?.code || err.code === 'aborted') throw err;
    yield { type: 'error', code: err.code, message: err.message, thrown: err };
  }
}

/**
 * The conversation's text fallback (D385) as a provider and model to call, or
 * null: none set, the same as the model answering, a provider that is gone, or
 * a model it no longer offers.
 */
export function fallbackFor(ctx, session, provider, model) {
  const chosen = session?.fallback;
  if (!isModelRef(chosen)) return null;
  if (chosen.provider === provider?.name && chosen.model === model) return null;
  let target;
  try { target = ctx.providers.resolve(chosen.provider); } catch { return null; }
  const offered = Array.isArray(target?.models) ? target.models.map((m) => m?.id ?? m) : [];
  if (offered.length && !offered.includes(chosen.model)) return null;
  return { provider: target, model: chosen.model };
}

/**
 * Settings → Compact (D592): the model chosen to write this conversation's
 * summary, as a provider name and model, or null: none chosen, a provider
 * that is gone, or a model it no longer offers. Then the writer is what it
 * was: the model asked for, or the conversation's own.
 */
/** The rungs a provider offers on one of its models: its own list, else the provider's. */
function effortsOf(provider, model) {
  const options = provider?.options;
  return options?.byModel?.[model]?.efforts ?? options?.efforts ?? null;
}

/**
 * The rung a compaction of this conversation is written at (D596), as
 * `askForSummary` takes it: a rung, null for the model's own standing one, or
 * undefined for the least it offers.
 *
 * Settings → Compact's Effort, when the writing model offers it. Default, or a
 * rung it does not offer: with a Compact model chosen, its lowest; on Default,
 * this chat's own effort, as a turn sends it — the one it chose, on its own
 * provider, else the model's standing one.
 */
export function compactEffortFor(session, provider, model, { chosen = false } = {}) {
  const offered = effortsOf(provider, model);
  const picked = session?.compactEffort;
  if (typeof picked === 'string' && Array.isArray(offered) && offered.includes(picked)) return picked;
  if (chosen) return undefined;
  const own = session?.provider === provider?.name && typeof session?.effort === 'string' && session.effort ? session.effort : null;
  if (own && own !== 'none' && (!Array.isArray(offered) || offered.includes(own))) return own;
  return null;
}

/**
 * The rung a turn that moved to the fallback is sent at (D602): Settings →
 * Fallback's Effort when the fallback model offers it, else undefined — the
 * model's own default, as every fallback ran before there was a choice.
 */
export function fallbackEffortFor(session, provider, model) {
  const picked = session?.fallbackEffort;
  const offered = effortsOf(provider, model);
  if (typeof picked === 'string' && picked && Array.isArray(offered) && offered.includes(picked)) return picked;
  return undefined;
}

/** `{ from, to, top }` from an `effort_lowered` event (D599): asked, sent, and the most the model takes. */
function effortLoweredOf(event) {
  const top = Array.isArray(event.offered) && event.offered.length ? event.offered.at(-1) : event.to;
  return { from: String(event.from), to: String(event.to ?? 'none'), top: String(top ?? 'none') };
}

export function compactModelFor(ctx, session) {
  const chosen = session?.compactModel;
  if (!isModelRef(chosen)) return null;
  let target;
  try { target = ctx.providers.resolve(chosen.provider); } catch { return null; }
  if (!target) return null;
  // An account switched off on its card writes nothing (D549): its own does.
  if (switchedOff(ctx, target.name ?? chosen.provider)) return null;
  const offered = Array.isArray(target.models) ? target.models.map((m) => m?.id ?? m) : [];
  if (offered.length && !offered.includes(chosen.model)) return null;
  return { provider: target.name ?? chosen.provider, model: chosen.model };
}

export async function runChatTurn(ctx, { body, provider, stream, client = null, delegated = null, headless = false, scheduled = null, aside = null, bare = false, cacheTtl = undefined, answer = null, onTurn = null }) {

  /**
   * The turn owns the loop; this response only watches it.
   *
   * **A disconnect no longer ends the turn.** It used to, and the rule was
   * written into this file as `signal: stream.signal` and four
   * `if (stream.closed) break` — so a closed side panel, a collected MV3
   * worker and a pressed Stop button were one event with one meaning. That
   * was right when a turn was a question and an answer. It is wrong for the
   * runs §17.7 is about, where walking away is the ordinary case.
   *
   * So the socket closing now means only *this reader left*. Ending a turn is
   * something you ask for, at `POST /chat/turns/:id/stop`, which the panel's
   * Stop button calls before it disconnects.
   *
   * **The cost, taken deliberately:** a hosted model keeps billing with
   * nobody attached, and there is no detached deadline — a turn runs until it
   * finishes or is stopped. `chat_finished` records `attached` so a turn that
   * ended with no reader is answerable after the fact.
   */
  /**
   * The model this turn answers on, decided once and never re-read.
   *
   * A turn is not one request. A tool-calling run re-enters `provider.stream`
   * per round, and every adapter resolves `reqModel || currentModel()` — so
   * with nothing passed, `currentModel()` was asked again each round and a
   * switch in the picker (or a *second conversation* starting on the same
   * shared provider) moved the turn mid-flight. Measured: round 1 to
   * `gemini-3.8-flash-high`, round 2 to `claude-sonnet-4-6`, one turn.
   *
   * Two things made that worse than "it used a different model". The turn
   * records its model here, at creation, so `chat_finished` reported the one
   * it *started* with. And the conversation being replayed carries the first
   * model's `thoughtSignature` parts, which the second is not the author of
   * ([D181](../../../SUMMARIZE.md#d181)).
   *
   * The body names it because the conversation owns it now: a session is
   * bound to a model, and two sessions may hold different ones at once
   * ([D188](../../../SUMMARIZE.md#d188)). Falling back to `provider.model`
   * keeps a caller that names nothing — the gateway, a `curl` — working as
   * it did.
   */
  // `let`, as `provider` is: a rate limit can move the turn to the
  // conversation's fallback (D385), and everything below reads the moved one.
  let model = namedModel(body, provider);
  /**
   * The rung this turn runs at, recorded beside the model it runs on.
   *
   * `none` is normalised away rather than stored. It is what the panel's
   * effort control reports for a model with no rungs to offer — an absent
   * setting, not a level — and writing it into a transcript would put a
   * reasoning budget against a model that has none.
   */
  const effort = typeof body.effort === 'string' && body.effort && body.effort !== 'none'
    ? body.effort
    : null;

  const turn = ctx.turns.create({
    sessionId: body.sessionId ?? null,
    messageId: body.messageId ?? null,
    provider: provider.name,
    model,
    effort,
    // Only from the scheduler's own arguments, never from the body (D394).
    scheduled: Boolean(scheduled),
    aside: scheduled && aside === 'ping' ? 'ping' : null,
  });
  // Any turn in a conversation cancels its idle countdown to a summary as an
  // agent (D458): a parent asking, the person typing, a scheduled task.
  if (turn.sessionId) cancelIdleCompact(ctx, turn.sessionId);

  // Every event the loop produces goes to the turn, which records it and
  // fans it out. The response is one subscriber among however many attach.
  //
  // Except a turn with no panel driving it: a subagent's, whose readers are
  // its parent's, which `askAgent` arranges once it has the turn; and a
  // scheduled one, whose readers are whichever panels open its conversation.
  // Counting the caller as a reader would keep a turn that needs an approval
  // from parking when nobody is there to give it.
  const detached = headless || Boolean(delegated);
  if (!detached) ctx.turns.attach(turn);
  onTurn?.(turn);

  /*
   * The question, written by the agent before a word of the answer (D234).
   *
   * It was the panel that wrote it — Send saved the transcript and the save
   * was the signal ([D229](../../../SUMMARIZE.md#d229)). That made the
   * question depend on the asker still being there a moment later, and a
   * panel closed between the save and the reply left an answer to a question
   * nobody had written down. The asker sends the line it drew, id and all, so
   * the record and the screen carry the same one, and this writes it.
   *
   * Announced to the other devices at once, because it is the news: the
   * question exists now, and `turn_started` below is only useful to a device
   * that already has it.
   */
  if (turn.sessionId && body.question) {
    try {
      // `from` — "asked by another conversation" — is the agent's to write,
      // never a caller's: a panel could otherwise label its own question as
      // somebody else's. `scheduled` — the task that sent it — likewise, and
      // it comes from the scheduler's own argument, never from the body.
      // `aside` (D394) the same: a ping's question, marked by the scheduler.
      // `answer` (D459) likewise: a queued agent task's answer, from the queue's
      // own argument, never the body.
      // `wire` (D536), the framed text an agent's task was sent as, likewise:
      // a line the model reads differently from what the screen shows is the
      // agent's to write.
      const { from, wire, scheduled: _claimed, aside: _aside, answer: _answer, ...asked } = body.question;
      const line = {
        ...asked,
        ...(delegated && from ? { from } : {}),
        ...(delegated && typeof wire === 'string' && wire ? { wire } : {}),
        ...(answer ? { answer } : {}),
        ...(scheduled ? { scheduled } : {}),
        ...(turn.aside ? { aside: turn.aside } : {}),
      };
      const written = ctx.sessions.writeMessage(turn.sessionId, { ...line, role: 'user' });
      if (written) {
        await ctx.sessions.flush(turn.sessionId);
        ctx.live?.announce?.(turn.sessionId, written.at, client);
      }
    } catch (err) {
      log.warn('question_not_written', { id: turn.id, sessionId: turn.sessionId, message: err?.message });
    }
  }

  /*
   * And from here the agent keeps the reply on disk as it is written, so
   * closing every panel costs nothing (D234). `scribe.js` carries the
   * reasoning; this file only has to hand it every event and close it at the
   * end, in that order, so the last write carries how the turn ended.
   */
  const scribe = startScribe(ctx, turn, { client });
  // Subscribed to the turn rather than to this response: the writing has to
  // outlive every reader, which is the whole point of it.
  turn.events.on('event', scribe.note);

  // And the other devices on this conversation are told it has begun, so they
  // can pick it up now rather than at its first save.
  if (turn.sessionId) ctx.live?.announceTurn?.(turn.sessionId, turn.id);
  const onEvent = (event) => stream.send(event);
  turn.events.on('event', onEvent);
  /**
   * This reader leaving — which is now all a disconnect means.
   *
   * Idempotent and wired to both ends: the socket dying calls it, and so does
   * the loop finishing. Without the first, `subscribers` would stay at one
   * for the whole of a detached run and `attached` in the finished log would
   * always say true, which is exactly the question it exists to answer.
   */
  let reading = !detached;
  const leave = () => {
    turn.events.off('event', onEvent);
    if (!reading) return;
    reading = false;
    ctx.turns.detach(turn);
  };
  stream.signal.addEventListener('abort', leave, { once: true });
  /*
   * Stopped — by another device, a parent turn, `POST /chat/turns/:id/stop` —
   * is over for this reader the moment it is stopped (D308).
   *
   * `stop` marks the turn finished and sends `ended` at once, and every
   * follower closes on it. This stream closed only in the `finally` below,
   * after the loop let go — and a model still awaiting its next chunk, or a
   * command still running, can take a long time to notice the abort. The
   * device that started the turn was told `ended` and then nothing, and kept
   * drawing it as running.
   */
  const onStopped = (snap) => {
    if (snap?.state !== ctx.turns.STATE.STOPPED) return;
    leave();
    stream.close();
  };
  turn.events.once('end', onStopped);

  const started = turn.startedAt;
  // A conversation from before the upstream ids existed gets them here, on
  // its first turn since (D283).
  const session = body.sessionId && ctx.sessions?.ensureKeys
    ? ctx.sessions.ensureKeys(body.sessionId)
    : sessionOf(ctx, body.sessionId);
  /*
   * Prompt only (D363), for a scheduled task that asks for it: nothing is
   * composed — no instruction, skills, memory, working directory or clock,
   * and no tool of any kind. An option of the caller's, never read from the
   * request body.
   */
  // The question as it was just written down, for its time and any update it
  // was first sent with (a retry asks the same line again).
  const asked = !bare && session?.id && body.question
    ? (ctx.sessions.get(session.id)?.messages ?? []).find((m) => m?.id === body.question.id && m.role === 'user') ?? null
    : null;
  // From the conversation's cached head (D462): the same tools and system text
  // as the turn before, unless something that resets it happened.
  const composed = bare
    ? { system: '', systemParts: [], tools: [], used: [], update: null }
    : turnHead(ctx, provider, body.system, session, model, { delegated, at: asked?.at ?? Date.now(), effort: body.effort });
  let { system, systemParts, tools, used: skillsUsed } = composed;
  // Every command this turn runs lands in the conversation's own directory,
  // which is also what the prompt above told the model.
  const cwd = session ? sessionWorkdir(ctx.config, session.id) : null;
  const conversation = [...body.messages];
  /*
   * What changed since the head, told in front of the question and kept on
   * its line (D462), so every later turn sends it again unchanged. Once per
   * line: a retry sends the update it was first sent with. A ping's line is
   * never sent again, so its update is sent and not kept.
   */
  let lineUpdate = typeof asked?.update === 'string' ? asked.update : composed.update ?? null;
  // Written even when there is nothing to say (an empty one), so a retry of a
  // line first sent without an update is sent without one again.
  if (asked && asked.update === undefined && !turn.aside && !bare && composed.head) {
    try {
      ctx.sessions.writeMessage(session.id, { ...asked, update: lineUpdate ?? '' });
      if (lineUpdate) ctx.sessions.update(session.id, { head: { ...composed.head, told: composed.told } });
      turn.emit({ type: 'update', messageId: asked.id, text: lineUpdate ?? '' });
    } catch (err) {
      log.warn('update_not_written', { id: turn.id, sessionId: session.id, message: err?.message });
    }
  }
  if (lineUpdate) {
    const last = conversation.at(-1);
    const carries = (content) => (Array.isArray(content)
      ? content.some((p) => p?.type === 'text' && typeof p.text === 'string' && p.text.includes(lineUpdate))
      : typeof content === 'string' && content.includes(lineUpdate));
    if (last?.role === 'user' && !carries(last.content)) {
      conversation[conversation.length - 1] = { ...last, content: insertUpdate(last.content, lineUpdate) };
    }
  }
  // No round cap. A model working through a directory a file at a time is not
  // malfunctioning at the ninth file; a model asking the same thing three
  // times running is, and that is what this watches for.
  const guard = createLoopGuard();
  let textChars = 0;
  // For a turn you stop (D537): the words since the last tool ran, the rounds
  // an adapter that runs its own has finished, and whether `done` already
  // carried the rounds as sent.
  let wordsSinceTool = '';
  let ownRoundsSoFar = null;
  let sentByDone = false;
  /**
   * A turn you stop gets no last `done`, so its rounds were never kept as
   * sent (D477) and went back as prose: the cache missed from that turn on.
   * The rounds that finished are kept, with the words since the last tool
   * ran; a round cut mid-way is not one of them. Said by `stop` — the one
   * way a turn is aborted, and only once — before `ended` closes the
   * readers' streams.
   */
  const keepStoppedRounds = () => {
    if (sentByDone || turn.aside) return;
    let rounds = conversation.slice(body.messages.length);
    if (ownRoundsSoFar) {
      try { rounds = ownRoundsSoFar(); } catch { rounds = null; }
    }
    const sent = sentOf(rounds, null, wordsSinceTool);
    if (sent) turn.emit({ type: 'kept', sent });
  };
  turn.onStop = keepStoppedRounds;
  /*
   * Rounds whose words wrote a command record themselves (D456): a `[ran]` …
   * `[output]` block for a command nobody ran. That round's calls are answered
   * without running — they were decided on output the model invented — and a
   * second such round ends the turn.
   */
  let madeUp = 0;
  const NOT_RUN = 'Not run: your reply wrote a command record itself, and a command result only comes from a tool call. '
    + 'Nothing in this round was run. Run the command you need, read its real output, then decide.';
  // Calls run by the adapter itself rather than handed back as tool_use.
  // Outside the loop because that runtime has no loop here to count with.
  let executed = 0;

  /*
   * One switch for both roads a tool call arrives by — the adapter's own
   * `executeTool`, and a `tool_use` handed back to the loop below. They were
   * two copies of the same `if`, which was fine while there was one tool.
   *
   * `ask_agent` runs only when this turn was offered it: a model naming a tool
   * it was never given is told so, as any unknown tool is.
   */
  const offered = new Set(tools.map((t) => t.name));
  /*
   * After a house tool changes what the conversation has, its part of the
   * list is rebuilt *in place* (D313): the adapters read `tools` again on
   * every round, so an agent attached now can be asked in the next one, and a
   * task just added can be cancelled. The shell tools are left as they were.
   */
  const rebuildOwnTools = () => {
    /*
     * Only when the head resets (D462): an agent attached or removed. A task
     * added changes no tool's name, and what it changes in a description is
     * told in the next line's update, so the tools stay as they were sent.
     */
    if (bare) return;
    const next = turnHead(ctx, provider, body.system, session, model, { delegated });
    if (!next.fresh) return;
    ({ system, systemParts } = next);
    tools.splice(0, tools.length, ...next.tools);
    offered.clear();
    for (const t of tools) offered.add(t.name);
  };
  /*
   * What the user said this turn: the message, and a steer taken since
   * (D478). `update_memory` rewrites the summary only when it names it (D484).
   */
  const userSaid = () => [body.messages.at(-1)?.content, ...(turn.arrived ?? []).filter((a) => a.kind === 'steer').map((a) => a.text)]
    .map((c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : ''))
    .join('\n');
  let house = session?.id
    ? createHouseCalls(ctx, { turn, sessionId: session.id, refresh: rebuildOwnTools, provider, asked: userSaid, delegated })
    : null;
  /*
   * The room this turn has left in its model's window, in tokens, for
   * `ask_agent` to fit a reply into (D342). An estimate, and a cautious one:
   * what the turn started with, every result handed back since, the text it
   * has written, and the model's room to answer held back. Results the
   * compaction later shrinks still count whole, so it only ever errs small.
   *
   * Calls in one round run together (`runToolRound`), so the room is shared
   * among the agent calls still running when each one ends: the first back
   * cannot take what the others will need.
   */
  let windowTokens = contextWindowFor(provider, model);
  let reserveTokens = Math.min(outputCeilingFor(provider, model), Math.floor(windowTokens / 4));
  const startTokens = estimateTokens(system ?? '') + estimateVolume(body.messages);
  let resultTokens = 0;
  let agentCallsRunning = 0;
  const roomLeft = () => {
    const used = startTokens + estimateTokens(JSON.stringify(tools)) + resultTokens + Math.ceil(textChars / 4);
    return Math.max(0, windowTokens - reserveTokens - used) / Math.max(1, agentCallsRunning);
  };
  /*
   * What reached this turn while it ran (D478): the person's steers and the
   * agents' answers, taken from the conversation's line when a call ends and
   * put at the end of its result, so the model reads them at its next round.
   * Only a turn in a conversation, and only its own line's; a ping runs bare,
   * with no tools, so never comes here; the line holds them while a restart
   * has it paused, and a turn being stopped takes nothing it would not read.
   */
  const takesArrivals = Boolean(session?.id) && typeof ctx.agentQueue?.takeForTurn === 'function';
  const withArrivals = (result, round) => {
    if (!takesArrivals || !result || turn.stopped) return result;
    const taken = ctx.agentQueue.takeForTurn(session.id);
    if (!taken.length) return result;
    const at = Date.now();
    for (const a of taken) {
      if (a.kind === 'steer') turn.emit({ type: 'arrived', kind: 'steer', id: a.id, text: a.text, round, at });
      // An agent's note (D487): its words, and who sent it.
      else if (a.kind === 'note') turn.emit({ type: 'arrived', kind: 'note', id: a.id, text: a.text, agent: a.agent, title: a.title, sessionId: a.sessionId, round, at });
      else turn.emit({ type: 'arrived', kind: 'answer', id: a.id, text: clipArrival(a.text), agent: a.agent, title: a.title, sessionId: a.sessionId, status: a.status, round, at });
    }
    const said = arrivalsText(taken);
    const content = typeof result.content === 'string' ? `${result.content}\n\n${said}`
      : Array.isArray(result.content) ? [...result.content, { type: 'text', text: said }]
        : said;
    return { ...result, content };
  };
  const dispatchTool = async (call, round) => {
    wordsSinceTool = '';
    const tool = canonicalToolName(call.name);
    if (tool === AGENT_TOOL_NAME) agentCallsRunning += 1;
    try {
      const result = withArrivals(await runTool(call, round), round);
      if (typeof result?.content === 'string') resultTokens += estimateTokens(result.content);
      return result;
    } finally {
      if (tool === AGENT_TOOL_NAME) agentCallsRunning -= 1;
    }
  };
  const runTool = async ({ name, input }, round) => {
    const tool = canonicalToolName(name);
    if (tool === SHELL_TOOL_NAME) {
      return runShellTool({
        ctx,
        input,
        emit: (e) => turn.emit(e),
        signal: turn.signal,
        origin: shellOrigin(provider),
        cwd,
        round,
      });
    }
    if (tool === AGENT_TOOL_NAME && offered.has(AGENT_TOOL_NAME)) {
      return askAgent(ctx, {
        parentTurn: turn,
        parentSession: session,
        parentTools: tools.map((t) => t.name),
        input,
        runTurn: (options) => runChatTurn(ctx, options),
        validate: validateBody,
        // After a task it finished, the child is compacted (D365).
        compact: (id, options) => compactStoredSession(ctx, id, options),
        room: roomLeft,
      });
    }
    if (HOUSE_TOOLS.has(tool) && offered.has(tool) && house) return house.run(tool, input);
    return null;
  };

  // Which model is answering, before it says anything. The panel labels the
  // reply with it, and that is most useful while the reply is being written
  // — `done` arrives too late to be worth showing.
  turn.emit({
    type: 'start',
    // The name of the thing that is now running. A client needs it to stop
    // the turn by route, and later to find it again after going away.
    turnId: turn.id,
    provider: provider.name,
    /**
     * The turn's model, not the provider's.
     *
     * This said `provider.model` until 2026-09-10, which is the shared,
     * mutable selection — so the label named whatever the picker was last
     * pointed at, and the panel wrote that name into the transcript. A
     * conversation bound to a second model was captioned with the first;
     * switching the picker in *another* conversation renamed this one's
     * reply. The turn already pins its model two lines up, and this is the
     * same value the loop and `chat_finished` use
     * ([D189](../../../SUMMARIZE.md#d189)).
     */
    model,
    // What it reasons at, when the model has rungs at all. The panel shows
    // it beside the model: `max` and `low` on one model are two different
    // answers to the same question, and a transcript that records only the
    // name cannot tell them apart.
    effort,
    skills: skillsUsed,
    tools: tools.map((t) => t.name),
  });

  // Outside the loop, because the round that *ends* the turn is the one whose
  // reason matters and the loop discards its locals every pass.
  let stopReason = null;
  /**
   * What the whole turn cost, summed over every round of it.
   *
   * Separate from `usage`, and it has to be. `usage` is the last round's,
   * and the last round's prompt count is a fair reading of how full the
   * window is - which is the question the context line asks. It is a
   * hopeless reading of what the turn *spent*: `done` is withheld on every
   * round that made a tool call, so a five-round turn reported round five
   * and the four before it were invisible. A conversation is billed for
   * all five.
   *
   * Two shapes because the two kinds of provider report different things
   * and neither can be talked into the other's. A hosted vendor sends a
   * prompt count and a completion count. A local runtime sends how far its
   * sequence moved, which is the same fact for a persistent session and is
   * the only exact one available there.
   */
  const spend = newSpend();
  const addSpend = (usage) => addUsage(spend, usage);

  // Set only by a real error. An abort unwinds through the same catch and is
  // deliberately not one, so the three terminal states stay distinguishable.
  let failure = null;

  /*
   * The conversation's text fallback (D385): where the turn goes when its own
   * model is rate-limited. At the first 429 — no waiting it out — and before
   * the round has said or asked anything, the rest of the turn runs on the
   * fallback, from the round that was limited: the system prompt and tools
   * are composed again for it, and the reply says so. Once per turn; the next
   * turn starts on the conversation's own model again.
   */
  const fallback = fallbackFor(ctx, session, provider, model);
  let fellBack = null;
  // The rung chosen for the conversation's model; the fallback runs at the
  // rung chosen for it (D602), else its own default. Held as the head started it until the next reset (D464): a rung
  // changed in between waits for the next compaction.
  let streamEffort = !bare && composed.head && !composed.fresh ? composed.head.effort ?? undefined : body.effort;
  const moveToFallback = (reason = 'rate_limited') => {
    const from = { provider: provider.name, model };
    // The rounds an adapter ran itself before it was refused (D667): their
    // tools have run, so the fallback is given them rather than running them
    // again (Gemini did, after GPT-5.6 Luna's `current_time`).
    if (ownRoundsSoFar) {
      let rounds = null;
      try { rounds = ownRoundsSoFar(); } catch { rounds = null; }
      if (Array.isArray(rounds) && rounds.length) conversation.push(...rounds);
      ownRoundsSoFar = null;
    }
    // Another vendor's model reads house blocks, not this one's own parts (D667).
    if (fallback.provider.type !== provider.type) conversation.splice(0, conversation.length, ...forAnotherVendor(conversation));
    provider = fallback.provider;
    model = fallback.model;
    streamEffort = fallbackEffortFor(session, provider, model);
    if (!bare) ({ system, systemParts, tools } = composeTurn(ctx, provider, body.system, session, model, { delegated }));
    offered.clear();
    for (const t of tools) offered.add(t.name);
    house = session?.id ? createHouseCalls(ctx, { turn, sessionId: session.id, refresh: rebuildOwnTools, provider, asked: userSaid, delegated }) : null;
    windowTokens = contextWindowFor(provider, model);
    reserveTokens = Math.min(outputCeilingFor(provider, model), Math.floor(windowTokens / 4));
    fellBack = { from, reason };
    // On the turn record, so a snapshot, the scribe and `chat_finished` name
    // the model that answered.
    Object.assign(turn, { provider: provider.name, model, effort: streamEffort ?? null, fallback: fellBack });
    log.info('turn_fell_back', { id: turn.id, sessionId: session?.id ?? null, from: `${from.provider}/${from.model}`, to: `${provider.name}/${model}`, effort: streamEffort ?? null });
    turn.emit({ type: 'fallback', provider: provider.name, model, effort: streamEffort ?? null, from, reason });
  };

  try {
    for (;;) {
      const toolCalls = [];
      let assistantContent = null;
      stopReason = null;
      // This round's words, for the check above (D456).
      let roundText = '';
      let roundMadeUp = false;
      const checkMadeUp = () => {
        if (roundMadeUp || !madeUpRecord(roundText)) return roundMadeUp;
        roundMadeUp = true;
        madeUp += 1;
        turn.madeUp = madeUp;
        log.warn('made_up_record', { id: turn.id, provider: provider.name, model, rounds: madeUp });
        turn.emit({ type: 'made_up', rounds: madeUp });
        return true;
      };
      // Whether this round has said or asked anything yet: only a round that
      // has not can be asked again of the fallback.
      let roundSpoke = false;
      let limited = null;

      for await (const event of asEvents(provider.stream({
        messages: conversation,
        system,
        // The same text as its parts, for an adapter that marks where the
        // stable prefix ends (Claude, D276). Every other adapter sends `system`.
        systemParts,
        tools,
        // Every round of this loop, from the one decision above. This is the
        // whole of the fix: the adapters already honour a named model, and
        // nothing was naming one.
        model,
        effort: streamEffort,
        // Codex's Fast mode, when this conversation has it on for this
        // provider and model (D277, D282). Read from the record, which Apply
        // writes before any turn; only Codex reads it.
        serviceTier: serviceTierFor(session, provider, model),
        // Claude's cache length, when this conversation chose an hour (D306).
        cacheTtl: turnCacheTtl(session, provider, delegated, model, cacheTtl),
        signal: turn.signal,
        sessionId: session?.id ?? body.sessionId ?? null,
        // Codex's `prompt_cache_key`, as the record holds it (D283).
        promptCacheKey: session?.promptCacheKey ?? null,
        // Antigravity's `labels.trajectory_id`, likewise (D284).
        trajectoryId: session?.trajectoryId ?? null,
        // OpenRouter's `session_id`, once Renew has given it one (D501).
        routerSessionId: session?.routerSessionId ?? null,
        // For a custom header's `{{ conversation.<key> }}` (D527).
        conversationIds: conversationIdsOf(session),
        // For `agy` (D514): the folder it runs in, a ping kept apart, and
        // where the id of the conversation `agy` makes is kept.
        workdir: cwd,
        oneOff: Boolean(bare),
        // The Image setting on Default, where the chat's own model draws and
        // AIDA has no picture model for it: `agy` draws itself (Q10, D516).
        drawsItself: provider?.type === 'agy' && session && !bare ? pictureRoute(ctx, session, provider).reason === 'cannot_draw' : false,
        // An adapter that runs its own rounds hands a way to read the ones it
        // has finished (D537), read only if the turn is stopped.
        keepRounds: (read) => { if (typeof read === 'function') ownRoundsSoFar = read; },
        adoptTrajectory: session?.id
          ? (value) => {
            if (!ctx.sessions.adoptTrajectory?.(session.id, value)) log.warn('trajectory_not_adopted', { id: turn.id, sessionId: session.id });
          }
          : null,
        // For adapters whose runtime calls the tool itself rather than
        // handing back a `tool_use` event to be looped on. Anthropic ignores
        // this and keeps its own loop below; the local adapter closes over it
        // inside each function handler. Either way execution lands in the
        // same `runShellTool`, with the same approval card and ceiling.
        executeTool: async ({ name, input }) => {
          // Which round this call belongs to, so its script is named after
          // it. The loop guard counts rounds of the *other* path — the one
          // that hands `tool_use` back to be executed here — and never
          // advances on this one, so `guard.rounds + 1` named every script
          // in a five-call turn `r01`. Caught live on LFM2.5, which is the
          // only adapter that takes this path. A call is its own round
          // here: this runtime executes them one at a time as it goes,
          // and there is no round for it to belong to.
          if (checkMadeUp()) return { content: NOT_RUN, isError: true };
          const ran = await dispatchTool({ name, input }, (executed += 1));
          return ran ?? { content: `Unknown tool: ${name}`, isError: true };
        },
      }))) {
        if (turn.stopped) break;

        let moving = fallback && !fellBack && !roundSpoke ? fallbackReason(event) : null;
        // Not to a fallback whose window cannot hold the conversation (D467):
        // it would be refused as too long, and the rate limit is the truer
        // thing to report.
        if (moving) {
          const room = statedWindowFor(fallback.provider, fallback.model);
          const need = startTokens + resultTokens;
          if (room && need > room * 0.9) {
            log.warn('fallback_too_small', { id: turn.id, to: `${fallback.provider.name}/${fallback.model}`, need, window: room });
            moving = null;
          }
        }
        if (moving) {
          limited = moving;
          break;
        }
        if (event.thrown) throw event.thrown;
        if (event.type === 'text' || event.type === 'thinking' || event.type === 'tool_use' || event.type === 'done') roundSpoke = true;

        if (event.type === 'tool_use') {
          toolCalls.push(event);
          continue; // surfaced as approval_required instead
        }
        if (event.type === 'done') {
          stopReason = event.stopReason;
          assistantContent = event.content ?? null;
          // Said before `done`, so the reply is marked while it is still open.
          checkMadeUp();
          // Counted on every round, including the ones whose `done` is
          // withheld below - those rounds cost the same as this one and
          // used to be reported by nobody.
          addSpend(event.usage);
          // Withhold `done` until the loop actually ends, so the client
          // doesn't mark the turn complete midway through a tool call.
          if (toolCalls.length === 0) {
            /*
             * How long the whole turn took, on **one** clock.
             *
             * The panel could subtract the question's stamp from the reply's
             * and mostly be right, and that is still the fallback for every
             * line recorded before this — but mostly is the problem. Those
             * two stamps are the panel's, this turn's start is the agent's,
             * and a turn that was *resumed* began before the panel that is
             * now watching it ever connected. Measuring both ends here
             * answers all three: `started` is `turn.startedAt`, stamped when
             * the turn was registered rather than when anyone attached.
             *
             * It rides out on `done` and is stored against the message, so
             * — per the note this replaces — it is validated in
             * `routes/sessions.js` like anything else written to disk.
             */
            // A scheduled turn says so, and a ping's says it is aside (D394):
            // a panel watching neither compacts after it, nor takes a ping's
            // usage for the conversation's.
            // The turn's tool rounds as they were sent, and its last words, to
            // be sent back as they are on every turn after (D463).
            // An adapter that ran its own rounds (Codex, OpenAI-compatible)
            // hands them back on `done` (D477), and its last words as the
            // reply's final blocks; they are kept, not sent on to the panel.
            const { rounds: ownRounds, ...said } = event;
            const sent = Array.isArray(ownRounds)
              ? sentOf(ownRounds, said.content, '')
              : sentOf(conversation.slice(body.messages.length), said.content, roundText);
            const finished = {
              ...said,
              ms: Date.now() - started,
              ...(turn.scheduled ? { scheduled: true } : {}),
              ...(turn.aside ? { aside: turn.aside } : {}),
              ...(sent && !turn.aside ? { sent } : {}),
            };
            if (finished.sent) sentByDone = true;
            if (spend.reported) {
              const counted = countedOf(spend);
              // What it cost, for a turn through an API key (D540).
              const cost = keyCostOf(ctx, provider, model, counted, { turn: turn.id }, billedOf(spend));
              turn.emit({ ...finished, spend: { ...counted, ...(cost ? { cost } : {}) } });
            } else {
              turn.emit(finished);
            }
          }
          continue;
        }
        // A rung the key's model does not take (D599): the one sent is the turn's,
        // and the record keeps what was asked and why, for the line under the reply.
        if (event.type === 'effort_lowered') {
          turn.effort = event.to === 'none' ? null : event.to;
          turn.effortLowered = effortLoweredOf(event);
        }
        if (event.type === 'text') {
          textChars += event.text.length;
          roundText += event.text;
          wordsSinceTool += event.text;
        }
        turn.emit(event);
      }

      if (limited && !turn.stopped) {
        moveToFallback(limited);
        continue;
      }
      if (turn.stopped || toolCalls.length === 0) break;

      const seen = guard.saw(toolCalls);
      // On the record as well as in the guard, so a turn read from outside
      // can say how much work it has been without watching every event.
      turn.rounds = seen.round;
      // `ms` from the top of the turn, not since the last round. What the
      // reader is deciding is whether to keep waiting, and that is a question
      // about the whole turn — on an hour-long run the round number alone
      // says a lot is happening and nothing about how long it has been.
      if (seen.round >= ROUNDS_WORTH_SAYING) {
        turn.emit({ type: 'tool_round', round: seen.round, ms: Date.now() - started });
      }
      if (seen.stuck) {
        log.warn('tool_loop_stuck', {
          provider: provider.name, round: seen.round, repeats: seen.repeats,
          tools: [...new Set(toolCalls.map((c) => c.name))],
        });
        turn.emit(errorEvent({ code: 'tool_loop_stuck', message: stuckMessage(toolCalls, REPEAT_LIMIT) }));
        break;
      }

      // A round whose words made up a command record (D456): none of its
      // calls run. Each is answered, so the model reads why, in its place.
      const faked = checkMadeUp();
      // Agent calls in the round run together, everything else in turn, and
      // the results come back in the order the model asked (`runToolRound`).
      const outcomes = faked
        ? toolCalls.map(() => ({ result: { content: NOT_RUN, isError: true } }))
        : await runToolRound(
          toolCalls.map((call) => ({ name: call.name, input: call.input })),
          (call) => dispatchTool(call, seen.round),
          { stopped: () => turn.stopped },
        );
      const results = [];
      toolCalls.forEach((call, i) => {
        if (!outcomes[i]) return;
        const result = outcomes[i].result ?? { content: `Unknown tool "${call.name}".`, isError: true };
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: result.content,
          ...(result.isError ? { is_error: true } : {}),
          // Pictures the model asked to see (D418); each adapter sends them its way.
          ...(Array.isArray(result.images) && result.images.length ? { images: result.images } : {}),
        });
      });

      // Recorded *before* the stop check, not after it.
      //
      // This break used to sit above these two pushes, so a turn cut here
      // threw away results for commands that had already run — the work was
      // done, the output was discarded, and the next round would have been
      // asked without it. Nothing reported that, because the turn was ending
      // anyway. It matters now: a turn can be detached and picked up again,
      // and the conversation it resumes with has to include what it ran.
      conversation.push({ role: 'assistant', content: assistantContent ?? [] });
      conversation.push({ role: 'user', content: results });

      // The newest results stay whole; older ones shrink to what they
      // established. Without this a long run fills the model's window with
      // output it has already acted on, and the panel's own compaction cannot
      // help because it fires on `done` — which is withheld above on exactly
      // the rounds that need it. Assistant turns are never touched: their
      // signatures are what the next request is refused for losing.
      const contextLimit = contextWindowFor(provider, model);
      const shrunk = compactHouseTools(conversation, { contextLimit, from: body.messages.length });
      if (shrunk.compacted) log.info('tool_history_compacted', { round: seen.round, ...shrunk });

      log.info('tool_iteration', { n: guard.rounds, calls: toolCalls.length, stopReason });

      if (turn.stopped) break;
      // The second time in one turn is not a slip; it ends here (D456).
      if (faked && madeUp >= 2) {
        turn.emit(errorEvent({
          code: 'made_up_record',
          message: 'Stopped: the model wrote command results itself twice instead of running the commands. Nothing it asked for in those rounds was run.',
        }));
        break;
      }
    }
  } catch (err) {
    // An abort is not a failure — it is how a stopped turn unwinds, and the
    // `finally` below reads `turn.stopped` to say so.
    if (err?.code !== 'aborted') {
      failure = err;
      log.warn('chat_failed', { id: turn.id, provider: provider.name, code: err?.code, message: err?.message });
      turn.emit(errorEvent(err));
    }
  } finally {
    // `stopReason` and `aborted` together are what tell a turn that *ended*
    // from a turn that was *cut*, and the four silent `break`s above make
    // that distinction impossible to draw from anywhere else. A run that
    // stops with no error is one of these two, and the log used to name
    // neither: `aborted: true` is the client going away — an MV3 worker
    // killed mid-run takes its port, and its fetch, with it — while
    // `max_tokens` with `aborted: false` is the model running out of output
    // budget, which in a tool loop reads as a decision to stop.
    log.info('chat_finished', {
      id: turn.id,
      provider: provider.name,
      // The turn's model, as the transcript records it (D189), not the
      // card's current pick: a conversation bound to another model was
      // logged under the pick (D562).
      model,
      ms: Date.now() - started,
      chars: textChars,
      toolIterations: guard.rounds,
      stopReason,
      aborted: turn.stopped,
      // Whether anyone was still listening when it ended. Today this is
      // always true, because a disconnect ends the turn; it becomes the
      // interesting half the moment that stops being so.
      attached: turn.subscribers > 0,
    });
    const ended = failure ? ctx.turns.STATE.FAILED : (turn.stopped ? ctx.turns.STATE.STOPPED : ctx.turns.STATE.DONE);
    /*
     * Written down, and only then said to be over (D322).
     *
     * `finish` is what everything waiting on this turn takes as "the record is
     * complete": a reader polling for the end, the scheduler's next task, a
     * panel's `ended`. It used to come first, and the last write — the whole
     * reply, how long it took, how it ended — came after, queued behind any
     * once-a-second write still being saved. A reader that came straight back
     * on a busy disk got the record from a second ago: half the reply and no
     * duration, which is the intermittent `turn-written` failure.
     *
     * So the scribe is handed what `finish` would have told it — how it ended
     * and how long it ran — and closed first.
     */
    scribe.note({ type: 'ended', turnId: turn.id, state: ended, ms: Math.max(0, Date.now() - turn.startedAt) });
    turn.events.off('event', scribe.note);
    await scribe.close();
    // The turn ends before the response does: `finish` stamps `finishedAt`
    // and is what the sweep collects on, and a subscriber that outlives the
    // turn would hold a listener on a dead emitter.
    ctx.turns.finish(turn, ended, failure ? { code: failure.code ?? "failed", message: failure.message } : null);
    turn.events.off('end', onStopped);
    leave();
    stream.close();
  }
}


/**
 * Watch a turn that is already running, down any stream.
 *
 * The other half of `runChatTurn`: same four-member `stream`, same reason —
 * a socket follows a turn exactly as the route does, so there is one
 * implementation of snapshot-then-live rather than one per transport.
 *
 * Returns false for a turn this agent does not know, and sends nothing.
 *
 * **Leaving is explicit on both paths**, which it did not have to be when this
 * lived in the route. `res.on('close')` fired for a response that finished
 * *and* for one whose client went away, so one handler covered both. A
 * `stream` only offers `signal`, and `openStream` deliberately does not abort
 * on a normal close — so an ending turn would have left this listening to a
 * dead emitter with the subscriber count still counting it.
 */
/**
 * Why a panel's new turn in this conversation is refused, or null (D310).
 *
 * A conversation runs one turn at a time. The scheduler, the API and a
 * subagent call already asked before starting one; a panel did not, so a
 * device that had not been told the conversation was busy — on another
 * conversation, on the fallback, or simply quicker — started a second turn
 * beside the first, and the two wrote into one transcript at once. Asked of
 * the panel's two ways in, `POST /chat` and the socket's `start`, and of
 * nothing headless: those hold the conversation themselves.
 *
 * An id the agent does not have is not refused here; the turn reports that
 * as it always has.
 */
export function busyReason(ctx, sessionId) {
  if (!sessionId || !ctx.sessions?.get(sessionId)) return null;
  if (ctx.compactions?.busy?.(sessionId)) return 'It is being compacted.';
  if (!isFree(ctx, sessionId) || isClaimed(ctx, sessionId)) {
    return 'It is already running a turn — from another device, a scheduled task, the API or another conversation.';
  }
  return null;
}

export function followTurn(ctx, turnId, stream) {
  const turn = ctx.turns.get(turnId);
  if (!turn) return false;

  stream.send({ type: 'snapshot', turn: ctx.turns.snapshot(turn) });
  // A turn that ended while nobody was watching is answered and closed at
  // once, so reopening a conversation still gets its content.
  if (turn.finishedAt) {
    stream.close();
    return true;
  }

  ctx.turns.attach(turn);
  let watching = true;
  const onEvent = (event) => stream.send(event);
  const onEnd = () => {
    leave();
    stream.close();
  };
  function leave() {
    if (!watching) return;
    watching = false;
    turn.events.off('event', onEvent);
    turn.events.off('end', onEnd);
    ctx.turns.detach(turn);
  }
  turn.events.on('event', onEvent);
  turn.events.once('end', onEnd);
  stream.signal.addEventListener('abort', leave, { once: true });
  return true;
}

/**
 * Summarise a transcript, holding the conversation's lock while it runs:
 * the work of `/chat/compact`, shared with `/sessions/:id/compact` (D353),
 * which builds the transcript from the record instead of being sent it.
 * Answers `{ summary, replaced, model }`, or `{ status, error, detail }`.
 *
 * `onPart` (not over HTTP): called after each finished part while more are
 * to come, with what a stop there would keep, so the stored conversation's
 * compaction saves as it goes (D489).
 */
/** Whether this agent's provider `name` is a switched-off account or key (D549, D550, D589). */
function switchedOff(ctx, name) {
  return accountSwitchedOff(name, ctx.config?.home ? { home: ctx.config.home } : {});
}

async function compactTranscript(ctx, body, { onPart = null } = {}) {
  let provider;
  try {
    provider = ctx.providers.resolve(body.provider);
  } catch (err) {
    return { status: 400, error: err.code, detail: err.message };
  }
  /*
   * A switched-off account writes no summary (D549), by a press or by itself
   * (the auto-compact line, a turn that would not fit, a scheduled task), as
   * it answers no turn (D550).
   */
  if (switchedOff(ctx, body.provider)) {
    return { status: 409, error: 'account_disabled', detail: switchedOffText(body.provider) };
  }

  /**
   * The earlier summary at the head of the transcript, under its own label.
   *
   * A compaction now supersedes the one before it rather than being appended
   * to it: the panel sends what the last one produced, and what comes back
   * stands for the whole conversation to date. Appending was a workaround for
   * this being absent — with no way to carry the first summary forward,
   * keeping both was the only way not to lose it.
   */
  const earlier = (body.summary ?? '').trim();
  const entries = transcriptEntries(body.messages);
  /*
   * The model's own memory lines to fold in (D568): short-term, its own,
   * ticked on and not edited by the person. Given once, with the first part:
   * each part after is written from the one before, so their facts carry on.
   * The caller ticks them off once a summary holding them is saved.
   */
  const memory = (Array.isArray(body.memory) ? body.memory : [])
    .filter((m) => typeof m?.text === 'string' && m.text.trim())
    .map((m) => `${typeof m.label === 'string' ? `${m.label} ` : ''}${m.text.trim().replace(/\n+/g, ' ')}`);
  const memoryBlock = memory.length ? `<memory>\n${memory.join('\n')}\n</memory>\n\n` : '';
  const memoryWords = memory.length
    ? ' Before the transcript are remembered facts, in <memory>: fold each into the summary once, where it belongs, '
      + 'and do not repeat what the conversation already says.'
    : '';
  // What the summariser reads: the summary it writes from, if any, then the
  // conversation since. Every part after the first is written from the part
  // before it (D434), so the same words carry a summary forward either way.
  // Fenced in `<transcript>` (D451), so the model reads a record rather than a
  // conversation it is in: with the instruction's last sentence, a transcript
  // of commands no longer has Gemini carry on and call the next one.
  const transcriptOf = (from, part, { withMemory = false } = {}) => `${withMemory ? memoryBlock : ''}<transcript>\n${from
    ? `Summary of earlier conversation:\n${from}\n\nConversation since:\n\n${entriesText(part)}`
    : entriesText(part)}\n</transcript>`;

  /*
   * The instruction, which is the only part of the call that differs
   * between summarising a conversation and describing one command.
   */
  const systemFor = (from) =>
    'Summarise the conversation below so it can replace the full transcript. '
    + 'Keep decisions, facts established, file paths, names and numbers exactly. '
    + 'Drop pleasantries and repetition. Write it as notes, not prose, and do not '
    + 'add anything that is not in the transcript.'
    // Evidence is on the wire now, so it is in front of this model: a
    // turn carries what it ran and what came back. The distinction is
    // the whole value of having it here — "checked the node version" is
    // the note a summariser writes by default, and "node v22.14.0" is
    // the one that stops the next turn running the command again.
    + ' Where a turn records a command it ran, keep what the output'
    + ' established — the version, the path, the error — rather than'
    + ' noting that a command was run.'
    + (from
      // Superseding, not describing. Without this the model writes "the
      // earlier summary covered setup", and one compaction later the
      // conversation has forgotten what setup was.
      ? ' The transcript opens with a summary of earlier conversation.'
        + ' Carry its facts forward into your summary; do not describe it'
        + ' or refer to it as a summary.'
      : '')
    + memoryWords
    // Measured on gemini-4-hydrogen (D451): summarising a long run of
    // commands, it carried on the work instead and called `run_command`,
    // which this request does not offer, and Google ended the reply empty
    // (MALFORMED_FUNCTION_CALL), most times past ~20k tokens.
    + ' The transcript is a record to summarise, not a conversation to'
    + ' continue: do not run, call or carry on anything in it, and do not'
    + ' call any tool. Answer with the summary as plain text only.';

  // The caller names its own compaction, so it can stop the one it started
  // rather than whatever happens to be running. An unnamed compaction still
  // runs — it simply cannot be interrupted, which is the old behaviour minus
  // the clock that used to interrupt it.
  const id = typeof body.id === 'string' && body.id ? body.id : null;
  const control = new AbortController();
  /*
   * Held for the whole compaction, and every device on this conversation is
   * told (D236).
   *
   * A turn started while this runs answers a transcript that is about to be
   * replaced by a summary of itself, and the two saves then race over which
   * version of the conversation survives. One device could not do it — the
   * button that starts a compaction is the one that would have to be free
   * to send — but a second device could, and nothing said so.
   */
  const sessionId = isSessionId(body.sessionId) ? body.sessionId : null;
  const held = ctx.compactions.start(id, { sessionId, control });
  if (sessionId) ctx.live?.announceCompacting?.(sessionId, true);
  // Every device too, not only the room: the Chat List's dot shows it (D352).
  if (sessionId) ctx.live?.announceActivity?.(sessionId, 'compact');

  // The conversation's model when the caller named one, else the provider's
  // current choice: one value for the call and for the record, so the record
  // names the model that wrote the summary, not whatever the shared provider
  // points at now.
  const model = namedModel(body, provider) ?? null;
  // The rung (D596): a rung, or null for the model's own; unsent, its lowest.
  const effort = typeof body.effort === 'string' && body.effort ? body.effort : (body.effort === null ? null : undefined);
  /*
   * What it is doing, for the chat (D563): every device on this conversation
   * is sent a snapshot at most four times a second, and the registry keeps
   * the newest for one that arrives while it runs.
   */
  const progress = sessionId
    ? createCompactProgress({
      provider: provider.name,
      model,
      send: (snapshot) => {
        ctx.compactions.progress?.(held, snapshot);
        ctx.live?.announceCompactProgress?.(sessionId, snapshot);
      },
    })
    : null;
  // The summary's room (D558): 5% of the window, within the model's ceiling.
  const maxTokens = summaryTokens({ window: contextWindowFor(provider, model), ceiling: outputCeilingFor(provider, model) });
  /*
   * In parts when it is too big for one request (D434): divided in two at the
   * turn nearest the middle, the first part compacted, then its summary with
   * the second, and a part still too big divided the same way. Measured
   * first; and a model that refuses a part as too long all the same (the
   * estimate is not its own count) has that part divided and asked again.
   * A part that fails, or a Stop, ends it there, and the parts already done
   * are kept (D468): each was written from the summary before it, so the last
   * one stands for every message they finished, and only those — `partial`,
   * with how many (`covered`). The rest is left as it was, and the next
   * compaction carries on from it instead of starting again.
   */
  const window = contextWindowFor(provider, model);
  // The memory block rides with the first part: counted as the earlier summary is.
  const earlierTokens = (earlier ? estimateTokens(earlier) : 0) + (memoryBlock ? estimateTokens(memoryBlock) : 0);
  const parts = earlierTokens + entriesTokens(entries) <= inputBudget({ window, maxTokens })
    ? [entries]
    : fitParts(entries, partLimit({ window, maxTokens, earlierTokens }));
  let answer;
  let written = earlier;
  let done = 0;
  let covered = 0;
  // The last line a finished part touched, half a message included (D472).
  let reached = -1;
  let derailedSplits = 0;
  /*
   * What its calls spent (D620), added up over every part — one divided and
   * asked again, and one that failed, were billed too — as each provider
   * reported it, and priced for a key with the model that wrote it. A call
   * cut off before its provider said what it used is not counted.
   */
  const spend = newSpend();
  const take = (answer) => { for (const u of [].concat(answer?.usage ?? [])) addUsage(spend, u); };
  const spent = () => {
    const counted = countedOf(spend);
    if (!counted) return null;
    const cost = keyCostOf(ctx, provider, model, counted, { compact: sessionId }, billedOf(spend));
    return { ...counted, ...(cost ? { cost } : {}) };
  };
  try {
    /*
     * An `agy` conversation (D517): `agy` writes the summary in its own
     * conversation, which holds everything — its own tool output included,
     * which this record holds only in part. One more turn there, no tools.
     * Anything else (no `agy` conversation, a refusal) falls through to the
     * summary from the record below, as for any model.
     */
    if (provider.type === 'agy' && sessionId && typeof provider.summarise === 'function') {
      const s = ctx.sessions.get(sessionId);
      // Only when `agy` answered last (D556): after another model's reply its
      // conversation holds none of that model's turns, and the record would
      // still say the summary covers them.
      let byAgy;
      if (!agyAnsweredLast(s, provider.name)) {
        byAgy = { error: 'another_model', detail: 'Another model answered after agy last did.' };
      } else {
        progress?.step('agy is writing the summary in its own conversation');
        byAgy = await provider.summarise({
          sessionId,
          trajectoryId: s?.trajectoryId ?? null,
          workdir: sessionWorkdir(ctx.config, sessionId),
          model,
          signal: control.signal,
          instruction: `${systemFor('')} This time the conversation to summarise is this one, everything in it so far, `
            + 'including what your tools returned; carry forward the facts of any summary in your instructions.'
            // The model's memory lines (D568), folded in here too.
            + (memoryBlock ? `\n\n${memoryBlock.trim()}` : ''),
          progress,
        });
        take(byAgy);
      }
      if (byAgy.summary) {
        answer = { summary: byAgy.summary, parts: 1, agyClosed: byAgy.conversationId };
        parts.length = 0;
      } else if (byAgy.error === 'compact_stopped') {
        answer = { status: 409, error: 'compact_stopped', detail: 'Stopped while agy wrote the summary.' };
        parts.length = 0;
      } else {
        log.info('agy_summary_fell_back', { sessionId, error: byAgy.error, detail: byAgy.detail });
        progress?.step(`agy's own conversation was not used (${byAgy.detail ?? byAgy.error}); summarising from the record`);
      }
    }
    while (parts.length) {
      const part = parts[0];
      // Which part, for every device watching (D467): "part 2 of 5".
      if (sessionId && done + parts.length > 1) ctx.live?.announceCompacting?.(sessionId, true, { part: done + 1, parts: done + parts.length });
      progress?.part(done + 1, done + parts.length);
      if (done === 0 && memory.length) progress?.step(`Folding ${memory.length} memory line${memory.length === 1 ? '' : 's'} into #smf1`);
      // `agy` reads a part as several messages in one run (D558): one
      // message would be cut at ~192,000 characters.
      const asked = typeof provider.summariseText === 'function' && sessionId
        ? await provider.summariseText({
          text: transcriptOf(written, part, { withMemory: done === 0 }),
          instruction: systemFor(written),
          model,
          workdir: sessionWorkdir(ctx.config, sessionId),
          signal: control.signal,
          progress,
        })
        : await askForSummary(ctx, provider, {
        text: transcriptOf(written, part, { withMemory: done === 0 }),
        system: systemFor(written),
        advice: 'Compact a shorter conversation, or switch to a faster model for this.',
        signal: control.signal,
        model,
        // Settings → Compact's Effort, when a stored conversation's (D596).
        ...(effort !== undefined ? { effort } : {}),
        maxTokens,
        workdir: provider.type === 'agy' && sessionId ? sessionWorkdir(ctx.config, sessionId) : null,
        conversationIds: sessionId ? conversationIdsOf(ctx.sessions?.get?.(sessionId)) : null,
        progress,
      });
      take(asked);
      if (asked.error) {
        // Ended early with nothing written (D451): the model reached for a
        // tool, say. A smaller part is asked again, as a part too long is: in
        // the measured case every part of ~14k tokens or less was answered.
        const derailed = asked.endedEarly === true && derailedSplits < DERAILED_SPLITS;
        const halves = (tooLongForModel(asked) || derailed) && asked.error !== 'compact_stopped' ? splitInTwo(part) : null;
        if (halves && done + parts.length + 1 <= SUMMARY_PARTS_MAX) {
          if (derailed) derailedSplits += 1;
          parts.splice(0, 1, ...halves);
          log.info('compact_part_split', { provider: provider.name, model, done, left: parts.length, why: derailed ? 'ended_early' : 'too_long' });
          progress?.step(`Part ${done + 1} ${derailed ? 'ended early with nothing written' : `was too long for ${model ?? provider.name}`}: divided in two, ${done + parts.length} parts now`);
          continue;
        }
        const more = done + parts.length > 1;
        answer = {
          ...asked,
          detail: halves && !asked.endedEarly
            ? `It is too long for ${model ?? provider.name} even in ${SUMMARY_PARTS_MAX} parts. ${asked.detail ?? ''}`.trim()
            : more ? `Part ${done + 1} of ${done + parts.length}: ${asked.detail ?? ''}`.trim() : asked.detail,
          // What the finished parts wrote, for the messages they finished (D468).
          ...(done > 0 && covered > 0 ? { partial: { summary: written, parts: done, covered, reached, of: done + parts.length } } : {}),
        };
        break;
      }
      written = asked.summary;
      done += 1;
      covered = wholeLines(part, covered);
      reached = reachedLine(part, reached);
      parts.shift();
      progress?.step(`Part ${done} of ${done + parts.length} done: ${written.length.toLocaleString('en-US')} characters`);
      // Saved before the next part is asked (D489): an agent stopped there keeps these.
      if (onPart && parts.length && covered > 0) {
        try {
          await onPart({ summary: written, parts: done, covered, reached, of: done + parts.length, model, provider: provider.name, spend: spent() });
        } catch (err) {
          log.warn('compact_part_save_failed', { message: err.message });
        }
      }
    }
    if (!answer) answer = { summary: written, parts: done };
    else if (answer.agyClosed) written = answer.summary;
  } finally {
    // Whatever happened — answered, stopped, threw — this one is no longer
    // running, and a registry that kept it would let a later stop abort a
    // controller nothing is listening to. The lock goes with it, in the same
    // breath: a conversation nobody can send to because of a compaction
    // nobody is running is worse than the race this prevents.
    progress?.close();
    ctx.compactions.done(held);
    if (sessionId && !ctx.compactions.busy(sessionId)) {
      ctx.live?.announceCompacting?.(sessionId, false);
      ctx.live?.announceActivity?.(sessionId, 'compact');
      // What waited in its queue behind the compaction goes now (D490).
      ctx.agentQueue?.wake?.();
    }
  }
  if (answer.error) {
    if (answer.partial) {
      log.info('chat_compacted_partly', {
        provider: provider.name, model, messages: body.messages.length, covered: answer.partial.covered, parts: answer.partial.parts, of: answer.partial.of, error: answer.error,
      });
    }
    return {
      status: answer.status,
      error: answer.error,
      detail: answer.detail,
      ...(answer.partial ? { partial: { ...answer.partial, model, provider: provider.name } } : {}),
      ...(spent() ? { spend: spent() } : {}),
    };
  }

  log.info('chat_compacted', { provider: provider.name, model, messages: body.messages.length, chars: answer.summary.length, parts: answer.parts });
  // Which model wrote it, so the compaction record can say. A summary that
  // lost half a conversation is first of all a question about who produced
  // it, and the picker has usually moved on by the time anyone asks.
  return {
    summary: answer.summary, replaced: body.messages.length, model, provider: provider.name, parts: answer.parts,
    // The `agy` conversation whose own summary this is (D517).
    ...(answer.agyClosed ? { agyClosed: answer.agyClosed } : {}),
    // What it spent (D620), for the record.
    ...(spent() ? { spend: spent() } : {}),
  };
}

/**
 * Compact one stored conversation where it is, with no panel holding it
 * (D353): the work of `/sessions/:id/compact`, and of the compaction that
 * follows an agent's task (D365).
 *
 * `provider` and `model` name the model to write the summary with; left out,
 * the conversation's own. Answers `{ ok: true, compaction, replaced, at }`, or
 * `{ ok: false, status, error, detail }`, with `compaction` too when parts
 * were kept; it never throws.
 *
 * **Saved here, part by part** (D489). The panel's Compact comes here too, so
 * a panel closed or cut off while the summary is written loses nothing. In
 * parts, the record and the summary are written after each finished part and
 * the one record is rewritten as the next finishes: an agent stopped partway
 * leaves what a Stop would have (D468), and the next compaction carries on.
 */
/**
 * Whether `agy`'s own conversation holds everything a compaction covers
 * (D556): the newest reply since the last compaction is `agy`'s. Another
 * model's reply after it, a fallback's included (a fallback turn is recorded
 * under the model that finished it), is one `agy` never saw: switched back
 * to `agy` and compacted before a turn, its conversation would be summarised
 * without it. A turn would start a new one (`another_model`, agy/message.js);
 * this sends the compaction to the summary from the record instead.
 */
export function agyAnsweredLast(session, name) {
  const last = liveTail(session).filter((m) => m?.role === 'assistant' && !m.aside).at(-1);
  return Boolean(name) && last?.provider === name;
}

/**
 * After a finished compaction (D517): when the conversation is in an `agy`
 * conversation — its `trajectoryId` the one its folder's `.aida-agy.json`
 * names — the derived value goes back, so the next turn starts a new `agy`
 * conversation from the summary, and the old one is shrunk on disk by `agy
 * conversations compact <id> --yes` (Q2: kept, `agy` keeps a backup). Never
 * waited on; a refusal is logged.
 */
function closeAgyConversation(ctx, sessionId) {
  const session = ctx.sessions.get(sessionId);
  const workdir = sessionWorkdir(ctx.config, sessionId);
  const held = workdir ? readAgyState(workdir) : null;
  if (!session || !held || held.conversationId !== session.trajectoryId) return;
  ctx.sessions.adoptTrajectory?.(sessionId, trajectoryIdFor(sessionId));
  log.info('agy_conversation_closed', { sessionId });
  runAgy(['conversations', 'compact', '--yes', held.conversationId], { config: ctx.config, timeoutMs: 120_000 })
    .then((r) => log.info('agy_conversation_shrunk', { sessionId, code: r.code }))
    .catch((err) => log.warn('agy_conversation_not_shrunk', { sessionId, code: err?.code ?? null }));
}

/**
 * What a compaction that saved nothing spent (D620): added to the
 * conversation's `compactSpend`, which its totals count with its records'.
 * Only what the providers reported; the calls themselves are not kept.
 */
async function noteFailedSpend(ctx, sessionId, spend) {
  if (!spend) return;
  try {
    const now = ctx.sessions.get(sessionId);
    if (!now) return;
    const { calls: _calls, ...rest } = addCounted(now.compactSpend ?? null, { ...spend, times: 1 }) ?? {};
    const saved = ctx.sessions.update(sessionId, { compactSpend: rest });
    await ctx.sessions.flush(sessionId);
    ctx.live?.announce?.(sessionId, saved?.at, null);
    log.info('compact_failed_spend', { id: sessionId, in: spend.in, out: spend.out, ...(spend.cost ? { usd: spend.cost.usd } : {}) });
  } catch (err) {
    log.warn('compact_failed_spend_not_saved', { id: sessionId, message: err?.message });
  }
}

export async function compactStoredSession(ctx, sessionId, { id = null, provider = null, model = null, held = false } = {}) {
  const refuse = (status, error, detail) => ({ ok: false, status, error, detail });
  if (!isSessionId(sessionId)) return refuse(400, 'invalid_session_id', 'not a session id');
  const session = ctx.sessions.get(sessionId);
  if (!session) return refuse(404, 'unknown_session', `No session ${sessionId}.`);
  if (ctx.compactions.busy(sessionId)) return refuse(409, 'compacting', 'A summary is already being written for it.');
  // `held` (D490): the caller's own hold, taken to send into it once this is done.
  if (!isFree(ctx, sessionId) || (!held && isClaimed(ctx, sessionId))) {
    return refuse(409, 'turn_running', 'A turn is running in it. Compact it when the turn ends.');
  }
  const tail = liveTail(session);
  // Which stored message each line ends with, for a compaction that finishes only its first ones (D468).
  const ends = [];
  // And whose words each line carries, for the ones it holds only part of (D472).
  const owners = [];
  const messages = wireMessages(session, { thinking: true, ends, owners });
  if (tail.length === 0 || messages.length === 0) return refuse(409, 'nothing_to_compact', 'Everything in it is in the summary already.');
  // The model chosen in Settings → Compact writes every compaction of it (D592):
  // Compact, the 70% one, one to fit a smaller model, a task's or an agent's.
  const chosen = compactModelFor(ctx, session);
  const writer = chosen?.provider ?? provider ?? session.provider;
  if (!writer) return refuse(409, 'no_model', 'It has no model to write the summary with. Choose one first.');
  const named = chosen ? chosen.model : (provider ? model : session.model);
  if (chosen) log.info('compact_model_chosen', { id: sessionId, provider: chosen.provider, model: chosen.model });
  // Settings → Compact's Effort (D596), for the model that writes it.
  let writerProvider = null;
  try { writerProvider = ctx.providers.resolve(writer); } catch { writerProvider = null; }
  const effort = writerProvider ? compactEffortFor(session, writerProvider, named ?? writerProvider.model, { chosen: Boolean(chosen) }) : undefined;
  /*
   * The model's memory lines folded into the summary (D568): short-term, its
   * own, on, never one the person saved (D579). Ticked off, not removed, by
   * the first save of a summary written with them.
   */
  const folding = (ctx.sessions.memoryLists?.(sessionId)?.short ?? [])
    .filter((f) => !f.first && f.by === 'model' && f.on !== false && typeof f.text === 'string' && f.text.trim())
    .map((f) => ({ id: f.id, label: f.label, text: f.text }));
  let foldedLines = 0;

  /*
   * The record, one for this compaction: added at its first save, rewritten
   * in place at each later one (D489), so a compaction in parts that
   * finishes ends as the single record it always was.
   */
  // `kagy-<id>` once `agy` wrote it in its conversation `<id>` (D517), so the
  // record says which `agy` conversation it closed.
  let groupId = `k-${randomUUID()}`;
  const save = async (written, overlap) => {
    // Read again: a rename or a setting may have landed while it was written.
    const now = ctx.sessions.get(sessionId);
    if (!now) return null;
    const compactions = (Array.isArray(now.compactions) ? now.compactions : []).filter((g) => g.id !== groupId);
    const previous = compactions.filter((g) => (g.kind ?? 'transcript') === 'transcript').at(-1) ?? null;
    const group = {
      id: groupId,
      at: Date.now(),
      covers: written.covers,
      previous: previous?.id ?? null,
      summary: written.summary,
      provider: written.provider,
      ...(written.model ? { model: written.model } : {}),
      // What its calls spent so far (D620), as their providers reported it.
      ...(written.spend ? { spend: written.spend } : {}),
      // How many requests it took, when one was not enough (D434); stopped
      // partway, how many parts were done of how many (D472).
      ...(written.parts > 1 || Number.isInteger(written.of) ? { parts: written.parts } : {}),
      ...(Number.isInteger(written.of) ? { of: written.of } : {}),
      // The live messages its summary already holds part of (D472).
      ...(overlap.length ? { partly: overlap } : {}),
    };
    // The held ticks go into effect with it: a compaction resets the cache anyway (D471).
    const saved = ctx.sessions.update(sessionId, { compactions: [...compactions, group], shortMemory: written.summary, ...(pendingPatch(now) ?? {}) });
    // In the summary now (D568): off, so they are not sent twice.
    if (folding.length && !foldedLines) {
      foldedLines = ctx.sessions.foldShort?.(sessionId, folding, group.at) ?? 0;
      if (foldedLines) log.info('memory_folded', { id: sessionId, lines: foldedLines });
    }
    await ctx.sessions.flush(sessionId);
    ctx.live?.announce?.(sessionId, saved.at, null);
    // Short-term memory's first line is the summary (D399).
    ctx.live?.announceActivity?.(sessionId, 'memory');
    return { group, at: saved.at };
  };
  // What finished parts stand for (D468), and the live lines they hold part of (D472).
  const keptOf = (partial) => {
    const covers = coversUpTo(tail, ends, partial.covered);
    return { covers, overlap: covers.length ? partlyAfter(tail, owners, partial.reached, covers) : [] };
  };
  const onPart = async (partial) => {
    const { covers, overlap } = keptOf(partial);
    if (!covers.length) return;
    const put = await save({ ...partial, covers }, overlap);
    if (put) log.info('session_compact_part_saved', { id: sessionId, parts: partial.parts, of: partial.of, covers: covers.length });
  };

  const done = await compactTranscript(ctx, {
    provider: writer,
    ...(named ? { model: named } : {}),
    ...(effort !== undefined ? { effort } : {}),
    messages,
    ...(session.shortMemory?.trim() ? { summary: session.shortMemory } : {}),
    ...(folding.length ? { memory: folding.map(({ label, text }) => ({ label, text })) } : {}),
    id,
    sessionId,
  }, { onPart });
  // Stopped or failed partway (D468): the parts done are kept for the messages
  // they finished, and it is still answered as the failure it is, saying so.
  const kept = done.error && done.partial ? keptOf(done.partial) : { covers: [], overlap: [] };
  const partly = kept.covers;
  if (done.error && partly.length === 0) {
    // Billed all the same (D620): kept on the conversation, with no record to go on.
    await noteFailedSpend(ctx, sessionId, done.spend);
    return refuse(done.status, done.error, done.detail);
  }
  const written = partly.length ? { ...done.partial, covers: partly, ...(done.spend ? { spend: done.spend } : {}) } : { ...done, covers: tail.map((m) => m.id) };
  if (!partly.length && done.agyClosed) groupId = `kagy-${done.agyClosed}`;
  const put = await save(written, kept.overlap);
  // A finished compaction closes the `agy` conversation it was in (D517): the
  // next turn starts a new one from the summary, and the old one is shrunk.
  if (!partly.length) closeAgyConversation(ctx, sessionId);
  if (!put) return refuse(404, 'unknown_session', 'The conversation was deleted while it was compacted.');
  const { group, at } = put;
  // Past 32 compactions, the older ones' messages move to the `.jsonl` (D583):
  // checked once, when the whole compaction has finished, not at each part.
  await moveOlder(ctx, sessionId);
  log.info('session_compacted', { id: sessionId, covers: group.covers.length, ...(partly.length ? { partly: true } : {}) });
  // Saved now, not only stopped: a message the queue holds until it fits is measured again (D591).
  ctx.agentQueue?.wake?.();
  if (partly.length) {
    const note = `The first ${partly.length} message${partly.length === 1 ? '' : 's'} (${written.parts} of ${written.of} parts) were compacted and kept; compacting again carries on from there.`;
    // `why`: the failure in its own words, without the note (D591).
    return { ...refuse(done.status, done.error, `${done.detail ?? ''} ${note}`.trim()), why: done.detail ?? null, compaction: group, replaced: group.covers.length, at };
  }
  return { ok: true, compaction: group, replaced: group.covers.length, at };
}

export function chatRoutes(ctx) {
  const router = Router();

  /**
   * Exactly what a turn would send, without sending it.
   *
   * The panel cannot work this out for itself: which skills apply depends on
   * the provider's capabilities and on config, and both live here. Composing a
   * second, approximate version in the panel would produce a preview that
   * drifts from the real thing — and a preview that lies is worse than none.
   *
   * Same functions the real request uses, so there is one composition and this
   * is a view of it.
   */
  /**
   * The knobs a turn carries, beside the text it carries.
   *
   * Asked of the adapter rather than assembled here: the values are per
   * dialect, and a second resolution in the route is a second thing to keep in
   * step. An adapter that does not answer gets `null` and the panel says so —
   * an unreported parameter must not read as an absent one
   * ([D73](../../../SUMMARIZE.md#d73)).
   */
  function describeTurn(provider, tools, model = null, effort = null, serviceTier = null, cacheTtl = null) {
    // For the model and the rung the turn names — an adapter serving several
    // sizes the request per model, and describing the active one showed its
    // numbers. The rung likewise: without it Codex and Claude reported the
    // subscription's stored rung and OpenRouter none, whatever the
    // conversation had chosen.
    const asked = {};
    if (model) asked.model = model;
    if (effort) asked.effort = effort;
    if (serviceTier) asked.serviceTier = serviceTier;
    if (cacheTtl) asked.cacheTtl = cacheTtl;
    const described = provider.describe?.(Object.keys(asked).length ? asked : undefined);
    if (!described) return null;
    // The tool count belongs to the composition, not to the adapter: it is
    // what *this* turn was narrowed down to, and the names are already beside
    // it in the same pane.
    return { ...described, tools: tools.length };
  }

  /**
   * The conversation's own id and the ids its requests are cached under
   * (D585), first among the parameters Overview lists, as they go out.
   */
  function withIds(parameters, session, provider) {
    if (!parameters || !session?.id) return parameters;
    return { conversation: session.id, cacheIds: cacheIdsOf(session, provider), cacheIdNote: cacheIdNote(provider), ...parameters };
  }

  router.post('/chat/preview', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.body?.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }
    if (req.body?.system !== undefined && typeof req.body.system !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'system must be a string' });
    }
    if (req.body?.effort !== undefined && req.body.effort !== null && typeof req.body.effort !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'effort must be a string' });
    }

    const session = sessionOf(ctx, req.body?.sessionId);
    // The model this preview is *of*: the one named, else the conversation's
    // own binding when it is on this provider, else the provider's. Overview
    // used to send only the provider, so a floor was measured against whatever
    // that provider was last pointed at rather than the model that would answer.
    const model = typeof req.body?.model === 'string' && req.body.model
      ? req.body.model
      : (session?.provider === provider.name && session?.model ? session.model : provider.model);
    // The rung the turn would send: the one named, else the conversation's own
    // when it is on this provider. Unset stays unset, which is the fallback
    // the turn itself takes, so the two still agree when nobody chose one.
    const onThisProvider = session?.provider === provider.name;
    const effort = typeof req.body?.effort === 'string' && req.body.effort
      ? req.body.effort
      : (onThisProvider && typeof session?.effort === 'string' && session.effort ? session.effort : null);
    // From the conversation's cached head, as the next turn will send it, and
    // the update its question would carry (D462). Read only: nothing is stored.
    const { system, systemParts, tools, used, trimmed, update, fresh, head, resets, held } = turnHead(ctx, provider, req.body?.system, session, model, { store: false, effort });
    // A line the adapter puts ahead of everything — Claude's billing line on
    // its subscription — is the first part, and it is stable.
    const lead = provider.wireSystem ? provider.wireSystem('') : '';
    res.json({
      provider: provider.name,
      model,
      effort,
      // What the request carries besides its words: the output cap, the
      // reasoning effort actually being sent, the thinking toggle. Resolved by
      // the same code the turn runs, so this is a view of the request rather
      // than a second opinion about it.
      parameters: withIds(describeTurn(provider, tools, model, effort, serviceTierFor(session, provider, model), cacheTtlFor(session, provider, model)), session, provider),
      // As it goes out. An adapter that adds to the system text on the way —
      // Claude's subscription puts its billing line first — says so through
      // `wireSystem`, or this pane, its count and the token count beside it
      // are short by what was added.
      system: (provider.wireSystem ? provider.wireSystem(system ?? '') : system) ?? '',
      // The same text as the parts it is sent in, in order, each labelled and
      // marked stable or not, so Overview can show where the cached prefix
      // ends (D276).
      systemParts: [...(lead ? [{ label: 'billing line', text: lead, stable: true }] : []), ...systemParts],
      skills: used,
      // What the next question would be sent with in front of it (D462), and
      // whether the next turn starts a new head (the cache starts again).
      update: update ?? null,
      headReset: Boolean(session?.id && fresh),
      // What resets it, in words: the ticks, agents, model or compaction (D469).
      resets: session?.id && fresh ? resets ?? [] : [],
      // What is held until Apply (D471): the ticks against what is applied, and
      // the rung chosen against the one the run holds.
      held: session?.id && !fresh
        ? [...(held ?? []), ...(head?.effort && effort && effort !== head.effort ? [`effort: ${head.effort} → ${effort}`] : [])]
        : [],
      // The run of turns this head has been sent for (D464): since when, how
      // many questions, and the rung it holds.
      cacheRun: session?.id && head && !fresh ? cacheRunOf(session, head) : null,
      // Chosen for this turn and then dropped for want of room. Named rather
      // than swallowed: a skill that is enabled, applies, and still is not in
      // the prompt is otherwise invisible until the model stops doing something.
      trimmedSkills: trimmed ?? [],
      tools: tools.map((t) => t.name),
      // Everything that *could* be ticked, so the Tools panel can draw the
      // boxes rather than guess at the list. Separate from `tools`, which is
      // what this turn would actually be offered after every narrowing.
      availableTools: allToolNames(),
      // Which conversation this preview is of. A preview that silently belongs
      // to no session would show the wrong memory and nobody could tell.
      sessionId: session?.id ?? null,
      workdir: session ? sessionWorkdir(ctx.config, session.id) : null,
      // What the caller sent, so the panel can show which part is theirs and
      // which the agent added.
      ownSystem: req.body?.system ?? '',
    });
  });

  /**
   * How many tokens a text is, for the model that would be sent it.
   *
   * The panel composes the outgoing body itself - the agent holds no
   * conversation state and has never seen the draft - so this takes the text
   * and answers for it rather than composing anything.
   *
   * **`null` is a real answer here, and the common one.** A local model
   * tokenizes exactly, with the vocabulary the turn will use. The
   * OpenAI dialect has no counting endpoint at all, so an openai-compat
   * provider cannot be asked - and an estimate returned from a route called
   * `count` would be a guess wearing a measurement's name. `why` says which
   * kind of no it is, so the panel can tell "not countable" from "not
   * loaded yet" and neither reads as zero.
   */
  router.post('/chat/count', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.body?.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }
    const text = req.body?.text;
    if (typeof text !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'text must be a string' });
    }
    // The same bound the transcript itself is held to. Tokenizing is fast
    // and synchronous, which is exactly why an unbounded one would block
    // the event loop for as long as somebody cared to make it.
    if (text.length > COUNT_LIMIT) {
      return res.status(400).json({
        error: 'invalid_request',
        detail: `text must be at most ${COUNT_LIMIT.toLocaleString()} characters`,
      });
    }

    const tokens = typeof provider.count === 'function' ? provider.count(text) : null;
    res.json({
      provider: provider.name,
      model: provider.model,
      tokens: Number.isFinite(tokens) ? tokens : null,
      why: Number.isFinite(tokens)
        ? null
        : typeof provider.count === 'function' ? 'model_not_loaded' : 'provider_cannot_count',
    });
  });


  /**
   * Summarise a conversation so it can be dropped.
   *
   * The summary goes back to the caller rather than being applied here: the
   * agent holds no conversation state — the panel owns the history and sends
   * it whole on every turn — so compaction is the panel replacing what it
   * keeps, and this is the one step it cannot do itself.
   */
  router.post('/chat/compact', async (req, res) => {
    // A panel's lines carry their pictures as links (D483): filled first.
    const unfilled = isSessionId(req.body?.sessionId) ? fillBody(req.body, 'messages', [ctx.sessions.get(req.body.sessionId)]) : null;
    if (unfilled) return res.status(400).json({ error: 'invalid_request', detail: unfilled });
    const invalid = validateTranscript(req.body, { asText: true });
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });
    // What the previous compaction of this conversation produced, if there was
    // one. Optional, and checked like anything else that arrives over HTTP.
    if (req.body.summary !== undefined && typeof req.body.summary !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'summary must be a string' });
    }
    // Which conversation is being compacted, so the lock has something to be
    // about (D236). Optional: a caller that is not a panel has none.
    if (req.body.sessionId !== undefined && !isSessionId(req.body.sessionId)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }

    const done = await compactTranscript(ctx, req.body);
    // Stopped or failed partway (D468), to a caller that keeps what was done
    // (`keepParts`): the finished parts' summary, for the first `covered`
    // messages it sent, and why the rest was not done. Any other caller is
    // refused as before — it would put this summary over every message.
    if (done.error && done.partial && req.body.keepParts === true) {
      const { summary, covered, reached, parts, of, model } = done.partial;
      // `reached`: the last line its parts touched, for the ones it holds part of (D472).
      return res.json({ summary, replaced: covered, covered, reached, model, parts, of, incomplete: { error: done.error, detail: done.detail } });
    }
    if (done.error) return res.status(done.status).json({ error: done.error, detail: done.detail });
    res.json({ summary: done.summary, replaced: done.replaced, model: done.model, ...(Number.isInteger(done.parts) ? { parts: done.parts } : {}) });
  });

  /**
   * Compact one stored conversation here, with no panel holding it (D353):
   * the Chat List's Compact.
   *
   * The panel's Compact sends the transcript it has open and writes the
   * record itself. This does both from the stored record, the same way:
   * - **What is summarised:** the lines no compaction stands for yet
   *   (`liveTail`), sent as the panel sends them, reasoning included
   *   (`wireMessages(…, { thinking: true })`), after the summary so far
   *   (`shortMemory`).
   * - **With** the conversation's own model.
   * - **The record:** a transcript group `{ id, at, covers, previous,
   *   summary, provider, model }`, as `compactChat` in panel.js writes it, and
   *   `shortMemory` set to the summary.
   * - **Told:** `session_changed` to the conversation's room, so a panel with
   *   it open reads it again; the lock's own frames come from
   *   `compactTranscript`.
   *
   * Refused while a turn runs in it or it is being asked as an agent (the
   * summary would miss what is being written), while a summary is already
   * being written, and with nothing new to summarise.
   */
  router.post('/sessions/:id/compact', async (req, res) => {
    const id = typeof req.body?.id === 'string' && req.body.id ? req.body.id : null;
    /*
     * The model to write it with (D489): the panel's Compact names the
     * conversation's, as it shows it, as `/chat/compact` was sent; left out,
     * the stored conversation's own.
     */
    const { provider, model } = req.body ?? {};
    if (provider !== undefined && (typeof provider !== 'string' || !provider)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'provider must be a provider name' });
    }
    if (model !== undefined && (typeof model !== 'string' || !model || provider === undefined)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'model must be a model name, with its provider' });
    }
    const done = await compactStoredSession(ctx, req.params.id, { id, ...(provider ? { provider, model: model ?? null } : {}) });
    // Stopped or failed partway (D468) with parts kept: answered with the
    // record they made, and why the rest was not done.
    if (!done.ok && done.compaction) {
      return res.json({ compaction: done.compaction, replaced: done.replaced, at: done.at, incomplete: { error: done.error, detail: done.detail } });
    }
    if (!done.ok) return res.status(done.status).json({ error: done.error, detail: done.detail });
    res.json({ compaction: done.compaction, replaced: done.replaced, at: done.at });
  });

  /**
   * Put what waits for the next compaction into effect now (D469): Overview's
   * Apply.
   *
   * Between resets the head is held still (D462–D464): an edited
   * instruction, skill, working directory or memory goes as an `[update]`, the
   * rung stays where the run began, and a run collapsed since the last
   * compaction goes as it was first sent. This drops the head, so the next
   * turn composes a fresh one from what is there now, with the rung then
   * chosen, and it marks every record made so far as described on the wire
   * (`applied.through`, the last compaction record now). The cache is written
   * fresh once, as after a compaction, and nothing is summarised.
   *
   * Refused while a turn runs in it or it is being asked as an agent, and
   * while it is being compacted: either would be sent on the head it started.
   */
  router.post('/sessions/:id/apply', async (req, res) => {
    const sessionId = req.params.id;
    if (!isSessionId(sessionId)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    const session = ctx.sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${sessionId}.` });
    if (ctx.compactions.busy(sessionId)) return res.status(409).json({ error: 'compacting', detail: 'It is being compacted. Apply when that is done.' });
    if (!isFree(ctx, sessionId) || isClaimed(ctx, sessionId)) {
      return res.status(409).json({ error: 'turn_running', detail: 'A turn is running in it. Apply when the turn ends.' });
    }
    const compactions = Array.isArray(session.compactions) ? session.compactions : [];
    const applied = { at: Date.now(), through: compactions.at(-1)?.id ?? null };
    // The held ticks go into effect with it (D471).
    const held = pendingPatch(session);
    const metaAtBefore = session.metaAt;
    const saved = ctx.sessions.update(sessionId, { head: null, applied, ...(held ?? {}) });
    await ctx.sessions.flush(sessionId);
    // Every device on it reads it again: its rung is no longer held.
    ctx.live?.announce?.(sessionId, saved.at, null);
    if (saved.metaAt !== metaAtBefore) ctx.live?.announceMeta?.(sessionId, { ...sessionMeta(saved), metaAt: saved.metaAt }, null);
    log.info('session_applied', { id: sessionId, through: applied.through, held: held ? Object.keys(held).filter((k) => k !== 'pending') : [] });
    res.json({ applied, session: withWorkdirOf(ctx, saved) });
  });

  /**
   * Cancel the held ticks (D471): Overview's Discard. The settings stay as
   * applied, the cache run goes on, and the model is told on the next message
   * that what was pending is not coming.
   */
  router.post('/sessions/:id/discard', async (req, res) => {
    const sessionId = req.params.id;
    if (!isSessionId(sessionId)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    const session = ctx.sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${sessionId}.` });
    if (!session.pending) return res.json({ session: withWorkdirOf(ctx, session) });
    const metaAtBefore = session.metaAt;
    const saved = ctx.sessions.update(sessionId, { pending: null });
    await ctx.sessions.flush(sessionId);
    if (saved.metaAt !== metaAtBefore) ctx.live?.announceMeta?.(sessionId, { ...sessionMeta(saved), metaAt: saved.metaAt }, null);
    log.info('session_discarded', { id: sessionId });
    res.json({ session: withWorkdirOf(ctx, saved) });
  });

  /**
   * Stop a compaction that is still running.
   *
   * Idempotent, and honest about which case it is in: a compaction that already
   * finished, one that was never started, and one that was stopped a moment ago
   * are indistinguishable from here, so this answers `stopped: false` for all
   * three rather than inventing a failure for a button that arrived late.
   *
   * **By name or by conversation** (D237). The name is what the device that
   * started it holds; the conversation is what every other device holds, and
   * a compaction going nowhere has to be stoppable from wherever somebody is
   * sitting — not only from the screen that began it, which may be shut.
   */
  router.post('/chat/compact/stop', (req, res) => {
    const id = req.body?.id;
    const sessionId = req.body?.sessionId;
    const named = typeof id === 'string' && id;
    if (!named && !isSessionId(sessionId)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'name the compaction, or the conversation it is holding' });
    }
    const found = named
      ? { id, control: ctx.compactions.control(id) }
      : ctx.compactions.forSession(sessionId);
    if (!found?.control) return res.json({ stopped: false });
    found.control.abort();
    ctx.compactions.done(found.id);
    log.info('compact_stopped', { id: found.id, by: named ? 'name' : 'conversation' });
    res.json({ stopped: true });
  });

  /**
   * Say what one command established, so its output can stop being carried.
   *
   * The counterpart of `/chat/compact` at the scale that actually fills a
   * window: a turn's prose is two sentences and its evidence is forty thousand
   * characters, and until now the only way to shed the second was to summarise
   * the first along with it.
   *
   * The instruction is the whole point of having a separate route. Asked to
   * "summarise this command" a model writes *what the command was* — which the
   * transcript already says, in the line above. What is worth keeping is what
   * running it settled: the version, the path, the error. "Checked the node
   * version" costs a line and saves nothing; "node v22.14.0" is what stops the
   * next turn running the command again.
   */
  router.post('/chat/describe-run', async (req, res) => {
    /*
     * One run, or a turn's worth of them.
     *
     * The batch is not a convenience. An agentic turn can run hundreds of
     * commands — eight hundred is a real number here — and describing them one
     * at a time would be eight hundred model calls producing eight hundred
     * lines, which is a wall of text standing in for a wall of text. Asked
     * together they come back as one set of notes about what the turn
     * established, which is the thing worth keeping.
     */
    const runs = Array.isArray(req.body?.runs)
      ? req.body.runs
      : [{ command: req.body?.command, purpose: req.body?.purpose, status: req.body?.status, output: req.body?.output }];
    if (runs.length === 0 || runs.length > MAX_RUNS_DESCRIBED) {
      return res.status(400).json({ error: 'invalid_request', detail: `runs must be 1 to ${MAX_RUNS_DESCRIBED} entries` });
    }
    for (const run of runs) {
      if (!run || typeof run.command !== 'string' || !run.command.trim()) {
        return res.status(400).json({ error: 'invalid_request', detail: 'each run needs a non-empty command' });
      }
      for (const field of ['purpose', 'status', 'output']) {
        if (run[field] !== undefined && typeof run[field] !== 'string') {
          return res.status(400).json({ error: 'invalid_request', detail: `${field} must be a string` });
        }
      }
    }

    let provider;
    try {
      provider = ctx.providers.resolve(req.body?.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }

    // Labelled, because the model is being shown a record rather than asked a
    // question, and an unlabelled wall of output reads as something to answer.
    const text = runs.map((run, n) => [
      runs.length > 1 ? `--- command ${n + 1} of ${runs.length} ---` : '',
      `Command: ${run.command}`,
      run.purpose ? `Purpose: ${run.purpose}` : '',
      run.status ? `Result: ${run.status}` : '',
      run.output ? `Output:\n${run.output}` : 'Output: (none)',
    ].filter(Boolean).join('\n')).join('\n\n');

    const answer = await askForSummary(ctx, provider, {
      text,
      model: namedModel(req.body, provider),
      system: runs.length === 1
        ? 'A command was run and this is its record. Say in one line what it '
          + 'established — the version, the path, the count, the error, whatever '
          + 'the output settles. Quote the exact values; they are the reason this '
          + 'line will exist after the output is gone. Do not describe what the '
          + 'command was or that it was run, and do not add anything the output '
          + 'does not say. If it established nothing, say so in a few words.'
        : `${runs.length} commands were run in one turn and these are their records. `
          + 'Say what they established, as a few short notes. Quote the exact '
          + 'values — versions, paths, counts, errors — because these notes are '
          + 'what remains after the outputs are gone. Do not list the commands or '
          + 'narrate the sequence, and do not add anything the outputs do not say. '
          + 'Where many commands established the same kind of thing, say it once.',
      advice: 'Try again, or switch to a faster model for this.',
      // Short by construction. This replaces the outputs, and a description
      // longer than what it stands for is a compaction that made things worse.
      // A batch is allowed more room, but far less than one line per command.
      maxTokens: runs.length === 1 ? 512 : 2_048,
    });
    if (answer.error) return res.status(answer.status).json({ error: answer.error, detail: answer.detail });

    // Trimmed rather than refused. A model that answered in three sentences
    // still answered, and throwing that away to punish it for the shape would
    // leave the run uncollapsible.
    // Newlines survive a batch: a few notes are a few lines, and flattening
    // them into one paragraph is how notes stop being readable.
    const cap = runs.length === 1 ? MAX_DESCRIPTION : Math.min(MAX_DESCRIPTION * 6, MAX_DESCRIPTION * runs.length);
    const description = (runs.length === 1
      ? answer.summary.replace(/\s+/g, ' ')
      : answer.summary.trim()).slice(0, cap);
    log.info('run_described', { provider: provider.name, model: provider.model, runs: runs.length, chars: description.length });
    res.json({ description, model: provider.model ?? null });
  });

  /**
   * The turns a this agent knows about, and the one control over them.
   *
   * Mounted under `/chat/turns/` rather than `/chat/:id` so that `:id` can
   * never be read against `/chat/preview` or `/chat/compact` — an express
   * param would happily match both, and the failure would be a preview request
   * answered as an unknown turn.
   */
  /**
   * Draft a standing instruction for a conversation, from what it has done.
   *
   * For the Agents tab. A parent's model decides which attached conversation
   * to ask from one line per agent, and the line is the **first line of that
   * conversation's instruction** (`delegate.js` `hintOf`). A conversation with
   * no instruction of its own falls back to the default, whose first line is
   * the same for all of them — so three such agents differ only by title, and
   * routing between them is a guess.
   *
   * **Drafts, never saves.** The panel saves through `PATCH /sessions/:id`
   * like any other edit, which is what flushes it and tells the other devices
   * (D216, D235); a second way to write a setting would be a second set of
   * those to keep right. It also leaves the panel free to ask before replacing
   * an instruction somebody wrote by hand.
   *
   * Read from `wireMessages` — what the conversation's own model is sent, so
   * the commands it ran and what they established are in it — and cut to its
   * start and its end. The start says what it was opened for; the end says
   * what it has become.
   */
  router.post('/chat/draft-instruction', async (req, res) => {
    const id = req.body?.sessionId;
    if (typeof id !== 'string' || !id) {
      return res.status(400).json({ error: 'invalid_request', detail: 'sessionId is required' });
    }
    const target = ctx.sessions?.get(id);
    if (!target) return res.status(404).json({ error: 'unknown_session', detail: `No session ${id}.` });

    const messages = wireMessages(target);
    const titled = target.title && target.title !== 'New session';
    if (messages.length === 0 && !titled) {
      return res.status(409).json({
        error: 'nothing_to_describe',
        detail: 'This conversation has nothing in it yet to write an instruction from. Give it a title or talk to it first.',
      });
    }

    let provider;
    try {
      provider = ctx.providers.resolve(req.body?.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }

    const flat = (content) => (typeof content === 'string'
      ? content
      : (Array.isArray(content) ? content.map((p) => p?.text ?? '').join('\n') : ''));
    let record = messages.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${flat(m.content).trim()}`)
      .filter((line) => !/^\w+: $/.test(line))
      .join('\n\n');
    if (record.length > DRAFT_RECORD_CHARS) {
      const half = Math.floor(DRAFT_RECORD_CHARS / 2);
      record = `${record.slice(0, half)}\n\n[… ${(record.length - DRAFT_RECORD_CHARS).toLocaleString()} characters left out …]\n\n${record.slice(-half)}`;
    }
    const text = [
      `Title: ${target.title ?? '(none)'}`,
      typeof target.instruction === 'string' && target.instruction.trim()
        ? `Current instruction:\n${target.instruction.trim()}`
        : 'Current instruction: none of its own.',
      record ? `The conversation so far:\n\n${record}` : 'The conversation is empty so far.',
    ].join('\n\n');

    const answer = await askForSummary(ctx, provider, {
      text,
      model: namedModel(req.body, provider),
      system: 'You write the standing instruction for one conversation in a personal '
        + 'assistant. Other conversations decide whether to hand it a task by reading '
        + 'only the first line of what you write, so the first line must say, in one '
        + `sentence of at most ${HINT_CHARS} characters, what this conversation is for and `
        + 'what it gives back — anything longer is cut off where they read it. After that, '
        + 'add at most five short lines on how it should work, taken from what the '
        + 'record shows — the sites, tools, formats or rules it has used. Address the '
        + 'assistant as "You". Use only what the record supports and invent no duties '
        + 'it has never had. Reply with the instruction alone: no heading, no quotes, '
        + 'no preamble.',
      advice: 'Try again, or choose a faster model for this agent.',
      maxTokens: 600,
    });
    if (answer.error) return res.status(answer.status).json({ error: answer.error, detail: answer.detail });

    // A model that wrapped it in a fence or a label still wrote it; take the
    // text rather than refuse the shape.
    const instruction = answer.summary
      .replace(/^```[a-z]*\n?|\n?```$/g, '')
      .replace(/^(instruction|standing instruction)\s*:\s*/i, '')
      .replace(/^["“](.*)["”]$/s, '$1')
      .trim();
    return res.json({
      instruction: cutAtLine(instruction, DRAFT_INSTRUCTION_CHARS),
      provider: provider.name,
      model: namedModel(req.body, provider),
    });
  });

  router.get('/chat/turns', (_req, res) => {
    res.json({ turns: ctx.turns.list() });
  });

  router.get('/chat/turns/:id', (req, res) => {
    const turn = ctx.turns.get(req.params.id);
    if (!turn) return res.status(404).json({ error: 'unknown_turn', detail: `No turn ${req.params.id}.` });
    res.json(ctx.turns.snapshot(turn));
  });

  /**
   * Watch a turn that is already running.
   *
   * **Snapshot then live, not replay then live.** `/exec/:id/stream` replays a
   * job's whole event buffer because a shell job's output is capped at 256 KB;
   * a turn's is not — a reply may run to 128,000 characters and a long run
   * emits a `tool_output` frame per chunk of every command. Keeping all of that
   * to replay it would be holding the problem rather than solving it, so the
   * turn keeps *derived* state instead: the prose as one string, one record per
   * run, the round count. One frame carries it, and only what happens next
   * arrives as events.
   *
   * A finished turn is answered and closed at once, so re-opening a
   * conversation whose turn ended while you were gone still gets its content.
   */
  router.get('/chat/turns/:id/stream', (req, res) => {
    // The 404 stays here, where there is still a status code to say it with.
    if (!ctx.turns.get(req.params.id)) {
      return res.status(404).json({ error: 'unknown_turn', detail: `No turn ${req.params.id}.` });
    }
    followTurn(ctx, req.params.id, openStream(req, res));
  });

  /**
   * Stop a turn by name.
   *
   * Today the panel's Stop button *is* `port.disconnect()`, so stopping and the
   * socket dying are one event. This is the other way of saying it, and it has
   * to exist before a disconnect is allowed to stop meaning "stop" — otherwise
   * the only circuit breaker on a loop with no round cap would be gone.
   */
  router.post('/chat/turns/:id/stop', (req, res) => {
    const stopped = ctx.turns.stop(req.params.id, { by: 'route' });
    if (!stopped) return res.status(404).json({ error: 'unknown_turn', detail: `No turn ${req.params.id}.` });
    res.json(stopped);
  });

  router.post('/chat', async (req, res) => {
    const unfilled = fillTurnPictures(ctx, req.body);
    if (unfilled) return res.status(400).json({ error: 'invalid_request', detail: unfilled });
    const invalid = validateBody(req.body);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });

    let provider;
    try {
      provider = ctx.providers.resolve(req.body.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }
    // Switched off on its card (D550): it answers nothing, a conversation
    // already on it included, until another model is chosen or it is enabled.
    if (switchedOff(ctx, provider.name)) {
      return res.status(409).json({ error: 'account_disabled', detail: switchedOffText(provider.name) });
    }

    // One turn at a time in a conversation (D310).
    const busy = busyReason(ctx, req.body.sessionId);
    if (busy) return res.status(409).json({ error: 'busy', detail: busy });

    // Past this point the response is a stream, so errors are delivered as
    // events rather than status codes — the client has already had a 200.
    const stream = openStream(req, res);
    await runChatTurn(ctx, { body: req.body, provider, stream, client: req.get('x-aida-client') ?? null });
  });

  return router;
}
