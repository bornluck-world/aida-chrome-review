/**
 * The drawboard's painting helpers (D440), pure: they work on `ImageData`-
 * shaped objects (`{ width, height, data }`) and numbers, so the tests run
 * them without a browser.
 */

/** `#rrggbb` → `[r, g, b]`. */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return [0, 0, 0];
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Hue 0–360, saturation and value 0–1 → `[r, g, b]` 0–255. */
export function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5) * 255, f(3) * 255, f(1) * 255].map(Math.round);
}

export function rgbToHsv([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

/**
 * Fill the area joined to `(x, y)` whose colour is within `tolerance` of the
 * colour there (each channel, alpha too), with `rgba`, on this layer's own
 * pixels alone (D439). Changes `image` in place; returns the rectangle it
 * changed, or null when nothing changed.
 */
export function floodFill(image, x, y, rgba, tolerance = 32) {
  const { width: W, height: H, data } = image;
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= W || y >= H) return null;
  const at = (y * W + x) * 4;
  const target = [data[at], data[at + 1], data[at + 2], data[at + 3]];
  if (target.every((v, i) => v === rgba[i])) return null;
  const near = (i) => Math.abs(data[i] - target[0]) <= tolerance
    && Math.abs(data[i + 1] - target[1]) <= tolerance
    && Math.abs(data[i + 2] - target[2]) <= tolerance
    && Math.abs(data[i + 3] - target[3]) <= tolerance;
  const seen = new Uint8Array(W * H);
  const stack = [x, y];
  let x0 = x; let y0 = y; let x1 = x; let y1 = y;
  while (stack.length) {
    const py = stack.pop();
    let px = stack.pop();
    // Run left, then fill rightwards, looking above and below as it goes.
    while (px > 0 && !seen[py * W + px - 1] && near((py * W + px - 1) * 4)) px -= 1;
    let up = false;
    let down = false;
    for (; px < W; px += 1) {
      const p = py * W + px;
      if (seen[p] || !near(p * 4)) break;
      seen[p] = 1;
      data.set(rgba, p * 4);
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      if (py > 0) {
        const q = p - W;
        const ok = !seen[q] && near(q * 4);
        if (ok && !up) stack.push(px, py - 1);
        up = ok;
      }
      if (py < H - 1) {
        const q = p + W;
        const ok = !seen[q] && near(q * 4);
        if (ok && !down) stack.push(px, py + 1);
        down = ok;
      }
    }
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The next point of a smoothed line: the pen's point pulled back toward the
 * last, more as `strength` (0–1) is higher. 0 is the pen's point itself.
 */
export function smoothPoint(last, point, strength) {
  if (!last || strength <= 0) return point;
  const k = 1 - Math.min(0.92, strength * 0.92);
  return point.map((v, i) => (i < 2 ? last[i] + (v - last[i]) * k : v));
}

/**
 * What the pen's pressure (0–1) makes of a brush's width and opacity, by the
 * brush's own setting (D439): `width`, `opacity` or `both`. Without a pen's
 * pressure, the brush as set.
 */
export function pressured({ size, opacity, pressure: by }, pressure, isPen) {
  const p = isPen ? Math.max(0.05, Math.min(1, pressure || 0)) : 1;
  return {
    width: by === 'width' || by === 'both' ? Math.max(0.5, size * p) : size,
    alpha: by === 'opacity' || by === 'both' ? opacity * p : opacity,
  };
}

/** A filled triangle's points for an arrow's head at `to`, coming from `from`. */
export function arrowHead(from, to, width) {
  const len = Math.max(8, width * 4);
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const wing = Math.PI / 7;
  return [
    to,
    [to[0] - len * Math.cos(angle - wing), to[1] - len * Math.sin(angle - wing)],
    [to[0] - len * Math.cos(angle + wing), to[1] - len * Math.sin(angle + wing)],
  ];
}

/** Masks' colours, given in turn (D439); changeable on the mask's row. */
export const MASK_COLOURS = ['#ff3b30', '#007aff', '#34c759', '#ff9500', '#af52de', '#00c7be', '#ff2d55', '#ffcc00'];

export function nextMaskColour(layers) {
  const used = layers.filter((l) => l.kind === 'mask').length;
  return MASK_COLOURS[used % MASK_COLOURS.length];
}

/** The swatches every board starts with. */
export const PALETTE = [
  '#000000', '#ffffff', '#8e8e93', '#ff3b30', '#ff9500', '#ffcc00',
  '#34c759', '#00c7be', '#007aff', '#5856d6', '#af52de', '#a2845e',
];

/** Keep `colour` first among the recent ones, at most `max`. */
export function rememberColour(recent, colour, max = 10) {
  return [colour, ...recent.filter((c) => c !== colour)].slice(0, max);
}
