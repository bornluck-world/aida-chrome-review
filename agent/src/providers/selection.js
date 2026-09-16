import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';

const FILE = 'models.json';

/**
 * Which of a provider's models are offered in Chat, kept in `.aida`.
 *
 * A subscription has had this since it had a tick list: dozens of models come
 * back from one connection and only a few are ever wanted. A local or API
 * provider has the same problem for a different reason — a catalog entry lists
 * every model a vendor sells, and the Chat dropdown was every one of them.
 *
 * **Absence means nothing is ticked**, not everything. That is the opposite of
 * the subscription rule ([D162](../../../SUMMARIZE.md#d162)) and it is
 * deliberate: a subscription is signed into one at a time and its models are
 * the point of signing in, while the API catalog is a list of what *could* be
 * configured — seeding all of it would fill the picker with models whose keys
 * are not set. So there is no seeding here at all, and `[]` and absent say the
 * same thing. Nothing has to tell them apart, which is why this file can be
 * this small.
 *
 * Its own file rather than `panel.json`, which records how the panel was left
 * *looking*: which models can answer a turn is not a fold. And never
 * `config.json`, which is meant to be committed — a tick is this machine's.
 */

function file(home) {
  return join(home, FILE);
}

function read(home) {
  try {
    const raw = JSON.parse(readFileSync(file(home), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    // No file yet, or one edited into nonsense. Both mean no tick has been
    // made, which is a state this is required to represent anyway.
    return {};
  }
}

/** The tick list for one provider. `[]` when it has never been ticked. */
export function selectedModels(name, { home = aidaHome() } = {}) {
  const entry = read(home)[name];
  const models = entry?.models;
  if (!Array.isArray(models)) return [];
  return models.filter((m) => typeof m === 'string' && m.length > 0);
}

/** Every tick list at once, as `{ provider: string[] }`. One read, one answer. */
export function allSelections({ home = aidaHome() } = {}) {
  const state = read(home);
  const out = {};
  for (const name of Object.keys(state)) {
    const models = state[name]?.models;
    if (Array.isArray(models)) out[name] = models.filter((m) => typeof m === 'string' && m.length > 0);
  }
  return out;
}

/** Tick a provider's models. Returns what was stored. */
export function setSelectedModels(name, models, { home = aidaHome() } = {}) {
  if (typeof name !== 'string' || !name) throw new Error(`invalid provider name: ${name}`);
  if (!Array.isArray(models)) throw new Error('models must be an array');
  const wanted = [...new Set(models.filter((m) => typeof m === 'string' && m.length > 0))];
  const state = read(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    file(home),
    `${JSON.stringify({ ...state, [name]: { ...state[name], models: wanted } }, null, 2)}\n`,
    { mode: 0o600, flag: 'w' },
  );
  return wanted;
}
