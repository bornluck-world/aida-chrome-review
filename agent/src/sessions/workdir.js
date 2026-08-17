import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where a conversation's commands run.
 *
 * One directory per conversation, under the same `aida-temp-script` root Flow
 * already uses. The point is that work *accumulates*: a chain of commands can
 * leave a file for the next one, and two conversations working at the same
 * time cannot overwrite each other's `output.csv`.
 *
 *   chat: aida-temp-script/conversation-<session-id>
 *   flow: aida-temp-script/flow-<vendor>-<chat-id>
 *
 * Named from ids rather than titles: a title is user text, it changes, and it
 * would have to be sanitised into a path. An id is already path-safe by
 * construction and never moves.
 */

/**
 * Anything that is not plainly safe in a folder name becomes a dash.
 *
 * Dots are **not** in the allowed set, and that is the point: keeping them
 * turned `../../etc` into the single segment `..-..-etc`, which is harmless
 * and reads like a traversal that got through. A name that cannot contain a
 * dot cannot be `..`, so the dangerous case stops existing rather than being
 * checked for afterwards. Nothing here needs dots — ids are base36 and hex.
 */
export function safeSegment(value, fallback = 'unknown') {
  const cleaned = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned ? cleaned.slice(0, 64) : fallback;
}

/**
 * Both return `null` when no root is configured.
 *
 * `flowScriptDirectory` is optional — a Flow run without one keeps its scripts
 * nowhere and its jobs run in the agent's own directory, which is the
 * behaviour that existed before either of these functions. Returning a path
 * built on `undefined` would throw from `join` instead, turning an absent
 * setting into a crash at the moment a run starts.
 */
export function sessionWorkdir(config, sessionId) {
  if (!config?.flowScriptDirectory) return null;
  return join(config.flowScriptDirectory, `conversation-${safeSegment(sessionId, 'unsaved')}`);
}

export function flowWorkdir(config, { site, conversationId } = {}) {
  if (!config?.flowScriptDirectory) return null;
  const vendor = safeSegment(site, 'site');
  // A Flow run with no conversation id yet still needs somewhere to write, and
  // it must not be the shared root — that is how one run overwrites another's
  // files. `unbound` is a real directory and a legible one.
  return join(config.flowScriptDirectory, `flow-${vendor}-${safeSegment(conversationId, 'unbound')}`);
}

/** Create it if it is not there. Returns the path either way, so callers can use it directly. */
export function ensureWorkdir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}
