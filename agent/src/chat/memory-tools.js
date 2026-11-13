import { CORE_ID, SUMMARY_ID, MODEL_FRAGMENT_MAX } from '../sessions/memory.js';

/**
 * Memory the model keeps itself (D399): `list_memory`, `add_memory`,
 * `update_memory` and `remove_memory`.
 *
 * Two lists. **Short-term** is this conversation's own; **long-term** is
 * shared by every conversation. A new line is short-term unless the user says
 * it is for every chat. Each list's first line is read-only here: Compact
 * writes short-term's (the summary), the person writes long-term's.
 *
 * Offered while the Memory tab's tick is on (`session.autoMemory`, on unless
 * turned off), never to a conversation running as another's agent — the
 * house-tool rules (house-tools.js). A change reaches the system prompt from
 * the next message, not mid-turn: the prompt this turn was sent with stands.
 */

export const LIST_MEMORY_TOOL = 'list_memory';
export const ADD_MEMORY_TOOL = 'add_memory';
export const UPDATE_MEMORY_TOOL = 'update_memory';
export const REMOVE_MEMORY_TOOL = 'remove_memory';
export const MEMORY_TOOLS = [LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL];

/** How many lines one turn may add (D401: 1,000, was 10), as many as a list holds. */
export const MEMORY_ADDS_PER_TURN = 1_000;

/** Whether this chat's model may keep memory: on unless the Memory tab turned it off. */
export const memoryOffered = (session) => Boolean(session) && session.autoMemory !== false;

/** The lines the model may change or remove: every line but each list's first. */
function changeable(ctx, session) {
  const lists = ctx.sessions.memoryLists?.(session.id);
  if (!lists) return [];
  return [...lists.long, ...lists.short].filter((f) => !f.first).map((f) => f.id);
}

const SCOPE_WORDS = 'Short-term (the default) is this conversation only. Long-term is shared by every conversation: use it only '
  + 'when the user says the memory is for all chats, every conversation, always or globally.';

/** The tools, in a fixed order; change and remove only once there is a line to. */
export function memoryTools(ctx, session) {
  if (!memoryOffered(session) || typeof ctx.sessions?.memoryLists !== 'function') return [];
  const ids = changeable(ctx, session);
  const out = [
    {
      name: LIST_MEMORY_TOOL,
      description:
        'Read your memory in full: the long-term lines shared by every conversation, and this conversation\'s '
        + 'short-term lines, each with its id and whether it is ticked on (sent to you with every message). '
        + 'The first line of each is fixed: the user writes long-term\'s, and short-term\'s is the summary Compact writes.',
      input_schema: { type: 'object', properties: {} },
    },
    {
      name: ADD_MEMORY_TOOL,
      description:
        'Remember something: a fact, a preference, a decision, something to keep doing. Add it when the user asks '
        + `you to remember, or when it will matter later. One short line per thing. ${SCOPE_WORDS} `
        + 'It is sent with every message from the next one on.',
      input_schema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: `What to remember, at most ${MODEL_FRAGMENT_MAX} characters.` },
          scope: { type: 'string', enum: ['short', 'long'], description: 'short (this conversation, the default) or long (every conversation).' },
        },
        required: ['text'],
      },
    },
  ];
  if (ids.length) {
    out.push({
      name: UPDATE_MEMORY_TOOL,
      description: 'Rewrite one memory line, by its id (list_memory has them). The first line of each list cannot be changed.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', enum: ids, description: 'The line to rewrite.' },
          text: { type: 'string', description: 'Its new text.' },
        },
        required: ['id', 'text'],
      },
    }, {
      name: REMOVE_MEMORY_TOOL,
      description: 'Forget one memory line, by its id: when it is wrong, done with, or the user asks. The first line of each list cannot be removed.',
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string', enum: ids, description: 'The line to remove.' } },
        required: ['id'],
      },
    });
  }
  return out;
}

const oneLine = (text, max = 60) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A line as the model reads it back. */
const said = (f) => ({ id: f.id, text: f.text, ...(f.first ? { first: true } : {}), on: f.on !== false, by: f.by });

/**
 * One turn's runner for the memory tools, on the house tools' `call`.
 * Returns `{ run(name, input) }`, null for a name that is not one of these.
 */
export function createMemoryCalls(ctx, { sessionId, call, refresh = () => {} }) {
  let added = 0;
  const changed = () => {
    ctx.live?.announceActivity?.(sessionId, 'memory');
    refresh();
  };
  /** Asked again at the call: the tick may have been turned off since the turn began. */
  const isOff = () => !memoryOffered(ctx.sessions.get(sessionId));
  const refuseOff = (done, what) => done({ status: 'refused', detail: 'Memory is switched off for this conversation in its Memory tab.' }, `Not ${what}`);
  /** Which list a line is in, and whether it is a first line. */
  const find = (id) => {
    const lists = ctx.sessions.memoryLists(sessionId);
    const long = lists?.long.find((f) => f.id === id);
    if (long) return { scope: 'long', fragment: long };
    const short = lists?.short.find((f) => f.id === id);
    return short ? { scope: 'short', fragment: short } : null;
  };
  const flushed = (scope) => (scope === 'long' ? ctx.sessions.flushMemory?.() : ctx.sessions.flush?.(sessionId));

  function list(input) {
    return call(LIST_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'listed');
      const lists = ctx.sessions.memoryLists(sessionId);
      return done({ status: 'listed', long: lists.long.map(said), short: lists.short.map(said) },
        `Listed memory · ${lists.long.length} long-term, ${lists.short.length} short-term`);
    });
  }

  function add(input) {
    return call(ADD_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'remembered');
      const scope = input?.scope === undefined || input?.scope === null ? 'short' : input.scope;
      if (scope !== 'short' && scope !== 'long') return done({ status: 'refused', detail: '`scope` must be "short" or "long".' }, 'Not remembered');
      if (added >= MEMORY_ADDS_PER_TURN) {
        return done({ status: 'refused', detail: `At most ${MEMORY_ADDS_PER_TURN} memory lines in one turn.` }, 'Not remembered');
      }
      const result = scope === 'long'
        ? ctx.sessions.addLong({ text: input?.text, by: 'model', from: sessionId, max: MODEL_FRAGMENT_MAX })
        : ctx.sessions.addShort(sessionId, { text: input?.text, by: 'model', max: MODEL_FRAGMENT_MAX });
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not remembered');
      added += 1;
      await flushed(scope);
      changed();
      return done({
        status: 'added',
        id: result.fragment.id,
        scope,
        detail: `${scope === 'long' ? 'Long-term: sent to every conversation' : 'Short-term: sent in this conversation'}, from the next message on.`,
      }, `Remembered ${scope === 'long' ? 'for every chat' : 'in this chat'} · ${oneLine(result.fragment.text)}`);
    });
  }

  function update(input) {
    return call(UPDATE_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'changed');
      const id = typeof input?.id === 'string' ? input.id.trim() : '';
      if (id === CORE_ID || id === SUMMARY_ID) {
        return done({ status: 'refused', detail: 'The first line of each memory list is not yours to change.' }, 'Not changed');
      }
      const found = find(id);
      if (!found) return done({ status: 'missing', detail: `No memory line ${id || '(none given)'}.` }, 'Not changed');
      const result = found.scope === 'long'
        ? ctx.sessions.updateLong(id, { text: input?.text, max: MODEL_FRAGMENT_MAX })
        : ctx.sessions.updateShort(sessionId, id, { text: input?.text, max: MODEL_FRAGMENT_MAX });
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not changed');
      await flushed(found.scope);
      changed();
      return done({ status: 'updated', id, scope: found.scope }, `Changed a ${found.scope}-term memory · ${oneLine(result.fragment.text)}`);
    });
  }

  function remove(input) {
    return call(REMOVE_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'removed');
      const id = typeof input?.id === 'string' ? input.id.trim() : '';
      if (id === CORE_ID || id === SUMMARY_ID) {
        return done({ status: 'refused', detail: 'The first line of each memory list cannot be removed.' }, 'Not removed');
      }
      const found = find(id);
      if (!found) return done({ status: 'missing', detail: `No memory line ${id || '(none given)'}.` }, 'Not removed');
      const result = found.scope === 'long' ? ctx.sessions.removeLong(id) : ctx.sessions.removeShort(sessionId, id);
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not removed');
      await flushed(found.scope);
      changed();
      return done({ status: 'removed', id, scope: found.scope }, `Forgot a ${found.scope}-term memory · ${oneLine(found.fragment.text)}`);
    });
  }

  return {
    run(name, input) {
      if (name === LIST_MEMORY_TOOL) return list(input);
      if (name === ADD_MEMORY_TOOL) return add(input);
      if (name === UPDATE_MEMORY_TOOL) return update(input);
      if (name === REMOVE_MEMORY_TOOL) return remove(input);
      return null;
    },
  };
}
