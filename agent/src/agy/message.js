import { trajectoryIdFor } from '../sessions/keys.js';
import { hashOf } from './workspace.js';

/**
 * What one `agy` turn sends, and into which `agy` conversation (D514).
 *
 * `agy` holds its conversation, so a turn sends only what it has not seen.
 * Which conversation that is lives in the record as `trajectoryId`: `agy`
 * makes the id, AIDA stores it. The record's own derived value
 * (`trajectoryIdFor`) means there is none yet.
 *
 * Continue only when nothing `agy` holds has changed under it. AIDA writes
 * down, in the conversation's folder, what it last sent (`.aida-agy.json`):
 * the conversation, the system text it was started with, and the messages
 * of that turn. The next turn continues when all three still match —
 *   - the record still names that conversation;
 *   - the system text is the same (`agy` keeps a conversation's system
 *     prompt for its life, measured; AIDA's head changes only at a reset);
 *   - the messages `agy` was sent are still the first ones, unchanged —
 * and the only reply since is `agy`'s own. Then it sends the lines after
 * `agy`'s reply: the person's message, and anything AIDA wrote in between
 * (a scheduled command's output, an agent's answer), as AIDA's turn wrote
 * them. Anything else starts a new `agy` conversation with a recap of the
 * whole transcript AIDA would send (Q14): another model's reply, a message
 * deleted or edited, a compaction, a branch, a head reset.
 */

/** What a Try again sends when `agy` already has the question (D518). */
export const RETRY_MESSAGE = 'Your last answer did not reach me. Please answer my last message again.';

/** A message's words, with what is not words said in brackets. */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    if (typeof part === 'string') return part;
    if (part?.type === 'text' && typeof part.text === 'string') return part.text;
    if (part?.type === 'image' || part?.type === 'image_url') return '[a picture]';
    if (typeof part?.text === 'string') return part.text;
    return '';
  }).filter(Boolean).join('\n');
}

/** A tool call or result carried on a message (`items`), as one line. */
function itemLine(item) {
  if (item?.type === 'function_call') return `[called ${item.name}(${String(item.arguments ?? '').slice(0, 300)})]`;
  if (item?.type === 'function_call_output') return `[result: ${String(item.output ?? '').slice(0, 600)}]`;
  return '';
}

/** One message as it reads in a recap. */
function recapLine(message) {
  const who = message.role === 'assistant' ? 'Assistant' : message.role === 'user' ? 'User' : message.role;
  const items = Array.isArray(message.items) ? message.items.map(itemLine).filter(Boolean).join('\n') : '';
  const words = [textOf(message.content), items].filter(Boolean).join('\n');
  return `${who}: ${words}`;
}

/** The lines `agy` is sent as new, after its last reply. */
export function newLines(messages) {
  return messages.map((m) => (m.role === 'user' ? textOf(m.content) : recapLine(m))).filter(Boolean).join('\n\n');
}

/** Where the messages since the last reply begin. */
function lastReplyCut(messages) {
  let cut = messages.length;
  while (cut > 0 && messages[cut - 1].role !== 'assistant') cut -= 1;
  return cut;
}

/** What is new since the last reply, as an opening message ends with it. */
export const openingNow = (messages) => newLines(messages.slice(lastReplyCut(messages)));

/**
 * The opening message of a new `agy` conversation: what came before, as a
 * recap, then what is new since the last reply.
 */
export function openingMessage(messages) {
  const cut = lastReplyCut(messages);
  const before = messages.slice(0, cut);
  const now = newLines(messages.slice(cut));
  if (!before.length) return now;
  const recap = before.map(recapLine).join('\n\n');
  return [
    'The conversation so far, before you joined it (it was answered by another model or in an earlier session):',
    '<conversation>',
    recap,
    '</conversation>',
    '',
    now,
  ].join('\n');
}

/**
 * Decide the turn: `{ conversation, message, state, why }`, where
 * `conversation` is the `agy` id to continue or null to start one, `message`
 * what goes on stdin, `state` what to write down once the turn has a
 * conversation id, and `why` a word for the log.
 */
export function planTurn({ sessionId, trajectoryId, system = '', agentTools = [], messages = [], saved = null, oneOff = false }) {
  const list = Array.isArray(messages) ? messages : [];
  // The agent's tools are part of what `agy` keeps for a conversation, as its prompt is.
  const systemHash = hashOf(agentTools.length ? `${system ?? ''}
[agent tools: ${agentTools.join(', ')}]` : (system ?? ''));
  const record = (conversationId) => ({ conversationId, systemHash, inputCount: list.length, inputHash: hashOf(list) });
  if (oneOff) return { conversation: null, message: newLines(list.slice(-1)), state: null, why: 'one_off' };

  const derived = sessionId ? trajectoryIdFor(sessionId) : null;
  const named = typeof trajectoryId === 'string' && trajectoryId && trajectoryId !== derived ? trajectoryId : null;
  // `now`: what is new since the last reply, the part of an opening message
  // that stays on stdin when the recap goes to a handover (D524).
  const start = (why) => ({ conversation: null, message: openingMessage(list), now: openingNow(list), state: record, why, recap: list.some((m) => m.role === 'assistant') });
  if (!named) return start('none_yet');
  if (!saved || saved.conversationId !== named) return start('not_ours');
  if (saved.systemHash !== systemHash) return start('head_reset');
  const seen = Number.isInteger(saved.inputCount) ? saved.inputCount : -1;
  if (seen < 0 || seen > list.length || hashOf(list.slice(0, seen)) !== saved.inputHash) return start('history_changed');
  let rest = list.slice(seen);
  if (rest[0]?.role === 'assistant') rest = rest.slice(1);
  if (rest.some((m) => m.role === 'assistant')) return start('another_model');
  // Try again after a turn that failed once `agy` had the question (D518):
  // the same messages, ending with the person's, and no reply since. `agy`
  // has the question already, so it is asked to answer it, not sent it twice.
  if (!rest.length && list.at(-1)?.role === 'user') return { conversation: named, message: RETRY_MESSAGE, state: record, why: 'retry' };
  if (!rest.length) return start('nothing_new');
  return { conversation: named, message: newLines(rest), state: record, why: 'continue' };
}
