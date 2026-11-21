import { getStroke } from '../vendor/perfect-freehand.js';
import { api } from './api.js';
import * as G from './geometry.js';
import { History } from './history.js';
import * as P from './paint.js';

/**
 * The drawboard (D440): a layered canvas for a pen and fingers first, in
 * Chrome on an iPad or a Samsung tablet, and a mouse workable on the PC.
 *
 * Each layer is a `<canvas>` of its own size, placed on the board by a CSS
 * matrix; the board is placed on the screen by the view (zoom and pan, the
 * view only). A stroke is drawn on a scratch canvas laid over its layer with
 * the same matrix and pressed into the layer when the pen lifts, so only that
 * one is redrawn while drawing. Pointer Events only (D439).
 */

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const boardEl = $('board');
const layersEl = $('layers');
const placementEl = $('placement');
const frameEl = $('frame');
const tagsEl = $('tags');

/* ---------- per-device conveniences (never the board itself) ---------- */

const saved = {
  get(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(`aida.board.${key}`));
      return v ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(`aida.board.${key}`, JSON.stringify(value)); } catch { /* private window */ }
  },
};

const BRUSHES = {
  pen: { label: 'Round pen', size: 8, opacity: 1, pressure: 'width' },
  pencil: { label: 'Pencil', size: 3, opacity: 0.85, pressure: 'width' },
  marker: { label: 'Marker', size: 18, opacity: 0.5, pressure: 'width' },
  airbrush: { label: 'Airbrush', size: 60, opacity: 0.6, pressure: 'both' },
};
const SHAPES = { line: 'Line', rect: 'Rectangle', ellipse: 'Ellipse', arrow: 'Arrow' };
const BUILT_IN_FONTS = [
  { family: 'Inter', label: 'Inter (sans)' },
  { family: 'Lora', label: 'Lora (serif)' },
  { family: 'JetBrains Mono', label: 'JetBrains Mono (mono)' },
  { family: 'Caveat', label: 'Caveat (handwriting)' },
];
const TOOL_KEYS = { b: 'brush', e: 'eraser', l: 'lasso', v: 'object', f: 'fill', s: 'shapes', t: 'text', i: 'eyedropper', z: 'zoom' };

const state = {
  id: null,
  title: '',
  width: 1024,
  height: 1024,
  sized: false,
  nextId: 1,
  layers: [],
  sections: [],
  tray: [],
  chosen: null,
  tool: 'brush',
  lastTool: 'brush',
  view: { zoom: 1, x: 0, y: 0 },
  colour: saved.get('colour', '#1c1b19'),
  recent: saved.get('recent', []),
  brush: saved.get('brush', 'pen'),
  brushes: { ...structuredClone(BRUSHES), ...saved.get('brushes', {}) },
  smoothing: saved.get('smoothing', 0.4),
  eraser: saved.get('eraser', { size: 30, pressure: 'width' }),
  shape: saved.get('shape', { kind: 'rect', filled: false, size: 6, opacity: 1 }),
  fillOpacity: saved.get('fillOpacity', 1),
  textFont: saved.get('textFont', 'Inter'),
  textSize: saved.get('textSize', 64),
  fonts: [...BUILT_IN_FONTS],
  // Once a pen is seen on this device, a finger never draws (D439).
  penSeen: saved.get('penSeen', false),
  loaded: false,
  // The model's actions applied (D441), the conversation's media (sections' models).
  opsSeen: 0,
  media: null,
};

const history = new History({ onChange: () => { $('undo').disabled = !history.canUndo; $('redo').disabled = !history.canRedo; } });

/* ---------- small things ---------- */

let noteTimer = null;
function note(text, ms = 2600) {
  const box = $('stageNote');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { box.hidden = true; }, ms);
}

const layerById = (id) => state.layers.find((l) => l.id === id) ?? null;
const chosenLayer = () => layerById(state.chosen);
const numberOf = (layer) => Number(layer.id.slice(1));
const isPixels = (layer) => layer && layer.kind !== 'placement';
const paintable = (layer) => layer && ['paint', 'image', 'mask'].includes(layer.kind);

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}
const boardPoint = (e) => G.toBoard(state.view, stagePoint(e));

/* ---------- the layers ---------- */

/** A new layer's id, never one given before on this board (D439). */
function nextLayerId() {
  const id = `l${String(state.nextId).padStart(3, '0')}`;
  state.nextId += 1;
  return id;
}

function newLayer(kind, fields = {}) {
  const id = nextLayerId();
  const layer = {
    id,
    kind,
    name: fields.name ?? `Layer ${numberOf({ id })}`,
    visible: true,
    tick: false,
    opacity: 1,
    x: 0,
    y: 0,
    scale: 1,
    rotation: 0,
    w: state.width,
    h: state.height,
    ...fields,
  };
  if (kind !== 'placement') layer.canvas = makeCanvas(layer.w, layer.h);
  return layer;
}

/** Each layer's canvas in order, placed by its matrix; a mask half see-through (D439). */
function syncLayers() {
  const want = state.layers.filter(isPixels).map((l) => l.canvas);
  const have = [...layersEl.children].filter((c) => !c.classList.contains('live'));
  if (want.length !== have.length || want.some((c, i) => c !== have[i])) {
    for (const c of have) c.remove();
    for (const c of want) layersEl.append(c);
  }
  for (const layer of state.layers) {
    if (!isPixels(layer)) continue;
    const c = layer.canvas;
    c.style.width = `${c.width}px`;
    c.style.height = `${c.height}px`;
    c.style.transform = G.cssMatrix(G.matrixOf(layer));
    c.style.opacity = layer.kind === 'mask' ? '0.5' : String(layer.opacity);
    c.style.display = layer.visible ? '' : 'none';
  }
  renderPlacement();
}

/**
 * The placement mask (D439): each placed layer's outline and number, kept by
 * the tool, following every move, size and turn; shown always, its eye to hide.
 */
function renderPlacement() {
  const mask = state.layers.find((l) => l.kind === 'placement');
  placementEl.setAttribute('width', state.width);
  placementEl.setAttribute('height', state.height);
  placementEl.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  placementEl.style.display = mask?.visible ? '' : 'none';
  const placed = state.layers.filter((l) => l.kind === 'image' || l.kind === 'text');
  placementEl.innerHTML = placed.map((l) => {
    const pts = G.corners(l);
    const [x, y] = pts[0];
    return `<polygon points="${pts.map((p) => p.join(',')).join(' ')}" stroke="#ff9500"></polygon>`
      + `<text x="${x + 8}" y="${y + 30}" fill="#ff9500">${numberOf(l)}</text>`;
  }).join('');
}

/** The placement mask, made when the first object is placed (D439). */
function ensurePlacement(added) {
  if (state.layers.some((l) => l.kind === 'placement')) return null;
  const mask = newLayer('placement', { name: 'Placement', w: 0, h: 0 });
  added.push(mask);
  return mask;
}

/* ---------- the view ---------- */

function applyView() {
  const { zoom, x, y } = state.view;
  boardEl.style.width = `${state.width}px`;
  boardEl.style.height = `${state.height}px`;
  boardEl.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  boardEl.classList.toggle('pixelated', zoom >= 2);
  $('zoomSaid').textContent = `${Math.round(zoom * 100)}%`;
  const right = x + state.width * zoom;
  const bottom = y + state.height * zoom;
  Object.assign($('edgeR').style, { left: `${right}px`, top: `${y}px`, height: `${state.height * zoom}px` });
  Object.assign($('edgeB').style, { top: `${bottom}px`, left: `${x}px`, width: `${state.width * zoom}px` });
  Object.assign($('edgeRB').style, { left: `${right - 4}px`, top: `${bottom - 4}px` });
  renderFrame();
  renderTags();
}

// Fitted until the view is zoomed or panned by hand: kept fitted when the window changes.
let fitted = true;

function fit() {
  const r = stage.getBoundingClientRect();
  state.view = G.fitView(state.width, state.height, r.width, r.height);
  fitted = true;
  applyView();
}

function zoomBy(factor, at) {
  fitted = false;
  const r = stage.getBoundingClientRect();
  state.view = G.zoomAbout(state.view, factor, at ?? [r.width / 2, r.height / 2]);
  applyView();
}

/* ---------- the chosen layer's frame, and the tags (D439) ---------- */

let lassoScreen = null;

function renderFrame() {
  const parts = [];
  if (lassoScreen?.length > 1) parts.push(`<polygon class="lasso" points="${lassoScreen.map((p) => p.join(',')).join(' ')}"></polygon>`);
  const layer = chosenLayer();
  if (state.tool === 'object' && layer && isPixels(layer) && layer.visible) {
    const pts = G.corners(layer).map((p) => G.toScreen(state.view, p));
    parts.push(`<polygon points="${pts.map((p) => p.join(',')).join(' ')}"></polygon>`);
    const top = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
    const [cx, cy] = G.toScreen(state.view, G.centreOf(layer));
    const away = Math.hypot(top[0] - cx, top[1] - cy) || 1;
    const knob = [top[0] + ((top[0] - cx) / away) * 34, top[1] + ((top[1] - cy) / away) * 34];
    parts.push(`<line x1="${top[0]}" y1="${top[1]}" x2="${knob[0]}" y2="${knob[1]}"></line>`);
    parts.push(`<circle data-handle="rotate" cx="${knob[0]}" cy="${knob[1]}" r="13"></circle>`);
    pts.forEach((p, i) => parts.push(`<circle data-handle="corner" data-corner="${i}" cx="${p[0]}" cy="${p[1]}" r="13"></circle>`));
  }
  frameEl.innerHTML = parts.join('');
}

/** With object placement, each layer's number at its corner; a tap chooses it. */
function renderTags() {
  if (state.tool !== 'object') {
    tagsEl.replaceChildren();
    return;
  }
  const tags = state.layers.filter((l) => isPixels(l) && l.visible).map((layer) => {
    const tag = document.createElement('button');
    tag.type = 'button';
    tag.className = `tag${layer.id === state.chosen ? ' chosen' : ''}`;
    tag.textContent = String(numberOf(layer));
    tag.title = `#${layer.id} ${layer.name}`;
    const [x, y] = G.toScreen(state.view, G.corners(layer)[0]);
    tag.style.left = `${x + 16}px`;
    tag.style.top = `${y + 16}px`;
    tag.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      choose(layer.id);
    });
    return tag;
  });
  tagsEl.replaceChildren(...tags);
}

function choose(id) {
  state.chosen = id;
  renderList();
  renderFrame();
  renderTags();
  renderOptions();
}

/* ---------- saving (D439): the board, then each changed layer's pixels ---------- */

const dirtyLayers = new Set();
let boardDirty = false;
let saveTimer = null;
let saving = null;
let opsAcked = 0;
let lastStatus = null;

function status(text, bad = false) {
  const s = $('saveStatus');
  s.textContent = text;
  s.classList.toggle('bad', bad);
}

function boardData() {
  return {
    width: state.width,
    height: state.height,
    sized: state.sized,
    nextId: state.nextId,
    sections: state.sections,
    opsSeen: state.opsSeen,
    layers: state.layers.map(({ canvas, ...meta }) => meta),
  };
}

/**
 * Something on the board changed: saved a moment later, or at once when it
 * changes what goes with the next message (a tick, a section: D441), since
 * the agent reads the board as the message is sent.
 */
function changed(layer = null, { urgent = false } = {}) {
  boardDirty = true;
  if (layer && isPixels(layer)) {
    dirtyLayers.add(layer.id);
    thumbSoon(layer);
    markSend(layer);
  }
  if (!state.id) return;
  status('Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, urgent ? 60 : 700);
}

/** A ticked layer's render for the model is out of date (D441). */
const sendDirty = new Set();
function markSend(layer) {
  if (layer?.tick) sendDirty.add(layer.id);
}

async function save() {
  if (!state.id) return;
  if (saving) {
    await saving;
    if (boardDirty || dirtyLayers.size) return save();
    return undefined;
  }
  const id = state.id;
  saving = (async () => {
    try {
      boardDirty = false;
      const ids = [...dirtyLayers];
      dirtyLayers.clear();
      try {
        await api.saveBoard(id, boardData());
      } catch (err) {
        // The model changed the board since (D441): its changes first, then this save.
        if (err.code !== 'board_changed') throw err;
        for (const lid of ids) dirtyLayers.add(lid);
        boardDirty = true;
        await syncFromAgent();
        return;
      }
      if (state.opsSeen > opsAcked) {
        await api.ackOps(id, state.opsSeen).catch(() => {});
        opsAcked = state.opsSeen;
      }
      for (const layerId of ids) {
        const layer = layerById(layerId);
        if (!layer || !isPixels(layer)) continue;
        const blob = await new Promise((resolve) => layer.canvas.toBlob(resolve, 'image/png'));
        if (blob) await api.saveLayer(id, layerId, blob);
      }
      await saveSends(id);
      status(boardDirty || dirtyLayers.size ? 'Saving…' : 'Saved');
    } catch (err) {
      boardDirty = true;
      status(`Not saved: ${err.message}`, true);
    }
  })();
  await saving;
  saving = null;
  if (boardDirty || dirtyLayers.size) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 1500);
  }
  return undefined;
}

/* ---------- opening a board ---------- */

async function loadSessions() {
  try {
    return (await api.sessions()).sessions ?? [];
  } catch (err) {
    sessionNote(`The conversations could not be read: ${err.message}`);
    return [];
  }
}

function sessionNote(text) {
  const n = $('sessionNote');
  n.textContent = text ?? '';
  n.hidden = !text;
}

let openingId = null;

async function openBoard(id) {
  openingId = id;
  if (state.id && (boardDirty || dirtyLayers.size)) {
    clearTimeout(saveTimer);
    await save();
  }
  status('Opening…');
  const data = await api.board(id);
  state.id = id;
  state.title = data.conversation?.title ?? '';
  state.width = data.width;
  state.height = data.height;
  state.sized = data.sized;
  state.nextId = data.nextId;
  state.sections = data.sections ?? [];
  state.tray = data.tray ?? [];
  state.opsSeen = data.opsSeen ?? 0;
  opsAcked = state.opsSeen;
  lastStatus = null;
  state.layers = data.layers.map((meta) => ({ ...meta, ...(meta.kind === 'placement' ? {} : { canvas: makeCanvas(meta.w, meta.h) }) }));
  state.chosen = state.layers.filter(isPixels).at(-1)?.id ?? null;
  history.clear();
  dirtyLayers.clear();
  sendDirty.clear();
  boardDirty = false;
  // Layers the agent made with no pixels saved yet (D452): drawn here, then saved.
  const filled = [];
  await Promise.all(state.layers.filter(isPixels).map(async (layer) => {
    try {
      const blob = await api.layer(id, layer.id);
      if (!blob) {
        if (needsPixels(layer)) {
          await fillPixels(layer);
          filled.push(layer.id);
        }
        return;
      }
      const bitmap = await createImageBitmap(blob);
      layer.canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close?.();
    } catch {
      note(`Layer #${layer.id} could not be read.`);
    }
  }));
  const url = new URL(location.href);
  url.searchParams.set('c', id);
  window.history.replaceState(null, '', url);
  document.title = state.title ? `${state.title} · Drawboard` : 'AIDA Drawboard';
  state.loaded = true;
  syncLayers();
  showSize();
  fit();
  renderList();
  renderOptions();
  status(data.saved ? 'Saved' : 'New board');
  // The conversation's picture models, for Generator; a new board's first section from its Settings (D439).
  state.media = await api.media(id).catch(() => null);
  if (!data.saved && !state.sections.length) seedSection();
  renderSections();
  renderTray();
  postBoardInfo();
  // What the model did while the board was closed (D441).
  if ((data.ops ?? []).some((op) => op.n > state.opsSeen)) await applyOps(data.ops);
  // Every ticked layer's render, made fresh for this visit.
  for (const l of state.layers) markSend(l);
  for (const lid of filled) dirtyLayers.add(lid);
  if ((sendDirty.size || filled.length) && data.saved) changed();
}

/* ---------- undoable changes to the layers ---------- */

function setProps(layer, props, label = 'Change layer') {
  const before = Object.fromEntries(Object.keys(props).map((k) => [k, layer[k]]));
  const put = (values) => {
    Object.assign(layer, values);
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    markSend(layer);
    // A tick changes what goes with the next message (D441): saved at once, and said in the chat.
    const urgent = 'tick' in values;
    changed(null, { urgent });
    if (urgent) postBoardInfo();
  };
  put(props);
  history.push({ label, undo: () => put(before), redo: () => put(props) });
}

/** Add layers above the chosen one (or on top), as one step. */
function addLayers(layers, label, { choose: pick = layers.at(-1)?.id } = {}) {
  const at = () => {
    const i = state.layers.findIndex((l) => l.id === state.chosen);
    return i < 0 ? state.layers.length : i + 1;
  };
  const insert = () => {
    const pixels = layers.filter((l) => l.kind !== 'placement');
    const placement = layers.filter((l) => l.kind === 'placement');
    state.layers.splice(at(), 0, ...pixels);
    state.layers.push(...placement);
    state.chosen = pick;
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    renderOptions();
    for (const l of pixels) changed(l);
    changed();
  };
  const remove = () => {
    state.layers = state.layers.filter((l) => !layers.includes(l));
    if (!layerById(state.chosen)) state.chosen = state.layers.filter(isPixels).at(-1)?.id ?? null;
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    changed();
  };
  insert();
  history.push({ label, undo: remove, redo: insert });
}

function addPaintLayer() {
  const n = state.layers.filter((l) => l.kind === 'paint').length + 1;
  addLayers([newLayer('paint', { name: `Layer ${n}` })], 'Add layer');
}

function newMask(fields = {}) {
  const n = state.layers.filter((l) => l.kind === 'mask').length + 1;
  return newLayer('mask', { name: `Mask ${n}`, color: P.nextMaskColour(state.layers), description: '', ...fields });
}

function deleteLayer(layer) {
  const index = state.layers.indexOf(layer);
  if (index < 0) return;
  const put = (on) => {
    if (on) state.layers.splice(index, 0, layer);
    else state.layers = state.layers.filter((l) => l !== layer);
    if (!layerById(state.chosen)) state.chosen = state.layers.filter(isPixels).at(-1)?.id ?? null;
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    changed(on ? layer : null);
  };
  put(false);
  history.push({ label: 'Delete layer', undo: () => put(true), redo: () => put(false) });
}

function moveLayer(from, to) {
  if (from === to) return;
  const order = (a, b) => {
    const [layer] = state.layers.splice(a, 1);
    state.layers.splice(b, 0, layer);
    syncLayers();
    renderList();
    changed();
  };
  order(from, to);
  history.push({ label: 'Reorder', undo: () => order(to, from), redo: () => order(from, to) });
}

/** The layer the tools act on: the chosen one, or a first layer made for a board with none. */
function targetLayer({ allow = paintable } = {}) {
  let layer = chosenLayer();
  if (!layer && !state.layers.some(isPixels)) {
    addPaintLayer();
    layer = chosenLayer();
  }
  if (!layer) {
    note('Choose a layer first, in Layering.');
    return null;
  }
  if (!allow(layer)) {
    note(layer.kind === 'text' ? 'A text layer is changed with the text tool: choose a picture layer or a mask to draw on.' : 'Choose a picture layer or a mask to draw on.');
    return null;
  }
  if (!layer.visible) {
    note(`#${layer.id} is hidden: show it to draw on it.`);
    return null;
  }
  return layer;
}

/** A pixel step: only the rectangle changed, before and after. */
function pixelStep(layer, rect, before, label) {
  const ctx = layer.canvas.getContext('2d');
  const after = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  const put = (data) => {
    if (!layerById(layer.id)) return;
    layer.canvas.getContext('2d').putImageData(data, rect.x, rect.y);
    changed(layer);
  };
  history.push({ label, undo: () => put(before), redo: () => put(after) });
  if (!state.sized) state.sized = true;
  changed(layer);
}

/* ---------- strokes: a scratch canvas over the layer ---------- */

function overlayFor(layer, { opacity = 1 } = {}) {
  const live = makeCanvas(layer.canvas.width, layer.canvas.height);
  live.className = 'live';
  live.style.width = `${live.width}px`;
  live.style.height = `${live.height}px`;
  live.style.transform = G.cssMatrix(G.matrixOf(layer));
  live.style.opacity = String((layer.kind === 'mask' ? 0.5 : layer.opacity) * opacity);
  layer.canvas.after(live);
  return live;
}

/** Press the scratch canvas into its layer: one undoable step. */
function commitOverlay(layer, live, rect, label, alpha = 1) {
  live.remove();
  if (!rect) return;
  const ctx = layer.canvas.getContext('2d');
  const before = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(live, rect.x, rect.y, rect.w, rect.h, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
  pixelStep(layer, rect, before, label);
}

const colourFor = (layer) => (layer.kind === 'mask' ? layer.color : state.colour);

/** The points of a pointer event, every one the browser kept (D439), as board points with pressure. */
function samples(e) {
  const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  return (list.length ? list : [e]).map((ev) => [...boardPoint(ev), ev.pressure]);
}
const predicted = (e) => (typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents() : []).map((ev) => [...boardPoint(ev), ev.pressure]);

function brushOp(e, layer) {
  const kind = state.tool === 'eraser' ? 'eraser' : state.brush;
  const isPen = e.pointerType === 'pen';
  const set = kind === 'eraser' ? { ...state.eraser, opacity: 1 } : state.brushes[kind];
  const mask = layer.kind === 'mask';
  const toLocal = (p) => [...G.toLayer(layer, p), p[2]];
  const scale = layer.scale || 1;
  const colour = colourFor(layer);
  const [r, g, b] = P.hexToRgb(colour);
  const points = [];
  let last = null;
  let pressures = 0;
  const touched = [];

  if (kind === 'eraser') {
    const ctx = layer.canvas.getContext('2d');
    const backup = makeCanvas(layer.canvas.width, layer.canvas.height);
    backup.getContext('2d').drawImage(layer.canvas, 0, 0);
    const seg = (a, c) => {
      const { width } = P.pressured(set, c[2], isPen);
      const w = width / scale;
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(c[0] + 0.01, c[1]);
      ctx.stroke();
      ctx.restore();
      touched.push([a[0] - w, a[1] - w], [c[0] + w, c[1] + w]);
    };
    return {
      add(list) {
        for (const p of list.map(toLocal)) {
          seg(last ?? p, p);
          last = p;
        }
      },
      up() {
        const rect = G.boundsOf(touched, 2, layer.canvas.width, layer.canvas.height);
        if (!rect) return;
        const before = backup.getContext('2d').getImageData(rect.x, rect.y, rect.w, rect.h);
        pixelStep(layer, rect, before, 'Erase');
      },
      cancel() {
        ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        ctx.drawImage(backup, 0, 0);
      },
    };
  }

  // A marker's stroke is even where it crosses itself: drawn whole, then laid on at its opacity.
  const marker = kind === 'marker';
  const live = overlayFor(layer, { opacity: marker ? (mask ? 1 : set.opacity) : 1 });
  const ctx = live.getContext('2d');
  let drawnBox = null;

  const drawPen = (extra = []) => {
    const all = [...points, ...extra];
    if (!all.length) return;
    const avg = pressures / Math.max(1, points.length);
    const { width } = P.pressured(set, 1, false);
    const byWidth = isPen && (set.pressure === 'width' || set.pressure === 'both');
    const outline = getStroke(all, {
      size: width / scale,
      thinning: byWidth ? 0.6 : 0,
      smoothing: 0.5,
      streamline: 0.15 + 0.75 * state.smoothing,
      simulatePressure: !isPen,
      last: false,
    });
    if (drawnBox) ctx.clearRect(drawnBox.x, drawnBox.y, drawnBox.w, drawnBox.h);
    drawnBox = G.boundsOf(outline, 4, live.width, live.height);
    if (outline.length < 3) return;
    const alpha = mask ? 1 : (isPen && (set.pressure === 'opacity' || set.pressure === 'both') ? set.opacity * Math.max(0.05, avg) : set.opacity);
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (const [x, y] of outline.slice(1)) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
  };

  const stamp = (p, width, alpha) => {
    const rad = Math.max(0.5, width / scale / 2);
    if (kind === 'airbrush') {
      const grad = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], rad);
      grad.addColorStop(0, `rgba(${r},${g},${b},${alpha * 0.18})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(p[0] - rad, p[1] - rad, rad * 2, rad * 2);
    } else {
      // A pencil's grain: each dot a little lighter or darker, a little off the line.
      const jitter = rad * 0.35;
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha * (0.45 + Math.random() * 0.55)})`;
      ctx.beginPath();
      ctx.arc(p[0] + (Math.random() - 0.5) * jitter, p[1] + (Math.random() - 0.5) * jitter, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    touched.push([p[0] - rad, p[1] - rad], [p[0] + rad, p[1] + rad]);
  };

  const along = (a, c) => {
    const { width, alpha } = P.pressured(set, c[2], isPen);
    const a1 = mask ? 1 : alpha;
    if (marker) {
      const w = width / scale;
      ctx.strokeStyle = `rgb(${r},${g},${b})`;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(c[0] + 0.01, c[1]);
      ctx.stroke();
      touched.push([a[0] - w, a[1] - w], [c[0] + w, c[1] + w]);
      return;
    }
    const step = Math.max(0.6, (width / scale) * (kind === 'airbrush' ? 0.12 : 0.22));
    const dist = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= n; i += 1) stamp([a[0] + ((c[0] - a[0]) * i) / n, a[1] + ((c[1] - a[1]) * i) / n], width, a1);
  };

  return {
    add(list, extra = []) {
      for (const raw of list) {
        const p = toLocal(raw);
        if (kind === 'pen') {
          points.push(p);
          pressures += p[2] || 0.5;
          continue;
        }
        const s = kind === 'airbrush' ? p : P.smoothPoint(last, p, state.smoothing);
        if (!last) along(s, s);
        else along(last, s);
        last = s;
      }
      if (kind === 'pen') drawPen(extra.map(toLocal));
    },
    up() {
      if (kind === 'pen') drawPen();
      const box = kind === 'pen' ? drawnBox : G.boundsOf(touched, 2, live.width, live.height);
      commitOverlay(layer, live, box, set.label ?? 'Draw', marker && !mask ? set.opacity : 1);
    },
    cancel() { live.remove(); },
  };
}

/** A shape drawn on a scratch canvas over the layer, from `start` to `end` in board points. */
function paintShape(live, layer, { kind, filled, size, opacity }, start, end) {
  const ctx = live.getContext('2d');
  const inv = G.invert(G.matrixOf(layer));
  const [r, g, b] = P.hexToRgb(colourFor(layer));
  const alpha = layer.kind === 'mask' ? 1 : opacity;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, live.width, live.height);
  ctx.setTransform(...inv);
  ctx.strokeStyle = `rgba(${r},${g},${b},${alpha})`;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const [x0, y0] = start;
  const [x1, y1] = end;
  if (kind === 'rect') ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  else if (kind === 'ellipse') ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  }
  if (filled && (kind === 'rect' || kind === 'ellipse')) ctx.fill();
  else ctx.stroke();
  if (kind === 'arrow') {
    const head = P.arrowHead(start, end, size);
    ctx.beginPath();
    ctx.moveTo(...head[0]);
    ctx.lineTo(...head[1]);
    ctx.lineTo(...head[2]);
    ctx.closePath();
    ctx.fill();
  }
}

/** The shape pressed into its layer, one undoable step: the rectangle it covers, or nothing for a dot. */
function commitShape(layer, live, { kind, size }, start, end) {
  const pad = size * 4 + 4;
  const box = [start, end, [start[0], end[1]], [end[0], start[1]]].map((p) => G.toLayer(layer, p));
  const rect = G.boundsOf(box, pad / (layer.scale || 1), live.width, live.height);
  commitOverlay(layer, live, Math.hypot(end[0] - start[0], end[1] - start[1]) > 1 ? rect : null, SHAPES[kind]);
}

function shapeOp(e, layer) {
  const start = boardPoint(e);
  let end = start;
  const live = overlayFor(layer);
  const shape = { ...state.shape };
  return {
    add(list) {
      const p = list.at(-1);
      end = [p[0], p[1]];
      paintShape(live, layer, shape, start, end);
    },
    up() { commitShape(layer, live, shape, start, end); },
    cancel() { live.remove(); },
  };
}

function fillAt(e, layer) {
  fillPoint(layer, boardPoint(e), state.fillOpacity);
}

/** The area at a board point filled with the colour, on the layer's own pixels only. */
function fillPoint(layer, point, opacity) {
  const [x, y] = G.toLayer(layer, point);
  const ctx = layer.canvas.getContext('2d');
  const image = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
  const original = new Uint8ClampedArray(image.data);
  const [r, g, b] = P.hexToRgb(colourFor(layer));
  const a = Math.round((layer.kind === 'mask' ? 1 : opacity) * 255);
  const rect = P.floodFill(image, x, y, [r, g, b, a]);
  if (!rect) return;
  const before = new ImageData(rect.w, rect.h);
  for (let row = 0; row < rect.h; row += 1) {
    const from = ((rect.y + row) * image.width + rect.x) * 4;
    before.data.set(original.subarray(from, from + rect.w * 4), row * rect.w * 4);
  }
  ctx.putImageData(image, 0, 0, rect.x, rect.y, rect.w, rect.h);
  pixelStep(layer, rect, before, 'Fill');
}

/** An outline in board points filled in on the layer (D454): on a mask, its area marked. */
function lassoOn(layer, points, opacity = 1) {
  const live = overlayFor(layer);
  const ctx = live.getContext('2d');
  const [r, g, b] = P.hexToRgb(colourFor(layer));
  ctx.setTransform(...G.invert(G.matrixOf(layer)));
  ctx.fillStyle = `rgba(${r},${g},${b},${layer.kind === 'mask' ? 1 : opacity})`;
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const p of points.slice(1)) ctx.lineTo(...p);
  ctx.closePath();
  ctx.fill();
  const rect = G.boundsOf(points.map((p) => G.toLayer(layer, p)), 2, live.width, live.height);
  commitOverlay(layer, live, rect, 'Lasso');
}

/**
 * What the chat asked to draw on one layer (D454), with the board's own
 * tools: each action a step undo takes back. The tools' own settings are
 * put back after. Answers how many were drawn.
 */
async function applyDraw(op) {
  const layer = layerById(op.layer);
  if (!layer || !layer.canvas) throw new Error(`#${op.layer} is not a layer with pixels on this board`);
  const keep = { tool: state.tool, brush: state.brush, colour: state.colour, brushes: state.brushes, eraser: state.eraser };
  let drawn = 0;
  try {
    for (const a of op.actions ?? []) {
      state.colour = a.color ?? keep.colour;
      if (a.tool === 'brush' || a.tool === 'eraser') {
        if (a.tool === 'brush') {
          state.tool = 'brush';
          state.brush = a.brush;
          const own = keep.brushes[a.brush] ?? BRUSHES[a.brush];
          state.brushes = { ...keep.brushes, [a.brush]: { ...own, ...(a.size ? { size: a.size } : {}), ...(a.opacity !== undefined ? { opacity: a.opacity } : {}) } };
        } else {
          state.tool = 'eraser';
          state.eraser = { ...keep.eraser, ...(a.size ? { size: a.size } : {}) };
        }
        const stroke = brushOp({ pointerType: 'mouse' }, layer);
        stroke.add(a.points.map(([x, y]) => [x, y, 0.5]));
        stroke.up();
      } else if (a.tool === 'shape') {
        const shape = { kind: a.shape, filled: a.filled === true, size: a.size ?? state.shape.size, opacity: a.opacity ?? 1 };
        const live = overlayFor(layer);
        paintShape(live, layer, shape, a.from, a.to);
        commitShape(layer, live, shape, a.from, a.to);
      } else if (a.tool === 'fill') {
        fillPoint(layer, a.at, a.opacity ?? state.fillOpacity);
      } else if (a.tool === 'lasso') {
        lassoOn(layer, a.points, a.opacity ?? 1);
      } else {
        continue;
      }
      drawn += 1;
    }
  } finally {
    Object.assign(state, keep);
  }
  return drawn;
}

/** The board as it looks, or one layer, as a PNG for the chat (D454): kept in Manage → Image, its path sent back. */
async function applyExport(op) {
  const layer = op.layer ? layerById(op.layer) : null;
  if (op.layer && (!layer || !layer.canvas)) throw new Error(`#${op.layer} is not a layer with pixels on this board`);
  const canvas = layer ? flatten([layer]) : flatten(state.layers.filter((l) => isPixels(l) && l.visible && l.kind !== 'mask'));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('the picture could not be made: it may be larger than this device can hold');
  const name = layer ? `${safeName(state.title)} #${layer.id} ${safeName(layer.name)}.png` : `${safeName(state.title)}.png`;
  await api.saveExport(state.id, name, blob, op.n);
  note(`The model made ${layer ? `#${layer.id}` : 'the board'} into a PNG.`);
}

/** The lasso (D439): its area becomes a new drawn mask, nothing else. */
function lassoOp(e) {
  const points = [boardPoint(e)];
  lassoScreen = [G.toScreen(state.view, points[0])];
  return {
    add(list) {
      for (const p of list) {
        points.push([p[0], p[1]]);
        lassoScreen.push(G.toScreen(state.view, p));
      }
      renderFrame();
    },
    up() {
      lassoScreen = null;
      renderFrame();
      if (points.length < 3) return;
      const mask = newMask();
      const ctx = mask.canvas.getContext('2d');
      ctx.fillStyle = mask.color;
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for (const p of points.slice(1)) ctx.lineTo(...p);
      ctx.closePath();
      ctx.fill();
      state.sized = true;
      addLayers([mask], 'Lasso to mask');
      setTab('layering');
      note(`#${mask.id} ${mask.name}: give it a name and a description in Layering.`);
    },
    cancel() {
      lassoScreen = null;
      renderFrame();
    },
  };
}

/** The colour under a board point, from the visible picture layers (not masks). */
function sampleColour(point) {
  const c = makeCanvas(1, 1);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (const layer of state.layers) {
    if (!isPixels(layer) || !layer.visible || layer.kind === 'mask') continue;
    ctx.setTransform(1, 0, 0, 1, -point[0], -point[1]);
    ctx.transform(...G.matrixOf(layer));
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(layer.canvas, 0, 0);
  }
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a ? P.rgbToHex([r, g, b]) : null;
}

/* ---------- object placement (D439) ---------- */

function topLayerAt(point) {
  return [...state.layers].reverse().find((l) => isPixels(l) && l.visible && G.hits(l, point)) ?? null;
}

function moveOp(e, layer) {
  const start = boardPoint(e);
  const from = { x: layer.x, y: layer.y };
  return {
    add(list) {
      const p = list.at(-1);
      layer.x = from.x + p[0] - start[0];
      layer.y = from.y + p[1] - start[1];
      syncLayers();
      renderFrame();
      renderTags();
    },
    up() {
      const to = { x: layer.x, y: layer.y };
      if (to.x === from.x && to.y === from.y) return;
      Object.assign(layer, from);
      setProps(layer, to, 'Move');
    },
    cancel() {
      Object.assign(layer, from);
      syncLayers();
      renderFrame();
    },
  };
}

function handleOp(e, layer, handle) {
  const from = { x: layer.x, y: layer.y, scale: layer.scale, rotation: layer.rotation };
  const centre = G.toScreen(state.view, G.centreOf(layer));
  const p0 = stagePoint(e);
  const d0 = Math.hypot(p0[0] - centre[0], p0[1] - centre[1]) || 1;
  const a0 = Math.atan2(p0[1] - centre[1], p0[0] - centre[0]);
  return {
    add(_list, _extra, ev) {
      const p = stagePoint(ev);
      Object.assign(layer, from);
      if (handle === 'rotate') {
        const turn = ((Math.atan2(p[1] - centre[1], p[0] - centre[0]) - a0) * 180) / Math.PI;
        Object.assign(layer, G.aboutCentre(layer, { rotation: from.rotation + turn }));
      } else {
        const d = Math.hypot(p[0] - centre[0], p[1] - centre[1]);
        Object.assign(layer, G.aboutCentre(layer, { scale: Math.max(0.01, from.scale * (d / d0)) }));
      }
      syncLayers();
      renderFrame();
      renderTags();
    },
    up() {
      const to = { x: layer.x, y: layer.y, scale: layer.scale, rotation: layer.rotation };
      Object.assign(layer, from);
      setProps(layer, to, handle === 'rotate' ? 'Turn' : 'Size');
    },
    cancel() {
      Object.assign(layer, from);
      syncLayers();
      renderFrame();
    },
  };
}

/** Place a picture as a new layer (D439): the first on an empty board sets its size; else fitted, centred. */
async function placePicture(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    note('That file is not a picture this browser can open.');
    return;
  }
  await placeBitmap(bitmap, (file.name || 'Picture').replace(/\.[^.]+$/, ''));
  setTool('object');
}

/** A picture as a new layer: the first on an empty board sets its size; else fitted, centred (D439). */
async function placeBitmap(bitmap, name, { label = 'Place picture' } = {}) {
  const layer = newLayer('image', { name, w: bitmap.width, h: bitmap.height });
  layer.canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const added = [layer];
  if (!state.sized) {
    const old = { width: state.width, height: state.height };
    const resized = state.layers.filter((l) => isPixels(l) && l.kind !== 'image' && l.kind !== 'text');
    const keep = resized.map((l) => ({ l, canvas: l.canvas, w: l.w, h: l.h }));
    const apply = (w, h, swap) => {
      state.width = w;
      state.height = h;
      for (const k of keep) {
        k.l.canvas = swap ? makeCanvas(w, h) : k.canvas;
        k.l.w = swap ? w : k.w;
        k.l.h = swap ? h : k.h;
      }
      showSize();
    };
    apply(bitmap.width, bitmap.height, true);
    state.sized = true;
    ensurePlacement(added);
    addLayers(added, label, { choose: layer.id });
    const step = history.done.pop();
    history.push({
      label,
      undo: () => { step.undo(); apply(old.width, old.height, false); state.sized = false; syncLayers(); fit(); changed(); },
      redo: () => { apply(bitmap.width, bitmap.height, true); state.sized = true; step.redo(); fit(); },
    });
    fit();
  } else {
    Object.assign(layer, G.fitCentred(layer.w, layer.h, state.width, state.height));
    ensurePlacement(added);
    addLayers(added, label, { choose: layer.id });
  }
  return layer;
}

/* ---------- text (D439): an editable layer of its own ---------- */

let textEditing = null;

function fontsOptions(select, value) {
  select.replaceChildren(...state.fonts.map((f) => {
    const o = document.createElement('option');
    o.value = f.family;
    o.textContent = f.label;
    return o;
  }));
  select.value = state.fonts.some((f) => f.family === value) ? value : state.fonts[0].family;
}

async function renderText(layer) {
  const { value, font, size, color } = layer.text;
  try { await document.fonts.load(`${size}px "${font}"`); } catch { /* the fallback face */ }
  const lines = (value || ' ').split('\n');
  const probe = makeCanvas(1, 1).getContext('2d');
  probe.font = `${size}px "${font}", sans-serif`;
  const pad = Math.ceil(size * 0.2);
  const lineHeight = Math.ceil(size * 1.25);
  const width = Math.ceil(Math.max(...lines.map((l) => probe.measureText(l).width), 1)) + pad * 2;
  const height = lineHeight * lines.length + pad * 2;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.font = probe.font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, pad, pad + i * lineHeight + size * 0.1));
  return { canvas, w: width, h: height };
}

function openTextPop(at, layer = null) {
  const pop = $('textPop');
  textEditing = { at, layer };
  $('textValue').value = layer?.text?.value ?? '';
  fontsOptions($('textFont'), layer?.text?.font ?? state.textFont);
  $('textSize').value = layer?.text?.size ?? state.textSize;
  $('textColour').value = layer?.text?.color ?? state.colour;
  pop.hidden = false;
  const r = stage.getBoundingClientRect();
  pop.style.left = `${Math.min(window.innerWidth - 296, Math.max(8, r.left + 12))}px`;
  pop.style.top = `${Math.max(8, r.top + 12)}px`;
  $('textValue').focus();
}

async function confirmText() {
  const { at, layer } = textEditing ?? {};
  $('textPop').hidden = true;
  textEditing = null;
  const value = $('textValue').value;
  if (!value.trim() && !layer) return;
  const text = { value, font: $('textFont').value, size: Math.max(1, Number($('textSize').value) || 48), color: $('textColour').value };
  state.textFont = text.font;
  state.textSize = text.size;
  saved.set('textFont', text.font);
  saved.set('textSize', text.size);
  const made = await renderText({ text });
  if (!layer) {
    const fresh = newLayer('text', { name: value.split('\n')[0].slice(0, 40) || 'Text', text, w: made.w, h: made.h, x: at[0], y: at[1] });
    fresh.canvas = made.canvas;
    const added = [fresh];
    ensurePlacement(added);
    state.sized = true;
    addLayers(added, 'Add text', { choose: fresh.id });
    return;
  }
  const before = { text: layer.text, canvas: layer.canvas, w: layer.w, h: layer.h };
  const after = { text, canvas: made.canvas, w: made.w, h: made.h };
  const put = (v) => {
    Object.assign(layer, v);
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    changed(layer);
  };
  put(after);
  history.push({ label: 'Edit text', undo: () => put(before), redo: () => put(after) });
}

/* ---------- pointers: pens draw, fingers move the view (D439) ---------- */

const pointers = new Map();
let op = null; // { id, tool op, touch }
let gesture = null;
let tap = null;
let spaceHeld = false;
// Palm rejection (D439): while a pen is down, and a moment after, a touch is not seen at all.
let penDown = 0;
let penUpAt = 0;
const PALM_MS = 600;

function startOp(e) {
  const tool = state.tool;
  if (tool === 'zoom') {
    zoomBy(e.altKey ? 0.5 : 2, stagePoint(e));
    return null;
  }
  if (tool === 'eyedropper') {
    const colour = sampleColour(boardPoint(e));
    if (colour) setColour(colour);
    else note('Nothing there to take a colour from.');
    setTool(state.lastTool === 'eyedropper' ? 'brush' : state.lastTool);
    return null;
  }
  if (tool === 'text') {
    const point = boardPoint(e);
    const hit = [...state.layers].reverse().find((l) => l.kind === 'text' && l.visible && G.hits(l, point));
    openTextPop(point, hit ?? null);
    if (hit) choose(hit.id);
    return null;
  }
  if (tool === 'lasso') return lassoOp(e);
  if (tool === 'object') {
    const point = boardPoint(e);
    const chosen = chosenLayer();
    const layer = chosen && isPixels(chosen) && chosen.visible && G.hits(chosen, point) ? chosen : topLayerAt(point);
    if (!layer) {
      choose(null);
      return null;
    }
    if (layer.id !== state.chosen) choose(layer.id);
    return moveOp(e, layer);
  }
  const layer = targetLayer();
  if (!layer) return null;
  if (tool === 'fill') {
    fillAt(e, layer);
    return null;
  }
  if (tool === 'shapes') return shapeOp(e, layer);
  return brushOp(e, layer);
}

function touchesNow() {
  return [...pointers.values()].filter((p) => p.type === 'touch');
}

function startGesture() {
  const t = touchesNow();
  const chosen = chosenLayer();
  // With object placement, two fingers on the chosen layer size and turn it; else they move the view.
  const onLayer = state.tool === 'object' && chosen && isPixels(chosen) && t.length >= 2 && G.hits(chosen, G.toBoard(state.view, t[0].start));
  gesture = {
    kind: t.length === 1 ? 'pan' : (onLayer ? 'layer' : 'view'),
    last: t.slice(0, 2).map((p) => [...p.at]),
    from: onLayer ? { x: chosen.x, y: chosen.y, scale: chosen.scale, rotation: chosen.rotation } : null,
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (!state.loaded) return;
  if (e.target.closest('.tag, .edge')) return;
  if (e.pointerType === 'pen') {
    penDown += 1;
    if (!state.penSeen) {
      state.penSeen = true;
      saved.set('penSeen', true);
    }
    // A palm already down when the pen arrives: whatever it was doing stops.
    if (gesture && !gesture.mouse) gesture = null;
    if (op?.touch) {
      op.op.cancel();
      op = null;
    }
    tap = null;
  } else if (e.pointerType === 'touch' && (penDown > 0 || performance.now() - penUpAt < PALM_MS)) {
    return;
  }
  try { stage.setPointerCapture(e.pointerId); } catch { /* already gone */ }
  const at = stagePoint(e);
  pointers.set(e.pointerId, { type: e.pointerType, at, start: at, t: performance.now() });
  closePops();

  const handle = e.target.closest('[data-handle]');
  if (handle && chosenLayer()) {
    op = { id: e.pointerId, op: handleOp(e, chosenLayer(), handle.dataset.handle) };
    return;
  }

  if (e.pointerType === 'touch') {
    const t = touchesNow();
    if (!tap) tap = { max: 0, t: performance.now(), moved: false };
    tap.max = Math.max(tap.max, t.length);
    if (t.length >= 2) {
      // A second finger: whatever the first began is not a stroke after all.
      if (op?.touch) {
        op.op?.cancel();
        op = null;
      }
      startGesture();
      return;
    }
    if (state.penSeen || op) {
      startGesture();
      return;
    }
  } else if (e.pointerType === 'mouse' && (e.button === 1 || spaceHeld)) {
    gesture = { kind: 'pan', mouse: e.pointerId, last: [at] };
    return;
  } else if (e.button !== 0 && e.pointerType === 'mouse') {
    return;
  }

  const made = startOp(e);
  if (made) {
    op = { id: e.pointerId, op: made, touch: e.pointerType === 'touch' };
    made.add(samples(e), [], e);
  }
});

stage.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (p) {
    p.at = stagePoint(e);
    if (tap && Math.hypot(p.at[0] - p.start[0], p.at[1] - p.start[1]) > 12) tap.moved = true;
  }
  if (gesture?.mouse === e.pointerId) {
    const at = stagePoint(e);
    state.view = { ...state.view, x: state.view.x + at[0] - gesture.last[0][0], y: state.view.y + at[1] - gesture.last[0][1] };
    gesture.last = [at];
    fitted = false;
    applyView();
    return;
  }
  if (gesture && e.pointerType === 'touch') {
    const t = touchesNow();
    if (gesture.kind === 'pan' && t.length >= 1) {
      const at = t[0].at;
      state.view = { ...state.view, x: state.view.x + at[0] - gesture.last[0][0], y: state.view.y + at[1] - gesture.last[0][1] };
      gesture.last = [[...at]];
      fitted = false;
      applyView();
      return;
    }
    if (t.length < 2) return;
    const now = t.slice(0, 2).map((q) => [...q.at]);
    const move = G.twoFingers(gesture.last, now);
    gesture.last = now;
    if (gesture.kind === 'layer') {
      const layer = chosenLayer();
      if (!layer) return;
      Object.assign(layer, G.aboutCentre(layer, { scale: Math.max(0.01, layer.scale * move.scale), rotation: layer.rotation + move.turn }));
      layer.x += (move.mid1[0] - move.mid0[0]) / state.view.zoom;
      layer.y += (move.mid1[1] - move.mid0[1]) / state.view.zoom;
      syncLayers();
      renderFrame();
      renderTags();
    } else {
      const zoomed = G.zoomAbout(state.view, move.scale, move.mid1);
      state.view = { ...zoomed, x: zoomed.x + move.mid1[0] - move.mid0[0], y: zoomed.y + move.mid1[1] - move.mid0[1] };
      fitted = false;
      applyView();
    }
    return;
  }
  if (op && op.id === e.pointerId) op.op.add(samples(e), op.touch ? [] : predicted(e), e);
});

function endPointer(e, cancelled = false) {
  if (e.pointerType === 'pen') {
    penDown = Math.max(0, penDown - 1);
    penUpAt = performance.now();
  }
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (gesture?.mouse === e.pointerId) {
    gesture = null;
    return;
  }
  if (op && op.id === e.pointerId) {
    if (cancelled) op.op.cancel();
    else op.op.up();
    op = null;
  }
  if (e.pointerType === 'touch') {
    const left = touchesNow();
    if (gesture?.kind === 'layer' && left.length < 2) {
      const layer = chosenLayer();
      if (layer && gesture.from) {
        const to = { x: layer.x, y: layer.y, scale: layer.scale, rotation: layer.rotation };
        Object.assign(layer, gesture.from);
        setProps(layer, to, 'Size and turn');
      }
    }
    if (left.length === 0) {
      gesture = null;
      // Two fingers tapped: undo; three: redo (D439).
      if (tap && !tap.moved && performance.now() - tap.t < 400) {
        if (tap.max === 2) doUndo();
        else if (tap.max === 3) doRedo();
      }
      tap = null;
    } else if (left.length === 1 && gesture) {
      gesture = { kind: 'pan', last: [[...left[0].at]] };
    }
  }
}
stage.addEventListener('pointerup', (e) => endPointer(e));
stage.addEventListener('pointercancel', (e) => endPointer(e, true));
stage.addEventListener('contextmenu', (e) => e.preventDefault());

stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.01), stagePoint(e));
  else {
    state.view = { ...state.view, x: state.view.x - e.deltaX, y: state.view.y - e.deltaY };
    fitted = false;
    applyView();
  }
}, { passive: false });

/* ---------- the board's size (D439): follows the first picture, made larger ---------- */

function showSize() {
  $('boardW').value = state.width;
  $('boardH').value = state.height;
  $('boardApply').disabled = true;
}

function resizeBoard(W, H) {
  W = Math.round(W);
  H = Math.round(H);
  if (W === state.width && H === state.height) return;
  if (state.sized && (W < state.width || H < state.height)) {
    note('The board can be made larger; cropping is not in this version.');
    showSize();
    return;
  }
  const old = { width: state.width, height: state.height, sized: state.sized };
  // Picture layers that lie flat on the board grow with it, so its new area can be drawn on.
  const grown = state.layers
    .filter((l) => (l.kind === 'paint' || l.kind === 'mask') && l.scale === 1 && l.rotation === 0)
    .map((l) => ({ l, canvas: l.canvas, w: l.w, h: l.h }));
  const bigger = grown.map(({ l, canvas, w, h }) => {
    const nw = Math.max(state.sized ? w : 0, Math.ceil(W - l.x));
    const nh = Math.max(state.sized ? h : 0, Math.ceil(H - l.y));
    const c = makeCanvas(nw, nh);
    c.getContext('2d').drawImage(canvas, 0, 0);
    return { l, canvas: c, w: nw, h: nh };
  });
  const put = (size, sets) => {
    Object.assign(state, size);
    for (const s of sets) Object.assign(s.l, { canvas: s.canvas, w: s.w, h: s.h });
    syncLayers();
    showSize();
    applyView();
    for (const s of sets) changed(s.l);
    // Every render for the model is at the board's size (D441).
    for (const l of state.layers) markSend(l);
    changed();
  };
  const to = { width: W, height: H, sized: old.sized };
  put(to, bigger);
  history.push({ label: 'Board size', undo: () => put(old, grown), redo: () => put(to, bigger) });
}

function sizeInputs(which) {
  const ratio = $('boardRatio').value;
  const w = Number($('boardW').value);
  const h = Number($('boardH').value);
  if (ratio !== 'free') {
    if (which === 'w' && w > 0) $('boardH').value = G.ratioHeight(w, ratio);
    if (which === 'h' && h > 0) $('boardW').value = G.ratioWidth(h, ratio);
  }
  $('boardApply').disabled = Number($('boardW').value) === state.width && Number($('boardH').value) === state.height;
}
$('boardW').addEventListener('input', () => sizeInputs('w'));
$('boardH').addEventListener('input', () => sizeInputs('h'));
$('boardRatio').addEventListener('change', () => sizeInputs('w'));
$('boardApply').addEventListener('click', () => {
  const W = Number($('boardW').value);
  const H = Number($('boardH').value);
  if (!(W >= 1 && H >= 1)) return showSize();
  return resizeBoard(W, H);
});

/** Dragging the board's right or bottom edge, or their corner, makes it larger. */
for (const [id, dims] of [['edgeR', 'w'], ['edgeB', 'h'], ['edgeRB', 'wh']]) {
  $(id).addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const el = $(id);
    el.setPointerCapture(e.pointerId);
    const start = boardPoint(e);
    const from = { w: state.width, h: state.height };
    let W = from.w;
    let H = from.h;
    const move = (ev) => {
      const p = boardPoint(ev);
      if (dims.includes('w')) W = Math.max(from.w, Math.round(from.w + p[0] - start[0]));
      if (dims.includes('h')) H = Math.max(from.h, Math.round(from.h + p[1] - start[1]));
      $('boardW').value = W;
      $('boardH').value = H;
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      resizeBoard(W, H);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

/* ---------- tools and their options ---------- */

function setTool(tool) {
  if (tool !== state.tool) state.lastTool = state.tool;
  state.tool = tool;
  for (const b of document.querySelectorAll('.tool[data-tool]')) b.classList.toggle('active', b.dataset.tool === tool);
  stage.style.cursor = { zoom: 'zoom-in', eyedropper: 'crosshair', text: 'text', object: 'default' }[tool] ?? 'crosshair';
  renderOptions();
  renderFrame();
  renderTags();
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function slider(label, { min, max, step = 1, value, onInput }) {
  const input = el('input', { type: 'range', min, max, step, value });
  const said = el('span', { textContent: String(value) });
  input.addEventListener('input', () => {
    said.textContent = input.value;
    onInput(Number(input.value));
  });
  return el('label', {}, [label, input, said]);
}

function seg(options, value, onPick) {
  const box = el('span', { className: 'seg' });
  for (const [key, label] of Object.entries(options)) {
    const b = el('button', { type: 'button', textContent: label, className: key === value ? 'on' : '' });
    b.addEventListener('click', () => onPick(key));
    box.append(b);
  }
  return box;
}

function selectOf(options, value, onPick, title) {
  const s = el('select', { title });
  for (const [key, label] of Object.entries(options)) s.append(el('option', { value: key, textContent: label }));
  s.value = value;
  s.addEventListener('change', () => onPick(s.value));
  return s;
}

/** Size goes up to the width of the chosen layer (D439). */
const maxSize = () => Math.max(2, Math.round((chosenLayer()?.w || state.width) * (chosenLayer()?.scale || 1)));
const PRESSURE = { width: 'Pressure: width', opacity: 'Pressure: opacity', both: 'Pressure: both' };

function renderOptions() {
  const box = $('options');
  const tool = state.tool;
  const parts = [];
  if (tool === 'brush') {
    const set = state.brushes[state.brush];
    parts.push(seg(Object.fromEntries(Object.entries(BRUSHES).map(([k, v]) => [k, v.label])), state.brush, (k) => {
      state.brush = k;
      saved.set('brush', k);
      renderOptions();
    }));
    parts.push(slider('Size', { min: 1, max: maxSize(), value: Math.min(set.size, maxSize()), onInput: (v) => { set.size = v; saved.set('brushes', state.brushes); } }));
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(set.opacity * 100), onInput: (v) => { set.opacity = v / 100; saved.set('brushes', state.brushes); } }));
    parts.push(selectOf(PRESSURE, set.pressure, (v) => { set.pressure = v; saved.set('brushes', state.brushes); }, 'What the pen’s pressure changes, for this brush'));
    if (state.brush !== 'airbrush') {
      parts.push(slider('Smoothing', { min: 0, max: 100, value: Math.round(state.smoothing * 100), onInput: (v) => { state.smoothing = v / 100; saved.set('smoothing', state.smoothing); } }));
    }
  } else if (tool === 'eraser') {
    parts.push(slider('Size', { min: 1, max: maxSize(), value: Math.min(state.eraser.size, maxSize()), onInput: (v) => { state.eraser.size = v; saved.set('eraser', state.eraser); } }));
    parts.push(selectOf({ width: 'Pressure: width', none: 'Pressure: none' }, state.eraser.pressure === 'width' ? 'width' : 'none', (v) => { state.eraser.pressure = v; saved.set('eraser', state.eraser); }));
  } else if (tool === 'shapes') {
    const s = state.shape;
    const keep = () => saved.set('shape', s);
    parts.push(seg(SHAPES, s.kind, (k) => { s.kind = k; keep(); renderOptions(); }));
    if (s.kind === 'rect' || s.kind === 'ellipse') parts.push(seg({ outline: 'Outline', filled: 'Filled' }, s.filled ? 'filled' : 'outline', (k) => { s.filled = k === 'filled'; keep(); renderOptions(); }));
    parts.push(slider('Width', { min: 1, max: maxSize(), value: Math.min(s.size, maxSize()), onInput: (v) => { s.size = v; keep(); } }));
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(s.opacity * 100), onInput: (v) => { s.opacity = v / 100; keep(); } }));
  } else if (tool === 'fill') {
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(state.fillOpacity * 100), onInput: (v) => { state.fillOpacity = v / 100; saved.set('fillOpacity', state.fillOpacity); } }));
    parts.push(el('span', { className: 'note', textContent: 'Fills the area of the chosen layer alone.' }));
  } else if (tool === 'text') {
    parts.push(el('span', { className: 'note', textContent: 'Tap the board to add text, or tap a text to change it.' }));
    const up = el('button', { type: 'button', className: 'small', textContent: '+ Font' });
    up.addEventListener('click', () => $('fontInput').click());
    parts.push(up);
  } else if (tool === 'object') {
    const place = el('button', { type: 'button', className: 'small', textContent: '+ Picture' });
    place.addEventListener('click', () => $('pictureInput').click());
    parts.push(place);
    parts.push(el('span', { className: 'note', textContent: 'Tap a number to choose a layer. Drag to move, a corner to size, the top knob to turn; or two fingers on it.' }));
  } else if (tool === 'lasso') {
    parts.push(el('span', { className: 'note', textContent: 'Draw round an area: it becomes a new mask.' }));
  } else if (tool === 'eyedropper') {
    parts.push(el('span', { className: 'note', textContent: 'Tap the board to take the colour there.' }));
  } else if (tool === 'zoom') {
    parts.push(el('span', { className: 'note', textContent: 'Tap to zoom in, Alt-tap to zoom out. Pinch works with any tool.' }));
  }
  box.replaceChildren(...parts);
}

for (const b of document.querySelectorAll('.tool[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));

/* ---------- colour (D439): palette and recent, a full picker with hex, the eyedropper ---------- */

let hsv = P.rgbToHsv(P.hexToRgb(state.colour));

function setColour(hex, { remember = true } = {}) {
  state.colour = hex;
  hsv = P.rgbToHsv(P.hexToRgb(hex));
  $('colourChip').style.background = hex;
  saved.set('colour', hex);
  if (remember) {
    state.recent = P.rememberColour(state.recent, hex);
    saved.set('recent', state.recent);
  }
  drawPicker();
}

function swatchButtons(list) {
  return list.map((c) => {
    const b = el('button', { type: 'button', title: c });
    b.style.background = c;
    b.addEventListener('click', () => setColour(c));
    return b;
  });
}

function drawPicker() {
  if ($('colourPop').hidden) return;
  const sv = $('svSquare').getContext('2d');
  const { width: w, height: h } = $('svSquare');
  sv.fillStyle = P.rgbToHex(P.hsvToRgb(hsv[0], 1, 1));
  sv.fillRect(0, 0, w, h);
  const white = sv.createLinearGradient(0, 0, w, 0);
  white.addColorStop(0, '#fff');
  white.addColorStop(1, 'rgba(255,255,255,0)');
  sv.fillStyle = white;
  sv.fillRect(0, 0, w, h);
  const black = sv.createLinearGradient(0, 0, 0, h);
  black.addColorStop(0, 'rgba(0,0,0,0)');
  black.addColorStop(1, '#000');
  sv.fillStyle = black;
  sv.fillRect(0, 0, w, h);
  sv.strokeStyle = hsv[2] > 0.5 ? '#000' : '#fff';
  sv.beginPath();
  sv.arc(hsv[1] * w, (1 - hsv[2]) * h, 6, 0, Math.PI * 2);
  sv.stroke();
  const hue = $('hueBar').getContext('2d');
  const hw = $('hueBar').width;
  const grad = hue.createLinearGradient(0, 0, hw, 0);
  for (let i = 0; i <= 6; i += 1) grad.addColorStop(i / 6, P.rgbToHex(P.hsvToRgb(i * 60, 1, 1)));
  hue.fillStyle = grad;
  hue.fillRect(0, 0, hw, 16);
  hue.fillStyle = '#fff';
  hue.fillRect((hsv[0] / 360) * hw - 2, 0, 4, 16);
  $('palette').replaceChildren(...swatchButtons(P.PALETTE));
  $('recent').replaceChildren(...swatchButtons(state.recent));
  if (document.activeElement !== $('hexInput')) $('hexInput').value = state.colour;
}

function dragOn(canvas, onAt) {
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const at = (ev) => {
      const r = canvas.getBoundingClientRect();
      onAt(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
    };
    at(e);
    const move = (ev) => at(ev);
    const up = () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      state.recent = P.rememberColour(state.recent, state.colour);
      saved.set('recent', state.recent);
      drawPicker();
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
  });
}
dragOn($('svSquare'), (x, y) => {
  hsv = [hsv[0], x, 1 - y];
  const hex = P.rgbToHex(P.hsvToRgb(...hsv));
  state.colour = hex;
  $('colourChip').style.background = hex;
  saved.set('colour', hex);
  drawPicker();
});
dragOn($('hueBar'), (x) => {
  hsv = [x * 359.9, hsv[1] || 1, hsv[2] || 1];
  const hex = P.rgbToHex(P.hsvToRgb(...hsv));
  state.colour = hex;
  $('colourChip').style.background = hex;
  saved.set('colour', hex);
  drawPicker();
});
$('hexInput').addEventListener('change', () => {
  const v = $('hexInput').value.trim();
  const hex = v.startsWith('#') ? v : `#${v}`;
  if (/^#[0-9a-f]{6}$/i.test(hex)) setColour(hex.toLowerCase());
  else $('hexInput').value = state.colour;
});
$('colourChip').addEventListener('click', () => {
  const pop = $('colourPop');
  pop.hidden = !pop.hidden;
  const r = $('colourChip').getBoundingClientRect();
  pop.style.left = `${Math.min(window.innerWidth - 240, r.right + 8)}px`;
  pop.style.top = `${Math.max(8, Math.min(window.innerHeight - 380, r.top - 200))}px`;
  drawPicker();
});
$('colourDone').addEventListener('click', () => { $('colourPop').hidden = true; });
$('pickFromBoard').addEventListener('click', () => {
  $('colourPop').hidden = true;
  setTool('eyedropper');
});

function closePops() {
  $('colourPop').hidden = true;
  document.querySelector('.menu-pop')?.remove();
}

/* ---------- Layering (D439): rows, ticks, masks, dragging the order ---------- */

const thumbTimers = new Map();
function thumbSoon(layer) {
  clearTimeout(thumbTimers.get(layer.id));
  thumbTimers.set(layer.id, setTimeout(() => drawThumb(layer), 300));
}
function drawThumb(layer, canvas = document.querySelector(`.layer-row[data-id="${layer.id}"] canvas.thumb`)) {
  if (!canvas || !layer.canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const k = Math.min(canvas.width / layer.canvas.width, canvas.height / layer.canvas.height);
  const w = layer.canvas.width * k;
  const h = layer.canvas.height * k;
  ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

function renderList() {
  const list = $('layerList');
  const rows = [...state.layers].reverse().map((layer) => layerRow(layer));
  list.replaceChildren(...rows);
  for (const layer of state.layers) if (isPixels(layer)) drawThumb(layer);
}

function layerRow(layer) {
  const row = el('li', { className: `layer-row${layer.id === state.chosen ? ' chosen' : ''}` });
  row.dataset.id = layer.id;
  const grip = el('span', { className: 'grip', textContent: '≡', title: 'Drag to change the order' });
  const thumb = layer.kind === 'placement'
    ? el('span', { className: 'thumb', textContent: '' })
    : el('canvas', { className: 'thumb', width: 88, height: 88 });
  const name = el('button', { type: 'button', className: 'layer-name', textContent: layer.name || '(no name)', title: 'Tap to rename' });
  name.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.chosen !== layer.id) {
      choose(layer.id);
      return;
    }
    const input = el('input', { className: 'layer-name-input', value: layer.name });
    name.replaceWith(input);
    input.focus();
    input.select();
    const done = () => {
      const v = input.value.trim().slice(0, 200);
      if (v && v !== layer.name) setProps(layer, { name: v }, 'Rename');
      else renderList();
    };
    input.addEventListener('blur', done, { once: true });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); if (ev.key === 'Escape') { input.value = layer.name; input.blur(); } });
  });
  const head = el('div', { className: 'layer-head' }, [el('span', { className: 'layer-id', textContent: `#${layer.id}` }), name]);
  const main = el('div', { className: 'layer-main' }, [head]);
  if (layer.kind === 'mask') {
    const desc = el('input', { className: 'layer-desc', value: layer.description ?? '', placeholder: 'What is to happen here', title: 'Sent with the mask' });
    desc.addEventListener('click', (e) => e.stopPropagation());
    desc.addEventListener('change', () => setProps(layer, { description: desc.value.slice(0, 2000) }, 'Describe mask'));
    main.append(desc);
  } else if (layer.kind !== 'placement') {
    const opacity = el('input', { type: 'range', className: 'layer-opacity', min: 0, max: 100, value: Math.round(layer.opacity * 100), title: 'Opacity' });
    let from = null;
    opacity.addEventListener('pointerdown', (e) => { e.stopPropagation(); from = layer.opacity; });
    opacity.addEventListener('input', () => {
      if (from === null) from = layer.opacity;
      layer.opacity = Number(opacity.value) / 100;
      syncLayers();
    });
    opacity.addEventListener('change', () => {
      const to = Number(opacity.value) / 100;
      layer.opacity = from ?? to;
      from = null;
      setProps(layer, { opacity: to }, 'Opacity');
    });
    main.append(opacity);
  }
  const eye = el('button', { type: 'button', textContent: layer.visible ? '👁' : '◌', title: layer.visible ? 'Hide' : 'Show' });
  eye.addEventListener('click', (e) => { e.stopPropagation(); setProps(layer, { visible: !layer.visible }, layer.visible ? 'Hide' : 'Show'); });
  const tick = el('input', { type: 'checkbox', checked: layer.tick, title: 'Send to the model' });
  tick.addEventListener('click', (e) => e.stopPropagation());
  tick.addEventListener('change', () => setProps(layer, { tick: tick.checked }, tick.checked ? 'Tick' : 'Untick'));
  const side = el('div', { className: 'layer-side' }, [eye, tick]);
  if (layer.kind === 'mask') {
    const swatch = el('input', { type: 'color', className: 'swatch-btn', value: layer.color, title: 'The mask’s colour' });
    swatch.addEventListener('click', (e) => e.stopPropagation());
    swatch.addEventListener('change', () => recolourMask(layer, swatch.value));
    side.prepend(swatch);
  }
  const more = el('button', { type: 'button', textContent: '⋯', title: 'More' });
  more.addEventListener('click', (e) => { e.stopPropagation(); layerMenu(layer, more); });
  side.append(more);
  row.append(grip, thumb, main, side);
  row.addEventListener('click', () => choose(layer.id));
  dragRow(row, grip, layer);
  return row;
}

/** A mask's colour, changed: its pixels repainted in it, one step. */
function recolourMask(layer, colour) {
  const c = layer.canvas;
  const ctx = c.getContext('2d');
  const before = ctx.getImageData(0, 0, c.width, c.height);
  const oldColour = layer.color;
  ctx.save();
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.restore();
  const after = ctx.getImageData(0, 0, c.width, c.height);
  const put = (data, col) => {
    layer.color = col;
    ctx.putImageData(data, 0, 0);
    renderList();
    changed(layer);
  };
  put(after, colour);
  history.push({ label: 'Mask colour', undo: () => put(before, oldColour), redo: () => put(after, colour) });
}

function layerMenu(layer, anchor) {
  closePops();
  const menu = el('div', { className: 'popover menu-pop' });
  const item = (label, act) => {
    const b = el('button', { type: 'button', textContent: label });
    b.addEventListener('click', () => { menu.remove(); act(); });
    menu.append(b);
  };
  if (isPixels(layer)) item('↓ Download this layer', () => exportLayer(layer));
  item('Delete', () => deleteLayer(layer));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.right - 170)}px`;
  menu.style.top = `${Math.min(window.innerHeight - 100, r.bottom + 4)}px`;
  setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) menu.remove(); }, { once: true }), 0);
}

/** Drag ≡ up or down to change the order a layer is drawn in. */
function dragRow(row, grip, layer) {
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    row.classList.add('dragging');
    const rows = () => [...$('layerList').children];
    const move = (ev) => {
      const over = rows().find((r) => {
        const b = r.getBoundingClientRect();
        return r !== row && ev.clientY >= b.top && ev.clientY <= b.bottom;
      });
      if (!over) return;
      const b = over.getBoundingClientRect();
      if (ev.clientY < b.top + b.height / 2) over.before(row);
      else over.after(row);
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      row.classList.remove('dragging');
      // The list is top first; the layers are bottom first.
      const shown = rows().map((r) => r.dataset.id);
      const to = state.layers.length - 1 - shown.indexOf(layer.id);
      moveLayer(state.layers.indexOf(layer), to);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
}

/* ---------- export (D439): a PNG on the device, kept in Manage → Image under Layer ---------- */

function flatten(layers) {
  const c = makeCanvas(state.width, state.height);
  const ctx = c.getContext('2d');
  for (const layer of layers) {
    ctx.save();
    ctx.setTransform(...G.matrixOf(layer));
    ctx.globalAlpha = layer.kind === 'mask' ? 1 : layer.opacity;
    ctx.drawImage(layer.canvas, 0, 0);
    ctx.restore();
  }
  return c;
}

async function download(canvas, name) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    note('The picture could not be made: it may be larger than this device can hold.');
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  try {
    await api.saveExport(state.id, name, blob);
  } catch (err) {
    note(`Downloaded, but not kept in Manage → Image: ${err.message}`);
  }
}

const safeName = (s) => String(s || 'drawboard').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'drawboard';

function exportBoard() {
  const shown = state.layers.filter((l) => isPixels(l) && l.visible && l.kind !== 'mask');
  download(flatten(shown), `${safeName(state.title)}.png`);
}

function exportLayer(layer) {
  download(flatten([layer]), `${safeName(state.title)} #${layer.id} ${safeName(layer.name)}.png`);
}

/* ---------- undo, keys ---------- */

function doUndo() {
  const step = history.undo();
  if (step) note(`Undone: ${step.label}`, 1200);
}
function doRedo() {
  const step = history.redo();
  if (step) note(`Redone: ${step.label}`, 1200);
}
$('undo').addEventListener('click', doUndo);
$('redo').addEventListener('click', doRedo);

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && key === 'z') {
    e.preventDefault();
    if (e.shiftKey) doRedo();
    else doUndo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && key === 'y') {
    e.preventDefault();
    doRedo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (key === ' ') {
    spaceHeld = true;
    stage.style.cursor = 'grab';
    e.preventDefault();
    return;
  }
  if (TOOL_KEYS[key]) {
    setTool(TOOL_KEYS[key]);
    return;
  }
  if (key === '[' || key === ']') {
    const k = key === ']' ? 1.2 : 1 / 1.2;
    const set = state.tool === 'eraser' ? state.eraser : (state.tool === 'shapes' ? state.shape : state.brushes[state.brush]);
    set.size = Math.max(1, Math.min(maxSize(), Math.round(set.size * k) || 1));
    renderOptions();
  }
});
document.addEventListener('keyup', (e) => {
  if (e.key === ' ') {
    spaceHeld = false;
    setTool(state.tool);
  }
});

/* ---------- the side ---------- */

function setTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const p of document.querySelectorAll('.pane')) p.classList.toggle('active', p.dataset.pane === name);
  saved.set('tab', name);
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setTab(t.dataset.tab));
$('sideToggle').addEventListener('click', () => {
  $('app').classList.toggle('side-hidden');
  setTimeout(applyView, 0);
});
// On a phone the side is a drawer over the board: ✕, or a touch on the board, folds it away.
const phone = window.matchMedia('(max-width: 760px)');
$('sideClose').addEventListener('click', () => $('app').classList.add('side-hidden'));
stage.addEventListener('pointerdown', () => { if (phone.matches) $('app').classList.add('side-hidden'); }, { capture: true });

$('addLayer').addEventListener('click', addPaintLayer);
$('addMask').addEventListener('click', () => {
  const mask = newMask();
  addLayers([mask], 'Add mask');
});
$('placePicture').addEventListener('click', () => $('pictureInput').click());
$('pictureInput').addEventListener('change', async () => {
  const file = $('pictureInput').files?.[0];
  $('pictureInput').value = '';
  if (file) await placePicture(file);
});
$('exportBoard').addEventListener('click', exportBoard);
$('zoomIn').addEventListener('click', () => zoomBy(1.25));
$('zoomOut').addEventListener('click', () => zoomBy(0.8));
$('zoomFit').addEventListener('click', fit);
$('zoomOne').addEventListener('click', () => {
  const r = stage.getBoundingClientRect();
  state.view = G.zoomAbout(state.view, 1 / state.view.zoom, [r.width / 2, r.height / 2]);
  fitted = false;
  applyView();
});
$('textOk').addEventListener('click', confirmText);
$('textCancel').addEventListener('click', () => { $('textPop').hidden = true; textEditing = null; });
$('fontUpload').addEventListener('click', () => $('fontInput').click());
$('fontInput').addEventListener('change', async () => {
  const file = $('fontInput').files?.[0];
  $('fontInput').value = '';
  if (!file) return;
  try {
    const font = await api.uploadFont(file.name, file);
    await loadFont(font);
    note(`${font.name} is offered on every board.`);
    if (!$('textPop').hidden) fontsOptions($('textFont'), font.name);
  } catch (err) {
    note(`The font was not kept: ${err.message}`);
  }
});

async function loadFont(font) {
  const family = `${font.name}`;
  if (state.fonts.some((f) => f.family === family)) return;
  try {
    const face = new FontFace(family, `url(${api.fontUrl(font.file)})`);
    await face.load();
    document.fonts.add(face);
    state.fonts.push({ family, label: font.name });
  } catch {
    note(`${font.name} could not be read as a font.`);
  }
}

window.addEventListener('resize', () => (fitted ? fit() : applyView()));
new ResizeObserver(() => (fitted ? fit() : applyView())).observe(stage);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && (boardDirty || dirtyLayers.size)) {
    clearTimeout(saveTimer);
    save();
  }
});
window.addEventListener('beforeunload', (e) => {
  if (boardDirty || dirtyLayers.size || saving) {
    save();
    e.preventDefault();
  }
});

/* ---------- what goes to the model (D441): each ticked layer, at the board's size ---------- */

/**
 * A ticked layer as the model is given it, kept as the board changes: a
 * picture layer as it sits on the board; a drawn mask as `mask_image` takes
 * one (transparent where the picture may change) and as a black-and-white
 * guide (white there); the placement mask as outlines and numbers on white.
 */
function sendRenders(layer) {
  const W = state.width;
  const H = state.height;
  if (layer.kind === 'placement') return [[`${layer.id}-placement.png`, placementPicture()]];
  const flat = flatten([layer]);
  if (layer.kind !== 'mask') return [[`${layer.id}.png`, flat]];
  const mask = makeCanvas(W, H);
  const m = mask.getContext('2d');
  m.fillStyle = '#fff';
  m.fillRect(0, 0, W, H);
  m.globalCompositeOperation = 'destination-out';
  m.drawImage(flat, 0, 0);
  const white = makeCanvas(W, H);
  const w = white.getContext('2d');
  w.drawImage(flat, 0, 0);
  w.globalCompositeOperation = 'source-in';
  w.fillStyle = '#fff';
  w.fillRect(0, 0, W, H);
  const guide = makeCanvas(W, H);
  const g = guide.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.drawImage(white, 0, 0);
  return [[`${layer.id}-mask.png`, mask], [`${layer.id}-guide.png`, guide]];
}

/** The placement mask as a picture: each placed layer's outline and number, on white. */
function placementPicture() {
  const W = state.width;
  const H = state.height;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  const line = Math.max(3, Math.round(Math.max(W, H) / 300));
  const size = Math.max(24, Math.round(Math.max(W, H) / 22));
  for (const l of state.layers.filter((x) => x.kind === 'image' || x.kind === 'text')) {
    const pts = G.corners(l);
    ctx.strokeStyle = '#ff9500';
    ctx.lineWidth = line;
    ctx.beginPath();
    ctx.moveTo(...pts[0]);
    for (const q of pts.slice(1)) ctx.lineTo(...q);
    ctx.closePath();
    ctx.stroke();
    ctx.font = `700 ${size}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.lineWidth = Math.max(4, size / 6);
    ctx.strokeStyle = '#fff';
    ctx.strokeText(String(numberOf(l)), pts[0][0] + line * 2, pts[0][1] + line * 2);
    ctx.fillStyle = '#ff9500';
    ctx.fillText(String(numberOf(l)), pts[0][0] + line * 2, pts[0][1] + line * 2);
  }
  return c;
}

/** Saved after the board, which says what is ticked: renders for what changed. */
async function saveSends(id) {
  const placement = state.layers.find((l) => l.kind === 'placement');
  // The placement mask follows every placed layer, so it is drawn again with each save.
  if (placement?.tick) sendDirty.add(placement.id);
  const ids = [...sendDirty];
  sendDirty.clear();
  for (const lid of ids) {
    const layer = layerById(lid);
    if (!layer?.tick) continue;
    for (const [name, canvas] of sendRenders(layer)) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) continue;
      try {
        await api.saveSend(id, name, blob);
      } catch (err) {
        if (err.code !== 'not_ticked') throw err;
      }
    }
  }
}

/* ---------- the model's actions on the board (D441) ---------- */

let syncing = false;

/** The Tray and the model's actions, read again from the agent. */
async function syncFromAgent() {
  if (!state.id || syncing) return;
  syncing = true;
  try {
    const data = await api.board(state.id);
    state.tray = data.tray ?? [];
    renderTray();
    if ((data.ops ?? []).some((op) => op.n > state.opsSeen)) await applyOps(data.ops);
  } catch (err) {
    status(`Not read: ${err.message}`, true);
  } finally {
    syncing = false;
  }
}

/**
 * A change the agent applied to the board itself (D452), taken here with its
 * final values: one already in the board (it was closed then) changes
 * nothing, but a mask's colour is painted again, since its pixels may still
 * be in the old one.
 */
async function applyChange(op) {
  if (op.op === 'layer') {
    const layer = layerById(op.id);
    if (!layer) return;
    const { color, ...props } = op.props ?? {};
    const changes = Object.fromEntries(Object.entries(props).filter(([k, v]) => layer[k] !== v));
    if (Object.keys(changes).length) setProps(layer, changes, 'Changed by the model');
    if (color && layer.kind === 'mask') recolourMask(layer, color);
    // New words, font, size or colour: drawn again here, which measures them (D452).
    if (props.text && layer.kind === 'text') {
      await fillPixels(layer);
      syncLayers();
      renderFrame();
      renderTags();
      changed(layer);
    }
  } else if (op.op === 'move') {
    const layer = layerById(op.id);
    if (!layer) return;
    const rest = state.layers.filter((l) => l !== layer);
    let at = null;
    if (op.to === 'top') at = rest.filter((l) => l.kind !== 'placement').length;
    else if (op.to === 'bottom') at = 0;
    else {
      const other = layerById(op.of);
      if (other) at = rest.indexOf(other) + (op.to === 'above' ? 1 : 0);
    }
    if (at !== null) moveLayer(state.layers.indexOf(layer), at);
  } else if (op.op === 'delete') {
    const layer = layerById(op.id);
    if (layer) deleteLayer(layer);
  } else if (op.op === 'generator') {
    const at = state.sections.findIndex((g) => g.id === op.id);
    if (op.action === 'remove') {
      if (at >= 0) state.sections.splice(at, 1);
    } else if (at >= 0) state.sections[at] = { ...op.generator };
    else state.sections.push({ ...op.generator });
    renderSections();
    postBoardInfo();
  } else if (op.op === 'size') {
    if (op.width !== state.width || op.height !== state.height) resizeBoard(op.width, op.height);
  } else if (op.op === 'add') {
    await applyAdd(op);
  }
}

/** A layer the agent made has pixels only the page can draw: a text layer's words, a Tray picture (D452). */
const needsPixels = (l) => (l.kind === 'text' && l.text) || (l.kind === 'image' && l.from?.tray);

/** Draw such a layer's pixels: text measured and drawn, its centre kept; a picture from the Tray. */
async function fillPixels(layer) {
  if (layer.kind === 'text' && layer.text) {
    const before = G.centreOf(layer);
    const made = await renderText(layer);
    Object.assign(layer, { canvas: made.canvas, w: made.w, h: made.h });
    const after = G.centreOf(layer);
    layer.x += before[0] - after[0];
    layer.y += before[1] - after[1];
  } else if (layer.kind === 'image' && layer.from?.tray) {
    const bitmap = await createImageBitmap(await api.trayPicture(state.id, layer.from.tray));
    if (!layer.canvas) layer.canvas = makeCanvas(layer.w, layer.h);
    layer.canvas.getContext('2d').drawImage(bitmap, 0, 0, layer.w, layer.h);
    bitmap.close?.();
  }
}

/** A layer this page made under an id the agent has just given: it takes the next one. */
function renumber(layer) {
  const old = layer.id;
  layer.id = nextLayerId();
  for (const set of [dirtyLayers, sendDirty]) if (set.delete(old)) set.add(layer.id);
  if (state.chosen === old) state.chosen = layer.id;
}

/**
 * Layers the agent added (D452), with its ids, where it put them: above
 * `above`, or on top under the placement mask. One already here (the board
 * was read after) is left; the board takes the size the first picture gave.
 */
async function applyAdd(op) {
  const metas = op.layers ?? [];
  if (!metas.length || metas.every((m) => layerById(m.id)?.kind === m.kind)) return;
  state.nextId = Math.max(state.nextId, ...metas.map((m) => numberOf(m) + 1));
  for (const m of metas) {
    const clash = layerById(m.id);
    if (clash && clash.kind !== m.kind) renumber(clash);
  }
  if (op.size && (op.size.width !== state.width || op.size.height !== state.height)) resizeBoard(op.size.width, op.size.height);
  if (op.size || metas.some((m) => m.kind === 'text' || m.kind === 'image')) state.sized = true;
  const made = [];
  for (const m of metas) {
    if (layerById(m.id)) continue;
    if (m.kind === 'placement' && state.layers.some((l) => l.kind === 'placement')) continue;
    const layer = { ...m };
    if (m.kind !== 'placement') {
      layer.canvas = makeCanvas(m.w, m.h);
      await fillPixels(layer);
    }
    made.push(layer);
  }
  if (!made.length) return;
  const pixels = made.filter((l) => l.kind !== 'placement');
  const placement = made.filter((l) => l.kind === 'placement');
  const redraw = () => {
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    renderOptions();
  };
  const put = () => {
    const other = op.above ? layerById(op.above) : null;
    const at = other && other.kind !== 'placement' ? state.layers.indexOf(other) + 1 : state.layers.filter((l) => l.kind !== 'placement').length;
    state.layers.splice(at, 0, ...pixels);
    state.layers.push(...placement);
    redraw();
    for (const l of pixels) changed(l);
    changed();
  };
  const take = () => {
    state.layers = state.layers.filter((l) => !made.includes(l));
    if (!layerById(state.chosen)) state.chosen = state.layers.filter(isPixels).at(-1)?.id ?? null;
    redraw();
    changed();
  };
  put();
  history.push({ label: 'Added by the model', undo: take, redo: put });
  note(`The model added ${pixels.map((l) => `#${l.id}`).join(', ')}.`);
}

/** Apply what the model did (`board_place`, `board_tick`, D452's changes), each a step the canvas's undo can take back. */
async function applyOps(ops) {
  const fresh = ops.filter((op) => op.n > state.opsSeen).sort((a, b) => a.n - b.n);
  for (const op of fresh) {
    try {
      if (op.op === 'place') {
        const bitmap = await createImageBitmap(await api.trayPicture(state.id, op.tray));
        await placeBitmap(bitmap, op.name || 'Picture', { label: 'Placed by the model' });
        note(`The model placed ${op.name || 'a picture'} on the board.`);
      } else if (op.op === 'tick') {
        for (const lid of op.ids ?? []) {
          const layer = layerById(lid);
          if (layer && layer.tick !== (op.tick === true)) setProps(layer, { tick: op.tick === true }, op.tick ? 'Ticked by the model' : 'Unticked by the model');
        }
      } else if (op.op === 'draw') {
        const drawn = await applyDraw(op);
        api.opResult(state.id, op.n, { ok: true, drawn }).catch(() => {});
        note(`The model drew on #${op.layer}.`);
      } else if (op.op === 'export') {
        await applyExport(op);
      } else {
        await applyChange(op);
      }
    } catch (err) {
      note(`What the model asked of the board could not be done: ${err.message}`);
      // The chat's call waiting on it hears why (D454).
      if (op.op === 'draw' || op.op === 'export') api.opResult(state.id, op.n, { ok: false, error: err.message }).catch(() => {});
    }
    state.opsSeen = Math.max(state.opsSeen, op.n);
  }
  if (fresh.length) changed(null, { urgent: true });
}

// Looked at every few seconds while the board is open: a picture made, an action asked.
setInterval(async () => {
  if (!state.id || document.visibilityState !== 'visible') return;
  try {
    const seen = await api.status(state.id);
    const now = JSON.stringify(seen);
    // Actions this page has not taken (D454): also the ones queued before its
    // first look here, which a change of status alone would never show (the
    // board opened hidden, or the chat acted while it was loading).
    const unseen = seen.opsPending > 0 && seen.opsNext - 1 > state.opsSeen;
    if ((lastStatus !== null && now !== lastStatus) || unseen) await syncFromAgent();
    lastStatus = now;
  } catch { /* the next look */ }
}, 3000);

/* ---------- the chat beside the board (D441) ---------- */

const frame = $('chatFrame');
const toChat = (message) => frame.contentWindow?.postMessage(message, location.origin);

/** What goes with the next message, for the chips under the chat's text box. */
function postBoardInfo() {
  toChat({
    type: 'aida-board',
    summary: {
      exists: true,
      ticked: state.layers.filter((l) => l.tick).length,
      sections: state.sections.filter((x) => x.on && x.model).map((x) => ({ id: x.id, name: x.name, model: x.model, count: x.count })),
    },
  });
}

window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
  const m = event.data ?? {};
  if (m.type === 'aida-ready') postBoardInfo();
  else if (m.type === 'aida-session' && typeof m.id === 'string' && m.id !== state.id && m.id !== openingId) {
    // Another conversation chosen in the chat: its board.
    openBoard(m.id).catch((err) => status(`Not opened: ${err.message}`, true));
  } else if (m.type === 'aida-section-off') {
    const sec = state.sections.find((x) => x.id === m.id);
    if (sec) {
      sec.on = false;
      renderSections();
      sectionsChanged();
      note(`${sec.name} is off.`);
    }
  } else if (m.type === 'aida-section-open') {
    setTab('generator');
    const card = document.querySelector(`.section-card[data-id="${m.id}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    card?.classList.add('found');
    setTimeout(() => card?.classList.remove('found'), 1500);
  } else if (m.type === 'aida-not-found') {
    note('That picture is further up the chat than it shows: scroll up in Conversation.');
  }
});

/** The visible layers as one picture, attached to the message being written (D439), and kept under Layer. */
async function boardToChat() {
  const shown = state.layers.filter((l) => isPixels(l) && l.visible && l.kind !== 'mask');
  const canvas = flatten(shown);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    note('The picture could not be made: it may be larger than this device can hold.');
    return;
  }
  const name = `${safeName(state.title)}.png`;
  toChat({ type: 'aida-attach', file: new File([blob], name, { type: 'image/png' }) });
  setTab('conversation');
  if (phone.matches) $('app').classList.remove('side-hidden');
  api.saveExport(state.id, name, blob).catch(() => {});
}
$('boardToChat').addEventListener('click', boardToChat);

/* ---------- Generator (D439, D441): sections, each its own image model ---------- */

const paramsCache = new Map();
function paramsFor(model) {
  const key = `${model.provider}::${model.model}`;
  if (!paramsCache.has(key)) paramsCache.set(key, api.params(model.provider, model.model).catch((err) => ({ rows: [], error: err.message })));
  return paramsCache.get(key);
}

function sectionsChanged() {
  changed(null, { urgent: true });
  renderSectionTotal();
  postBoardInfo();
}

function renderSectionTotal() {
  const on = state.sections.filter((x) => x.on && x.model);
  const total = on.reduce((n, x) => n + x.count, 0);
  $('sectionTotal').textContent = on.length ? `${total} picture${total === 1 ? '' : 's'} a time` : 'No generator is on';
}

/** A new generator's id: `g1`, `g2`… (D452), never one the board holds. */
function sectionId() {
  let n = state.sections.length + 1;
  while (state.sections.some((x) => x.id === `g${n}`)) n += 1;
  return `g${n}`;
}

function addSection(model = null) {
  const id = sectionId();
  state.sections.push({ id, name: `Generator ${id.slice(1)}`, on: true, model, prompt: '', params: {}, count: 1 });
}

/** A new board's first generator: the conversation's Settings → Image model, 1 picture, no prompt (D439). */
function seedSection() {
  const image = state.media?.image ?? {};
  const choices = state.media?.choices?.image ?? [];
  const chosen = image.chosen && image.chosen !== 'off' ? image.chosen : null;
  const own = image.offered && image.model ? { provider: image.provider, model: image.model } : null;
  const listed = (m) => m && choices.some((c) => c.provider === m.provider && c.model === m.model);
  const model = [chosen, own].find(listed) ?? (choices[0] ? { provider: choices[0].provider, model: choices[0].model } : null);
  // Kept in the page until something on the board changes: opening a
  // conversation here is not enough to give it a board.
  addSection(model);
}

function renderSections() {
  $('sectionList').replaceChildren(...state.sections.map(sectionCard));
  renderSectionTotal();
}

function sectionCard(sec) {
  const card = el('div', { className: 'section-card' });
  card.dataset.id = sec.id;
  const on = el('input', { type: 'checkbox', checked: sec.on, title: 'On: draws with each Send' });
  on.addEventListener('change', () => { sec.on = on.checked; sectionsChanged(); });
  const name = el('input', { className: 'section-name', value: sec.name, maxLength: 80, title: 'Its name, as the model calls it' });
  name.addEventListener('change', () => { sec.name = name.value.trim() || sec.name; name.value = sec.name; sectionsChanged(); });
  const remove = el('button', { type: 'button', className: 'small', textContent: '✕', title: 'Remove this generator' });
  remove.addEventListener('click', () => { state.sections = state.sections.filter((x) => x !== sec); renderSections(); sectionsChanged(); });
  const id = el('span', { className: 'layer-id', textContent: `#${sec.id}`, title: 'Its id, as the model names it' });
  const head = el('div', { className: 'section-head' }, [on, id, name, remove]);

  const choices = state.media?.choices?.image ?? [];
  const model = el('select', { className: 'section-model', title: 'Its image model: any picture model ticked on a key' });
  model.append(el('option', { value: '', textContent: choices.length ? 'Choose an image model' : 'No picture model is ticked on a key' }));
  for (const c of choices) model.append(el('option', { value: `${c.provider}::${c.model}`, textContent: `${c.model} · ${c.label}` }));
  const key = sec.model ? `${sec.model.provider}::${sec.model.model}` : '';
  if (key && !choices.some((c) => `${c.provider}::${c.model}` === key)) model.append(el('option', { value: key, textContent: `${sec.model.model} · no longer ticked` }));
  model.value = key;
  model.addEventListener('change', () => {
    const c = choices.find((x) => `${x.provider}::${x.model}` === model.value);
    sec.model = c ? { provider: c.provider, model: c.model } : null;
    sec.params = {};
    sec.count = 1;
    renderSections();
    sectionsChanged();
  });

  const params = el('div', { className: 'section-params' });
  if (sec.model) fillParams(params, sec);
  const prompt = el('textarea', {
    className: 'section-prompt',
    rows: 3,
    value: sec.prompt,
    placeholder: 'This generator’s prompt: a style, a subject, what to keep. The model reads it and writes the prompt it sends.',
  });
  prompt.addEventListener('change', () => { sec.prompt = prompt.value.slice(0, 4000); sectionsChanged(); });
  card.append(head, model, params, prompt);
  return card;
}

async function fillParams(box, sec) {
  const { rows = [], error } = await paramsFor(sec.model);
  if (error) {
    box.replaceChildren(el('span', { className: 'note', textContent: `Its parameters could not be read: ${error}` }));
    return;
  }
  box.replaceChildren(...rows.map((row) => {
    const select = el('select', { title: row.note ?? '' });
    if (row.name === 'count') {
      for (const v of row.values) select.append(el('option', { value: v, textContent: `${v} picture${v === '1' ? '' : 's'}` }));
      select.value = String(sec.count);
      select.addEventListener('change', () => { sec.count = Number(select.value) || 1; sectionsChanged(); });
    } else {
      select.append(el('option', { value: '', textContent: `Default (${row.default})` }));
      for (const v of row.values) if (!/^up to|^a PNG|–/.test(v)) select.append(el('option', { value: v, textContent: v }));
      const cur = sec.params[row.name];
      select.value = cur === true ? 'on' : (cur === false ? 'off' : (cur ?? ''));
      select.addEventListener('change', () => {
        const v = select.value;
        if (!v) delete sec.params[row.name];
        else sec.params[row.name] = row.name === 'transparent_background' ? v === 'on' : v;
        sectionsChanged();
      });
    }
    return el('label', { className: 'section-param' }, [el('span', { textContent: row.label }), select]);
  }));
}

$('addSection').addEventListener('click', () => {
  const choices = state.media?.choices?.image ?? [];
  addSection(choices[0] ? { provider: choices[0].provider, model: choices[0].model } : null);
  renderSections();
  sectionsChanged();
});

/* ---------- the Tray (D439, D441): every picture made for the board ---------- */

const trayUrls = new Map();
function trayUrl(p) {
  const key = `${state.id}:${p.n}`;
  if (!trayUrls.has(key)) {
    trayUrls.set(key, api.trayPicture(state.id, p.n).then((blob) => URL.createObjectURL(blob)).catch(() => null));
  }
  return trayUrls.get(key);
}

function renderTray() {
  const box = $('trayList');
  const pictures = [...(state.tray ?? [])].sort((a, b) => b.n - a.n);
  if (!pictures.length) {
    box.replaceChildren(el('p', { className: 'note', textContent: 'Nothing made for this board yet. Ask in Conversation for a picture: every generator that is on draws it.' }));
    return;
  }
  const sends = new Map();
  for (const p of pictures) {
    const k = p.send ?? p.at;
    if (!sends.has(k)) sends.set(k, []);
    sends.get(k).push(p);
  }
  box.replaceChildren(...[...sends].map(([at, list]) => {
    const head = el('div', { className: 'tray-head' }, [
      el('strong', { textContent: new Date(at).toLocaleString() }),
      el('span', { className: 'note', textContent: list[0].message ? `“${list[0].message.slice(0, 160)}”` : '' }),
    ]);
    const ordered = list.sort((a, b) => String(a.section ?? '').localeCompare(String(b.section ?? '')) || a.n - b.n);
    return el('section', { className: 'tray-send' }, [head, el('div', { className: 'tray-grid' }, ordered.map(trayTile))]);
  }));
}

function trayTile(p) {
  const img = el('img', { className: 'tray-img', alt: p.name ?? `Picture ${p.n}` });
  trayUrl(p).then((url) => { if (url) img.src = url; else img.alt = 'No longer in Downloads'; });
  const cost = typeof p.cost === 'number' && Number.isFinite(p.cost) ? `$${p.cost.toFixed(3)}` : null;
  const facts = el('div', { className: 'tray-facts' }, [
    el('div', { textContent: [`#ti${p.n}`, p.generator ? `#${p.generator} ${p.section ?? ''}`.trim() : (p.section ?? 'No generator'), p.model].filter(Boolean).join(' · ') }),
    el('div', { className: 'note', textContent: [p.width && p.height ? `${p.width}×${p.height}` : null, p.seconds ? `${p.seconds} s` : null, cost].filter(Boolean).join(' · ') }),
  ]);
  const prompt = el('details', { className: 'tray-prompt' }, [el('summary', { textContent: 'Prompt used' }), el('p', { textContent: p.prompt || '(not recorded)' })]);
  const refs = el('div', { className: 'tray-refs' }, (p.references ?? []).map((id) => {
    const layer = layerById(id);
    const chip = el('span', { className: 'tray-ref', title: layer ? `#${id} ${layer.name}` : `#${id}, no longer on the board` });
    if (layer?.canvas) {
      const t = el('canvas', { width: 40, height: 40 });
      drawThumb(layer, t);
      chip.append(t);
    }
    chip.append(el('span', { textContent: `#${id}` }));
    return chip;
  }));
  const add = el('button', { type: 'button', className: 'small', textContent: '+ Add to layering' });
  add.addEventListener('click', async () => {
    try {
      const bitmap = await createImageBitmap(await api.trayPicture(state.id, p.n));
      await placeBitmap(bitmap, p.section ? `${p.section} ${p.n}` : `Picture ${p.n}`, { label: 'Add to layering' });
      setTab('layering');
    } catch (err) {
      note(`Not added: ${err.message}`);
    }
  });
  const go = el('button', { type: 'button', className: 'small', textContent: '↪ Go to chat' });
  go.addEventListener('click', () => {
    setTab('conversation');
    toChat({ type: 'aida-scroll', stored: p.stored });
  });
  const more = el('button', { type: 'button', className: 'small', textContent: '⋯', title: 'More' });
  more.addEventListener('click', () => trayMenu(p, more));
  img.addEventListener('click', async () => {
    const url = await trayUrl(p);
    if (url) window.open(url, '_blank');
  });
  return el('figure', { className: 'tray-tile' }, [img, facts, prompt, refs, el('div', { className: 'tray-acts' }, [add, go, more])]);
}

function trayMenu(p, anchor) {
  closePops();
  const menu = el('div', { className: 'popover menu-pop' });
  const item = (label, act) => {
    const b = el('button', { type: 'button', textContent: label });
    b.addEventListener('click', () => { menu.remove(); act(); });
    menu.append(b);
  };
  item('Open large', async () => { const url = await trayUrl(p); if (url) window.open(url, '_blank'); });
  item('↓ Download', async () => {
    const url = await trayUrl(p);
    if (!url) return;
    const a = el('a', { href: url, download: p.name || `picture-${p.n}.png` });
    document.body.append(a);
    a.click();
    a.remove();
  });
  item('Remove from the Tray', async () => {
    try {
      await api.removeTray(state.id, p.n);
      state.tray = state.tray.filter((x) => x.n !== p.n);
      renderTray();
      note('Removed from the Tray; it is still in Manage → Image and Downloads.');
    } catch (err) {
      note(`Not removed: ${err.message}`);
    }
  });
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.right - 190)}px`;
  menu.style.top = `${Math.min(window.innerHeight - 140, r.bottom + 4)}px`;
  setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) menu.remove(); }, { once: true }), 0);
}

/* ---------- start ---------- */

async function start() {
  // A phone opens with the side folded away: the board keeps the screen (D439).
  if (phone.matches) $('app').classList.add('side-hidden');
  setTab(saved.get('tab', 'layering'));
  setColour(state.colour, { remember: false });
  setTool('brush');
  try {
    const { fonts } = await api.fonts();
    await Promise.all(fonts.map(loadFont));
  } catch { /* the built-in faces still */ }
  const sessions = await loadSessions();
  const asked = new URL(location.href).searchParams.get('c');
  let id = asked && sessions.some((s) => s.id === asked) ? asked : null;
  if (!id) {
    try {
      const { id: last } = await api.lastBoard();
      if (last && sessions.some((s) => s.id === last)) id = last;
    } catch { /* the newest, below */ }
  }
  id ??= sessions[0]?.id ?? null;
  if (!id) {
    sessionNote('No conversation yet: start one in the side panel, and its board opens here.');
    status('No board');
    setTab('conversation');
    return;
  }
  // The chat, alone, beside the board (D441): it opens this conversation, and its picker chooses the board.
  $('chatFrame').src = `/?embed=board&c=${encodeURIComponent(id)}`;
  try {
    await openBoard(id);
  } catch (err) {
    status(`Not opened: ${err.message}`, true);
  }
}

start();
