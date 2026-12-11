import { acrossAt, downAt } from './edges.js';

/**
 * Wrapping a graphic (D628): the layer chosen, bent round what is under it,
 * seen at once as it is moved and bent, clipped to that thing and lit as it
 * is. Kept as it looks, or Nano Banana 3 asked to blend it in.
 */

/** Names that say nothing of what a thing is. */
const NAMELESS = /^(layer|object|picture|image|group|mask|rectangle|ellipse)?[\s#l\d]*$/i;

export function createWrap(kit) {
  const { state, el, G, T, note, shown, boardEl, makeCanvas, layerById, flatten, shownLayers, setEach, asOne, isMask, button } = kit;

  /** The graphic's pixels bent: on a canvas in board pixels, and where its corner lies before it is turned. */
  function bent({ canvas, at }, { round, bend }) {
    const [W, H] = [Math.max(1, Math.round(at.w * at.scale)), Math.max(1, Math.round(at.h * at.scale))];
    const sag = Math.round(Math.abs(bend / 100) * W * 0.3);
    const c = makeCanvas(W, H + sag);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const r = round / 100;
    const from = (px) => ((acrossAt(Math.min(1, Math.max(-1, (px / W) * 2 - 1)), r) + 1) / 2) * canvas.width;
    for (let px = 0; px < W; px += 1) {
      const a = from(px);
      const b = from(px + 1);
      ctx.drawImage(canvas, a, 0, Math.max(0.01, b - a), canvas.height, px, sag * downAt(((px + 0.5) / W) * 2 - 1, bend > 0), 1, H);
    }
    return { c, matrix: G.multiply(G.matrixOf({ ...at, scale: 1 }), [1, 0, 0, 1, 0, -sag / 2]) };
  }

  /** Everything seen but the graphic. */
  function without(graphic) {
    const was = graphic.visible;
    graphic.visible = false;
    try { return flatten(shownLayers()); } finally { graphic.visible = was; }
  }

  /* ---------- what it is put on ---------- */

  const things = (graphic) => state.layers.filter((l) => l !== graphic && kit.isLayer(l) && !isMask(l) && T.isShown(state.layers, l) && kit.cornersOf(l) && !T.pathOf(state.layers, graphic).includes(l));
  let chosenOn = null;
  function thingOf(graphic) {
    const list = things(graphic);
    const own = list.find((l) => l.id === chosenOn?.on && chosenOn.graphic === graphic.id);
    if (own || (chosenOn?.graphic === graphic.id && chosenOn.on === 'board')) return own ?? null;
    const pts = kit.cornersOf(graphic);
    const middle = [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2];
    return [...list].reverse().find((l) => !T.isGroup(l) && l.w && G.hits(l, middle)) ?? null;
  }
  const graphicNow = () => kit.chosen();
  const nameOf = (thing) => (thing && !NAMELESS.test(thing.name ?? '') ? thing.name : '');

  /* ---------- seen at once ---------- */

  /** The graphic as it lies: `{ canvas, x, y, mask }` in board pixels, `mask` its shape alone. */
  function wrapped(graphic, s = kit.settings('wrap')) {
    const of = kit.subject(graphic, { alone: true });
    if (!of) return null;
    const { c, matrix } = bent(of, s);
    const pts = [[0, 0], [c.width, 0], [c.width, c.height], [0, c.height]].map((p) => G.apply(matrix, p));
    const box = { x0: Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0])))), y0: Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1])))), x1: Math.min(state.width, Math.ceil(Math.max(...pts.map((p) => p[0])))), y1: Math.min(state.height, Math.ceil(Math.max(...pts.map((p) => p[1])))) };
    const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
    if (w < 1 || h < 1) return null;
    const out = makeCanvas(w, h);
    const ctx = out.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(...G.multiply([1, 0, 0, 1, -box.x0, -box.y0], matrix));
    ctx.globalAlpha = of.opacity ?? 1;
    ctx.drawImage(c, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    const thing = thingOf(graphic);
    if (thing) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(flatten([thing]), -box.x0, -box.y0);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (s.light > 0) lit(out, box, without(graphic), s.light / 100);
    return { canvas: out, x: box.x0, y: box.y0 };
  }

  /** It takes the light and dark of what is under it, against how light that is on the whole. */
  function lit(out, { x0, y0 }, under, much) {
    const { width: w, height: h } = out;
    const SMALL = Math.min(1, 160 / Math.max(w, h));
    const [sw, sh] = [Math.max(1, Math.round(w * SMALL)), Math.max(1, Math.round(h * SMALL))];
    const small = makeCanvas(sw, sh);
    const sc = small.getContext('2d');
    sc.imageSmoothingQuality = 'high';
    sc.drawImage(under, x0, y0, w, h, 0, 0, sw, sh);
    const shape = makeCanvas(sw, sh);
    shape.getContext('2d').drawImage(out, 0, 0, sw, sh);
    const p = kit.pixels(small);
    const a = kit.pixels(shape).data;
    const lum = new Float32Array(sw * sh);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < lum.length; i += 1) {
      lum[i] = (p.data[i * 4] * 0.3 + p.data[i * 4 + 1] * 0.59 + p.data[i * 4 + 2] * 0.11) / 255;
      if (a[i * 4 + 3] > 60) {
        sum += lum[i];
        n += 1;
      }
    }
    if (!n) return;
    const mean = Math.max(0.08, sum / n);
    // Darker, as black over it; lighter, as white: so it can be drawn large and smooth.
    for (let i = 0; i < lum.length; i += 1) {
      const k = Math.min(1.8, lum[i] / mean) - 1;
      p.data[i * 4] = p.data[i * 4 + 1] = p.data[i * 4 + 2] = k > 0 ? 255 : 0;
      p.data[i * 4 + 3] = 255 * Math.min(0.8, Math.abs(k) * much * (k > 0 ? 0.45 : 0.9));
    }
    sc.putImageData(p, 0, 0);
    const ctx = out.getContext('2d');
    ctx.globalCompositeOperation = 'source-atop';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }

  let seen = null;
  let hidden = null;
  let waiting = 0;
  const nodeOf = (layer) => (layer.node && layer.kind !== 'image' && layer.kind !== 'paint' ? layer.node : layer.canvas);
  function clear() {
    seen?.remove();
    seen = null;
    hidden?.classList.remove('wrapping');
    hidden = null;
  }
  function live() {
    waiting = 0;
    const graphic = kit.active && kit.now === 'wrap' && !shown.on && !kit.three.on ? graphicNow() : null;
    const it = graphic && T.isShown(state.layers, graphic) && (things(graphic).length > 0) ? wrapped(graphic) : null;
    if (!it) return clear();
    const node = nodeOf(graphic);
    if (hidden !== node) {
      hidden?.classList.remove('wrapping');
      hidden = node;
      node?.classList.add('wrapping');
    }
    seen?.remove();
    seen = it.canvas;
    seen.className = 'wrapped';
    Object.assign(seen.style, { left: `${it.x}px`, top: `${it.y}px` });
    boardEl.insertBefore(seen, boardEl.querySelector('.placement'));
    return undefined;
  }
  const soon = () => { waiting ||= requestAnimationFrame(live); };

  /* ---------- kept ---------- */

  function keepAsIs() {
    const graphic = graphicNow();
    const it = graphic && wrapped(graphic);
    if (!it) return;
    clear();
    kit.keep(it.canvas, { layer: graphic, at: { x: it.x, y: it.y, scale: 1, rotation: 0, w: it.canvas.width, h: it.canvas.height } }, `${graphic.name} wrapped`);
  }
  async function blend() {
    const graphic = graphicNow();
    const it = wrapped(graphic);
    if (!it) return note('The graphic is off the board.');
    const before = without(graphic);
    const both = kit.sized(before, before.width, before.height);
    both.getContext('2d').drawImage(it.canvas, it.x, it.y);
    const white = kit.whiteOf([]);
    const shape = kit.sized(it.canvas, it.canvas.width, it.canvas.height);
    const sc = shape.getContext('2d');
    sc.globalCompositeOperation = 'source-in';
    sc.fillStyle = '#fff';
    sc.fillRect(0, 0, shape.width, shape.height);
    white.getContext('2d').drawImage(shape, it.x, it.y);
    const thing = thingOf(graphic);
    const object = (kit.words.wrap ?? '').trim() || nameOf(thing);
    const got = await kit.ask('wrap', { pictures: { '': both, '-mask': white }, opts: { object }, prompt: '', label: 'Blending it in…' });
    if (!got) return undefined;
    clear();
    return shown.show({
      title: 'Wrapped', said: got.said, at: kit.whole(), pictures: got.made.map(({ canvas }) => ({ canvas })),
      keeps: [{
        label: 'Keep',
        main: true,
        act(i) {
          const { canvas, patch } = kit.onlyChanged(before, got.made[i].canvas);
          asOne('Wrap', () => {
            const on = layerById(graphic.id) ?? null;
            kit.keep(canvas, { layer: on, at: kit.whole() }, `${graphic.name} wrapped`, { patch });
            if (on && patch) setEach([[on, { visible: false }]], 'Wrap');
          });
        },
      }],
    });
  }

  const wrap = {
    icon: 'wrap', name: 'Wrap', title: 'Wrap a graphic', go: 'Blend it in', ask: ['What it is on', 'A white mug'],
    blurb: 'Choose a logo, words or a picture and move it over a thing. It bends round it as you look; then have it blended in.',
    start: { round: 45, bend: 25, light: 60 },
    card() {
      const graphic = graphicNow();
      soon();
      if (!graphic || !things(graphic).length) return [kit.hint('Put a graphic on the board over a picture, and choose it.')];
      const thing = thingOf(graphic);
      const on = el('select', { title: 'What it is put on: it is clipped to its shape' }, [...things(graphic)].reverse().map((l) => el('option', { value: l.id, textContent: `${l.name || 'Layer'} · #${l.id}` })));
      on.append(el('option', { value: 'board', textContent: 'All of the board' }));
      on.value = thing?.id ?? 'board';
      on.addEventListener('change', () => {
        chosenOn = { graphic: graphic.id, on: on.value };
        soon();
      });
      return [
        kit.line('On', on),
        kit.slide('Round', 'round', { after: soon }),
        kit.slide('Bend', 'bend', { min: -100, after: soon }),
        kit.slide('Shading', 'light', { after: soon }),
        kit.acts(button('Keep as it is · free', keepAsIs, { name: 'check' })),
      ];
    },
    price: () => kit.count * kit.price().edit,
    why: () => (graphicNow() && things(graphicNow()).length ? null : 'Choose a graphic that is over a picture.'),
    run: blend,
  };

  return { features: { wrap }, soon };
}
