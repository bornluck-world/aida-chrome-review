/**
 * What a compaction is doing while it runs, for the chat to show (D563).
 *
 * A compaction used to say nothing between its start and its end but which
 * part it was on: the model's reasoning and the summary as it was written were
 * read and dropped, and so was what `agy` did with each message it was given.
 * This keeps them, as a snapshot — the model, the part, the end of the
 * reasoning and of the text being written, a list of steps — and hands it to
 * `send` whole each time: at once for a new part or a step, which are few,
 * and for the reasoning and the text, which come a token at a time, at most
 * every `every` ms. A whole snapshot rather than the new characters: any one
 * of them is enough to draw the card, a frame lost on the way costs nothing,
 * and a panel opened halfway is given the same thing in the sync answer.
 *
 * Nothing here is saved: the summary and the compaction's record are what
 * stay, as before.
 */

/** The most of the reasoning, and of the text, a snapshot carries: the end of each. */
export const PROGRESS_TAIL = 4_000;
/** The most steps a snapshot carries: the newest. */
export const PROGRESS_STEPS = 40;
/** How often the room hears, at most. */
export const PROGRESS_EVERY_MS = 250;

const tail = (text) => (text.length > PROGRESS_TAIL ? text.slice(-PROGRESS_TAIL) : text);

export function createCompactProgress({
  provider = null,
  model = null,
  send = () => {},
  every = PROGRESS_EVERY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const state = { provider, model, part: null, parts: null, thinking: '', text: '', thought: null, steps: [] };
  let timer = null;
  let closed = false;

  const snapshot = () => ({ ...state, steps: [...state.steps] });
  const flush = () => {
    if (timer) clearTimer(timer);
    timer = null;
    if (!closed) send(snapshot());
  };
  const soon = () => {
    if (!closed && !timer) timer = setTimer(flush, every);
  };

  return {
    /** A part begins: what the last one thought and wrote is cleared. */
    part(part, parts) {
      state.part = part;
      state.parts = parts;
      state.thinking = '';
      state.text = '';
      state.thought = null;
      flush();
    },
    /** Reasoning, as the model writes it. */
    thinking(text) {
      if (typeof text !== 'string' || !text) return;
      state.thinking = tail(state.thinking + text);
      soon();
    },
    /** The reasoning's size, from a model that shows none of it (`agy`). */
    thought(tokens) {
      if (!Number.isFinite(tokens) || tokens <= 0) return;
      state.thought = tokens;
      soon();
    },
    /** The summary, as it is written. */
    text(text) {
      if (typeof text !== 'string' || !text) return;
      state.text = tail(state.text + text);
      soon();
    },
    /** A new reply begins in the same part (`agy`, one per message): the text so far is cleared. */
    restart() {
      state.text = '';
      soon();
    },
    /** Something that happened, in words. */
    step(text) {
      if (typeof text !== 'string' || !text) return;
      state.steps.push(text);
      if (state.steps.length > PROGRESS_STEPS) state.steps.splice(0, state.steps.length - PROGRESS_STEPS);
      flush();
    },
    snapshot,
    /** Sent now rather than at the next tick. */
    flush,
    /** No more: what is waiting is dropped, and nothing more is sent. */
    close() {
      closed = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}
