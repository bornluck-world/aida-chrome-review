/**
 * Laying what Nano Banana 3 drew over what was there (D628), pure: pictures
 * are `{ data, width, height }`, four bytes a pixel.
 */

const EMPTY = 250;

/** Which pixels have nothing solid in them, and how many. */
export function emptyIn({ data, width, height }) {
  const gap = new Uint8Array(width * height);
  let n = 0;
  for (let i = 0; i < gap.length; i += 1) {
    if (data[i * 4 + 3] < EMPTY) {
      gap[i] = 1;
      n += 1;
    }
  }
  return { gap, n, share: n / gap.length };
}

/** How far each pixel is from the marked ones, up to `most`: two sweeps, near enough. */
export function away(mask, w, h, most) {
  const d = new Float32Array(mask.length);
  for (let i = 0; i < d.length; i += 1) d[i] = mask[i] ? 0 : most;
  const R = Math.SQRT2;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      let v = d[i];
      if (!v) continue;
      if (x) v = Math.min(v, d[i - 1] + 1);
      if (y) {
        v = Math.min(v, d[i - w] + 1);
        if (x) v = Math.min(v, d[i - w - 1] + R);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + R);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y -= 1) {
    for (let x = w - 1; x >= 0; x -= 1) {
      const i = y * w + x;
      let v = d[i];
      if (!v) continue;
      if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 1);
        if (x) v = Math.min(v, d[i + w - 1] + R);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + R);
      }
      d[i] = v;
    }
  }
  return d;
}

const ease = (t) => { const v = Math.min(1, Math.max(0, t)); return v * v * (3 - 2 * v); };

/**
 * The picture that came back, kept only where the board was empty, running
 * out over `soft` pixels of what was there. Its colours are brought to those
 * just inside the seam, which it was asked to keep and drew again.
 */
export function fillOver(before, made, gap, { soft = 24 } = {}) {
  const { width: w, height: h } = before;
  const d = away(gap, w, h, soft * 4);
  const diff = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += 1) {
    if (!d[i] || d[i] >= soft * 4) continue;
    for (let c = 0; c < 3; c += 1) diff[c] += before.data[i * 4 + c] - made.data[i * 4 + c];
    n += 1;
  }
  // A difference this large is not of colour: it was drawn as something else.
  const by = diff.map((v) => (n && Math.abs(v / n) < 30 ? v / n : 0));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 1) {
    const a = gap[i] ? 1 : 1 - ease(d[i] / soft);
    if (a <= 0) continue;
    for (let c = 0; c < 3; c += 1) data[i * 4 + c] = made.data[i * 4 + c] + by[c];
    data[i * 4 + 3] = Math.round(a * 255);
  }
  return { data, width: w, height: h };
}

/** A picture's pixels, each the mean of those round it. */
function blurred({ data, width: w, height: h }, r = 2) {
  const out = [0, 1, 2].map(() => new Float32Array(w * h));
  const row = new Float32Array(Math.max(w, h));
  for (let c = 0; c < 3; c += 1) {
    const o = out[c];
    for (let i = 0; i < o.length; i += 1) o[i] = data[i * 4 + c];
    const sweep = (n, at) => {
      for (let i = 0; i < n; i += 1) row[i] = o[at(i)];
      for (let i = 0; i < n; i += 1) {
        let sum = 0;
        let k = 0;
        for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j += 1) {
          sum += row[j];
          k += 1;
        }
        o[at(i)] = sum / k;
      }
    };
    for (let y = 0; y < h; y += 1) sweep(w, (x) => y * w + x);
    for (let x = 0; x < w; x += 1) sweep(h, (y) => y * w + x);
  }
  return out;
}

/**
 * Where a picture drawn again differs from the one before, as a soft mask,
 * 0–255 a pixel, and how much of it that is. Both the same size, small (a few
 * hundred across): what is only drawn a little differently is let be.
 */
export function changedIn(before, made, { cut = 26, grow = 0.012, soft = 0.012 } = {}) {
  const { width: w, height: h } = before;
  const [a, b] = [blurred(before), blurred(made)];
  // The whole a little lighter or warmer is not a change.
  const by = [0, 1, 2].map((c) => {
    const list = [];
    const step = Math.max(1, Math.floor((w * h) / 4000));
    for (let i = 0; i < w * h; i += step) list.push(b[c][i] - a[c][i]);
    const mid = list.sort((x, y) => x - y)[list.length >> 1];
    return Math.abs(mid) < 14 ? mid : 0;
  });
  const hit = new Uint8Array(w * h);
  for (let i = 0; i < hit.length; i += 1) hit[i] = Math.max(...[0, 1, 2].map((c) => Math.abs(b[c][i] - a[c][i] - by[c]))) > cut ? 1 : 0;
  // A speck alone is not a change.
  const mark = new Uint8Array(w * h);
  let n = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!hit[i]) continue;
      let near = 0;
      for (let q = Math.max(0, y - 2); q <= Math.min(h - 1, y + 2); q += 1) for (let p = Math.max(0, x - 2); p <= Math.min(w - 1, x + 2); p += 1) near += hit[q * w + p];
      if (near >= 9) {
        mark[i] = 1;
        n += 1;
      }
    }
  }
  const edge = Math.max(w, h);
  const [g, s] = [Math.max(1, grow * edge), Math.max(1, soft * edge)];
  const d = away(mark, w, h, g + s + 1);
  const alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < d.length; i += 1) alpha[i] = Math.round(255 * (1 - ease((d[i] - g) / s)));
  return { alpha, width: w, height: h, share: n / (w * h) };
}

/* ---------- the colours of a painted map ---------- */

const hexOf = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/**
 * The flat colours a picture is painted in, the largest first: `[{ hex,
 * share, x, y }]`, `x` and `y` its middle, 0 to 1. Colours that are nearly
 * the same are one, and those only at an edge between two are left out.
 */
export function coloursIn({ data, width, height }, { most = 10, least = 0.008, near = 42 } = {}) {
  const held = new Map();
  let solid = 0;
  for (let i = 0; i < width * height; i += 1) {
    const [r, g, b, a] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
    if (a < 200) continue;
    solid += 1;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const at = held.get(key) ?? { n: 0, c: [0, 0, 0], x: 0, y: 0, exact: new Map() };
    at.n += 1;
    at.x += i % width;
    at.y += Math.floor(i / width);
    const word = (r << 16) | (g << 8) | b;
    at.exact.set(word, (at.exact.get(word) ?? 0) + 1);
    held.set(key, at);
  }
  const found = [];
  for (const at of [...held.values()].sort((p, q) => q.n - p.n)) {
    // The very colour most of it is, not a mean of those round it.
    const [word] = [...at.exact].sort((p, q) => q[1] - p[1])[0];
    const c = [word >> 16, (word >> 8) & 255, word & 255];
    const same = found.find((f) => Math.hypot(...f.c.map((v, i) => v - c[i])) < near);
    if (same) {
      same.n += at.n;
      same.x += at.x;
      same.y += at.y;
    } else found.push({ n: at.n, c, x: at.x, y: at.y });
  }
  return found.filter((f) => f.n / solid >= least).sort((p, q) => q.n - p.n).slice(0, most)
    .map((f) => ({ hex: hexOf(f.c), share: f.n / solid, x: f.x / f.n / width, y: f.y / f.n / height }));
}

/** What a colour at a height most likely is. */
export function guessName({ hex, y }) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  const d = hi - lo;
  if (hi < 0.14) return 'dark shadow';
  if (d / hi < 0.14) return hi > 0.86 ? (y < 0.4 ? 'clouds' : 'snow') : (y > 0.65 ? 'road' : 'rock');
  const h = 60 * (hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4);
  if (h < 14 || h >= 345) return 'houses';
  if (h < 38) return 'earth';
  if (h < 68) return d / hi < 0.62 ? 'sand' : 'field';
  if (h < 168) return hi < 0.5 ? 'trees' : 'grass';
  if (h < 258) return y < 0.45 ? 'sky' : 'water';
  return 'flowers';
}
