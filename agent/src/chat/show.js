import { open, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';

import { packGuard, packOffered } from './pack.js';
import { previewType } from '../routes/files.js';
import { imageDimensions } from './image-dims.js';

/**
 * `show_files`: files on this machine, shown in the chat where they are (D392).
 *
 * Nothing is copied: the reply keeps a small record of each file — the path
 * asked for, the real path it was, its name, kind, type, size and time — and
 * the panel reads the file from where it is each time it draws it, through
 * routes that serve only a path a conversation recorded this way. A file
 * that cannot be read as it was then (moved, deleted, swapped for a link,
 * unreadable) is drawn as an empty, unloaded card.
 *
 * **The model never gets the contents.** It is told what was shown, so
 * showing a picture or a long log costs it nothing; it reads a file only when
 * the person ticks it for the next message, or asks.
 *
 * The rules `pack_files` keeps, kept here: offered only where the chat could
 * run commands (`packOffered`), and never a file in the agent's own folder
 * except uploads, downloads and run logs.
 */

export const SHOW_TOOL = 'show_files';
export { packOffered as showOffered };

/** Audio and video the panel plays, by extension and then by their first bytes. */
const MEDIA = {
  mp3: { type: 'audio/mpeg', magic: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  wav: { type: 'audio/wav', magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE' },
  ogg: { type: 'audio/ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  oga: { type: 'audio/ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  opus: { type: 'audio/ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  flac: { type: 'audio/flac', magic: (b) => b.subarray(0, 4).toString('latin1') === 'fLaC' },
  m4a: { type: 'audio/mp4', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  mp4: { type: 'video/mp4', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  m4v: { type: 'video/mp4', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  mov: { type: 'video/quicktime', magic: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  webm: { type: 'video/webm', magic: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  ogv: { type: 'video/ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
};

/**
 * What a file is to the panel, from its name and its first bytes:
 * `{ kind, mediaType }`, kind one of `image`, `text`, `pdf`, `audio`,
 * `video` or `file` (shown as a card only). Text is always `text/plain`, so
 * an `.html` or an `.svg` is shown as its source, never run.
 */
export function kindOf(path, head) {
  const ext = extname(path).replace(/^\./, '').toLowerCase();
  if (ext === 'pdf') return head.subarray(0, 5).toString('latin1') === '%PDF-' ? { kind: 'pdf', mediaType: 'application/pdf' } : { kind: 'file', mediaType: null };
  if (MEDIA[ext]) {
    return MEDIA[ext].magic(head)
      ? { kind: MEDIA[ext].type.split('/')[0], mediaType: MEDIA[ext].type }
      : { kind: 'file', mediaType: null };
  }
  const type = previewType(path, head);
  if (!type) return { kind: 'file', mediaType: null };
  return type.startsWith('image/') ? { kind: 'image', mediaType: type } : { kind: 'text', mediaType: 'text/plain; charset=utf-8' };
}

/** How far into a picture its size is looked for (D417): a JPEG's can follow a large EXIF block. */
const DIMS_BYTES = 1024 * 1024;

async function headOf(path, size = 8192) {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function showTool() {
  return {
    name: SHOW_TOOL,
    description: [
      'Show files on this machine to the user, inside the chat: pictures drawn, text and code in a fold, PDFs, audio',
      'and video playable, anything else as a card to download. Use it when the user asks to see a file, or when',
      'showing one is the answer (a chart or a report a command just made).',
      'You are told what was shown, never its contents: showing costs you nothing, and you have not seen it.',
      'Do not describe what is in it. If the user asks you to work on it, read it then with a shell command;',
      'the user can also tick it to send it with their next message.',
      'Pass absolute paths of files (not folders; pack_files makes a folder into a download).',
    ].join(' '),
    input_schema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Absolute paths of the files to show.',
        },
        note: { type: 'string', description: 'A line shown above them, if they need one.' },
      },
      required: ['paths'],
    },
  };
}

const NOTE_MAX = 500;

/**
 * Look at what a call names and say what will be shown. Reads only each
 * file's first 8 KB, to know its kind; never hands anything of it back.
 *
 * Returns `{ payload, shown, note }`. `shown` is `{ note?, files: [record] }`,
 * each record `{ path, real, name, kind, mediaType, bytes, at }`. Never
 * throws.
 */
export async function showFiles({ input, home }) {
  const paths = input?.paths;
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return { payload: { status: 'refused', detail: '`paths` is a list of absolute paths of files.' }, note: 'Nothing shown' };
  }
  const blocked = await packGuard(home);
  const files = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of paths) {
    const asked = raw.trim();
    if (seen.has(asked)) continue;
    seen.add(asked);
    if (!isAbsolute(asked)) {
      skipped.push({ path: asked, reason: 'not an absolute path' });
      continue;
    }
    let real;
    let info;
    try {
      real = await realpath(asked);
      info = await stat(real);
    } catch {
      skipped.push({ path: asked, reason: 'not on this machine' });
      continue;
    }
    if (blocked(real)) {
      skipped.push({ path: asked, reason: 'in the agent\'s own folder, which holds its keys, sign-ins and settings' });
      continue;
    }
    if (info.isDirectory()) {
      skipped.push({ path: asked, reason: 'a folder; pack_files makes one into a download' });
      continue;
    }
    if (!info.isFile()) {
      skipped.push({ path: asked, reason: 'not a file' });
      continue;
    }
    let head;
    try {
      head = await headOf(real);
    } catch (err) {
      skipped.push({ path: asked, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
      continue;
    }
    const { kind, mediaType } = kindOf(real, head);
    // A picture's width and height (D417), for its card and for the model.
    let dims = null;
    if (kind === 'image') {
      dims = imageDimensions(head);
      if (!dims && info.size > head.length) dims = imageDimensions(await headOf(real, Math.min(info.size, DIMS_BYTES)).catch(() => head));
    }
    files.push({
      path: asked, real, name: basename(asked), kind, mediaType, bytes: info.size, at: Math.round(info.mtimeMs),
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    });
  }
  if (!files.length) {
    return {
      payload: { status: 'refused', detail: 'Nothing could be shown.', skipped },
      note: 'Nothing shown',
    };
  }
  const note = typeof input?.note === 'string' && input.note.trim() ? input.note.trim().slice(0, NOTE_MAX) : null;
  return {
    payload: {
      status: 'shown',
      files: files.map(({ path, name, kind, bytes, width, height }) => ({ path, name, kind, bytes, ...(width ? { width, height } : {}) })),
      ...(skipped.length ? { skipped } : {}),
      detail: 'The user sees these in the chat. You have not seen their contents: do not describe them. '
        + 'Read one with a shell command only if the user asks you to work on it.',
    },
    shown: { ...(note ? { note } : {}), files },
    note: `Showed ${files.length === 1 ? files[0].name : `${files.length} files`}${skipped.length ? ` · ${skipped.length} not shown` : ''}`,
  };
}

/**
 * Shown files of a conversation still in a turn, before its message is on the
 * disk: the panel asks for a card's bytes the moment the call ends, and the
 * scribe saves a beat later. `sessionId → Map(path → record)`.
 */
const recent = new Map();
const RECENT_PER_SESSION = 500;

export function rememberShown(sessionId, records) {
  if (!sessionId || !Array.isArray(records)) return;
  const mine = recent.get(sessionId) ?? new Map();
  for (const r of records) {
    mine.delete(r.path);
    mine.set(r.path, r);
  }
  while (mine.size > RECENT_PER_SESSION) mine.delete(mine.keys().next().value);
  recent.set(sessionId, mine);
}

/**
 * The record a conversation keeps for a path it showed, or null: from a turn
 * still writing, else from its transcript. The newest wins.
 */
export function shownRecord(ctx, sessionId, path) {
  if (typeof path !== 'string' || !path) return null;
  const live = recent.get(sessionId)?.get(path);
  if (live) return live;
  const messages = ctx.sessions?.get?.(sessionId)?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    for (const run of messages[i]?.tools ?? []) {
      const found = (run?.shown?.files ?? []).find((f) => f?.path === path);
      if (found && typeof found.real === 'string') return found;
    }
  }
  return null;
}

/**
 * Open a shown file as it is now, if it is still the file that was shown:
 * the path still resolves to the same real path, that is a regular file, and
 * it is not in the agent's own folder. Resolves to `{ real, info }`, or
 * `{ unloaded: why }`.
 */
export async function reachShown(record, home) {
  let real;
  let info;
  try {
    real = await realpath(record.path);
    info = await stat(real);
  } catch {
    return { unloaded: 'It is no longer there: moved or deleted.' };
  }
  if (real !== record.real) return { unloaded: 'It is no longer the file that was shown: the path now leads elsewhere.' };
  if (!info.isFile()) return { unloaded: 'It is no longer a file.' };
  if ((await packGuard(home))(real)) return { unloaded: 'It is in the agent\'s own folder.' };
  return { real, info };
}
