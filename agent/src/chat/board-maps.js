import { encodePng } from './cutout.js';
import { decodePicture, resample } from './mask-paste.js';
import { GEMINI_RATIOS } from './image-params.js';

/**
 * What Nano Banana 3 is asked for on a drawboard (D622), and how a layer's
 * picture goes to it and comes back in its place. Pure: nothing is sent here.
 * The prompts are the ones the test found to work (docs/drawboard-svg.md).
 */

/** A picture's maps, as their files are named: the picture itself is the sixth (Colour). */
export const MAPS = ['depth', 'normals', 'segments', 'background', 'background-depth'];
export const MAP_NAMES = {
  depth: 'Depth', normals: 'Normals', segments: 'Segments', background: 'Background', 'background-depth': 'Background depth',
};
export const MAP_SIZES = ['1K', '2K'];
/** How many layers Google's own split makes. */
export const SPLIT_MIN = 3;
export const SPLIT_MAX = 6;

const KEEP_PLACE = 'Keep every object at its exact pixel position.';

const DEPTH = 'Produce a metric depth map of this image using a continuous rainbow gradient: 0 m black, 0.38 m dark red, 0.80 m red,'
  + ' 1.28 m orange, 1.83 m yellow, 2.47 m yellow-green, 3.23 m green, 4.14 m aquamarine, 5.28 m cyan, 6.73 m sky blue, 8.71 m blue,'
  + ' 11.6 m violet, 16.5 m magenta, 27.4 m pink, 50 m pale pink, white at infinity. For transparent surfaces like glass, ignore them and'
  + ` predict the depth of the scene behind them. ${KEEP_PLACE} Blend depth smoothly without original colors, textures, or shadows.`;

const NORMALS = 'Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this image. Axes: +x right, +y up, +z toward'
  + ' the viewer. Encode R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255. Facing the camera is (128,128,255); facing'
  + ' left (255,128,128); right (0,128,128); up (128,255,128); down (128,0,128). Blend smoothly across curved surfaces. No lighting,'
  + ' shadows or textures.';

/** The colours named objects are asked for in, in order; far apart, none near black. */
export const NAMED_COLOURS = [
  ['pure red', [255, 0, 0]], ['pure green', [0, 255, 0]], ['pure blue', [0, 0, 255]], ['pure yellow', [255, 255, 0]],
  ['pure magenta', [255, 0, 255]], ['pure cyan', [0, 255, 255]], ['orange', [255, 128, 0]], ['purple', [128, 0, 255]],
  ['pink', [255, 128, 192]], ['brown', [128, 64, 0]], ['teal', [0, 128, 128]], ['white', [255, 255, 255]],
];
export const OBJECTS_MAX = NAMED_COLOURS.length;

/** The objects the user named, each once, as a list: `lantern, bicycle`. */
export function objectNames(text) {
  const list = Array.isArray(text) ? text : String(text ?? '').split(/[,;\n]/);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(0, OBJECTS_MAX);
}

/** Each named object with the colour it is asked for in: `[{ name, color: [r, g, b] }]`. */
export const namedColours = (names) => names.map((name, i) => ({ name, color: NAMED_COLOURS[i][1] }));

/** `part`: the parts of one object (a second level) rather than the objects of a scene. */
export function segmentsPrompt(names = [], { part = false, of = null } = {}) {
  const rgb = (i) => `${NAMED_COLOURS[i][0]} (${NAMED_COLOURS[i][1].join(',')})`;
  const named = names.map((name, i) => `The ${name.replace(/^the /i, '')} is ${rgb(i)}.`);
  const subject = part
    ? `Segment the parts of this ${of ? of.toLowerCase() : 'object'}, each in a distinct solid color; the other pixels will be solid black.`
    : 'Segment each foreground object in a distinct solid color; the other pixels will be solid black.';
  const rest = part
    ? (named.length ? 'Every other separate part is a distinct solid color of its own.' : 'Give each separate part a color of its own. The plain surface around the object is solid black.')
    : `${named.length ? 'Every other separate object is a distinct solid color of its own. ' : ''}Buildings, ground and sky are solid black.`;
  return [subject, ...named, rest, part ? 'Keep every part at its exact pixel position.' : KEEP_PLACE, 'No gradients, no borders, just solid colors.'].join(' ');
}

const BACKGROUND = 'Image 1 is a picture. Image 2 marks in colour the objects to take away; its black pixels stay. Remove exactly those objects'
  + ' from image 1, with their shadows, and fill in what was behind them. Keep everything else in image 1 exactly as it is: same framing,'
  + ' same camera, every other pixel in its place.';

/** The prompt for one map; `background` is sent with the picture and the segments after it. */
export function mapPrompt(map, opts = {}) {
  if (map === 'depth' || map === 'background-depth') return DEPTH;
  if (map === 'normals') return NORMALS;
  if (map === 'segments') return segmentsPrompt(opts.names, opts);
  if (map === 'background') return BACKGROUND;
  throw new Error(`no such map: ${map}`);
}

/** Google's own split: `names` the objects wanted, or none for it to choose. The background first. */
export function splitPrompt(names = []) {
  const keep = 'Keep every element at its EXACT original pixel coordinates and scale.';
  const list = names.slice(0, SPLIT_MAX - 1);
  if (!list.length) {
    return `Decompose this image into ${SPLIT_MIN} to ${SPLIT_MAX} separate full-canvas registered layers: first the clean, fully inpainted background with every`
      + ' object removed; then one layer for each of the main objects, the farthest first, each completed where another hides it.'
      + ` Every layer after the first is transparent everywhere else. ${keep}`;
  }
  // Two layers are not a split Google makes: a third, for the rest.
  const parts = list.length + 1 < SPLIT_MIN ? [...list, 'everything else that stands in front of the background'] : list;
  return `Decompose this image into ${parts.length + 1} separate full-canvas registered layers, in this order: (1) the clean, fully inpainted background with`
    + ` everything else removed; ${parts.map((p, i) => `(${i + 2}) ${p.startsWith('everything') ? '' : 'the '}${p.replace(/^the /i, '')}, completed where another layer hides it`).join('; ')}.`
    + ` Layers 2 to ${parts.length + 1} are transparent everywhere else. ${keep}`;
}

/** The names a split's layers are given, in the order they were asked for. */
export function splitNames(names = [], count = 0) {
  const list = names.slice(0, SPLIT_MAX - 1);
  return Array.from({ length: count }, (_, i) => (i === 0 ? 'Background' : list[i - 1] ?? `Object ${i}`));
}

export const svgPrompt = (words, { picture = false } = {}) => [
  words,
  picture ? 'The picture sent is what to make it of: keep how it looks.' : null,
  'Structure the SVG as nested groups, groups inside groups, each with a short readable id. Set any words as text, not outlines.',
].filter(Boolean).join('\n\n');

/* ---------- a layer's shape kept: its picture padded to a ratio Google draws, the answer cropped back ---------- */

const ratioValue = (r) => { const [w, h] = r.split(':').map(Number); return w / h; };

/** The ratio nearest a picture's shape. */
export function nearestRatio(w, h, ratios = GEMINI_RATIOS) {
  const want = Math.log(w / h);
  return [...ratios].sort((a, b) => Math.abs(Math.log(ratioValue(a)) - want) - Math.abs(Math.log(ratioValue(b)) - want))[0];
}

/** The longest edge a picture is sent at: what a map of that size can use, and no more. */
const SENT_EDGE = { '1K': 2048, '2K': 3072 };
/** A picture this near its ratio is sent as it is: Google's own sizes are no nearer (1344 × 756). */
const NEAR = 0.01;

/**
 * A layer's picture made ready to send: transparency laid on `plain`, made
 * smaller when it is larger than a map could use, and padded to the nearest
 * ratio Google draws. `box` says where it sits in what is sent, in shares of
 * its width and height.
 */
export function preparePicture(bytes, mediaType, { size = '1K', plain = 255, ratios = GEMINI_RATIOS } = {}) {
  let image = decodePicture(bytes, mediaType);
  const original = { width: image.width, height: image.height };
  const edge = SENT_EDGE[size] ?? SENT_EDGE['1K'];
  const k = Math.min(1, edge / Math.max(image.width, image.height));
  if (k < 1) image = resample(image, Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
  const { width: w, height: h } = image;
  const ratio = nearestRatio(w, h, ratios);
  const r = ratioValue(ratio);
  const off = Math.abs(Math.log((w / h) / r));
  const W = off <= NEAR ? w : Math.max(w, Math.round(h * r));
  const H = off <= NEAR ? h : Math.max(h, Math.round(w / r));
  const x0 = Math.floor((W - w) / 2);
  const y0 = Math.floor((H - h) / 2);
  const data = Buffer.alloc(W * H * 4, plain);
  let clear = false;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const from = (y * w + x) * 4;
      const to = ((y + y0) * W + x + x0) * 4;
      const a = image.data[from + 3];
      if (a < 255) clear = true;
      for (let c = 0; c < 3; c += 1) data[to + c] = a === 255 ? image.data[from + c] : Math.round((image.data[from + c] * a + plain * (255 - a)) / 255);
    }
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return {
    data: encodePng({ width: W, height: H, data }),
    mediaType: 'image/png',
    ratio,
    clear,
    original,
    sent: { width: W, height: H },
    box: { x: x0 / W, y: y0 / H, w: w / W, h: h / H },
  };
}

/** What came back, cut to the layer's own part, as a PNG: `{ data, width, height }`. */
export function placeBack(bytes, mediaType, box) {
  const image = decodePicture(bytes, mediaType);
  const x = Math.min(image.width - 1, Math.round(box.x * image.width));
  const y = Math.min(image.height - 1, Math.round(box.y * image.height));
  const width = Math.max(1, Math.min(image.width - x, Math.round(box.w * image.width)));
  const height = Math.max(1, Math.min(image.height - y, Math.round(box.h * image.height)));
  if (width === image.width && height === image.height) return { data: encodePng(image), width, height };
  const data = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const from = ((y + row) * image.width + x) * 4;
    image.data.copy(data, row * width * 4, from, from + width * 4);
  }
  return { data: encodePng({ width, height, data }), width, height };
}

/* ---------- what it costs, said before it is asked for ---------- */

/**
 * A Sunburst or Flare picture's price at each quality, as a share of medium's
 * (D656): measured at 1K on gpt-image-2.6 Flare, by the tokens OpenAI counted
 * (low $0.025, medium $0.044, high $0.061, xhigh $0.094, max $0.211).
 */
export const OPENAI_QUALITY_SCALE = { low: 0.57, medium: 1, high: 1.4, xhigh: 2.15, max: 4.83 };

/** The same of Sunburst and Flare at medium quality (D653), as measured: what they can do on a board. */
export function openaiPrices(size = '1K') {
  return size === '2K' ? { edit: 0.06, svg: [0.03, 0.08] } : { edit: 0.04, svg: [0.02, 0.06] };
}

/** Dollars, as measured at 1K with thinking (docs/drawboard-svg.md); a larger picture's share by Google's own price. */
export function prices(size = '1K') {
  const more = size === '2K' ? 0.0504 - 0.0336 : 0;
  const cents = (v) => Math.round(v * 1000) / 1000;
  return { map: cents(0.05 + more), split: cents(0.22 + more * 6), edit: cents(0.05 + more), read: 0.01, svg: [cents(0.13 + more), cents(0.28 + more)] };
}
