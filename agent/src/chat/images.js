import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';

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

/** As many as the Codex client sends to an edit. */
export const MAX_REFERENCES = 5;
export const REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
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

/**
 * The tool as the model is told it. `transparent_background` only where the
 * backend has one (Codex, and an OpenAI key); Gemini has no such switch.
 */
export function imageTool(provider) {
  // Both OpenAI paths take it: a Codex sign-in and a platform key (D379).
  const transparent = provider?.type === 'codex' || provider?.type === 'codex-key';
  return {
    name: IMAGE_TOOL,
    description: [
      'Make a picture from a description, or change existing pictures. Use it when the user asks for an image,',
      'illustration, icon, logo, photo-like scene, poster, comic or any other picture, or to change one.',
      'The picture is shown to the user in the chat as soon as it is made; you get back its path on this machine,',
      'not the picture itself, so describe what you asked for rather than what you see.',
      'To change a picture (one the user attached, or one made earlier), pass its path in `reference_images`:',
      'only pictures in the agent\'s uploads folder (attached ones) or downloads folder (made ones) can be used.',
      'Write the prompt in full: subject, style, composition, colours, any text to show.',
      'It takes up to about two minutes. Make one call per picture asked for; do not call again for the same',
      'picture unless the user asks for another try.',
    ].join(' '),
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
          description: `Up to ${MAX_REFERENCES} absolute paths of pictures to change or to take after.`,
        },
        ...(transparent
          ? { transparent_background: { type: 'boolean', description: 'A transparent background, for a cutout or an icon.' } }
          : {}),
      },
      required: ['prompt'],
    },
  };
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
 */
export async function readReferences(paths, home) {
  if (paths === undefined || paths === null) return { references: [] };
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return { refused: '`reference_images` is a list of paths.' };
  }
  if (paths.length > MAX_REFERENCES) return { refused: `At most ${MAX_REFERENCES} reference pictures.` };
  const roots = [];
  for (const dir of [UPLOADS_DIR, DOWNLOADS_DIR]) {
    try {
      roots.push(await realpath(join(home, dir)));
    } catch { /* not made yet */ }
  }
  if (!roots.length) return { refused: 'There are no saved pictures to use yet.' };
  const references = [];
  for (const raw of paths) {
    const asked = raw.trim();
    let real;
    try {
      real = await realpath(asked);
    } catch {
      return { refused: `${asked} is not on this machine.` };
    }
    if (!roots.some((root) => real.startsWith(`${root}${sep}`))) {
      return { refused: `${asked} is not in the agent's uploads or downloads folder, so it cannot be used. Attach it in the chat first.` };
    }
    const info = await stat(real);
    if (!info.isFile()) return { refused: `${asked} is not a file.` };
    if (info.size > REFERENCE_MAX_BYTES) return { refused: `${asked} is over ${REFERENCE_MAX_BYTES / 1048576} MB.` };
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
export async function makeImage({ provider, input, signal, home, model = null, sessionId = null }) {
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
  const { references, refused } = await readReferences(input?.reference_images, home);
  if (refused) return { payload: { status: 'refused', detail: refused }, note: 'No picture' };

  const started = Date.now();
  let made;
  try {
    made = await provider.generateImage({
      prompt,
      aspectRatio,
      transparent: input?.transparent_background === true,
      references,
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
      seconds,
      detail: 'The user can see the picture in the chat, and finds it later in Manage → Files → Downloads. To change it, call generate_image again with this path in reference_images.',
    },
    image,
    note: `${references.length ? 'Changed' : 'Made'} a picture · ${made.model ?? 'image model'} · ${seconds} s`,
  };
}
