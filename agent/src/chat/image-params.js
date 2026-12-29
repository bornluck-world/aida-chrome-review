/**
 * What each image backend can be asked for (D411), in one place: the
 * `generate_image` schema, the request each provider sends, and the table in
 * a chat's Settings → Image are all read from here, so they cannot disagree.
 *
 * Two families. **Gemini** — Antigravity (IDE or CLI) and a Google key — draws
 * through `generateContent` with `generationConfig.imageConfig`. **OpenAI** —
 * a Codex sign-in and an OpenAI key — draws through the Images API (gpt-image).
 * Values from the vendors' documentation (docs/image-generation-findings.md,
 * "Parameters"); which of them the subscriptions honour is marked there.
 *
 * A third, **OpenRouter** (D416), draws through OpenRouter's Images API, and
 * each of its picture models lists what it takes (`/images/models`):
 * `openrouterSpec` reads one model's list, and the tool offers that model
 * only those.
 */

/** Every ratio Gemini's `imageConfig.aspectRatio` takes. */
export const GEMINI_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'];
/** Gemini's: the ones gpt-image can make, no wider than 3:1. */
export const OPENAI_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** Before D411, all either family was offered; a provider of no known family keeps these. */
export const BASIC_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];

/** `imageConfig.imageSize`. `512` is Gemini 3.1 Flash Image's only. Upper-case K: `1k` is refused. */
export const GEMINI_RESOLUTIONS = ['512', '1K', '2K', '4K'];

/**
 * What each Gemini picture model takes (D606), from Google's image-generation
 * page: Nano Banana 3, 2.1 and 3.1 Flash Image the 14 ratios, Nano Banana Pro
 * and 2.5 Flash Image the first 10 (none narrower than 9:16 or wider than
 * 21:9); sizes by model, 8K on Nano Banana 3 only, none on 2.5 Flash Image.
 * Nano Banana 3 draws a transparent background itself
 * (`imageConfig.background: "transparent"`, measured: a PNG with a clean alpha
 * channel); the rest are drawn on green and cut out. Matched by the start of
 * the id, so `-preview` ids read as their model. A model not listed here (3.1
 * Flash Lite Image, which the page gives no table for, or a newer one) is
 * offered everything Gemini takes, as before.
 */
export const GEMINI_RATIOS_10 = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** "Mix up to 14 reference images" — every Gemini picture model (D606). */
export const GEMINI_MAX_REFERENCES = 14;
const GEMINI_MODELS = [
  { match: /^gemini-nano-banana-3(?![.\d])/, ratios: GEMINI_RATIOS, resolutions: ['1K', '2K', '4K', '8K'], transparent: 'native', maps: true, svg: true, thinks: true },
  { match: /^gemini-nano-banana-2\.1/, ratios: GEMINI_RATIOS, resolutions: ['1K', '2K', '4K'] },
  { match: /^gemini-3\.1-flash-image/, ratios: GEMINI_RATIOS, resolutions: ['512', '1K', '2K', '4K'] },
  { match: /^(gemini-3-pro-image|nano-banana-pro)/, ratios: GEMINI_RATIOS_10, resolutions: ['1K', '2K', '4K'] },
  // A PNG whatever is asked (D646, measured): JPEG is converted by the agent.
  { match: /^gemini-2\.5-flash-image/, ratios: GEMINI_RATIOS_10, resolutions: [], sends: 'png' },
];

/**
 * The file types `generate_image` takes on every Gemini picture model (D646):
 * asked of Google through a key (`responseFormat.image.mimeType`), converted
 * by the agent where it is not followed (Gemini 2.5 Flash Image, a sign-in,
 * OpenRouter). Each model measured sends JPEG when none is asked, 2.5 Flash
 * Image PNG.
 */
export const GEMINI_FORMATS = ['png', 'jpeg'];

/** A Gemini picture model on OpenRouter (D646), whose listing names no format: png or jpeg, converted by the agent. */
export function openrouterGemini(model) {
  return typeof model === 'string' && /^google\/gemini-/.test(model);
}

/**
 * Google's picture models that refuse several candidates in one request
 * (D438, D658), as measured: Gemini 3.1 Flash Image (D437), and 2.5 Flash
 * Image, 3.1 Flash Lite Image and 3 Pro Image Preview ("Multiple candidates
 * is not enabled for this model", 2026-12-07), and Nano Banana 3 and 2.1,
 * the same words (2026-12-29, D663, D664): every one Google lists. Asked one
 * picture a request from the start, all at once, rather than refused once
 * first. A model not seen yet is still asked for several, and asked again one
 * at a time if it refuses.
 */
const ONE_CANDIDATE = /^(gemini-3\.1-flash-image|gemini-2\.5-flash-image|gemini-3\.1-flash-lite-image|gemini-3-pro-image|gemini-nano-banana-3(?![.\d])|gemini-nano-banana-2\.1(?![\d]))/;
/** How many candidates one request may ask of Google's picture model, at most `most` (D437). */
export function geminiPerRequest(model, most) {
  return ONE_CANDIDATE.test(String(model ?? '').replace(/^models\//, '')) ? 1 : most;
}

/** One Gemini picture model's ratios, sizes and transparency (D606); everything, emulated, for one not known. */
export function geminiSpec(model = null) {
  const id = typeof model === 'string' ? model.replace(/^models\//, '') : '';
  const known = id ? GEMINI_MODELS.find((m) => m.match.test(id)) : null;
  return {
    model: id || null,
    known: Boolean(known),
    ratios: known?.ratios ?? GEMINI_RATIOS,
    resolutions: known?.resolutions ?? GEMINI_RESOLUTIONS,
    transparent: known?.transparent ?? 'emulated',
    // Depth, normals and segments drawn to the pixel, and a picture as an SVG (D622).
    maps: known?.maps === true,
    svg: known?.svg === true,
    // Its thinking set by `thinkingLevel` (D656): minimal, medium or high.
    thinks: known?.thinks === true,
    // What it sends when no format is asked (D646): JPEG, PNG on 2.5 Flash Image; null where not known.
    sends: known ? (known.sends ?? 'jpeg') : null,
    maxReferences: GEMINI_MAX_REFERENCES,
  };
}
/** Mapped to a `WxH` by `openaiImageSize`. */
export const OPENAI_RESOLUTIONS = ['1K', '2K', '4K'];
export const OPENAI_QUALITIES = ['low', 'medium', 'high', 'auto'];
/** gpt-image-2.5 and 2.6 Sunburst and Flare, the dated ones too (D653). */
export const OPENAI_DRAWER = /^gpt-image-(\d+\.\d+)-(sunburst|flare)(?:-(\d{4}-\d{2}-\d{2}))?$/;
/**
 * Theirs through an OpenAI key (D656): xhigh and max besides, as OpenAI's
 * reference says ("GPT Image 2.6 and 2.5 Sunburst and Flare also support
 * `xhigh` and `max`"), and as measured on 2.6 and 2.5 Flare.
 */
export const OPENAI_RICH_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'];

/** The qualities an OpenAI model takes through `via` (D656). */
export function openaiQualities(model = null, via = null) {
  return via === 'key' && typeof model === 'string' && OPENAI_DRAWER.test(model) ? OPENAI_RICH_QUALITIES : OPENAI_QUALITIES;
}

/**
 * Effort for a picture (D656), set in a chat's Settings → Image and on the
 * drawboard, never by the chatting model. Nano Banana 3 through a Google key:
 * `thinkingLevel` minimal, medium or high (`low` is refused). gpt-image-2.6
 * Sunburst and Flare through an OpenAI key: `complexity` low, medium or high,
 * "computation spent planning the image, independently of rendering
 * quality", and the same as the effort of the model that writes an SVG
 * (`svg.reasoning.effort`); 2.5 refuses every `complexity` (measured).
 */
export const GEMINI_EFFORTS = ['minimal', 'medium', 'high'];
export const OPENAI_EFFORTS = ['low', 'medium', 'high'];

/** `{ values, sent }` for a picture model on a provider of `type`, or null where it takes none. */
export function imageEfforts(type, model = null) {
  if (type === 'gemini-key' && geminiSpec(model).thinks) return { values: GEMINI_EFFORTS, sent: 'thinkingLevel' };
  if (type === 'codex-key' && typeof model === 'string' && /^gpt-image-2\.6-(sunburst|flare)/.test(model)) return { values: OPENAI_EFFORTS, sent: 'complexity' };
  return null;
}

/** Why a picture model takes no effort, in words (D656). */
export function noEffortWhy(type, model = null) {
  if (type === 'codex-key' && typeof model === 'string' && OPENAI_DRAWER.test(model)) return `OpenAI refuses an effort (complexity) on ${model}: only gpt-image-2.6 Sunburst and Flare take one.`;
  return 'Only Nano Banana 3 through a Google key and gpt-image-2.6 Sunburst and Flare through an OpenAI key take an effort.';
}
export const OPENAI_FORMATS = ['png', 'jpeg', 'webp'];

/** gpt-image-2's size limits. */
/**
 * How many pictures one `generate_image` call may make (D436), through an API
 * key only, each vendor's own way (D437). A sign-in makes one.
 */
export const IMAGE_COUNT_MAX = 4;
const COUNTS = Array.from({ length: IMAGE_COUNT_MAX }, (_, i) => String(i + 1));

export const OPENAI_MAX_EDGE = 3840;
export const OPENAI_MIN_PIXELS = 655_360;
export const OPENAI_MAX_PIXELS = 8_294_400;
const LONG_EDGE = { '1K': 1024, '2K': 2048, '4K': OPENAI_MAX_EDGE };

const GEMINI_TYPES = new Set(['antigravity', 'antigravity-cli', 'gemini-key']);
const OPENAI_TYPES = new Set(['codex', 'codex-key']);

/** `gemini`, `openai`, `openrouter`, or null for a provider of none. */
export function imageFamily(provider) {
  const type = typeof provider === 'string' ? provider : provider?.type;
  if (GEMINI_TYPES.has(type)) return 'gemini';
  if (OPENAI_TYPES.has(type)) return 'openai';
  if (type === 'openrouter-key') return 'openrouter';
  return null;
}

/**
 * Every value OpenRouter's Images API documents (D416). A model takes the ones
 * its `/images/models` entry lists, often fewer.
 */
export const OPENROUTER_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '1:2', '2:1', '9:21', '21:9', '1:4', '4:1', '1:8', '8:1'];
export const OPENROUTER_RESOLUTIONS = ['512', '768', '1K', '1.5K', '2K', '4K'];
export const OPENROUTER_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
export const OPENROUTER_FORMATS = ['png', 'jpeg', 'webp', 'gif', 'svg'];

/**
 * What one OpenRouter picture model takes (D416), from its `/images/models`
 * entry: `{ type: 'enum', values }` or `{ type: 'range', min, max }` per
 * parameter. `auto` is left out of the ratios, as leaving the shape out is the
 * same. A transparent background is `native` where `background` lists
 * `transparent`, otherwise `emulated`: drawn on green and cut out, as on
 * Gemini. With no list at all, the model is offered a prompt alone.
 */
export function openrouterSpec(params) {
  const p = params && typeof params === 'object' ? params : {};
  const enumOf = (k) => (p[k]?.type === 'enum' && Array.isArray(p[k].values) ? p[k].values.filter((v) => typeof v === 'string') : []);
  const range = (k) => (p[k]?.type === 'range' ? { min: Number.isInteger(p[k].min) ? p[k].min : 0, max: Number.isInteger(p[k].max) ? p[k].max : 100 } : null);
  return {
    ratios: enumOf('aspect_ratio').filter((v) => v !== 'auto'),
    resolutions: enumOf('resolution'),
    qualities: enumOf('quality'),
    formats: enumOf('output_format'),
    compression: range('output_compression'),
    transparent: enumOf('background').includes('transparent') ? 'native' : 'emulated',
    maxReferences: range('input_references')?.max ?? 0,
    // How many pictures one request makes (D437): its `n`, else one.
    maxCount: Math.max(1, range('n')?.max ?? 1),
  };
}

/** The ratios a family takes; on Gemini, the drawing model's (D606). */
export function ratiosFor(family, model = null) {
  if (family === 'gemini') return geminiSpec(model).ratios;
  if (family === 'openai') return OPENAI_RATIOS;
  return BASIC_RATIOS;
}

/** The resolutions a family takes, or none; on Gemini, the drawing model's (D606). */
export function resolutionsFor(family, model = null) {
  if (family === 'gemini') return geminiSpec(model).resolutions;
  if (family === 'openai') return OPENAI_RESOLUTIONS;
  return [];
}

const round16 = (n) => Math.max(16, Math.round(n / 16) * 16);

/** The size the Codex client sends for the shapes it had (D378), kept where no resolution is asked. */
const CLASSIC_SIZE = {
  '1:1': '1024x1024',
  '3:2': '1536x1024', '4:3': '1536x1024', '16:9': '1536x1024',
  '2:3': '1024x1536', '3:4': '1024x1536', '9:16': '1024x1536',
};

/**
 * A gpt-image `size` from a resolution and a ratio (D411).
 *
 * Neither: `auto`. A ratio alone: the size the Codex client sends for it, or,
 * for a ratio it never had, the exact size at 1K. A resolution: its long edge
 * (1024, 2048, 3840), the short edge from the ratio (square when none), both
 * multiples of 16, then fitted to gpt-image-2's limits — at most 3840 a side
 * and 8,294,400 pixels, at least 655,360 — by moving the long edge in steps of
 * 16. So 4K square is 2880×2880, and 1K 21:9 grows to 1248×528.
 */
export function openaiImageSize(resolution = null, aspectRatio = null) {
  if (!resolution && !aspectRatio) return 'auto';
  if (!resolution && CLASSIC_SIZE[aspectRatio]) return CLASSIC_SIZE[aspectRatio];
  const [a, b] = String(aspectRatio ?? '1:1').split(':').map(Number);
  const major = Math.max(a, b);
  const minor = Math.min(a, b);
  const shortOf = (long) => round16((long * minor) / major);
  let long = LONG_EDGE[resolution ?? '1K'] ?? 1024;
  while (long > 16 && long * shortOf(long) > OPENAI_MAX_PIXELS) long -= 16;
  while (long < OPENAI_MAX_EDGE && long * shortOf(long) < OPENAI_MIN_PIXELS) long += 16;
  const short = shortOf(long);
  return a >= b ? `${long}x${short}` : `${short}x${long}`;
}

/** The prompt Gemini gets for a transparent background, which it cannot draw (D411): a key colour to cut out. */
export const CUTOUT_PROMPT = 'Isolated on a flat, solid, pure green (#00FF00) background filling the whole frame, evenly lit,'
  + ' with no shadow, gradient, floor or reflection, and no green anywhere in the subject itself.';

/**
 * The OpenRouter column of Settings → Image (D416): the drawing model's own
 * values when an OpenRouter model draws (`spec`), or everything the API
 * documents, each model taking some, when none does (`null`).
 */
function openrouterColumn(spec) {
  const any = spec === null;
  const values = (mine, all) => (any ? all : mine);
  const cell = (list, all, extra = {}) => (any || list.length ? { default: 'model’s choice', values: values(list, all), ...extra } : null);
  const some = any ? { note: 'each model takes some of these; its own show when it draws' } : {};
  return {
    count: {
      default: '1',
      values: COUNTS,
      note: any
        ? 'in one request (n) where the model makes several; else one request per picture, sent at once'
        : (spec.maxCount > 1 ? `in one request (n, up to ${spec.maxCount} on this model)` : 'one request per picture, sent at once: this model makes one at a time'),
    },
    resolution: cell(spec?.resolutions ?? [], OPENROUTER_RESOLUTIONS, some),
    aspect_ratio: cell(spec?.ratios ?? [], OPENROUTER_RATIOS, some),
    transparent_background: {
      default: 'off',
      values: ['on', 'off'],
      note: any
        ? 'native where the model lists background (PNG or WebP), else drawn on green and cut out'
        : (spec.transparent === 'native' ? 'native; PNG or WebP only' : 'emulated: drawn on green, cut out by the agent, saved as PNG'),
    },
    quality: cell(spec?.qualities ?? [], OPENROUTER_QUALITIES, some),
    output_format: spec?.convertFormats && !spec.formats.length
      // A Gemini model, which lists none (D646): what came back converted by the agent.
      ? { default: 'model’s choice', values: GEMINI_FORMATS, note: 'converted by the agent: OpenRouter lists no format for this model' }
      : cell(spec?.formats ?? [], OPENROUTER_FORMATS, some),
    output_compression: any || spec.compression
      ? { default: 'model’s choice', values: [any ? '0–100' : `${spec.compression.min}–${spec.compression.max}`], note: 'JPEG and WebP only' }
      : null,
    reference_images: any
      ? { default: 'none', values: ['as the model lists'], note: 'up to 16 on most' }
      : (spec.maxReferences > 0 ? { default: 'none', values: [`up to ${spec.maxReferences}`] } : null),
    // Gemini models only, shown the mask as a guide picture (D421).
    mask_image: any || spec.guideMask
      ? { default: 'none', values: ['a PNG'], note: any ? 'Gemini models only, as a black-and-white guide picture' : 'as a black-and-white guide picture; the area outside it is copied back pixel for pixel' }
      : null,
  };
}

/**
 * Every parameter of both families, with its default and every value it
 * takes, for the table in Settings → Image (D411). Read-only there. With
 * `openrouter` given (a model's spec, or null for none drawing), each row has
 * an OpenRouter column too (D416); left out, it has none.
 */
export function imageParamsTable(openrouter = undefined, { geminiModel = null, svg = null, via = null, openai = null } = {}) {
  const rows = imageParamsRows(geminiModel, svg, via, openai);
  if (openrouter === undefined) return rows;
  const column = openrouterColumn(openrouter);
  return rows.map((row) => ({ ...row, openrouter: column[row.name] ?? null }));
}

/**
 * The OpenAI models that make an SVG and an animated GIF (D647, D648): "Both
 * models support … SVG output, and animated GIF output through the Image API",
 * the image-generation guide says of gpt-image-2.6 Sunburst and Flare, each
 * behind OpenAI's preview access, which an OpenAI key was measured to have.
 * Offered through a key only: a Codex sign-in's client sends no such format.
 */
const OPENAI_SVG_GIF = /^gpt-image-2\.6-/;

/** `gif` and `svg` (D648). */
export const OPENAI_MOTION_FORMATS = ['gif', 'svg'];

/** The text model that writes an OpenAI SVG (`svg.model`, required, D648): small, and measured. */
export const OPENAI_SVG_AUTHOR = 'gpt-5.6-luna';

/** A GIF's frames: 2–16, 9 unasked; each shown for 200 ms unasked, at least 20 (OpenAI's reference). */
export const GIF_FRAMES = { min: 2, max: 16, default: 9 };
export const GIF_FRAME_MS = { min: 20, default: 200 };

/** Whether `model` through `via` takes gif and svg (D648). */
export function openaiMotion(model, via) {
  return via === 'key' && typeof model === 'string' && OPENAI_SVG_GIF.test(model);
}

/** The formats an OpenAI model takes through `via` (D648): png, jpeg, webp, and gif and svg on gpt-image-2.6. */
export function openaiFormats(model = null, via = null) {
  return openaiMotion(model, via) ? [...OPENAI_FORMATS, ...OPENAI_MOTION_FORMATS] : OPENAI_FORMATS;
}

/**
 * One GIF frame's size (D648). OpenAI draws the frames on one sheet, which
 * must keep within 3840 a side and gpt-image's pixel budget: measured, 2
 * frames at 1024 square are refused (a 4×2 sheet, 4096 wide), 2 at 960
 * square and 9 at 960×544 drawn, 16 at 960 square refused (3840×3840, over
 * the budget). So each frame's long edge is at most 960, and its pixels at
 * most the budget over the sheet's cells: 8 for up to 8 frames, 9 for 9, 16
 * past that (16 at 720 square). The shape kept, sides multiples of 16.
 */
export function gifFrameSize(aspectRatio = null, frames = GIF_FRAMES.default) {
  const cells = frames <= 8 ? 8 : frames <= 9 ? 9 : 16;
  const budget = OPENAI_MAX_PIXELS / cells;
  const [a, b] = String(aspectRatio ?? '1:1').split(':').map(Number);
  const major = Math.max(a, b) || 1;
  const minor = Math.min(a, b) || 1;
  let long = 960;
  const shortOf = (l) => round16((l * minor) / major);
  while (long > 16 && long * shortOf(long) > budget) long -= 16;
  const short = shortOf(long);
  return a >= b ? `${long}x${short}` : `${short}x${long}`;
}

/**
 * The OpenAI Format cell (D647, D648): png, jpeg or webp, png the default, as
 * OpenAI's reference has them; transparency in png or webp alone; a masked
 * edit saved as PNG (D423), on a key only, as a mask is; untried on a Codex
 * sign-in, whose own client sends no format; and gif and svg on
 * gpt-image-2.6 through a key. `openai` is `{ model, via }` when an OpenAI
 * model draws, `via` 'key' or 'sign-in'; null when none does.
 */
function openaiFormatCell(openai = null) {
  const model = openai?.model ?? null;
  const signIn = openai?.via === 'sign-in';
  const motion = openaiMotion(model, openai?.via ?? null);
  const how = `gif: frame_count ${GIF_FRAMES.min}–${GIF_FRAMES.max} (${GIF_FRAMES.default}), frame_duration_ms (${GIF_FRAME_MS.default}),`
    + ` frames up to 960 px; svg: the SVG alone, written by ${OPENAI_SVG_AUTHOR}, from the prompt or of reference pictures; each one picture, no mask,`
    + ' no transparency, no compression';
  const svgGif = signIn
    ? null
    : (motion
      ? `${how}`
      : (model ? null : `gif and svg on gpt-image-2.6 Sunburst and Flare through an OpenAI key (${how})`));
  return {
    default: 'png',
    values: motion ? openaiFormats(model, 'key') : OPENAI_FORMATS,
    note: [
      'transparent needs png or webp',
      signIn ? 'sent to a Codex sign-in, untried there' : 'a masked edit is saved as PNG',
      svgGif,
    ].filter(Boolean).join('; '),
  };
}

/**
 * The Gemini Format cell (D646): png or jpeg on every model and route, asked
 * of Google through a key (`via` 'key') and converted by the agent where it is
 * not followed; and an SVG beside the PNG on Nano Banana 3 through a Google key
 * (D644), `svg` false where the route is known to be another, null where not
 * known.
 */
function geminiFormatCell(g, on, svg, via) {
  const signIn = via === 'sign-in' || (g.svg && svg === false);
  const values = [...GEMINI_FORMATS, ...(g.svg && !signIn ? ['svg'] : [])];
  const asked = signIn
    ? 'converted by the agent: a sign-in takes no format'
    : (g.sends === 'png'
      ? `jpeg${on} converted by the agent: it sends PNG whatever is asked`
      : (g.known ? 'asked of Google' : 'asked of Google through a key, converted by the agent where it is not followed'));
  const svgNote = g.svg
    ? (signIn
      ? `svg${on} through a Google key only, not a sign-in`
      : `svg${on}: an SVG beside the PNG, nested groups, words kept as text; one picture a call, no mask, no transparent background; through a Google key only`)
    : (g.known ? null : 'svg on Nano Banana 3 through a Google key only');
  return {
    default: signIn || !g.sends ? 'as returned' : g.sends,
    values,
    note: [asked, 'PNG when transparent, as JPEG has none', signIn || !g.known ? 'JPEG from Antigravity' : null, svgNote].filter(Boolean).join('; '),
  };
}

/**
 * With `geminiModel`, the Gemini column is that model's (D606): its ratios,
 * its sizes, and whether it draws transparency itself. Without one (none
 * drawing, or a model not known), every value Gemini takes, as before.
 */
function imageParamsRows(geminiModel = null, svg = null, via = null, openai = null) {
  const g = geminiSpec(geminiModel);
  const on = g.known ? ` on ${g.model}` : '';
  return [
    {
      name: 'count',
      label: 'Pictures',
      gemini: {
        default: '1',
        values: COUNTS,
        note: geminiModel && geminiPerRequest(geminiModel, 2) === 1
          ? `Google key only: one request per picture, sent at once, as ${g.model ?? geminiModel} refuses several in one; Antigravity makes one`
          : 'Google key only, in one request (candidateCount), or one request per picture, sent at once, where the model refuses that (every Gemini picture model tried does: Nano Banana 3 and 2.1, Gemini 3.1 Flash Image, 2.5 Flash Image, 3.1 Flash Lite Image and 3 Pro Image); Antigravity makes one',
      },
      openai: { default: '1', values: COUNTS, note: 'OpenAI key only, in one request (n); a Codex sign-in makes one' },
    },
    {
      name: 'resolution',
      label: 'Resolution',
      gemini: g.resolutions.length
        ? { default: '1K', values: g.resolutions, note: g.known ? `the sizes${on}` : '512 on Gemini 3.1 Flash Image only, 8K on Nano Banana 3 only' }
        : { default: 'one size per shape', values: [], note: `no sizes${on}` },
      openai: { default: 'auto', values: OPENAI_RESOLUTIONS, note: 'long edge 1024, 2048 or 3840 px; fitted to 3840 px a side and 8.3 MP' },
    },
    {
      name: 'aspect_ratio',
      label: 'Aspect ratio',
      gemini: { default: 'model’s choice', values: g.ratios, ...(g.known ? { note: `the shapes${on}` } : { note: '10 of them on Nano Banana Pro and 2.5 Flash Image: none narrower than 9:16 or wider than 21:9' }) },
      openai: { default: 'auto', values: OPENAI_RATIOS, note: 'no wider than 3:1' },
    },
    {
      name: 'transparent_background',
      label: 'Transparent background',
      gemini: {
        default: 'off',
        values: ['on', 'off'],
        note: g.transparent === 'native'
          ? `native${on}; saved as PNG`
          : (g.known ? `emulated${on}: drawn on green, cut out by the agent, saved as PNG` : 'native on Nano Banana 3; elsewhere emulated: drawn on green, cut out by the agent, saved as PNG'),
      },
      openai: { default: 'off (opaque)', values: ['on', 'off'], note: 'native; PNG or WebP only' },
    },
    {
      name: 'quality',
      label: 'Quality',
      gemini: null,
      openai: openai?.model
        ? { default: 'auto', values: openaiQualities(openai.model, openai.via) }
        : { default: 'auto', values: OPENAI_QUALITIES, note: 'xhigh and max as well on gpt-image-2.5 and 2.6 Sunburst and Flare through an OpenAI key' },
    },
    {
      // Set in Settings, beside the image model (D656); the model does not choose it.
      name: 'effort',
      label: 'Effort',
      gemini: g.thinks && via !== 'sign-in'
        ? { default: 'Google’s own', values: GEMINI_EFFORTS, note: `thinkingLevel${on}, set beside the image model; low is refused` }
        : (g.known ? null : { default: 'Google’s own', values: GEMINI_EFFORTS, note: 'on Nano Banana 3 through a Google key only (thinkingLevel), set beside the image model' }),
      openai: openai?.model
        ? (imageEfforts(openai.via === 'key' ? 'codex-key' : 'codex', openai.model)
          ? { default: 'the model’s own', values: OPENAI_EFFORTS, note: 'complexity, how much it plans the picture, set beside the image model; also the SVG author’s effort' }
          : null)
        : { default: 'the model’s own', values: OPENAI_EFFORTS, note: 'on gpt-image-2.6 Sunburst and Flare through an OpenAI key only (complexity), set beside the image model' },
    },
    {
      name: 'output_format',
      label: 'Format',
      gemini: geminiFormatCell(g, on, svg, via),
      openai: openaiFormatCell(openai),
    },
    {
      name: 'output_compression',
      label: 'Compression',
      gemini: null,
      openai: { default: '100', values: ['0–100'], note: 'JPEG and WebP only' },
    },
    {
      name: 'reference_images',
      label: 'Reference pictures',
      gemini: { default: 'none', values: [`up to ${GEMINI_MAX_REFERENCES}`], note: 'a mask counts as one of them' },
      openai: { default: 'none', values: ['up to 100'], note: 'the backend may take fewer' },
    },
    {
      name: 'mask_image',
      label: 'Mask',
      gemini: { default: 'none', values: ['a PNG'], note: 'shown to the model as a black-and-white guide picture; the area outside it is copied back pixel for pixel' },
      openai: { default: 'none', values: ['a PNG'], note: 'OpenAI key only; the area outside it is copied back pixel for pixel' },
    },
  ];
}
