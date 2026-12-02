import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

import { aidaHome } from './config.js';
import { isSubId } from './subs/store.js';

const FILE = 'panel.json';

/**
 * What the panel has been left looking like, kept in `.aida`.
 *
 * Not `chrome.storage`: how a subscription card is folded is a fact about
 * *this agent's* subscriptions, and one agent is looked at through several
 * windows and more than one browser profile. Storing it beside the
 * subscriptions themselves means a card folded shut in one window is folded
 * shut in the next one opened, and that it survives an extension reload.
 *
 * Its own file rather than a field on the credential record, for two reasons.
 * A subscription that is signed *out* has no record at all and a placeholder
 * never had one — yet both are cards that open and shut. And nothing in here
 * is a secret, so it has no business in the 0600 file that holds a refresh
 * token, where every write is a rewrite of that token's file.
 */

function file(home) {
  return join(home, FILE);
}

function read(home) {
  try {
    const raw = JSON.parse(readFileSync(file(home), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    // No file yet, or one edited into nonsense. Either way the answer is the
    // same — no preference has been recorded — and losing a fold is not worth
    // failing a request over.
    return {};
  }
}

/**
 * Merge one field in and write the file back.
 *
 * Read-modify-write rather than a write of the field alone: this file is
 * shared by everything the panel remembers, and a setter that wrote only its
 * own key would throw away the others every time it ran.
 */
function write(home, patch) {
  const state = read(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    file(home),
    `${JSON.stringify({ ...state, ...patch }, null, 2)}\n`,
    { mode: 0o600, flag: 'w' },
  );
}

/** Only the entries that are actually a fold: `{ id: boolean }`. */
function folds(state) {
  const val = state.subsExpanded;
  if (!val || typeof val !== 'object') return {};
  return Object.fromEntries(
    Object.entries(val).filter(([id, open]) => isSubId(id) && typeof open === 'boolean'),
  );
}

/**
 * The Models view's tabs, in the order they are drawn.
 *
 * Subs first, because a signed-into connection is how most people get a model
 * now — Web led when it was the only source that needed nothing installed and
 * nothing paid for, and that stopped being the common case. Keys sits beside
 * API (D531): both are models paid for by the token.
 */
export const MODELS_TABS = ['subs', 'api', 'keys', 'local', 'web'];

/**
 * Which Models tab was last open. `subs` until somebody clicks something.
 *
 * Remembered rather than fixed because the tab you want is the one you were
 * last working in — a key just typed, a model just downloaded — and a view that
 * reopens somewhere else makes you pay for the trip twice.
 */
export function modelsTab({ home = aidaHome() } = {}) {
  const val = read(home).modelsTab;
  return MODELS_TABS.includes(val) ? val : MODELS_TABS[0];
}

/** Remember which Models tab is open. Returns what was stored. */
export function setModelsTab(tab, { home = aidaHome() } = {}) {
  if (!MODELS_TABS.includes(tab)) throw new Error(`invalid models tab: ${tab}`);
  write(home, { modelsTab: tab });
  return tab;
}

/**
 * The folder the file dialog should open in — where it was left last time.
 *
 * Attaching a second file from the same folder is the common case by some
 * distance: the log beside the log, the two configs being compared. A dialog
 * that starts at the home folder every time makes you walk back down the same
 * tree on every attach.
 *
 * Only a path, never a file, and nothing about the file that was chosen. It is
 * `null` until somebody picks something, which is the panel's signal to let
 * Windows choose its own starting point.
 */
export function lastFileDir({ home = aidaHome() } = {}) {
  const val = read(home).lastFileDir;
  // Absolute or nothing. A relative path here would be resolved against the
  // agent's working directory, which is not anywhere the user was.
  return typeof val === 'string' && val && isAbsolute(val) ? val : null;
}

/** Remember where the dialog was left. Returns what was stored. */
export function setLastFileDir(dir, { home = aidaHome() } = {}) {
  if (typeof dir !== 'string' || !dir || !isAbsolute(dir)) {
    throw new Error(`not an absolute directory: ${dir}`);
  }
  write(home, { lastFileDir: dir });
  return dir;
}

/**
 * Which subscription cards have been left open, as `{ id: boolean }`.
 *
 * Absent means *never folded either way*, which is not the same as shut — the
 * panel's own rule (a connected card opens) still applies to those, so this
 * changes nothing until somebody clicks something.
 */
export function subsExpanded({ home = aidaHome() } = {}) {
  return folds(read(home));
}

/** Remember whether one card is open. Returns what was stored. */
export function setSubExpanded(id, expanded, { home = aidaHome() } = {}) {
  if (!isSubId(id)) throw new Error(`invalid subscription id: ${id}`);
  const open = Boolean(expanded);
  write(home, { subsExpanded: { ...folds(read(home)), [id]: open } });
  return open;
}
