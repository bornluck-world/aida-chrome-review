import { money } from './making.js';
import { inkOf } from './svgin.js';

/**
 * Two things asked about what is on the board (D622): an SVG
 * of a layer, a group or the board, which comes back as a group of layers;
 * and one layer drawn again, alone.
 */

/** The shapes it draws. */
const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'];
const ratioOf = (r) => { const [w, h] = r.split(':').map(Number); return w / h; };
export const nearest = (w, h) => [...RATIOS].sort((a, b) => Math.abs(Math.log(ratioOf(a) / (w / h))) - Math.abs(Math.log(ratioOf(b) / (w / h))))[0];

/** The share of some pixels that are clear. */
export function clearShare({ data }) {
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 20) n += 1;
  return n / (data.length / 4);
}

export function createAsking(board) {
  const { state, el, api, note, making, makeCanvas, newLayer, layerById, flatten, shownLayers, placeSvg, setProps, asOne, restructure, setTab } = board;
  const asPng = (canvas) => new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });

  /** Some layers as one picture, cut to what is drawn in it; null for nothing. */
  function pictureOf(layers) {
    const flat = flatten(layers);
    const ink = inkOf(flat);
    if (!ink) return null;
    const c = makeCanvas(ink.w, ink.h);
    c.getContext('2d').drawImage(flat, -ink.x, -ink.y);
    return c;
  }

  const wordsBox = (placeholder) => el('textarea', { className: 'ask-text', rows: 3, placeholder, maxLength: 4000 });

  /** An SVG of a layer or a group; of all that is seen, with none. */
  async function svg(layer = null) {
    await making.drawers();
    const picture = layer ? pictureOf([layer]) : flattened();
    const name = layer?.name || (state.title || 'Board');
    const words = wordsBox(picture ? 'A poster: the title on top, the bicycle in front' : 'A poster of a summer sale: a big title, a sun, three balloons');
    const shape = el('select', { title: 'Its shape' }, RATIOS.map((r) => el('option', { value: r, textContent: r })));
    shape.value = nearest(picture?.width ?? state.width, picture?.height ?? state.height);
    const price = el('div', { className: 'note' });
    let box = null;
    // Of a layer, only a model that can be sent its picture; of the board, one that cannot is asked by the words alone (D653).
    const by = making.drawnBy(() => say(), layer ? 'svg-picture' : 'svg', { first: picture ? 'svg-picture' : 'svg' });
    const sends = () => Boolean(picture && by.drawer?.can.includes('svg-picture'));
    function say() {
      const [lo, hi] = by.price.svg;
      price.textContent = `${!picture ? '' : sends() ? 'Your picture is sent. ' : `${by.drawer?.name ?? 'It'} is sent your words alone, not the board. `}The SVG comes back as a new group. About ${money(lo)} to ${money(hi)}, and 1 to 3 minutes.`;
      const go = box?.button('go');
      if (go) go.disabled = Boolean(by.none) || !words.value.trim();
    }
    words.addEventListener('input', say);
    box = making.dialog(layer ? `Make an SVG of "${layer.name}"` : 'Make an SVG', [
      el('label', { className: 'ask-label' }, [picture ? 'What to make of it' : 'What to make', words]),
      el('div', { className: 'ask-row' }, [el('label', {}, ['Shape ', shape])]),
      ...by.parts,
      price,
    ], [
      { label: 'Cancel' },
      { label: 'Make SVG', name: 'go', main: true, act: () => { makeSvg(layer, sends() ? picture : null, name, { prompt: words.value.trim(), ratio: shape.value, ...by.from }); } },
    ]);
    say();
    words.focus();
  }
  const flattened = () => (shownLayers().length ? pictureOf(shownLayers()) : null);

  async function makeSvg(layer, picture, name, body) {
    const id = state.id;
    try {
      if (picture) await api.saveInput(id, layer?.id ?? 'board', await asPng(picture));
      const ended = await making.run({ kind: 'svg', layer: layer?.id ?? null, input: Boolean(picture), ...body }, `Making an SVG${layer ? ` of "${name}"` : ''}…`);
      if (ended?.state !== 'done') return;
      const file = ended.files.find((f) => f.mediaType === 'image/svg+xml');
      const words = await (await api.jobFile(id, ended.id, file.name)).text();
      if (state.id !== id) return;
      if (await placeSvg(words, `${name} SVG`, { label: 'Make SVG' })) setTab('layering');
    } catch (err) {
      note(`No SVG on the board: ${err.message}. It is in Manage → Files → Downloads.`, 8000);
    }
  }

  /** One layer drawn again as said; the one now kept, hidden. */
  async function edit(layer) {
    await making.drawers();
    const words = wordsBox('Paint it red');
    const price = el('div', { className: 'note' });
    let box = null;
    const by = making.drawnBy(() => say(), 'edit');
    function say() {
      price.textContent = `1 request · about ${money(by.price.edit)}. The one now is kept, hidden.`;
      const go = box?.button('go');
      if (!go) return;
      go.textContent = `Edit · about ${money(by.price.edit)}`;
      go.disabled = Boolean(by.none) || !words.value.trim();
    }
    words.addEventListener('input', say);
    box = making.dialog(`Edit "${layer.name}" only`, [
      el('label', { className: 'ask-label' }, ['What to change', words]), ...by.parts, price,
    ], [
      { label: 'Cancel' },
      { label: 'Edit', name: 'go', main: true, act: () => { makeEdit(layer, { prompt: words.value.trim(), ...by.from }); } },
    ]);
    say();
    words.focus();
  }

  async function makeEdit(layer, body) {
    const id = state.id;
    try {
      const ended = await making.run({ kind: 'edit', layer: layer.id, ...body }, `Editing "${layer.name}"…`);
      if (ended?.state !== 'done') return;
      const bitmap = await createImageBitmap(await api.jobFile(id, ended.id, ended.files[0].name));
      if (state.id !== id || layerById(layer.id) !== layer) return;
      put(layer, bitmap);
    } catch (err) {
      note(`Not put on the board: ${err.message}. Look in Made.`, 8000);
    }
  }

  function put(layer, bitmap) {
    const [w, h] = [bitmap.width, bitmap.height];
    const k = layer.w / w;
    const made = newLayer('image', {
      name: layer.name, x: layer.x, y: layer.y, scale: layer.scale * k, rotation: layer.rotation, opacity: layer.opacity, visible: layer.visible, tick: layer.tick, w, h,
      ...(layer.parent ? { parent: layer.parent } : {}), ...(layer.distance > 0 ? { distance: layer.distance } : {}),
      ...(layer.cut ? { cut: { ...layer.cut, k: layer.cut.k * k } } : {}),
    });
    const ctx = made.canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const clear = (canvas) => clearShare(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
    // Something cut out that came back on a solid ground: cut to its own shape again.
    if (clear(layer.canvas) > 0.03 && clear(made.canvas) < 0.005) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(layer.canvas, 0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    asOne('Edit this layer', () => {
      setProps(layer, { name: `${layer.name} before`.slice(0, 200), visible: false, tick: false }, 'Edit this layer');
      restructure('Edit this layer', () => { state.layers.splice(state.layers.indexOf(layer) + 1, 0, made); }, { choose: made.id });
    });
    note(`"${made.name}" is edited. The one before is under it, hidden.`, 4000);
  }

  return { svg, edit };
}
