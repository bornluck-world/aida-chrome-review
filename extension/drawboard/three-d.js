import { fillBehind, findObjects } from './cut.js';
import * as D from './depth.js';
import * as G from './geometry.js';
import { fill, icon } from './look.js';
import { money } from './making.js';
import { SAMPLES, sampleUrl } from './samples.js';
import * as S from './scene.js';
import { pixelsIn, pixelsOf, upToDate } from './split.js';
import { inkOf } from './svgin.js';
import * as T from './tree.js';

/**
 * The drawboard in 3D (D622): the whole board as a scene, and the tab it is
 * set from. A picture with a depth map is a surface; an object cut out of it
 * reads its shape from that picture's maps; anything else stands as a flat
 * card. `view3d.js` draws it, `depth.js` works the shapes out.
 */

/** Each map's slot. */
export const MAPS = [
  ['depth', 'Depth'], ['normals', 'Normals'], ['segments', 'Segments'], ['background', 'Background'], ['background-depth', 'Background depth'],
];
const NAME = Object.fromEntries(MAPS);
const PARTS = ['samples', 'maps', 'view', 'geometry', 'light'];
/** Two shapes this close are the same. */
const SHAPE = 0.03;
/** What a new lamp's colour is, in turn. */
const LAMP_COLOURS = ['#ffb070', '#70a8ff', '#ff70b0', '#90ffb0', '#ffffff', '#c090ff', '#fff070', '#70ffff'];

export function createThreeD(board) {
  const { state, el, api, note, making, history, changed, choose, setTab, saved, layerById, drawLayers, makeCanvas, placeBitmap, renderList, setEach, asOne, moveLayer, newLayer, addLayers, renderOptions, button, orb, barMain, finishLight, onView: viewChanged, $: el$ } = board;
  let on = false;
  let view = null;
  let opening = false;
  let drawers = { drawers: [], prices: {} };
  /** Boards whose pictures have been asked about, this visit. */
  const asked = new Set();
  const opened = new Set(saved.get('three.open', ['maps', 'view', 'geometry', 'light']));

  const host = el$('solid');
  const pane = el$('threePane');

  /* ---------- the maps ---------- */

  /** A map's picture, once it is read: an ImageBitmap; null when there is none; undefined while it is coming. */
  const bitmaps = new Map();
  function bitmapOf(layer, map) {
    const meta = layer.maps?.[map];
    if (!meta) return null;
    const key = `${state.id} ${layer.id} ${map} ${meta.at}`;
    if (!bitmaps.has(key)) {
      const it = { key };
      bitmaps.set(key, it);
      api.map(state.id, layer.id, map).then((blob) => createImageBitmap(blob)).then((bitmap) => { it.bitmap = bitmap; }, () => { it.bitmap = null; })
        .then(() => {
          soon();
          renderSoon();
        });
    }
    return bitmaps.get(key).bitmap;
  }
  const keyOf = (layer, map) => `${layer.id} ${map} ${layer.maps?.[map]?.at}`;

  /** The picture whose maps give a layer its shape: itself, or the one it was cut out of. Null for none. */
  function rootOf(layer) {
    if (layer.kind !== 'image') return null;
    const root = layer.cut ? layerById(layer.cut.of) : layer;
    return root?.maps?.depth ? root : (layer.maps?.depth ? layer : null);
  }

  /** How many times a layer's pixels have been changed since it was opened. */
  const versions = new Map();
  const touched = (layer) => {
    versions.set(layer.id, (versions.get(layer.id) ?? 0) + 1);
    soon();
    if (on) renderSoon();
  };
  const version = (layer) => `${layer.id} ${versions.get(layer.id) ?? 0} ${layer.w} ${layer.h}`;

  const coarse = window.matchMedia('(pointer: coarse)');
  const detail = () => state.scene.detail ?? (coarse.matches ? 'medium' : 'high');

  /** Pixels of something drawable over a grid, each taken from one place in it, so a map's colours are not mixed. */
  function over(source, w, h, matrix = null) {
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    if (matrix) ctx.setTransform(...matrix);
    if (matrix) ctx.drawImage(source, 0, 0);
    else ctx.drawImage(source, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }

  /* ---------- a picture's shape ---------- */

  const fields = new Map();

  /** What a picture's maps say of its shape, over a grid; the one worked out before while nothing it is made of has changed. Null while a map is coming. */
  function fieldsOf(root) {
    const s = state.scene;
    const got = Object.fromEntries(MAPS.map(([m]) => [m, bitmapOf(root, m)]));
    if (Object.values(got).some((v) => v === undefined)) return fields.get(root.id) ?? null;
    if (!got.depth) return null;
    const step = state.width / S.DETAIL[detail()];
    const w = Math.max(8, Math.min(1400, Math.round((root.w * root.scale) / step) + 1));
    const h = Math.max(8, Math.min(1400, Math.round((root.h * root.scale) / step) + 1));
    const key = JSON.stringify([w, h, root.x, root.y, root.scale, root.rotation, root.w, root.h, state.width, state.height, MAPS.map(([m]) => root.maps[m]?.at),
      s.encoding, s.fit, s.fit ? 0 : s.range, s.curve, s.fov, s.edge, s.refine, s.smooth, s.sky]);
    const had = fields.get(root.id);
    if (had?.key === key) return had;
    const t0 = performance.now();

    const depth = D.readDepth(over(got.depth, w, h), s.encoding);
    const t = D.between(depth);
    const normals = got.normals ? D.readNormals(over(got.normals, w, h), root.rotation) : null;
    // Each place of the grid on the board, and the way the camera looks at it.
    const m = G.matrixOf(root);
    const ray = (x, y) => S.rayOf(state, s.fov, G.apply(m, [(x * root.w) / (w - 1), (y * root.h) / (h - 1)]));
    const from = ray(0, 0);
    const [right, down] = [ray(1, 0), ray(0, 1)];
    const rays = { from, across: [right[0] - from[0], right[1] - from[1]], down: [down[0] - from[0], down[1] - from[1]] };
    const fit = normals ? D.fitRange(t, normals, rays, w, h, { curve: s.curve, sky: depth.sky }) : null;
    const range = s.fit && fit ? fit.range : s.range;
    let labels = null;
    let objects = [];
    if (got.segments) {
      const found = findObjects(over(got.segments, w, h));
      objects = found.objects;
      const own = new Set(objects.map((o) => o.n));
      labels = found.labels.map((n) => (own.has(n) ? n : 0));
    }
    let L = t.map((v) => S.spread(v, range, s.curve));
    const match = normals ? D.agreement(L, normals, rays, w, h, D.edges(t, w, h, depth.sky)) : null;
    if (normals) L = D.refined(L, normals, rays, w, h, { by: s.refine, cut: s.edge, sky: depth.sky, sure: depth.sure, labels });
    L = D.smoothed(L, w, h, { by: s.smooth, cut: s.edge, labels });
    if (s.sky === 'far') for (let i = 0; i < L.length; i += 1) if (depth.sky[i]) L[i] = Math.log(range) + 0.16;

    // The objects, put on the ground they stand on.
    const bare = L;
    if (labels) {
      L = Float32Array.from(L);
      // Its depth up to its edge, where what is behind it runs in.
      for (const o of objects.slice(0, 12)) {
        const inside = labels.map((n) => (n === o.n ? 1 : 0));
        const own = D.within(L, inside, w, h);
        for (let i = 0; i < L.length; i += 1) if (inside[i]) L[i] = own[i];
      }
      const lift = normals ? D.grounded(L, labels, normals, w, h) : null;
      if (lift) for (let i = 0; i < L.length; i += 1) if (labels[i]) L[i] += lift.get(labels[i]);
    }
    let back = null;
    if (got['background-depth']) {
      const b = D.readDepth(over(got['background-depth'], w, h), s.encoding);
      back = D.between(b).map((v) => S.spread(v, range, s.curve));
    }
    let far = 0;
    for (const v of L) if (v > far) far = v;
    const out = {
      key, w, h, rays, L, bare, back, labels, objects, normals, sky: depth.sky, kind: depth.kind, range, match, fitted: Boolean(s.fit && fit), far: Math.exp(far),
      ms: performance.now() - t0, got,
    };
    fields.set(root.id, out);
    return out;
  }

  /** Where the objects were, in the picture a Background layer was made from: a 1 where the two differ, over the grid. */
  function regionOf(root, layer, f) {
    const key = `${version(root)} ${version(layer)} ${f.w} ${f.h}`;
    if (f.region?.key === key) return f.region;
    const a = over(root.canvas, f.w, f.h).data;
    const b = over(layer.canvas, f.w, f.h, [f.w / root.w, 0, 0, f.h / root.h, (layer.cut.x * f.w) / root.w, (layer.cut.y * f.h) / root.h].map((v, i) => (i < 4 ? v * layer.cut.k : v))).data;
    let region = new Uint8Array(f.w * f.h);
    let n = 0;
    for (let i = 0; i < region.length; i += 1) {
      if (Math.abs(a[i * 4] - b[i * 4]) + Math.abs(a[i * 4 + 1] - b[i * 4 + 1]) + Math.abs(a[i * 4 + 2] - b[i * 4 + 2]) > 60) {
        region[i] = 1;
        n += 1;
      }
    }
    // All of an object most of which is gone.
    if (f.labels) {
      const all = new Map();
      const gone = new Map();
      for (let i = 0; i < region.length; i += 1) {
        const o = f.labels[i];
        if (!o) continue;
        all.set(o, (all.get(o) ?? 0) + 1);
        if (region[i]) gone.set(o, (gone.get(o) ?? 0) + 1);
      }
      for (let i = 0; i < region.length; i += 1) if (f.labels[i] && (gone.get(f.labels[i]) ?? 0) > all.get(f.labels[i]) * 0.4) region[i] = 1;
    }
    // A Background drawn again differs all over: nothing to go by.
    region = n > region.length * 0.7 ? new Uint8Array(region.length) : D.grown(region, f.w, f.h, 2);
    const L = D.keptBehind(D.behindOf(f.bare, region, f.back, f.w, f.h), f.L, region, f.w, f.h);
    f.region = { key, region, L };
    return f.region;
  }

  /** The same for a whole picture: behind every object in it. */
  function behindAll(f) {
    if (!f.labels) return null;
    if (!f.all) {
      const region = D.grown(Uint8Array.from(f.labels, (n) => (n ? 1 : 0)), f.w, f.h, 2);
      f.all = { region, L: D.keptBehind(D.behindOf(f.bare, region, f.back, f.w, f.h), f.L, region, f.w, f.h) };
    }
    return f.all;
  }

  /** The whole picture with every object in it gone, as it looks when split: their shadows too. Null with no Background. */
  function emptied(layer, f) {
    const behind = f.got.background;
    if (!behind || !f.objects.length) return null;
    const key = `${version(layer)} ${keyOf(layer, 'background')} ${f.key}`;
    if (f.empty?.key === key) return f.empty;
    const picture = pixelsIn(layer.canvas);
    const full = makeCanvas(picture.width, picture.height);
    const ctx = full.getContext('2d');
    ctx.drawImage(behind, 0, 0, full.width, full.height);
    const at = (source) => {
      const c = makeCanvas(f.w, f.h);
      c.getContext('2d').drawImage(source, 0, 0, f.w, f.h);
      return pixelsIn(c);
    };
    const out = fillBehind(picture, pixelsIn(full), { width: f.w, height: f.h, labels: f.labels }, f.objects.map((o) => o.n), { picture: at(layer.canvas), behind: at(behind) });
    ctx.putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
    f.empty = { key, source: full };
    return f.empty;
  }

  /** The arrays a surface is drawn from: `made` from D.surface, over the grid of `f`; `place` takes a share of the picture to a share of the layer's own. */
  function arrays(f, made, { place = null, own = null } = {}) {
    const n = made.at.length;
    const position = new Float32Array(n * 3);
    const normal = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const at = new Float32Array(n * 2);
    const bare = new Float32Array(n);
    const { from, across, down } = f.rays;
    for (let v = 0; v < n; v += 1) {
      const i = made.at[v];
      const x = i % f.w;
      const y = (i - x) / f.w;
      const d = Math.exp(made.depth[v]);
      position[v * 3] = (from[0] + across[0] * x + down[0] * y) * d;
      position[v * 3 + 1] = (from[1] + across[1] * x + down[1] * y) * d;
      position[v * 3 + 2] = -d;
      const px = x / (f.w - 1);
      const py = y / (f.h - 1);
      at[v * 2] = px;
      at[v * 2 + 1] = py;
      const [a, b] = place ? place(px, py) : [px, py];
      uv[v * 2] = a;
      uv[v * 2 + 1] = b;
      bare[v] = own === true || own?.[i] ? 1 : 0;
    }
    const { index } = made;
    for (let k = 0; k < index.length; k += 3) {
      const [a, b, c] = [index[k] * 3, index[k + 1] * 3, index[k + 2] * 3];
      const [ux, uy, uz] = [position[b] - position[a], position[b + 1] - position[a + 1], position[b + 2] - position[a + 2]];
      const [vx, vy, vz] = [position[c] - position[a], position[c + 1] - position[a + 1], position[c + 2] - position[a + 2]];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      for (const p of [a, b, c]) {
        normal[p] += nx;
        normal[p + 1] += ny;
        normal[p + 2] += nz;
      }
    }
    for (let v = 0; v < n; v += 1) if (!normal[v * 3] && !normal[v * 3 + 1] && !normal[v * 3 + 2]) normal[v * 3 + 2] = 1;
    return { position, normal, uv, place: at, own: bare, index };
  }

  /** The middle one of a surface's depths, where `inside` is. */
  function middleDepth(L, inside) {
    const some = [];
    const step = Math.max(1, Math.floor(L.length / 20_000));
    for (let i = 0; i < L.length; i += step) if (!inside || inside[i]) some.push(L[i]);
    if (!some.length) for (let i = 0; i < L.length; i += 1) if (inside[i]) some.push(L[i]);
    if (!some.length) return 1;
    return Math.exp(some.sort((a, b) => a - b)[some.length >> 1]);
  }

  /* ---------- the scene ---------- */

  /** Where each layer in the scene stands: `{ point, depth }`, its middle on the board and how far off that is. */
  const stands = new Map();
  let said = null;

  /** Two 2D placings, as how one is moved, sized and turned into the other. */
  function change(from, to) {
    const [a, b, c, d, e, f] = G.multiply(to, G.invert(from));
    const k = Math.hypot(a, b);
    return { matrix: [a, b, c, d, e, f], k, turn: Math.atan2(b, a), still: Math.abs(a - 1) < 1e-4 && Math.abs(b) < 1e-4 && Math.abs(e) < 0.02 && Math.abs(f) < 0.02 };
  }

  const scaled = (k) => [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];
  /** A thing at `c0` in the scene put at `c1`, sized by `k` and turned (clockwise) by `turn` about the line of sight. */
  function carried(c0, c1, k, turn) {
    const c = Math.cos(turn) * k;
    const s = Math.sin(turn) * k;
    const [x, y, z] = c0;
    return [c, -s, 0, 0, s, c, 0, 0, 0, 0, k, 0, c1[0] - (c * x + s * y), c1[1] - (-s * x + c * y), c1[2] - k * z, 1];
  }

  /** Which of a picture's maps is shown instead of its colours. */
  function otherOf(root, f) {
    const map = { depth: 'depth', normals: 'normals', segments: 'segments' }[state.scene.show];
    return map && f.got[map] ? { key: `${keyOf(root, map)} ${f.got[map].width}`, source: f.got[map] } : null;
  }
  const facesOf = (root, f) => (f.got.normals ? { key: `${keyOf(root, 'normals')}`, source: f.got.normals } : null);

  /** A picture with maps of its own, whole. */
  function wholePart(layer, f, opacity) {
    const s = state.scene;
    const far = layer.distance > 0 ? layer.distance : 1;
    const without = s.sky === 'hidden' ? f.sky : null;
    const all = behindAll(f);
    // Only the objects; or all but them, what is behind them in their place.
    const only = f.labels && s.only && s.front;
    const bare = f.labels && !s.front;
    const empty = bare || (all && !only) ? emptied(layer, f) : null;
    const keep = only ? Uint8Array.from(f.labels, (n) => (n ? 1 : 0)) : (bare && !empty ? Uint8Array.from(all.region, (v) => (v ? 0 : 1)) : null);
    const depth = middleDepth(f.L, null);
    const common = { faces: facesOf(layer, f), other: otherOf(layer, f), turn: layer.rotation, opacity, matrix: scaled(far) };
    stands.set(layer.id, { point: G.centreOf(layer), depth: depth * far });
    const out = [{
      id: layer.id, layer, depth: depth * far, ...common,
      shape: {
        key: `whole ${f.key} ${only} ${bare} ${Boolean(empty)}`,
        make: () => arrays(f, D.surface(bare ? all.L : f.L, f.w, f.h, { cut: s.edge, keep, without }), { own: bare ? all.region : null }),
      },
      picture: bare && empty ? empty : { key: version(layer), source: layer.canvas },
    }];
    if (empty && !bare) {
      out.push({
        id: `${layer.id} behind`, layer, depth: depth * far * 1.5, ...common,
        shape: { key: `behind ${f.key}`, make: () => arrays(f, D.surface(all.L.map((v) => v + 0.003), f.w, f.h, { cut: s.edge, keep: all.region, without }), { own: true }) },
        picture: empty,
        other: null,
      });
    }
    return out;
  }

  /** An object cut out of a picture, or what is behind those: on its part of that picture's shape. */
  function piecePart(layer, root, f, opacity) {
    const s = state.scene;
    const { cut } = layer;
    if (s.only && cut.back && s.front) return [];
    if (!s.front && !cut.back) return [];
    const [gx, gy] = [f.w / root.w, f.h / root.h];
    const at = [gx * cut.k, 0, 0, gy * cut.k, gx * cut.x, gy * cut.y];
    const key = `${version(layer)} ${f.w} ${f.h} ${cut.x} ${cut.y} ${cut.k}`;
    f.pieces ??= new Map();
    let p = f.pieces.get(layer.id);
    if (p?.key !== key) {
      const alpha = over(layer.canvas, f.w, f.h, at).data;
      const inside = new Uint8Array(f.w * f.h);
      const any = new Uint8Array(f.w * f.h);
      for (let i = 0; i < inside.length; i += 1) {
        inside[i] = alpha[i * 4 + 3] > 127 ? 1 : 0;
        any[i] = alpha[i * 4 + 3] > 4 ? 1 : 0;
      }
      p = { key, inside, any: D.grown(any, f.w, f.h, 1) };
      f.pieces.set(layer.id, p);
    }
    const back = cut.back ? regionOf(root, layer, f) : null;
    p.L ??= back ? null : D.within(f.L, p.inside, f.w, f.h);
    const L = back ? back.L : p.L;
    p.depth ??= middleDepth(L, p.inside);
    const far0 = root.distance > 0 ? root.distance : 1;
    const far = layer.distance > 0 ? layer.distance : 1;
    // Where it would be had it not been moved, and what has been done to it since.
    const expected = G.multiply(G.matrixOf(root), [cut.k, 0, 0, cut.k, cut.x, cut.y]);
    const by = change(expected, G.matrixOf(layer));
    const was = G.apply(expected, [layer.w / 2, layer.h / 2]);
    const now = G.apply(by.matrix, was);
    const d0 = p.depth * far0;
    let matrix = scaled(far0);
    if (!by.still || far !== 1) {
      const c0 = S.placeAt(state, s.fov, was, p.depth);
      matrix = carried(c0, S.placeAt(state, s.fov, now, d0 * far), by.k * far * far0, by.turn);
    }
    stands.set(layer.id, { point: now, depth: d0 * far });
    const place = (x, y) => [(x * root.w - cut.x) / cut.k / layer.w, (y * root.h - cut.y) / cut.k / layer.h];
    return [{
      id: layer.id, layer, root, depth: d0 * far * (cut.back ? 2 : 1), opacity, matrix, turn: layer.rotation,
      faces: facesOf(root, f), other: otherOf(root, f),
      shape: {
        key: `piece ${f.key} ${key} ${back?.key ?? ''}`,
        make: () => arrays(f, D.surface(L, f.w, f.h, { cut: s.edge, keep: p.any, without: cut.back && s.sky === 'hidden' ? f.sky : null }), { place, own: back?.region ?? null }),
      },
      picture: { key: version(layer), source: layer.canvas },
    }];
  }

  /** A layer as a picture of the box round it on the board, kept while it looks the same. */
  const cards = new Map();
  function cardOf(layer) {
    const { tick, visible, opacity, name, parent, distance, maps, edits, canvas, node, image, ...rest } = layer;
    const key = JSON.stringify([version(layer), rest]);
    const had = cards.get(layer.id);
    if (had?.key === key) return had;
    const [[x0, y0], , [x1, y1]] = G.boxRound(G.corners(layer));
    const k = Math.min(2, 2048 / Math.max(1, x1 - x0, y1 - y0));
    const c = makeCanvas(Math.max(1, (x1 - x0) * k), Math.max(1, (y1 - y0) * k));
    drawLayers(c.getContext('2d'), [{ ...layer, opacity: 1 }], [k, 0, 0, k, -x0 * k, -y0 * k]);
    const card = { key, canvas: c, box: [x0, y0, x1, y1] };
    cards.set(layer.id, card);
    return card;
  }

  function cardPart(layer, depth, opacity) {
    const card = cardOf(layer);
    const [x0, y0, x1, y1] = card.box;
    stands.set(layer.id, { point: [(x0 + x1) / 2, (y0 + y1) / 2], depth });
    return [{
      id: layer.id, layer, depth, opacity,
      shape: {
        key: `card ${card.box} ${depth} ${state.scene.fov} ${state.width} ${state.height}`,
        make: () => ({
          position: Float32Array.from([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap((p) => S.placeAt(state, state.scene.fov, p, depth))),
          normal: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          uv: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
          place: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
          own: Float32Array.from([1, 1, 1, 1]),
          index: Uint32Array.from([0, 3, 2, 0, 2, 1]),
        }),
      },
      picture: { key: card.key, source: card.canvas },
    }];
  }

  /** Every layer that stands in the scene, bottom first. */
  const standing = () => state.layers.filter((l) => T.hasPixels(l) && l.kind !== 'mask' && T.isShown(state.layers, l) && l.w > 0 && l.h > 0);

  /** The parts the scene is made of now; null while something in it is still coming. */
  function partsNow() {
    stands.clear();
    const list = standing().map((layer) => {
      const root = rootOf(layer);
      const f = root && fieldsOf(root);
      return { layer, root, f, id: layer.id, solid: Boolean(f), distance: layer.distance };
    });
    const solid = list.filter((l) => l.solid);
    const far = Math.max(1.6, ...solid.map((l) => l.f.far));
    const depths = S.cardDepths(list, { near: 1, far });
    const parts = list.flatMap(({ layer, root, f }) => {
      const opacity = T.pathOf(state.layers, layer).reduce((k, l) => k * (l.opacity ?? 1), 1);
      if (!f) return cardPart(layer, depths.get(layer.id), opacity);
      return layer.cut && root !== layer ? piecePart(layer, root, f, opacity) : wholePart(layer, f, opacity);
    });
    // The farthest drawn first; those as far, as they lie.
    parts.map((p, i) => [p, i]).sort((a, b) => b[0].depth - a[0].depth || a[1] - b[1]).forEach(([p], i) => { p.order = i; });
    const middles = [...stands.values()].map((v) => v.depth).sort((a, b) => a - b);
    return { parts, solid: [...new Set(solid.map((l) => l.f))], middle: middles[middles.length >> 1] ?? 1.8, far };
  }

  function update() {
    if (!on) return;
    const t0 = performance.now();
    const { parts, solid, middle, far } = partsNow();
    current = parts;
    for (const id of view.ids()) if (!parts.some((p) => p.id === id)) view.drop(id);
    for (const p of parts) view.put(p.id, p);
    view.setFrame({ aspect: state.width / state.height, fov: state.scene.fov, middle, far });
    view.setLook(state.scene);
    // Left where it was put; until it is, in front, turning about the middle of what there is now.
    if (!placed || (!state.scene.view && Math.abs(placed - middle) > 0.01)) view.look(state.scene.view);
    placed = middle;
    grip();
    const ms = performance.now() - t0;
    const f = solid.sort((a, b) => b.w * b.h - a.w * a.h)[0] ?? null;
    if (!said || ms > 12 || f !== said.f) said = { f, ms, ...view.size() };
    else Object.assign(said, view.size());
    renderSaid();
  }

  let current = [];
  let placed = 0;
  let waiting = 0;
  /** The scene made again, a moment from now. */
  function soon() {
    if (!on || waiting) return;
    waiting = requestAnimationFrame(() => {
      waiting = 0;
      update();
    });
  }

  /* ---------- opening and closing ---------- */

  const app = el$('app');

  async function open() {
    if (on || opening || !state.loaded) return;
    opening = true;
    try {
      const { createView } = await import('./view3d.js');
      host.hidden = false;
      view = createView(host, { onTap, onView, onHandle, onSlow });
    } catch (err) {
      console.error(err);
      host.hidden = true;
      note('This browser cannot show 3D (WebGL2).', 6000);
      return;
    } finally {
      opening = false;
    }
    on = true;
    placed = 0;
    picked = null;
    lamp = null;
    pulled = null;
    app.classList.add('three');
    buttons();
    setTab('three');
    render();
    update();
    drawers = await making.drawers();
    render();
    ask();
  }

  function close() {
    if (!on) return;
    on = false;
    cancelAnimationFrame(waiting);
    waiting = 0;
    view.close();
    view = null;
    bar.hidden = true;
    host.hidden = true;
    app.classList.remove('three');
    buttons();
    renderOptions();
    if (pane.classList.contains('active')) setTab('layering');
    cards.clear();
    fields.clear();
  }

  const toggle = () => (on ? close() : open());
  function buttons() {
    el$('viewFlat').classList.toggle('on', !on);
    el$('viewThree').classList.toggle('on', on);
    // Fit, as it is in this view (D635).
    const fitButton = el$('zoomReset');
    if (fitButton) fitButton.title = on ? 'Camera back in front of the board (0); lights and objects stay' : 'Fit the board to the screen (0)';
    for (const b of document.querySelectorAll('.rail .tool[data-tool], #colourChip')) b.disabled = on;
    // Create shows what fits the view (D630).
    viewChanged?.();
  }

  /* ---------- asking before maps are made ---------- */

  /** The pictures that could have a shape and do not. */
  const flat = () => state.layers.filter((l) => l.kind === 'image' && !l.cut && !l.maps?.depth && T.isShown(state.layers, l));
  const QUICK = ['depth', 'normals'];

  function ask() {
    const list = flat();
    if (!on || !list.length || asked.has(state.id) || making.busy(list.map((l) => l.id))) return;
    asked.add(state.id);
    askFor(list, 'These pictures have no maps yet', 'Open without maps');
  }
  /** The same of one layer, whether or not it is in 3D. */
  async function askMaps(layer) {
    drawers = await making.drawers();
    askFor([layer], `Make maps of "${layer.name}"`, 'Cancel');
  }

  function askFor(list, title, no) {
    const chosen = new Set(list.slice(0, 6));
    let way = 'quick';
    const by = making.drawnBy(() => say());
    const quick = el('div', { className: 'note' });
    const full = el('div', { className: 'note' });
    let box = null;
    const words = (n) => `${chosen.size} picture${chosen.size === 1 ? '' : 's'} × ${n} requests · about ${money(chosen.size * n * by.price.map)}`;
    function say() {
      quick.textContent = words(QUICK.length);
      full.textContent = words(MAPS.length);
      const go = box?.button('go');
      if (!go) return;
      go.textContent = `Make maps · about ${money(chosen.size * (way === 'quick' ? QUICK : MAPS).length * by.price.map)}`;
      go.disabled = Boolean(by.none) || !chosen.size;
    }
    box = making.dialog(title, [
      el('div', { className: 'ask-list' }, list.map((l) => {
        const tick = el('input', { type: 'checkbox', checked: chosen.has(l) });
        tick.addEventListener('change', () => {
          if (tick.checked) chosen.add(l);
          else chosen.delete(l);
          say();
        });
        return el('label', { className: 'ask-item' }, [tick, el('span', { textContent: l.name }), el('span', { className: 'note', textContent: `${l.w} × ${l.h}` })]);
      })),
      making.choices('maps-way', [
        { key: 'quick', label: 'Quick: depth and normals', words: ['Enough for 3D and light. Holes show behind objects.', quick] },
        { key: 'full', label: 'Full: all five maps', words: ['Holes filled, and ready to split.', full] },
      ], way, (k) => { way = k; say(); }),
      ...by.parts,
    ], [
      { label: no },
      { label: 'Make maps', name: 'go', main: true, act: () => { for (const l of chosen) make(l, way === 'quick' ? QUICK : MAPS.map(([m]) => m), by.from); } },
    ]);
    say();
  }

  /** Ask for some of a picture's maps. The board is told of each as it comes. */
  async function make(layer, list, from) {
    if (making.busy([layer.id])) {
      note(`Maps of "${layer.name}" are being made already.`);
      return;
    }
    const going = making.run({ kind: 'maps', layer: layer.id, maps: list, ...from }, `Making ${list.length === 1 ? `the ${NAME[list[0]].toLowerCase()}` : `${list.length} maps`} of "${layer.name}"…`);
    renderSoon();
    await going;
    soon();
    renderSoon();
  }

  /* ---------- changing the scene ---------- */

  /** Drawn at once, with nothing worked out again. */
  const LOOK = new Set(['as', 'point', 'sway', 'relight', 'sun', 'angle', 'shade', 'soft', 'lamps']);

  function apply(props) {
    Object.assign(state.scene, props);
    if (!on) return;
    if (Object.keys(props).every((k) => LOOK.has(k))) view.setLook(state.scene);
    else soon();
    if (props.lamps) grip();
  }
  /** A change to the scene as one step; `was`, what it was before, when it has been shown already. */
  function set(props, label = 'Change 3D', was = null) {
    const before = was ?? Object.fromEntries(Object.keys(props).map((k) => [k, structuredClone(state.scene[k])]));
    const after = structuredClone(props);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const put = (v) => {
      apply(structuredClone(v));
      changed();
      renderSoon();
    };
    apply(props);
    changed();
    history.push({ label, undo: () => put(before), redo: () => put(after) });
  }

  function onView(at) {
    state.scene.view = at;
    changed();
  }
  function resetView() {
    if (!on) return;
    state.scene.view = null;
    view.look(null);
    changed();
  }

  function onSlow() {
    const now = detail();
    const next = { high: 'medium', medium: 'low' }[now];
    if (!next || slowed) return;
    slowed = next === 'low';
    state.scene.detail = next;
    note(`3D is slow here: Detail is now ${S.LISTS.detail[next]}.`, 5000);
    changed();
    soon();
    renderSoon();
  }
  let slowed = false;

  /** A tap in the scene. */
  function onTap(hits, lampThere) {
    if (lampThere) {
      chooseLamp(lampThere);
      return;
    }
    const hit = hits.map((h) => ({ ...h, layer: layerById(h.id.split(' ')[0]) })).find((h) => h.layer && solidAt(h));
    const chosen = layerById(state.chosen);
    const next = hit ? T.tapped(state.layers, hit.layer, chosen && chosen.kind !== 'placement' ? chosen : null) : null;
    choose(next?.id ?? null);
  }
  /** Whether what was hit is drawn there, or seen through. */
  function solidAt({ id, layer, uv }) {
    const source = cards.has(layer.id) && !fieldsFor(layer) ? cards.get(layer.id).canvas : (id === layer.id ? layer.canvas : null);
    if (!source) return true;
    const [x, y] = [Math.floor(uv[0] * source.width), Math.floor(uv[1] * source.height)];
    if (x < 0 || y < 0 || x >= source.width || y >= source.height) return false;
    return source.getContext('2d').getImageData(x, y, 1, 1).data[3] > 40;
  }
  const fieldsFor = (layer) => {
    const root = rootOf(layer);
    return root ? fields.get(root.id) : null;
  };

  /* ---------- lamps and objects moved ---------- */

  /** The layer chosen since 3D was opened, and the lamp: one of them has the handles. */
  let picked = null;
  let lamp = null;
  /** What is being moved by its handles. */
  let pulled = null;

  const lampOf = (id) => state.scene.lamps.find((l) => l.id === id) ?? null;
  function chooseLamp(id) {
    lamp = id;
    picked = null;
    grip();
    renderSoon();
  }
  /** The board's chosen layer is another, or chosen again. */
  function chose() {
    if (!on) return;
    picked = state.chosen;
    lamp = null;
    grip();
    renderSoon();
  }

  /** A layer, or a group as one, in the scene: its leaves there, its middle, and how far off that is. Null when it is not there. */
  function standOf(layer) {
    if (!layer || layer.kind === 'placement') return null;
    const there = T.leavesOf(state.layers, layer).map((l) => stands.get(l.id)).filter(Boolean);
    if (!there.length) return null;
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    const depth = mean(there.map((s) => s.depth));
    const point = [0, 1].map((i) => mean(there.map((s) => s.point[i])));
    return { point, depth, at: S.placeAt(state, state.scene.fov, point, depth) };
  }

  /** The lamps and the handles where they should be, and the bar of what is chosen. */
  function grip() {
    if (!on) return;
    if (lamp && !lampOf(lamp)) lamp = null;
    view.setLamps(state.scene.lamps, lamp);
    if (pulled) return;
    const layer = picked ? layerById(picked) : null;
    const stand = lamp ? null : standOf(layer);
    // A hidden lamp may be chosen, to change or take away, but has no handles (D640).
    view.setHandle(lamp ? (lampOf(lamp).shown === false ? null : lampOf(lamp).at) : stand?.at ?? null, { lamp: Boolean(lamp) });
    renderBar(stand ? layer : null, stand);
  }

  /** The parts of some layers shown where a move of `by`, from `depth`, will have them; or put back. */
  function pushParts(ids, by = null, depth = 1) {
    for (const p of current) {
      if (!ids.has(p.layer.id)) continue;
      // A piece keeps its shape; a picture, or anything flat, is moved as its board points are.
      const own = p.root && !ids.has(p.root.id) ? stands.get(p.layer.id).depth / depth : 0;
      view.push(p.id, by && (own ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, by[0] * own, by[1] * own, by[2] * own, 1] : S.pushOf(by, depth)));
    }
  }

  function onHandle(what, at) {
    if (what === 'start') {
      const layer = lamp ? null : layerById(picked);
      const stand = standOf(layer);
      if (lamp) pulled = { lamp, was: { lamps: structuredClone(state.scene.lamps) } };
      else if (stand) pulled = { layer, stand, ids: new Set(T.leavesOf(state.layers, layer).map((l) => l.id)) };
      return;
    }
    if (!pulled) return;
    const it = pulled;
    if (what === 'move') {
      it.moved = true;
      if (it.lamp) apply({ lamps: lampsWith(it.lamp, { at }) });
      else {
        // Held at the last place that is fine (D637): Flat gets what 3D shows.
        const by = at.map((v, i) => v - it.stand.at[i]);
        const why = S.refusal(state, S.inFlat(state, state.scene.fov, it.stand.at, by));
        if (why) {
          if (!it.warned) note(`${why} It stops where it was fine.`);
          it.warned = true;
          return;
        }
        it.by = by;
        pushParts(it.ids, by, it.stand.depth);
      }
      return;
    }
    pulled = null;
    if (!it.moved) return;
    if (it.lamp) {
      set({ lamps: state.scene.lamps }, 'Move light', it.was);
      return;
    }
    const flat = it.by && S.inFlat(state, state.scene.fov, it.stand.at, it.by);
    if (flat) moveNode(it.layer, it.stand, flat);
    else pushParts(it.ids);
    grip();
  }

  /** How far off each leaf of a layer is kept as being, `far` times farther than now. */
  function farther(layer, far) {
    const leaves = T.leavesOf(state.layers, layer);
    const ids = new Set(leaves.map((l) => l.id));
    return leaves.map((l) => {
      const root = rootOf(l);
      // A piece goes with its picture when that is moved too.
      if (l.kind === 'mask' || (root && root !== l && ids.has(root.id))) return [l, null];
      if (root) return [l, (l.distance > 0 ? l.distance : 1) * far];
      const depth = stands.get(l.id)?.depth ?? l.distance;
      return [l, depth > 0 ? depth * far : null];
    });
  }
  const kept = (v) => Math.min(1000, Math.max(0.01, v));

  /** A layer moved in the scene, as Flat has it: the layers in it moved and sized, farther off or nearer, and in front of or behind what it has passed. */
  function moveNode(layer, stand, { middle, by, far }) {
    const deeper = Math.abs(far - 1) > 1e-4;
    asOne('Move in 3D', () => {
      setEach(farther(layer, far).map(([l, distance]) => [l, {
        ...G.about({ x: l.x, y: l.y, scale: l.scale, rotation: l.rotation }, middle, by),
        ...(deeper && distance ? { distance: kept(distance) } : {}),
      }]), 'Move in 3D');
      if (!deeper) return;
      const beside = T.childrenOf(state.layers, layer.parent ?? null).filter((l) => l.kind !== 'placement');
      const to = S.passing(beside.map((l) => ({ id: l.id, back: Boolean(l.cut?.back), depth: T.isShown(state.layers, l) ? standOf(l)?.depth : undefined })), layer.id, stand.depth, stand.depth * far);
      if (to !== null) moveLayer(layer, layer.parent ?? null, to);
    });
  }

  /**
   * What puts a layer back: no farther off than it starts; what was cut out,
   * where it was cut; and a whole picture whose middle is off the board, where
   * its pieces are, or fitted on the board (D637).
   */
  function homeward(layer) {
    const leaves = T.leavesOf(state.layers, layer);
    const out = [];
    const homes = new Map();
    const homeOf = (root) => {
      if (!homes.has(root.id)) homes.set(root.id, S.rootHome(state, root, state.layers.filter((l) => l !== root && l.cut?.of === root.id)));
      return homes.get(root.id);
    };
    for (const l of leaves) {
      const props = l.distance > 0 ? { distance: undefined } : {};
      const root = l.cut && rootOf(l) !== l ? rootOf(l) : null;
      if (l.kind === 'image' && !l.cut) Object.assign(props, homeOf(l) ?? {});
      if (root) {
        // Where the picture it was cut from is, or will be.
        const at = { ...root, ...homeOf(root) };
        const [x, y] = G.apply(G.matrixOf(at), [l.cut.x, l.cut.y]);
        const home = { x, y, scale: at.scale * l.cut.k, rotation: at.rotation };
        if (Object.entries(home).some(([k, v]) => Math.abs(v - l[k]) > 1e-3)) Object.assign(props, home);
      }
      if (Object.keys(props).length) out.push([l, props]);
    }
    return out;
  }

  /* ---------- the bar of what is chosen ---------- */

  const bar = el('div', { className: 'solid-bar', hidden: true });
  host.append(bar);
  /** Distances, as the slider has them. */
  const NEAREST = Math.log(0.2);
  const FARTHEST = Math.log(30);
  function renderBar(layer, stand) {
    bar.hidden = !layer;
    if (!layer || bar.querySelector('input:active')) return;
    const crumbs = T.pathOf(state.layers, layer).flatMap((l, i) => {
      const b = el('button', { type: 'button', textContent: l.name || `#${l.id}`, className: l === layer ? 'here' : '' });
      b.addEventListener('click', () => choose(l.id));
      return i ? [el('span', { textContent: '›' }), b] : [b];
    });
    const input = el('input', { type: 'range', min: NEAREST, max: FARTHEST, step: 0.01, title: 'How far off it is in 3D. Flat stays as it is.' });
    input.value = Math.log(stand.depth);
    fill(input);
    const ids = new Set(T.leavesOf(state.layers, layer).map((l) => l.id));
    const far = () => Math.exp(Number(input.value)) / stand.depth;
    input.addEventListener('input', () => {
      const k = far();
      for (const p of current) if (ids.has(p.layer.id)) view.push(p.id, [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1]);
      view.setHandle(stand.at.map((v) => v * k));
    });
    input.addEventListener('change', () => {
      const k = far();
      setEach(farther(layer, k).filter(([, d]) => d).map(([l, d]) => [l, { distance: kept(d) }]), 'Distance in 3D');
    });
    const home = homeward(layer);
    const back = el('button', { type: 'button', className: 'small', textContent: 'Back to its place', disabled: !home.length, title: 'As far off as it started; something cut out, where it was cut; a whole picture off the board, back on it' });
    back.addEventListener('click', () => setEach(homeward(layer), 'Back to its place'));
    const held = bar.contains(document.activeElement) && document.activeElement.type === 'range';
    bar.replaceChildren(el('span', { className: 'solid-crumbs' }, crumbs), el('label', { className: 'solid-far' }, ['Distance', input]), back);
    if (held) input.focus();
  }

  /** Open 3D with a layer chosen, its Distance ready. */
  async function showDistance(layer) {
    await open();
    if (!on) return;
    update();
    choose(layer.id);
    bar.querySelector('input')?.focus();
  }

  /* ---------- lamps ---------- */

  const lampsWith = (id, props) => state.scene.lamps.map((l) => (l.id === id ? { ...l, ...props } : l));

  function addLamp() {
    const { lamps } = state.scene;
    if (lamps.length >= S.LAMPS_MOST) return;
    const id = S.lampId(lamps);
    // In front of the middle of it all, each a little aside of the last.
    const n = lamps.length;
    const aside = n ? 0.22 * state.height : 0;
    const point = [state.width / 2 + aside * Math.cos(n * 2.4), state.height * 0.45 + aside * Math.sin(n * 2.4)];
    const at = S.placeAt(state, state.scene.fov, point, placed * 0.7);
    const color = LAMP_COLOURS.find((c) => !lamps.some((l) => l.color === c)) ?? LAMP_COLOURS[0];
    const { relight } = state.scene;
    const own = Object.fromEntries(Object.entries(S.LAMP_SLIDERS).map(([key, [, , start]]) => [key, start]));
    set({ lamps: [...lamps, { id, color, ...own, shown: true, at }], ...(relight > 0 ? {} : { relight: 0.6 }) }, 'Add light');
    chooseLamp(id);
  }

  const PERCENT = (v) => `${Math.round(v * 100)}%`;

  /** One of a lamp's own sliders (D640): one step when let go. */
  function lampSlide(l, label, key, { off = false } = {}) {
    const [lo, hi] = S.LAMP_SLIDERS[key];
    const input = el('input', { type: 'range', min: lo, max: hi, step: (hi - lo) / 200, disabled: off });
    input.value = l[key];
    fill(input);
    const out = el('span', { className: 'three-value', textContent: PERCENT(l[key]) });
    let was = null;
    const now = () => Math.min(hi, Math.max(lo, Number(input.value)));
    input.addEventListener('input', () => {
      was ??= { lamps: structuredClone(state.scene.lamps) };
      out.textContent = PERCENT(now());
      apply({ lamps: lampsWith(l.id, { [key]: now() }) });
    });
    input.addEventListener('change', () => {
      if (was) set({ lamps: lampsWith(l.id, { [key]: now() }) }, `${label} of light`, was);
      was = null;
    });
    return el('label', { className: 'three-line' }, [el('span', { textContent: label }), input, out]);
  }

  /** A lamp hidden or shown (D640): hidden, it gives no light, and has no ball nor handles. */
  function showLamp(id, shown) {
    set({ lamps: lampsWith(id, { shown }) }, shown ? 'Show light' : 'Hide light');
    grip();
    renderSoon();
  }
  /** A lamp taken away: by Remove light, in its row while it is chosen, or the Delete key (D640). */
  function removeLamp(id) {
    if (!lampOf(id)) return false;
    set({ lamps: state.scene.lamps.filter((o) => o.id !== id) }, 'Remove light');
    if (lamp === id) lamp = null;
    grip();
    renderSoon();
    return true;
  }

  function lampRow(l, i) {
    const hidden = l.shown === false;
    const row = el('div', { className: `lamp-row${l.id === lamp ? ' chosen' : ''}${hidden ? ' off' : ''}` });
    const colour = el('input', { type: 'color', value: l.color, title: 'Colour' });
    let was = null;
    colour.addEventListener('input', () => {
      was ??= { lamps: structuredClone(state.scene.lamps) };
      apply({ lamps: lampsWith(l.id, { color: colour.value }) });
    });
    colour.addEventListener('change', () => {
      set({ lamps: lampsWith(l.id, { color: colour.value }) }, 'Colour of light', was);
      was = null;
    });
    const eye = el('button', { type: 'button', className: 'lamp-eye', title: hidden ? 'Show' : 'Hide' }, [icon(hidden ? 'eyeoff' : 'eye')]);
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      showLamp(l.id, hidden);
    });
    const head = el('div', { className: 'lamp-head' }, [colour, el('strong', { textContent: `Light ${i + 1}` }), ...(hidden ? [el('span', { className: 'note', textContent: 'hidden' })] : []), eye]);
    row.append(
      head,
      lampSlide(l, 'Brightness', 'power'),
      lampSlide(l, 'Reach', 'reach'),
      lampSlide(l, 'Shadows', 'shade', { off: !state.scene.shade }),
    );
    if (l.id === lamp) {
      const remove = el('button', { type: 'button', className: 'small lamp-remove', textContent: 'Remove light', title: 'Take this light away (Delete)' });
      remove.addEventListener('click', (e) => {
        e.stopPropagation();
        removeLamp(l.id);
      });
      row.append(el('div', { className: 'three-row lamp-foot' }, [remove]));
    }
    row.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || l.id === lamp) return;
      lamp = l.id;
      picked = null;
      grip();
      renderSoon();
    });
    return row;
  }

  function lightPart() {
    const { lamps } = state.scene;
    const add = el('button', { type: 'button', className: 'small', textContent: '+ Add light', disabled: lamps.length >= S.LAMPS_MOST, title: lamps.length >= S.LAMPS_MOST ? `${S.LAMPS_MOST} lights at most` : '' });
    add.addEventListener('click', addLamp);
    return fold('light', 'Light', [
      slide('Relight', 'relight'), slide('Sun strength', 'sun'), slide('Sun angle', 'angle', DEGREES), slide('Shadows', 'shade'), slide('Softness', 'soft', undefined, { off: !state.scene.shade }),
      ...lamps.map(lampRow),
      el('div', { className: 'three-row' }, [add]),
      ...(lamps.length ? [el('p', { className: 'note', textContent: 'Tap a light to choose it, then drag its arrows, its small squares, or its centre. The eye hides it; Delete takes the chosen one away.' })] : []),
    ], lampsSaid());
  }
  /** How many lamps, and how many of them hidden. */
  function lampsSaid() {
    const n = state.scene.lamps.length;
    const hidden = n - S.litLamps(state.scene.lamps).length;
    return [n ? `${n} light${n === 1 ? '' : 's'}` : '', hidden ? `${hidden} hidden` : ''].filter(Boolean).join(' · ');
  }

  /* ---------- kept, in Flat ---------- */

  /**
   * The scene as it is seen, lit and turned, on the board: a new group, "Lit
   * 1", of a picture for each layer, nested as they are; or one picture. What
   * it was made from is hidden.
   */
  async function keep(whole) {
    if (!on) return;
    const label = whole ? 'Keep as a picture' : 'Keep as layers';
    update();
    const leaves = standing().filter((l) => current.some((p) => p.layer === l));
    if (!leaves.length) {
      note('There is nothing here to keep.');
      return;
    }
    note('Keeping it…', 60_000);
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (!on) return;
    const k = Math.min(1, view.largest / Math.max(state.width, state.height));
    const [w, h] = [Math.round(state.width * k), Math.round(state.height * k)];
    const little = Math.min(1, 360 / Math.max(w, h));
    const [lw, lh] = [Math.max(1, Math.round(w * little)), Math.max(1, Math.round(h * little))];
    /** A layer's picture, cut to what is drawn in it; null for nothing. */
    const cutTo = (canvas) => {
      const c = makeCanvas(w, h);
      c.getContext('2d').drawImage(canvas, 0, 0);
      const ink = inkOf(c);
      if (!ink) return null;
      const out = makeCanvas(ink.w, ink.h);
      out.getContext('2d').drawImage(c, -ink.x, -ink.y);
      const small = makeCanvas(lw, lh);
      small.getContext('2d').drawImage(c, 0, 0, lw, lh);
      return { canvas: out, at: { x: ink.x / k, y: ink.y / k, scale: 1 / k, w: ink.w, h: ink.h }, small: pixelsIn(small).data };
    };
    const shots = new Map();
    let all = null;
    view.keeping(w, h, (shoot) => {
      if (whole) all = cutTo(shoot());
      else {
        for (const l of leaves) {
          const it = cutTo(shoot({ ids: new Set(current.filter((p) => p.layer === l).map((p) => p.id)), plain: true }));
          if (it) shots.set(l, { ...it, mark: shots.size + 1 });
        }
      }
    });
    if (!all && !shots.size) {
      note('There is nothing in view to keep.');
      return;
    }
    // Which of two that are one over the other is in front, in the scene.
    let seen = null;
    if (shots.size > 1 && shots.size < 256) {
      view.keeping(lw, lh, (shoot) => {
        const small = makeCanvas(lw, lh);
        small.getContext('2d').drawImage(shoot({ marks: new Map(current.map((p) => [p.id, shots.get(p.layer)?.mark ?? 0])) }), 0, 0);
        seen = pixelsIn(small).data;
      });
    }
    const leavesIn = (layer) => T.leavesOf(state.layers, layer).filter((l) => shots.has(l));
    /** How much of where `a` and `b` both are shows `a`. */
    const front = (a, b) => {
      let n = 0;
      for (const x of leavesIn(a)) {
        const { mark, small } = shots.get(x);
        for (const y of leavesIn(b)) {
          const other = shots.get(y).small;
          for (let i = 0; i < seen.length; i += 4) if (seen[i] === mark && small[i + 3] > 200 && other[i + 3] > 200) n += 1;
        }
      }
      return n;
    };
    /** What a group holds (or the board), bottom first, as the scene has one over another. */
    const within = (parent) => {
      const nodes = T.childrenOf(state.layers, parent).filter((l) => l.visible && leavesIn(l).length);
      if (!seen || nodes.length < 2) return nodes;
      const wins = nodes.map((a) => nodes.map((b) => (a === b ? 0 : front(a, b))));
      return S.stacked(nodes.length, (i, j) => wins[i][j] > 4 && wins[i][j] > wins[j][i]).map((i) => nodes[i]);
    };

    const hidden = T.childrenOf(state.layers).filter((l) => T.leavesOf(state.layers, l).some((x) => leaves.includes(x)));
    const tops = whole ? [] : within(null);
    const n = Math.max(0, ...state.layers.map((l) => Number(/^Lit (\d+)$/.exec(l.name)?.[1] ?? 0))) + 1;
    const added = [];
    const pictureOf = (it, fields) => {
      const layer = newLayer('image', { ...it.at, ...fields });
      layer.canvas = it.canvas;
      return layer;
    };
    let top;
    if (whole) {
      top = pictureOf(all, { name: `Lit ${n}` });
      added.push(top);
    } else {
      top = newLayer('group', { name: `Lit ${n}` });
      const copy = (nodes, parent) => {
        for (const l of nodes) {
          const made = T.isGroup(l) ? newLayer('group', { name: l.name, opacity: l.opacity, parent }) : pictureOf(shots.get(l), { name: l.name, opacity: l.opacity, parent });
          if (T.isGroup(l)) copy(within(l.id), made.id);
          added.push(made);
        }
      };
      // One group alone is not put in another.
      const alone = tops.length === 1 && T.isGroup(tops[0]) && tops[0].opacity >= 1;
      copy(alone ? within(tops[0].id) : tops, top.id);
      added.push(top);
    }
    close();
    setTab('layering');
    asOne(label, () => {
      setEach(hidden.map((l) => [l, { visible: false }]), label);
      state.chosen = null;
      addLayers(added, label, { choose: top.id, onBoard: true });
    });
    note(`Kept as "${top.name}". What it was made from is hidden.`, 5000);
  }

  /* ---------- files dropped ---------- */

  /** The pictures that have maps, or could: with nothing said, the chosen one. */
  const pictures = () => state.layers.filter((l) => l.kind === 'image' && (!l.cut || l.maps));
  function pictureNow() {
    const chosen = layerById(state.chosen);
    const list = pictures();
    if (chosen) {
      const path = T.isGroup(chosen) ? T.insideOf(state.layers, chosen.id) : [chosen];
      const own = path.map((l) => (l.cut && !l.maps ? layerById(l.cut.of) : l)).find((l) => l && list.includes(l));
      if (own) return own;
    }
    return list.find((l) => l.maps) ?? list[0] ?? null;
  }

  const asBlob = (bitmap) => new Promise((resolve) => {
    const c = makeCanvas(bitmap.width, bitmap.height);
    c.getContext('2d').drawImage(bitmap, 0, 0);
    c.toBlob(resolve, 'image/png');
  });
  const ratioWords = (w, h) => {
    const known = [[1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [5, 4], [4, 5], [21, 9]].find(([a, b]) => Math.abs(w / h / (a / b) - 1) < 0.02);
    return known ? known.join(':') : `${w} × ${h}`;
  };

  /** Some of a picture's maps changed as one step: `[{ map, blob, meta }]`, no `meta` for none. */
  async function setMaps(layer, label, list) {
    const id = state.id;
    const before = await Promise.all(list.map(async ({ map }) => {
      const meta = layer.maps?.[map] ?? null;
      return { map, meta, blob: meta ? await api.map(id, layer.id, map).catch(() => null) : null };
    }));
    const put = async (changes) => {
      try {
        for (const { map, blob } of changes) if (blob) await api.saveMap(id, layer.id, map, blob);
      } catch (err) {
        note(`Not kept: ${err.message}`, 6000);
        return;
      }
      if (state.id !== id || layerById(layer.id) !== layer) return;
      const now = { ...layer.maps };
      for (const { map, meta } of changes) {
        if (meta) now[map] = { ...meta, at: Date.now() };
        else delete now[map];
      }
      if (Object.keys(now).length) layer.maps = now;
      else delete layer.maps;
      changed();
      renderList();
      soon();
      renderSoon();
    };
    await put(list);
    history.push({ label, undo: () => put(before), redo: () => put(list) });
  }

  /** Files dropped, or picked for one slot: each to where it belongs, and said. */
  async function take(files, slot = null) {
    const read = [];
    for (const file of files) {
      try {
        const bitmap = await createImageBitmap(file);
        read.push({ name: file.name, bitmap, look: D.lookOf(await pixelsOf(file, 160, Math.max(1, Math.round((160 * bitmap.height) / bitmap.width)))) });
      } catch {
        note(`"${file.name}" is not a picture this browser can open.`, 5000);
      }
    }
    if (!read.length) return;
    const slots = slot ? read.map((_, i) => (i ? null : slot)) : D.sortFiles(read);
    const colour = slots.indexOf('colour');
    let layer = slot === 'colour' ? null : pictureNow();
    const name = (f) => f.name.replace(/\.[^.]+$/, '') || 'Picture';
    if (colour >= 0) layer = await placeBitmap(read[colour].bitmap, name(read[colour]));
    if (!layer) {
      note('Drop its picture too, or put a picture on the board first.', 5000);
      return;
    }
    const list = [];
    for (const [i, f] of read.entries()) {
      const map = slots[i];
      if (!map || map === 'colour') continue;
      const [w, h] = [f.bitmap.width, f.bitmap.height];
      if (Math.abs(w / h / (layer.w / layer.h) - 1) > SHAPE) {
        note(`This ${NAME[map].toLowerCase()} map is another shape (${ratioWords(w, h)}) than "${layer.name}" (${ratioWords(layer.w, layer.h)}).`, 7000);
        continue;
      }
      list.push({ map, blob: await asBlob(f.bitmap), meta: { w, h, edits: layer.edits ?? 0, dropped: true } });
    }
    if (list.length) {
      await making.saveNow().catch(() => {});
      await setMaps(layer, 'Drop maps', list);
    }
    const sortedWords = [colour >= 0 ? layer.name : null, ...list.map((l) => NAME[l.map].toLowerCase())].filter(Boolean);
    if (!slot && sortedWords.length && read.length > 1) note(`Sorted: ${sortedWords.join(', ')}. Wrong? Drag one to its slot.`, 7000);
    choose(layer.id);
    render();
  }

  /** One slot's map dragged to another: the two change places. */
  async function swap(layer, from, to) {
    if (from === to) return;
    const read = async (map) => (layer.maps?.[map] ? { meta: layer.maps[map], blob: await api.map(state.id, layer.id, map) } : { meta: null, blob: null });
    try {
      const [a, b] = [await read(from), await read(to)];
      await setMaps(layer, 'Move map', [{ map: to, ...a }, { map: from, ...b }]);
    } catch (err) {
      note(`Not moved: ${err.message}`, 5000);
    }
  }

  const droppable = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  function onDrop(box, act) {
    box.addEventListener('dragover', (e) => {
      if (!on || !droppable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      box.classList.add('drop');
    });
    box.addEventListener('dragleave', () => box.classList.remove('drop'));
    box.addEventListener('drop', (e) => {
      box.classList.remove('drop');
      if (!on || !droppable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      act([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')));
    });
  }
  onDrop(host, (files) => take(files));
  onDrop(pane, (files) => take(files));
  // The scene's own pointers and wheel are not the flat board's.
  for (const type of ['wheel', 'contextmenu']) host.addEventListener(type, (e) => { e.preventDefault(); e.stopPropagation(); }, { passive: false });

  const pick = el('input', { type: 'file', accept: 'image/*', hidden: true });
  document.body.append(pick);
  let pickFor = null;
  pick.addEventListener('change', () => {
    const files = [...pick.files];
    pick.value = '';
    if (files.length) take(files, pickFor);
  });

  /* ---------- the tab ---------- */

  let rendering = 0;
  function renderSoon() {
    if (rendering) return;
    rendering = requestAnimationFrame(() => {
      rendering = 0;
      render();
    });
  }

  /** One of the tab's five parts. */
  function fold(key, title, body, aside = '') {
    const box = el('details', { className: 'three-part', open: opened.has(key) }, [
      el('summary', {}, [el('strong', { textContent: title }), el('span', { className: 'note', textContent: aside })]), ...body,
    ]);
    box.addEventListener('toggle', () => {
      if (box.open) opened.add(key);
      else opened.delete(key);
      saved.set('three.open', PARTS.filter((p) => opened.has(p)));
    });
    return box;
  }

  function slide(label, key, show = (v) => `${Math.round(v * 100)}%`, { log = false, off = false } = {}) {
    const [lo, hi] = S.SLIDERS[key];
    const [to, from] = log ? [Math.log, Math.exp] : [(v) => v, (v) => v];
    const input = el('input', { type: 'range', min: to(lo), max: to(hi), step: (to(hi) - to(lo)) / 200, disabled: off });
    input.dataset.scene = key;
    input.value = to(state.scene[key]);
    fill(input);
    const out = el('span', { className: 'three-value', textContent: show(state.scene[key]) });
    let was = null;
    const now = () => Math.min(hi, Math.max(lo, from(Number(input.value))));
    input.addEventListener('input', () => {
      was ??= { [key]: state.scene[key] };
      out.textContent = show(now());
      apply({ [key]: now() });
      // The same setting elsewhere, the bar under the canvas or the 3D tab, follows (D639).
      for (const other of document.querySelectorAll(`input[data-scene="${key}"]`)) {
        if (other === input) continue;
        other.value = input.value;
        fill(other);
        const shown = other.parentElement.querySelector('.three-value');
        if (shown) shown.textContent = out.textContent;
      }
    });
    input.addEventListener('change', () => {
      const lit = isLit();
      if (was) set({ [key]: now() }, label, was);
      was = null;
      // What depends on it: Softness, with no Shadows; Finish the light, with no light.
      if (key === 'shade' || lit !== isLit()) renderSoon();
    });
    return el('label', { className: 'three-line' }, [el('span', { textContent: label }), input, out]);
  }
  function tick(label, key) {
    const input = el('input', { type: 'checkbox', checked: state.scene[key] });
    input.addEventListener('change', () => {
      set({ [key]: input.checked }, label);
      renderSoon();
    });
    return el('label', { className: 'three-tick' }, [input, label]);
  }
  function pickOne(key) {
    const box = el('span', { className: 'seg three-seg' });
    for (const [k, label] of Object.entries(S.LISTS[key])) {
      const b = el('button', { type: 'button', textContent: label, className: state.scene[key] === k ? 'on' : '' });
      b.addEventListener('click', () => {
        set({ [key]: k }, label);
        render();
      });
      box.append(b);
    }
    return box;
  }
  function list(label, key, value = state.scene[key]) {
    const s = el('select');
    for (const [k, words] of Object.entries(S.LISTS[key])) s.append(el('option', { value: k, textContent: words }));
    s.value = value;
    s.addEventListener('change', () => set({ [key]: s.value }, label));
    return el('label', { className: 'three-line' }, [el('span', { textContent: label }), s]);
  }

  function thumb(source) {
    const c = makeCanvas(132, 84);
    if (source) {
      const k = Math.min(c.width / source.width, c.height / source.height);
      c.getContext('2d').drawImage(source, (c.width - source.width * k) / 2, (c.height - source.height * k) / 2, source.width * k, source.height * k);
    }
    return c;
  }

  let mapSize = '1K';
  const price = () => (drawers.prices[mapSize] ?? drawers.prices['1K'] ?? { map: 0 }).map;
  const from = () => ({ provider: drawers.drawers[0]?.provider, model: drawers.drawers[0]?.model, size: mapSize });

  function slotOf(layer, map, label) {
    const source = map === 'colour' ? layer.canvas : bitmapOf(layer, map);
    const made = map === 'colour' || Boolean(layer.maps?.[map]);
    const old = map !== 'colour' && made && !upToDate(layer, map);
    const box = el('div', { className: `slot${made ? '' : ' empty'}${old ? ' old' : ''}`, title: made ? label : `${label}: drop it here, or click` });
    box.append(thumb(made ? source : null), el('span', { className: 'slot-name', textContent: label }));
    if (!made) box.append(el('span', { className: 'note slot-hint', textContent: 'drop or click' }));
    if (map !== 'colour' && made) {
      const x = el('button', { type: 'button', className: 'slot-x', textContent: '✕', title: `Clear ${label.toLowerCase()}` });
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        setMaps(layer, `Clear ${label.toLowerCase()}`, [{ map, blob: null, meta: null }]);
      });
      box.append(x);
      box.draggable = true;
      box.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/x-slot', map));
    }
    if (old) {
      const again = el('button', { type: 'button', className: 'small', textContent: `Make again · about ${money(price())}`, disabled: !drawers.drawers.length });
      again.addEventListener('click', (e) => {
        e.stopPropagation();
        make(layer, [map], from());
      });
      box.append(el('span', { className: 'note', textContent: 'Out of date' }), again);
    }
    box.addEventListener('click', () => {
      pickFor = map;
      pick.click();
    });
    if (map !== 'colour') {
      onDrop(box, (files) => take(files.slice(0, 1), map));
      box.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('text/x-slot')) e.preventDefault(); });
      box.addEventListener('drop', (e) => {
        const slot = e.dataTransfer.getData('text/x-slot');
        if (!slot) return;
        e.preventDefault();
        swap(layer, slot, map);
      });
    }
    return box;
  }

  function mapsPart() {
    const layer = pictureNow();
    if (!layer) return fold('maps', 'Maps', [el('p', { className: 'note', textContent: 'Put a picture on the board first, or drop one here with its maps.' })]);
    const n = 1 + Object.keys(layer.maps ?? {}).length;
    const which = el('select', { title: 'Whose maps' });
    for (const l of pictures()) which.append(el('option', { value: l.id, textContent: `#${l.id} ${l.name}` }));
    which.value = layer.id;
    which.addEventListener('change', () => {
      choose(which.value);
      render();
    });
    const size = el('select', { title: 'How large a map is made: larger costs more' });
    for (const s of Object.keys(drawers.prices)) size.append(el('option', { value: s, textContent: s }));
    size.value = mapSize;
    size.addEventListener('change', () => {
      mapSize = size.value;
      render();
    });
    const missing = MAPS.map(([m]) => m).filter((m) => !layer.maps?.[m]);
    const body = [
      el('div', { className: 'three-row' }, [which, el('label', {}, ['Size ', size])]),
      el('div', { className: 'slots' }, [slotOf(layer, 'colour', 'Colour'), ...MAPS.map(([m, label]) => slotOf(layer, m, label))]),
    ];
    if (MAPS.some(([m]) => layer.maps?.[m] && !upToDate(layer, m))) body.push(el('p', { className: 'note', textContent: `"${layer.name}" has changed since its maps were made.` }));
    if (missing.length) {
      const busy = making.busy([layer.id]);
      const b = el('button', {
        type: 'button', className: 'small main wide', disabled: busy || !drawers.drawers.length,
        textContent: busy ? 'Being made…' : `Make what is missing · ${missing.length} · about ${money(missing.length * price())}`,
      });
      b.addEventListener('click', () => make(layer, missing, from()));
      body.push(b);
      if (!drawers.drawers.length) body.push(el('p', { className: 'note', textContent: drawers.why ?? 'Making maps needs Nano Banana 3: tick it on a Google key in Model → Keys.' }));
    }
    return fold('maps', 'Maps', body, `${layer.name} ${n}/6`);
  }

  /** A ready picture on the board, with its maps. */
  async function addSample(sample) {
    note(`Adding ${sample.name}…`, 20_000);
    try {
      const blobs = await Promise.all(['colour', ...MAPS.map(([m]) => m)].map(async (p) => {
        const res = await fetch(sampleUrl(sample.key, p));
        if (!res.ok) throw new Error(`${res.status}`);
        return createImageBitmap(await res.blob());
      }));
      const [colour, ...maps] = blobs;
      const list = await Promise.all(maps.map(async (bitmap, i) => {
        const [map] = MAPS[i];
        return { map, blob: await asBlob(bitmap), meta: { w: bitmap.width, h: bitmap.height, edits: 0, dropped: true, ...(map === 'segments' ? { names: sample.names } : {}) } };
      }));
      const layer = await placeBitmap(colour, sample.name, { label: 'Add sample' });
      await making.saveNow();
      await setMaps(layer, 'Maps of sample', list);
      choose(layer.id);
      note(`${sample.name} is on the board.`);
    } catch (err) {
      note(`The sample was not added: ${err.message}`, 5000);
    }
  }
  function samplesPart() {
    return fold('samples', 'Samples', [el('div', { className: 'samples' }, SAMPLES.map((s) => {
      const b = el('button', { type: 'button', className: 'sample', title: 'Add it to the board, with its maps' }, [el('img', { src: sampleUrl(s.key, 'colour'), alt: '', loading: 'lazy' }), s.name]);
      b.addEventListener('click', async () => {
        b.disabled = true;
        await addSample(s);
        b.disabled = false;
      });
      return b;
    }))]);
  }

  /** The scene from the front, lit and shaded as it is, as a picture of the board's shape; null while 3D is not open. */
  function shot() {
    if (!on) return null;
    update();
    const k = Math.min(1, 1536 / Math.max(state.width, state.height));
    const out = makeCanvas(state.width * k, state.height * k);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    view.keeping(out.width, out.height, (shoot) => ctx.drawImage(shoot(), 0, 0), { front: true });
    return out;
  }
  /** Whether there is any light in it but the picture's own. */
  const isLit = () => state.scene.relight + state.scene.sun + state.scene.shade > 0 || S.litLamps(state.scene.lamps).length > 0;

  /** The bar under the canvas, while 3D is open. */
  function bar3d() {
    const short = (label, key) => Object.assign(slide(label, key), { className: 'sl' });
    const words = ['3D', lampsSaid() || null, said ? `${Math.round(said.points).toLocaleString('en-US')} points` : null].filter(Boolean).join(' · ');
    return [
      orb('cube', 'The camera back in front; lamps and objects stay', resetView), barMain(words, [short('Relight', 'relight'), short('Sun', 'sun'), short('Shadows', 'shade')]),
      ...(isLit() && drawers.drawers.length ? [button(`Finish the light · about ${money((drawers.prices['1K'] ?? { edit: 0 }).edit)}`, () => finishLight(), { name: 'spark', title: 'Nano Banana 3 draws the picture again in this light, from the front', cls: 'stay' })] : []),
      button('Keep as a picture', () => keep(true), { title: 'One picture, lit and turned as here; what it was made from is hidden' }),
      button('Back to flat', close, { main: true, name: 'image', cls: 'stay' }),
    ];
  }

  const DEGREES = (v) => `${Math.round(v)}°`;

  function render() {
    if (on) renderOptions();
    if (!on) {
      pane.replaceChildren(el('p', { className: 'note', textContent: 'Press 3D, over the board, to see it in 3D.' }));
      return;
    }
    // Not while a slider in it is being dragged.
    if (pane.querySelector('input[type="range"]:active')) {
      renderSoon();
      return;
    }
    const top = pane.scrollTop;
    const s = state.scene;
    const f = said?.f;
    const reset = el('button', { type: 'button', className: 'small', textContent: 'Reset view', title: 'The camera back in front; lamps and objects stay' });
    reset.addEventListener('click', resetView);
    const depthRange = slide('Depth range', 'range', (v) => `1 : ${v < 10 ? v.toFixed(1) : Math.round(v)}`, { log: true, off: Boolean(s.fit && f?.fitted) });
    if (s.fit && f?.fitted) depthRange.querySelector('.three-value').textContent = `1 : ${f.range.toFixed(1)}`;
    const parts = [
      samplesPart(),
      mapsPart(),
      fold('view', 'View', [
        pickOne('show'), pickOne('as'),
        list('Detail', 'detail', detail()),
        slide('Point size', 'point', (v) => `${v.toFixed(1)}`, { off: s.as !== 'points' }),
        tick('Show segmented objects only', 'only'), tick('Show foreground objects', 'front'), tick('Sway camera', 'sway'),
      ]),
      fold('geometry', 'Geometry', [
        list('Depth encoding', 'encoding'),
        tick('Fit depth range to the normals', 'fit'),
        depthRange,
        list('Depth curve', 'curve'),
        slide('Field of view', 'fov', DEGREES), slide('Edge cut', 'edge', undefined, { log: true }), slide('Refine with normals', 'refine'), slide('Smoothing', 'smooth'),
        list('Sky', 'sky'),
      ]),
      lightPart(),
    ];
    const keeps = [['Keep as layers', false, 'A new group of pictures, lit and turned as here; what it was made from is hidden'], ['Keep as a picture', true, 'One picture, lit and turned as here; what it was made from is hidden']].map(([textContent, whole, title]) => {
      const b = el('button', { type: 'button', className: 'small main', textContent, title });
      b.addEventListener('click', () => keep(whole));
      return b;
    });
    pane.replaceChildren(...parts, el('div', { className: 'three-row' }, [reset]), el('div', { className: 'three-row' }, keeps), el('p', { className: 'note', id: 'threeSaid' }));
    renderSaid();
    pane.scrollTop = top;
  }

  /** The line of numbers. */
  function renderSaid() {
    const line = document.getElementById('threeSaid');
    if (!line || !said) return;
    const { f, points, triangles, ms } = said;
    const n = (v) => Math.round(v).toLocaleString('en-US');
    const words = [`${n(points)} points`, `${n(triangles)} triangles`];
    if (f) {
      words.push(`${f.w}×${f.h}`, { rainbow: 'rainbow depth', white: 'white-near depth', black: 'black-near depth' }[f.kind]);
      if (f.normals && state.scene.refine > 0) words.push('refined with normals');
      if (f.fitted) words.push(`depth range fitted to normals (agreement ${Math.round(f.match * 100)}%)`);
      else if (f.match !== null) words.push(`agreement with normals ${Math.round(f.match * 100)}%`);
      const region = f.region?.region ?? (f.got.background ? f.all?.region : null);
      if (region) {
        let filled = 0;
        for (const v of region) filled += v;
        words.push(`background fills ${Math.round((filled / region.length) * 100)}% behind objects`);
      }
    }
    words.push(`${n(Math.max(ms, f?.ms ?? 0))} ms`);
    line.textContent = words.join(' · ');
  }

  return {
    get on() { return on; },
    open, close, toggle, soon, touched, chose, askMaps, showDistance, renderSoon: () => { if (on) renderSoon(); }, resetView,
    get view() { return view; },
    stands, bar: bar3d, shot, isLit, set,
    /** The chosen lamp taken away, for the Delete key; false with none chosen (D640). */
    removeChosenLamp: () => (on && lamp ? removeLamp(lamp) : false),
  };
}
