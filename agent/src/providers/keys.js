import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { keyEnvVar } from './base.js';

/**
 * Where a provider's API key comes from.
 *
 * Two sources, in order:
 *   1. the environment — `ANTHROPIC_API_KEY`, or `AIDA_PROVIDER_<NAME>_KEY`
 *   2. a file in the state directory, one key per provider
 *
 * The environment wins, because it is the more deliberate of the two: someone
 * exporting a variable for one run means it for that run, and a file left on
 * disk months ago should not quietly override them.
 *
 * `config.json` remains off limits for key material either way. It is a
 * project file — meant to be read, diffed and committed — while `.aida/` is
 * gitignored and already holds the bearer token, so a key here is exactly as
 * local as that already is.
 */
const KEY_DIR = 'keys';

/**
 * Keys live in `.aida/keys/<name>` rather than `.aida/<name>` for one reason:
 * `.aida/` already contains `token`, `paired.json` and `audit.log`, and a
 * provider named after any of those would overwrite it. A subdirectory makes
 * that collision impossible instead of merely unlikely.
 */
export function keyFile(name, home = aidaHome()) {
  return join(home, KEY_DIR, name);
}

export function providerKey(name, type, { home = aidaHome() } = {}) {
  const fromEnv = process.env[keyEnvVar(name, type)];
  if (fromEnv?.trim()) return fromEnv.trim();

  try {
    // Trimmed: an editor that adds a trailing newline must not produce a key
    // that fails authentication for a reason nobody can see.
    return readFileSync(keyFile(name, home), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Create the key directory and an empty file per provider, if absent.
 *
 * So the answer to "where does the key go?" is a file that already exists with
 * the right name, rather than a path in a README that has to be typed
 * correctly. An empty file is not a key — `providerKey` trims and returns null
 * — so this changes nothing about whether a provider works, only about whether
 * its slot is visible.
 *
 * Never overwrites: an existing file holds a key.
 */
export function ensureKeyFiles(names, { home = aidaHome() } = {}) {
  const dir = join(home, KEY_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const made = [];
  for (const name of names) {
    try {
      // `wx` fails if it exists, which is the whole guard — a check-then-write
      // could lose a key written between the two.
      writeFileSync(keyFile(name, home), '', { mode: 0o600, flag: 'wx' });
      made.push(name);
    } catch { /* already there, which is the ordinary case */ }
  }
  return made;
}

/** Write a key for `name`, readable only by this user. */
export function saveProviderKey(name, key, { home = aidaHome() } = {}) {
  const dir = join(home, KEY_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Mode on the open rather than after it, so the file is never briefly
  // world-readable — the same care `token.js` takes with the bearer token.
  writeFileSync(keyFile(name, home), `${key.trim()}\n`, { mode: 0o600, flag: 'w' });
  return keyFile(name, home);
}

/**
 * Whether a key exists, and which of the two sources it came from.
 *
 * Presence and origin only — the value is never returned, by this or anything
 * that calls it. Origin matters to the UI because the environment wins: a key
 * saved to a file while a variable is set is inert, and a dialog that let
 * someone save one without saying so would be lying by omission.
 */
export function keySource(name, type, { home = aidaHome() } = {}) {
  if (process.env[keyEnvVar(name, type)]?.trim()) return { present: true, source: 'env' };
  try {
    const raw = readFileSync(keyFile(name, home), 'utf8').trim();
    if (raw) return { present: true, source: 'file' };
  } catch { /* no file is the ordinary case */ }
  return { present: false, source: null };
}

/** Remove a stored key. Returns whether there was one. */
export function deleteProviderKey(name, { home = aidaHome() } = {}) {
  try {
    rmSync(keyFile(name, home));
    return true;
  } catch {
    return false;
  }
}

/** Both places a key could be, for an error message that says what to do. */
export function keySources(name, type, home = aidaHome()) {
  return { env: keyEnvVar(name, type), file: keyFile(name, home) };
}
