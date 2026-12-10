import { spread } from './scene.js';

/**
 * A picture's shape from its maps (D622), pure: depth read out of its
 * colours, fitted to the normals and refined by them, and made into a
 * surface. Fields are rows of numbers, a grid of `w × h` over the picture.
 */

/** Google's depth colours, as they come: how many metres off, and the colour there. */
const RAINBOW = [
  [0, 0, 0, 0], [0.38, 128, 0, 0], [0.8, 255, 0, 0], [1.28, 255, 128, 0], [1.83, 255, 255, 0], [2.47, 128, 255, 0], [3.23, 0, 255, 0],
  [4.14, 0, 255, 128], [5.28, 0, 255, 255], [6.73, 0, 128, 255], [8.71, 0, 0, 255], [11.6, 128, 0, 255], [16.5, 255, 0, 255],
  [27.4, 255, 128, 255], [50, 255, 200, 255], [120, 255, 255, 255],
];
/** Farther than this is the sky. */
const SKY = 75;
/** A colour further from all of them than this is none of them: two run together at an edge. */
const OFF = 60;
/** Added to every metre before it is read as a distance: what is drawn as nearest of all is not to be trusted. */
const FLOOR = 0.4;

/** The rainbow's nearest to a colour: how far from it, and how many metres. */
function nearestOf(r, g, b) {
  let best = Infinity;
  let metres = 0;
  for (let i = 1; i < RAINBOW.length; i += 1) {
    const [m0, r0, g0, b0] = RAINBOW[i - 1];
    const [m1, r1, g1, b1] = RAINBOW[i];
    const [dr, dg, db] = [r1 - r0, g1 - g0, b1 - b0];
    const t = Math.min(1, Math.max(0, ((r - r0) * dr + (g - g0) * dg + (b - b0) * db) / (dr * dr + dg * dg + db * db)));
    const d = (r - r0 - dr * t) ** 2 + (g - g0 - dg * t) ** 2 + (b - b0 - db * t) ** 2;
    if (d < best) {
      best = d;
      metres = m0 + (m1 - m0) * t;
    }
  }
  return { miss: Math.sqrt(best), metres };
}

/** How many metres a colour says, or NaN. */
export function metresOf(r, g, b) {
  const { miss, metres } = nearestOf(r, g, b);
  return miss < OFF ? metres : NaN;
}

let table = null;
/** The same for every colour, four apart, made once. */
function rainbowTable() {
  if (table) return table;
  table = new Float32Array(64 * 64 * 64);
  const full = 255 / 63;
  for (let r = 0; r < 64; r += 1) {
    for (let g = 0; g < 64; g += 1) for (let b = 0; b < 64; b += 1) table[(r << 12) | (g << 6) | b] = metresOf(r * full, g * full, b * full);
  }
  return table;
}

/** What a depth map is drawn in: 'rainbow', 'white' (white is near) or 'black'. */
export function encodingOf({ width: w, height: h, data }) {
  let vivid = 0;
  let top = 0;
  let bottom = 0;
  for (let i = 0; i < w * h; i += 1) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 40) vivid += 1;
    if (i < (w * h) / 2) top += g;
    else bottom += g;
  }
  if (vivid > w * h * 0.15) return 'rainbow';
  // What is low in a picture is nearly always nearer.
  return bottom >= top ? 'white' : 'black';
}

/** Numbers where some are not known, filled in smoothly from those round them. `known` is a 1 for each that is. */
export function filled(values, known, w, h) {
  let some = 0;
  for (let i = 0; i < w * h; i += 1) if (known[i]) some += 1;
  if (some === w * h) return values;
  if (!some) return Float32Array.from(values, () => 0);
  if (w <= 2 && h <= 2) {
    let sum = 0;
    for (let i = 0; i < w * h; i += 1) if (known[i]) sum += values[i];
    return Float32Array.from(values, (v, i) => (known[i] ? v : sum / some));
  }
  const W = (w + 1) >> 1;
  const H = (h + 1) >> 1;
  const sums = new Float32Array(W * H);
  const counts = new Uint8Array(W * H);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!known[i]) continue;
      const j = (y >> 1) * W + (x >> 1);
      sums[j] += values[i];
      counts[j] += 1;
    }
  }
  for (let j = 0; j < sums.length; j += 1) if (counts[j]) sums[j] /= counts[j];
  const up = filled(sums, counts, W, H);
  const out = Float32Array.from(values);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (known[i]) continue;
      const u = Math.min(W - 1, Math.max(0, (x - 0.5) / 2));
      const v = Math.min(H - 1, Math.max(0, (y - 0.5) / 2));
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const fx = u - x0;
      const fy = v - y0;
      out[i] = (up[y0 * W + x0] * (1 - fx) + up[y0 * W + x1] * fx) * (1 - fy) + (up[y1 * W + x0] * (1 - fx) + up[y1 * W + x1] * fx) * fy;
    }
  }
  return out;
}

/** Each number the middle one of the nine round it: a speck gone, an edge kept. */
export function median(values, w, h) {
  const out = new Float32Array(values.length);
  const nine = new Float32Array(9);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -1; dx <= 1; dx += 1) {
          nine[n] = values[row + Math.min(w - 1, Math.max(0, x + dx))];
          n += 1;
        }
      }
      for (let i = 1; i < 9; i += 1) {
        const v = nine[i];
        let j = i - 1;
        while (j >= 0 && nine[j] > v) {
          nine[j + 1] = nine[j];
          j -= 1;
        }
        nine[j + 1] = v;
      }
      out[y * w + x] = nine[4];
    }
  }
  return out;
}

/** The values some shares of the way up a list, those with `skip` left out. */
function sharesOf(values, skip, shares) {
  const step = Math.max(1, Math.floor(values.length / 40_000));
  const some = [];
  for (let i = 0; i < values.length; i += step) if (!skip[i]) some.push(values[i]);
  if (!some.length) return shares.map(() => 0);
  some.sort((a, b) => a - b);
  return shares.map((s) => some[Math.round(s * (some.length - 1))]);
}

/**
 * A depth map read: `{ raw, sky, sure, kind, lo, hi }`. `raw` is how far off each
 * place is, on the map's own scale, larger farther; `lo` and `hi` its nearest
 * and farthest; `sky` a 1 where there is nothing at all; `sure`, 0 to 1, how far
 * it is to be trusted.
 */
export function readDepth(map, encoding = 'auto') {
  const { width: w, height: h, data } = map;
  const kind = encoding === 'auto' ? encodingOf(map) : encoding;
  const raw = new Float32Array(w * h);
  const sky = new Uint8Array(w * h);
  const known = new Uint8Array(w * h).fill(1);
  const sure = new Float32Array(w * h).fill(1);
  const colours = kind === 'rainbow' ? rainbowTable() : null;
  for (let i = 0; i < w * h; i += 1) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    if (colours) {
      // Nearest of all is drawn nearer than it is (the test's ground at the camera's feet): to be put right by the normals.
      const m = colours[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
      if (Number.isNaN(m)) known[i] = 0;
      else {
        raw[i] = Math.log(m + FLOOR);
        sure[i] = Math.min(1, Math.max(0.02, (m - 0.5) / 1.2));
        if (m > SKY) sky[i] = 1;
      }
    } else {
      const v = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      raw[i] = kind === 'white' ? 1 - v : v;
    }
  }
  const out = median(filled(raw, known, w, h), w, h);
  const [lo, hi] = sharesOf(out, sky, [0.005, 0.995]);
  return { raw: out, sky, sure, kind, lo, hi: hi > lo + 1e-4 ? hi : lo + 1e-4 };
}

/** Where each place is between the nearest (0) and the farthest (1). */
export const between = ({ raw, lo, hi, sky }) => Float32Array.from(raw, (v, i) => (sky?.[i] ? 1 : Math.min(1, Math.max(0, (v - lo) / (hi - lo)))));

/** A normal map read: three numbers a place, x right, y up, z to the viewer; turned with the picture (degrees, clockwise). */
export function readNormals({ width: w, height: h, data }, turn = 0) {
  const out = new Float32Array(w * h * 3);
  const c = Math.cos((turn * Math.PI) / 180);
  const s = Math.sin((turn * Math.PI) / 180);
  for (let i = 0; i < w * h; i += 1) {
    const x = 1 - data[i * 4] / 127.5;
    const y = data[i * 4 + 1] / 127.5 - 1;
    const z = data[i * 4 + 2] / 127.5 - 1;
    const n = Math.hypot(x, y, z) || 1;
    out[i * 3] = (x * c + y * s) / n;
    out[i * 3 + 1] = (y * c - x * s) / n;
    out[i * 3 + 2] = z / n;
  }
  return out;
}

/*
 * `rays`, below: the way a camera looks at each place of a picture's grid.
 * Place (x, y) at depth 1 is at `from + x·across + y·down`.
 */

/** How far the logarithm of depth changes going one place right, and one down, where the surface faces as the normals say. */
function slopes(normals, { from, across, down }, w, h) {
  const right = new Float32Array(w * h);
  const below = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const nx = normals[i * 3];
      const ny = normals[i * 3 + 1];
      const nz = normals[i * 3 + 2];
      const rx = from[0] + across[0] * x + down[0] * y;
      const ry = from[1] + across[1] * x + down[1] * y;
      // Edge on, or facing away, it says nothing to go by.
      const facing = Math.min(-0.12, rx * nx + ry * ny - nz);
      right[i] = -(across[0] * nx + across[1] * ny) / facing;
      below[i] = -(down[0] * nx + down[1] * ny) / facing;
    }
  }
  return { right, below };
}

/** How well a surface faces as the normals say, 0 to 1; places with `skip` left out. */
export function agreement(L, normals, { from, across, down }, w, h, skip = null) {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h - 1; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const i = y * w + x;
      if (skip?.[i]) continue;
      const d0 = Math.exp(L[i]);
      const d1 = Math.exp(L[i + 1]);
      const d2 = Math.exp(L[i + w]);
      const rx = from[0] + across[0] * x + down[0] * y;
      const ry = from[1] + across[1] * x + down[1] * y;
      // To the right, and up.
      const ux = (rx + across[0]) * d1 - rx * d0;
      const uy = (ry + across[1]) * d1 - ry * d0;
      const uz = d0 - d1;
      const vx = rx * d0 - (rx + down[0]) * d2;
      const vy = ry * d0 - (ry + down[1]) * d2;
      const vz = d2 - d0;
      const fx = uy * vz - uz * vy;
      const fy = uz * vx - ux * vz;
      const fz = ux * vy - uy * vx;
      const len = Math.hypot(fx, fy, fz) || 1;
      sum += Math.max(0, (fx * normals[i * 3] + fy * normals[i * 3 + 1] + fz * normals[i * 3 + 2]) / len);
      n += 1;
    }
  }
  return n ? sum / n : 0;
}

/** Where a surface's way of facing says nothing: the sky, and where depth (0 to 1) jumps. */
export function edges(t, w, h, sky = null) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h - 1; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const i = y * w + x;
      if (sky?.[i] || Math.abs(t[i + 1] - t[i]) > 0.035 || Math.abs(t[i + w] - t[i]) > 0.035) out[i] = 1;
    }
  }
  return out;
}

/** Every `s`-th place of a field of `n` numbers a place. */
function thinned(values, w, h, s, n = 1) {
  const W = Math.floor((w - 1) / s) + 1;
  const H = Math.floor((h - 1) / s) + 1;
  const out = new Float32Array(W * H * n);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) for (let k = 0; k < n; k += 1) out[(y * W + x) * n + k] = values[(y * s * w + x * s) * n + k];
  return { values: out, w: W, h: H };
}

/** How many times as far the farthest is as the nearest, for the surface to face most as the normals say: `{ range, agreement }`. */
export function fitRange(t, normals, rays, w, h, { curve = 'log', sky = null } = {}) {
  const s = Math.max(1, Math.round(Math.max(w, h) / 260));
  const small = thinned(t, w, h, s);
  const faces = thinned(normals, w, h, s, 3).values;
  const apart = { from: rays.from, across: rays.across.map((v) => v * s), down: rays.down.map((v) => v * s) };
  const skip = edges(small.values, small.w, small.h, sky ? thinned(sky, w, h, s).values : null);
  const tried = Array.from({ length: 25 }, (_, i) => {
    const range = 1.15 * (30 / 1.15) ** (i / 24);
    return { range, agreement: agreement(small.values.map((v) => spread(v, range, curve)), faces, apart, small.w, small.h, skip) };
  });
  const most = Math.max(...tried.map((x) => x.agreement));
  // The least that does as well, about: a flatter scene shows less behind it when turned.
  return tried.find((x) => x.agreement >= most - 0.012);
}

/**
 * Depth (its logarithm) made to lie as the normals say, more the larger `by`
 * (0 to 1), except over an edge. `sure`, 0 to 1, is how far each place's own
 * depth is to be kept to; `labels`, which object it is of, each a surface of
 * its own. Worked out roughly first, then finer, so it
 * reaches right across a floor.
 */
export function refined(L, normals, rays, w, h, { by = 0.6, cut = 0.14, sky = null, sure = null, labels = null } = {}) {
  if (by <= 0) return L;
  const { right, below } = slopes(normals, rays, w, h);
  const limit = Math.log(1 + cut);
  const most = 0.75 * limit;
  const held = (v) => Math.min(most, Math.max(-most, v));
  const joined = (i, j) => Math.abs(L[i] - L[j]) < limit && !(sky && (sky[i] || sky[j])) && !(labels && labels[i] !== labels[j]);
  // From each place to the next right and down: how much the depth should change; NaN over an edge.
  const toRight = new Float32Array(w * h).fill(NaN);
  const toBelow = new Float32Array(w * h).fill(NaN);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (x < w - 1 && joined(i, i + 1)) toRight[i] = held((right[i] + right[i + 1]) / 2);
      if (y < h - 1 && joined(i, i + w)) toBelow[i] = held((below[i] + below[i + w]) / 2);
    }
  }
  const hold = 10 ** (-1.8 - 2.2 * by);
  let was = null;
  let size = 16;
  while (size > 1 && Math.min(w, h) / size < 8) size /= 2;
  for (let s = size; s >= 1; s /= 2) {
    const base = thinned(L, w, h, s);
    const { w: W, h: H } = base;
    const trust = sure ? thinned(sure, w, h, s).values : null;
    const across = new Float32Array(W * H).fill(NaN);
    const down = new Float32Array(W * H).fill(NaN);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const from = y * s * w + x * s;
        if (x < W - 1) {
          let sum = 0;
          for (let k = 0; k < s; k += 1) sum += toRight[from + k];
          across[y * W + x] = sum;
        }
        if (y < H - 1) {
          let sum = 0;
          for (let k = 0; k < s; k += 1) sum += toBelow[from + k * w];
          down[y * W + x] = sum;
        }
      }
    }
    const now = Float32Array.from(base.values);
    // What the rougher one changed, to start from.
    if (was) {
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const x0 = Math.min(was.w - 1, x >> 1);
          const y0 = Math.min(was.h - 1, y >> 1);
          const x1 = Math.min(was.w - 1, x0 + (x & 1));
          const y1 = Math.min(was.h - 1, y0 + (y & 1));
          const { off, w: V } = was;
          now[y * W + x] += (off[y0 * V + x0] + off[y0 * V + x1] + off[y1 * V + x0] + off[y1 * V + x1]) / 4;
        }
      }
    }
    for (let k = 0; k < (s === 1 ? 24 : 60); k += 1) {
      for (let i = 0; i < W * H; i += 1) {
        const x = i % W;
        let n = hold * s * s * (trust ? trust[i] : 1);
        let sum = base.values[i] * n;
        let v = across[i];
        if (v === v) { sum += now[i + 1] - v; n += 1; }
        if (x > 0) { v = across[i - 1]; if (v === v) { sum += now[i - 1] + v; n += 1; } }
        v = down[i];
        if (v === v) { sum += now[i + W] - v; n += 1; }
        if (i >= W) { v = down[i - W]; if (v === v) { sum += now[i - W] + v; n += 1; } }
        if (n > 0) now[i] = sum / n;
      }
    }
    if (s === 1) return now;
    was = { w: W, h: H, off: Float32Array.from(now, (v, i) => v - base.values[i]) };
  }
  return L;
}

/**
 * What stands on the ground put where the ground under it is: by how much to
 * change the depth (its logarithm) of each object, a Map of its number in
 * `labels` (0 is none) to that. The foot of an object is where it ends lowest;
 * what stands on another object goes with it.
 */
export function grounded(L, labels, normals, w, h) {
  const boxes = new Map();
  for (let i = 0; i < w * h; i += 1) {
    const n = labels[i];
    if (!n) continue;
    const y = (i - (i % w)) / w;
    const b = boxes.get(n) ?? boxes.set(n, { top: y, foot: y }).get(n);
    b.foot = Math.max(b.foot, y);
  }
  const on = new Map();
  for (const [n, { top, foot }] of boxes) {
    const from = Math.max(1, Math.round(foot - Math.max(3, (foot - top) * 0.2)));
    const off = [];
    const others = new Map();
    for (let y = from; y <= foot && y < h - 3; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (labels[i] !== n || labels[i + w] === n) continue;
        const under = labels[i + 3 * w];
        if (under === n) continue;
        if (under) others.set(under, (others.get(under) ?? 0) + 1);
        // Facing up: a floor.
        else if (normals[(i + 3 * w) * 3 + 1] > 0.6 && labels[i - w] === n) off.push(L[i + 3 * w] - L[i - w]);
      }
    }
    const [other, times] = [...others].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    if (times > off.length) on.set(n, { other });
    else if (off.length >= 3) on.set(n, { by: off.sort((a, b) => a - b)[off.length >> 1] });
  }
  const out = new Map();
  const settle = (n, seen = []) => {
    const it = on.get(n);
    if (!it || seen.includes(n)) return 0;
    return it.other ? settle(it.other, [...seen, n]) : Math.min(0.9, Math.max(-0.9, it.by));
  };
  for (const n of boxes.keys()) out.set(n, settle(n));
  return out;
}

/** Depth made smoother, except over an edge, or from one object in `labels` to another. */
export function smoothed(L, w, h, { by = 0.3, cut = 0.14, labels = null } = {}) {
  const rounds = Math.round(by * 10);
  const limit = Math.log(1 + cut) * 0.6;
  const one = (i, j) => Math.abs(now[j] - now[i]) < limit && !(labels && labels[i] !== labels[j]);
  let now = L;
  for (let k = 0; k < rounds; k += 1) {
    const next = new Float32Array(now.length);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const v = now[i];
        let sum = v * 2;
        let n = 2;
        if (x > 0 && one(i, i - 1)) { sum += now[i - 1]; n += 1; }
        if (x < w - 1 && one(i, i + 1)) { sum += now[i + 1]; n += 1; }
        if (y > 0 && one(i, i - w)) { sum += now[i - w]; n += 1; }
        if (y < h - 1 && one(i, i + w)) { sum += now[i + w]; n += 1; }
        next[i] = sum / n;
      }
    }
    now = next;
  }
  return now;
}

/** A mask made larger by `r` places every way, or smaller when `r` is less than 0. */
export function grown(mask, w, h, r) {
  const want = r > 0 ? 1 : 0;
  const is = (v) => (v ? 1 : 0) === want;
  let now = mask;
  for (let k = 0; k < Math.abs(r); k += 1) {
    const next = Uint8Array.from(now);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (is(now[i])) continue;
        if ((x > 0 && is(now[i - 1])) || (x < w - 1 && is(now[i + 1])) || (y > 0 && is(now[i - w])) || (y < h - 1 && is(now[i + w]))) next[i] = want;
      }
    }
    now = next;
  }
  return now;
}

/**
 * A field behind some objects: itself where they are not; where they are,
 * what `behind` says (a Background's depth, on its own scale), brought to
 * this one's and joined to it all round; or, with none, what is round them.
 */
export function behindOf(field, region, behind, w, h) {
  const known = Uint8Array.from(region, (v) => (v ? 0 : 1));
  if (!known.some(Boolean)) return behind ?? field;
  if (!behind) return filled(field, known, w, h);
  // Its scale: the two against each other where both see the same.
  let n = 0; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
  for (let i = 0; i < field.length; i += 1) {
    if (!known[i]) continue;
    n += 1; sx += behind[i]; sy += field[i]; sxx += behind[i] ** 2; sxy += behind[i] * field[i];
  }
  const bend = n * sxx - sx * sx;
  const a = bend > 1e-9 ? Math.min(3, Math.max(0.33, (n * sxy - sx * sy) / bend)) : 1;
  const b = (sy - a * sx) / n;
  const off = Float32Array.from(field, (v, i) => v - (a * behind[i] + b));
  const rest = filled(off, known, w, h);
  return Float32Array.from(field, (v, i) => (known[i] ? v : a * behind[i] + b + rest[i]));
}

/**
 * What is behind objects, never nearer than they are: `behind` pushed back
 * where it would come out in front of `front`, over `region`. A floor
 * worked out from round an object can come out over its feet.
 */
export function keptBehind(behind, front, region, w, h) {
  const out = Float32Array.from(behind);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!region[i]) continue;
      // The farthest round it too: at an edge, the front is laid on its farther side.
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v += 1) {
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u += 1) {
          if (front[v * w + u] > out[i]) out[i] = front[v * w + u];
        }
      }
    }
  }
  return out;
}

/** An object's own depth up to and over its edge, where what is behind it runs in: `inside` is a 1 where it is. */
export function within(L, inside, w, h) {
  for (const r of [-2, -1, 0]) {
    const sure = grown(inside, w, h, r);
    let n = 0;
    for (const v of sure) n += v;
    if (n >= 12) return filled(L, sure, w, h);
  }
  return L;
}

/**
 * A surface over a grid: `{ at, depth, index }`. `at` is each corner's place
 * in the grid, `depth` its depth (the logarithm), `index` three corners a
 * triangle. Where the depth jumps by more than `cut`, the triangle is laid on
 * the farther side, so from the front nothing is missing. `keep`: a 1 where
 * there is anything to show. `without`: where nothing is to be drawn at all.
 */
export function surface(L, w, h, { cut = 0.14, keep = null, without = null } = {}) {
  const limit = Math.log(1 + cut);
  const corner = new Int32Array(w * h).fill(-1);
  const spare = new Map();
  const at = [];
  const depth = [];
  const index = [];
  const own = (i) => {
    if (corner[i] < 0) {
      corner[i] = at.length;
      at.push(i);
      depth.push(L[i]);
    }
    return corner[i];
  };
  // A corner on the far side: one for each place and depth, about, so neighbours share it.
  const beyond = (i, l) => {
    const key = i * 4096 + Math.round((Math.min(20, l) + 20) * 80);
    if (!spare.has(key)) {
      spare.set(key, at.length);
      at.push(i);
      depth.push(l);
    }
    return spare.get(key);
  };
  const add = (a, b, c) => {
    if (keep && !keep[a] && !keep[b] && !keep[c]) return;
    if (without && (without[a] || without[b] || without[c])) return;
    const far = Math.max(L[a], L[b], L[c]);
    if (far - Math.min(L[a], L[b], L[c]) <= limit) index.push(own(a), own(b), own(c));
    else for (const i of [a, b, c]) index.push(far - L[i] < limit / 2 ? own(i) : beyond(i, far));
  };
  for (let y = 0; y < h - 1; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const i = y * w + x;
      // The diagonal between the two nearer in depth.
      if (Math.abs(L[i] - L[i + w + 1]) < Math.abs(L[i + 1] - L[i + w])) {
        add(i, i + w, i + w + 1);
        add(i, i + w + 1, i + 1);
      } else {
        add(i, i + w, i + 1);
        add(i + 1, i + w, i + w + 1);
      }
    }
  }
  return { at: Uint32Array.from(at), depth: Float32Array.from(depth), index: Uint32Array.from(index) };
}

/* ---------- dropped files ---------- */

/** What a picture looks to be: 'segments', 'normals', 'depth', 'grey' or 'colour'. */
export function lookOf({ width: w, height: h, data }) {
  const n = w * h;
  let dark = 0; let blue = 0; let vivid = 0; let grey = 0; let strong = 0;
  for (let i = 0; i < n; i += 1) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    const high = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    if (high < 40) dark += 1;
    else if (high - low > 110) strong += 1;
    // A normal is of length 1, about, and faces the viewer.
    const len = Math.hypot(r / 127.5 - 1, g / 127.5 - 1, b / 127.5 - 1);
    if (b >= 100 && len > 0.55 && len < 1.25) blue += 1;
    if (nearestOf(r, g, b).miss < 14) vivid += 1;
    if (high - low < 12) grey += 1;
  }
  if (grey > n * 0.97) return 'grey';
  if (blue > n * 0.8) return 'normals';
  if (dark > n * 0.2 && strong > n * 0.003 && dark + strong > n * 0.92) return 'segments';
  return vivid > n * 0.9 ? 'depth' : 'colour';
}

const NAMES = [
  ['background-depth', /(back.*depth|depth.*back|bg.?depth|depth.?bg)/i], ['segments', /seg|mask/i], ['normals', /normal/i],
  ['depth', /depth|disparity/i], ['background', /back|(^|[^a-z])bg([^a-z]|$)|inpaint|clean/i],
];
const FITS = {
  segments: ['segments'], normals: ['normals'], depth: ['depth', 'background-depth'],
  grey: ['depth', 'background-depth', 'colour', 'background'], colour: ['colour', 'background'],
};

/**
 * Dropped pictures to their slots: `[{ name, look }]` in, the slot of each
 * out, in the same order: 'colour' or a map, or null for one too many. By
 * what each looks like, a name that agrees choosing between two.
 */
export function sortFiles(files) {
  const slots = files.map(() => null);
  const take = (i, slot) => {
    if (slots.includes(slot)) return false;
    slots[i] = slot;
    return true;
  };
  const named = files.map(({ name }) => NAMES.find(([, like]) => like.test(name ?? ''))?.[0] ?? null);
  files.forEach(({ look }, i) => { if (named[i] && FITS[look].includes(named[i])) take(i, named[i]); });
  files.forEach(({ look }, i) => {
    if (slots[i]) return;
    // A grey picture alone is a photograph, unless it says otherwise.
    const list = look === 'grey' && files.length === 1 ? ['colour'] : FITS[look];
    if (!list.some((slot) => take(i, slot)) && named[i]) take(i, named[i]);
  });
  return slots;
}
