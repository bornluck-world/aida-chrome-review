import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';

import { UPLOADS_DIR } from '../uploads.js';
import { DOWNLOADS_DIR, saveDownload } from '../downloads.js';
import { KEY_TYPES } from '../providers/api-keys.js';

/**
 * `generate_image`: a picture made by the conversation's own subscription (D378).
 *
 * Neither chat model draws. The Codex and Antigravity clients each give their
 * model a tool and make the picture themselves, with a second call to an image
 * endpoint (docs/image-generation-findings.md). This is that tool for AIDA: the
 * provider's `generateImage` makes the call with its own sign-in, and this
 * saves what comes back to `.aida/downloads/`, where Manage → Files →
 * Downloads lists it with the conversation that made it (D396). It was
 * `uploads/` before; a picture made then stays there and is drawn from there.
 *
 * The model gets the path back, not the picture: a picture costs input tokens
 * on every later request it stays in. Which pictures it sees is the person's
 * choice, by the tick on each one in the panel, for the next message only.
 */

export const IMAGE_TOOL = 'generate_image';

/** The shapes both backends take; Gemini takes more, Codex fewer (see `codexImageSize`). */
export const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];

/**
 * As many as a call may name (D409; was 5, the Codex client's own cap). The
 * backends have their own limits and a call past one is refused by it, in
 * words the model reads.
 */
export const MAX_REFERENCES = 100;
export const REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
/** All of a call's pictures together: they are held in memory and sent in one body (D409). */
export const REFERENCES_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const PROMPT_MAX = 8_000;

/** Whether this conversation's model can be offered the tool: its provider can make one. */
export function canMakeImages(provider) {
  return typeof provider?.generateImage === 'function';
}

/**
 * Whether a conversation is offered `generate_image`, and who draws (D385).
 *
 * A chat's Settings say: `null` (Default) — the chat model's own provider
 * draws, a key with the first picture model ticked on it; `'off'`; or
 * `{ provider, model }` — that key's picture model, ticked on its card,
 * whatever model is chatting. Either way the chatting model has to call tools.
 *
 * Returns `{ offered, setting, provider, label, model, reason }`, and
 * `imageProvider`, the provider to call, when offered. `reason` says why not:
 * `off`, `no_model`, `no_tools`, `cannot_draw`, `none_ticked`, `gone`,
 * `unticked`.
 */
export function pictureRoute(ctx, session, provider) {
  const chosen = session?.imageModel ?? null;
  if (chosen === 'off') return { offered: false, setting: 'off', reason: 'off' };
  const setting = chosen ? 'model' : 'default';
  if (!provider) return { offered: false, setting, reason: 'no_model' };
  if (!provider.supportsTools) return { offered: false, setting, reason: 'no_tools' };
  const said = (p) => ({ provider: p.name, label: p.label ?? p.name, type: p.type });
  if (chosen) {
    let target = null;
    try { target = ctx.providers?.resolve?.(chosen.provider) ?? null; } catch { target = null; }
    const asked = { provider: chosen.provider, label: target?.label ?? chosen.provider, model: chosen.model };
    if (!target || !canMakeImages(target) || typeof target.pictureModels !== 'function') {
      return { offered: false, setting, ...asked, reason: 'gone' };
    }
    if (!target.pictureModels().includes(chosen.model)) return { offered: false, setting, ...asked, reason: 'unticked' };
    return { offered: true, setting, ...said(target), model: chosen.model, imageProvider: target };
  }
  if (!canMakeImages(provider)) return { offered: false, setting, ...said(provider), reason: 'cannot_draw' };
  if (KEY_TYPES.has(provider.type)) {
    const model = provider.pictureModels?.()[0] ?? null;
    if (!model) return { offered: false, setting, ...said(provider), reason: 'none_ticked' };
    return { offered: true, setting, ...said(provider), model, imageProvider: provider };
  }
  // A subscription draws with its own picture model, which it names itself.
  return { offered: true, setting, ...said(provider), model: null, imageProvider: provider };
}

/** The route as the panel is told it: no provider object. */
export function pictureStatus(route) {
  const { imageProvider, ...said } = route;
  return said;
}

/** How many of a conversation's pictures the tool lists, newest first (D408). */
export const LISTED_PICTURES = 8;

const PICTURE_PATH = /\.(?:png|jpe?g|webp|gif)$/i;

/** A message's words, whether its content is a string or parts. */
function wordsOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n');
}

/**
 * The pictures a conversation holds, newest first, for `reference_images` (D408).
 *
 * Attached ones from the line the panel writes beside a picture — `Image on
 * this machine: <path> (<name>) · <size>` — or a file line naming a picture;
 * made ones from the run record of `generate_image`. The picture itself is
 * spent after the message it came with, so a model asked several turns later
 * to "change it" has only that line, far back. Listing them in the tool puts
 * the path in front of it at the moment it calls.
 */
export function conversationPictures(session, limit = LISTED_PICTURES) {
  const out = [];
  const seen = new Set();
  const add = (path, name, from) => {
    const p = String(path ?? '').trim();
    if (!p || !PICTURE_PATH.test(p) || seen.has(p)) return;
    seen.add(p);
    out.push({ path: p, ...(name ? { name } : {}), from });
  };
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const m = messages[i];
    if (m?.role === 'assistant') {
      const tools = Array.isArray(m.tools) ? m.tools : [];
      for (let j = tools.length - 1; j >= 0; j -= 1) {
        const image = tools[j]?.image;
        if (image?.path) add(image.path, image.name ?? null, 'made');
      }
    } else if (m?.role === 'user') {
      const lines = wordsOf(m.content).split(/\r?\n/).reverse();
      for (const line of lines) {
        const said = /^(?:Image|File) on this machine: (.+?)(?: \(([^)]*)\))? · /.exec(line.trim());
        if (said) add(said[1], said[2] ?? null, 'attached');
      }
    }
  }
  return out.slice(0, limit);
}

/**
 * The tool as the model is told it. `transparent_background` only where the
 * backend has one (Codex, and an OpenAI key); Gemini has no such switch.
 *
 * `pictures`, from `conversationPictures`, are listed at the end (D408): a
 * picture plus a prompt is the tool's other half, and a model that has to dig
 * a path out of an old message draws from the words alone instead.
 */
export function imageTool(provider, { pictures = [] } = {}) {
  // Both OpenAI paths take it: a Codex sign-in and a platform key (D379).
  const transparent = provider?.type === 'codex' || provider?.type === 'codex-key';
  const listed = pictures.length
    ? [
      '\n\nPictures in this conversation, newest first. Pass a path in `reference_images` to use it:',
      ...pictures.map((p) => `\n- ${p.path}${p.name ? ` (${p.name})` : ''} — ${p.from === 'made' ? 'made by generate_image' : 'attached by the user'}`),
    ].join('')
    : '';
  return {
    name: IMAGE_TOOL,
    description: [
      'Make a picture. Two ways: from a prompt alone, or from pictures plus a prompt — change a picture, restyle it,',
      'put its subject in a new scene, combine several, or take after one.',
      'Use it when the user asks for an image, illustration, icon, logo, photo-like scene, poster, comic or any',
      'other picture, or to change one.',
      'When the user attached a picture, or speaks of one ("this", "it", "the photo", "the last one", "like that"),',
      'pass its path in `reference_images`; without it the image model never sees the picture and draws from your words alone.',
      'Pictures the user attached in this chat, made ones (downloads folder), uploads, and pictures in this chat\'s',
      'working folder can be used; a path or just its file name both work.',
      'The picture is shown to the user in the chat as soon as it is made; you get back its path on this machine,',
      'not the picture itself, so describe what you asked for rather than what you see.',
      'Write the prompt in full: subject, style, composition, colours, any text to show; with a reference, say what to keep and what to change.',
      'It takes up to about two minutes. Make one call per picture asked for; do not call again for the same',
      'picture unless the user asks for another try.',
    ].join(' ') + listed,
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, or what to change in the reference pictures.' },
        aspect_ratio: {
          type: 'string',
          enum: ASPECT_RATIOS,
          description: 'The shape. Leave it out to let the image model choose.',
        },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          maxItems: MAX_REFERENCES,
          description: `Up to ${MAX_REFERENCES} pictures to change or to take after, by path or file name.`,
        },
        ...(transparent
          ? { transparent_background: { type: 'boolean', description: 'A transparent background, for a cutout or an icon.' } }
          : {}),
        ...(takesMask(provider)
          ? {
            mask_image: {
              type: 'string',
              description: 'Optional: a PNG the size of the first reference picture, transparent where that picture is to be redrawn'
                + ' and opaque where it is kept, by path or file name. Needs `reference_images`.',
            },
          }
          : {}),
      },
      required: ['prompt'],
    },
  };
}

/**
 * Whether the drawing provider takes a mask (D410): an OpenAI key, whose
 * `/v1/images/edits` documents one. The Codex sign-in's endpoint is
 * unmeasured and Gemini has none.
 */
export function takesMask(provider) {
  return provider?.type === 'codex-key';
}

/** A PNG's width and height from its header, or null. */
export function pngSize(bytes) {
  if (imageTypeOf(bytes) !== 'image/png' || bytes.length < 24) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Whether a PNG can be transparent: an alpha channel (colour types 4, 6) or a `tRNS` chunk. */
export function pngHasAlpha(bytes) {
  if (imageTypeOf(bytes) !== 'image/png' || bytes.length < 26) return false;
  return bytes[25] === 4 || bytes[25] === 6 || bytes.includes(Buffer.from('tRNS', 'latin1'));
}

/**
 * The mask a call names (D410), read by the rules a reference is, and checked
 * against the first reference: a PNG that can be transparent, and the same
 * size when that picture is a PNG too (another kind is left to OpenAI).
 */
export async function readMask(path, references, home, opts = {}) {
  if (path === undefined || path === null) return { mask: null };
  if (typeof path !== 'string' || !path.trim()) return { refused: '`mask_image` is a path.' };
  if (!references.length) return { refused: 'A mask needs a picture to edit: pass one in `reference_images`.' };
  const read = await readReferences([path], home, opts);
  if (read.refused) return { refused: read.refused.replace('reference pictures', 'mask') };
  const [mask] = read.references;
  const bytes = Buffer.from(mask.data, 'base64');
  if (mask.mediaType !== 'image/png') return { refused: `${mask.path} is not a PNG; a mask has to be one.` };
  if (!pngHasAlpha(bytes)) {
    return { refused: `${mask.path} has no transparency; a mask is transparent where the picture is to be redrawn.` };
  }
  const first = pngSize(Buffer.from(references[0].data, 'base64'));
  const own = pngSize(bytes);
  if (first && own && (first.width !== own.width || first.height !== own.height)) {
    return {
      refused: `The mask is ${own.width}×${own.height} and the first reference picture ${first.width}×${first.height}; they have to be the same size.`,
    };
  }
  return { mask };
}

/** A picture's type from its first bytes, or null for anything that is not one the backends take. */
export function imageTypeOf(head) {
  if (head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head.length >= 4 && head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  return null;
}

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/**
 * The pictures a call names, read for the backend.
 *
 * Only from `.aida/uploads/` or `.aida/downloads/`, after following links:
 * the tool sends what it reads to the vendor, and a path the model writes must
 * not be a way to send any file on the machine there. Those two hold both
 * kinds a person means: a picture they attached, and one made here (D396).
 * Returns `{ refused }` with the reason instead of throwing, since a refusal
 * is the model's to read.
 *
 * Since D408 also the conversation's own working folder (`workdir`), where
 * its shell works, and any picture the person attached in it (`attached`,
 * the paths `conversationPictures` read from their lines) wherever it is:
 * attaching it was the person choosing it.
 */
export async function readReferences(paths, home, { workdir = null, attached = [] } = {}) {
  if (paths === undefined || paths === null) return { references: [] };
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return { refused: '`reference_images` is a list of paths.' };
  }
  if (paths.length > MAX_REFERENCES) return { refused: `At most ${MAX_REFERENCES} reference pictures.` };
  const roots = [];
  for (const dir of [join(home, UPLOADS_DIR), join(home, DOWNLOADS_DIR), ...(workdir ? [workdir] : [])]) {
    try {
      roots.push(await realpath(dir));
    } catch { /* not made yet */ }
  }
  const chosen = new Map();
  for (const p of attached) {
    try {
      chosen.set(await realpath(p), p);
    } catch { /* gone since */ }
  }
  if (!roots.length && !chosen.size) return { refused: 'There are no saved pictures to use yet.' };
  const references = [];
  let total = 0;
  for (const raw of paths) {
    const asked = raw.trim();
    // A path as written, or a bare file name (D408), looked for in the
    // folders and among the attached pictures, nowhere else: a model often
    // gives the name it saw.
    const tries = isAbsolute(asked)
      ? [asked]
      : [
        ...roots.map((root) => join(root, basename(asked))),
        ...[...chosen.keys()].filter((p) => basename(p) === basename(asked)),
      ];
    let real = null;
    for (const at of tries) {
      try {
        real = await realpath(at);
        break;
      } catch { /* the next */ }
    }
    if (!real) return { refused: `${asked} is not on this machine.` };
    if (!chosen.has(real) && !roots.some((root) => real.startsWith(`${root}${sep}`))) {
      return { refused: `${asked} is not a picture attached in this chat, nor in the agent's uploads, downloads or this chat's working folder, so it cannot be used. Attach it in the chat first.` };
    }
    const info = await stat(real);
    if (!info.isFile()) return { refused: `${asked} is not a file.` };
    if (info.size > REFERENCE_MAX_BYTES) return { refused: `${asked} is over ${REFERENCE_MAX_BYTES / 1048576} MB.` };
    total += info.size;
    if (total > REFERENCES_MAX_TOTAL_BYTES) {
      return { refused: `The reference pictures come to over ${REFERENCES_MAX_TOTAL_BYTES / 1048576} MB together; use fewer.` };
    }
    const bytes = await readFile(real);
    const mediaType = imageTypeOf(bytes.subarray(0, 16));
    if (!mediaType) return { refused: `${asked} is not a PNG, JPEG, WebP or GIF picture.` };
    references.push({ path: asked, mediaType, data: bytes.toString('base64') });
  }
  return { references };
}

/** A file name from the prompt: its first words, plain, or `image`. */
export function imageFileName(prompt, mediaType) {
  const words = String(prompt ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  return `${words || 'image'}.${EXTENSIONS[mediaType] ?? 'png'}`;
}

/**
 * Make one picture for a call, save it, and say what happened.
 *
 * Returns `{ payload, image, note }`: `payload` is what the model reads,
 * `image` what the run carries for the panel to draw, `note` the card's line.
 * Never throws; every failure is a payload with a `status` and a `detail`.
 */
export async function makeImage({ provider, input, signal, home, model = null, sessionId = null, workdir = null, attached = [] }) {
  if (!canMakeImages(provider)) {
    return { payload: { status: 'refused', detail: 'This conversation\'s model cannot make pictures.' }, note: 'No picture' };
  }
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) return { payload: { status: 'refused', detail: 'Say what to draw in `prompt`.' }, note: 'No picture' };
  if (prompt.length > PROMPT_MAX) {
    return { payload: { status: 'refused', detail: `The prompt is over ${PROMPT_MAX} characters.` }, note: 'No picture' };
  }
  const aspectRatio = input?.aspect_ratio ?? null;
  if (aspectRatio !== null && !ASPECT_RATIOS.includes(aspectRatio)) {
    return { payload: { status: 'refused', detail: `aspect_ratio is one of ${ASPECT_RATIOS.join(', ')}.` }, note: 'No picture' };
  }
  const { references, refused } = await readReferences(input?.reference_images, home, { workdir, attached });
  if (refused) return { payload: { status: 'refused', detail: refused }, note: 'No picture' };
  // A mask only where the backend takes one (D410), said rather than dropped.
  const askedMask = input?.mask_image ?? null;
  if (askedMask !== null && !takesMask(provider)) {
    return { payload: { status: 'refused', detail: 'This image model takes no mask: say in the prompt what to change and what to keep.' }, note: 'No picture' };
  }
  const { mask, refused: maskRefused } = await readMask(askedMask, references, home, { workdir, attached });
  if (maskRefused) return { payload: { status: 'refused', detail: maskRefused }, note: 'No picture' };

  const started = Date.now();
  let made;
  try {
    made = await provider.generateImage({
      prompt,
      aspectRatio,
      transparent: input?.transparent_background === true,
      references,
      ...(mask ? { mask } : {}),
      signal,
      // The picture model a chat's Settings chose, or the key's first ticked (D385).
      ...(model ? { model } : {}),
    });
  } catch (err) {
    const stopped = signal?.aborted || err?.code === 'aborted';
    return {
      payload: { status: stopped ? 'stopped' : 'failed', detail: stopped ? 'Stopped before the picture was made.' : (err?.message ?? String(err)) },
      note: stopped ? 'Stopped' : 'The picture could not be made',
    };
  }

  // What came back is checked, not trusted: a body that says image/png must be one.
  const mediaType = imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType;
  // A download, not an upload (D396): the agent made it, and its line names the conversation.
  const saved = await saveDownload({
    home,
    name: imageFileName(prompt, mediaType),
    data: made.data,
    record: { kind: 'image', sessionId, mediaType, model: made.model ?? null },
  });
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const image = {
    stored: saved.stored,
    // Which folder `stored` names (D396). Absent on a picture made before,
    // which is in `uploads/` and is read from there.
    folder: 'downloads',
    path: saved.path,
    name: saved.name,
    mediaType,
    bytes: saved.bytes,
    model: made.model ?? null,
    ...(references.length ? { edited: references.map((r) => r.path) } : {}),
  };
  return {
    payload: {
      status: 'created',
      path: saved.path,
      mediaType,
      bytes: saved.bytes,
      model: made.model ?? null,
      ...(made.size ? { size: made.size } : {}),
      ...(mask ? { masked: true } : {}),
      seconds,
      detail: 'The user can see the picture in the chat, and finds it later in Manage → Files → Downloads. To change it, call generate_image again with this path in reference_images.',
    },
    image,
    note: `${references.length ? 'Changed' : 'Made'} a picture · ${made.model ?? 'image model'} · ${seconds} s`,
  };
}
