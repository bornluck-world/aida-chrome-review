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
 */

/** Every ratio Gemini's `imageConfig.aspectRatio` takes. */
export const GEMINI_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'];
/** Gemini's: the ones gpt-image can make, no wider than 3:1. */
export const OPENAI_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** Before D411, all either family was offered; a provider of no known family keeps these. */
export const BASIC_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];

/** `imageConfig.imageSize`. `512` is Gemini 3.1 Flash Image's only. Upper-case K: `1k` is refused. */
export const GEMINI_RESOLUTIONS = ['512', '1K', '2K', '4K'];
/** Mapped to a `WxH` by `openaiImageSize`. */
export const OPENAI_RESOLUTIONS = ['1K', '2K', '4K'];
export const OPENAI_QUALITIES = ['low', 'medium', 'high', 'auto'];
export const OPENAI_FORMATS = ['png', 'jpeg', 'webp'];

/** gpt-image-2's size limits. */
export const OPENAI_MAX_EDGE = 3840;
export const OPENAI_MIN_PIXELS = 655_360;
export const OPENAI_MAX_PIXELS = 8_294_400;
const LONG_EDGE = { '1K': 1024, '2K': 2048, '4K': OPENAI_MAX_EDGE };

const GEMINI_TYPES = new Set(['antigravity', 'antigravity-cli', 'gemini-key']);
const OPENAI_TYPES = new Set(['codex', 'codex-key']);

/** `gemini`, `openai`, or null for a provider of neither. */
export function imageFamily(provider) {
  const type = typeof provider === 'string' ? provider : provider?.type;
  if (GEMINI_TYPES.has(type)) return 'gemini';
  if (OPENAI_TYPES.has(type)) return 'openai';
  return null;
}

/** The ratios a family takes. */
export function ratiosFor(family) {
  if (family === 'gemini') return GEMINI_RATIOS;
  if (family === 'openai') return OPENAI_RATIOS;
  return BASIC_RATIOS;
}

/** The resolutions a family takes, or none. */
export function resolutionsFor(family) {
  if (family === 'gemini') return GEMINI_RESOLUTIONS;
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
 * Every parameter of both families, with its default and every value it
 * takes, for the table in Settings → Image (D411). Read-only there.
 */
export function imageParamsTable() {
  return [
    {
      name: 'resolution',
      label: 'Resolution',
      gemini: { default: '1K', values: GEMINI_RESOLUTIONS, note: '512 on Gemini 3.1 Flash Image only' },
      openai: { default: 'auto', values: OPENAI_RESOLUTIONS, note: 'long edge 1024, 2048 or 3840 px; fitted to 3840 px a side and 8.3 MP' },
    },
    {
      name: 'aspect_ratio',
      label: 'Aspect ratio',
      gemini: { default: 'model’s choice', values: GEMINI_RATIOS },
      openai: { default: 'auto', values: OPENAI_RATIOS, note: 'no wider than 3:1' },
    },
    {
      name: 'transparent_background',
      label: 'Transparent background',
      gemini: { default: 'off', values: ['on', 'off'], note: 'emulated: drawn on green, cut out by the agent, saved as PNG' },
      openai: { default: 'off (opaque)', values: ['on', 'off'], note: 'native; PNG or WebP only' },
    },
    {
      name: 'quality',
      label: 'Quality',
      gemini: null,
      openai: { default: 'auto', values: OPENAI_QUALITIES },
    },
    {
      name: 'output_format',
      label: 'Format',
      gemini: { default: 'as returned', values: [], note: 'JPEG from Antigravity today; PNG when cut out' },
      openai: { default: 'png', values: OPENAI_FORMATS },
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
      gemini: { default: 'none', values: ['up to 100'], note: 'the backend may take fewer' },
      openai: { default: 'none', values: ['up to 100'], note: 'the backend may take fewer' },
    },
    {
      name: 'mask_image',
      label: 'Mask',
      gemini: null,
      openai: { default: 'none', values: ['a PNG'], note: 'OpenAI key only' },
    },
  ];
}
