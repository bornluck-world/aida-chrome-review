import { readFileSync } from 'node:fs';

/**
 * The User-Agent each subscription sends, as the repository's `config.json`
 * records it.
 *
 * Those strings were captured from the real clients' traffic
 * (`captured-user-agents.test.js`), and they are what the code was aligned to
 * in 0905f28. Tests that spelled a header out by hand kept the shape from
 * before that, and eleven of them failed for it. So the expected shape is read
 * from here: when a client changes its header and `config.json` is updated to
 * the new capture, these tests follow instead of going stale again.
 */
const config = JSON.parse(readFileSync(new URL('../../config.json', import.meta.url), 'utf8'));

/** The captured header for a subscription: `userAgent`, or `authUserAgent`. */
export function configUserAgent(id, key = 'userAgent') {
  const ua = config.subs?.[id]?.[key];
  if (typeof ua !== 'string' || !ua) throw new Error(`config.json has no subs.${id}.${key} to test against`);
  return ua;
}

const VERSION = /\d+\.\d+\.\d+/;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The client's name: everything before `/<version>` — `codex_vscode`, `antigravity/ide`, `claude-cli`. */
export function clientOf(ua) {
  const at = ua.search(/\/\d+\.\d+\.\d+/);
  if (at === -1) throw new Error(`no version in ${ua}`);
  return ua.slice(0, at);
}

/** Starts with the captured client's name and a version: `^codex_vscode/\d`. */
export function clientPattern(id) {
  return new RegExp(`^${escape(clientOf(configUserAgent(id)))}/\\d`);
}

/**
 * A whole header of that client: `^codex_vscode/1.2.3 (…)`, whatever follows.
 * The version may carry a pre-release, as Codex's does (`0.171.0-alpha.13.2`).
 */
export function wellFormedPattern(id) {
  return new RegExp(`^${escape(clientOf(configUserAgent(id)))}/\\d+\\.\\d+\\.\\d+(?:-[\\w.]+)? \\(.+\\)`);
}

/**
 * The captured header with its first version swapped for another.
 *
 * `extra` replaces `key=value` pairs the header carries, so the same capture
 * can stand for another platform: `{ os_type: 'darwin', arch: 'arm64' }`.
 */
export function withVersion(ua, version, extra = {}) {
  let out = ua.replace(VERSION, version);
  for (const [key, value] of Object.entries(extra)) {
    out = out.replace(new RegExp(`${escape(key)}=[^;)\\s]+`), `${key}=${value}`);
  }
  return out;
}

/**
 * The captured header as a pattern: every version a `\d+.\d+.\d+`, the rest
 * literal. For headers whose versions come from whatever is installed on the
 * machine running the suite.
 */
export function shapeOf(ua, { optional = [] } = {}) {
  let source = escape(ua).replace(/\d+\\\.\d+\\\.\d+/g, '\\d+\\.\\d+\\.\\d+');
  // A part the code leaves out rather than invent, like Claude's agent-sdk
  // when the installed extension does not state one.
  for (const part of optional) {
    const literal = escape(part).replace(/\d+\\\.\d+\\\.\d+/g, '\\d+\\.\\d+\\.\\d+');
    source = source.replace(literal, `(?:${literal})?`);
  }
  return new RegExp(`^${source}$`);
}
