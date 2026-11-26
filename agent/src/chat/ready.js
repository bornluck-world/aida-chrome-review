import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { imageTypeOf, pictureFinder } from './images.js';
import { imageDimensions } from './image-dims.js';
import { canSee } from './show.js';
import { pictureLimits, pictureTooLarge, sizeWords } from './picture-limits.js';
import { nameOf, recordUsedImages } from '../images-used.js';

/**
 * `ready_images`: pictures sent to the chat's own model to look at, in the
 * same turn (D429).
 *
 * The model calls it when what the user asks needs it to see pictures: the
 * pictures come back with the result, as `show_files`' `see` sends them
 * (D418), and each provider takes them its own way. Up to 100 at once, each as
 * it is: nothing is made smaller or converted, so one past this chat's
 * model's limits (`picture-limits.js`) is not sent, and the model is told why.
 *
 * From the places `generate_image` takes pictures from (`pictureFinder`): the
 * user's uploads and attached pictures, pictures made here, and the chat's
 * working folder. Never any other file on the machine.
 *
 * The chat shows them as a strip of cards marked "Sent for 1 turn" (the shown
 * files' cards, D392), and Manage → Image lists each, tagged where it came
 * from (D428).
 */

export const READY_TOOL = 'ready_images';
/** As many as one call sends: Claude's own cap on pictures a request. */
export const READY_MAX = 100;

/** Where the chat's model reads pictures and can call a tool. */
export function readyOffered(provider) {
  if (!provider?.supportsTools) return { offered: false, reason: 'no_tools' };
  if (!canSee(provider)) return { offered: false, reason: 'blind' };
  return { offered: true };
}

/** The tool, with this chat's model's limits said, and the chat's own pictures listed by path. */
export function readyTool({ provider = null, pictures = [] } = {}) {
  const limits = pictureLimits(provider);
  const side = limits.maxSide ? `, ${limits.maxSide} px a side (${limits.manySide} px when more than ${limits.manyOver} go at once)` : '';
  const listed = pictures.length
    ? [
      '\n\nPictures in this conversation, newest first:',
      ...pictures.map((p) => `\n- ${p.path}${p.name ? ` (${p.name})` : ''} — ${p.from === 'made' ? 'made by generate_image' : 'attached by the user'}`),
    ].join('')
    : '';
  return {
    name: READY_TOOL,
    description: [
      'Send pictures to yourself to look at, now, in this turn. Call it when what the user asks needs you to see',
      'pictures: to look at, describe, compare, check, read the text in, or work from them. They come with the result.',
      `Up to ${READY_MAX} at once. Each goes as it is, never made smaller or converted: PNG, JPEG, WebP or GIF, at most`,
      `${sizeWords(limits.perPicture)} each${side}, ${sizeWords(limits.total)} together; one past that is not sent and you are told why.`,
      'From the user\'s uploads and attached pictures, pictures made here, and this chat\'s working folder: pass their',
      'paths, or file names. Later turns have only their paths: call it again to look again.',
      'The user sees them in the chat as pictures you were sent.',
    ].join(' ') + listed,
    input_schema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: READY_MAX,
          description: 'Paths (or file names) of the pictures to look at, in the order to see them.',
        },
      },
      required: ['paths'],
    },
  };
}

const no = (detail) => ({ payload: { status: 'refused', detail }, note: 'No pictures sent' });

/**
 * Read the pictures a call names and say what is sent. Returns `{ payload,
 * shown, note, images }`: `images` (`{ path, mediaType, data }`) ride on the
 * result to the model only; `shown` is the cards' record, as `show_files`
 * keeps it, every one `seen`. Never throws.
 */
export async function readyImages({ input, home, provider = null, workdir = null, attached = [], sessionId = null, board = null }) {
  const paths = input?.paths;
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return no('`paths` is a list of the pictures\' paths or file names.');
  }
  const asked = [...new Set(paths.map((p) => p.trim()))];
  if (asked.length > READY_MAX) return no(`At most ${READY_MAX} pictures at once; send the rest in another call.`);
  const finder = await pictureFinder(home, { workdir, attached, board });
  if (finder.none) return no('There are no pictures to send yet.');
  const limits = pictureLimits(provider);

  // Found and sized first, nothing read, so the count a limit depends on is known.
  const found = [];
  const notSent = [];
  for (const path of asked) {
    const where = await finder.find(path);
    if (where.refused) { notSent.push({ path, reason: where.refused }); continue; }
    let info;
    try {
      info = await stat(where.real);
    } catch (err) {
      notSent.push({ path, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
      continue;
    }
    if (!info.isFile()) { notSent.push({ path, reason: 'not a file' }); continue; }
    if (info.size > limits.perPicture) { notSent.push({ path, reason: pictureTooLarge(limits, { bytes: info.size }) }); continue; }
    found.push({ path, ...where, size: info.size, at: Math.round(info.mtimeMs) });
  }

  // Then read in order, while they fit together: one that would not is not read.
  const sent = [];
  let total = 0;
  for (const f of found) {
    if (total + f.size > limits.total) {
      notSent.push({ path: f.path, reason: `the pictures before it come to ${sizeWords(total)}, and with it they would be over the ${sizeWords(limits.total)} this chat's model takes at once; send it in another call` });
      continue;
    }
    let bytes;
    try {
      bytes = await readFile(f.real);
    } catch (err) {
      notSent.push({ path: f.path, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
      continue;
    }
    const mediaType = imageTypeOf(bytes.subarray(0, 16));
    if (!mediaType) { notSent.push({ path: f.path, reason: 'not a PNG, JPEG, WebP or GIF picture' }); continue; }
    const dims = imageDimensions(bytes);
    const why = pictureTooLarge(limits, { bytes: bytes.length, width: dims?.width, height: dims?.height }, { count: found.length });
    if (why) { notSent.push({ path: f.path, reason: why }); continue; }
    total += bytes.length;
    sent.push({ ...f, bytes, mediaType, dims });
  }
  if (!sent.length) {
    return { payload: { status: 'refused', detail: 'No picture could be sent.', notSent }, note: 'No pictures sent' };
  }

  recordUsedImages(home, sent.map((f) => ({
    real: f.real, origin: f.origin, mediaType: f.mediaType, bytes: f.bytes.length, ...(f.dims ?? {}),
  })), { sessionId });
  const files = sent.map((f) => ({
    // The name it is known by: an upload's own, not the name it was stored under.
    // The card's path is where it was found when it was asked for by a bare
    // name (D485): a name alone was read against the agent's folder later.
    path: isAbsolute(f.path) ? f.path : f.real, real: f.real, name: nameOf(f.real, f.origin, home), kind: 'image', mediaType: f.mediaType, bytes: f.bytes.length, at: f.at,
    ...(f.dims ? { width: f.dims.width, height: f.dims.height } : {}),
    seen: true,
  }));
  return {
    images: sent.map((f) => ({ path: f.path, mediaType: f.mediaType, data: f.bytes.toString('base64') })),
    payload: {
      status: 'sent',
      // By the name it asked for, as `images` are.
      sent: files.map(({ bytes, width, height }, i) => ({ path: sent[i].path, bytes, ...(width ? { width, height } : {}) })),
      ...(notSent.length ? { notSent } : {}),
      detail: 'The pictures in `sent` come with this result, in that order, for this turn only: look at them now. '
        + 'Later turns have only their paths. The user sees them in the chat.',
    },
    shown: { note: 'Ready for the model', files },
    note: `Sent ${sent.length === 1 ? files[0].name : `${sent.length} pictures`} to the model`
      + `${notSent.length ? ` · ${notSent.length} not sent` : ''}`,
  };
}
