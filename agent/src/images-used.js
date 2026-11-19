import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';

import { aidaHome } from './config.js';
import { readIndex } from './uploads.js';
import { readDownloads } from './downloads.js';

/**
 * The pictures sent to a model (D428), for Manage → Image: `generate_image`'s
 * reference pictures now, and `ready_images`' (D429). Generated pictures are
 * listed from the downloads index already; this holds the rest, wherever they
 * are, so the tab shows every picture a model was given.
 *
 * `.aida/images-used.json`, one line per picture by its real path:
 * `{ "<real path>": { origin, name, mediaType, bytes, width, height, at, sessionId } }`.
 * `origin` is where it came from, the tile's tag: `uploaded` (in uploads/, or
 * attached in the chat from anywhere), `generated` (a picture an image model
 * made, in downloads/), `folder` (the chat's working folder), or `layer`
 * (downloaded from a drawboard, D440; `sessionId` its board's). `at` and
 * `sessionId` are its latest sending. A path is written here only by the agent,
 * after it read that file as a picture; the preview reads nothing else.
 */

export const USED_FILE = 'images-used.json';

const usedFile = (home = aidaHome()) => join(home, USED_FILE);

/** `{ "<real path>": { … } }`, or `{}`. */
export function readUsedImages(home = aidaHome()) {
  try {
    const parsed = JSON.parse(readFileSync(usedFile(home), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)));
  } catch {
    return {};
  }
}

/**
 * Where a picture came from, by its real path: under uploads/ or among the
 * chat's attached pictures is `uploaded`; a made picture in downloads/ is
 * `generated`; anything else the chat could reach is its working `folder`.
 * `roots` are the real uploads and downloads folders; `attached` real paths.
 */
export function originOf(real, { uploads = null, downloads = null, boards = null, attached = new Set() } = {}) {
  const under = (root) => root && real.startsWith(`${root}${sep}`);
  // A drawboard's layer or mask, as it went to the model (D441).
  if (under(boards)) return 'layer';
  if (attached.has(real) || under(uploads)) return 'uploaded';
  if (under(downloads)) return 'generated';
  return 'folder';
}

/**
 * The name a person knows it by: an upload's or a made picture's from its
 * index, else the file's. Also the name `ready_images`' cards show (D429).
 */
export function nameOf(real, origin, home) {
  const stored = basename(real);
  if (origin === 'uploaded') {
    const name = readIndex(home)[stored];
    if (typeof name === 'string' && name) return name;
  }
  if (origin === 'generated') {
    const name = readDownloads(home)[stored]?.name;
    if (typeof name === 'string' && name) return name;
  }
  return stored;
}

/**
 * Note pictures as sent to a model: `pictures` are
 * `{ real, origin, mediaType, bytes, width?, height? }`. Read, changed and
 * written in one go, with nothing awaited between, so two calls in one turn
 * keep each other's lines. Never throws: a record that can't be written costs
 * the tab a tile, not the call its picture.
 */
export function recordUsedImages(home, pictures, { sessionId = null, at = Date.now() } = {}) {
  if (!pictures.length) return;
  try {
    const index = readUsedImages(home);
    for (const p of pictures) {
      if (typeof p?.real !== 'string' || !p.real) continue;
      index[p.real] = {
        origin: p.origin,
        // A name given (a drawboard's export, D440), else the one it is known by.
        name: typeof p.name === 'string' && p.name ? p.name : nameOf(p.real, p.origin, home),
        mediaType: p.mediaType ?? null,
        bytes: Number.isFinite(p.bytes) ? p.bytes : null,
        ...(Number.isInteger(p.width) && Number.isInteger(p.height) ? { width: p.width, height: p.height } : {}),
        at,
        sessionId: typeof sessionId === 'string' ? sessionId : null,
      };
    }
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const target = usedFile(home);
    const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(temp, `${JSON.stringify(index, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, target);
  } catch { /* see above */ }
}
