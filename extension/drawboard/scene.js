/**
 * The drawboard in 3D (D622), what is kept of it and where things stand in
 * it, pure: the page and the agent import it, and the tests.
 *
 * The scene is seen from its front by a camera at the origin looking along
 * -z, x to the right and y up. A board point is a ray from that camera, and
 * how far along it (its depth, the nearest thing at about 1) is all that 3D
 * adds: so from the front, whatever its depth, everything is where it is in
 * Flat.
 */

export const LAMPS_MOST = 8;
export const DETAIL = { high: 720, medium: 480, low: 320 };
export const LISTS = {
  show: { colour: 'Colour', depth: 'Depth', normals: 'Normals', segments: 'Segments' },
  as: { surface: 'Surface', points: 'Points' },
  detail: { high: 'High', medium: 'Medium', low: 'Low' },
  encoding: { auto: 'Auto', rainbow: 'Rainbow', white: 'White is near', black: 'Black is near' },
  curve: { log: 'Logarithmic', linear: 'Linear', inverse: 'Inverse' },
  sky: { far: 'Far backdrop', depth: 'As the depth says', hidden: 'Hidden' },
};
/** Each slider: least, most, and what it starts at. */
export const SLIDERS = {
  point: [1, 12, 2],
  range: [1.1, 30, 2.5],
  fov: [20, 100, 60],
  edge: [0.02, 1, 0.14],
  refine: [0, 1, 0.6],
  smooth: [0, 1, 0.3],
  relight: [0, 1, 0],
  sun: [0, 1, 0],
  angle: [-90, 90, 35],
};
/** Switches, and which start on. */
export const SWITCHES = { only: false, front: true, sway: true, fit: true };

const num = (v, lo, hi, fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const vector = (v, most = 1e4) => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= most) ? v.map(Number) : null);
const LAMP_ID = /^a[1-9]\d{0,5}$/;

/** A scene as kept: what the page sent, each thing checked; what is not there, as it starts. */
export function cleanScene(scene) {
  const s = scene && typeof scene === 'object' ? scene : {};
  const out = {};
  // Detail unset is for the device to choose.
  for (const [key, list] of Object.entries(LISTS)) out[key] = Object.hasOwn(list, s[key] ?? '') ? s[key] : (key === 'detail' ? null : Object.keys(list)[0]);
  for (const [key, [lo, hi, start]] of Object.entries(SLIDERS)) out[key] = num(s[key], lo, hi, start);
  for (const [key, start] of Object.entries(SWITCHES)) out[key] = typeof s[key] === 'boolean' ? s[key] : start;
  const [from, to] = [vector(s.view?.from), vector(s.view?.to)];
  out.view = from && to ? { from, to } : null;
  const seen = new Set();
  out.lamps = (Array.isArray(s.lamps) ? s.lamps : []).filter((l) => {
    if (!l || typeof l !== 'object' || !LAMP_ID.test(l.id ?? '') || seen.has(l.id) || !vector(l.at)) return false;
    seen.add(l.id);
    return true;
  }).slice(0, LAMPS_MOST).map((l) => ({ id: l.id, color: /^#[0-9a-f]{6}$/i.test(l.color ?? '') ? l.color : '#ffb070', power: num(l.power, 0, 3, 1), at: vector(l.at) }));
  return out;
}

/* ---------- the board and the scene ---------- */

/** The camera's half height at depth 1, over half the board's height. */
const slope = (board, fov) => (2 * Math.tan((fov * Math.PI) / 360)) / board.height;

/** Where a board point's ray is at depth 1: `[x, y]`. */
export function rayOf(board, fov, [x, y]) {
  const k = slope(board, fov);
  return [(x - board.width / 2) * k, (board.height / 2 - y) * k];
}

/** The board point in front of a place in the scene. */
export function boardOf(board, fov, [x, y, z]) {
  const k = slope(board, fov);
  return [board.width / 2 + x / -z / k, board.height / 2 - y / -z / k];
}

/** A board point at a depth, in the scene. */
export function placeAt(board, fov, point, depth) {
  const [x, y] = rayOf(board, fov, point);
  return [x * depth, y * depth, -depth];
}

/**
 * Something moved in the scene by `by` from `from`: how that is in Flat,
 * `{ middle, by: { k, dx, dy }, far }`: sized by `k` about the board point
 * `middle` and moved; and `far`, how many times as far off it is. Null when it
 * would be at the camera, or behind it.
 */
export function inFlat(board, fov, from, by) {
  const to = from.map((v, i) => v + by[i]);
  const far = to[2] / from[2];
  if (!(to[2] < -0.05) || !(far > 0)) return null;
  const middle = boardOf(board, fov, from);
  const [x, y] = boardOf(board, fov, to);
  return { middle, by: { k: 1 / far, dx: x - middle[0], dy: y - middle[1] }, far };
}

/**
 * Where the flat layers stand to start with: in front of every picture that
 * has a shape, or behind them all for one under the lowest of those. `list`,
 * bottom first: `[{ id, solid, distance }]`, `distance` one already set.
 * Answers a Map of id to depth.
 */
export function cardDepths(list, { near = 1, far = 2.5 } = {}) {
  const first = list.findIndex((l) => l.solid);
  const out = new Map();
  let front = near * 0.94;
  list.forEach((l, i) => {
    if (l.solid) return;
    if (Number.isFinite(l.distance) && l.distance > 0) out.set(l.id, l.distance);
    else if (first < 0 || i > first) {
      out.set(l.id, front);
      front *= 0.985;
    }
  });
  let back = far * 1.35;
  for (let i = first - 1; i >= 0; i -= 1) {
    if (out.has(list[i].id)) continue;
    out.set(list[i].id, back);
    back *= 1.015;
  }
  return out;
}

/** A picture's own depth, 0 (nearest) to 1, as how far off it is, spread as chosen: its logarithm. */
export function spread(t, range, curve) {
  if (curve === 'linear') return Math.log(1 + (range - 1) * t);
  if (curve === 'inverse') return -Math.log(1 - t * (1 - 1 / range));
  return t * Math.log(range);
}
