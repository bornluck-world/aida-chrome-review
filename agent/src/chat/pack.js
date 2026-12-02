import { isHandoverPath } from './handover.js';
import { createReadStream, createWriteStream, rmSync } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { downloadPart, placeDownload, DOWNLOADS_DIR } from '../downloads.js';
import { UPLOADS_DIR, displayName } from '../uploads.js';
import { RUN_LOGS_DIR } from '../shell/capture.js';
import { effectiveMode } from '../shell/policy.js';
import { writeZip } from './zip.js';

/**
 * `pack_files`: files on this machine, made into one download (D390).
 *
 * One file is copied as it is; anything else — several paths, or a folder —
 * becomes one `.zip` with the folders inside it as they are on the disk. The
 * result goes to `.aida/downloads/`, where the chat's card and Manage → Files
 * → Downloads offer it. The model is told where it went and what was left out;
 * it never gets the contents back.
 *
 * **Links are not followed** inside a folder, and are listed as left out. A
 * path the model names is followed, since that is the file it asked for.
 *
 * **The agent's own folder is never packed**, except the three parts of it
 * that are the person's files: uploads, downloads and run logs. Keys, sign-ins,
 * the token and the endpoints are in there, and the model can read them with
 * the shell anyway — but this is the one tool whose result leaves the machine
 * as a download, so it does not carry them by accident. A folder that holds
 * the agent's (a project root) is packed without it.
 *
 * No limit on size or count: it is streamed, and its card says how far it has
 * got. Stop removes what was written.
 *
 * **Offered only where the chat could run commands** (`packOffered`): it reads
 * any file the model names, so with execution off — the default, and the
 * user's opt-in to anything touching the disk (D4) — it is not there either,
 * and a hosted model is held to its own, never looser, mode.
 */

export const PACK_TOOL = 'pack_files';

/** How often a pack in progress says how far it has got. */
export const PACK_PROGRESS_MS = 1_000;

/** As many left-out paths as the model is told one by one; the rest are a count. */
const SKIPPED_LISTED = 50;

/**
 * Whether a chat is offered `pack_files`, and why not: `{ offered, reason }`,
 * reason `no_tools` or `off`. Its model must call tools, and the shell mode for
 * it — local, or hosted clamped to local — must not be `off`.
 */
export function packOffered(ctx, provider) {
  if (!provider?.supportsTools) return { offered: false, reason: 'no_tools' };
  const origin = provider.type === 'local' ? 'local' : 'hosted';
  if (effectiveMode(ctx?.config ?? {}, origin) === 'off') return { offered: false, reason: 'off' };
  return { offered: true };
}

export function packTool() {
  return {
    name: PACK_TOOL,
    description: [
      'Make files on this machine into one download for the user. Use it when the user asks to download, export,',
      'send, share or "give me" files or folders, or the results of work you did.',
      'One file is offered as it is; several files, or any folder, are packed into one .zip that keeps the folders.',
      'The user gets a Download button in the chat, and finds it later in Manage → Files → Downloads; you get back',
      'where it was saved and what was left out (links inside folders, and the agent\'s own settings folder).',
      'Pass absolute paths. Write any files you want to include first, then call this once.',
    ].join(' '),
    input_schema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Absolute paths of the files and folders to include.',
        },
        name: {
          type: 'string',
          description: 'What the download is called. Leave it out to name it after what is in it. A zip gets .zip added.',
        },
      },
      required: ['paths'],
    },
  };
}

const folds = process.platform !== 'linux';
const same = (p) => (folds ? p.toLowerCase() : p);
const within = (p, root) => same(p) === same(root) || same(p).startsWith(same(root.endsWith(sep) ? root : `${root}${sep}`));

/**
 * What `pack_files` may not take: the agent's folder, less uploads, downloads
 * and run logs. Returns `(path) => boolean`, over real paths.
 */
export async function packGuard(home) {
  let root;
  try {
    root = await realpath(home);
  } catch {
    root = resolve(home);
  }
  const open = [UPLOADS_DIR, DOWNLOADS_DIR, RUN_LOGS_DIR].map((d) => join(root, d));
  // A handover a parent wrote (D525) is shown in its turn, wherever the
  // conversation folders are.
  return (path) => within(path, root) && !open.some((o) => within(path, o)) && !isHandoverPath(path);
}

const OWN_FOLDER = 'the agent\'s own folder, which holds its keys, sign-ins and settings';

/** A zip's name: the one asked for, with `.zip`; else after the one folder in it, or `files.zip`. */
export function zipName(asked, tops) {
  const wanted = typeof asked === 'string' ? displayName(asked.trim()) : '';
  if (wanted && wanted !== 'upload') return /\.zip$/i.test(wanted) ? wanted : `${wanted}.zip`;
  if (tops.length === 1) return `${tops[0]}.zip`;
  return 'files.zip';
}

/** One file's name: the one asked for, keeping the file's extension if it has none of its own. */
export function fileName(asked, path) {
  const own = basename(path) || 'file';
  const wanted = typeof asked === 'string' ? displayName(asked.trim()) : '';
  if (!wanted || wanted === 'upload') return own;
  return extname(wanted) ? wanted : `${wanted}${extname(own)}`;
}

/** `notes.txt`, then `notes (2).txt`: two top-level names that would land on one another. */
function uniqueTop(name, taken) {
  if (!taken.has(name.toLowerCase())) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n += 1) {
    const next = `${stem} (${n})${ext}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

/**
 * Every entry the zip will hold, in order, and every path left out with why.
 * Folders are walked without following links; the agent's folder and the
 * pack being written are passed over. Walked by real path, and a path left
 * out is said under the one the model asked for, so it reads as it wrote it.
 */
export async function walkEntries(tops, { blocked, part, signal }) {
  const entries = [];
  const skipped = [];
  const visit = async (path, shown, name, info) => {
    signal?.throwIfAborted();
    if (path === part) return;
    if (blocked(path)) {
      skipped.push({ path: shown, reason: OWN_FOLDER });
      return;
    }
    if (info.isSymbolicLink()) {
      skipped.push({ path: shown, reason: 'a link, not followed' });
      return;
    }
    if (info.isFile()) {
      entries.push({ kind: 'file', name, path, size: info.size, mtime: info.mtimeMs, mode: info.mode });
      return;
    }
    if (!info.isDirectory()) {
      skipped.push({ path: shown, reason: 'not a file or a folder' });
      return;
    }
    entries.push({ kind: 'dir', name, mtime: info.mtimeMs, mode: info.mode });
    let names;
    try {
      names = (await readdir(path)).sort((a, b) => a.localeCompare(b));
    } catch (err) {
      skipped.push({ path: shown, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
      return;
    }
    for (const child of names) {
      const at = join(path, child);
      let childInfo;
      try {
        childInfo = await lstat(at);
      } catch (err) {
        skipped.push({ path: join(shown, child), reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
        continue;
      }
      await visit(at, join(shown, child), `${name}/${child}`, childInfo);
    }
  };
  for (const top of tops) await visit(top.real, top.asked, top.name, top.info);
  return { entries, skipped };
}

/** Ticks of progress, at most once a `PACK_PROGRESS_MS`. */
function progress(onProgress, totals, now = Date.now) {
  let bytes = 0;
  let last = 0;
  return {
    add(n) {
      bytes += n;
      const t = now();
      if (t - last >= PACK_PROGRESS_MS) {
        last = t;
        onProgress({ bytes, ...totals });
      }
    },
    get bytes() { return bytes; },
  };
}

const refuse = (detail) => ({ payload: { status: 'refused', detail }, note: 'Nothing packed' });

/**
 * Pack what a call names, save it to `.aida/downloads/`, and say what
 * happened. Never throws: every failure is a payload with a `status` and a
 * `detail`, and nothing is left behind for one.
 *
 * Returns `{ payload, pack, note }`: `payload` for the model, `pack` for the
 * chat's card and the transcript, `note` for the card's line.
 */
export async function packFiles({ input, home, sessionId = null, signal, onProgress = () => {}, now = () => new Date() }) {
  const paths = input?.paths;
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return refuse('`paths` is a list of absolute paths of files or folders.');
  }
  const blocked = await packGuard(home);
  const tops = [];
  const taken = new Set();
  for (const raw of paths) {
    const asked = raw.trim();
    if (!isAbsolute(asked)) return refuse(`${asked} is not an absolute path.`);
    let real;
    let info;
    try {
      real = await realpath(asked);
      info = await stat(real);
    } catch {
      return refuse(`${asked} is not on this machine.`);
    }
    if (blocked(real)) return refuse(`${asked} is in ${OWN_FOLDER}, so it is not packed.`);
    if (!info.isFile() && !info.isDirectory()) return refuse(`${asked} is not a file or a folder.`);
    const name = uniqueTop(basename(real) || 'root', taken);
    taken.add(name.toLowerCase());
    tops.push({ asked, real, info, name });
  }

  const started = Date.now();
  const part = downloadPart(home);
  const sources = tops.map((t) => t.asked);
  const single = tops.length === 1 && tops[0].info.isFile();
  try {
    let kind;
    let name;
    let files;
    let skipped = [];
    if (single) {
      kind = 'file';
      name = fileName(input?.name, tops[0].real);
      files = 1;
      const ticks = progress(onProgress, { files: 1, totalFiles: 1, totalBytes: tops[0].info.size });
      async function* counted(stream) {
        for await (const chunk of stream) {
          ticks.add(chunk.length);
          yield chunk;
        }
      }
      await pipeline(createReadStream(tops[0].real), counted, createWriteStream(part, { flags: 'wx', mode: 0o600 }), { signal });
    } else {
      kind = 'zip';
      name = zipName(input?.name, tops.map((t) => t.name));
      const walked = await walkEntries(tops, { blocked, part, signal });
      skipped = walked.skipped;
      const fileEntries = walked.entries.filter((e) => e.kind === 'file');
      if (!walked.entries.length) {
        rmSync(part, { force: true });
        return refuse('There is nothing to pack: every path was left out.');
      }
      const totals = {
        totalFiles: fileEntries.length,
        totalBytes: fileEntries.reduce((sum, e) => sum + e.size, 0),
      };
      let done = 0;
      const ticks = progress((p) => onProgress({ ...p, files: done }), totals);
      const written = await writeZip({
        path: part,
        entries: walked.entries,
        signal,
        onBytes: (n) => ticks.add(n),
        onEntry: () => { done += 1; },
      });
      skipped = [...skipped, ...written.missing];
      files = done;
    }

    const { size: bytes } = await stat(part);
    const record = {
      sessionId, kind, files, bytes, skipped: skipped.length, sources,
    };
    const placed = await placeDownload({ home, part, name, record, at: now() });
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const pack = { stored: placed.stored, path: placed.path, name: placed.name, kind, files, bytes, skipped: skipped.length };
    return {
      payload: {
        status: 'created',
        path: placed.path,
        name: placed.name,
        kind,
        files,
        bytes,
        seconds,
        ...(skipped.length
          ? {
            skipped: skipped.slice(0, SKIPPED_LISTED),
            ...(skipped.length > SKIPPED_LISTED ? { skippedMore: skipped.length - SKIPPED_LISTED } : {}),
          }
          : {}),
        detail: 'The user can download it from the chat, or later from Manage → Files → Downloads.',
      },
      pack,
      note: kind === 'zip'
        ? `Packed ${files} ${files === 1 ? 'file' : 'files'} into ${placed.name}${skipped.length ? ` · ${skipped.length} left out` : ''}`
        : `Ready to download: ${placed.name}`,
    };
  } catch (err) {
    rmSync(part, { force: true });
    const stopped = signal?.aborted || err?.name === 'AbortError';
    return {
      payload: {
        status: stopped ? 'stopped' : 'failed',
        detail: stopped ? 'Stopped before the download was ready; nothing was kept.' : `Could not pack it: ${err?.message ?? String(err)}`,
      },
      note: stopped ? 'Stopped' : 'The download could not be made',
    };
  }
}
