import {
  SAFE_TAGS, SVG_MAX_BYTES, SVG_MAX_DEPTH, SVG_MAX_ELEMENTS, SVG_NS, UNWRAPPED_TAGS, leftOut, nameOf, nearestFont, placeOfMatrix, prefixed,
  safeAttribute, safeStyle,
} from './svg.js';

/**
 * An SVG from outside, read into layers (D622). Nothing of it is trusted: it
 * is parsed where nothing runs, and only what `svg.js` lists is copied across
 * into new elements. What it reads to is a plain tree of groups, texts,
 * pictures and vector parts, for the board to make layers of.
 */

const make = (tag) => document.createElementNS(SVG_NS, tag);
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const NOT_DRAWN = new Set(['defs', 'symbol', 'title', 'linearGradient', 'radialGradient', 'pattern', 'clipPath', 'mask', 'marker', 'filter']);
/** What an element takes from those round it, put on it when it is taken out of them. */
const INHERITED = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-anchor',
];
/** A part is drawn to find its edges no larger than this. */
const PAINT_EDGE = 2048;

export class SvgError extends Error {}

const nothingLeft = () => ({ script: 0, event: 0, link: 0, 'style sheet': 0, element: 0 });

/** The file parsed where nothing runs; its `<svg>`. */
function parse(text) {
  if (text.length > SVG_MAX_BYTES) throw new SvgError(`This SVG is over ${SVG_MAX_BYTES / 1048576} MB.`);
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || root?.localName !== 'svg') throw new SvgError('This SVG could not be read.');
  return root;
}

/** Copied across: only what is let in, its ids under `prefix`. Counts what is left out. */
function copySafe(from, prefix, left) {
  let count = 0;
  const copy = (node, depth) => {
    const tag = node.localName;
    if (node.namespaceURI !== SVG_NS || !SAFE_TAGS.has(tag)) {
      if (tag === 'script') left.script += 1;
      else if (tag === 'style') left['style sheet'] += 1;
      else if (['foreignObject', 'iframe', 'video', 'audio', 'animate', 'animateTransform', 'set', 'textPath'].includes(tag)) left.element += 1;
      return null;
    }
    count += 1;
    if (count > SVG_MAX_ELEMENTS || depth > SVG_MAX_DEPTH) throw new SvgError('This SVG has too many parts to read.');
    const out = make(tag);
    for (const attr of node.attributes) {
      if (attr.name === 'style') {
        const { kept, left: outside } = safeStyle(attr.value);
        if (outside) left.link += 1;
        for (const [name, value] of kept) out.setAttribute(name, prefixed(value, prefix));
        continue;
      }
      const kept = safeAttribute(tag, attr.name, attr.value);
      if (kept.left) {
        if (kept.left !== 'other') left[kept.left] += 1;
        continue;
      }
      if (kept.name === 'id') out.setAttribute('id', prefix + kept.value);
      else if (kept.name === 'href' && kept.value.startsWith('#')) out.setAttribute('href', `#${prefix}${kept.value.slice(1)}`);
      else out.setAttribute(kept.name, prefixed(kept.value, prefix));
    }
    const children = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) {
          if (tag === 'text' || tag === 'tspan' || tag === 'title') out.append(child.nodeValue);
        } else if (child.nodeType === 1) {
          if (UNWRAPPED_TAGS.has(child.localName)) children(child);
          else {
            const made = copy(child, depth + 1);
            if (made) out.append(made);
          }
        }
      }
    };
    children(node);
    return out;
  };
  return copy(from, 0);
}

/**
 * A vector layer's SVG as elements for the page: read again as if it came
 * from outside, since the board's file may have. An empty one when it cannot be.
 */
export function vectorNode(svg, w, h, prefix) {
  const out = make('svg');
  out.setAttribute('viewBox', `0 0 ${w} ${h}`);
  try {
    const copy = copySafe(parse(`<svg xmlns="${SVG_NS}">${svg}</svg>`), prefix, nothingLeft());
    if (copy) out.append(...copy.childNodes);
  } catch { /* an empty one */ }
  return out;
}

/** What is inside an `<svg>` element, as words again, for a file. */
export function svgWords(node) {
  const out = new XMLSerializer();
  return [...node.childNodes].map((c) => out.serializeToString(c)).join('').replaceAll(` xmlns="${SVG_NS}"`, '');
}

/** An SVG's words as an image, sharp at any size it is drawn. */
async function imageOf(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** What is inside an SVG of `w × h`, as an image. */
export const svgImage = (inside, w, h) => imageOf(`<svg xmlns="${SVG_NS}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${inside}</svg>`);

/** An SVG's words as a canvas of `w × h`. */
async function svgToCanvas(svg, w, h) {
  const img = await imageOf(svg);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** The rectangle of a canvas that has anything in it, or null. */
export function inkOf(canvas) {
  const { width: w, height: h } = canvas;
  const { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (data[(y * w + x) * 4 + 3] > 2) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function cropped(canvas, { x, y, w, h }, W = w, H = h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W));
  c.height = Math.max(1, Math.round(H));
  c.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, c.width, c.height);
  return c;
}

const matrixOfNode = (node) => { const m = node.getCTM(); return m ? [m.a, m.b, m.c, m.d, m.e, m.f] : [1, 0, 0, 1, 0, 0]; };

/**
 * Read an SVG: `{ width, height, items, said, fonts }`. An item is
 * `{ kind: 'group', name, opacity, items }`, or with a place on the SVG
 * (`x, y, scale, rotation`) `{ kind: 'text', text }` (its place the start of
 * its baseline), `{ kind: 'image', canvas }` or `{ kind: 'vector', svg, w, h,
 * canvas }`. `said` is what was left out, `fonts` the ones not here
 * and what is used instead; `fonts`
 * in the options are the faces this device has.
 */
export async function readSvg(text, { prefix = 'in-', fonts = ['Inter'] } = {}) {
  const left = nothingLeft();
  const root = copySafe(parse(text), prefix, left);
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const sized = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
  const length = (name) => {
    const v = root.getAttribute(name) ?? '';
    return Number.parseFloat(v) > 0 && !/%/.test(v) ? Number.parseFloat(v) : 0;
  };
  const width = sized ? box[2] : length('width') || 300;
  const height = sized ? box[3] : length('height') || 150;
  const [ox, oy] = sized ? box : [0, 0];
  root.setAttribute('viewBox', `${ox} ${oy} ${width} ${height}`);
  root.setAttribute('width', width);
  root.setAttribute('height', height);
  root.removeAttribute('preserveAspectRatio');
  root.removeAttribute('transform');

  // In the page, unseen, so it can be measured; none of the page's own style on it.
  const hold = document.createElement('div');
  hold.setAttribute('aria-hidden', 'true');
  hold.style.cssText = 'all:initial;position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;font-family:sans-serif';
  hold.append(root);
  document.body.append(hold);
  const missing = new Map();
  try {
    expandUses(root);
    const faces = new Set();
    for (const t of root.querySelectorAll('text, tspan')) {
      if (t.localName === 'tspan' && !t.hasAttribute('font-family')) continue;
      const { font, missing: not } = nearestFont(getComputedStyle(t).fontFamily, fonts);
      if (not) missing.set(not, font);
      t.setAttribute('font-family', `"${font}", sans-serif`);
      faces.add(`${getComputedStyle(t).fontWeight} 32px "${font}"`);
    }
    await Promise.all([...faces].map((f) => document.fonts.load(f).catch(() => null)));
    const items = await walk(root, { root, width, height, ox, oy, prefix });
    return { width, height, items, said: leftOut(left), fonts: [...missing].map(([not, used]) => ({ missing: not, used })) };
  } finally {
    hold.remove();
  }
}

/** Every `<use>` as a copy of what it names, so each can be a layer of its own. */
function expandUses(root) {
  let made = 0;
  for (let round = 0; round < 12; round += 1) {
    const uses = [...root.querySelectorAll('use')];
    if (!uses.length) return;
    for (const use of uses) {
      const id = use.getAttribute('href')?.slice(1);
      const target = id ? root.querySelector(`[id="${CSS.escape(id)}"]`) : null;
      if (!target || target.contains(use)) {
        use.remove();
        continue;
      }
      made += target.querySelectorAll('*').length + 1;
      if (made > SVG_MAX_ELEMENTS) throw new SvgError('This SVG has too many parts to read.');
      const g = make('g');
      for (const a of use.attributes) if (!['x', 'y', 'width', 'height', 'href', 'transform'].includes(a.name)) g.setAttribute(a.name, a.value);
      const x = Number.parseFloat(use.getAttribute('x')) || 0;
      const y = Number.parseFloat(use.getAttribute('y')) || 0;
      const move = [use.getAttribute('transform'), x || y ? `translate(${x} ${y})` : ''].filter(Boolean).join(' ');
      if (move) g.setAttribute('transform', move);
      const copy = target.cloneNode(true);
      copy.removeAttribute('id');
      for (const inner of copy.querySelectorAll('[id]')) inner.removeAttribute('id');
      if (copy.localName === 'symbol') g.append(...copy.childNodes);
      else g.append(copy);
      use.replaceWith(g);
    }
  }
  for (const use of root.querySelectorAll('use')) use.remove();
}

const opacityOf = (node) => { const v = Number.parseFloat(node.getAttribute('opacity')); return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1; };
/** Something that shapes all a group holds at once: taken apart, it would be lost. */
const whole = (node) => ['mask', 'clip-path', 'filter'].some((a) => node.hasAttribute(a) && node.getAttribute(a) !== 'none');
const drawnIn = (node) => [...node.children].filter((c) => !NOT_DRAWN.has(c.localName) && getComputedStyle(c).display !== 'none');
/** What an element is called: its title, or its id without the prefix it was given. */
function called(node, prefix, fallback = '') {
  const title = [...node.children].find((c) => c.localName === 'title')?.textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
  return title || nameOf(node.id?.startsWith(prefix) ? node.id.slice(prefix.length) : '', fallback);
}

async function walk(parent, ctx) {
  const items = [];
  let run = [];
  const flush = async () => {
    if (!run.length) return;
    const nodes = run;
    run = [];
    const item = await art(nodes, ctx);
    if (item) items.push(item);
  };
  for (const node of drawnIn(parent)) {
    const tag = node.localName;
    const name = called(node, ctx.prefix);
    if (SHAPES.has(tag)) {
      run.push(node);
      continue;
    }
    const place = placeOfMatrix(matrixOfNode(node));
    if (tag === 'g') {
      const kids = drawnIn(node);
      if (!kids.length) continue;
      await flush();
      if (whole(node) || !place || kids.every((k) => SHAPES.has(k.localName))) {
        const item = await art([node], ctx);
        if (item) items.push({ ...item, name: name || item.name });
        continue;
      }
      const inside = await walk(node, ctx);
      if (inside.length === 1) items.push({ ...inside[0], name: name || inside[0].name, opacity: inside[0].opacity * opacityOf(node) });
      else if (inside.length) items.push({ kind: 'group', name: name || 'Group', opacity: opacityOf(node), items: inside });
      continue;
    }
    if (tag === 'text') {
      await flush();
      const item = (place && !whole(node) ? words(node, place) : null) ?? await art([node], ctx);
      if (item) items.push({ ...item, name: name || item.name });
      continue;
    }
    if (tag === 'image') {
      await flush();
      const item = (place && !whole(node) ? await picture(node) : null) ?? await art([node], ctx);
      if (item) items.push({ ...item, name: name || item.name });
    }
  }
  await flush();
  return items;
}

/** A text that is plain: one face, one colour, one line. Null for any other, which is kept as drawn. */
function words(node, place) {
  const value = node.textContent.replace(/\s+/g, ' ').trim();
  if (!value) return null;
  const parts = [...node.querySelectorAll('tspan')];
  const css = getComputedStyle(node);
  // Lines set by hand, or a word in another face, stay as they were drawn.
  if (parts.some((p, i) => (i > 0 && (p.hasAttribute('x') || p.hasAttribute('dy') || p.hasAttribute('y')))
    || ['fill', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle'].some((k) => getComputedStyle(p)[k] !== css[k]))) return null;
  const rgb = /^rgba?\((\d+), (\d+), (\d+)\)$/.exec(css.fill);
  if (!rgb || (css.stroke && css.stroke !== 'none')) return null;
  let start;
  try {
    start = node.getStartPositionOfChar(0);
  } catch {
    return null;
  }
  const at = new DOMPoint(start.x, start.y).matrixTransform(node.getCTM());
  const spacing = Number.parseFloat(css.letterSpacing);
  return {
    kind: 'text',
    name: value.slice(0, 40),
    opacity: opacityOf(node),
    x: at.x, y: at.y, scale: place.scale, rotation: place.rotation,
    text: {
      value,
      font: css.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, ''),
      size: Number.parseFloat(css.fontSize) || 16,
      color: `#${rgb.slice(1).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`,
      ...(Number(css.fontWeight) !== 400 ? { weight: Number(css.fontWeight) } : {}),
      ...(css.fontStyle === 'italic' || css.fontStyle === 'oblique' ? { italic: true } : {}),
      ...(Number.isFinite(spacing) && spacing ? { spacing } : {}),
    },
  };
}

/** An embedded picture, at its own size. */
async function picture(node) {
  const img = new Image();
  img.src = node.getAttribute('href') ?? '';
  try {
    await img.decode();
  } catch {
    return null;
  }
  const at = (name) => Number.parseFloat(node.getAttribute(name)) || 0;
  const w = at('width') || img.naturalWidth;
  const h = at('height') || img.naturalHeight;
  // Fitted inside its frame and centred, as an SVG shows one unless told otherwise.
  if (/none|slice/.test(node.getAttribute('preserveAspectRatio') ?? '') && Math.abs(w / h - img.naturalWidth / img.naturalHeight) > 0.01) return null;
  const k = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const [a, b, c, d, e, f] = matrixOfNode(node);
  const x = at('x') + (w - img.naturalWidth * k) / 2;
  const y = at('y') + (h - img.naturalHeight * k) / 2;
  const place = placeOfMatrix([a * k, b * k, c * k, d * k, a * x + c * y + e, b * x + d * y + f]);
  if (!place) return null;
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return { kind: 'image', name: 'Picture', opacity: opacityOf(node), ...place, canvas };
}

/** The definitions some elements lean on, at any remove. */
function leanedOn(nodes, root) {
  const found = new Map();
  const look = (node) => {
    for (const el of [node, ...node.querySelectorAll('*')]) {
      for (const a of el.attributes) {
        if (a.value.length > 1000) continue;
        for (const m of a.value.matchAll(/url\(\s*["']?#([^)"']+)["']?\s*\)/g)) add(m[1]);
        if (a.name === 'href' && a.value.startsWith('#')) add(a.value.slice(1));
      }
    }
  };
  const add = (id) => {
    if (found.has(id)) return;
    const target = root.querySelector(`[id="${CSS.escape(id)}"]`);
    found.set(id, target);
    if (target) look(target);
  };
  nodes.forEach(look);
  return [...found.values()].filter(Boolean);
}

/**
 * Elements kept as they are drawn: as vector, or, where a picture is part of
 * them (a mask over one others share), as a picture of their own. Cut to
 * what can be seen; null when nothing can.
 */
async function art(nodes, { root, width, height, ox, oy, prefix }) {
  const parent = nodes[0].parentNode;
  const css = getComputedStyle(parent);
  const wrap = make('g');
  for (const name of INHERITED) {
    const v = css.getPropertyValue(name);
    if (v) wrap.setAttribute(name, v);
  }
  // The place of what holds them, in the SVG's own measure.
  const [a, b, c, d, e, f] = parent === root ? [1, 0, 0, 1, -ox, -oy] : matrixOfNode(parent);
  wrap.setAttribute('transform', `matrix(${[a, b, c, d, e, f].map((v) => Number(v.toFixed(5))).join(' ')})`);
  wrap.append(...nodes.map((x) => x.cloneNode(true)));
  const needed = leanedOn(nodes, root);
  const defs = make('defs');
  for (const x of needed) defs.append(x.cloneNode(true));
  const out = new XMLSerializer();
  const inner = `${needed.length ? out.serializeToString(defs) : ''}${out.serializeToString(wrap)}`;
  const k = Math.min(4, PAINT_EDGE / Math.max(width, height));
  let canvas;
  try {
    canvas = await svgToCanvas(`<svg xmlns="${SVG_NS}" viewBox="0 0 ${width} ${height}" width="${width * k}" height="${height * k}">${inner}</svg>`, width * k, height * k);
  } catch {
    return null;
  }
  const ink = inkOf(canvas);
  if (!ink) return null;
  // Whole pixels of the SVG, so its vector and its picture lie alike.
  const x = Math.floor(ink.x / k) - 1;
  const y = Math.floor(ink.y / k) - 1;
  const w = Math.ceil((ink.x + ink.w) / k) + 1 - x;
  const h = Math.ceil((ink.y + ink.h) / k) + 1 - y;
  const name = called(nodes[0], prefix, nodes.length > 1 ? 'Shapes' : 'Shape');
  const from = { x: x * k, y: y * k, w: w * k, h: h * k };
  const pictured = [...nodes, ...needed].some((q) => q.localName === 'image' || q.querySelector('image'));
  if (pictured) {
    const s = Math.max(1, Math.min(k, 2));
    return { kind: 'image', name, opacity: 1, x, y, scale: 1 / s, rotation: 0, canvas: cropped(canvas, from, w * s, h * s) };
  }
  return {
    kind: 'vector', name, opacity: 1, x, y, scale: 1, rotation: 0, w, h,
    svg: `<g transform="translate(${-x} ${-y})">${inner}</g>`, canvas: cropped(canvas, from, w, h),
  };
}
