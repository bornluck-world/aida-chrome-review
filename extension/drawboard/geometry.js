/**
 * The drawboard's geometry (D440), pure: no DOM, so the tests import it.
 *
 * A layer is a picture of its own size (`w × h` pixels) placed on the board
 * by `x, y` (where its top-left corner lands), `scale` and `rotation`
 * (degrees, about that corner). Its matrix takes a point in the layer's own
 * pixels to the board's; the inverse takes a touch on the board into the
 * layer, which is how a stroke lands on a moved, sized or turned layer.
 */

/** A 2D affine matrix, as the canvas and CSS take it: `[a, b, c, d, e, f]`. */
export function matrixOf(layer) {
  const s = layer.scale ?? 1;
  const r = ((layer.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(r) * s;
  const sin = Math.sin(r) * s;
  return [cos, sin, -sin, cos, layer.x ?? 0, layer.y ?? 0];
}

export function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (!det) return [1, 0, 0, 1, 0, 0];
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply([a, b, c, d, e, f], [x, y]) {
  return [a * x + c * y + e, b * x + d * y + f];
}

export function multiply([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) {
  return [
    a1 * a2 + c1 * b2, b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2, b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1,
  ];
}

export const cssMatrix = (m) => `matrix(${m.map((v) => Number(v.toFixed(6))).join(',')})`;

/** The layer's four corners on the board, clockwise from its top-left. */
export function corners(layer) {
  const m = matrixOf(layer);
  return [[0, 0], [layer.w, 0], [layer.w, layer.h], [0, layer.h]].map((p) => apply(m, p));
}

/** The layer's centre on the board. */
export function centreOf(layer) {
  return apply(matrixOf(layer), [layer.w / 2, layer.h / 2]);
}

/** Whether a board point falls on the layer's own rectangle. */
export function hits(layer, point) {
  const [x, y] = apply(invert(matrixOf(layer)), point);
  return x >= 0 && y >= 0 && x <= layer.w && y <= layer.h;
}

/** A board point in the layer's own pixels. */
export const toLayer = (layer, point) => apply(invert(matrixOf(layer)), point);

/**
 * Where a picture of `w × h` goes to fit inside a board of `W × H`, centred
 * (D439): made smaller if it is larger, never larger. `{ x, y, scale }`.
 */
export function fitCentred(w, h, W, H) {
  const scale = Math.min(1, W / w, H / h);
  return { x: (W - w * scale) / 2, y: (H - h * scale) / 2, scale };
}

/**
 * The layer turned to `scale` and `rotation` about its centre, its centre
 * where it was: what a corner handle or a pinch does.
 */
export function aboutCentre(layer, { scale = layer.scale, rotation = layer.rotation }) {
  const [cx, cy] = centreOf(layer);
  const turned = { ...layer, scale, rotation, x: 0, y: 0 };
  const [ox, oy] = centreOf(turned);
  return { scale, rotation, x: cx - ox, y: cy - oy };
}

/**
 * Where something at `x, y, scale, rotation` comes to when all round a board
 * point is sized by `k`, turned by `turn` degrees, and moved: what a group
 * does to each layer in it (D622).
 */
export function about({ x, y, scale, rotation }, [cx, cy], { k: size = 1, turn = 0, dx = 0, dy = 0 }) {
  const k = Math.max(0.01 / scale, size);
  const r = (turn * Math.PI) / 180;
  const cos = Math.cos(r) * k;
  const sin = Math.sin(r) * k;
  return { x: cx + cos * (x - cx) - sin * (y - cy) + dx, y: cy + sin * (x - cx) + cos * (y - cy) + dy, scale: scale * k, rotation: rotation + turn };
}

/** The four corners of the upright box round some points, clockwise from its top-left; null for none. */
export function boxRound(points) {
  if (!points.length) return null;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** A ratio's height for a width: `16:9` at 1920 is 1080. `Free` keeps none. */
export function ratioHeight(width, ratio) {
  const m = /^(\d+):(\d+)$/.exec(ratio ?? '');
  if (!m) return null;
  return Math.max(1, Math.round((width * Number(m[2])) / Number(m[1])));
}

export function ratioWidth(height, ratio) {
  const m = /^(\d+):(\d+)$/.exec(ratio ?? '');
  if (!m) return null;
  return Math.max(1, Math.round((height * Number(m[1])) / Number(m[2])));
}

/**
 * The rectangle a set of points covers, widened by `pad` and kept inside
 * `0..W, 0..H`, in whole pixels: `{ x, y, w, h }`, or null when empty.
 */
export function boundsOf(points, pad, W, H) {
  if (!points.length) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const x = Math.max(0, Math.floor(x0 - pad));
  const y = Math.max(0, Math.floor(y0 - pad));
  const right = Math.min(W, Math.ceil(x1 + pad));
  const bottom = Math.min(H, Math.ceil(y1 + pad));
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

/**
 * What two fingers did between two moments: how far their middle moved, how
 * much farther apart they are, how much they turned (degrees).
 */
export function twoFingers([a0, b0], [a1, b1]) {
  const mid0 = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2];
  const mid1 = [(a1[0] + b1[0]) / 2, (a1[1] + b1[1]) / 2];
  const d0 = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1;
  const d1 = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]) || 1;
  const t0 = Math.atan2(b0[1] - a0[1], b0[0] - a0[0]);
  const t1 = Math.atan2(b1[1] - a1[1], b1[0] - a1[0]);
  let turn = ((t1 - t0) * 180) / Math.PI;
  if (turn > 180) turn -= 360;
  if (turn < -180) turn += 360;
  return { mid0, mid1, scale: d1 / d0, turn };
}

/**
 * The view after zooming by `factor` about a screen point, that point staying
 * under the finger. `view` is `{ zoom, x, y }`: screen = view + zoom × board.
 */
export function zoomAbout(view, factor, [sx, sy], { min = 0.02, max = 64 } = {}) {
  const zoom = Math.min(max, Math.max(min, view.zoom * factor));
  const k = zoom / view.zoom;
  return { zoom, x: sx - (sx - view.x) * k, y: sy - (sy - view.y) * k };
}

/** The view that shows the whole board inside `w × h`, with a margin. */
export function fitView(W, H, w, h, margin = 24) {
  const zoom = Math.max(0.02, Math.min((w - margin * 2) / W, (h - margin * 2) / H));
  return { zoom, x: (w - W * zoom) / 2, y: (h - H * zoom) / 2 };
}

export const toBoard = (view, [sx, sy]) => [(sx - view.x) / view.zoom, (sy - view.y) / view.zoom];
export const toScreen = (view, [bx, by]) => [view.x + bx * view.zoom, view.y + by * view.zoom];
