import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';

import { packGuard, packOffered } from './pack.js';
import { previewType } from '../routes/files.js';
import { imageDimensions } from './image-dims.js';
import { pictureLimits, pictureTooLarge, sizeWords } from './picture-limits.js';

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
 * **The model gets no contents unless it asks to see** (D418). It is told
 * what was shown, so showing a picture or a long log costs it nothing. With
 * `see: true` the pictures among the files are sent to it with the result, so
 * it looks at them in the same turn: the model decides, from what the user
 * asked, which pictures it needs to see. Only where its model reads pictures
 * (`canSee`), at most four, 5 MB each; a text file it reads with a command.
 *
 * The rules `pack_files` keeps, kept here: offered only where the chat could
 * run commands (`packOffered`), and never a file in the agent's own folder
 * except uploads, downloads and run logs.
 */

export const SHOW_TOOL = 'show_files';
export { packOffered as showOffered };

/**
 * Pictures one call may see (D418). How large each may be is the chat's
 * model's own limit since D429 (`picture-limits.js`): it was 5 MB of file for
 * all, which Claude refuses past about 3.75 MB, as it counts the encoded size.
 */
export const SEE_MAX = 4;
/** The picture types every vendor that reads pictures takes. */
const SEE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** Chat providers that read pictures whatever the model; another says so itself (`takesImages`). */
const SEEING_TYPES = new Set(['claude', 'anthropic', 'codex', 'codex-key', 'antigravity', 'antigravity-cli', 'gemini-key']);

/** Whether this chat's model reads pictures, which `see` needs (D418). A local model does not. */
export function canSee(provider) {
  if (!provider) return false;
  if (typeof provider.takesImages === 'boolean') return provider.takesImages;
  return SEEING_TYPES.has(provider.type);
}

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

/**
 * The tool. With `see` (D418), where this chat's model reads pictures, it can
 * also look at the pictures it shows; `pictures`, the chat's own, are listed
 * by path so it can name the one the user means.
 */
export function showTool({ see = false, pictures = [], limits = pictureLimits(null) } = {}) {
  const listed = see && pictures.length
    ? [
      '\n\nPictures in this conversation, newest first:',
      ...pictures.map((p) => `\n- ${p.path}${p.name ? ` (${p.name})` : ''} — ${p.from === 'made' ? 'made by generate_image' : 'attached by the user'}`),
    ].join('')
    : '';
  return {
    name: SHOW_TOOL,
    description: [
      'Show files on this machine to the user, inside the chat: pictures drawn, text and code in a fold, PDFs, audio',
      'and video playable, anything else as a card to download. Use it when the user asks to see a file, or when',
      'showing one is the answer (a chart or a report a command just made).',
      ...(see
        ? [
          'Without `see` you are told what was shown, never its contents: showing costs you nothing, and you have not seen it.',
          `Set \`see\` to true to look at the pictures yourself, in this turn: up to ${SEE_MAX}, ${sizeWords(limits.perPicture)} each.`,
          'Decide from what the user asks: when they want you to look at, describe, compare, check, read the text in,',
          'or work from a picture, show it with `see`; when they only want it shown, leave `see` out.',
          'A picture you saw is sent with this result only; later turns have its path, so ask again to look again.',
          'Other files are never sent: read a text file with a shell command.',
        ]
        : [
          'You are told what was shown, never its contents: showing costs you nothing, and you have not seen it.',
          'Do not describe what is in it. If the user asks you to work on it, read it then with a shell command;',
          'the user can also tick it to send it with their next message.',
        ]),
      'Pass absolute paths of files (not folders; pack_files makes a folder into a download).',
    ].join(' ') + listed,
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
        ...(see
          ? { see: { type: 'boolean', description: `Also send you the pictures among them, to look at now (up to ${SEE_MAX}). Leave it out to only show them.` } }
          : {}),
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
 * Returns `{ payload, shown, note, images }`. `shown` is `{ note?, files:
 * [record] }`, each record `{ path, real, name, kind, mediaType, bytes, at }`
 * and `seen: true` on a picture the model was sent. `images` are those
 * pictures, `{ path, mediaType, data }` in base64, for the tool's result
 * (D418): only when `see` was asked and `canSee` is true here. Never throws.
 */
export async function showFiles({ input, home, canSee: seeing = false, limits = pictureLimits(null) }) {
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
  // The pictures the model asked to see (D418), read whole, in the order named.
  const images = [];
  const notSeen = [];
  if (input?.see === true) {
    for (const f of files) {
      if (f.kind !== 'image') continue;
      const why = !seeing ? 'this chat\'s model does not read pictures'
        : images.length >= SEE_MAX ? `at most ${SEE_MAX} pictures are sent at once`
          : !SEE_TYPES.has(f.mediaType) ? 'only PNG, JPEG, WebP and GIF are sent'
            : pictureTooLarge(limits, f, { count: SEE_MAX });
      if (why) { notSeen.push({ path: f.path, reason: why }); continue; }
      try {
        const data = await readFile(f.real);
        images.push({ path: f.path, mediaType: f.mediaType, data: data.toString('base64') });
        f.seen = true;
      } catch (err) {
        notSeen.push({ path: f.path, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
      }
    }
  }
  const seenPaths = images.map((i) => i.path);
  return {
    ...(images.length ? { images } : {}),
    payload: {
      status: 'shown',
      files: files.map(({ path, name, kind, bytes, width, height }) => ({ path, name, kind, bytes, ...(width ? { width, height } : {}) })),
      ...(skipped.length ? { skipped } : {}),
      ...(seenPaths.length ? { seen: seenPaths } : {}),
      ...(notSeen.length ? { notSeen } : {}),
      detail: seenPaths.length
        ? `The user sees these in the chat. You can see the pictures in \`seen\`: they come with this result, for this turn only; `
          + 'later turns have only their paths. You have not seen the other files.'
        : 'The user sees these in the chat. You have not seen their contents: do not describe them. '
          + 'Read one with a shell command only if the user asks you to work on it.',
    },
    shown: { ...(note ? { note } : {}), files },
    note: `Showed ${files.length === 1 ? files[0].name : `${files.length} files`}${seenPaths.length ? ` · saw ${seenPaths.length === 1 ? 'it' : seenPaths.length}` : ''}`
      + `${skipped.length ? ` · ${skipped.length} not shown` : ''}`,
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
  const look = (messages) => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      for (const run of messages[i]?.tools ?? []) {
        const found = (run?.shown?.files ?? []).find((f) => f?.path === path);
        if (found && typeof found.real === 'string') return found;
      }
    }
    return null;
  };
  // Then the messages moved to the `.jsonl` (D583), for a card in a loaded one.
  return look(ctx.sessions?.get?.(sessionId)?.messages ?? [])
    ?? look(ctx.sessions?.allMovedLines?.(sessionId) ?? []);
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
  // `ready_images` takes a bare file name, found in the chat's working
  // folder, and kept that name as the path until D498: read against the
  // agent's own folder, it was never there. Such a record is checked at the
  // real path it was found at.
  const where = isAbsolute(record.path) ? record.path : record.real;
  try {
    if (typeof where !== 'string' || !isAbsolute(where)) throw new Error('no path');
    real = await realpath(where);
    info = await stat(real);
  } catch {
    return { unloaded: 'It is no longer there: moved or deleted.' };
  }
  if (real !== record.real) return { unloaded: 'It is no longer the file that was shown: the path now leads elsewhere.' };
  if (!info.isFile()) return { unloaded: 'It is no longer a file.' };
  if ((await packGuard(home))(real)) return { unloaded: 'It is in the agent\'s own folder.' };
  return { real, info };
}
