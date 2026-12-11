import { away } from './mend.js';

/**
 * A thing's edge (D628), pure: the band round a sticker, its outline as a
 * path, and how a graphic lies on something round.
 */

const SOLID = 110;

/** Which pixels of a picture are solid. */
export function solidIn({ data, width, height }) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = data[i * 4 + 3] > SOLID ? 1 : 0;
  return mask;
}

/** How solid a band of `edge` pixels round the marked ones is, 0–255 a pixel, the thing itself in it. */
export function band(mask, w, h, edge) {
  const d = away(mask, w, h, edge + 2);
  const out = new Uint8ClampedArray(mask.length);
  for (let i = 0; i < d.length; i += 1) out[i] = d[i] ? Math.round(255 * Math.min(1, Math.max(0, edge + 0.5 - d[i]))) : 255;
  return out;
}

/** The marked pixels' outline, as closed lines of corners; solid is at the right of the way each goes. */
export function outlineOf(mask, w, h, { least = 40 } = {}) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? mask[y * w + x] : 0);
  const W = w + 1;
  const next = new Map();
  const add = (x0, y0, x1, y1) => {
    const k = y0 * W + x0;
    if (!next.has(k)) next.set(k, []);
    next.get(k).push([x1, y1]);
  };
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const lines = [];
  for (const [k, list] of next) {
    while (list.length) {
      const line = [[k % W, Math.floor(k / W)]];
      let [x, y] = list.pop();
      for (;;) {
        line.push([x, y]);
        const on = next.get(y * W + x);
        if (!on?.length) break;
        [x, y] = on.pop();
      }
      // Its first corner is its last too.
      line.pop();
      let area = 0;
      line.forEach(([px, py], i) => {
        const [qx, qy] = line[(i + 1) % line.length];
        area += px * qy - qx * py;
      });
      if (Math.abs(area) / 2 >= least) lines.push(line);
    }
  }
  return lines;
}

/** A closed line with fewer corners, nowhere more than `off` from where it was. */
export function simpler(line, off = 0.9) {
  if (line.length < 6) return line;
  const keep = new Uint8Array(line.length + 1);
  const pts = [...line, line[0]];
  // Two corners far from each other to start with: a closed line has no ends.
  let far = 0;
  pts.forEach(([x, y], i) => { if (Math.hypot(x - pts[0][0], y - pts[0][1]) > Math.hypot(pts[far][0] - pts[0][0], pts[far][1] - pts[0][1])) far = i; });
  keep[0] = 1;
  keep[far] = 1;
  const todo = [[0, far], [far, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [[x0, y0], [x1, y1]] = [pts[a], pts[b]];
    const len = Math.hypot(x1 - x0, y1 - y0);
    let most = off;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const d = len ? Math.abs((x1 - x0) * (y0 - pts[i][1]) - (x0 - pts[i][0]) * (y1 - y0)) / len : Math.hypot(pts[i][0] - x0, pts[i][1] - y0);
      if (d > most) {
        most = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    todo.push([a, at], [at, b]);
  }
  const out = line.filter((_, i) => keep[i]);
  // Where it was begun need not be a corner.
  const [[x0, y0], [x1, y1], [x, y]] = [out.at(-1), out[1], out[0]];
  const len = Math.hypot(x1 - x0, y1 - y0);
  return out.length > 3 && len && Math.abs((x1 - x0) * (y0 - y) - (x0 - x) * (y1 - y0)) / len < off ? out.slice(1) : out;
}

/** Closed lines as an SVG path. */
export const pathOf = (lines) => lines.map((l) => `M${l.map((p) => p.map((v) => Math.round(v * 10) / 10).join(' ')).join('L')}Z`).join('');

/** On something round, where what is seen at `x` (-1 to 1 across) comes from, -1 to 1; `round` 0 (flat) to 1 (nearly half way round). */
export function acrossAt(x, round) {
  const turn = round * 1.45;
  return turn < 0.01 ? x : Math.asin(x * Math.sin(turn)) / turn;
}
/** How far down what is at `x` lies, 0 to 1 of the sag: the middle lowest when it is bent down. */
export const downAt = (x, down) => (down ? 1 - x * x : x * x);
