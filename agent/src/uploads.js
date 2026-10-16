import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { aidaHome } from './config.js';

/**
 * Bytes from another computer, put where the shell can read them.
 *
 * A file attached in Chat is attached as its *path*, and the model reads it
 * through `run_shell` on this machine. From the web panel on another computer
 * there is no path to give: the file is over there. So the web panel uploads
 * it, it lands in `.aida/uploads/`, and from then on it is attached
 * exactly like a file picked here — by the path it now has.
 *
 * **Stored under a name this agent makes, not the one it arrived with:**
 * `yyyyMMdd-HHmmss-<hash>.<ext>`, the time it arrived and the start of its
 * SHA-256. A name from another computer's browser is text nobody here chose —
 * it can be long, collide, or carry characters a shell has to be careful
 * with — and a path the model types into a command is better for having none
 * of that. What it was called is kept in `uploads/index.json` as
 * `{ stored: uploaded }`, and is what the panel shows.
 *
 * **One folder, beside `index.json`**, not one per conversation: the index is
 * keyed by the stored name alone, and a flat folder is what makes that key the
 * whole address of the file. Inside `.aida`, so the owner-only ACL on the store
 * ([D191]) covers them by inheritance with no call of its own.
 */

export const UPLOADS_DIR = 'uploads';
export const INDEX_FILE = 'index.json';

/**
 * The largest upload accepted.
 *
 * The body is streamed to disk rather than buffered, so this is a limit on
 * what is worth uploading, not on memory.
 */
export const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

/** How much of the SHA-256 goes in the name. The full digest is in the index. */
const HASH_CHARS = 16;

/**
 * The extension to keep, and nothing else of the name.
 *
 * Kept because it is how a person, a tool and the model all tell a PDF from a
 * log. Letters and digits only, and short: anything else in it is not an
 * extension.
 */
export function uploadExtension(name) {
  const ext = extname(String(name ?? '').split(/[\\/]/).pop() ?? '').slice(1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? `.${ext}` : '';
}

/** A name for display: the last segment, no control characters, not endless. */
export function displayName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, '').trim() ?? '';
  return base.slice(0, 255) || 'upload';
}

const pad = (n) => String(n).padStart(2, '0');

/** `20260922-084512`, in this machine's local time, which is the clock its owner reads. */
export function uploadStamp(at = new Date()) {
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`
    + `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
}

/** The stored name. A second copy in the same second of the same bytes gets `-2`. */
export function storedName({ at, sha256, ext, taken = () => false }) {
  const stem = `${uploadStamp(at)}-${sha256.slice(0, HASH_CHARS)}`;
  if (!taken(`${stem}${ext}`)) return `${stem}${ext}`;
  for (let n = 2; ; n += 1) {
    if (!taken(`${stem}-${n}${ext}`)) return `${stem}-${n}${ext}`;
  }
}

export const indexPath = (home = aidaHome()) => join(home, UPLOADS_DIR, INDEX_FILE);

/**
 * `{ "<stored name>": "<name it was uploaded as>" }`, and nothing else.
 *
 * Flat, so a person opening it reads it at a glance, and the files sit beside
 * it, so a key is the file's whole name in this folder. `placeUpload` checks
 * both the index and the folder before choosing one.
 */
export function readIndex(home = aidaHome()) {
  try {
    const parsed = JSON.parse(readFileSync(indexPath(home), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Naming and indexing, one upload at a time.
 *
 * Two uploads finishing together would each read the index, add their line and
 * write it back, and the second would erase the first — and, since the name is
 * checked against the index, could each pick the same one. So the choice of
 * name, the rename and the index write happen together, in turn. A chain per
 * process is enough: there is one agent per `.aida`.
 */
let indexChain = Promise.resolve();

function placeUpload({ home, dir, part, at, sha256, name }) {
  // `catch` first, so one failed upload does not fail every one after it.
  const step = indexChain.catch(() => {}).then(() => {
    const index = readIndex(home);
    const stored = storedName({
      at, sha256, ext: uploadExtension(name), taken: (n) => Object.hasOwn(index, n) || existsSync(join(dir, n)),
    });
    renameSync(part, join(dir, stored));
    index[stored] = displayName(name);
    writeIndex(home, index);
    return stored;
  });
  indexChain = step;
  return step;
}

/** Written beside and renamed over, so a crash mid-write leaves the old file rather than half of a new one. */
function writeJson(target, value) {
  const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, target);
}

function writeIndex(home, index) {
  writeJson(indexPath(home), index);
}

/** Beside the index: the stored names Manage → Files no longer lists. */
export const HIDDEN_FILE = 'hidden.json';
const hiddenPath = (home = aidaHome()) => join(home, UPLOADS_DIR, HIDDEN_FILE);

/** The stored names taken off the Files list, as a set. */
export function readHidden(home = aidaHome()) {
  try {
    const parsed = JSON.parse(readFileSync(hiddenPath(home), 'utf8'));
    return new Set(Array.isArray(parsed) ? parsed.filter((n) => typeof n === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * The path of an upload, from a stored name the index holds — and from
 * nothing else. A name that is not a key of the index, or that could reach
 * past the folder (a separator, `..`, a leading dot), is null: what a caller
 * sends is looked up, never joined into a path as it came.
 */
export function uploadPath(stored, home = aidaHome()) {
  if (typeof stored !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(stored) || stored.includes('..')) return null;
  return Object.hasOwn(readIndex(home), stored) ? join(home, UPLOADS_DIR, stored) : null;
}

/**
 * Take an upload off Manage → Files, as Delete does a conversation: nothing is
 * erased. The file and its line in the index stay, so a conversation that
 * names its path can still read it; its stored name goes into `hidden.json`
 * beside the index. On the same chain as uploads being placed, so two writes
 * never cross. Resolves to whether the index held it.
 */
export function hideUpload(stored, home = aidaHome()) {
  const step = indexChain.catch(() => {}).then(() => {
    if (!uploadPath(stored, home)) return false;
    const hidden = readHidden(home);
    if (!hidden.has(stored)) writeJson(hiddenPath(home), [...hidden, stored]);
    return true;
  });
  indexChain = step;
  return step;
}

/**
 * Stream one upload to disk and say where it went.
 *
 * Hashed as it is written, since the name depends on the digest and a second
 * pass over a gigabyte would double the wait. It is written to a `.part` file
 * first and renamed once the digest is known; a refused or broken upload
 * leaves nothing behind. Nothing the sender says reaches the path: the folder
 * is fixed and the name is made here.
 *
 * Throws with `code` `too_large` past the cap, or `aborted` if the sender went.
 */
export function saveUpload({ home = aidaHome(), name, stream, max = UPLOAD_MAX_BYTES, now = () => new Date() }) {
  const dir = join(home, UPLOADS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const part = join(dir, `.part-${randomBytes(6).toString('hex')}`);
  const hash = createHash('sha256');
  const out = createWriteStream(part, { flags: 'wx', mode: 0o600 });
  let bytes = 0;

  return new Promise((resolve, reject) => {
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      stream.unpipe?.(out);
      out.destroy();
      out.once('close', () => { try { unlinkSync(part); } catch { /* never written */ } });
      reject(err);
    };

    stream.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > max) {
        fail(Object.assign(new Error('too large'), { code: 'too_large' }));
        return;
      }
      hash.update(chunk);
    });
    // A request that closes before its body is complete was cut off: the
    // sender went, or the network did.
    stream.once('close', () => {
      if (stream.complete === false) fail(Object.assign(new Error('the upload was cut off'), { code: 'aborted' }));
    });
    stream.once('error', fail);
    out.once('error', fail);
    out.once('finish', async () => {
      if (failed) return;
      try {
        const sha256 = hash.digest('hex');
        const stored = await placeUpload({ home, dir, part, at: now(), sha256, name });
        resolve({ path: join(dir, stored), stored, name: displayName(name), bytes, sha256 });
      } catch (err) {
        fail(err);
      }
    });
    stream.pipe(out);
  });
}
