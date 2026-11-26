import { FRAGMENT_MAX, MODEL_FRAGMENT_MAX, SUMMARY_ID, memoryLabel, parseLabel } from '../sessions/memory.js';

/**
 * Memory the model keeps itself (D399): `list_memory`, `add_memory`,
 * `update_memory`, `remove_memory` and `toggle_memory` (D448).
 *
 * Two lists. **Short-term** is this conversation's own; **long-term** is
 * shared by every conversation. A new line is short-term unless the user says
 * it is for every chat. Each list's first line is read-only here: Compact
 * writes short-term's (the summary), the person writes long-term's.
 *
 * A line is named by its number (D403): `#lmf3` long-term, `#smf3`
 * short-term, as the Memory tab shows it and as the system prompt leads each
 * line with it. The first lines are `#lmf1` and `#smf1`.
 *
 * `#smf1`, the summary, is Compact's, except that `update_memory` rewrites it
 * in a turn whose message names it (D484): Refine on the summary puts
 * `Refine memory #smf1:` there. Asked for, it may be as long as a line the
 * person writes, or as long as the summary already is.
 *
 * `toggle_memory` ticks a short-term line on or off, short-term only (D448):
 * that line is this chat's alone, so nothing another chat does can change it
 * under the model. A long-term line's tick stays the person's, in the tab.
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
export const TOGGLE_MEMORY_TOOL = 'toggle_memory';
export const MEMORY_TOOLS = [LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL, TOGGLE_MEMORY_TOOL];

/** How many lines one turn may add (D401: 1,000, was 10), as many as a list holds. */
export const MEMORY_ADDS_PER_TURN = 1_000;

/** Whether this chat's model may keep memory: on unless the Memory tab turned it off. */
export const memoryOffered = (session) => Boolean(session) && session.autoMemory !== false;

const FIRST_LINES = [memoryLabel('long', 1), memoryLabel('short', 1)].join(' and ');

const SUMMARY_LABEL = memoryLabel('short', 1);

/** Whether what the user said this turn names the summary, `#smf1` or `smf1` (D484). */
export const namesSummary = (text) => /\bsmf1(?!\d)/i.test(String(text ?? ''));

const SCOPE_WORDS = 'Short-term (the default) is this conversation only. Long-term is shared by every conversation: use it only '
  + 'when the user says the memory is for all chats, every conversation, always or globally.';

/** The tools, in a fixed order, all of them whenever memory is offered (D462). */
export function memoryTools(ctx, session) {
  if (!memoryOffered(session) || typeof ctx.sessions?.memoryLists !== 'function') return [];
  /*
   * Every memory tool whenever memory is offered (D462), with ids as plain
   * text: appearing with the first line, and an `enum` of the lines, changed
   * the tools with every line added, which resets the conversation's cache.
   * An id that is not a line is refused by the call.
   */
  const out = [
    {
      name: LIST_MEMORY_TOOL,
      description:
        'Read your memory in full: the long-term lines shared by every conversation, and this conversation\'s '
        + 'short-term lines, each with its id (#lmfN long-term, #smfN short-term) and whether it is ticked on (sent to you with every message). '
        + `The first line of each (${FIRST_LINES}) is fixed: the user writes long-term's, and short-term's is the summary Compact writes, `
        + 'which you rewrite only when the user asks you to refine it.',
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
  out.push({
      name: UPDATE_MEMORY_TOOL,
      description: 'Rewrite one memory line, by its id: #lmfN or #smfN, as list_memory and your memory show it. '
        + 'When the user asks you to refine one, rewrite it here rather than adding another. '
        + `${memoryLabel('long', 1)}, the first long-term line, cannot be changed. ${SUMMARY_LABEL} is the summary Compact writes: `
        + 'rewrite it only when the user\'s message names it to refine, as the whole summary, keeping what they do not ask to change.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The line to rewrite, e.g. #smf3.' },
          text: { type: 'string', description: 'Its new text.' },
        },
        required: ['id', 'text'],
      },
    }, {
      name: REMOVE_MEMORY_TOOL,
      description: 'Forget one memory line, by its id (#lmfN or #smfN): when it is wrong, done with, or the user asks. '
        + `The first line of each list (${FIRST_LINES}) cannot be removed.`,
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The line to remove, e.g. #smf3.' } },
        required: ['id'],
      },
    });
  out.push({
      name: TOGGLE_MEMORY_TOOL,
      description: 'Tick a short-term memory line (#smfN) on or off, by its id: on, it is sent with every message in this '
        + 'conversation; off, it is kept but not sent, until ticked on again. Short-term lines only: a long-term line\'s '
        + 'tick is the user\'s, in the Memory tab. #smf1, the summary, is always sent. list_memory shows each line\'s tick.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The short-term line, e.g. #smf3.' },
          on: { type: 'boolean', description: 'true to send it with every message, false to keep it unsent.' },
        },
        required: ['id', 'on'],
      },
    });
  return out;
}

const oneLine = (text, max = 60) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A line as the model reads it back, named as it is shown (D403). */
const said = (f) => ({ id: f.label, text: f.text, ...(f.first ? { first: true } : {}), on: f.on !== false, by: f.by });

/**
 * One turn's runner for the memory tools, on the house tools' `call`.
 * Returns `{ run(name, input) }`, null for a name that is not one of these.
 */
export function createMemoryCalls(ctx, { sessionId, call, refresh = () => {}, asked = () => '' }) {
  let added = 0;
  const changed = () => {
    ctx.live?.announceActivity?.(sessionId, 'memory');
    refresh();
  };
  /** Asked again at the call: the tick may have been turned off since the turn began. */
  const isOff = () => !memoryOffered(ctx.sessions.get(sessionId));
  const refuseOff = (done, what) => done({ status: 'refused', detail: 'Memory is switched off for this conversation in its Memory tab.' }, `Not ${what}`);
  /** The line a name (`#smf3`, `smf3`) is, and its list; null for none. */
  const find = (name) => {
    const wanted = parseLabel(name);
    if (!wanted) return null;
    const fragment = ctx.sessions.memoryLists(sessionId)?.[wanted.scope].find((f) => f.n === wanted.n);
    return fragment ? { scope: wanted.scope, fragment } : null;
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
      const label = memoryLabel(scope, result.fragment.n);
      return done({
        status: 'added',
        id: label,
        scope,
        detail: `${scope === 'long' ? 'Long-term: sent to every conversation' : 'Short-term: sent in this conversation'}, from the next message on.`,
      }, `Remembered ${label} ${scope === 'long' ? 'for every chat' : 'in this chat'} · ${oneLine(result.fragment.text)}`);
    });
  }

  function update(input) {
    return call(UPDATE_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'changed');
      const name = typeof input?.id === 'string' ? input.id.trim() : '';
      const found = find(name);
      if (!found) return done({ status: 'missing', detail: `No memory line ${name || '(none given)'}.` }, 'Not changed');
      const { fragment, scope } = found;
      if (fragment.first && scope === 'short' && namesSummary(asked())) return refineSummary(done, fragment, input?.text);
      if (fragment.first) {
        const detail = scope === 'short'
          ? `${fragment.label} is the summary Compact writes; it is rewritten only when the user asks (Refine in the Memory tab).`
          : `${fragment.label}, the first line of each memory list, is not yours to change.`;
        return done({ status: 'refused', detail }, 'Not changed');
      }
      const result = scope === 'long'
        ? ctx.sessions.updateLong(fragment.id, { text: input?.text, max: MODEL_FRAGMENT_MAX })
        : ctx.sessions.updateShort(sessionId, fragment.id, { text: input?.text, max: MODEL_FRAGMENT_MAX });
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not changed');
      await flushed(scope);
      changed();
      return done({ status: 'updated', id: fragment.label, scope }, `Changed ${fragment.label} · ${oneLine(result.fragment.text)}`);
    });
  }

  /** The summary rewritten, asked for (D484): as long as the person may write, or as it already is. */
  async function refineSummary(done, fragment, raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return done({ status: 'refused', detail: 'The summary cannot be empty.' }, 'Not changed');
    const max = Math.max(FRAGMENT_MAX, String(fragment.text ?? '').length);
    if (text.length > max) return done({ status: 'refused', detail: `The summary may be at most ${max} characters.` }, 'Not changed');
    const result = ctx.sessions.updateShort(sessionId, SUMMARY_ID, { text });
    if (result.error) return done({ status: 'refused', detail: result.error }, 'Not changed');
    await flushed('short');
    changed();
    return done({ status: 'updated', id: fragment.label, scope: 'short', detail: 'The summary, sent from the next message on.' },
      `Refined ${fragment.label} · ${oneLine(text)}`);
  }

  function remove(input) {
    return call(REMOVE_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'removed');
      const name = typeof input?.id === 'string' ? input.id.trim() : '';
      const found = find(name);
      if (!found) return done({ status: 'missing', detail: `No memory line ${name || '(none given)'}.` }, 'Not removed');
      const { fragment, scope } = found;
      if (fragment.first) {
        return done({ status: 'refused', detail: `${fragment.label}, the first line of each memory list, cannot be removed.` }, 'Not removed');
      }
      const result = scope === 'long' ? ctx.sessions.removeLong(fragment.id) : ctx.sessions.removeShort(sessionId, fragment.id);
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not removed');
      await flushed(scope);
      changed();
      return done({ status: 'removed', id: fragment.label, scope }, `Forgot ${fragment.label} · ${oneLine(fragment.text)}`);
    });
  }

  function toggle(input) {
    return call(TOGGLE_MEMORY_TOOL, input, async (done) => {
      if (isOff()) return refuseOff(done, 'ticked');
      const name = typeof input?.id === 'string' ? input.id.trim() : '';
      const found = find(name);
      if (!found) return done({ status: 'missing', detail: `No memory line ${name || '(none given)'}.` }, 'Not ticked');
      const { fragment, scope } = found;
      if (scope !== 'short') {
        return done({ status: 'refused', detail: `${fragment.label} is long-term; only short-term lines (#smfN) can be ticked here. A long-term line's tick is the user's, in the Memory tab.` }, 'Not ticked');
      }
      if (fragment.first) {
        return done({ status: 'refused', detail: `${fragment.label}, the summary, is always sent.` }, 'Not ticked');
      }
      // `on` is checked where it is kept: anything but true or false is refused there.
      const result = ctx.sessions.updateShort(sessionId, fragment.id, { on: input?.on });
      if (result.error) return done({ status: 'refused', detail: result.error }, 'Not ticked');
      await flushed(scope);
      changed();
      return done({
        status: input.on ? 'on' : 'off',
        id: fragment.label,
        detail: input.on ? 'Sent with every message in this conversation, from the next one on.' : 'Kept, but not sent from the next message on.',
      }, `Ticked ${fragment.label} ${input.on ? 'on' : 'off'} · ${oneLine(fragment.text)}`);
    });
  }

  return {
    run(name, input) {
      if (name === LIST_MEMORY_TOOL) return list(input);
      if (name === ADD_MEMORY_TOOL) return add(input);
      if (name === UPDATE_MEMORY_TOOL) return update(input);
      if (name === REMOVE_MEMORY_TOOL) return remove(input);
      if (name === TOGGLE_MEMORY_TOOL) return toggle(input);
      return null;
    },
  };
}
