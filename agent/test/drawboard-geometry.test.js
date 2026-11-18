import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../../extension/drawboard/geometry.js';
import * as P from '../../extension/drawboard/paint.js';
import { History } from '../../extension/drawboard/history.js';

/**
 * The drawboard's pure parts (D440): where a layer lands and where a touch
 * lands on it, fitting, zooming, two fingers; the fill, smoothing, pressure,
 * colours; and the canvas's undo.
 */

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const nearPt = (p, q, eps = 1e-6) => { near(p[0], q[0], eps); near(p[1], q[1], eps); };

test('a layer’s matrix and its inverse: a touch lands where the layer is drawn', () => {
  const layer = { x: 100, y: 50, scale: 2, rotation: 30, w: 40, h: 20 };
  const m = G.matrixOf(layer);
  for (const p of [[0, 0], [40, 20], [13, 7]]) nearPt(G.toLayer(layer, G.apply(m, p)), p);
  nearPt(G.apply(G.multiply(m, G.invert(m)), [5, 9]), [5, 9]);
  // Corners clockwise from the top-left, which is (x, y).
  nearPt(G.corners(layer)[0], [100, 50]);
  near(Math.hypot(...[0, 1].map((i) => G.corners(layer)[1][i] - G.corners(layer)[0][i])), 80);
  assert.equal(G.cssMatrix([1, 0, 0, 1, 0.1234567, 2]), 'matrix(1,0,0,1,0.123457,2)');
});

test('hits: on the layer’s own rectangle, turned and sized', () => {
  const layer = { x: 0, y: 0, scale: 1, rotation: 90, w: 100, h: 10 };
  // Turned a quarter about its top-left, it hangs down to the left.
  assert.ok(G.hits(layer, [-5, 50]));
  assert.ok(!G.hits(layer, [5, 50]));
  assert.ok(!G.hits(layer, [50, 5]));
});

test('a picture fits inside the board, centred, made smaller but never larger (D439)', () => {
  assert.deepEqual(G.fitCentred(2000, 1000, 1000, 1000), { x: 0, y: 250, scale: 0.5 });
  assert.deepEqual(G.fitCentred(200, 100, 1000, 1000), { x: 400, y: 450, scale: 1 });
});

test('sizing and turning about the centre keeps the centre where it was', () => {
  const layer = { x: 30, y: 40, scale: 1, rotation: 0, w: 100, h: 60 };
  const c = G.centreOf(layer);
  const turned = { ...layer, ...G.aboutCentre(layer, { scale: 2.5, rotation: 47 }) };
  nearPt(G.centreOf(turned), c);
  assert.deepEqual([turned.scale, turned.rotation], [2.5, 47]);
});

test('a ratio keeps width and height together; Free keeps none', () => {
  assert.equal(G.ratioHeight(1920, '16:9'), 1080);
  assert.equal(G.ratioWidth(1080, '16:9'), 1920);
  assert.equal(G.ratioHeight(1000, '3:4'), 1333);
  assert.equal(G.ratioHeight(1000, 'free'), null);
});

test('bounds: whole pixels, widened, kept on the canvas; none for nothing', () => {
  assert.deepEqual(G.boundsOf([[10.2, 5.5], [20.7, 8]], 2, 100, 100), { x: 8, y: 3, w: 15, h: 7 });
  assert.deepEqual(G.boundsOf([[-50, -50], [5, 5]], 0, 10, 10), { x: 0, y: 0, w: 5, h: 5 });
  assert.equal(G.boundsOf([], 2, 10, 10), null);
  assert.equal(G.boundsOf([[50, 50]], 1, 10, 10), null);
});

test('zooming keeps the point under the fingers; the view converts both ways; fit shows all', () => {
  const view = { zoom: 1, x: 10, y: 20 };
  const at = [200, 150];
  const before = G.toBoard(view, at);
  const after = G.zoomAbout(view, 3, at);
  nearPt(G.toBoard(after, at), before);
  nearPt(G.toScreen(after, G.toBoard(after, [7, 9])), [7, 9]);
  assert.equal(G.zoomAbout(view, 1e9, at).zoom, 64);
  const fit = G.fitView(2000, 1000, 1048, 548, 24);
  near(fit.zoom, 0.5);
  nearPt([fit.x, fit.y], [24, 24]);
});

test('two fingers: how far apart, how far moved, how much turned', () => {
  const m = G.twoFingers([[0, 0], [10, 0]], [[0, 0], [0, 20]]);
  near(m.scale, 2);
  near(m.turn, 90);
  nearPt(m.mid0, [5, 0]);
  nearPt(m.mid1, [0, 10]);
  // Across ±180°: the short way round, not nearly a whole turn back.
  near(G.twoFingers([[0, 0], [-10, 1]], [[0, 0], [-10, -1]]).turn, (2 * Math.atan2(1, 10) * 180) / Math.PI);
});

/* ---------- paint ---------- */

function image(w, h, fill = [0, 0, 0, 0]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set(fill, i * 4);
  return { width: w, height: h, data };
}
const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

test('fill: the area joined to the point, stopped by a line, on this layer’s pixels alone (D439)', () => {
  const img = image(6, 5);
  // A wall down column 3.
  for (let y = 0; y < 5; y += 1) img.data.set([0, 0, 0, 255], (y * 6 + 3) * 4);
  const rect = P.floodFill(img, 1, 1, [255, 0, 0, 255]);
  assert.deepEqual(rect, { x: 0, y: 0, w: 3, h: 5 });
  assert.deepEqual(px(img, 0, 4), [255, 0, 0, 255]);
  assert.deepEqual(px(img, 3, 2), [0, 0, 0, 255], 'the wall');
  assert.deepEqual(px(img, 5, 2), [0, 0, 0, 0], 'beyond the wall');
  assert.equal(P.floodFill(img, 1, 1, [255, 0, 0, 255]), null, 'already that colour');
  assert.equal(P.floodFill(img, 99, 1, [1, 2, 3, 255]), null, 'off the layer');
});

test('fill: within its tolerance a nearly-same colour is filled too, past it not', () => {
  const img = image(3, 1, [100, 100, 100, 255]);
  img.data.set([120, 100, 100, 255], 4);
  img.data.set([200, 100, 100, 255], 8);
  P.floodFill(img, 0, 0, [0, 0, 255, 255], 32);
  assert.deepEqual([px(img, 0, 0)[2], px(img, 1, 0)[2], px(img, 2, 0)[2]], [255, 255, 100]);
});

test('fill reaches round a bend (scanlines above and below)', () => {
  const img = image(5, 5);
  // A U of wall: the inside reaches the outside only over the top.
  for (const [x, y] of [[1, 1], [1, 2], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1]]) img.data.set([9, 9, 9, 255], (y * 5 + x) * 4);
  P.floodFill(img, 2, 2, [1, 1, 1, 255]);
  assert.deepEqual(px(img, 0, 4), [1, 1, 1, 255], 'all the way round');
  assert.deepEqual(px(img, 2, 4), [1, 1, 1, 255]);
});

test('smoothing pulls a point back toward the last, more as it is stronger; pressure as each brush says', () => {
  assert.deepEqual(P.smoothPoint(null, [10, 10, 0.5], 0.9), [10, 10, 0.5]);
  assert.deepEqual(P.smoothPoint([0, 0, 1], [10, 10, 0.5], 0), [10, 10, 0.5]);
  const strong = P.smoothPoint([0, 0, 1], [10, 0, 0.5], 1);
  const light = P.smoothPoint([0, 0, 1], [10, 0, 0.5], 0.2);
  assert.ok(strong[0] < light[0] && light[0] < 10);
  assert.equal(strong[2], 0.5, 'pressure is the pen’s');
  const brush = { size: 20, opacity: 0.8 };
  assert.deepEqual(P.pressured({ ...brush, pressure: 'width' }, 0.5, true), { width: 10, alpha: 0.8 });
  assert.deepEqual(P.pressured({ ...brush, pressure: 'opacity' }, 0.5, true), { width: 20, alpha: 0.4 });
  assert.deepEqual(P.pressured({ ...brush, pressure: 'both' }, 0.5, true), { width: 10, alpha: 0.4 });
  assert.deepEqual(P.pressured({ ...brush, pressure: 'both' }, 0.5, false), { width: 20, alpha: 0.8 }, 'no pen: as set');
});

test('colours: hex, HSV and back; recent first and at most ten; masks given in turn', () => {
  assert.deepEqual(P.hexToRgb('#ff8000'), [255, 128, 0]);
  assert.equal(P.rgbToHex([255, 128, 0]), '#ff8000');
  for (const hex of ['#ff3b30', '#007aff', '#34c759', '#000000', '#ffffff', '#8e8e93']) {
    assert.equal(P.rgbToHex(P.hsvToRgb(...P.rgbToHsv(P.hexToRgb(hex)))), hex);
  }
  let recent = [];
  for (let i = 0; i < 12; i += 1) recent = P.rememberColour(recent, `#00000${i % 10}`);
  assert.equal(recent.length, 10);
  assert.equal(P.rememberColour(['#111111', '#222222'], '#222222')[0], '#222222');
  assert.equal(P.nextMaskColour([]), P.MASK_COLOURS[0]);
  assert.equal(P.nextMaskColour([{ kind: 'mask' }, { kind: 'paint' }]), P.MASK_COLOURS[1]);
  const head = P.arrowHead([0, 0], [100, 0], 5);
  assert.deepEqual(head[0], [100, 0]);
  assert.ok(head[1][0] < 100 && head[2][0] < 100 && head[1][1] * head[2][1] < 0);
});

/* ---------- undo ---------- */

test('undo has no limit, redo is ended by a new step, and another board starts with none (D439)', () => {
  let changes = 0;
  const h = new History({ onChange: () => { changes += 1; } });
  let value = 0;
  for (let i = 1; i <= 500; i += 1) {
    const from = value;
    value = i;
    h.push({ label: `set ${i}`, undo: () => { value = from; }, redo: () => { value = i; } });
  }
  for (let i = 0; i < 500; i += 1) h.undo();
  assert.equal(value, 0, 'all the way back');
  assert.equal(h.undo(), null);
  h.redo();
  h.redo();
  assert.equal(value, 2);
  h.push({ label: 'new', undo: () => {}, redo: () => {} });
  assert.equal(h.canRedo, false);
  h.clear();
  assert.deepEqual([h.canUndo, h.canRedo], [false, false]);
  assert.ok(changes > 1000);
});
