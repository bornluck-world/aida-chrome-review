import { randomUUID } from 'node:crypto';

import { wireMessages } from './wire.js';
import { DEFAULT_INSTRUCTION } from './default-instruction.js';

/**
 * A turn in a conversation with no panel driving it.
 *
 * Two things start one: another conversation asking this one as a subagent
 * (`delegate.js`), and a scheduled task coming due (`scheduler.js`). Both
 * build the same body a panel would send — the conversation's model, effort,
 * instruction and live transcript, plus one new user line — and both run it
 * through `runChatTurn` with a stream nobody reads. The scribe writes the
 * question and the reply, and the live announcements show them to anyone
 * looking, so a panel opened halfway through picks the turn up like any
 * other.
 *
 * One body builder rather than two, because a scheduled message is meant to
 * be indistinguishable from one the user typed, and the subagent path is the
 * one already proven to produce exactly that.
 */

/**
 * A stream nobody reads.
 *
 * `runChatTurn` writes to one, and these turns have no reader of their own: a
 * subagent's readers are its parent's, which `askAgent` mirrors, and a
 * scheduled turn's are whichever panels open the conversation.
 */
export function headlessStream() {
  return {
    signal: new AbortController().signal,
    closed: false,
    send() {},
    close() { this.closed = true; },
  };
}

/**
 * The body for a turn in `session`, answered by `provider` and `model`.
 *
 * `ask` is the question as it is written into the transcript; `wire` is what
 * the model is sent for it, which differs only for a subagent call — that one
 * is framed with who asked and what to hand back. `question` carries any
 * other fields for the stored line; the agent decides which of them it keeps.
 * A `wire` that differs is kept on the line too (D536), so every later turn
 * sends the line as it was first sent and the cached prefix still matches.
 */
export function headlessBody(session, { provider, model, effort = null, ask, wire = ask, question = {}, bare = false }) {
  // Prompt only (D363): the prompt and nothing else, not the history and not
  // the instruction. `runHeadless({ bare })` leaves out the rest.
  if (bare) {
    return {
      sessionId: session.id,
      messageId: `m-${randomUUID()}`,
      question: { id: `m-${randomUUID()}`, content: ask, ...(wire !== ask ? { wire } : {}), ...question },
      messages: [{ role: 'user', content: wire }],
      provider: provider.name,
      model,
      ...(effort ? { effort } : {}),
    };
  }
  // The conversation's own instruction, else the default the panel shows for
  // it — the same text a panel would send as `system`.
  const instruction = typeof session.instruction === 'string' ? session.instruction : DEFAULT_INSTRUCTION;
  return {
    sessionId: session.id,
    messageId: `m-${randomUUID()}`,
    question: { id: `m-${randomUUID()}`, content: ask, ...(wire !== ask ? { wire } : {}), ...question },
    // The question carries the last reply's record in front of it (D456).
    messages: wireMessages(session, { ask: wire }),
    provider: provider.name,
    model,
    ...(effort ? { effort } : {}),
    ...(instruction.trim() ? { system: instruction.trim() } : {}),
  };
}

/**
 * Run a headless turn to its end.
 *
 * `runTurn` is `runChatTurn`, passed in because it lives in `routes/chat.js`,
 * which imports this file's callers. `headless: true` is what keeps the turn
 * from counting itself as a reader: with nobody attached, an approval it asks
 * for parks the turn until a panel opens the conversation, as a detached
 * turn's always has.
 */
export function runHeadless({ body, provider, runTurn, delegated = null, scheduled = null, aside = null, bare = false, cacheTtl = undefined, answer = null, onTurn = null }) {
  return runTurn({
    body,
    provider,
    stream: headlessStream(),
    headless: true,
    ...(delegated ? { delegated } : {}),
    ...(scheduled ? { scheduled } : {}),
    ...(aside ? { aside } : {}),
    ...(bare ? { bare: true } : {}),
    // A queued agent task's answer, sent to its parent (D459).
    ...(answer ? { answer } : {}),
    // A scheduled task's own cache length, given only with its own model (D375).
    ...(cacheTtl !== undefined ? { cacheTtl } : {}),
    onTurn,
  });
}
