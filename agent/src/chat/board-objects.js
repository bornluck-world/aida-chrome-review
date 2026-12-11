/**
 * Find them (D630): the objects in a picture on the board, named by the
 * conversation's own model, for Split's "Objects, if you want to name them".
 *
 * Asked apart from the conversation: nothing is written into it, so its
 * history and the prompt its provider has cached are as they were. One
 * request, no tools, the least reasoning the model offers, the picture at
 * 1024 px at most, see-through parts on white. What comes back is read as a
 * list of names, as typed names are (`objectNames`), so the page fills the
 * box and the person can change it before splitting.
 *
 * Not counted in the chat's "spent", which is the chat's own turns; what the
 * provider said it used is answered with the names.
 */

import { existsSync, readFileSync } from 'node:fs';

import { BoardError, checkBoardId, checkLayerId, layerPath } from '../boards.js';
import { imageTypeOf } from './images.js';
import { OBJECTS_MAX, objectNames } from './board-maps.js';
import { encodePng } from './cutout.js';
import { decodePicture, resample } from './mask-paste.js';
import { canSee } from './show.js';
import { pictureLimits, pictureTooLarge } from './picture-limits.js';
import { lowestEffort } from '../providers/api-catalog.js';
import { accountSwitchedOff, switchedOffText } from '../subs/index.js';
import { sessionWorkdir } from '../sessions/workdir.js';
import { conversationIdsOf } from '../sessions/keys.js';
import { log } from '../logger.js';

/** Long enough for a slow model to look; a Split waits on it. */
const WAIT_MS = 120_000;
/** The longest side it is shown at: enough to tell what is in it, and a small request; smaller if the model's limit needs it. */
const EDGES = [1024, 768, 512];

/** The picture as it is shown: no larger than `edge`, see-through parts on white. */
export function shownPicture(bytes, mediaType, edge = EDGES[0]) {
  let image = decodePicture(bytes, mediaType);
  const k = Math.min(1, edge / Math.max(image.width, image.height));
  if (k < 1) image = resample(image, Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
  const data = Buffer.from(image.data);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    for (let c = 0; c < 3; c += 1) data[i + c] = Math.round((data[i + c] * a + 255 * (255 - a)) / 255);
    data[i + 3] = 255;
  }
  return { data: encodePng({ width: image.width, height: image.height, data }), mediaType: 'image/png', width: image.width, height: image.height };
}

/** What the model is asked. */
export function objectsPrompt({ part = false, of = null, most = OBJECTS_MAX } = {}) {
  const what = part
    ? `This picture is one thing${of ? `, "${String(of).slice(0, 80)}"` : ''}, cut out. Name its parts that could each be cut out as a layer of their own`
    : 'Name the separate objects in this picture that could each be cut out as a layer of their own';
  return `${what}: at most ${most}, the largest or most important first. Each name is one to three plain words, as a person would call it (lantern, red bicycle, plant pots), and no two the same. `
    + 'Answer with the names alone, separated by commas, on one line: no numbering, no sentence before or after.';
}

/**
 * The names in an answer: the list after any "Objects:" or "Here they are:"
 * a model puts before it, without numbering, bullets, quotes or a full stop.
 * An answer that is mostly sentences names nothing: "I cannot tell what is in
 * this picture, sorry" is not a list of one.
 */
export function namesFrom(text, most = OBJECTS_MAX) {
  const body = String(text ?? '')
    .replace(/```[a-z]*\n?|```/gi, '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^[^,]*:\s*/, ''))
    .join(',');
  const all = body.split(',').map((n) => n.replace(/^[\s"'“‘]+|[\s"'”’.!]+$/g, '')).filter(Boolean);
  const kept = all.filter((n) => n.split(/\s+/).length <= 5);
  if (all.length - kept.length >= kept.length) return [];
  return objectNames(kept).slice(0, most);
}

/** Why this conversation's model cannot be asked, or null. */
export function cannotAsk(provider) {
  if (!provider) return 'This board has no conversation, so there is no model to ask.';
  if (!canSee(provider)) return `${provider.model ?? provider.name} does not take pictures. Name them yourself, or choose a model that sees in the chat.`;
  return null;
}

/**
 * Ask. `{ names, model, usage }`, or a BoardError with why: no conversation,
 * a model that takes no pictures, an account switched off, no pixels, or the
 * request failing.
 */
export async function findObjects(ctx, id, { layer, part = false, of = null, signal = null } = {}) {
  checkBoardId(id);
  checkLayerId(layer);
  const session = ctx.sessions?.get?.(id) ?? null;
  if (!session) throw new BoardError(409, 'no_conversation', 'This board has no conversation, so there is no model to ask.');
  let provider;
  try {
    provider = ctx.providers.resolve(session.provider);
  } catch (err) {
    throw new BoardError(409, 'no_model', `This chat's model cannot be reached: ${err.message}`);
  }
  if (accountSwitchedOff(provider.name, ctx.config?.home ? { home: ctx.config.home } : {})) {
    throw new BoardError(409, 'switched_off', switchedOffText(provider.name));
  }
  const model = session.model ?? provider.model;
  const why = cannotAsk(provider);
  if (why) throw new BoardError(409, 'cannot_see', why);
  const path = layerPath(id, layer, ctx.config?.home);
  if (!existsSync(path)) throw new BoardError(409, 'no_pixels', `#${layer} has no pixels saved yet: open the board so it can save them.`);
  const bytes = readFileSync(path);
  const type = imageTypeOf(bytes.subarray(0, 16)) ?? 'image/png';
  const limits = pictureLimits(provider);
  let picture = null;
  for (const edge of EDGES) {
    picture = shownPicture(bytes, type, edge);
    if (!pictureTooLarge(limits, { bytes: picture.data.length, width: picture.width, height: picture.height })) break;
  }

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT_MS);
  const onAbort = () => stop.abort();
  signal?.addEventListener?.('abort', onAbort);
  let text = '';
  let failure = null;
  const usage = [];
  const options = provider.options;
  const efforts = options?.byModel?.[model]?.efforts ?? options?.efforts ?? null;
  try {
    for await (const event of provider.stream({
      signal: stop.signal,
      messages: [{ role: 'user', content: [{ type: 'text', text: objectsPrompt({ part, of }) }, { type: 'image', mediaType: picture.mediaType, data: picture.data.toString('base64') }] }],
      ...(model ? { model } : {}),
      tools: [],
      effort: lowestEffort(efforts) ?? undefined,
      maxTokens: 2048,
      // `agy` answers in a folder: a one-off conversation there, apart from the chat's.
      ...(provider.type === 'agy' ? { workdir: sessionWorkdir(ctx.config, id), oneOff: true } : {}),
      conversationIds: conversationIdsOf(session),
    })) {
      if (event.type === 'text') text += event.text;
      else if (event.type === 'error') failure = event;
      else if (event.type === 'done' && event.usage) usage.push(event.usage);
    }
  } catch (err) {
    failure = { message: err?.message ?? String(err), code: err?.code };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
  const names = failure ? [] : namesFrom(text);
  log.info('board_objects_found', { provider: provider.name, model, names: names.length, failed: Boolean(failure) });
  if (failure) {
    throw new BoardError(502, 'not_found', stop.signal.aborted && !signal?.aborted ? `No answer from ${model} within ${WAIT_MS / 1000} seconds.` : `${model} could not be asked: ${failure.message ?? 'it refused'}`);
  }
  if (!names.length) throw new BoardError(502, 'none_named', `${model} named nothing it could cut out.`);
  return { names, model, provider: provider.name, usage };
}
