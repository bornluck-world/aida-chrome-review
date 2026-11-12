import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { aidaHome } from './config.js';
import { displayName, storedName, uploadExtension } from './uploads.js';

/**
 * What a chat packed for the person to take away (D390): `.aida/downloads/`.
 *
 * `pack_files` writes here, and so does `generate_image` (D396): what the
 * agent made, as against what the person brought (`uploads/`). Manage → Files
 * → Downloads lists it, and a chat's card offers it. Laid out as uploads are, beside them: a flat folder of files
 * under names the agent makes (`yyyyMMdd-HHmmss-<random>.<ext>`), and an
 * `index.json` beside them that says what each one is. A pack is a copy, made
 * again by asking again, so Delete removes the file — unlike an upload, which
 * a conversation may still name.
 *
 * Index lines are objects, not the bare name uploads keep:
 * `{ name, sessionId, at, kind: 'file'|'zip'|'image', files, skipped, sources }`;
 * a picture's line has `mediaType` and `model` in place of the last three.
 */

export const DOWNLOADS_DIR = 'downloads';
export const DOWNLOADS_INDEX = 'index.json';

export const downloadsDir = (home = aidaHome()) => join(home, DOWNLOADS_DIR);
const indexFile = (home = aidaHome()) => join(home, DOWNLOADS_DIR, DOWNLOADS_INDEX);

/** `{ "<stored>": { name, sessionId, at, kind, files, skipped, sources } }`, or `{}`. */
export function readDownloads(home = aidaHome()) {
  try {
    const parsed = JSON.parse(readFileSync(indexFile(home), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)));
  } catch {
    return {};
  }
}

function writeIndex(home, index) {
  const target = indexFile(home);
  const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, `${JSON.stringify(index, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, target);
}

/**
 * The path of a pack, from a stored name the index holds and nothing else: a
 * name that could reach past the folder is null, as `uploadPath` does it.
 */
export function downloadPath(stored, home = aidaHome()) {
  if (typeof stored !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(stored) || stored.includes('..')) return null;
  return Object.hasOwn(readDownloads(home), stored) ? join(home, DOWNLOADS_DIR, stored) : null;
}

/** A `.part` file to write a pack into, in the folder it will be renamed within. */
export function downloadPart(home = aidaHome()) {
  const dir = downloadsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `.part-${randomBytes(6).toString('hex')}`);
}

/** Naming, renaming and indexing, one at a time, as uploads are placed. */
let chain = Promise.resolve();
const inTurn = (fn) => {
  const step = chain.catch(() => {}).then(fn);
  chain = step;
  return step;
};

/**
 * Give a finished `.part` its name and its line. Resolves to
 * `{ stored, path, name }`.
 */
export function placeDownload({ home = aidaHome(), part, name, record = {}, at = new Date() }) {
  return inTurn(() => {
    const dir = downloadsDir(home);
    const index = readDownloads(home);
    const shown = displayName(name);
    const stored = storedName({
      at,
      // Random, not a digest: a zip's headers are written after its contents,
      // so hashing it would take a second pass over what may be gigabytes.
      sha256: randomBytes(8).toString('hex'),
      ext: uploadExtension(shown),
      taken: (n) => Object.hasOwn(index, n) || existsSync(join(dir, n)),
    });
    renameSync(part, join(dir, stored));
    index[stored] = { name: shown, at: at.getTime(), ...record };
    writeIndex(home, index);
    return { stored, path: join(dir, stored), name: shown };
  });
}

/**
 * Save bytes already in memory as a download (D396): a picture
 * `generate_image` made. Written to a `.part` first, as a pack is, so a
 * crash leaves no half a picture under a real name.
 */
export async function saveDownload({ home = aidaHome(), name, data, record = {}, at = new Date() }) {
  const part = downloadPart(home);
  try {
    await writeFile(part, data, { flag: 'wx', mode: 0o600 });
    const placed = await placeDownload({ home, part, name, record, at });
    return { ...placed, bytes: data.length };
  } catch (err) {
    try { unlinkSync(part); } catch { /* already renamed, or never written */ }
    throw err;
  }
}

/** Delete a pack: the file and its line. Resolves to whether the index held it. */
export function removeDownload(stored, home = aidaHome()) {
  return inTurn(() => {
    const path = downloadPath(stored, home);
    if (!path) return false;
    try {
      unlinkSync(path);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const index = readDownloads(home);
    delete index[stored];
    writeIndex(home, index);
    return true;
  });
}
