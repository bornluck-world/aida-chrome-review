import { readFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { log } from '../logger.js';
import { currentSkillIds } from '../skills/index.js';
import { createWriter } from './writer.js';
import { isStamp, nextStamp, observeStamp, stampAt } from './stamp.js';
import { conversationKeys, newConversationKeys, freshKey, isUuid } from './keys.js';
import {
  MOVE_KEEP, MOVE_OVER, appendMoved, backupOnce, isTranscriptGroup, movedIds, movedTotals, readMoved, spendOfLines, copyMoved,
} from './moved.js';
import {
  CORE_ID, SUMMARY_ID, SHORT_LINE_MAX, readLong, readShort, nextNumber, longOffOf, memoryLists, memoryText, fragmentText, newFragmentId, reordered,
} from './memory.js';

/**
 * Sessions — a conversation and everything chosen for it.
 *
 * The agent held no conversation state on purpose: the panel owned the history
 * and sent it whole on every turn, which kept `/chat` a pure function of its
 * request. That stays true of `/chat`. What lives here is the thing a *panel*
 * cannot own, because three separate features need the same identity:
 *
 *   - the working directory a script runs in, `conversation-<id>`, which only
 *     the agent can create
 *   - memory, which AIDA writes and which has to outlive a closed side panel
 *   - the answer to "which conversation am I in", which has to survive the
 *     extension being reloaded — and an MV3 worker is reloaded constantly
 *
 * One file per session rather than one file holding all of them: writes stay
 * small, and a file that is somehow corrupt costs one conversation instead of
 * every conversation.
 */

const DIR = 'sessions';
const MEMORY_FILE = 'memory.json';

/*
 * No cap on a conversation's messages or compactions (D389). They were 2,000
 * and 200, guards against an unbounded array that were never meant to be met.
 * What keeps a conversation workable is the context window: compaction at 70%
 * of it in the panel, and a turn's tool results shrunk past half of it. A
 * turn is still held to `MAX_CHARS` (routes/chat.js).
 */

/** Long enough to tell two conversations apart in a dropdown, short enough to read. */
const TITLE_LIMIT = 60;

/**
 * The name a conversation gives itself (D590): the words of its first line of
 * yours that has any, on one line, cut to `TITLE_LIMIT`; `''` while none has.
 *
 * A line with a picture attached is a list (the pictures, then a text part),
 * not a string, so its words are its text parts joined and the pictures are
 * passed over. A picture sent with no words is skipped rather than ending the
 * search: the rule names a conversation once, from its first words, and a
 * conversation that opened with a bare picture would otherwise never be named.
 */
export function titleFrom(messages) {
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.role !== 'user') continue;
    const words = typeof m.content === 'string'
      ? m.content
      : (Array.isArray(m.content)
        ? m.content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join(' ')
        : '');
    const title = words.trim().replace(/\s+/g, ' ').slice(0, TITLE_LIMIT);
    if (title) return title;
  }
  return '';
}

/**
 * `c-` for conversation, then time in base 36 and four random characters.
 *
 * Time first so a directory listing sorts roughly by age; random suffix so two
 * sessions created in the same millisecond cannot collide. Filename-safe by
 * construction — this becomes both a file name and a directory name.
 */
export function newSessionId(now = Date.now, random = Math.random) {
  const stamp = now().toString(36);
  const salt = Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0');
  return `c-${stamp}-${salt}`;
}

/** A session id we are willing to turn into a path. Nothing else is accepted. */
export function isSessionId(id) {
  return typeof id === 'string' && /^c-[a-z0-9]{1,12}-[a-z0-9]{1,8}$/.test(id);
}

/**
 * Whether two transcripts say the same thing.
 *
 * Length first because it settles almost every real call without serialising
 * anything: a save that added a line is the common case. The stringify is the
 * exact comparison for everything else, and it costs a fraction of the write
 * it is deciding whether to make.
 */
function sameLines(before, after) {
  if (!Array.isArray(before)) return false;
  if (before.length !== after.length) return false;
  if (before === after) return true;
  return JSON.stringify(before) === JSON.stringify(after);
}

/**
 * A transcript in the order it was said.
 *
 * Two devices on one conversation do not write in the order they spoke. The
 * agent appends a line when it reaches the file, and "when it reached the
 * file" is a different sequence from "when it was said" the moment a phone
 * and a desktop are both in the room, or a save arrives late behind a reply
 * that was still streaming. The transcript read back was the arrival order,
 * and it put answers above questions.
 *
 * So the record is kept in time order and the drawn list is sorted the same
 * way ([D242](../../../SUMMARIZE.md#d242)). This is only trustworthy because
 * every line now carries **the agent's** clock — `writeMessage` stamps it, so
 * a device whose clock is half a second out cannot sort its own question
 * below the answer to it.
 *
 * **A line with no time holds its place.** Records written before this carry
 * no `at` at all, and a missing time is read as "the same moment as the line
 * above", not as zero — so an old conversation reads exactly as it did, and
 * nothing floats to the top. The sort is stable, so equal times keep the
 * order they are already in, which is what keeps a question and the reply it
 * drew together when both land in the same millisecond.
 *
 * Returns the array it was given when it is already in order, which is nearly
 * every call: this runs on every write.
 */
export function inTimeOrder(messages) {
  if (!Array.isArray(messages) || messages.length < 2) return messages;
  let carried = Number.NEGATIVE_INFINITY;
  const keys = messages.map((m) => {
    if (Number.isFinite(m?.at)) carried = m.at;
    return carried;
  });
  let ordered = true;
  for (let i = 1; i < keys.length; i += 1) {
    if (keys[i] < keys[i - 1]) { ordered = false; break; }
  }
  if (ordered) return messages;
  return messages
    .map((m, i) => ({ m, key: keys[i], i }))
    .sort((a, b) => (a.key === b.key ? a.i - b.i : (a.key < b.key ? -1 : 1)))
    .map((x) => x.m);
}

/**
 * One attached agent as stored. The rung and cache length are kept only when
 * the row chose a model and set them, so a row that never did reads as it
 * always has.
 */
function agentRow(a) {
  const row = { id: a.id, provider: a.provider ?? null, model: a.model ?? null };
  if (a.provider && typeof a.effort === 'string' && a.effort) row.effort = a.effort;
  // An hour is the default (D604): only five minutes is kept, as a choice.
  if (a.provider && a.cacheTtl === '5m') row.cacheTtl = '5m';
  // Switched off in the Agents tab: kept, with its settings, and not offered.
  // Absent is on, so a list saved before this reads as it did.
  if (a.off === true) row.off = true;
  return row;
}

/** `{ provider, model }`: a model a chat's Settings name (D385), each a name of at most 200 characters. */
export function isModelRef(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return ['provider', 'model'].every((k) => typeof value[k] === 'string' && value[k].length > 0 && value[k].length <= 200);
}

function emptySession(id, now) {
  return {
    id,
    title: 'New session',
    createdAt: now,
    updatedAt: now,
    /**
     * Codex's `prompt_cache_key`, a UUIDv7 made from this id (D283), and
     * Antigravity's `labels.trajectory_id`, a UUIDv4 (D284). The agent's to
     * write: a patch never sets them, so a branch, which copies lines into a
     * new conversation, gets its own rather than its source's. And
     * OpenRouter's `session_id`, `routerSessionId` (D527), likewise.
     */
    ...newConversationKeys(id, now),
    /** The transcript's timecode: a new one on every write that changed what was said (D233). */
    at: nextStamp(),
    /** The settings' timecode: a new one on every rename or model pick (D233). */
    metaAt: nextStamp(),
    /** Null means "whatever the panel's default instruction is" — not "no instruction". */
    instruction: null,
    /** Null means the config default. An array is an explicit choice, and can only narrow. */
    skills: null,
    tools: null,
    /** Other conversations this one may ask as subagents, each with the model it answers with here (chat/delegate.js). */
    agents: null,
    /**
     * Whether this conversation's model may attach agents and manage scheduled
     * tasks on its own, with `add_agent`, and `schedule_task`, `list_tasks`,
     * `update_task` and `cancel_task` (D313, D330). Agents are off until a tick
     * in the Agents tab says so; tasks are on in a new conversation (D394),
     * and the Scheduler tab's tick turns them off. A conversation made before
     * keeps what it had.
     */
    autoAgents: false,
    autoTasks: true,
    /**
     * Whether the model may read and change memory with `list_memory`,
     * `add_memory`, `update_memory` and `remove_memory` (D399). On unless the
     * Memory tab's tick turns it off; absent is on, so a conversation made
     * before has it too.
     */
    autoMemory: true,
    /**
     * Whether the model may read, make and change skills with `manage_skills`
     * (D618). On unless the Skills tab's tick turns it off; absent is on.
     */
    autoSkills: true,
    /**
     * Whether the model may read and change the drawboard from the chat
     * (D452): `board_read`, `board_layer`, `board_generator`, `board_size`,
     * `board_tray`, `board_place` and `board_tick`. Off until the Tools tab's
     * Drawboard tick turns it on.
     */
    autoBoard: false,
    /**
     * A chat's Settings (D385). `imageModel`: null (Default — the chat's own
     * provider draws), `'off'`, or `{ provider, model }`, a key's ticked
     * picture model. `ttsModel`: null, or `{ provider, model }`, a key's ticked
     * speech model, kept for reading aloud later.
     */
    imageModel: null,
    ttsModel: null,
    /** The text model a turn moves to when this one's is rate-limited, or null (D385). */
    fallback: null,
    /**
     * The rung the fallback answers at, or null (D602): the fallback model's
     * own default. A rung it does not offer is not sent.
     */
    fallbackEffort: null,
    /** The model that writes this conversation's summary, or null: its own (D592). */
    compactModel: null,
    /**
     * The rung its summary is written at, or null (D596): with the Compact
     * model on Default, this chat's own effort; with one chosen, its lowest.
     */
    compactEffort: null,
    /** The effort its pictures are made at (D656), or null: the image model's own. */
    imageEffort: null,
    /**
     * Which model answers here, and at what rung.
     *
     * Bound to the conversation rather than held once for the whole panel: the
     * model is part of what a conversation *is* — a long shell run and a
     * question about a paragraph are not the same choice — and a setting shared
     * across sessions meant opening an old one silently re-pointed it at
     * whatever the last one used.
     *
     * All three null means **nothing has been chosen**, which is not the same
     * as a default. The picker starts empty and the composer refuses to send
     * until a model is named, so no turn is ever answered on a guess
     * ([D188](../../../SUMMARIZE.md#d188)).
     */
    provider: null,
    model: null,
    effort: null,
    /**
     * Codex's Fast mode for this conversation: `service_tier: "priority"` on
     * its requests (D277). Beside the model and the rung, and for the same
     * reason — it is how this conversation is answered, not how every one is.
     */
    fast: false,
    /**
     * Claude's prompt-cache length for this conversation (D306): `null` for
     * an hour, the default since D604, on the models that offer it; `'5m'`
     * for the five minutes the wire defaults to.
     */
    cacheTtl: null,
    /**
     * Short-term memory's first line (D399): the summary Compact writes, the
     * same text as the latest compaction's. Long-term memory is shared and
     * lives elsewhere.
     */
    shortMemory: '',
    /** Short-term memory's other lines, each ticked on or off: `[{ id, text, at, by, on }]` (sessions/memory.js). */
    shortFragments: [],
    /** The long-term lines this chat leaves out, by id (D399). A new line is on until unticked here. */
    longOff: [],
    /**
     * Whether this conversation has been put away.
     *
     * Written explicitly rather than left absent, because the only way back is
     * to open this file and change it — a field you can see is a field you can
     * flip. Only `true` hides; `false`, absent, or anything else is visible, so
     * a hand edit that deletes the line works as well as one that clears it.
     */
    hide: false,
    /**
     * The archive: every line ever said, in order, and never shortened by
     * compaction. What a turn actually *sends* is derived from this and from
     * `compactions` — the lines no compaction covers, under the latest summary.
     */
    messages: [],
    /**
     * One record per compaction: which lines it stands for, which compaction it
     * was built on top of, and what it produced. Append-only, and chained
     * through `previous`, so a summary can always be traced back to the lines
     * it replaced instead of being a paragraph with no provenance.
     */
    compactions: [],
  };
}

/**
 * Everything a picker needs, and no transcript.
 *
 * A list of twenty sessions should not carry twenty transcripts to draw a
 * dropdown, and the panel asks for the full session the moment one is chosen.
 */
/**
 * Everything about a conversation that is not its transcript, as one string.
 *
 * The four a picker shows — the name, the provider, the model, the rung — and
 * the five it does not: the instruction, the chosen skills and tools, the
 * short-term memory and whether the shared one applies. All of them are
 * settings in the same sense: changing one on this device is news on every
 * other, and none of them overwrites a transcript, so none of them may move
 * the transcript's timecode (D235).
 *
 * They went unannounced entirely until now. A skill ticked on the phone
 * reached the PC only when something else made it re-open the conversation,
 * which in practice meant never.
 */
const metaOf = (s) => JSON.stringify([
  s.title ?? null, s.provider ?? null, s.model ?? null, s.effort ?? null,
  s.instruction ?? null, s.skills ?? null, s.tools ?? null,
  s.shortMemory ?? null, s.useLongMemory ?? null, s.agents ?? null,
  s.fast ?? null, s.cacheTtl ?? null, s.autoAgents === true, s.autoTasks === true,
  s.shortFragments ?? null, s.longOff ?? null, s.autoMemory !== false, s.autoBoard === true,
  s.autoSkills !== false,
  s.imageModel ?? null, s.ttsModel ?? null, s.fallback ?? null, s.fallbackEffort ?? null, s.compactModel ?? null, s.compactEffort ?? null,
  s.imageEffort ?? null,
  // Held ticks are settings too: another device draws them (D471).
  s.pending ?? null,
]);

/**
 * The settings a tick changes, held until Apply while a cache run is going
 * (D471): what the tools and skills are, which agents, and the five
 * house-tool ticks. Each with the value it has when it was never set.
 */
export const HELD_SETTINGS = {
  tools: null,
  skills: null,
  agents: null,
  autoAgents: false,
  autoTasks: false,
  autoMemory: true,
  autoBoard: false,
  autoSkills: true,
};

const heldValue = (field, value) => JSON.stringify(value ?? HELD_SETTINGS[field]);

/**
 * A save's patch with the ticks it carries held (D471). While the
 * conversation has a cache run (`session.head`), a tick goes to
 * `session.pending` instead of its field, so every turn keeps the settings
 * the run was composed with; one put back to the applied value leaves
 * pending. With no run there is nothing to hold, and the patch is as it came.
 */
export function holdSettings(session, patch) {
  if (!session?.head || !patch) return patch;
  const fields = Object.keys(HELD_SETTINGS).filter((k) => Object.hasOwn(patch, k));
  if (!fields.length) return patch;
  const pending = { ...(session.pending ?? {}) };
  const rest = { ...patch };
  for (const field of fields) {
    if (heldValue(field, patch[field]) === heldValue(field, session[field])) delete pending[field];
    else pending[field] = patch[field];
    delete rest[field];
  }
  return { ...rest, pending: Object.keys(pending).length ? pending : null };
}

/** The settings as they will be once the held ticks are applied (D471). */
export function withPending(session) {
  const pending = session?.pending;
  if (!pending || typeof pending !== 'object') return session;
  const out = { ...session };
  for (const field of Object.keys(HELD_SETTINGS)) {
    if (Object.hasOwn(pending, field)) out[field] = pending[field];
  }
  return out;
}

/** The patch that puts the held ticks into effect, and clears them (D471). */
export function pendingPatch(session) {
  const pending = session?.pending;
  if (!pending || typeof pending !== 'object') return null;
  const patch = { pending: null };
  for (const field of Object.keys(HELD_SETTINGS)) {
    if (Object.hasOwn(pending, field)) patch[field] = pending[field];
  }
  return patch;
}

/**
 * When it was last chatted in: the newest line's own time (`at`, stamped when
 * the line is first written), not `updatedAt`, which a rename, a model change,
 * a compaction or an agent attached all move too (D371). A last line with no
 * `at` (written before lines were stamped) falls back to `updatedAt`; no lines
 * at all, to when it was made, so a new conversation is still the newest.
 */
export function chattedAt(session) {
  // A scheduled ping's or command's line (D394) is not chatting: it does not
  // bring a conversation up the list.
  const messages = (Array.isArray(session?.messages) ? session.messages : []).filter((m) => !m?.aside);
  if (messages.length === 0) return session?.createdAt ?? session?.updatedAt ?? 0;
  // Kept in time order (inTimeOrder), so the last line is the newest.
  const last = messages.at(-1)?.at;
  return Number.isFinite(last) ? last : (session.updatedAt ?? session.createdAt ?? 0);
}

/** How many lines are the chat: all but the ones a scheduled ping or command wrote aside (D394). */
export function chatCount(messages) {
  return (Array.isArray(messages) ? messages : []).filter((m) => !m?.aside).length;
}

function summarise(session) {
  const { messages, compactions, ...rest } = session;
  // Compactions go the same way the transcript does, and for the same reason:
  // each one carries a whole summary, so twenty sessions in a dropdown would
  // drag every summary they have ever produced along with them.
  // Lines of the chat only: a scheduled ping's or command's (D394) is not one.
  // A moved record's chat lines still count (D583): they are in the `.jsonl` now.
  return { ...rest, messageCount: chatCount(messages) + movedTotals(compactions).chat, compactionCount: compactions?.length ?? 0, chattedAt: chattedAt(session) };
}

export function createSessionStore({ home = aidaHome() } = {}) {
  const dir = join(home, DIR);
  const sessions = new Map();
  const writer = createWriter();
  /** Long-term memory (D399): `core` first, then the shared lines. */
  let longList = readLong(null);
  /** The number long-term's next line gets (D403): kept, so a removed line's is never given again. */
  let longNext = 2;

  const file = (id) => join(dir, `${id}.json`);

  /**
   * Give a conversation read from disk a timecode it can be compared by.
   *
   * One written before this existed has none, and the honest answer for it is
   * the file's own modified time — the moment that transcript was last
   * written. Whatever it ends up with, the clock is raised to it, so the next
   * write of any conversation is stamped above every stamp already on disk
   * even if this machine's clock has since been put back.
   */
  function adopt(session, path) {
    if (!isStamp(session.at) || !isStamp(session.metaAt)) {
      let mtime = Date.now();
      try { mtime = statSync(path).mtimeMs; } catch { /* gone between read and stat */ }
      const from = stampAt(mtime);
      if (!isStamp(session.at)) session.at = from;
      if (!isStamp(session.metaAt)) session.metaAt = from;
    }
    observeStamp(session.at);
    observeStamp(session.metaAt);
    // A tick saved under a shipped skill's old id keeps applying (D618).
    if (Array.isArray(session.skills)) session.skills = currentSkillIds(session.skills);
    if (Array.isArray(session.pending?.skills)) session.pending.skills = currentSkillIds(session.pending.skills);
    return session;
  }

  /**
   * Queue this conversation to be written.
   *
   * Two things changed here and both are deliberate. It no longer blocks the
   * event loop, which used to stall every open stream on the agent for the
   * length of a whole-transcript write; and the write is now atomic, so a
   * crash mid-save leaves the previous conversation rather than half of the
   * new one. `writer.js` carries the reasoning.
   *
   * The state is read **by id at write time**, not captured here: `reload()`
   * replaces the object in the map, and a queued write holding the old one
   * would put a stale conversation back on the disk after a re-read.
   */
  function persist(session) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { id } = session;
    return writer.write(file(id), () => JSON.stringify(sessions.get(id) ?? session, null, 2));
  }

  function persistMemory() {
    mkdirSync(home, { recursive: true });
    return writer.write(join(home, MEMORY_FILE), () => JSON.stringify({ version: 2, next: longNext, long: longList }, null, 2));
  }

  // Read at startup and again when a conversation is opened. A session that
  // will not parse is recorded and skipped rather than thrown — one bad file
  // must not stop the agent, and the same rule governs providers and skills.
  try {
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.json')) continue;
      try {
        const session = JSON.parse(readFileSync(join(dir, entry), 'utf8'));
        // A session written before compactions existed has no such field. Given
        // one here rather than at every reader, so `get` answers the same shape
        // for an old conversation as for a new one.
        if (isSessionId(session?.id)) {
          if (!Array.isArray(session.compactions)) session.compactions = [];
          adopt(session, join(dir, entry));
          sessions.set(session.id, session);
        }
      } catch (err) {
        log.warn('session_unreadable', { file: entry, message: err?.message });
      }
    }
  } catch { /* no directory yet is the ordinary first run */ }

  try {
    // Version 2's list, or the one text a file written before held (D399).
    const parsed = JSON.parse(readFileSync(join(home, MEMORY_FILE), 'utf8'));
    longList = readLong(parsed);
    longNext = nextNumber(longList.slice(1), parsed?.next);
  } catch { /* no memory yet */ }

  /** A change to one conversation's memory, written as a settings change: it moves `metaAt`, never `at`. */
  function touchMeta(session, metaBefore) {
    if (metaOf(session) !== metaBefore) session.metaAt = nextStamp();
    session.updatedAt = Date.now();
    persist(session);
  }

  /**
   * A conversation this API will answer for, or null.
   *
   * Hidden is *not addressable*, not merely absent from the list. Filtering
   * only `list()` would leave a hidden conversation reachable by id — and the
   * panel remembers the last one it had open, so the very next launch would
   * quietly reopen the thing that was just put away. One gate, read by every
   * accessor, is what makes "hidden" mean the same thing to all of them.
   */
  function visible(id) {
    const session = sessions.get(id);
    return session && session.hide !== true ? session : null;
  }

  return {
    /**
     * Last chatted in first: the session you want is almost always the one you
     * last talked in, not the one last renamed or rebound (D371).
     */
    list() {
      return [...sessions.values()]
        .filter((s) => s.hide !== true)
        .map(summarise)
        .sort((a, b) => b.chattedAt - a.chattedAt);
    },

    get(id) {
      return visible(id);
    },

    /**
     * Only opening a conversation refreshes it; turns and list stay cached.
     *
     * **Not while a write of it is pending.** A turn writes its question and
     * its reply in the background, and a reload that landed between a line
     * and its write read the older file back over it — and the queued write
     * then serialised that older copy, so the line was lost from memory and
     * disk at once. Measured live: a scheduled turn's reply, gone within
     * 200ms, because the panel opened the conversation on `turn_started`
     * (D288). While a write is queued or under way, memory is newer than the
     * file by definition, so it stands; a hand edit is read on the next open
     * after the write lands.
     */
    reload(id) {
      if (!isSessionId(id)) return null;
      if (writer.pending(file(id))) return visible(id);
      try {
        const session = JSON.parse(readFileSync(file(id), 'utf8'));
        if (!isSessionId(session?.id) || session.id !== id) throw new Error('session id does not match file');
        if (!Array.isArray(session.compactions)) session.compactions = [];
        adopt(session, file(id));
        sessions.set(id, session);
      } catch (err) {
        // A bad hand edit must not discard the last readable conversation.
        log.warn('session_unreadable', { file: id + '.json', message: err?.message });
      }
      return visible(id);
    },

    /**
     * Give a conversation the upstream ids it lacks (D283).
     *
     * One created before they existed has none, and gets them on its next turn
     * rather than in a rewrite of every file at startup. Made the same way as
     * at creation, so a conversation has the same ids whichever way it got
     * them. Neither timecode moves: the ids are neither a setting nor a line.
     */
    ensureKeys(id) {
      const session = visible(id);
      if (!session) return null;
      const keys = conversationKeys(session.id, session.createdAt);
      let changed = false;
      if (!isUuid(session.promptCacheKey, 7)) {
        session.promptCacheKey = keys.promptCacheKey;
        changed = true;
      }
      if (!isUuid(session.trajectoryId, 4)) {
        session.trajectoryId = keys.trajectoryId;
        changed = true;
      }
      if (changed) persist(session);
      return session;
    },

    /**
     * Renew (D500): a new `trajectoryId` or `promptCacheKey` for this
     * conversation, drawn at random, so the provider's next turn starts a
     * trajectory or a cache of its own. Like `ensureKeys`, neither timecode
     * moves: the id is neither a setting nor a line.
     */
    renewKey(id, field) {
      const session = visible(id);
      if (!session) return null;
      const fresh = freshKey(field);
      if (!fresh) return null;
      session[field] = fresh;
      persist(session);
      return session;
    },

    /**
     * Take an id the upstream made as this conversation's `trajectoryId`
     * (D514): Google's `agy` names its own conversations, and the one this
     * conversation is in is kept here. A UUIDv4 only, the shape `ensureKeys`
     * keeps; anything else is refused (null) rather than stored to be
     * replaced on the next turn. Neither timecode moves.
     */
    adoptTrajectory(id, value) {
      const session = visible(id);
      if (!session || !isUuid(value, 4)) return null;
      if (session.trajectoryId === value) return session;
      session.trajectoryId = value;
      persist(session);
      return session;
    },

    create({ title } = {}) {
      const id = newSessionId();
      const session = emptySession(id, Date.now());
      if (typeof title === 'string' && title.trim()) session.title = title.trim().slice(0, TITLE_LIMIT);
      sessions.set(id, session);
      persist(session);
      log.info('session_created', { id });
      return session;
    },

    /**
     * Apply a partial update.
     *
     * Field-by-field rather than a merge of whatever arrived, because this is
     * reachable over HTTP: a spread would let a caller invent fields, rewrite
     * `id`, or backdate `createdAt`. Unknown keys are ignored in silence — the
     * route validates shapes and this decides what is writable at all.
     */
    /**
     * Write one message, from the agent's own side of a turn (D234).
     *
     * The transcript used to be written only as a whole list, by whoever was
     * watching: every save was a panel PATCHing the entire conversation back.
     * A turn writing itself cannot work that way — it does not have the
     * conversation, it has one message, and it writes it again every second
     * while the reply arrives. A whole-list write from here would also race
     * every panel save in the ordinary way, with the loser silently dropping
     * whatever the other one knew.
     *
     * So this replaces the message with this id, or appends it. Everything
     * else in the conversation is left exactly as it is, which is what makes
     * it safe beside a panel that is still editing a line further up.
     *
     * Like `update`, the timecode moves only when something actually changed
     * ([D233](../../../SUMMARIZE.md#d233)) — the last write of a turn repeats
     * the previous one field for field if nothing arrived in between, and
     * announcing that would wake every device for nothing.
     */
    writeMessage(id, message) {
      const session = visible(id);
      if (!session || !message?.id || typeof message.role !== 'string') return null;
      const metaBefore = metaOf(session);
      const messages = Array.isArray(session.messages) ? session.messages : [];
      const index = messages.findIndex((m) => m?.id === message.id);
      const before = index === -1 ? null : messages[index];
      /*
       * **The agent's clock, once, and then never again.**
       *
       * A question used to arrive carrying the *panel's* time and a reply was
       * stamped with the *agent's*. Measured on real conversations, six
       * replies were recorded between 69 and 577 milliseconds before the
       * question they answered — two clocks, neither wrong, disagreeing. Any
       * sort over that puts the answer first, so the two had to become one
       * clock before order could mean anything ([D242](../../../SUMMARIZE.md#d242)).
       *
       * It is the writing-down that is timed, so a reply is stamped when its
       * first words reach the file — about a second into the turn, and always
       * after the question, which was written before the model was asked.
       * Held still on every later write of the same line, so a reply does not
       * appear to move every second while it is being written.
       *
       * A line already stored without a time keeps having none, rather than
       * being stamped now and jumping to the end of a conversation it was
       * part of months ago.
       */
      const line = { ...message };
      // The update AIDA put in front of this line (D462) is the agent's, and a
      // question written again (a retry) keeps the one it was first sent with.
      if (typeof before?.update === 'string' && line.update === undefined) line.update = before.update;
      // And a reply keeps its rounds as sent (D463) through a later write without them.
      if (Array.isArray(before?.sent) && line.sent === undefined && line.role === before.role) line.sent = before.sent;
      // And what reached it while it ran (D478).
      if (Array.isArray(before?.arrived) && line.arrived === undefined && line.role === before.role) line.arrived = before.arrived;
      // And an agent's task as it was sent (D536), while its words are the same.
      if (typeof before?.wire === 'string' && line.wire === undefined && line.role === before.role && line.content === before.content) line.wire = before.wire;
      if (!before) line.at = Date.now();
      else if (Object.hasOwn(before, 'at')) line.at = before.at;
      else delete line.at;
      if (before && JSON.stringify(before) === JSON.stringify(line)) return session;

      if (index === -1) messages.push(line);
      else messages[index] = line;
      // Trimmed from the front on the same rule as a whole-list write: the
      // recent end is the part still in play.
      session.messages = inTimeOrder(messages);
      // A conversation names itself from its first line, once. Same rule as
      // `update`, because the agent writing the question is now the ordinary
      // road to a conversation's first line.
      if (session.title === 'New session') {
        const title = titleFrom(session.messages);
        if (title) session.title = title;
      }
      session.at = nextStamp();
      if (metaOf(session) !== metaBefore) session.metaAt = nextStamp();
      session.updatedAt = Date.now();
      persist(session);
      return session;
    },

    update(id, patch = {}) {
      const session = visible(id);
      if (!session) return null;
      // Read before anything is assigned, so the settings' timecode moves on
      // a change rather than on a save: a panel sends the model it is already
      // on with every rename, and a stamp per save would have every device
      // re-applying settings nobody touched.
      const metaBefore = metaOf(session);

      if (typeof patch.title === 'string') session.title = patch.title.trim().slice(0, TITLE_LIMIT) || 'New session';
      if (patch.instruction === null || typeof patch.instruction === 'string') session.instruction = patch.instruction;
      if (patch.skills === null || Array.isArray(patch.skills)) session.skills = currentSkillIds(patch.skills);
      if (patch.tools === null || Array.isArray(patch.tools)) session.tools = patch.tools;
      if (patch.agents === null || Array.isArray(patch.agents)) {
        session.agents = patch.agents === null
          ? null
          : patch.agents.map(agentRow);
      }
      // Null is a value here — it is how a conversation goes back to unbound —
      // so the three are written whenever they are *present*, not when they
      // are truthy.
      for (const field of ['provider', 'model', 'effort']) {
        if (patch[field] === null || typeof patch[field] === 'string') session[field] = patch[field];
      }
      if (typeof patch.shortMemory === 'string') session.shortMemory = patch.shortMemory;
      if (typeof patch.useLongMemory === 'boolean') session.useLongMemory = patch.useLongMemory;
      // Checked by the route: ids, and never `core`, which is always sent (D399).
      if (Array.isArray(patch.longOff)) session.longOff = [...new Set(patch.longOff.filter((id) => typeof id === 'string' && id !== CORE_ID))];
      if (typeof patch.autoMemory === 'boolean') session.autoMemory = patch.autoMemory;
      if (typeof patch.autoBoard === 'boolean') session.autoBoard = patch.autoBoard;
      if (typeof patch.autoSkills === 'boolean') session.autoSkills = patch.autoSkills;
      if (typeof patch.fast === 'boolean') session.fast = patch.fast;
      if (typeof patch.autoAgents === 'boolean') session.autoAgents = patch.autoAgents;
      if (typeof patch.autoTasks === 'boolean') session.autoTasks = patch.autoTasks;
      // The ticks held until Apply (D471), set by `holdSettings`; null clears them.
      if (patch.pending === null) delete session.pending;
      else if (patch.pending && typeof patch.pending === 'object' && !Array.isArray(patch.pending)) {
        const pending = { ...patch.pending };
        if (Array.isArray(pending.agents)) pending.agents = pending.agents.map(agentRow);
        if (Array.isArray(pending.skills)) pending.skills = currentSkillIds(pending.skills);
        session.pending = pending;
      }
      // Checked by the route; null puts each back to its default (D385).
      if (patch.imageModel === null || patch.imageModel === 'off') session.imageModel = patch.imageModel;
      else if (isModelRef(patch.imageModel)) session.imageModel = { provider: patch.imageModel.provider, model: patch.imageModel.model };
      // Its effort (D656): another image model starts it over, unless sent with it.
      if (patch.imageEffort === null || (typeof patch.imageEffort === 'string' && patch.imageEffort)) session.imageEffort = patch.imageEffort;
      else if (patch.imageModel !== undefined) session.imageEffort = null;
      if (patch.fallback === null) session.fallback = null;
      else if (isModelRef(patch.fallback)) session.fallback = { provider: patch.fallback.provider, model: patch.fallback.model };
      // Its rung (D602): another fallback model starts it over, unless sent with it.
      if (patch.fallbackEffort === null || (typeof patch.fallbackEffort === 'string' && patch.fallbackEffort)) session.fallbackEffort = patch.fallbackEffort;
      else if (patch.fallback !== undefined) session.fallbackEffort = null;
      if (patch.compactModel === null) session.compactModel = null;
      else if (isModelRef(patch.compactModel)) session.compactModel = { provider: patch.compactModel.provider, model: patch.compactModel.model };
      // Its rung (D596): another Compact model starts it over, unless sent with it.
      if (patch.compactEffort === null || (typeof patch.compactEffort === 'string' && patch.compactEffort)) session.compactEffort = patch.compactEffort;
      else if (patch.compactModel !== undefined) session.compactEffort = null;
      if (patch.ttsModel === null) session.ttsModel = null;
      else if (isModelRef(patch.ttsModel)) session.ttsModel = { provider: patch.ttsModel.provider, model: patch.ttsModel.model };
      // An hour is the default (D604): `'1h'` and `null` are the same choice,
      // kept as `null`; five minutes is kept as `'5m'`. A `'1h'` stored
      // before reads as the default it now is.
      if (patch.cacheTtl === null || patch.cacheTtl === '1h') session.cacheTtl = null;
      if (patch.cacheTtl === '5m') session.cacheTtl = '5m';
      /*
       * The transcript's timecode (D216, D233), which moves on **changes and
       * not on writes**.
       *
       * It used to move on any save carrying a `messages` array, whether or
       * not the array differed from the one already stored — and a panel
       * saves the whole transcript for reasons that often change nothing in
       * it. Every one of those looked, to every other device, exactly like
       * "somebody else has said something": the timecode had moved, so the
       * conversation was re-opened and the whole transcript redrawn. The
       * screen visibly reloaded a few seconds after nothing had happened, and
       * with a socket it would reload the instant nothing had happened.
       *
       * So the comparison is made before anything is assigned. A rename or a
       * model pick still does not count, for the original reason: settings do
       * not overwrite each other the way a transcript does — they carry
       * `metaAt`, a timecode of their own, set by the route that knows
       * whether any of them actually changed.
       */
      // Sorted before the comparison, not after: a save that only puts two
      // lines back in the order they were said *is* a change to the
      // transcript, and the other devices are owed the news.
      // A line's update (D462) is the agent's to write: a panel that saves the
      // line without it, not having heard of it yet, does not take it away.
      // Likewise a reply's rounds as sent (D463), and an agent's task as it
      // was sent (D536): the stored one alone, and only while the line's words
      // are the ones it was sent for, so an edited line goes as it now reads.
      const agentOwn = new Map((Array.isArray(session.messages) ? session.messages : [])
        .filter((m) => typeof m?.update === 'string' || Array.isArray(m?.sent) || Array.isArray(m?.arrived) || typeof m?.wire === 'string')
        .map((m) => [m.id, m]));
      const keepOwn = (given) => {
        if (!given || typeof given !== 'object') return given;
        const { wire: _offered, ...m } = given;
        const stored = agentOwn.get(m.id);
        if (!stored) return m;
        return {
          ...m,
          ...(m.update === undefined && typeof stored.update === 'string' ? { update: stored.update } : {}),
          ...(m.sent === undefined && Array.isArray(stored.sent) && m.role === stored.role ? { sent: stored.sent } : {}),
          ...(m.arrived === undefined && Array.isArray(stored.arrived) && m.role === stored.role ? { arrived: stored.arrived } : {}),
          ...(typeof stored.wire === 'string' && m.role === stored.role && m.content === stored.content ? { wire: stored.wire } : {}),
        };
      };
      /*
       * A save can't bring moved messages back (D583). A panel open before a
       * move still holds them and saves the whole list: the lines a moved
       * record covers are dropped, and every record keeps its `moved` mark
       * whatever the save sends — a moved record the save left out entirely
       * is kept too, at the front where the oldest are.
       */
      const storedGroups = Array.isArray(session.compactions) ? session.compactions : [];
      const goneIds = movedIds(storedGroups);
      const nextMessages = Array.isArray(patch.messages)
        ? inTimeOrder(patch.messages.filter((m) => !goneIds.has(m?.id)).map(keepOwn))
        : null;
      // The cached head (D462), the agent's alone; the route never passes one.
      if (patch.head === null || (patch.head && typeof patch.head === 'object' && !Array.isArray(patch.head))) session.head = patch.head;
      // When the waiting changes were last put into effect from Overview, and
      // the last compaction record then (D469): the agent's alone, like the head.
      if (patch.applied && typeof patch.applied === 'object' && !Array.isArray(patch.applied)) session.applied = patch.applied;
      const marks = new Map(storedGroups.filter((g) => g?.moved).map((g) => [g.id, g]));
      const nextCompactions = Array.isArray(patch.compactions)
        ? (() => {
          const given = new Set(patch.compactions.map((g) => g?.id));
          const kept = [...marks.values()].filter((g) => !given.has(g.id));
          const marked = patch.compactions.map((g) => (marks.has(g?.id) ? { ...g, moved: marks.get(g.id).moved } : g));
          return kept.length || marked.some((g, i) => g !== patch.compactions[i]) ? [...kept, ...marked] : patch.compactions;
        })()
        : null;
      const moved = (nextMessages !== null && !sameLines(session.messages, nextMessages))
        || (nextCompactions !== null && !sameLines(session.compactions, nextCompactions));
      /*
       * What compactions that saved no record spent (D620), the agent's
       * alone: a transcript change for the devices, which redraw the total.
       */
      const spentFailed = patch.compactSpend && typeof patch.compactSpend === 'object' && !Array.isArray(patch.compactSpend);
      if (spentFailed) session.compactSpend = patch.compactSpend;
      if (moved || spentFailed) {
        session.at = nextStamp();
      }
      if (nextCompactions !== null) {
        session.compactions = nextCompactions;
      }
      if (nextMessages !== null) {
        // Trimmed from the front: the recent end of a conversation is the part
        // still in play, and the front is the part a compaction has already
        // summarised.
        //
        // A compact group whose `covers` names a line trimmed away here is
        // **still valid** — its summary is what remains of that line, which is
        // the whole point of recording the group. So `covers` is a record of
        // what was summarised, not a set of live references, and nothing here
        // tries to keep the two in step.
        session.messages = nextMessages;
        // A conversation names itself from its first line, once, so a title
        // someone typed is never overwritten by a later edit of the history.
        if (session.title === 'New session') {
          const title = titleFrom(session.messages);
          if (title) session.title = title;
        }
      }

      // After the transcript, because a conversation that names itself from
      // its first line renames itself in there.
      if (metaOf(session) !== metaBefore) session.metaAt = nextStamp();
      session.updatedAt = Date.now();
      persist(session);
      return session;
    },

    /**
     * Move the older compactions' messages to the `.jsonl` (D583).
     *
     * Past `MOVE_OVER` transcript compactions, every one but the newest
     * `MOVE_KEEP` not moved yet has the messages its `covers` names that are
     * still here appended to `.aida/conversation/<id>.jsonl`, flushed; only
     * then is the `.json` saved without them, each record marked
     * `moved: { to, at, count, chat, spend }`. Before the first move the
     * `.json` is copied to `sessions/backup-<date>/`. A hidden conversation
     * is not checked. Answers `{ records, lines, at }`, or null when nothing
     * moved. The caller holds the compaction lock and announces.
     */
    async moveCompacted(id, { now = Date.now() } = {}) {
      const session = visible(id);
      if (!session) return null;
      const groups = Array.isArray(session.compactions) ? session.compactions : [];
      const transcript = groups.filter(isTranscriptGroup);
      if (transcript.length <= MOVE_OVER) return null;
      const due = transcript.slice(0, transcript.length - MOVE_KEEP).filter((g) => !g.moved);
      if (!due.length) return null;
      // What is on the disk is what is copied: a write still queued lands first.
      await writer.flush(file(id));
      const fresh = visible(id);
      if (!fresh) return null;
      if (!readMoved(home, id).length) {
        try { backupOnce(home, DIR, id, new Date(now)); } catch (err) {
          log.warn('session_backup_failed', { id, message: err?.message });
          return null;
        }
      }
      const already = new Set(readMoved(home, id).map((m) => m.id));
      const dueIds = new Set(due.map((g) => g.id));
      const list = Array.isArray(fresh.messages) ? fresh.messages : [];
      const covering = new Map();
      for (const g of (fresh.compactions ?? []).filter((x) => dueIds.has(x.id))) {
        for (const mid of g.covers ?? []) covering.set(mid, g.id);
      }
      const going = list.filter((m) => covering.has(m?.id));
      appendMoved(home, id, going.filter((m) => !already.has(m.id)));
      const byGroup = new Map();
      for (const m of going) {
        const gid = covering.get(m.id);
        if (!byGroup.has(gid)) byGroup.set(gid, []);
        byGroup.get(gid).push(m);
      }
      fresh.compactions = (fresh.compactions ?? []).map((g) => {
        if (!dueIds.has(g.id)) return g;
        const lines = byGroup.get(g.id) ?? [];
        return {
          ...g,
          moved: { to: 'jsonl', at: now, count: lines.length, chat: chatCount(lines), spend: spendOfLines(lines) },
        };
      });
      const goneSet = new Set(going.map((m) => m.id));
      fresh.messages = list.filter((m) => !goneSet.has(m?.id));
      fresh.at = nextStamp();
      fresh.updatedAt = Date.now();
      persist(fresh);
      await writer.flush(file(id));
      log.info('session_moved', { id, records: due.length, lines: going.length });
      return { records: due.length, lines: going.length, at: fresh.at };
    },

    /** The messages a moved record covers, read from the `.jsonl` in order (D583); null for no such record. */
    movedLines(id, groupId) {
      const session = visible(id);
      const group = session?.compactions?.find((g) => g?.id === groupId);
      if (!group?.moved) return null;
      const covers = new Set(group.covers ?? []);
      return readMoved(home, id).filter((m) => covers.has(m.id));
    },

    /** Every message in the `.jsonl` (D583), for the readers that look through all of a conversation's lines. */
    allMovedLines(id) {
      return visible(id) ? readMoved(home, id) : [];
    },

    /** A branch takes a copy of its source's `.jsonl` (D583). */
    copyMovedFrom(from, to) {
      if (!isSessionId(from) || !isSessionId(to)) return false;
      try { return copyMoved(home, from, to); } catch (err) {
        log.warn('session_moved_copy_failed', { from, to, message: err?.message });
        return false;
      }
    },

    /**
     * Put a conversation away. The button says Delete; nothing is destroyed.
     *
     * It used to drop the Map entry and `rmSync` the file, which made this the
     * one control in the panel that could lose work with no undo, no copy and
     * no trace — sitting two buttons from New. Now the record is marked and
     * kept: everything said, every compaction, the instruction and the memory
     * all stay in `.aida/sessions/<id>.json`.
     *
     * **The wording deliberately does not follow the behaviour.** "Delete" is
     * what the control is for and what a person means when they reach for it,
     * and softening it to "Hide" would invite the casual click the confirmation
     * exists to prevent. So the promise made to the user is the strong one and
     * the thing done underneath is the safe one — which is only a lie in the
     * direction that cannot hurt them.
     *
     * The way back is to open the file and clear `hide`, and it takes an agent
     * restart to be seen, because sessions are read from disk once at startup.
     * That is the whole recovery path by choice: no list of hidden
     * conversations to draw and no second delete to write, which is what would
     * be needed the moment there were a button for it.
     */
    hide(id) {
      const session = sessions.get(id);
      if (!session || session.hide === true) return false;
      session.hide = true;
      session.updatedAt = Date.now();
      persist(session);
      log.info('session_hidden', { id });
      return true;
    },

    /** Long-term memory's first line, `core` — what the single long-term text was before D399. */
    get longMemory() {
      return longList[0].text;
    },

    /** Set `core`'s text (`PUT /memory`, kept from before D399). */
    setLongMemory(text) {
      longList[0] = { ...longList[0], text: String(text ?? ''), at: Date.now() };
      persistMemory();
      return longList[0].text;
    },

    /** The shared long-term list, `core` first (D399). Copies: change it through the calls below. */
    longList() {
      return longList.map((f) => ({ ...f }));
    },

    /**
     * Add a long-term line. `{ fragment }`, or `{ error, code }` with code
     * `invalid`. It is on in every chat that has not ticked it off. No cap on
     * how many (D402), nor on how long (D488).
     */
    addLong({ text, by = 'you', from = null } = {}) {
      const checked = fragmentText(text);
      if (checked.error) return { error: checked.error, code: 'invalid' };
      const n = nextNumber(longList.slice(1), longNext);
      longNext = n + 1;
      const fragment = { id: newFragmentId(), n, text: checked.text, at: Date.now(), by: by === 'model' ? 'model' : 'you', ...(from ? { from } : {}) };
      longList.push(fragment);
      persistMemory();
      return { fragment: { ...fragment } };
    },

    /**
     * Change a long-term line's text. `core` may be changed here, by the
     * person; the model's tool refuses it before it gets this far. Codes:
     * `missing`, `invalid`.
     *
     * `by: 'you'` is the person's save (D579): the line is theirs from then
     * on, its words changed or not. The model's edit leaves who it is by.
     */
    updateLong(id, { text, by = null } = {}) {
      const at = longList.findIndex((f) => f.id === id);
      if (at < 0) return { error: `No long-term memory line ${id}.`, code: 'missing' };
      const checked = id === CORE_ID && typeof text === 'string' && !text.trim() ? { text: '' } : fragmentText(text);
      if (checked.error) return { error: checked.error, code: 'invalid' };
      longList[at] = { ...longList[at], text: checked.text, at: Date.now(), ...(by === 'you' ? { by: 'you' } : {}) };
      persistMemory();
      return { fragment: { ...longList[at] } };
    },

    /** Remove a long-term line, never `core`. Codes: `missing`, `first_line`. */
    removeLong(id) {
      if (id === CORE_ID) return { error: 'The first line of long-term memory cannot be removed.', code: 'first_line' };
      const at = longList.findIndex((f) => f.id === id);
      if (at < 0) return { error: `No long-term memory line ${id}.`, code: 'missing' };
      const [gone] = longList.splice(at, 1);
      persistMemory();
      // Taken off every chat's ticks too, so no list keeps a name for nothing.
      for (const session of sessions.values()) {
        if (Array.isArray(session.longOff) && session.longOff.includes(id)) {
          const metaBefore = metaOf(session);
          session.longOff = session.longOff.filter((x) => x !== id);
          touchMeta(session, metaBefore);
        }
      }
      return { fragment: gone };
    },

    /** Both lists as one chat sees them, with each line's tick; null for no such chat. */
    memoryLists(id) {
      const session = visible(id);
      return session ? memoryLists(session, longList) : null;
    },

    /**
     * Add a short-term line to a chat, ticked on. Codes: `missing`, `invalid`.
     * No cap on how many (D402); each at most `SHORT_LINE_MAX` (D488).
     */
    addShort(id, { text, by = 'you', on = true } = {}) {
      const session = visible(id);
      if (!session) return { error: `No conversation ${id}.`, code: 'missing' };
      const checked = fragmentText(text, SHORT_LINE_MAX);
      if (checked.error) return { error: checked.error, code: 'invalid' };
      const list = readShort(session);
      const metaBefore = metaOf(session);
      const n = nextNumber(list, session.shortNext);
      // Kept beside the lines (D403): removing the newest does not free its number.
      session.shortNext = n + 1;
      const fragment = { id: newFragmentId(), n, text: checked.text, at: Date.now(), by: by === 'model' ? 'model' : 'you', on: on !== false };
      session.shortFragments = [...list, fragment];
      touchMeta(session, metaBefore);
      return { fragment: { ...fragment } };
    },

    /**
     * Change a short-term line: its text, its tick, or both. `summary` takes
     * text only — it is always sent, and has no length limit (D488); the
     * route refuses the person's edit of it, so Compact and Refine are what
     * write it. Codes: `missing`, `invalid`, `first_line`.
     *
     * `by: 'you'` is the person's save (D568, D579): the line is theirs from
     * then on, its words changed or not, so a compaction leaves it alone. A
     * tick is not a save. Ticked on, a line is no longer folded into the
     * summary.
     */
    updateShort(id, fid, { text, on, by = null } = {}) {
      const session = visible(id);
      if (!session) return { error: `No conversation ${id}.`, code: 'missing' };
      if (text === undefined && on === undefined) return { error: 'Nothing to change.', code: 'invalid' };
      if (on !== undefined && typeof on !== 'boolean') return { error: '`on` must be true or false.', code: 'invalid' };
      const metaBefore = metaOf(session);
      if (fid === SUMMARY_ID) {
        if (on === false) return { error: 'The first line of short-term memory is always sent.', code: 'first_line' };
        if (text !== undefined) {
          if (typeof text !== 'string') return { error: 'The text must be text.', code: 'invalid' };
          session.shortMemory = text;
        }
        touchMeta(session, metaBefore);
        return { fragment: { id: SUMMARY_ID, text: session.shortMemory, first: true, on: true } };
      }
      const list = readShort(session);
      const at = list.findIndex((f) => f.id === fid);
      if (at < 0) return { error: `No short-term memory line ${fid} in this conversation.`, code: 'missing' };
      const next = { ...list[at] };
      if (text !== undefined) {
        const checked = fragmentText(text, SHORT_LINE_MAX);
        if (checked.error) return { error: checked.error, code: 'invalid' };
        if (by === 'you') next.by = 'you';
        next.text = checked.text;
        next.at = Date.now();
      }
      if (on !== undefined) next.on = on;
      if (on === true) delete next.folded;
      list[at] = next;
      session.shortFragments = list;
      touchMeta(session, metaBefore);
      return { fragment: { ...next } };
    },

    /**
     * Tick off the lines a compaction folded into the summary (D568), each
     * marked `folded: at`, never removed. Only a line still as it was given:
     * the same words, on, the model's (never one the person saved) — one changed
     * while the summary was written is left on. Answers how many.
     */
    foldShort(id, lines, at = Date.now()) {
      const session = visible(id);
      if (!session || !Array.isArray(lines) || !lines.length) return 0;
      const list = readShort(session);
      const metaBefore = metaOf(session);
      let folded = 0;
      for (const { id: fid, text } of lines) {
        const i = list.findIndex((f) => f.id === fid);
        const f = list[i];
        if (!f || f.text !== text || f.on === false || f.by !== 'model') continue;
        list[i] = { ...f, on: false, folded: at };
        folded += 1;
      }
      if (!folded) return 0;
      session.shortFragments = list;
      touchMeta(session, metaBefore);
      return folded;
    },

    /** Remove a short-term line, never `summary`. Codes: `missing`, `first_line`. */
    removeShort(id, fid) {
      const session = visible(id);
      if (!session) return { error: `No conversation ${id}.`, code: 'missing' };
      if (fid === SUMMARY_ID) return { error: 'The first line of short-term memory cannot be removed; Compact writes it.', code: 'first_line' };
      const list = readShort(session);
      const at = list.findIndex((f) => f.id === fid);
      if (at < 0) return { error: `No short-term memory line ${fid} in this conversation.`, code: 'missing' };
      const metaBefore = metaOf(session);
      const [gone] = list.splice(at, 1);
      session.shortFragments = list;
      touchMeta(session, metaBefore);
      return { fragment: gone };
    },

    /**
     * Make a chat's short-term line long-term (Manage, D399): added to the
     * shared list, on everywhere, and taken off the chat. The summary is
     * copied instead (D400): it stays the chat's first line. Codes: `missing`,
     * `invalid` (an empty or over-long summary).
     */
    shortToLong(id, fid) {
      const session = visible(id);
      if (!session) return { error: `No conversation ${id}.`, code: 'missing' };
      if (fid === SUMMARY_ID) {
        if (!String(session.shortMemory ?? '').trim()) return { error: 'The summary is empty; Compact writes it.', code: 'invalid' };
        return this.addLong({ text: session.shortMemory, by: 'you', from: id });
      }
      const fragment = readShort(session).find((f) => f.id === fid);
      if (!fragment) return { error: `No short-term memory line ${fid} in this conversation.`, code: 'missing' };
      const added = this.addLong({ text: fragment.text, by: fragment.by, from: id });
      if (added.error) return added;
      this.removeShort(id, fid);
      return added;
    },

    /** Put long-term's lines after `core` in this order (D400): every one named once. Codes: `invalid`, `stale`. */
    reorderLong(ids) {
      const result = reordered(longList.slice(1), ids);
      if (result.error) return result;
      longList = [longList[0], ...result.order];
      persistMemory();
      return { ids: result.order.map((f) => f.id) };
    },

    /** Put a chat's short-term lines after the summary in this order (D400). Codes: `missing`, `invalid`, `stale`. */
    reorderShort(id, ids) {
      const session = visible(id);
      if (!session) return { error: `No conversation ${id}.`, code: 'missing' };
      const result = reordered(readShort(session), ids);
      if (result.error) return result;
      const metaBefore = metaOf(session);
      session.shortFragments = result.order;
      touchMeta(session, metaBefore);
      return { ids: result.order.map((f) => f.id) };
    },

    /**
     * Every conversation's short-term lists, for Manage (D399): the visible
     * ones that hold anything, their summary first.
     */
    allShort() {
      return [...sessions.values()]
        .filter((s) => s.hide !== true)
        .map((s) => ({ id: s.id, title: s.title, chattedAt: chattedAt(s), short: memoryLists(s, longList).short }))
        .filter((s) => s.short.some((f) => f.text.trim()));
    },

    /** How many chats leave each long-term line out, for Manage. */
    longOffCounts() {
      const counts = new Map();
      for (const s of sessions.values()) {
        if (s.hide === true) continue;
        for (const fid of longOffOf(s, longList)) counts.set(fid, (counts.get(fid) ?? 0) + 1);
      }
      return counts;
    },

    /**
     * The memory that applies to one session, in the order it reaches a model.
     *
     * Long-term first because it is the standing context, short-term second
     * because it is what just happened. Each is its first line, always, then
     * the lines this chat has ticked on (D399).
     */
    memoryFor(id) {
      const session = visible(id);
      if (!session) return { long: '', short: '' };
      return memoryText(session, longList);
    },

    /**
     * Resolves when this conversation's pending write has landed.
     *
     * `PATCH /sessions/:id` awaits it before answering, so a 200 still means
     * "on the disk" — which it meant for free while the write was synchronous.
     * What moved off the response is the *stall*, not the guarantee.
     */
    flush(id) {
      return writer.flush(file(id));
    },

    /** The shared memory file's own pending write. */
    flushMemory() {
      return writer.flush(join(home, MEMORY_FILE));
    },

    /** Every outstanding write, for shutdown. */
    flushAll() {
      return writer.flushAll();
    },

    get size() {
      return sessions.size;
    },
  };
}
