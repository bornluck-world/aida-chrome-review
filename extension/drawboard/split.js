import * as C from './cut.js';
import * as G from './geometry.js';
import { inkOf } from './svgin.js';
import { money } from './making.js';

/**
 * Split into layers (D622): a picture's objects as layers of their own, in a
 * group in its place. Keep my pixels cuts them out by the segments map and
 * fills in behind them; Fill in what is hidden has Nano Banana 3 draw the
 * layers again.
 */

/** How many are chosen to start with. */
const FIRST = 6;

const NONE = 'No objects found. Name some, or use Fill in what is hidden.';

export const levelOf = (layer) => layer.cut?.level ?? 1;
/** A part of a cut-out object is another thing than an object of a scene: no scene behind it to fill in. */
const isPart = (layer) => Boolean(layer.cut) && !layer.cut.back;

/** Whether a map was made of the picture as it is now. */
export const upToDate = (layer, map) => Boolean(layer.maps?.[map]) && (layer.maps[map].edits ?? 0) === (layer.edits ?? 0);

/** A canvas's pixels, and a picture's bytes as pixels of a size (its own, if none is given). */
export const pixelsIn = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
export async function pixelsOf(blob, w = 0, h = 0) {
  const bitmap = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = w || bitmap.width;
  c.height = h || bitmap.height;
  c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close?.();
  return pixelsIn(c);
}

export function createSplit(board) {
  const { state, el, api, note, making, makeCanvas, newLayer, setProps, restructure, asOne, choose, setTool, layerById } = board;
  let picking = null;

  const asPng = (canvas) => new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  const canvasOf = (image) => {
    const c = makeCanvas(image.width, image.height);
    c.getContext('2d').putImageData(image, 0, 0);
    return c;
  };

  const namesIn = (text) => text.split(/[,;\n]/).map((v) => v.trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 12);
  /** Its segments are made already, of these objects, or of whatever was found if none are named. */
  const hasSegments = (layer, names) => {
    if (!upToDate(layer, 'segments')) return false;
    const had = (layer.maps.segments.names ?? []).map((n) => n.name.toLowerCase());
    return !names.length || (had.length === names.length && names.every((n) => had.includes(n.toLowerCase())));
  };

  /** Why a layer cannot be split, or null. */
  function whyNot(layer) {
    const n = levelOf(layer);
    return n >= state.levels ? `Already ${n} level${n === 1 ? '' : 's'} down: raise Levels to split it again.` : null;
  }

  async function open(layer) {
    await making.drawers();
    let way = 'keep';
    const part = isPart(layer);
    const words = el('input', { type: 'text', className: 'ask-text', placeholder: part ? 'basket, wheels, frame' : 'lantern, bicycle, plant pots', maxLength: 600 });
    let box = null;
    const by = making.drawnBy(() => say(), 'split');
    const keepPrice = el('div', { className: 'note' });
    const fillPrice = el('div', { className: 'note' });
    function say() {
      const made = hasSegments(layer, namesIn(words.value));
      const n = (made ? 0 : 1) + (part ? 0 : 1);
      const keep = n * by.price.map;
      keepPrice.textContent = n ? `${n} request${n === 1 ? '' : 's'} · about ${money(keep)}${made ? ': segments made already' : ''}` : 'Nothing to pay: segments made already';
      fillPrice.textContent = `1 request · about ${money(by.price.split)}`;
      const go = box?.button('go');
      if (!go) return;
      const price = way === 'keep' ? keep : by.price.split;
      go.textContent = price ? `Split · about ${money(price)}` : 'Split';
      go.disabled = Boolean(by.none);
    }
    words.addEventListener('input', say);
    const finding = findButton(layer, part, words, say);
    box = making.dialog(`Split "${layer.name}"`, [
      making.choices('split-way', [
        { key: 'keep', label: 'Keep my pixels', words: [`Cuts the ${part ? 'parts' : 'objects'} out of your picture.`, 'As many as it finds. Hard edges.', keepPrice] },
        { key: 'fill', label: 'Fill in what is hidden', words: ['Nano Banana 3 draws the layers again, 3 to 6 of them.', 'Soft edges; one may come back wrong. Shown first.', fillPrice] },
      ], way, (k) => { way = k; say(); }),
      el('label', { className: 'ask-label' }, [`${part ? 'Parts' : 'Objects'}, if you want to name them`, el('span', { className: 'ask-row' }, [words, finding.button])]),
      finding.said,
      ...by.parts,
    ], [
      { label: 'Cancel' },
      {
        label: 'Split',
        name: 'go',
        main: true,
        act: () => {
          const names = namesIn(words.value);
          if (way === 'keep') cutUp(layer, names, by.from);
          else drawAgain(layer, names, by.from);
        },
      },
    ]);
    say();
  }

  /* ---------- Find them (D630): the chat's own model names what is in it ---------- */

  /** The button beside the names, and the line under them saying who is asked. */
  function findButton(layer, part, words, said) {
    const button = el('button', { type: 'button', className: 'small find-them', textContent: 'Find them', disabled: true, title: 'This chat’s model looks at the picture and names what is in it. Nothing is added to the chat.' });
    const line = el('div', { className: 'note find-said', textContent: 'Asking which model…' });
    let who = null;
    api.objectsWho(state.id).then((w) => {
      who = w;
      button.disabled = Boolean(w.why);
      line.textContent = w.why ?? `Asked of ${w.model} (this chat’s model). Nothing is added to the chat.`;
      if (w.why) button.title = w.why;
    }).catch((err) => { line.textContent = `Not offered: ${err.message}`; });
    button.addEventListener('click', async () => {
      if (!who || who.why || button.disabled) return;
      button.disabled = true;
      button.textContent = 'Looking…';
      line.textContent = `${who.model} is looking at "${layer.name}"…`;
      try {
        await making.saveNow();
        const got = await api.findObjects(state.id, { layer: layer.id, part, of: layer.name });
        if (!button.isConnected) return;
        words.value = got.names.join(', ');
        line.textContent = `${got.names.length} named by ${got.model}. Change them as you like.`;
        said();
      } catch (err) {
        if (button.isConnected) line.textContent = err.message;
      } finally {
        button.textContent = 'Find them';
        button.disabled = false;
      }
    });
    return { button, said: line };
  }

  /* ---------- keep my pixels ---------- */

  /** The objects in a picture, its segments map made first if it has none: what `findObjects` answers, or null with why said. */
  async function objectsOf(layer, names, from) {
    if (!hasSegments(layer, names)) {
      const ended = await making.run({
        kind: 'maps', layer: layer.id, maps: ['segments'], objects: names, part: isPart(layer), of: layer.name, ...from,
      }, `Finding the ${isPart(layer) ? 'parts of' : 'objects in'} "${layer.name}"…`);
      if (ended?.state !== 'done' || layerById(layer.id) !== layer) return null;
    }
    const found = C.findObjects(await pixelsOf(await api.map(state.id, layer.id, 'segments')), layer.maps?.segments?.names ?? []);
    if (!found.objects.length) {
      note(NONE, 6000);
      return null;
    }
    return found;
  }

  async function cutUp(layer, names, from) {
    try {
      const found = await objectsOf(layer, names, from);
      if (found) pick(layer, found, from);
    } catch (err) {
      note(`Not split: ${err.message}`, 6000);
    }
  }

  /** The picture with some objects gone: what is behind them asked for, and laid only where they were. Null when it was not made. */
  async function behind(layer, found, numbers, from) {
    const m = C.marksOf(found, numbers);
    await api.saveInput(state.id, `${layer.id}-marks`, await asPng(canvasOf(new ImageData(m.data, m.width, m.height))));
    const ended = await making.run({ kind: 'maps', layer: layer.id, maps: ['background'], marks: true, ...from },
      `Filling in behind ${numbers.length === 1 ? 'it' : `${numbers.length} objects`} in "${layer.name}"…`);
    if (ended?.state !== 'done' || layerById(layer.id) !== layer) return null;
    const blob = await api.map(state.id, layer.id, 'background');
    const small = makeCanvas(found.width, found.height);
    small.getContext('2d').drawImage(layer.canvas, 0, 0, small.width, small.height);
    return C.fillBehind(pixelsIn(layer.canvas), await pixelsOf(blob, layer.canvas.width, layer.canvas.height), found, numbers, {
      picture: pixelsIn(small), behind: await pixelsOf(blob, small.width, small.height),
    });
  }

  /** A piece of a layer's picture, as a layer of its own over the same place; `k`, how many of the layer's pixels one of its own is. */
  function piece(layer, name, { x, y, width, height, data }, { back = false, k = 1 } = {}) {
    const [bx, by] = G.apply(G.matrixOf(layer), [x * k, y * k]);
    const from = layer.cut ?? { of: layer.id, x: 0, y: 0, k: 1 };
    const made = newLayer('image', {
      name: String(name).slice(0, 200), x: bx, y: by, scale: layer.scale * k, rotation: layer.rotation, w: width, h: height,
      cut: { of: from.of, x: from.x + x * k * from.k, y: from.y + y * k * from.k, k: from.k * k, level: levelOf(layer) + 1, ...(back ? { back: true } : {}) },
    });
    made.canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return made;
  }

  /** The pieces in a group in the picture's place, the picture kept in it, hidden: one step. */
  function take(layer, pieces) {
    const group = newLayer('group', { name: layer.name, opacity: layer.opacity, visible: layer.visible, tick: layer.tick });
    asOne('Split into layers', () => {
      setProps(layer, { name: 'Original', visible: false, opacity: 1, tick: false });
      restructure('Split into layers', () => {
        if (layer.parent) group.parent = layer.parent;
        state.layers.splice(state.layers.indexOf(layer), 1, layer, ...pieces, group);
        for (const l of [layer, ...pieces]) l.parent = group.id;
      }, { choose: group.id });
    });
    note(`"${group.name}" is ${pieces.length} layers now.`);
    return group;
  }

  /** What stands lowest in the picture is nearest, and so in front. */
  const inFront = (found, numbers) => found.objects.filter((o) => numbers.includes(o.n)).sort((a, b) => (a.box.y + a.box.h) - (b.box.y + b.box.h));

  /** Some objects cut out, and what is behind them: the new group, or null with why said. */
  async function cutObjects(layer, found, numbers, from) {
    const part = isPart(layer);
    const back = part ? null : await behind(layer, found, numbers, from);
    if (!part && !back) return null;
    const picture = pixelsIn(layer.canvas);
    const pieces = inFront(found, numbers)
      .map((o) => [o.name, C.cutOut(picture, found, [o.n])])
      .filter(([, cut]) => cut)
      .map(([name, cut]) => piece(layer, name, cut));
    const rest = part ? C.cutOut(picture, found, numbers, { rest: true }) : null;
    if (back) pieces.unshift(piece(layer, 'Background', { x: 0, y: 0, ...back }, { back: true }));
    else if (rest) pieces.unshift(piece(layer, `Rest of ${layer.name}`, rest));
    if (!pieces.length) return null;
    const group = take(layer, pieces);
    keepInMade(layer, pieces);
    return group;
  }

  /**
   * Each part in Made too, under Layers, as Google's split keeps its own
   * (D633): sent one after another, in the background. Not kept, the split
   * is still made; that is said once.
   */
  async function keepInMade(layer, pieces) {
    const board = state.id;
    for (const p of pieces) {
      try {
        await api.keepPart(board, p.name, layer.id, await asPng(p.canvas));
      } catch (err) {
        note(`Split, but not kept in Made: ${err.message}`, 6000);
        return;
      }
    }
  }

  /* ---------- which ones ---------- */

  function pick(layer, found, from) {
    cancel();
    const view = makeCanvas(found.width, found.height);
    view.className = 'pick';
    const bar = el('div', { className: 'pick-bar stage-bar' });
    picking = { layer, found, from, view, chosen: new Set(found.objects.slice(0, FIRST).map((o) => o.n)), busy: false, bar };
    const set = (list) => {
      picking.chosen = new Set(list.map((o) => o.n));
      draw();
    };
    const button = (label, act, cls = 'small') => {
      const b = el('button', { type: 'button', className: cls, textContent: label });
      b.addEventListener('click', act);
      return b;
    };
    picking.said = el('span');
    picking.go = button('', make, 'small main');
    picking.all = [
      button(`${Math.min(FIRST, found.objects.length)} largest`, () => set(found.objects.slice(0, FIRST))),
      button('All', () => set(found.objects)), button('None', () => set([])), button('Cancel', cancel),
    ];
    bar.append(picking.said, ...picking.all, picking.go);
    document.getElementById('stage').append(bar);
    board.boardEl.append(view);
    setTool('object');
    choose(null);
    draw();
  }

  function draw() {
    const { layer, found, view, chosen, said, go, all, busy } = picking;
    const { width: w, height: h, labels } = found;
    view.style.width = `${w}px`;
    view.style.height = `${h}px`;
    view.style.transform = G.cssMatrix(G.multiply(G.matrixOf(layer), [layer.w / w, 0, 0, layer.h / h, 0, 0]));
    const ctx = view.getContext('2d');
    const image = ctx.createImageData(w, h);
    const r = Math.max(1, Math.round(Math.max(w, h) / 500));
    const own = new Set(found.objects.map((o) => o.n));
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const n = labels[y * w + x];
        const i = (y * w + x) * 4;
        const on = chosen.has(n);
        if (own.has(n) && [[x - r, y], [x + r, y], [x, y - r], [x, y + r]].some(([a, b]) => a < 0 || b < 0 || a >= w || b >= h || labels[b * w + a] !== n)) {
          image.data.set(on ? [255, 149, 0, 255] : [255, 255, 255, 190], i);
        } else if (on) image.data.set([255, 149, 0, 46], i);
        else image.data[i + 3] = 110;
      }
    }
    ctx.putImageData(image, 0, 0);
    // Each one's number and name, at its middle.
    const size = Math.max(11, Math.round(Math.max(w, h) / 52));
    Object.assign(ctx, { textAlign: 'center', textBaseline: 'middle', lineJoin: 'round', lineWidth: size / 4, strokeStyle: 'rgba(0,0,0,0.75)' });
    found.objects.forEach((o, i) => {
      const on = chosen.has(o.n);
      const words = /^Object \d+$/.test(o.name) ? `${i + 1}` : `${i + 1} ${o.name}`;
      const [x, y] = [o.box.x + o.box.w / 2, o.box.y + o.box.h / 2];
      ctx.font = `${on ? 700 : 500} ${size}px Inter, sans-serif`;
      ctx.strokeText(words, x, y);
      ctx.fillStyle = on ? '#fff' : '#ccc';
      ctx.fillText(words, x, y);
    });
    const n = chosen.size;
    said.textContent = `${found.objects.length} ${isPart(layer) ? 'part' : 'object'}${found.objects.length === 1 ? '' : 's'} found · ${n} chosen`;
    const price = isPart(layer) ? 0 : making.priceOf(picking.from.size, 'maps').map;
    go.textContent = `Make ${n} layer${n === 1 ? '' : 's'}${price ? ` · about ${money(price)}` : ''}`;
    go.disabled = busy || !n;
    for (const b of all) b.disabled = busy;
  }

  /** A tap while choosing: an object chosen, or left out. Answers whether it was one for this. */
  function tap(point) {
    if (!picking) return false;
    const { layer, found, chosen, busy } = picking;
    if (busy) return true;
    const [x, y] = G.toLayer(layer, point);
    const o = C.objectAt(found, (x * found.width) / layer.w, (y * found.height) / layer.h);
    if (o) {
      if (!chosen.delete(o.n)) chosen.add(o.n);
      draw();
    }
    return true;
  }

  function cancel() {
    if (!picking) return false;
    picking.view.remove();
    picking.bar.remove();
    picking = null;
    return true;
  }

  async function make() {
    const mine = picking;
    mine.busy = true;
    draw();
    let made = null;
    try {
      if (layerById(mine.layer.id) === mine.layer) made = await cutObjects(mine.layer, mine.found, [...mine.chosen], mine.from);
      else note('That picture is no longer on the board.');
    } catch (err) {
      note(`Not split: ${err.message}`, 6000);
    }
    if (picking !== mine) return;
    mine.busy = false;
    if (made) cancel();
    else draw();
  }

  /* ---------- fill in what is hidden ---------- */

  /** A picture's layers drawn again, background first: `[{ name, picture }]`, or null with why said. */
  async function drawLayers(layer, names, from) {
    const ended = await making.run({ kind: 'split', layer: layer.id, objects: names, ...from }, `Drawing the layers of "${layer.name}"…`);
    if (ended?.state !== 'done' || layerById(layer.id) !== layer) return null;
    return Promise.all(ended.files.map(async (f) => ({ name: f.label, picture: await pixelsOf(await api.jobFile(state.id, ended.id, f.name)) })));
  }

  /** One of them as a layer: the background whole, any other cut to what is drawn in it. */
  function layerOf(layer, f, i) {
    const { width, height, data } = f.picture;
    const k = layer.w / width;
    if (i === 0) return piece(layer, f.name, { x: 0, y: 0, width, height, data }, { back: true, k });
    const c = canvasOf(f.picture);
    const ink = inkOf(c);
    if (!ink) return null;
    return piece(layer, f.name, { x: ink.x, y: ink.y, width: ink.w, height: ink.h, data: c.getContext('2d').getImageData(ink.x, ink.y, ink.w, ink.h).data }, { k });
  }

  async function drawAgain(layer, names, from) {
    let files;
    try {
      files = await drawLayers(layer, names, from);
      if (!files) return;
    } catch (err) {
      note(`Not split: ${err.message}`, 6000);
      return;
    }
    const on = new Set(files.keys());
    let box = null;
    const say = () => {
      box.button('go').textContent = `Make ${on.size} layer${on.size === 1 ? '' : 's'}`;
      box.button('go').disabled = !on.size;
    };
    const tiles = files.map((f, i) => {
      const c = canvasOf(f.picture);
      c.className = 'ask-picture';
      const tick = el('input', { type: 'checkbox', checked: true });
      tick.addEventListener('change', () => {
        if (tick.checked) on.add(i);
        else on.delete(i);
        say();
      });
      return el('label', { className: 'ask-tile' }, [c, el('span', {}, [tick, ` ${f.name}`])]);
    });
    box = making.dialog(`The layers of "${layer.name}"`, [
      el('p', { className: 'note', textContent: 'Leave out one that came back wrong: the wrong size, or in the wrong place.' }),
      el('div', { className: 'ask-tiles' }, tiles),
    ], [
      { label: 'Cancel' },
      {
        label: 'Make',
        name: 'go',
        main: true,
        act: () => {
          if (layerById(layer.id) !== layer) return;
          const pieces = files.map((f, i) => (on.has(i) ? layerOf(layer, f, i) : null)).filter(Boolean);
          if (pieces.length) take(layer, pieces);
        },
      },
    ]);
    say();
  }

  /* ---------- from the chat ---------- */

  /**
   * A layer split with nothing to choose (`board_split`): the objects named,
   * else the largest `most` of them; or all the layers drawn again. Answers
   * `{ group, missing }`, the new group and the names not found; thrown, with
   * why, when it was not done.
   */
  async function now(layer, { way = 'keep', objects = [], most = FIRST } = {}) {
    const from = { size: '1K' };
    const gone = () => new Error(making.why() ?? 'the picture is no longer on the board');
    if (way === 'fill') {
      const files = await drawLayers(layer, objects, from);
      if (!files) throw gone();
      return { group: take(layer, files.map((f, i) => layerOf(layer, f, i)).filter(Boolean)), missing: [] };
    }
    const found = await objectsOf(layer, objects, from);
    if (!found) throw new Error(making.why() ?? NONE);
    const named = new Map(found.objects.map((o) => [o.name.toLowerCase(), o]));
    const missing = objects.filter((n) => !named.has(n.toLowerCase()));
    const chosen = objects.length ? found.objects.filter((o) => objects.some((n) => n.toLowerCase() === o.name.toLowerCase())) : found.objects.slice(0, most);
    if (!chosen.length) throw new Error(`none of ${objects.join(', ')} was found. ${found.objects.length} other objects were: with no objects named, the largest are cut out`);
    const group = await cutObjects(layer, found, chosen.map((o) => o.n), from);
    if (!group) throw gone();
    return { group, missing };
  }

  return { open, whyNot, tap, cancel, objectsOf, cutObjects, now, get picking() { return Boolean(picking); } };
}
