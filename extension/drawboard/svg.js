/**
 * The drawboard's SVG, as words (D622), pure: what a text or shape layer
 * looks like, a board written out as one SVG, and what of an SVG from outside
 * is let in. No DOM here; `svgin.js` reads one in the page.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';
const n = (v) => String(Math.round((Number(v) || 0) * 1000) / 1000);
export const escapeXml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/* ---------- shapes ---------- */

/** An arrow's head, as the pen draws one (`paint.js`): its three corners. */
function head([x0, y0], [x1, y1], size) {
  const len = Math.max(8, size * 4);
  const angle = Math.atan2(y1 - y0, x1 - x0);
  const wing = Math.PI / 7;
  return [[x1, y1], [x1 - len * Math.cos(angle - wing), y1 - len * Math.sin(angle - wing)], [x1 - len * Math.cos(angle + wing), y1 - len * Math.sin(angle + wing)]];
}

/**
 * Where a shape drawn from one board point to another lies: the rectangle of
 * its layer, and the same two points on that layer.
 */
export function shapeBox({ kind, size }, [x0, y0], [x1, y1]) {
  const pad = Math.ceil(kind === 'arrow' ? Math.max(8, size * 4) : size / 2) + 1;
  const x = Math.floor(Math.min(x0, x1)) - pad;
  const y = Math.floor(Math.min(y0, y1)) - pad;
  return {
    x, y, w: Math.ceil(Math.max(x0, x1)) + pad - x, h: Math.ceil(Math.max(y0, y1)) + pad - y,
    from: [x0 - x, y0 - y], to: [x1 - x, y1 - y],
  };
}

/** A shape layer's SVG, in its own pixels. */
export function shapeSvg({ kind, from, to, size, color, filled }) {
  const [x0, y0] = from;
  const [x1, y1] = to;
  const ink = escapeXml(color);
  const line = `stroke="${ink}" stroke-width="${n(size)}" stroke-linecap="round" stroke-linejoin="round"`;
  const paint = filled ? `fill="${ink}"` : `fill="none" ${line}`;
  if (kind === 'rect') return `<rect x="${n(Math.min(x0, x1))}" y="${n(Math.min(y0, y1))}" width="${n(Math.abs(x1 - x0))}" height="${n(Math.abs(y1 - y0))}" ${paint}/>`;
  if (kind === 'ellipse') return `<ellipse cx="${n((x0 + x1) / 2)}" cy="${n((y0 + y1) / 2)}" rx="${n(Math.abs(x1 - x0) / 2)}" ry="${n(Math.abs(y1 - y0) / 2)}" ${paint}/>`;
  const stroke = `<line x1="${n(x0)}" y1="${n(y0)}" x2="${n(x1)}" y2="${n(y1)}" ${line}/>`;
  if (kind !== 'arrow') return stroke;
  return `${stroke}<polygon points="${head(from, to, size).map((p) => p.map(n).join(',')).join(' ')}" fill="${ink}"/>`;
}

/* ---------- text ---------- */

const face = (font) => String(font).replace(/["\\]/g, '');

/** The font of a text layer, as CSS and the canvas take it. */
export const fontOf = ({ font, size, weight, italic }) => `${italic ? 'italic ' : ''}${weight && weight !== 400 ? `${weight} ` : ''}${size}px "${face(font)}", sans-serif`;

/** A text layer's SVG, in its own pixels: `x, y` where its first line's baseline starts, `line` the height of one. */
export function textSvg({ value, font, size, color, weight, italic, spacing }, { x, y, line }) {
  const style = [
    `font-family="${escapeXml(`"${face(font)}", sans-serif`)}"`, `font-size="${n(size)}"`, `fill="${escapeXml(color)}"`,
    weight && weight !== 400 ? `font-weight="${n(weight)}"` : '', italic ? 'font-style="italic"' : '', spacing ? `letter-spacing="${n(spacing)}"` : '',
  ].filter(Boolean).join(' ');
  return String(value || '').split('\n').map((words, i) => `<text x="${n(x)}" y="${n(y + i * line)}" ${style} xml:space="preserve">${escapeXml(words)}</text>`).join('');
}

/* ---------- a board, out ---------- */

/** A layer's name as an id a person can read: `lantern-l012`. */
export function idOf(layer) {
  const words = String(layer.name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return words && /^[a-z]/.test(words) ? `${words}-${layer.id}` : layer.id;
}

/**
 * The SVG of a board, or of one group: `items` bottom first, each `{ layer,
 * matrix, svg }` or `{ layer, matrix, href, w, h }` (a picture), or a group's
 * `{ layer, items }`. Hidden layers and masks are the caller's to leave out.
 */
export function boardSvg({ width, height, items, title = '' }) {
  const write = (item, indent) => {
    const { layer } = item;
    const pad = '  '.repeat(indent);
    const seen = layer.opacity !== undefined && layer.opacity < 1 ? ` opacity="${n(layer.opacity)}"` : '';
    const open = `${pad}<g id="${escapeXml(idOf(layer))}"${seen}`;
    const name = `<title>${escapeXml(layer.name)}</title>`;
    if (item.items) return `${open}>${name}\n${item.items.map((i) => write(i, indent + 1)).join('')}${pad}</g>\n`;
    const at = ` transform="matrix(${item.matrix.map((v) => Number(v.toFixed(5))).join(' ')})"`;
    const inside = item.href ? `<image width="${n(item.w)}" height="${n(item.h)}" href="${escapeXml(item.href)}"/>` : item.svg;
    return `${open}${at}>${name}${inside}</g>\n`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="${SVG_NS}" viewBox="0 0 ${n(width)} ${n(height)}" width="${n(width)}" height="${n(height)}">\n`
    + `${title ? `  <title>${escapeXml(title)}</title>\n` : ''}${items.map((i) => write(i, 1)).join('')}</svg>\n`;
}

/* ---------- an SVG from outside: what is let in ---------- */

export const SVG_MAX_BYTES = 40 * 1024 * 1024;
export const SVG_MAX_ELEMENTS = 6000;
export const SVG_MAX_DEPTH = 60;

/** The elements let in; every other is left out, with all it holds. */
export const SAFE_TAGS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'text', 'tspan', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker', 'filter',
  'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight',
  'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
  'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
]);
/** Wrappers that go, what they hold staying. */
export const UNWRAPPED_TAGS = new Set(['a', 'switch']);

/** The attributes let in: where a thing is, its shape, its paint. Nothing that names an event. */
const SAFE_ATTRIBUTES = new Set(`
id x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points width height viewBox preserveAspectRatio transform dx dy rotate textLength lengthAdjust pathLength
opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset
color display visibility overflow clip-path clip-rule mask filter paint-order vector-effect mix-blend-mode isolation
font-family font-size font-weight font-style font-variant font-stretch letter-spacing word-spacing text-anchor text-decoration text-rendering
dominant-baseline alignment-baseline baseline-shift writing-mode
gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity patternUnits patternContentUnits patternTransform
clipPathUnits maskUnits maskContentUnits mask-type markerUnits markerWidth markerHeight refX refY orient marker-start marker-mid marker-end
filterUnits primitiveUnits in in2 result type values mode operator k1 k2 k3 k4 stdDeviation flood-color flood-opacity lighting-color
color-interpolation color-interpolation-filters tableValues slope intercept amplitude exponent order kernelMatrix divisor bias targetX targetY edgeMode preserveAlpha
surfaceScale diffuseConstant specularConstant specularExponent azimuth elevation z pointsAtX pointsAtY pointsAtZ limitingConeAngle
scale xChannelSelector yChannelSelector radius baseFrequency numOctaves seed stitchTiles xml:space
`.trim().split(/\s+/));
/** What of a `style` is kept, as attributes. */
const SAFE_STYLES = new Set(`
opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset
color display visibility clip-path clip-rule mask filter paint-order mix-blend-mode isolation mask-type font-family font-size font-weight font-style
letter-spacing word-spacing text-anchor text-decoration dominant-baseline stop-color stop-opacity flood-color flood-opacity lighting-color
`.trim().split(/\s+/));

const EMBEDDED = /^data:image\/(png|jpe?g|webp);base64,/i;

/** Every `url(…)` in a value points inside the same file; one written in an odd way counts as outside. */
function staysInside(value) {
  if (/\\/.test(value)) return false;
  const all = value.match(/url\s*\(/gi) ?? [];
  const own = value.match(/url\s*\(\s*(["']?)#[^)"']*\1\s*\)/gi) ?? [];
  return all.length === own.length;
}

/**
 * What becomes of one attribute: `{ name, value }` to set, or `{ left }`
 * with what is being left out (`event`, `link`, or `other`, which is not
 * worth saying).
 */
export function safeAttribute(tag, name, value) {
  const key = name.toLowerCase();
  if (key.startsWith('on')) return { left: 'event' };
  if (key === 'href' || key === 'xlink:href') {
    const v = value.trim();
    if (tag === 'image') return EMBEDDED.test(v) ? { name: 'href', value: v } : { left: 'link' };
    return /^#[^\s]+$/.test(v) ? { name: 'href', value: v } : { left: 'link' };
  }
  if (!SAFE_ATTRIBUTES.has(name)) return { left: 'other' };
  if (/javascript:|expression\s*\(|@import/i.test(value)) return { left: 'link' };
  if (!staysInside(value)) return { left: 'link' };
  return { name, value };
}

/** A `style`'s declarations that are let in: `[[name, value]]`, and whether one reached outside. */
export function safeStyle(style) {
  const kept = [];
  let left = false;
  for (const part of String(style ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const name = part.slice(0, at).trim().toLowerCase();
    const value = part.slice(at + 1).replace(/!important/i, '').trim();
    if (!value) continue;
    if (!staysInside(value) || /javascript:|expression\s*\(/i.test(value)) left = true;
    else if (SAFE_STYLES.has(name)) kept.push([name, value]);
  }
  return { kept, left };
}

/** `url(#a)`, under the file's own prefix, so two SVGs cannot clash. */
export const prefixed = (value, prefix) => value.replace(/url\s*\(\s*(["']?)#([^)"']+)\1\s*\)/gi, (_, q, id) => `url(#${prefix}${id})`);

/** What an SVG's element is called, from its id: `subject-girl` is "Subject girl". */
export function nameOf(id, fallback = '') {
  const words = String(id ?? '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim().slice(0, 80);
  return words ? words[0].toUpperCase() + words.slice(1) : fallback;
}

/** What was left out, in words, or null: `1 script, 2 web links`. */
export function leftOut(counts) {
  const words = {
    script: ['script', 'scripts'], event: ['event', 'events'], link: ['web link', 'web links'],
    'style sheet': ['style sheet', 'style sheets'], element: ['part it cannot show', 'parts it cannot show'],
  };
  const said = Object.entries(words).filter(([k]) => counts[k]).map(([k, [one, many]]) => `${counts[k]} ${counts[k] === 1 ? one : many}`);
  return said.length ? said.join(', ') : null;
}

/** The face this device has nearest to the ones an SVG names, and the one it lacks. */
export function nearestFont(families, have) {
  const list = String(families ?? '').split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const missing = list[0] && !/^(sans-serif|serif|monospace|cursive|system-ui)$/i.test(list[0]) ? list[0] : null;
  for (const f of list) {
    const found = have.find((h) => h.toLowerCase() === f.toLowerCase());
    if (found) return { font: found, missing: f === list[0] ? null : missing };
  }
  const all = list.join(' ').toLowerCase().replace(/sans-serif/g, '');
  if (/mono|courier|consol/.test(all)) return { font: 'JetBrains Mono', missing };
  if (/cursive|script|hand/.test(all)) return { font: 'Caveat', missing };
  return { font: /serif|georgia|times|playfair|garamond/.test(all) ? 'Lora' : 'Inter', missing };
}

/** A matrix that only moves, sizes evenly and turns, as a layer's place; null for any other (a skew, a mirror). */
export function placeOfMatrix([a, b, c, d, e, f]) {
  const scale = Math.hypot(a, b);
  const off = Math.max(1e-4, scale * 0.002);
  if (scale < 1e-6 || Math.abs(a - d) > off || Math.abs(b + c) > off) return null;
  return { x: e, y: f, scale, rotation: (Math.atan2(b, a) * 180) / Math.PI };
}
