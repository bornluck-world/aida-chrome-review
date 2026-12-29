import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';

import { UPLOADS_DIR } from '../uploads.js';
import { DOWNLOADS_DIR, saveDownload } from '../downloads.js';
import { KEY_TYPES, readKey, keyEnabled } from '../providers/api-keys.js';
import { aidaHome } from '../config.js';
import {
  BASIC_RATIOS, CUTOUT_PROMPT, GEMINI_FORMATS, GIF_FRAMES, GIF_FRAME_MS, IMAGE_COUNT_MAX, OPENAI_FORMATS, OPENAI_SVG_AUTHOR,
  geminiSpec, imageEfforts, imageFamily, noEffortWhy, imageParamsTable, openaiFormats, openaiMotion, openaiQualities, openrouterGemini, openrouterSpec, ratiosFor, resolutionsFor,
} from './image-params.js';
import { convertPicture } from './convert.js';
import { cutOut, decodePng, encodePng } from './cutout.js';
import { imageDimensions } from './image-dims.js';
import { decodePicture, keepOutsideMask } from './mask-paste.js';
import { originOf, recordUsedImages } from '../images-used.js';
import { svgPrompt } from './board-maps.js';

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

/** The shapes a provider of no known family is offered; Gemini and OpenAI each have their own (D411, image-params.js). */
export const ASPECT_RATIOS = BASIC_RATIOS;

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
 * `unticked`, `switched_off`.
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
    // Its key switched off on its card (D589): it draws nothing, as it answers nothing.
    if (keySwitchedOff(ctx, target)) return { offered: false, setting, ...asked, reason: 'switched_off' };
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

/** Whether `provider` is a key switched off on its card in Model → Keys (D589). */
export function keySwitchedOff(ctx, provider) {
  if (!KEY_TYPES.has(provider?.type)) return false;
  const record = readKey(provider.name, { home: ctx?.config?.home ?? aidaHome() });
  return Boolean(record) && !keyEnabled(record);
}

/**
 * Settings → Image's Effort (D656): the levels the drawing model takes, the
 * one chosen, and what Default is; with none, `why`.
 */
export function imageEffortOf(route, session) {
  const chosen = typeof session?.imageEffort === 'string' && session.imageEffort ? session.imageEffort : null;
  if (!route?.offered || !route.imageProvider) return { values: [], chosen, why: 'No image model draws in this chat.' };
  const type = route.imageProvider.type;
  const model = drawingModel(route.imageProvider, route.model);
  const takes = imageEfforts(type, model);
  if (!takes) return { values: [], chosen, why: noEffortWhy(type, model) };
  return { values: takes.values, sent: takes.sent, chosen, default: takes.sent === 'thinkingLevel' ? 'Google’s own' : 'the model’s own' };
}

/** The route as the panel is told it: no provider object. */
export function pictureStatus(route) {
  const { imageProvider, ...said } = route;
  return said;
}

/**
 * For Settings → Image (D411): both families' parameters with their defaults
 * and every value, and `family`, the one that draws in this chat, or null.
 * An OpenRouter column is added when an OpenRouter model draws, with that
 * model's own values, or when `openrouterKeys` says there is an OpenRouter key
 * (D416).
 */
export function pictureParams(route, { openrouterKeys = false } = {}) {
  const family = route.offered ? imageFamily(route.imageProvider ?? route.type) : null;
  if (family === 'openrouter') {
    const spec = openrouterSpec(route.imageProvider?.imageParamsOf?.(route.model));
    // A Gemini model, which lists no format: png or jpeg, converted (D646).
    const convertFormats = openrouterGemini(drawingModel(route.imageProvider, route.model));
    return { family, model: route.model ?? null, params: imageParamsTable({ ...spec, guideMask: openrouterGuide(route.imageProvider, route.model), convertFormats }) };
  }
  // On Gemini, the drawing model's own values (D606).
  const geminiModel = family === 'gemini' ? drawingModel(route.imageProvider, route.model) : null;
  // Whether this route can make an SVG (D644): known only when one draws.
  const svg = family === 'gemini' ? svgOffered(route.imageProvider, route.model) : null;
  // Whether Google is asked for the format or the agent converts it (D646): known only when one draws.
  const via = family === 'gemini' && route.imageProvider ? (KEY_TYPES.has(route.imageProvider.type) ? 'key' : 'sign-in') : null;
  // On OpenAI, the drawing model and the route, for the Format row (D647).
  const openaiType = family === 'openai' ? (route.imageProvider?.type ?? route.type) : null;
  const openai = openaiType
    ? { model: drawingModel(route.imageProvider, route.model), via: openaiType === 'codex-key' ? 'key' : 'sign-in' }
    : null;
  return {
    family, ...(geminiModel ? { model: geminiModel } : {}),
    params: imageParamsTable(openrouterKeys ? null : undefined, { geminiModel, svg, via, openai }),
  };
}

/**
 * The picture model that will draw (D606): the one a chat's Settings chose,
 * else the key's first ticked; null on a sign-in, whose server names its own
 * (Antigravity's, Gemini 3.1 Flash Image so far, is offered everything Gemini
 * takes, as before).
 */
export function drawingModel(provider, model = null) {
  if (model) return model;
  try { return provider?.pictureModels?.()[0] ?? null; } catch { return null; }
}

/**
 * Whether `generate_image` may ask for an SVG (D644): Nano Banana 3 through a
 * Google key, the one way Google's `SVG_LAYERING` is sent (D622). Not a
 * sign-in, whose backend is not known to take it, and not OpenRouter, whose
 * listing offers no SVG for the model and passes no Google option on.
 */
export function svgOffered(provider, model = null) {
  return imageFamily(provider) === 'gemini' && KEY_TYPES.has(provider?.type) && geminiSpec(drawingModel(provider, model)).svg;
}

/** What the model is told when it asks an image model with no SVG for one (D644). */
export const SVG_REFUSED = 'This image model makes no SVG. Nano Banana 3 makes one through a Google key, gpt-image-2.6 Sunburst'
  + ' and Flare through an OpenAI key; through OpenRouter only its vector models (Recraft\'s) do. Leave output_format out for a PNG.';

/** Whether an OpenAI model draws gif and svg here (D648): gpt-image-2.6 through a key. */
function openaiMotionOf(provider, model = null) {
  return imageFamily(provider) === 'openai' && openaiMotion(drawingModel(provider, model), provider?.type === 'codex-key' ? 'key' : 'sign-in');
}

/** How many reference pictures a family's backend takes: 14 on Gemini (D606), else the tool's own cap. */
function maxReferencesFor(family) {
  return family === 'gemini' ? geminiSpec().maxReferences : MAX_REFERENCES;
}

/** What an OpenRouter picture model takes (D416): the model asked for, or the key's first ticked. */
function openrouterSpecOf(provider, model = null) {
  const drawing = model ?? provider?.pictureModels?.()[0] ?? null;
  return openrouterSpec(drawing ? provider?.imageParamsOf?.(drawing) : null);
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
        // Every picture a call made (D436), else the one.
        const made = Array.isArray(tools[j]?.madeImages) ? tools[j].madeImages : [tools[j]?.image];
        for (const image of [...made].reverse()) if (image?.path) add(image.path, image.name ?? null, 'made');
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
 * The tool as the model is told it, by the family that draws (D411):
 * Gemini's 14 ratios and `512`–`4K`; OpenAI's 10 ratios, `1K`–`4K`, quality,
 * format and compression. `transparent_background` for both — native on
 * OpenAI, cut out here on Gemini — and a mask on an OpenAI key (D410).
 *
 * `pictures`, from `conversationPictures`, are listed at the end (D408): a
 * picture plus a prompt is the tool's other half, and a model that has to dig
 * a path out of an old message draws from the words alone instead.
 */
export function imageTool(provider, { pictures = [], model = null } = {}) {
  const family = imageFamily(provider);
  if (family === 'openrouter') return openrouterImageTool(provider, { pictures, model });
  const openai = family === 'openai';
  const transparent = family !== null;
  // On Gemini, the drawing model's shapes, sizes and transparency (D606).
  const drawing = family === 'gemini' ? drawingModel(provider, model) : null;
  const gemini = family === 'gemini' ? geminiSpec(drawing) : null;
  const resolutions = resolutionsFor(family, drawing);
  const maxRefs = maxReferencesFor(family);
  const svg = svgOffered(provider, model);
  const motion = openaiMotionOf(provider, model);
  return {
    name: IMAGE_TOOL,
    description: imageToolDescription(pictures, { count: takesCount(provider) }),
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, or what to change in the reference pictures.' },
        ...(takesCount(provider) ? { count: COUNT_PROPERTY } : {}),
        aspect_ratio: {
          type: 'string',
          enum: ratiosFor(family, drawing),
          description: 'The shape. Leave it out to let the image model choose.',
        },
        ...(resolutions.length
          ? {
            resolution: {
              type: 'string',
              enum: resolutions,
              description: family === 'gemini'
                ? `How large: ${resolutions.join(', ')}; 1K is the default.${gemini.known ? '' : ' 512 on Gemini 3.1 Flash Image only.'} Larger takes longer.`
                : 'How large: the long edge 1024 (1K), 2048 (2K) or 3840 (4K) px. Leave it out for the standard size. Larger takes longer.',
            },
          }
          : {}),
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          maxItems: maxRefs,
          description: `Up to ${maxRefs} pictures to change or to take after, by path or file name.`,
        },
        ...(transparent
          ? {
            transparent_background: {
              type: 'boolean',
              description: openai
                ? 'A transparent background, for a cutout or an icon. PNG or WebP only.'
                : (gemini?.transparent === 'native'
                  ? 'A transparent background, for a cutout or an icon: drawn transparent by the image model itself, saved as PNG.'
                  : 'A transparent background, for a cutout or an icon: drawn on flat green and cut out, saved as PNG. Fine edges'
                    + ' such as hair may keep a faint fringe, and a subject that is itself bright green should not ask for it.'),
            },
          }
          : {}),
        ...(openai
          ? {
            quality: { type: 'string', enum: qualitiesOf(provider, model), description: 'Leave it out for auto. Higher takes longer and costs more.' },
            output_format: motion
              ? {
                type: 'string',
                enum: openaiFormats(drawingModel(provider, model), 'key'),
                description: 'The file type. Leave it out for PNG. gif: an animated GIF, its frames up to 960 px a side, set with'
                  + ' frame_count and frame_duration_ms. svg: an SVG alone (no PNG beside it), drawn and then written as vector'
                  + ` shapes by ${OPENAI_SVG_AUTHOR}, from the prompt alone, no reference pictures. Each is one picture a call,`
                  + ' no mask, no transparent background, no compression.',
              }
              : { type: 'string', enum: OPENAI_FORMATS, description: 'The file type. Leave it out for PNG.' },
            output_compression: {
              type: 'integer', minimum: 0, maximum: 100, description: 'For jpeg or webp only: 0–100, 100 the least compressed (the default).',
            },
            // An animated GIF's frames (D648).
            ...(motion
              ? {
                frame_count: {
                  type: 'integer', minimum: GIF_FRAMES.min, maximum: GIF_FRAMES.max,
                  description: `For gif only: how many frames, ${GIF_FRAMES.default} when left out. More frames, smaller ones (720 px square at 16).`,
                },
                frame_duration_ms: {
                  type: 'integer', minimum: GIF_FRAME_MS.min, description: `For gif only: how long each frame shows, in ms; ${GIF_FRAME_MS.default} when left out.`,
                },
              }
              : {}),
          }
          : {}),
        // PNG or JPEG on every Gemini model (D646), and an SVG beside the PNG
        // on Nano Banana 3 through a Google key (D644).
        ...(gemini ? { output_format: geminiFormatProperty(svg) } : {}),
        ...(takesMask(provider) ? { mask_image: maskProperty(maskKind(provider)) } : {}),
      },
      required: ['prompt'],
    },
  };
}

/** What `output_format` says of the SVG where one can be made (D644). */
const SVG_WORDS = 'svg: the picture as an SVG as well, beside its PNG: nested groups with short readable ids, words kept as text,'
  + ' for a logo, an icon, a diagram or anything to edit or scale. It takes up to about two and a half minutes and costs'
  + ' about twice a PNG. One picture a call, no mask and no transparent background.';

/** `output_format` on a Gemini model (D646): png or jpeg, and svg where one can be made (D644). */
function geminiFormatProperty(svg) {
  return {
    type: 'string',
    enum: svg ? [...GEMINI_FORMATS, 'svg'] : GEMINI_FORMATS,
    description: 'The file type: png or jpeg (no transparent background in a JPEG). Leave it out for the image model\'s own,'
      + ' usually JPEG, PNG when transparent.' + (svg ? ` ${SVG_WORDS}` : ''),
  };
}

/** A Gemini model on OpenRouter is offered png or jpeg though it lists none (D646): converted by the agent. */
function openrouterFormats(provider, model, spec) {
  return spec.formats.length ? spec.formats : (openrouterGemini(drawingModel(provider, model)) ? GEMINI_FORMATS : []);
}

/** `count` as the model is told it (D436), the same for every image model. */
const COUNT_PROPERTY = {
  type: 'integer',
  minimum: 1,
  maximum: IMAGE_COUNT_MAX,
  description: `How many versions of this picture to make at once, 1–${IMAGE_COUNT_MAX}. Leave it out for 1. Only when the user`
    + ' asks for several ("4 versions", "a few options"); each is billed as one picture.',
};

/** `mask_image` as the model is told it: natively (D410), or shown as a guide picture (D421). */
function maskProperty(kind) {
  return {
    type: 'string',
    description: 'Optional: a PNG the size of the first reference picture, transparent where that picture is to be redrawn'
      + ' and opaque where it is kept, by path or file name. Needs `reference_images`. The result is the size of that picture,'
      + ' and outside the mask it is that picture, pixel for pixel: what the model draws there is replaced by the original.'
      + (kind === 'guide'
        ? ' This image model has no mask of its own: it is shown the mask as one more picture, black and white, with words'
          + ' saying what it means.'
        : ''),
  };
}

/** The tool's opening, the same whatever draws. */
function imageToolDescription(pictures, { count = false } = {}) {
  const listed = pictures.length
    ? [
      '\n\nPictures in this conversation, newest first. Pass a path in `reference_images` to use it:',
      ...pictures.map((p) => `\n- ${p.path}${p.name ? ` (${p.name})` : ''} — ${p.from === 'made' ? 'made by generate_image' : 'attached by the user'}`),
    ].join('')
    : '';
  return [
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
    'It takes up to about two minutes. Make one call per picture asked for; do not call again for the same picture',
    'unless the user asks for another try.',
    // Only where a key draws (D437).
    count ? `For several versions of the same picture, set count (up to ${IMAGE_COUNT_MAX}) in one call rather than calling again.` : null,
  ].filter(Boolean).join(' ') + listed;
}

/**
 * The tool for an OpenRouter picture model (D416): only the parameters that
 * model lists, each with only its values. References only where it takes
 * them, up to its own count.
 */
function openrouterImageTool(provider, { pictures, model }) {
  const spec = openrouterSpecOf(provider, model);
  const formats = openrouterFormats(provider, model, spec);
  const maxRefs = Math.min(MAX_REFERENCES, spec.maxReferences);
  const guide = maskKind(provider, model) === 'guide';
  return {
    name: IMAGE_TOOL,
    description: imageToolDescription(pictures, { count: true }) + (maxRefs ? '' : '\n\nThis image model takes no reference pictures: it draws from the prompt alone.'),
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, or what to change in the reference pictures.' },
        count: COUNT_PROPERTY,
        ...(spec.ratios.length
          ? { aspect_ratio: { type: 'string', enum: spec.ratios, description: 'The shape. Leave it out to let the image model choose.' } }
          : {}),
        ...(spec.resolutions.length
          ? { resolution: { type: 'string', enum: spec.resolutions, description: 'How large. Leave it out for the model\'s own size. Larger takes longer.' } }
          : {}),
        ...(maxRefs
          ? {
            reference_images: {
              type: 'array', items: { type: 'string' }, maxItems: maxRefs,
              description: `Up to ${maxRefs} pictures to change or to take after, by path or file name.`
                + (guide ? ` With a mask, up to ${maxRefs - 1}: the mask is sent as one more.` : ''),
            },
          }
          : {}),
        ...(guide ? { mask_image: maskProperty('guide') } : {}),
        transparent_background: {
          type: 'boolean',
          description: spec.transparent === 'native'
            ? 'A transparent background, for a cutout or an icon. PNG or WebP only.'
            : 'A transparent background, for a cutout or an icon: drawn on flat green and cut out, saved as PNG. Fine edges'
              + ' such as hair may keep a faint fringe, and a subject that is itself bright green should not ask for it.',
        },
        ...(spec.qualities.length ? { quality: { type: 'string', enum: spec.qualities, description: 'Leave it out for the model\'s own. Higher takes longer.' } } : {}),
        ...(formats.length ? { output_format: { type: 'string', enum: formats, description: 'The file type. Leave it out for the model\'s own.' } } : {}),
        ...(spec.compression
          ? {
            output_compression: {
              type: 'integer', minimum: spec.compression.min, maximum: spec.compression.max,
              description: `For jpeg or webp only: ${spec.compression.min}–${spec.compression.max}, the highest the least compressed.`,
            },
          }
          : {}),
      },
      required: ['prompt'],
    },
  };
}

/** `checkParams` for an OpenRouter picture model (D416): each value against the model's own list. */
function checkOpenRouterParams(provider, input, model) {
  const spec = openrouterSpecOf(provider, model);
  const no = (refused) => ({ refused });
  const oneOf = (name, value, list) => {
    if (value === null) return null;
    if (!list.length) return no(`This image model takes no ${name}.`);
    return list.includes(value) ? null : no(`${name} is one of ${list.join(', ')}.`);
  };
  const aspectRatio = input?.aspect_ratio ?? null;
  const resolution = input?.resolution ?? null;
  const quality = input?.quality ?? null;
  const outputFormat = input?.output_format ?? null;
  const compression = input?.output_compression ?? null;
  const transparent = input?.transparent_background === true;
  // Asked of a model that lists no SVG, Nano Banana 3 among them (D644): where one can be had, said.
  if (outputFormat === 'svg' && !spec.formats.includes('svg')) return no(SVG_REFUSED);
  // Not listed but offered (D646): not sent, what comes back converted.
  const convertTo = outputFormat !== null && !spec.formats.length && openrouterFormats(provider, model, spec).includes(outputFormat) ? outputFormat : null;
  const refused = oneOf('aspect_ratio', aspectRatio, spec.ratios)
    ?? oneOf('resolution', resolution, spec.resolutions)
    ?? oneOf('quality', quality, spec.qualities)
    ?? (convertTo ? null : oneOf('output_format', outputFormat, openrouterFormats(provider, model, spec)));
  if (refused) return refused;
  if (convertTo === 'jpeg' && transparent) return no('JPEG has no transparency: use png, or leave output_format out, for a transparent background.');
  if (compression !== null) {
    if (!spec.compression) return no('This image model takes no output_compression.');
    if (!Number.isInteger(compression) || compression < spec.compression.min || compression > spec.compression.max) {
      return no(`output_compression is a whole number from ${spec.compression.min} to ${spec.compression.max}.`);
    }
    if (outputFormat !== 'jpeg' && outputFormat !== 'webp') return no('output_compression is for jpeg or webp only; set output_format.');
  }
  const native = spec.transparent === 'native';
  if (transparent && native && outputFormat && outputFormat !== 'png' && outputFormat !== 'webp') {
    return no('A transparent background needs png or webp.');
  }
  const asked = Array.isArray(input?.reference_images) ? input.reference_images.length : 0;
  if (asked > spec.maxReferences) {
    return no(spec.maxReferences ? `This image model takes at most ${spec.maxReferences} reference pictures.` : 'This image model takes no reference pictures.');
  }
  return {
    family: 'openrouter', aspectRatio, resolution, quality, outputFormat: convertTo ? null : outputFormat, compression, transparent,
    // Drawn on green and cut out where the model has no transparency of its own.
    cutting: transparent && !native,
    ...(convertTo ? { convertTo } : {}),
  };
}

/**
 * How the drawing provider takes a mask: `native` on an OpenAI key, whose
 * `/v1/images/edits` documents one (D410); `guide` on Gemini (Antigravity IDE
 * and CLI, a Google key), which has no mask setting, so the mask goes as one
 * more picture, black and white, with words saying what it means (D421) —
 * measured on Antigravity, where gemini-3.1-flash-image changed the marked one
 * of two identical squares and left the rest, both ways round; and the same on
 * OpenRouter's Gemini models (`openrouterGuide`). Null elsewhere: the Codex
 * sign-in's endpoint is unmeasured, and OpenRouter documents no mask for its
 * other models.
 */
export function maskKind(provider, model = null) {
  if (provider?.type === 'codex-key') return 'native';
  if (imageFamily(provider) === 'gemini') return 'guide';
  if (provider?.type === 'openrouter-key' && openrouterGuide(provider, model)) return 'guide';
  return null;
}

/**
 * Whether an OpenRouter picture model is shown a mask as a guide (D421):
 * Google's Gemini models, which followed it there as on Antigravity
 * (google/gemini-3.1-flash-image, 2 of 2), and only where the model takes a
 * second picture for it. OpenRouter's other models are untried and get none.
 */
function openrouterGuide(provider, model = null) {
  const drawing = model ?? provider?.pictureModels?.()[0] ?? null;
  return typeof drawing === 'string' && drawing.startsWith('google/gemini') && openrouterSpecOf(provider, drawing).maxReferences >= 2;
}

/** Whether the drawing provider takes a mask, natively or as a guide. */
export function takesMask(provider, model = null) {
  return maskKind(provider, model) !== null;
}

/** What a model shown a mask as a guide picture is told (D421): the words measured on Antigravity. */
export const MASK_GUIDE_PROMPT = 'The last image is a mask the same size as the first image: white marks the only area you may change;'
  + ' everything that is black in the mask must stay exactly as it is in the first image. Do not draw the mask itself.';

/**
 * A mask as a guide picture (D421): white where AIDA's mask is transparent
 * (redraw), black where it is opaque (keep), as an opaque PNG. `{ reference }`,
 * or `{ refused }` for a PNG this cannot read or one with nothing to redraw.
 */
export function maskGuide(bytes, path = 'The mask') {
  let png;
  try {
    png = decodePng(bytes);
  } catch {
    return { refused: `${path} is a kind of PNG this cannot read for this image model; save it as 8-bit RGBA.` };
  }
  const data = Buffer.alloc(png.width * png.height * 4);
  let open = 0;
  for (let i = 0; i < png.width * png.height; i += 1) {
    const redraw = png.data[i * 4 + 3] < 128;
    if (redraw) open += 1;
    const v = redraw ? 255 : 0;
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  if (!open) return { refused: `${path} has no transparent pixel, so nothing would be redrawn.` };
  const guide = encodePng({ width: png.width, height: png.height, data });
  return { reference: { path: `${path} (as a guide)`, mediaType: 'image/png', data: guide.toString('base64') } };
}

/**
 * The picture a mask is for and the mask, read to pixels before anything is
 * drawn (D423), so the area outside the mask can be copied back afterwards.
 * `{ source, mask }` as RGBA, or `{ refused }`.
 */
export function readKept(first, mask) {
  let source;
  try {
    source = decodePicture(Buffer.from(first.data, 'base64'), first.mediaType);
  } catch (err) {
    return { refused: `${first.path} cannot be read here (${err.message}), so the area outside the mask could not be kept pixel for pixel: use an 8-bit PNG or a JPEG.` };
  }
  let own;
  try {
    own = decodePng(Buffer.from(mask.data, 'base64'));
  } catch {
    return { refused: `${mask.path} is a kind of PNG this cannot read; save it as 8-bit RGBA.` };
  }
  if (own.width !== source.width || own.height !== source.height) {
    return { refused: `The mask is ${own.width}×${own.height} and the first reference picture ${source.width}×${source.height}; they have to be the same size.` };
  }
  return { source, mask: own };
}

/** Whether an `a:b` ratio is a picture's own shape, within 3% (D423); an unreadable ratio is not judged. */
export function sameShape(ratio, { width, height }) {
  const [a, b] = String(ratio).split(':').map(Number);
  if (!(a > 0 && b > 0)) return true;
  return Math.abs(a / b - width / height) <= 0.03 * (width / height);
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

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };

/**
 * Where a call's pictures may come from, and where each one did (D429, out of
 * `readReferences`): `ready_images` reaches the same places `generate_image`
 * does, by the same rules.
 *
 * Only from `.aida/uploads/` or `.aida/downloads/`, after following links:
 * the tool sends what it reads to the vendor, and a path the model writes must
 * not be a way to send any file on the machine there. Those two hold both
 * kinds a person means: a picture they attached, and one made here (D396).
 *
 * Since D408 also the conversation's own working folder (`workdir`), where
 * its shell works, and any picture the person attached in it (`attached`,
 * the paths `conversationPictures` read from their lines) wherever it is:
 * attaching it was the person choosing it.
 *
 * Resolves to `{ none, find }`: `none` when there is nowhere to look yet;
 * `find(asked)` to `{ real, origin }`, or `{ refused }` with the reason, the
 * model's to read. `origin` is where it came from, its tag in Manage → Image
 * (D428).
 */
export async function pictureFinder(home, { workdir = null, attached = [], board = null } = {}) {
  const realOf = async (dir) => {
    try {
      return await realpath(dir);
    } catch {
      return null; // not made yet
    }
  };
  const folders = { uploads: await realOf(join(home, UPLOADS_DIR)), downloads: await realOf(join(home, DOWNLOADS_DIR)) };
  // A board conversation's own drawboard (D441): its layers and masks as they go to the model.
  const boardSend = board ? await realOf(join(home, 'drawboards', board, 'send')) : null;
  // Its exports too (D454): the board made into a PNG for the chat.
  const boardExports = board ? await realOf(join(home, 'drawboards', board, 'exports')) : null;
  folders.boards = boardSend || boardExports ? await realOf(join(home, 'drawboards')) : null;
  const roots = [folders.uploads, folders.downloads, workdir ? await realOf(workdir) : null, boardSend, boardExports].filter(Boolean);
  const chosen = new Map();
  for (const p of attached) {
    const real = await realOf(p);
    if (real) chosen.set(real, p);
  }
  const attachedReal = new Set(chosen.keys());
  return {
    none: !roots.length && !chosen.size,
    async find(asked) {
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
        real = await realOf(at);
        if (real) break;
      }
      if (!real) return { refused: `${asked} is not on this machine.` };
      if (!chosen.has(real) && !roots.some((root) => real.startsWith(`${root}${sep}`))) {
        return { refused: `${asked} is not a picture attached in this chat, nor in the agent's uploads, downloads or this chat's working folder, so it cannot be used. Attach it in the chat first.` };
      }
      return { real, origin: originOf(real, { ...folders, attached: attachedReal }) };
    },
  };
}

/**
 * The pictures a call names, read for the backend, from where
 * `pictureFinder` allows. Returns `{ refused }` with the reason instead of
 * throwing, since a refusal is the model's to read.
 */
export async function readReferences(paths, home, { workdir = null, attached = [], board = null } = {}) {
  if (paths === undefined || paths === null) return { references: [] };
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    return { refused: '`reference_images` is a list of paths.' };
  }
  if (paths.length > MAX_REFERENCES) return { refused: `At most ${MAX_REFERENCES} reference pictures.` };
  const finder = await pictureFinder(home, { workdir, attached, board });
  if (finder.none) return { refused: 'There are no saved pictures to use yet.' };
  const references = [];
  let total = 0;
  for (const raw of paths) {
    const asked = raw.trim();
    const found = await finder.find(asked);
    if (found.refused) return { refused: found.refused };
    const { real, origin } = found;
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
    // `real` and `origin` for the record of what was sent (D428); a backend reads the other three.
    references.push({ path: asked, mediaType, data: bytes.toString('base64'), real, origin });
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
 * The call's parameters, checked against the family that draws (D411).
 * Returns them normalised, or `{ refused }` with the reason for the model:
 * a value the backend doesn't take is said, never quietly dropped.
 */
export function checkParams(provider, input, model = null) {
  const family = imageFamily(provider);
  if (family === 'openrouter') return checkOpenRouterParams(provider, input, model);
  const openai = family === 'openai';
  const no = (refused) => ({ refused });
  // On Gemini, checked against the drawing model's own values (D606), its name said.
  const drawing = family === 'gemini' ? drawingModel(provider, model) : null;
  const gemini = family === 'gemini' ? geminiSpec(drawing) : null;
  const on = gemini?.known ? ` on ${gemini.model}` : '';
  const aspectRatio = input?.aspect_ratio ?? null;
  const ratios = ratiosFor(family, drawing);
  if (aspectRatio !== null && !ratios.includes(aspectRatio)) return no(`aspect_ratio is one of ${ratios.join(', ')}${on}.`);
  const resolution = input?.resolution ?? null;
  const resolutions = resolutionsFor(family, drawing);
  if (resolution !== null && !resolutions.includes(resolution)) {
    return no(resolutions.length ? `resolution is one of ${resolutions.join(', ')}${on}.` : `This image model takes no resolution${on}: it draws one size for each shape.`);
  }
  const refs = Array.isArray(input?.reference_images) ? input.reference_images.length : 0;
  if (gemini && refs > gemini.maxReferences) return no(`At most ${gemini.maxReferences} reference pictures on a Gemini image model.`);
  const transparent = input?.transparent_background === true;
  if (transparent && family === null) return no('This image model cannot make a transparent background.');
  const onlyOpenai = (name) => no(`This image model takes no ${name}; it is OpenAI's (Codex or an OpenAI key).`);
  const quality = input?.quality ?? null;
  if (quality !== null) {
    if (!openai) return onlyOpenai('quality');
    const qualities = qualitiesOf(provider, model);
    if (!qualities.includes(quality)) return no(`quality is one of ${qualities.join(', ')}.`);
  }
  let outputFormat = input?.output_format ?? null;
  // An SVG beside the PNG (D644): Nano Banana 3 through a Google key, nothing else on Gemini.
  let svg = false;
  if (outputFormat !== null && family === 'gemini') {
    // png or jpeg on every Gemini model (D646).
    const offered = svgOffered(provider, model);
    if (outputFormat === 'svg') {
      if (!offered) return no(SVG_REFUSED);
      if (transparent) return no('An SVG is drawn without a transparent background: leave transparent_background out.');
      svg = true;
      outputFormat = null;
    } else if (!GEMINI_FORMATS.includes(outputFormat)) {
      return no(`output_format is ${offered ? 'png, jpeg or svg' : 'png or jpeg'}.`);
    }
    if (outputFormat === 'jpeg' && transparent) return no('JPEG has no transparency: use png, or leave output_format out, for a transparent background.');
  } else if (outputFormat !== null) {
    if (!openai) return outputFormat === 'svg' ? no(SVG_REFUSED) : onlyOpenai('output_format');
    const formats = openaiMotionOf(provider, model) ? openaiFormats(drawingModel(provider, model), 'key') : OPENAI_FORMATS;
    if (outputFormat === 'svg' && !formats.includes('svg')) return no(SVG_REFUSED);
    if (!formats.includes(outputFormat)) return no(`output_format is one of ${formats.join(', ')}.`);
  }
  // An animated GIF or an SVG (D648): one picture, set apart from what it cannot be asked with.
  const motion = openai && (outputFormat === 'gif' || outputFormat === 'svg') ? outputFormat : null;
  let frames = input?.frame_count ?? null;
  let frameMs = input?.frame_duration_ms ?? null;
  // A model that fills in every field (GPT-5.6 Luna, D666), where the call
  // itself says they cannot apply: left out and said, not refused, which it
  // answered by asking the same again until the loop guard stopped it.
  const ignored = [];
  if ((frames !== null || frameMs !== null) && motion !== 'gif' && (input?.output_format ?? null) !== null) {
    ignored.push('frame_count and frame_duration_ms, which are for a GIF');
    frames = null;
    frameMs = null;
  }
  if ((frames !== null || frameMs !== null) && motion !== 'gif') {
    return no(`${frames !== null ? 'frame_count' : 'frame_duration_ms'} is for an animated GIF: set output_format to gif${openaiMotionOf(provider, model) ? '' : ' on gpt-image-2.6 through an OpenAI key'}.`);
  }
  if (frames !== null && (!Number.isInteger(frames) || frames < GIF_FRAMES.min || frames > GIF_FRAMES.max)) {
    return no(`frame_count is a whole number from ${GIF_FRAMES.min} to ${GIF_FRAMES.max}.`);
  }
  if (frameMs !== null && (!Number.isInteger(frameMs) || frameMs < GIF_FRAME_MS.min)) return no(`frame_duration_ms is a whole number, at least ${GIF_FRAME_MS.min}.`);
  if (motion) {
    const what = motion === 'gif' ? 'An animated GIF' : 'An SVG';
    if (transparent) return no(`${what} is drawn without a transparent background: leave transparent_background out.`);
    if ((input?.output_compression ?? null) !== null) ignored.push(`output_compression: ${what === 'An SVG' ? 'an SVG' : 'a GIF'} takes none`);
    if (motion === 'gif' && resolution !== null) ignored.push('resolution: a GIF\'s frames are sized to fit OpenAI\'s frame sheet, up to 960 px');
    const refs = Array.isArray(input?.reference_images) ? input.reference_images.length : 0;
    if (motion === 'svg' && refs) return no('An SVG is drawn from the prompt alone here: leave reference_images out, and say in the prompt what to draw.');
  }
  let compression = motion ? null : input?.output_compression ?? null;
  if (compression !== null) {
    if (!openai) return onlyOpenai('output_compression');
    if (!Number.isInteger(compression) || compression < 0 || compression > 100) return no('output_compression is a whole number from 0 to 100.');
    if (outputFormat !== 'jpeg' && outputFormat !== 'webp') {
      // Beside a format named that takes none (D666): left out, and said.
      if (outputFormat === null) return no('output_compression is for jpeg or webp only; set output_format.');
      ignored.push(`output_compression: ${outputFormat} takes none`);
      compression = null;
    }
  }
  if (transparent && openai && outputFormat === 'jpeg') return no('JPEG has no transparency: use png or webp for a transparent background.');
  // Gemini draws on green to be cut out, but for a model that draws transparency itself (D606).
  const cutting = Boolean(gemini) && transparent && gemini.transparent !== 'native';
  return {
    family, aspectRatio, resolution: motion === 'gif' ? null : resolution, quality, outputFormat, compression, transparent, ...(gemini ? { cutting } : {}), ...(svg ? { svg } : {}),
    ...(ignored.length ? { ignored } : {}),
    ...(motion ? { motion, ...(frames !== null ? { frames } : {}), ...(frameMs !== null ? { frameMs } : {}) } : {}),
    // Saved as asked whatever comes back (D646): converted by the agent where Google did not follow it.
    ...(gemini && outputFormat ? { convertTo: outputFormat } : {}),
  };
}

/** The qualities the drawing model takes (D656): xhigh and max on Sunburst and Flare through a key. */
function qualitiesOf(provider, model = null) {
  return openaiQualities(drawingModel(provider, model), provider?.type === 'codex-key' ? 'key' : 'sign-in');
}

/**
 * The effort a picture is made at (D656), from the chat's Settings or a
 * generator, as the provider is asked it: `thinking` on Nano Banana 3,
 * `complexity` on gpt-image-2.6 (and the SVG author's effort with it). One
 * the drawing model does not take is left out, as Default.
 */
export function effortArgs(provider, model, effort) {
  if (!effort) return {};
  const takes = imageEfforts(provider?.type, drawingModel(provider, model));
  if (!takes?.values.includes(effort)) return {};
  return takes.sent === 'thinkingLevel' ? { thinking: effort } : { complexity: effort };
}

/** Whether pictures are drawn through an API key, the only route that takes a count (D437). */
export function takesCount(provider) {
  return KEY_TYPES.has(provider?.type);
}

const COUNT_REFUSED = 'Several pictures in one call are made through an API key only (OpenAI, Google or OpenRouter);'
  + ' a sign-in makes one picture a call. Leave count out, or call again for another version.';

/** The pictures one answer carries (D437): its own, then any more it sent, each with the answer's model. */
function picturesOf(answer) {
  const { extra, ...first } = answer;
  return [first, ...(Array.isArray(extra) ? extra : []).map((more) => ({ ...first, ...more, cost: undefined }))];
}

/**
 * `count` pictures from `ask(n)`, `perRequest` at most in one request (D437):
 * the requests sent at once, then once more, one picture each, for any a
 * request was short of or refused for its count. Returns `{ made, failures }`.
 */
async function requestPictures(ask, count, perRequest) {
  const made = [];
  const failures = [];
  const round = async (sizes) => {
    const again = [];
    const tries = await Promise.allSettled(sizes.map((n) => ask(n)));
    tries.forEach((t, i) => {
      if (t.status === 'fulfilled') {
        const got = picturesOf(t.value).slice(0, sizes[i]);
        made.push(...got);
        again.push(...Array(sizes[i] - got.length).fill(1));
      } else if (t.reason?.code === 'count_unsupported' && sizes[i] > 1) {
        again.push(...Array(sizes[i]).fill(1));
      } else {
        failures.push(t.reason);
      }
    });
    return again;
  };
  const sizes = [];
  for (let left = count; left > 0; left -= perRequest) sizes.push(Math.min(perRequest, left));
  const short = await round(sizes);
  // Each make-up request is for one picture, which a request sends or fails: no third round.
  if (short.length) await round(short);
  return { made, failures };
}

/**
 * One picture as it came back, kept: its bytes checked, cut out from green
 * where asked, the area outside a mask copied back, saved as a download.
 */
async function keepPicture(made, { prompt, cutting, kept, references, sessionId, home, convertTo = null }) {
  // What came back is checked, not trusted: a body that says image/png must be one.
  let mediaType = imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType;
  let cutoutNote = null;
  if (cutting) {
    const cut = cutOut(made.data, mediaType);
    if (cut.failed) {
      cutoutNote = `The background was not made transparent: ${cut.failed}. The picture is kept as it came.`;
    } else {
      made = { ...made, data: cut.data };
      mediaType = cut.mediaType;
    }
  }
  // Outside the mask, the picture that was edited, pixel for pixel (D423).
  let keptNote = null;
  let pasted = false;
  if (kept) {
    try {
      const drawn = decodePicture(made.data, mediaType);
      made = { ...made, data: encodePng(keepOutsideMask({ source: kept.source, mask: kept.mask, made: drawn })) };
      mediaType = 'image/png';
      pasted = true;
    } catch (err) {
      keptNote = `The area outside the mask was not copied back (${err.message}); the picture is kept as the model drew it.`;
    }
  }
  // In the format asked (D646), where the image model sent another.
  let convertNote = null;
  if (convertTo) {
    const sent = mediaType;
    const done = convertPicture(made.data, mediaType, convertTo);
    if (done.failed) {
      convertNote = `It is not saved as ${convertTo.toUpperCase()}: ${done.failed}. The picture is kept as the image model sent it.`;
    } else if (done.converted) {
      made = { ...made, data: done.data };
      mediaType = done.mediaType;
      convertNote = `The image model sent ${typeName(sent)}; the agent saved it as ${typeName(mediaType)}.`;
    }
  }
  // Its width and height, from the file as saved (D417): what the card shows and the model is told.
  const dims = imageDimensions(made.data);
  // A download, not an upload (D396): the agent made it, and its line names the conversation.
  const saved = await saveDownload({
    home,
    name: imageFileName(prompt, mediaType),
    data: made.data,
    // Its size too (D420), so Manage → Image can say it without reading the file.
    // An SVG alone (OpenAI's, D648; OpenRouter's vector models) is an `svg`
    // download: Manage → Image shows pictures, and it is not one to draw there.
    record: {
      kind: mediaType === 'image/svg+xml' ? 'svg' : 'image', sessionId, mediaType, model: made.model ?? null,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    },
  });
  // Its SVG (D622), a download beside it.
  const vector = made.svg ? await saveDownload({
    home, name: imageFileName(prompt, 'image/png').replace(/\.png$/, '.svg'), data: made.svg,
    record: { kind: 'svg', sessionId, mediaType: 'image/svg+xml', model: made.model ?? null },
  }) : null;
  const image = {
    stored: saved.stored,
    // Its SVG's path, and its name in Downloads for the card's SVG button (D644).
    ...(vector ? { svg: vector.path, svgStored: vector.stored, svgName: vector.name } : {}),
    // Which folder `stored` names (D396). Absent on a picture made before,
    // which is in `uploads/` and is read from there.
    folder: 'downloads',
    path: saved.path,
    name: saved.name,
    mediaType,
    bytes: saved.bytes,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    model: made.model ?? null,
    ...(references.length ? { edited: references.map((r) => r.path) } : {}),
  };
  return { image, model: made.model ?? null, size: made.size ?? null, cost: made.cost, cutoutNote, keptNote, convertNote, pasted };
}

/** `image/png` as said to the model: "a PNG". */
function typeName(mediaType) {
  const name = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF' }[mediaType] ?? mediaType ?? 'another kind';
  return /^[AEIOU]/.test(name) ? `an ${name}` : `a ${name}`;
}

/**
 * Make the pictures a call asks for (one, or up to four: D436), save them,
 * and say what happened.
 *
 * Returns `{ payload, image, madeImages, note }`: `payload` is what the model
 * reads, `image` (the first) and `madeImages` (all, when more than one was
 * asked for) what the run carries for the panel to draw, `note` the card's line.
 * Never throws; every failure is a payload with a `status` and a `detail`.
 */
export async function makeImage({ provider, input, signal, home, model = null, sessionId = null, workdir = null, attached = [], board = null, svg = false, effort = null }) {
  if (!canMakeImages(provider)) {
    return { payload: { status: 'refused', detail: 'This conversation\'s model cannot make pictures.' }, note: 'No picture' };
  }
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) return { payload: { status: 'refused', detail: 'Say what to draw in `prompt`.' }, note: 'No picture' };
  if (prompt.length > PROMPT_MAX) {
    return { payload: { status: 'refused', detail: `The prompt is over ${PROMPT_MAX} characters.` }, note: 'No picture' };
  }
  // How many (D436), through an API key only (D437): each vendor's own way.
  const count = input?.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > IMAGE_COUNT_MAX) {
    return { payload: { status: 'refused', detail: `count is a whole number from 1 to ${IMAGE_COUNT_MAX}.` }, note: 'No picture' };
  }
  if (count > 1 && !takesCount(provider)) {
    return { payload: { status: 'refused', detail: COUNT_REFUSED }, note: 'No picture' };
  }
  // An empty mask is no mask, and an empty list no references (D666): a model
  // that fills every field sends "" and [].
  if (input?.mask_image === '') input = { ...input, mask_image: undefined };
  if (Array.isArray(input?.reference_images) && !input.reference_images.length) input = { ...input, reference_images: undefined };
  const asked = checkParams(provider, input, model);
  if (asked.refused) return { payload: { status: 'refused', detail: asked.refused }, note: 'No picture' };
  const leftOut = asked.ignored?.length ? `Left out, as they cannot apply: ${asked.ignored.join('; ')}.` : null;
  const { aspectRatio, resolution, quality, outputFormat, compression, transparent, family } = asked;
  const convertTo = asked.convertTo ?? null;
  // Asked by the model (D644), or by the drawboard, whose prompt already says how (D622).
  const svgAsked = asked.svg === true;
  // An animated GIF or an SVG from OpenAI (D648): one picture a call, no mask.
  if (asked.motion && count > 1) {
    return { payload: { status: 'refused', detail: `An ${asked.motion === 'gif' ? 'animated GIF' : 'SVG'} is one picture a call: leave count out, or call again for another.` }, note: 'No picture' };
  }
  if (asked.motion && (input?.mask_image ?? null) !== null) {
    return { payload: { status: 'refused', detail: `An ${asked.motion === 'gif' ? 'animated GIF' : 'SVG'} takes no mask: say in the prompt what to change and what to keep.` }, note: 'No picture' };
  }
  if (svgAsked && count > 1) {
    return { payload: { status: 'refused', detail: 'An SVG is one picture a call: leave count out, or call again for another.' }, note: 'No picture' };
  }
  if (svgAsked && (input?.mask_image ?? null) !== null) {
    return { payload: { status: 'refused', detail: 'An SVG takes no mask: say in the prompt what to change and what to keep.' }, note: 'No picture' };
  }
  svg = svg || svgAsked;
  const { references, refused } = await readReferences(input?.reference_images, home, { workdir, attached, board });
  if (refused) return { payload: { status: 'refused', detail: refused }, note: 'No picture' };
  // A mask only where the backend takes one (D410), said rather than dropped.
  const askedMask = input?.mask_image ?? null;
  if (askedMask !== null && !takesMask(provider, model)) {
    return { payload: { status: 'refused', detail: 'This image model takes no mask: say in the prompt what to change and what to keep.' }, note: 'No picture' };
  }
  const { mask, refused: maskRefused } = await readMask(askedMask, references, home, { workdir, attached, board });
  if (maskRefused) return { payload: { status: 'refused', detail: maskRefused }, note: 'No picture' };
  // The area outside the mask is copied back afterwards (D423), so the picture
  // and the mask are read now, and the result keeps the picture's size, shape
  // and lossless format.
  let kept = null;
  if (mask) {
    kept = readKept(references[0], mask);
    const no = (detail) => ({ payload: { status: 'refused', detail }, note: 'No picture' });
    if (kept.refused) return no(kept.refused);
    const { width, height } = kept.source;
    if (aspectRatio && !sameShape(aspectRatio, kept.source)) {
      return no(`With a mask the picture keeps the size of ${references[0].path}, ${width}×${height}: leave aspect_ratio out.`);
    }
    if (outputFormat && outputFormat !== 'png') {
      return no('With a mask the picture is saved as PNG, so the area outside it stays exactly as it was: leave output_format out.');
    }
  }
  // Gemini is shown the mask as a picture after the others, and told what it means (D421).
  let shown = references;
  let maskWords = null;
  if (mask && maskKind(provider, model) === 'guide') {
    // The guide is one more picture, so it needs room among the model's (OpenRouter lists how many).
    const room = provider?.type === 'openrouter-key'
      ? openrouterSpecOf(provider, model).maxReferences
      : (imageFamily(provider) === 'gemini' ? geminiSpec().maxReferences : Infinity);
    if (references.length + 1 > room) {
      return {
        payload: { status: 'refused', detail: `This image model takes at most ${room} pictures, and the mask is sent as one of them: pass at most ${room - 1} in reference_images.` },
        note: 'No picture',
      };
    }
    const guide = maskGuide(Buffer.from(mask.data, 'base64'), mask.path);
    if (guide.refused) return { payload: { status: 'refused', detail: guide.refused }, note: 'No picture' };
    shown = [...references, guide.reference];
    maskWords = MASK_GUIDE_PROMPT;
  }

  // Gemini draws on green and the green is cut out below (D411), but for
  // Nano Banana 3, which draws transparency itself (D606); likewise an
  // OpenRouter model that lists no background (D416).
  const cutting = asked.cutting ?? (transparent && family === 'gemini');
  // The pictures it is given, for Manage → Image (D428): sent once the call is made, whatever comes back.
  recordUsedImages(home, references.map((r) => {
    const bytes = Buffer.from(r.data, 'base64');
    const dims = imageDimensions(bytes);
    return { real: r.real, origin: r.origin, mediaType: r.mediaType, bytes: bytes.length, ...(dims ?? {}) };
  }), { sessionId });
  const started = Date.now();
  const request = async (n = 1) => provider.generateImage({
    prompt: [svgAsked ? svgPrompt(prompt) : prompt, maskWords, cutting ? CUTOUT_PROMPT : null].filter(Boolean).join('\n\n'),
    aspectRatio,
    transparent: transparent && !cutting,
    ...(resolution ? { resolution } : {}),
    ...(quality ? { quality } : {}),
    ...(outputFormat ? { outputFormat } : {}),
    ...(compression !== null ? { compression } : {}),
    // A GIF's frames (D648).
    ...(asked.frames ? { frames: asked.frames } : {}),
    ...(asked.frameMs ? { frameMs: asked.frameMs } : {}),
    references: shown,
    ...(mask && maskKind(provider, model) === 'native' ? { mask } : {}),
    signal,
    // The picture model a chat's Settings chose, or the key's first ticked (D385).
    ...(model ? { model } : {}),
    // Several in one request, as the vendor's API takes them (D437).
    ...(n > 1 ? { count: n } : {}),
    // As an SVG too (D622).
    ...(svg ? { svg: true } : {}),
    // Its effort, from Settings or a generator (D656).
    ...effortArgs(provider, model, effort),
  });
  const perRequest = count > 1 && !svg ? Math.max(1, Math.min(count, provider.picturesPerRequest?.(model) ?? 1)) : 1;
  const { made, failures } = await requestPictures(request, count, perRequest);
  const missing = count - made.length;
  if (!made.length) {
    const err = failures[0];
    const stopped = signal?.aborted || err?.code === 'aborted';
    return {
      payload: { status: stopped ? 'stopped' : 'failed', detail: stopped ? 'Stopped before the picture was made.' : (err?.message ?? String(err)) },
      note: stopped ? 'Stopped' : 'The picture could not be made',
    };
  }

  // Each kept as one picture is: checked, cut out, pasted, saved, in the order asked.
  const pictures = [];
  for (const one of made) pictures.push(await keepPicture(one, { prompt, cutting, kept, references, sessionId, home, convertTo }));
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const first = pictures[0];
  const madeBy = first.model;
  // What the pictures cost, in dollars, all of them: as OpenRouter says (D416), by the tokens Google and OpenAI count (D622, D657).
  const costs = pictures.map((p) => p.cost).filter(Number.isFinite);
  const cost = costs.length ? costs.reduce((a, b) => a + b, 0) : null;
  const cutDone = cutting && pictures.every((p) => !p.cutoutNote);
  const changed = references.length ? 'Changed' : 'Made';
  const madeAt = Object.values(effortArgs(provider, model, effort))[0] ?? null;
  const note = (made) => `${made} · ${madeBy ?? 'image model'}${madeAt ? ` · ${madeAt} effort` : ''}${cutDone ? ' · cut out' : ''}${first.image.svg ? ' · SVG' : ''}`
    + `${cost !== null ? ` · $${cost.toFixed(cost < 0.01 ? 4 : 2)}` : ''} · ${seconds} s`;
  const transparentOf = (p) => (cutting ? (p.cutoutNote ? 'not done' : 'emulated') : 'native');
  const facts = (p) => ({
    path: p.image.path,
    mediaType: p.image.mediaType,
    bytes: p.image.bytes,
    // The size asked of the model; not the picture's once it is pasted to the original's (D423).
    ...(p.size && !p.pasted ? { size: p.size } : {}),
    ...(p.image.width ? { width: p.image.width, height: p.image.height } : {}),
  });

  if (count === 1) {
    return {
      payload: {
        status: 'created',
        ...facts(first),
        model: madeBy,
        ...(madeAt ? { effort: madeAt } : {}),
        ...(mask ? { masked: true } : {}),
        ...(first.image.svg ? { svg: first.image.svg } : {}),
        ...(resolution ? { resolution } : {}),
        ...(transparent ? { transparent: transparentOf(first) } : {}),
        ...(cost !== null ? { cost } : {}),
        seconds,
        detail: [
          leftOut,
          first.image.svg ? `Its SVG is ${first.image.svg}, beside the PNG; the user can download it from the picture's card.` : null,
          first.cutoutNote,
          first.keptNote,
          first.convertNote,
          first.pasted ? `Outside the mask it is ${references[0].path}, pixel for pixel, at that picture's size.` : null,
          first.image.mediaType === 'image/svg+xml'
            // An SVG alone (D648): not a picture to edit from.
            ? 'The user can see the SVG in the chat and save it there, and finds it later in Manage → Files → Downloads. It cannot be a reference picture: to change it, call generate_image again with a new prompt.'
            : first.image.mediaType === 'image/gif'
              // An animated GIF (D648): OpenAI edits from PNG, JPEG or WebP.
              ? 'The user can see it play in the chat, and finds it later in Manage → Image and Manage → Files → Downloads. To change it, call generate_image again with a new prompt.'
              : 'The user can see the picture in the chat, and finds it later in Manage → Image and Manage → Files → Downloads. To change it, call generate_image again with this path in reference_images.',
          asked.frames || asked.motion === 'gif' ? `It is an animated GIF of ${asked.frames ?? GIF_FRAMES.default} frames, ${asked.frameMs ?? GIF_FRAME_MS.default} ms each.` : null,
        ].filter(Boolean).join(' '),
      },
      image: first.image,
      note: note(`${changed} a picture`),
    };
  }

  // Several (D436): each picture's facts, and what went wrong with any, said once.
  const notes = [...new Set(pictures.flatMap((p) => [p.cutoutNote, p.keptNote, p.convertNote]).filter(Boolean))];
  const why = [...new Set(failures.map((err) => (err?.code === 'aborted' ? 'stopped' : (err?.message ?? String(err)))))];
  if (missing && !why.length) why.push('the image model sent fewer than asked for');
  return {
    payload: {
      status: 'created',
      pictures: pictures.map((p) => ({ ...facts(p), ...(transparent ? { transparent: transparentOf(p) } : {}) })),
      ...(missing ? { asked: count } : {}),
      model: madeBy,
      ...(madeAt ? { effort: madeAt } : {}),
      ...(mask ? { masked: true } : {}),
      ...(resolution ? { resolution } : {}),
      ...(cost !== null ? { cost } : {}),
      seconds,
      detail: [
        leftOut,
        missing ? `${missing} of ${count} could not be made: ${why.join('; ')}.` : null,
        ...notes,
        first.pasted ? `Outside the mask each is ${references[0].path}, pixel for pixel, at that picture's size.` : null,
        `The user can see the ${pictures.length} pictures in the chat, side by side, and finds them later in Manage → Image and Manage → Files → Downloads.`
          + ' To change one, call generate_image again with its path in reference_images.',
      ].filter(Boolean).join(' '),
    },
    image: first.image,
    madeImages: pictures.map((p) => p.image),
    note: note(`${changed} ${missing ? `${pictures.length} of ${count}` : count} pictures`),
  };
}
