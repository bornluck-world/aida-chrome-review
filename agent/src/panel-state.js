import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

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
 * nothing paid for, and that stopped being the common case.
 */
export const MODELS_TABS = ['subs', 'api', 'local', 'web'];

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
  const state = read(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    file(home),
    `${JSON.stringify({ ...state, modelsTab: tab }, null, 2)}\n`,
    { mode: 0o600, flag: 'w' },
  );
  return tab;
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
  const state = read(home);
  const open = Boolean(expanded);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    file(home),
    `${JSON.stringify({ ...state, subsExpanded: { ...folds(state), [id]: open } }, null, 2)}\n`,
    { mode: 0o600, flag: 'w' },
  );
  return open;
}
