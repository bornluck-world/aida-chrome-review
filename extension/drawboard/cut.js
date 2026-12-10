/**
 * Cutting a picture's objects out by its segments map (D622), pure: pixels in
 * and pixels out, as `{ width, height, data }` (RGBA). The page and the tests
 * both import it.
 *
 * A segments map is one flat colour an object, on black. It comes as a JPEG,
 * so a little of it, along edges, is between colours: those pixels go to
 * whichever flat colour is nearest to them in the picture.
 */

/** Colours nearer than this are one object's. */
const SAME = 64;
/** As dark as this is the background. */
const DARK = 56;
/** An object smaller than this share of the picture is a speck. */
const SPECK = 0.001;
export const OBJECTS_MOST = 60;

const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The map's flat colours, the background's first: `[[r, g, b]…]`. */
function flatColours({ width: w, height: h, data }) {
  const sums = new Map();
  let flats = 0;
  for (let y = 2; y < h - 2; y += 1) {
    for (let x = 2; x < w - 2; x += 1) {
      const i = (y * w + x) * 4;
      let flat = true;
      for (const j of [i - 8, i + 8, i - 8 * w, i + 8 * w]) {
        if (Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]) > 60) {
          flat = false;
          break;
        }
      }
      if (!flat) continue;
      flats += 1;
      const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      const s = sums.get(key) ?? [0, 0, 0, 0];
      s[0] += data[i]; s[1] += data[i + 1]; s[2] += data[i + 2]; s[3] += 1;
      sums.set(key, s);
    }
  }
  const least = Math.max(8, flats * SPECK * 0.25);
  const colours = [[0, 0, 0]];
  for (const [r, g, b, n] of [...sums.values()].sort((a, b) => b[3] - a[3])) {
    if (n < least || colours.length > OBJECTS_MOST) break;
    const c = [r / n, g / n, b / n];
    if (Math.max(...c) < DARK || colours.some((k) => far(k, c) < SAME)) continue;
    colours.push(c);
  }
  return colours;
}

/** Each pixel's own flat colour, by number; what is between two goes to the one it is beside. */
function labelled({ width: w, height: h, data }, colours) {
  const labels = new Uint8Array(w * h).fill(255);
  let edge = [];
  for (let i = 0; i < w * h; i += 1) {
    const c = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    if (Math.max(c[0], c[1], c[2]) < DARK) {
      labels[i] = 0;
      continue;
    }
    let best = -1;
    let dist = SAME * 0.75;
    for (let k = 1; k < colours.length; k += 1) {
      const d = far(colours[k], c);
      if (d < dist) {
        dist = d;
        best = k;
      }
    }
    if (best > 0) labels[i] = best;
  }
  for (let i = 0; i < w * h; i += 1) if (labels[i] !== 255) edge.push(i);
  while (edge.length) {
    const next = [];
    for (const i of edge) {
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || labels[j] !== 255) continue;
        labels[j] = labels[i];
        next.push(j);
      }
    }
    edge = next;
  }
  for (let i = 0; i < labels.length; i += 1) if (labels[i] === 255) labels[i] = 0;
  return labels;
}

/** Islands too small to be anything given to what is round them. */
function cleared(labels, w, h) {
  const least = Math.max(24, w * h * SPECK * 0.2);
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < labels.length; start += 1) {
    if (seen[start]) continue;
    const own = labels[start];
    const island = [start];
    const round = new Map();
    seen[start] = 1;
    for (let at = 0; at < island.length; at += 1) {
      const i = island[at];
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h) continue;
        if (labels[j] !== own) round.set(labels[j], (round.get(labels[j]) ?? 0) + 1);
        else if (!seen[j]) {
          seen[j] = 1;
          island.push(j);
        }
      }
    }
    if (island.length >= least || !round.size) continue;
    const to = [...round].sort((a, b) => b[1] - a[1])[0][0];
    for (const i of island) labels[i] = to;
  }
  return labels;
}

/**
 * The objects a segments map marks, the largest first: `{ width, height,
 * labels, objects }`, an object `{ n, name, color, area, box }`, `n` its
 * number in `labels` (0 is the background). `names` are the ones asked for by
 * colour, as the map's layer keeps them.
 */
export function findObjects(map, names = []) {
  const { width: w, height: h } = map;
  const colours = flatColours(map);
  const labels = cleared(labelled(map, colours), w, h);
  const found = colours.map((color, n) => ({ n, color: color.map(Math.round), area: 0, x0: w, y0: h, x1: -1, y1: -1 }));
  for (let i = 0; i < labels.length; i += 1) {
    const o = found[labels[i]];
    const x = i % w;
    const y = (i - x) / w;
    o.area += 1;
    if (x < o.x0) o.x0 = x;
    if (x > o.x1) o.x1 = x;
    if (y < o.y0) o.y0 = y;
    if (y > o.y1) o.y1 = y;
  }
  const objects = found.slice(1).filter((o) => o.area >= w * h * SPECK).sort((a, b) => b.area - a.area);
  // Each name to the object nearest the colour it was asked for in.
  const left = new Set(objects);
  for (const { name, color } of names) {
    const near = [...left].map((o) => [far(o.color, color), o]).sort((a, b) => a[0] - b[0])[0];
    if (!near || near[0] > 110) continue;
    near[1].name = name;
    left.delete(near[1]);
  }
  let n = 0;
  return {
    width: w,
    height: h,
    labels,
    objects: objects.map(({ n: label, name, color, area, x0, y0, x1, y1 }) => {
      if (!name) n += 1;
      const words = name ? name[0].toUpperCase() + name.slice(1) : `Object ${n}`;
      return { n: label, name: words, color, area, box: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
    }),
  };
}

/** The object at a place in the map, in its own pixels; null for none. */
export function objectAt(found, x, y) {
  const [px, py] = [Math.floor(x), Math.floor(y)];
  if (px < 0 || py < 0 || px >= found.width || py >= found.height) return null;
  const n = found.labels[py * found.width + px];
  return found.objects.find((o) => o.n === n) ?? null;
}

/** Where some objects are, 0 to 1, their edges a little soft. */
function where(found, numbers) {
  const { width: w, height: h, labels } = found;
  const own = new Uint8Array(256);
  for (const n of numbers) own[n] = 1;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -1; dx <= 1; dx += 1) sum += own[labels[row + Math.min(w - 1, Math.max(0, x + dx))]];
      }
      out[y * w + x] = sum / 9;
    }
  }
  return out;
}

/** A value between a mask's pixels. */
function sample(mask, w, h, u, v) {
  const x = Math.min(w - 1, Math.max(0, u));
  const y = Math.min(h - 1, Math.max(0, v));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  return (mask[y0 * w + x0] * (1 - fx) + mask[y0 * w + x1] * fx) * (1 - fy) + (mask[y1 * w + x0] * (1 - fx) + mask[y1 * w + x1] * fx) * fy;
}

/**
 * Some objects cut out of a picture, or, with `rest`, all of it but them:
 * the picture's own pixels, cropped to what is there. `{ x, y, width,
 * height, data }` in the picture's pixels, or null for nothing.
 */
export function cutOut(picture, found, numbers, { rest = false } = {}) {
  const { width: W, height: H, data } = picture;
  const { width: w, height: h } = found;
  const mask = where(found, numbers);
  // An edge a pixel or two wide, however much larger the picture is than its map.
  const steep = 1.5 * Math.max(1, W / w);
  const alpha = new Uint8Array(W * H);
  let x0 = W; let y0 = H; let x1 = -1; let y1 = -1;
  for (let y = 0; y < H; y += 1) {
    const v = ((y + 0.5) * h) / H - 0.5;
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const a0 = data[i * 4 + 3];
      if (!a0) continue;
      const c = sample(mask, w, h, ((x + 0.5) * w) / W - 0.5, v);
      const c1 = Math.min(1, Math.max(0, (c - 0.5) * steep + 0.5));
      const a = Math.round(a0 * (rest ? 1 - c1 : c1));
      if (a < 3) continue;
      alpha[i] = a;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = ((y + y0) * W + x + x0) * 4;
      const to = (y * width + x) * 4;
      out[to] = data[from];
      out[to + 1] = data[from + 1];
      out[to + 2] = data[from + 2];
      out[to + 3] = alpha[from / 4];
    }
  }
  return { x: x0, y: y0, width, height, data: out };
}

/** The furthest of a mask's values within `r`, along one way then the other. */
function grown(mask, w, h, r) {
  const pass = (from, across, n, step, line) => {
    const out = new Uint8Array(from.length);
    for (let l = 0; l < across; l += 1) {
      // How long since the last marked pixel, each way along the line.
      let since = r + 1;
      for (let i = 0; i < n; i += 1) {
        const at = l * line + i * step;
        since = from[at] ? 0 : since + 1;
        if (since <= r) out[at] = 1;
      }
      since = r + 1;
      for (let i = n - 1; i >= 0; i -= 1) {
        const at = l * line + i * step;
        since = from[at] ? 0 : since + 1;
        if (since <= r) out[at] = 1;
      }
    }
    return out;
  };
  return pass(pass(mask, h, w, 1, w), w, h, w, 1);
}

/** A mask's edges made soft over `r` pixels. */
function softened(mask, w, h, r) {
  const pass = (from, across, n, step, line) => {
    const out = new Float32Array(from.length);
    for (let l = 0; l < across; l += 1) {
      let sum = 0;
      const at = (i) => from[l * line + Math.min(n - 1, Math.max(0, i)) * step];
      for (let i = -r; i <= r; i += 1) sum += at(i);
      for (let i = 0; i < n; i += 1) {
        out[l * line + i * step] = sum / (2 * r + 1);
        sum += at(i + r + 1) - at(i - r);
      }
    }
    return out;
  };
  return pass(pass(mask, h, w, 1, w), w, h, w, 1);
}

/**
 * A picture with some objects gone: what was drawn behind them where they
 * were, and a little round them; where the two pictures differ right beside
 * that (a shadow taken away with its object), that too; the picture's own
 * pixels everywhere else. `picture` and `behind` are the same size; `small`
 * is both at the map's size, to compare.
 */
export function fillBehind(picture, behind, found, numbers, small) {
  const { width: w, height: h, labels } = found;
  const own = new Uint8Array(256);
  for (const n of numbers) own[n] = 1;
  const marks = Uint8Array.from(labels, (n) => own[n]);
  const long = Math.max(w, h);
  let region = grown(marks, w, h, Math.max(3, Math.round(long * 0.011)));
  // Shadows: from the region's edge outwards, as far as the two differ.
  const limit = grown(marks, w, h, Math.round(long * 0.09));
  const differs = (i) => (Math.abs(small.picture.data[i * 4] - small.behind.data[i * 4]) + Math.abs(small.picture.data[i * 4 + 1] - small.behind.data[i * 4 + 1])
    + Math.abs(small.picture.data[i * 4 + 2] - small.behind.data[i * 4 + 2])) > 66;
  let edge = [];
  for (let i = 0; i < region.length; i += 1) if (region[i]) edge.push(i);
  while (edge.length) {
    const next = [];
    for (const i of edge) {
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || region[j] || !limit[j] || !differs(j)) continue;
        region[j] = 1;
        next.push(j);
      }
    }
    edge = next;
  }
  region = grown(region, w, h, 2);
  const mask = softened(region, w, h, Math.max(2, Math.round(long * 0.004)));
  const { width: W, height: H } = picture;
  const out = new Uint8ClampedArray(picture.data);
  for (let y = 0; y < H; y += 1) {
    const v = ((y + 0.5) * h) / H - 0.5;
    for (let x = 0; x < W; x += 1) {
      const m = sample(mask, w, h, ((x + 0.5) * w) / W - 0.5, v);
      if (m <= 0.002) continue;
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c += 1) out[i + c] = picture.data[i + c] * (1 - m) + behind.data[i + c] * m;
    }
  }
  return { width: W, height: H, data: out };
}

/** Some objects in white on black, at the map's size: what a Background is to be made without. */
export function marksOf(found, numbers) {
  const own = new Uint8Array(256);
  for (const n of numbers) own[n] = 255;
  const data = new Uint8ClampedArray(found.width * found.height * 4);
  for (let i = 0; i < found.labels.length; i += 1) {
    const v = own[found.labels[i]];
    data.set([v, v, v, 255], i * 4);
  }
  return { width: found.width, height: found.height, data };
}
