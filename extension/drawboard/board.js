import { getStroke } from '../vendor/perfect-freehand.js';
import { api } from './api.js';
import { createAsking } from './asking.js';
import { createCreate } from './create.js';
import * as G from './geometry.js';
import { History } from './history.js';
import { drawIcons, fill, icon } from './look.js';
import { createMaking, drawerKey } from './making.js';
import * as P from './paint.js';
import { cleanScene } from './scene.js';
import { createShown } from './shown.js';
import { createSplit } from './split.js';
import * as S from './svg.js';
import { SvgError, readSvg, svgImage, svgWords, vectorNode } from './svgin.js';
import { createThreeD } from './three-d.js';
import { createGuides } from './rulers.js';
import { startTips } from './tips.js';
import { createDrops } from './drag.js';
import * as T from './tree.js';

/**
 * The drawboard (D440): a layered canvas for a pen and fingers first, in
 * Chrome on an iPad or a Samsung tablet, and a mouse workable on the PC.
 *
 * Each layer is an element of its own size, placed on the board by a CSS
 * matrix: a `<canvas>` of pixels, or an `<svg>` for text, shapes and what is
 * read from an SVG (D622), so those stay sharp at any zoom. A group is a box
 * round its layers' elements, and has no place of its own. The board is placed
 * on the screen by the view (zoom and pan, the view only). A stroke is drawn on a scratch canvas laid over its layer with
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
drawIcons();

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
  // Bottom first, each group straight after what it holds (D622).
  layers: [],
  levels: 3,
  // 3D's settings, lamps and view (D622).
  scene: cleanScene(null),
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
const isPixels = T.hasPixels;
/** Anything but the placement mask: a layer, or a group of them. */
const isLayer = (layer) => Boolean(layer) && layer.kind !== 'placement';
const isMask = (layer) => layer.kind === 'mask';
const VECTOR = new Set(['text', 'shape', 'vector']);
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
    name: fields.name ?? (kind === 'group' ? 'Group' : `Layer ${numberOf({ id })}`),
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
  if (isPixels(layer)) layer.canvas = makeCanvas(layer.w, layer.h);
  else Object.assign(layer, { w: 0, h: 0 });
  return layer;
}

/** What shows a layer: its pixels, its SVG, or the box a group's layers are in. */
function nodeOf(layer) {
  if (layer.kind === 'group') {
    layer.node ??= el('div', { className: 'group' });
    return layer.node;
  }
  return VECTOR.has(layer.kind) && layer.node ? layer.node : layer.canvas;
}

/** A group's elements (or the board's) as its layers are, in order. */
function fillNode(box, parent) {
  const kids = T.childrenOf(state.layers, parent).filter(isLayer);
  const want = kids.map(nodeOf);
  const have = [...box.children].filter((c) => !c.classList.contains('live'));
  if (want.length !== have.length || want.some((c, i) => c !== have[i])) {
    for (const c of have) c.remove();
    box.append(...want);
  }
  for (const kid of kids) if (T.isGroup(kid)) fillNode(nodeOf(kid), kid.id);
}

/** Each layer's element in its group, in order, placed by its matrix; a mask half see-through (D439). */
function syncLayers() {
  fillNode(layersEl, null);
  for (const layer of state.layers) {
    if (!isLayer(layer)) continue;
    const { style } = nodeOf(layer);
    style.opacity = isMask(layer) ? '0.5' : String(layer.opacity);
    style.display = layer.visible ? '' : 'none';
    if (T.isGroup(layer)) continue;
    style.width = `${layer.w}px`;
    style.height = `${layer.h}px`;
    style.transform = G.cssMatrix(G.matrixOf(layer));
  }
  renderPlacement();
  three.soon();
  create.changed();
}

/** Everything that shows the layers, drawn again. */
function redraw() {
  syncLayers();
  renderList();
  renderFrame();
  renderTags();
  renderOptions();
}

/** A layer's four corners on the board; a group's are the box round all it holds. Null for an empty one. */
function cornersOf(layer) {
  if (!T.isGroup(layer)) return G.corners(layer);
  const all = T.leavesOf(state.layers, layer).filter((l) => !isMask(l));
  const shown = all.filter((l) => T.isShown(state.layers, l));
  return G.boxRound((shown.length ? shown : all).flatMap(G.corners));
}
const middleOf = (pts) => [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2];

/** What the placement mask shows: what lies straight on the board, a group as one thing (D622). */
const placedLayers = () => T.childrenOf(state.layers).filter((l) => ['image', 'text', 'group', 'vector'].includes(l.kind) && cornersOf(l));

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
  placementEl.innerHTML = placedLayers().map((l) => {
    const pts = cornersOf(l);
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

/** The grid and the rulers (D632). */
let guides = null;

function applyView() {
  const { zoom, x, y } = state.view;
  boardEl.style.width = `${state.width}px`;
  boardEl.style.height = `${state.height}px`;
  boardEl.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  boardEl.style.setProperty('--zoom', zoom);
  boardEl.classList.toggle('pixelated', zoom >= 2);
  $('zoomSaid').textContent = `${Math.round(zoom * 100)}%`;
  $('sizeSaid').textContent = `${state.width} × ${state.height}`;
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

guides = createGuides({
  stage, state, saved,
  chosenSpan() {
    const layer = chosenLayer();
    const round = isLayer(layer) && layer.visible ? cornersOf(layer) : null;
    if (!round) return null;
    const xs = round.map((p) => p[0]);
    const ys = round.map((p) => p[1]);
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  },
});

function fit() {
  const r = stage.getBoundingClientRect();
  state.view = G.fitView(state.width, state.height, r.width, r.height);
  fitted = true;
  applyView();
}

/** A part of the board, or past its edges, fitted to the screen. */
function fitTo(x, y, w, h) {
  if (!x && !y && w === state.width && h === state.height) {
    fit();
    return;
  }
  const r = stage.getBoundingClientRect();
  const to = G.fitView(w, h, r.width, r.height);
  state.view = { zoom: to.zoom, x: to.x - x * to.zoom, y: to.y - y * to.zoom };
  fitted = false;
  applyView();
}

/**
 * Fit (D635): in Flat, the whole board to the screen; in 3D, the camera back
 * in front of it, the view it was left at forgotten. The button and the 0 key.
 */
function fitBoard() {
  if (three.on) three.resetView();
  else fit();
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
  const round = state.tool === 'object' && isLayer(layer) && layer.visible ? cornersOf(layer) : null;
  if (round) {
    const pts = round.map((p) => G.toScreen(state.view, p));
    parts.push(`<polygon points="${pts.map((p) => p.join(',')).join(' ')}"></polygon>`);
    const [cx, cy] = middleOf(pts);
    // The knob over the top; under the foot where the top is out of sight.
    let top = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
    if (top[1] < 44) top = [2 * cx - top[0], 2 * cy - top[1]];
    const away = Math.hypot(top[0] - cx, top[1] - cy) || 1;
    const knob = [top[0] + ((top[0] - cx) / away) * 30, top[1] + ((top[1] - cy) / away) * 30];
    const dot = ([x, y]) => `<circle class="dot-mark" cx="${x}" cy="${y}" r="6"></circle>`;
    parts.push(...pts.map(dot), dot(knob));
    parts.push(`<line x1="${top[0]}" y1="${top[1]}" x2="${knob[0]}" y2="${knob[1]}"></line>`);
    parts.push(`<circle data-handle="rotate" cx="${knob[0]}" cy="${knob[1]}" r="13"></circle>`);
    pts.forEach((p, i) => parts.push(`<circle data-handle="corner" data-corner="${i}" cx="${p[0]}" cy="${p[1]}" r="13"></circle>`));
  }
  frameEl.innerHTML = parts.join('');
  guides?.render();
}

/** With object placement, each layer's number at its corner; a tap chooses it. */
function renderTags() {
  if (state.tool !== 'object') {
    tagsEl.replaceChildren();
    return;
  }
  // What can be chosen from here (D622): what is on the board, and what is beside the chosen layer in its groups.
  const chosen = chosenLayer();
  const open = new Set(chosen ? T.pathOf(state.layers, chosen).map((l) => l.parent ?? null) : []).add(null);
  const tags = state.layers.filter((l) => isLayer(l) && T.isShown(state.layers, l) && open.has(l.parent ?? null) && cornersOf(l)).map((layer) => {
    const tag = document.createElement('button');
    tag.type = 'button';
    tag.className = `tag${layer.id === state.chosen ? ' chosen' : ''}`;
    tag.textContent = String(numberOf(layer));
    tag.title = `#${layer.id} ${layer.name}`;
    const [x, y] = G.toScreen(state.view, cornersOf(layer)[0]);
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
  three.chose();
  create.changed();
}

/** Where the chosen layer is, over the board (D622): `Street › Bicycle`; a tap on a name chooses that group. */
function renderCrumbs() {
  const layer = chosenLayer();
  const path = layer ? T.pathOf(state.layers, layer) : [];
  const box = $('crumbs');
  box.hidden = path.length < 2;
  box.replaceChildren(...path.flatMap((l, i) => {
    const b = el('button', { type: 'button', textContent: l.name || `#${l.id}`, className: l === layer ? 'here' : '' });
    b.addEventListener('click', () => choose(l.id));
    return i ? [el('span', { textContent: '›' }), b] : [b];
  }));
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
    levels: state.levels,
    scene: state.scene,
    layers: state.layers.map(({ canvas, node, image, ...meta }) => meta),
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
    three.touched(layer);
  }
  if (!state.id) return;
  status('Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, urgent ? 60 : 700);
}

/** A ticked layer's render for the model is out of date (D441). */
const sendDirty = new Set();
function markSend(layer) {
  if (!layer) return;
  // A ticked group goes as one picture of all it holds (D622).
  for (const l of T.pathOf(state.layers, layer)) if (l.tick) sendDirty.add(l.id);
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

/** Everything saved, now; thrown when it cannot be. */
async function saveNow() {
  for (let tries = 0; tries < 5; tries += 1) {
    clearTimeout(saveTimer);
    if (boardDirty || dirtyLayers.size || saving) await save();
    if (!boardDirty && !dirtyLayers.size) return;
  }
  throw new Error($('saveStatus').textContent || 'The board is not saved.');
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

/** The conversations, in the head: choosing one opens its board, and it in the chat. */
let conversations = [];
function showChat(id) {
  const box = $('boardOf');
  const list = conversations.some((c) => c.id === id) ? conversations : [{ id, title: state.title }, ...conversations];
  box.replaceChildren(...list.map((c) => el('option', { value: c.id, textContent: c.title || 'New chat' })));
  box.value = id;
}
$('boardOf').addEventListener('change', () => {
  const id = $('boardOf').value;
  $('chatFrame').src = `/?embed=board&c=${encodeURIComponent(id)}`;
  openBoard(id).catch((err) => status(`Not opened: ${err.message}`, true));
});


/** `again`: the same board read again (D653), so the view stays where it is. */
async function openBoard(id, { again = false } = {}) {
  openingId = id;
  if (state.id && (boardDirty || dirtyLayers.size)) {
    clearTimeout(saveTimer);
    await save();
  }
  status('Opening…');
  shown.close();
  three.close();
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
  state.levels = data.levels ?? 3;
  state.scene = cleanScene(data.scene);
  state.layers = T.inOrder(data.layers.map((meta) => ({ ...meta, ...(isPixels(meta) ? { canvas: makeCanvas(meta.w, meta.h) } : {}) })));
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
      await dress(layer);
    } catch {
      note(`Layer #${layer.id} could not be read.`);
    }
  }));
  const url = new URL(location.href);
  url.searchParams.set('c', id);
  window.history.replaceState(null, '', url);
  document.title = state.title ? `${state.title} · Drawboard` : 'AIDA Drawboard';
  state.loaded = true;
  split.cancel();
  $('levels').value = String(state.levels);
  showChat(id);
  syncLayers();
  showSize();
  if (!again) fit();
  renderList();
  renderOptions();
  status(data.saved ? 'Saved' : 'New board');
  // The conversation's picture models, for Generator; a new board's first section from its Settings (D439).
  state.media = await api.media(id).catch(() => null);
  if (!data.saved && !state.sections.length) seedSection();
  renderSections();
  renderTray();
  create.render();
  postBoardInfo();
  // What the model did while the board was closed (D441).
  if ((data.ops ?? []).some((op) => op.n > state.opsSeen)) await applyOps(data.ops);
  making.resume();
  // Every ticked layer's render, made fresh for this visit.
  for (const l of state.layers) markSend(l);
  for (const lid of filled) dirtyLayers.add(lid);
  if ((sendDirty.size || filled.length) && data.saved) changed();
}

/* ---------- undoable changes to the layers ---------- */

/** Several layers changed at once, as one step: `[[layer, props]…]`. */
function setEach(changes, label = 'Change layer') {
  if (!changes.length) return;
  const before = changes.map(([layer, props]) => [layer, Object.fromEntries(Object.keys(props).map((k) => [k, layer[k]]))]);
  const put = (list) => {
    for (const [layer, values] of list) Object.assign(layer, values);
    syncLayers();
    renderList();
    renderFrame();
    renderTags();
    renderOptions();
    for (const [layer] of list) markSend(layer);
    // A tick changes what goes with the next message (D441): saved at once, and said in the chat.
    const urgent = list.some(([, values]) => 'tick' in values);
    changed(null, { urgent });
    if (urgent) postBoardInfo();
  };
  put(changes);
  history.push({ label, undo: () => put(before), redo: () => put(changes) });
}
const setProps = (layer, props, label) => setEach([[layer, props]], label);

/** Where everything in a layer is (a group's are all in it), to be moved as one and put back. */
const poseOf = (layer) => T.leavesOf(state.layers, layer).map((l) => [l, { x: l.x, y: l.y, scale: l.scale, rotation: l.rotation }]);
function putPose(pose) {
  for (const [l, at] of pose) Object.assign(l, at);
  syncLayers();
  renderFrame();
  renderTags();
}
/** Where `pose` has come to since, as one step. */
function poseStep(pose, label) {
  const now = pose.map(([l]) => [l, { x: l.x, y: l.y, scale: l.scale, rotation: l.rotation }]);
  if (pose.every(([, at], i) => Object.keys(at).every((k) => at[k] === now[i][1][k]))) return;
  for (const [l, at] of pose) Object.assign(l, at);
  setEach(now, label);
}

/** The layers and the group each is in, as they are now. */
const structure = () => state.layers.map((l) => [l, l.parent ?? null]);

function putStructure(layers, pick = state.chosen) {
  const had = new Set(state.layers);
  state.layers = layers.map(([l, parent]) => {
    if (parent) l.parent = parent;
    else delete l.parent;
    return l;
  });
  state.chosen = pick === null || layerById(pick) ? pick : (state.layers.filter(isPixels).at(-1)?.id ?? null);
  redraw();
  // One come back has no pixels on the agent: they went with it.
  for (const l of state.layers) if (!had.has(l)) changed(l);
  for (const l of state.layers) if (l.kind === 'group' && l.tick) markSend(l);
  changed();
}

/** A change to which layers there are and where, as one step: `act` changes `state.layers`. */
function restructure(label, act, { choose: pick } = {}) {
  const before = structure();
  const was = state.chosen;
  act();
  const after = T.inOrder(state.layers).map((l) => [l, l.parent ?? null]);
  const now = pick === undefined ? was : pick;
  state.layers = before.map(([l]) => l);
  putStructure(after, now);
  history.push({ label, undo: () => putStructure(before, was), redo: () => putStructure(after, now) });
}

/** Several steps made at once, undone and redone as one. */
function asOne(label, act) {
  const from = history.done.length;
  act();
  const steps = history.done.splice(from);
  if (steps.length) history.push({ label, undo: () => [...steps].reverse().forEach((x) => x.undo()), redo: () => steps.forEach((x) => x.redo()) });
}

/**
 * Add layers above the chosen one (in its group too), in it when it is a
 * group, or on top; as one step. Ones that are in a group already stay in it.
 * `onBoard`: above the outermost group round it instead. `beside`: above
 * another than the chosen one; null for on top.
 */
function addLayers(layers, label, { choose: pick = layers.at(-1)?.id, onBoard = false, beside = chosenLayer() } = {}) {
  restructure(label, () => {
    for (const l of layers) {
      if (l.parent) continue;
      const outside = onBoard || isMask(l) || l.kind === 'placement';
      let parent = null;
      let after = null;
      if (beside && !outside) {
        parent = T.isGroup(beside) ? beside.id : (beside.parent ?? null);
        after = T.isGroup(beside) ? null : beside;
      } else if (beside) [after] = T.pathOf(state.layers, beside);
      if (parent) l.parent = parent;
      const group = parent && !after ? state.layers.findIndex((x) => x.id === parent) : -1;
      l.slot = after ? state.layers.indexOf(after) + 1 : (group >= 0 ? group : state.layers.length);
    }
    // All at the first one's place, in the order given.
    const at = layers.find((l) => l.slot !== undefined)?.slot ?? state.layers.length;
    for (const l of layers) delete l.slot;
    state.layers.splice(at, 0, ...layers);
  }, { choose: pick });
}

function addPaintLayer() {
  const n = state.layers.filter((l) => l.kind === 'paint').length + 1;
  addLayers([newLayer('paint', { name: `Layer ${n}` })], 'Add layer');
}

function newMask(fields = {}) {
  const n = state.layers.filter((l) => l.kind === 'mask').length + 1;
  return newLayer('mask', { name: `Mask ${n}`, color: P.nextMaskColour(state.layers), description: '', ...fields });
}

/** A layer gone; a group with all it holds. */
function deleteLayer(layer) {
  if (!state.layers.includes(layer)) return;
  const gone = new Set(T.withInside(state.layers, layer.id));
  restructure(T.isGroup(layer) ? 'Delete group' : 'Delete layer', () => { state.layers = state.layers.filter((l) => !gone.has(l)); });
}

/** A layer, with all it holds, into a group (null: onto the board) at a place in it, bottom first. */
function moveLayer(layer, parent, index) {
  const list = T.placed(state.layers, layer.id, parent, index);
  if (!list) return false;
  if (list.every((x, i) => x.layer === state.layers[i] && (x.layer.parent ?? null) === x.parent)) return false;
  restructure('Move layer', () => {
    state.layers = list.map((x) => {
      if (x.parent) x.layer.parent = x.parent;
      else delete x.layer.parent;
      return x.layer;
    });
  });
  return true;
}

/* ---------- groups (D622) ---------- */

const groupName = () => `Group ${state.layers.filter((l) => l.kind === 'group').length + 1}`;

/** The chosen layer in a new group; an empty group when nothing that can go in one is chosen. */
function groupChosen() {
  const layer = chosenLayer();
  const group = newLayer('group', { name: groupName() });
  if (!layer || isMask(layer) || !isLayer(layer)) return addLayers([group], 'Add group');
  return restructure('Group', () => {
    if (layer.parent) group.parent = layer.parent;
    state.layers.splice(state.layers.indexOf(layer) + 1, 0, group);
    layer.parent = group.id;
  }, { choose: group.id });
}

/** A group's layers put back one level up, where they were. */
function ungroup(group) {
  const inside = T.childrenOf(state.layers, group.id);
  asOne('Ungroup', () => {
    if (group.opacity < 1) for (const l of inside) setProps(l, { opacity: Math.round(l.opacity * group.opacity * 1000) / 1000 });
    if (!group.visible) for (const l of inside) if (l.visible) setProps(l, { visible: false });
    restructure('Ungroup', () => {
      for (const l of inside) {
        if (group.parent) l.parent = group.parent;
        else delete l.parent;
      }
      state.layers = state.layers.filter((l) => l !== group);
    }, { choose: inside.at(-1)?.id });
  });
}

function moveOut(layer) {
  const group = layerById(layer.parent);
  if (!group) return;
  const { parent, index } = T.placeOf(state.layers, group);
  moveLayer(layer, parent, index + 1);
}

/** A layer, or a group with all it holds, again, just above itself. */
async function duplicate(layer) {
  const own = T.withInside(state.layers, layer.id);
  const ids = new Map(own.map((l) => [l.id, nextLayerId()]));
  const copies = [];
  for (const l of own) {
    // Its maps are files under the first one's id.
    const { canvas, node, image, maps, edits, ...meta } = l;
    const copy = { ...structuredClone(meta), id: ids.get(l.id), tick: false };
    if (l === layer) copy.name = `${l.name} copy`.slice(0, 200);
    else copy.parent = ids.get(l.parent);
    if (canvas) {
      copy.canvas = makeCanvas(canvas.width, canvas.height);
      copy.canvas.getContext('2d').drawImage(canvas, 0, 0);
    }
    await dress(copy);
    copies.push(copy);
  }
  restructure('Duplicate', () => { state.layers.splice(state.layers.indexOf(layer) + 1, 0, ...copies); }, { choose: ids.get(layer.id) });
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
  if (T.isGroup(layer)) {
    note(`Choose a layer inside ${layer.name} to draw on.`);
    return null;
  }
  if (!allow(layer)) {
    note(VECTOR.has(layer.kind) && layer.kind !== 'text' ? 'A shape is not drawn on: choose a picture layer or a mask to draw on.' : layer.kind === 'text' ? 'A text layer is changed with the text tool: choose a picture layer or a mask to draw on.' : 'Choose a picture layer or a mask to draw on.');
    return null;
  }
  if (!T.isShown(state.layers, layer)) {
    note(`#${layer.id} is hidden: show it to draw on it.`);
    return null;
  }
  return layer;
}

/** A layer's pixels changed, or changed back (`by` -1): maps made of it are of another picture (D622). */
function edited(layer, by) {
  layer.edits = (layer.edits ?? 0) + by;
}

/** A pixel step: only the rectangle changed, before and after. */
function pixelStep(layer, rect, before, label) {
  const ctx = layer.canvas.getContext('2d');
  const after = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  const put = (data, by) => {
    if (!layerById(layer.id)) return;
    layer.canvas.getContext('2d').putImageData(data, rect.x, rect.y);
    edited(layer, by);
    changed(layer);
  };
  history.push({ label, undo: () => put(before, -1), redo: () => put(after, 1) });
  edited(layer, 1);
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

/** A shape, on a canvas already set to its measure and colour. */
function drawShape(ctx, { kind, filled, size }, start, end) {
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

/** A shape drawn on a scratch canvas over the layer, from `start` to `end` in board points. */
function paintShape(live, layer, shape, start, end) {
  const ctx = live.getContext('2d');
  const [r, g, b] = P.hexToRgb(colourFor(layer));
  const alpha = layer.kind === 'mask' ? 1 : shape.opacity;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, live.width, live.height);
  ctx.setTransform(...G.invert(G.matrixOf(layer)));
  ctx.strokeStyle = `rgba(${r},${g},${b},${alpha})`;
  ctx.fillStyle = ctx.strokeStyle;
  drawShape(ctx, shape, start, end);
}

/** The shape pressed into its layer, one undoable step: the rectangle it covers, or nothing for a dot. */
function commitShape(layer, live, { kind, size }, start, end) {
  const pad = size * 4 + 4;
  const box = [start, end, [start[0], end[1]], [end[0], start[1]]].map((p) => G.toLayer(layer, p));
  const rect = G.boundsOf(box, pad / (layer.scale || 1), live.width, live.height);
  commitOverlay(layer, live, Math.hypot(end[0] - start[0], end[1] - start[1]) > 1 ? rect : null, SHAPES[kind]);
}

/** A shape on a chosen mask is drawn into it; anywhere else it is a layer of its own (D622). */
function shapeOp(e) {
  const start = boardPoint(e);
  let end = start;
  const mask = chosenLayer()?.kind === 'mask' ? targetLayer() : null;
  if (chosenLayer()?.kind === 'mask' && !mask) return null;
  const shape = { ...state.shape };
  const board = { kind: 'shape', x: 0, y: 0, scale: 1, rotation: 0 };
  let live;
  if (mask) live = overlayFor(mask);
  else {
    live = makeCanvas(state.width, state.height);
    live.className = 'live';
    layersEl.append(live);
  }
  return {
    add(list) {
      const p = list.at(-1);
      end = [p[0], p[1]];
      paintShape(live, mask ?? board, shape, start, end);
    },
    up() {
      if (mask) {
        commitShape(mask, live, shape, start, end);
        return;
      }
      live.remove();
      if (Math.hypot(end[0] - start[0], end[1] - start[1]) > 1) addShape(shape, start, end);
    },
    cancel() { live.remove(); },
  };
}

/** A shape from one board point to another as a new layer. */
function addShape({ kind, filled, size, opacity }, start, end) {
  const { x, y, w, h, from, to } = S.shapeBox({ kind, size }, start, end);
  const n = state.layers.filter((l) => l.kind === 'shape' && l.shape.kind === kind).length;
  const layer = newLayer('shape', {
    name: n ? `${SHAPES[kind]} ${n + 1}` : SHAPES[kind], x, y, w, h, opacity,
    shape: { kind, from, to, size, color: state.colour, filled: filled && (kind === 'rect' || kind === 'ellipse') },
  });
  showShape(layer);
  state.sized = true;
  addLayers([layer], SHAPES[kind], { choose: layer.id });
}

/** A shape layer's picture and SVG, from what it says it is. */
function showShape(layer) {
  layer.canvas = makeCanvas(layer.w, layer.h);
  const ctx = layer.canvas.getContext('2d');
  ctx.fillStyle = layer.shape.color;
  ctx.strokeStyle = layer.shape.color;
  drawShape(ctx, layer.shape, layer.shape.from, layer.shape.to);
  layer.node = vectorNode(S.shapeSvg(layer.shape), layer.w, layer.h, '');
}

/** A shape layer changed: another kind, width or colour, staying where it is; one step. */
function changeShape(layer, props) {
  const shape = { ...layer.shape, ...props };
  if (shape.kind === 'line' || shape.kind === 'arrow') shape.filled = false;
  // Its box grows and shrinks with it, its own two points where they are on the board.
  const box = S.shapeBox(shape, shape.from, shape.to);
  const [x, y] = G.apply(G.matrixOf(layer), [box.x, box.y]);
  takeShape(layer, { shape: { ...shape, from: box.from, to: box.to }, x, y, w: box.w, h: box.h }, 'Change shape');
}

/** A shape layer as `fields` say, drawn so; one step. */
function takeShape(layer, fields, label) {
  const made = { ...layer, ...fields };
  showShape(made);
  const pick = ({ shape: is, x: px, y: py, w, h, canvas, node }) => ({ shape: is, x: px, y: py, w, h, canvas, node });
  lookStep(layer, pick(layer), pick(made), label);
}

/** A layer's looks from one thing to another, one step. */
function lookStep(layer, before, after, label) {
  const put = (v) => {
    Object.assign(layer, v);
    redraw();
    changed(layer);
  };
  put(after);
  history.push({ label, undo: () => put(before), redo: () => put(after) });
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
  if (!paintable(layer)) throw new Error(`#${op.layer} is not a layer that can be drawn on`);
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
  if (op.layer && !isLayer(layer)) throw new Error(`#${op.layer} is not a layer with pixels on this board`);
  const canvas = layer ? flatten([layer]) : flatten(shownLayers());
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
  drawLayers(ctx, shownLayers(), [1, 0, 0, 1, -point[0], -point[1]]);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a ? P.rgbToHex([r, g, b]) : null;
}

/* ---------- object placement (D439) ---------- */

/** What is drawn at a board point of a layer, or not: its own pixels, whatever is over it. */
function inkAt(layer, point) {
  const [x, y] = G.toLayer(layer, point).map(Math.floor);
  if (x < 0 || y < 0 || x >= layer.canvas.width || y >= layer.canvas.height) return false;
  return layer.canvas.getContext('2d').getImageData(x, y, 1, 1).data[3] > 8;
}

/**
 * The highest layer seen at a board point: one with something drawn there; or
 * else a text, a shape or a whole picture whose frame it is in. The empty part
 * of a drawing, a mask or a cut-out is no part of it.
 */
function topLayerAt(point) {
  const shown = [...state.layers].reverse().filter((l) => isPixels(l) && T.isShown(state.layers, l) && G.hits(l, point));
  return shown.find((l) => inkAt(l, point)) ?? shown.find((l) => VECTOR.has(l.kind) || (l.kind === 'image' && !l.cut)) ?? null;
}

/** A finger or a pen moved less than this, on the screen, has tapped. */
const TAP_SLOP = 4;

/** Dragging the chosen layer, or the group, with all in it. A tap that moves nothing chooses `tap` instead. */
function moveOp(e, layer, tap = null) {
  const start = boardPoint(e);
  const from = poseOf(layer);
  let moved = false;
  return {
    add(list, _ahead, ev) {
      const p = list.at(-1);
      const [dx, dy] = [p[0] - start[0], p[1] - start[1]];
      if (!moved && Math.hypot(dx, dy) * state.view.zoom < TAP_SLOP) return;
      moved = true;
      putPose(from.map(([l, at]) => [l, { ...at, x: at.x + dx, y: at.y + dy }]));
      // Over the chat (D630): it would be attached.
      if (ev) drops.moving(ev.clientX, ev.clientY);
    },
    up(ev) {
      // Let go over the chat: attached, and back where it was.
      if (moved && ev && drops.movedTo(ev.clientX, ev.clientY, layer)) putPose(from);
      else if (moved) poseStep(from, 'Move');
      else if (tap && tap.id !== state.chosen) choose(tap.id);
    },
    cancel() { putPose(from); drops.clear(); },
  };
}

function handleOp(e, layer, handle) {
  const from = poseOf(layer);
  const middle = middleOf(cornersOf(layer));
  const centre = G.toScreen(state.view, middle);
  const p0 = stagePoint(e);
  const d0 = Math.hypot(p0[0] - centre[0], p0[1] - centre[1]) || 1;
  const a0 = Math.atan2(p0[1] - centre[1], p0[0] - centre[0]);
  return {
    add(_list, _extra, ev) {
      const p = stagePoint(ev);
      const by = handle === 'rotate'
        ? { turn: ((Math.atan2(p[1] - centre[1], p[0] - centre[0]) - a0) * 180) / Math.PI }
        : { k: Math.hypot(p[0] - centre[0], p[1] - centre[1]) / d0 };
      putPose(from.map(([l, at]) => [l, G.about(at, middle, by)]));
    },
    up() { poseStep(from, handle === 'rotate' ? 'Turn' : 'Size'); },
    cancel() { putPose(from); },
  };
}

/** Place a picture as a new layer (D439): the first on an empty board sets its size; else fitted, centred. An SVG is read into layers (D622). */
async function placePicture(file, { at = null } = {}) {
  const name = (file.name || 'Picture').replace(/\.[^.]+$/, '');
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '')) {
    if (await placeSvg(await file.text(), name)) setTool('object');
    return;
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    note('That file is not a picture this browser can open.');
    return;
  }
  await placeBitmap(bitmap, name, { at });
  setTool('object');
}

/** What `act` adds to a board with nothing on it yet gives it its size (D439); one step. */
function sizedBy(w, h, label, act) {
  if (state.sized) return act();
  const old = { width: state.width, height: state.height };
  const keep = state.layers.filter((l) => l.kind === 'paint' || l.kind === 'mask').map((l) => ({ l, canvas: l.canvas, w: l.w, h: l.h }));
  const apply = (W, H, swap) => {
    state.width = W;
    state.height = H;
    for (const k of keep) {
      k.l.canvas = swap ? makeCanvas(W, H) : k.canvas;
      k.l.w = swap ? W : k.w;
      k.l.h = swap ? H : k.h;
    }
    showSize();
  };
  apply(w, h, true);
  state.sized = true;
  act();
  const step = history.done.pop();
  history.push({
    label,
    undo: () => { step.undo(); apply(old.width, old.height, false); state.sized = false; syncLayers(); fit(); changed(); },
    redo: () => { apply(w, h, true); state.sized = true; step.redo(); fit(); },
  });
  return fit();
}

/** A picture as a new layer: the first on an empty board sets its size; else fitted, centred (D439). */
async function placeBitmap(bitmap, name, { label = 'Place picture', at = null } = {}) {
  const layer = newLayer('image', { name, w: bitmap.width, h: bitmap.height });
  layer.canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const added = [layer];
  if (state.sized) Object.assign(layer, G.fitCentred(layer.w, layer.h, state.width, state.height));
  // Dropped (D630): its middle where it was let go.
  if (state.sized && at) Object.assign(layer, { x: at[0] - (layer.w * layer.scale) / 2, y: at[1] - (layer.h * layer.scale) / 2 });
  sizedBy(layer.w, layer.h, label, () => {
    ensurePlacement(added);
    addLayers(added, label, { choose: layer.id, onBoard: true });
  });
  return layer;
}

/* ---------- an SVG from outside, as layers in a group (D622) ---------- */

/** The longest side of a board an SVG gives its size: a small one is drawn larger, being sharp at any. */
const SVG_BOARD = [1024, 4096];

/** An SVG's groups, texts, pictures and shapes as layers in a new group, fitted to the board. Answers the group, or null. */
async function placeSvg(words, name, { label = 'Place SVG' } = {}) {
  note('Reading the SVG…', 60_000);
  let read;
  try {
    read = await readSvg(words, { prefix: `i${Date.now().toString(36)}-`, fonts: state.fonts.map((f) => f.family) });
  } catch (err) {
    if (!(err instanceof SvgError)) console.error(err);
    note(err instanceof SvgError ? err.message : 'This SVG could not be read.', 6000);
    return null;
  }
  const { width, height, said, fonts } = read;
  let { items } = read;
  if (items.length === 1 && items[0].kind === 'group') [{ items }] = items;
  if (!items.length) {
    note('There is nothing to see in this SVG.', 6000);
    return null;
  }
  let W = state.width;
  let H = state.height;
  if (!state.sized) {
    const long = Math.max(width, height);
    const k = Math.min(SVG_BOARD[1], Math.max(SVG_BOARD[0], long)) / long;
    W = Math.max(1, Math.round(width * k));
    H = Math.max(1, Math.round(height * k));
  }
  const scale = Math.min(W / width, H / height);
  const group = newLayer('group', { name: name.slice(0, 200) });
  const made = [];
  const put = async (list, parent) => {
    for (const item of list) {
      const layer = await layerOfItem(item, { scale, x: (W - width * scale) / 2, y: (H - height * scale) / 2 });
      layer.parent = parent;
      if (item.items) await put(item.items, layer.id);
      made.push(layer);
    }
  };
  await put(items, group.id);
  const added = [...made, group];
  sizedBy(W, H, label, () => {
    ensurePlacement(added);
    addLayers(added, label, { choose: group.id, onBoard: true });
  });
  const notes = [said ? `Left out of the SVG: ${said}.` : '', ...fonts.map((f) => `${f.missing} is not here: ${f.used} is used. + Font to add it.`)].filter(Boolean);
  note(notes.join(' ') || `${group.name}: ${made.filter(isPixels).length} layers.`, notes.length ? 9000 : 2600);
  return group;
}

/** One thing an SVG was read to, as a layer; `base` is where the SVG lies on the board. */
async function layerOfItem(item, base) {
  const name = String(item.name || 'Part').slice(0, 200);
  const opacity = Math.round((item.opacity ?? 1) * 1000) / 1000;
  if (item.kind === 'group') return newLayer('group', { name, opacity });
  const at = { x: base.x + item.x * base.scale, y: base.y + item.y * base.scale, scale: item.scale * base.scale, rotation: item.rotation };
  if (item.kind === 'text') {
    const made = await renderText(item);
    // Its place is where its words start; the layer's is its corner.
    const [x, y] = G.apply(G.matrixOf(at), [-made.start[0], -made.start[1]]);
    const layer = newLayer('text', { name, opacity, ...at, x, y, text: item.text, w: made.w, h: made.h });
    return Object.assign(layer, { canvas: made.canvas, node: made.node });
  }
  if (item.kind === 'vector' && item.svg.length < VECTOR_MAX) {
    const layer = newLayer('vector', { name, opacity, ...at, w: item.w, h: item.h, svg: item.svg });
    await dress(layer);
    return layer;
  }
  const { canvas } = item;
  // A shape with too many points to keep as one: its picture.
  const k = item.kind === 'vector' ? item.w / canvas.width : 1;
  const layer = newLayer('image', { name, opacity, ...at, scale: at.scale * k, w: canvas.width, h: canvas.height });
  layer.canvas = canvas;
  return layer;
}

/** As the agent keeps one (`boards.js`): past this, a picture instead. */
const VECTOR_MAX = 512 * 1024;

/**
 * What a text, shape or vector layer shows on the screen, made from what it
 * says it is: its SVG. A vector layer's is also an image, so a picture of the
 * board has it as sharp as the board does.
 */
async function dress(layer) {
  if (layer.kind === 'text' && layer.text) layer.node = await textNode(layer.text, layer.w, layer.h);
  else if (layer.kind === 'shape') layer.node = vectorNode(S.shapeSvg(layer.shape), layer.w, layer.h, '');
  else if (layer.kind === 'vector') {
    layer.node = vectorNode(layer.svg, layer.w, layer.h, `${layer.id}-`);
    try {
      layer.image = await svgImage(svgOf(layer), layer.w, layer.h);
      const ctx = layer.canvas.getContext('2d');
      ctx.clearRect(0, 0, layer.w, layer.h);
      ctx.drawImage(layer.image, 0, 0, layer.w, layer.h);
    } catch { /* the picture it was saved with */ }
  }
}

/** A text, shape or vector layer's SVG, in words, in its own pixels. */
function svgOf(layer) {
  if (layer.kind === 'text') return S.textSvg(layer.text, textSpots(layer.text));
  if (layer.kind === 'shape') return S.shapeSvg(layer.shape);
  return svgWords(vectorNode(layer.svg, layer.w, layer.h, `${layer.id}-`));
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

const probe = makeCanvas(1, 1).getContext('2d');

/** Where a text's lines lie on its own layer: the start of the first one's baseline, and how far apart they are. */
function textSpots({ font, size, weight, italic }) {
  const pad = Math.ceil(size * 0.2);
  probe.font = S.fontOf({ font, size, weight, italic });
  probe.textBaseline = 'alphabetic';
  const over = probe.measureText('Hg').actualBoundingBoxAscent;
  probe.textBaseline = 'top';
  const under = probe.measureText('Hg').actualBoundingBoxAscent;
  return { x: pad, y: pad + size * 0.1 + over - under, line: Math.ceil(size * 1.25), pad };
}

/** A text's lines, on a canvas already set to where it is. */
function drawText(ctx, text) {
  const { x, y, line } = textSpots(text);
  ctx.font = S.fontOf(text);
  ctx.fillStyle = text.color;
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${text.spacing ?? 0}px`;
  (text.value || ' ').split('\n').forEach((l, i) => ctx.fillText(l, x, y + i * line));
}

async function textNode(text, w, h) {
  try { await document.fonts.load(S.fontOf(text)); } catch { /* the fallback face */ }
  return vectorNode(S.textSvg(text, textSpots(text)), w, h, '');
}

async function renderText(layer) {
  const { text } = layer;
  try { await document.fonts.load(S.fontOf(text)); } catch { /* the fallback face */ }
  const lines = (text.value || ' ').split('\n');
  const { x, y, line, pad } = textSpots(text);
  probe.font = S.fontOf(text);
  const width = Math.ceil(Math.max(...lines.map((l) => probe.measureText(l).width + (text.spacing ?? 0) * l.length), 1)) + pad * 2;
  const height = line * lines.length + pad * 2;
  const canvas = makeCanvas(width, height);
  drawText(canvas.getContext('2d'), text);
  return { canvas, w: width, h: height, node: await textNode(text, width, height), start: [x, y] };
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
  const { weight, italic, spacing } = layer?.text ?? {};
  const text = {
    value, font: $('textFont').value, size: Math.max(1, Number($('textSize').value) || 48), color: $('textColour').value,
    ...(weight ? { weight } : {}), ...(italic ? { italic } : {}), ...(spacing ? { spacing } : {}),
  };
  state.textFont = text.font;
  state.textSize = text.size;
  saved.set('textFont', text.font);
  saved.set('textSize', text.size);
  const made = await renderText({ text });
  if (!layer) {
    const fresh = newLayer('text', { name: value.split('\n')[0].slice(0, 40) || 'Text', text, w: made.w, h: made.h, x: at[0], y: at[1] });
    Object.assign(fresh, { canvas: made.canvas, node: made.node });
    const added = [fresh];
    ensurePlacement(added);
    state.sized = true;
    addLayers(added, 'Add text', { choose: fresh.id });
    return;
  }
  const look = ({ text: t, canvas, node, w, h }) => ({ text: t, canvas, node, w, h });
  lookStep(layer, look(layer), look({ ...made, text }), 'Edit text');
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
  if (split.tap(boardPoint(e))) return null;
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
    const hit = [...state.layers].reverse().find((l) => l.kind === 'text' && T.isShown(state.layers, l) && G.hits(l, point));
    openTextPop(point, hit ?? null);
    if (hit) choose(hit.id);
    return null;
  }
  if (tool === 'lasso') return lassoOp(e);
  if (tool === 'object') {
    const point = boardPoint(e);
    const chosen = chosenLayer();
    const hit = topLayerAt(point);
    const next = hit ? T.tapped(state.layers, hit, isLayer(chosen) ? chosen : null) : null;
    // Over the chosen one: dragged from there; a tap alone goes one deeper (D622).
    if (isLayer(chosen) && T.isShown(state.layers, chosen) && T.leavesOf(state.layers, chosen).some((l) => T.isShown(state.layers, l) && G.hits(l, point))) {
      return moveOp(e, chosen, next);
    }
    choose(next?.id ?? null);
    return next ? moveOp(e, next) : null;
  }
  if (tool === 'shapes') return shapeOp(e);
  const layer = targetLayer();
  if (!layer) return null;
  if (tool === 'fill') {
    fillAt(e, layer);
    return null;
  }
  return brushOp(e, layer);
}

function touchesNow() {
  return [...pointers.values()].filter((p) => p.type === 'touch');
}

function startGesture() {
  const t = touchesNow();
  const chosen = chosenLayer();
  // With object placement, two fingers on the chosen layer size and turn it; else they move the view.
  const onLayer = state.tool === 'object' && !shown.on && isLayer(chosen) && t.length >= 2
    && T.leavesOf(state.layers, chosen).some((l) => G.hits(l, G.toBoard(state.view, t[0].start)));
  gesture = {
    kind: t.length === 1 ? 'pan' : (onLayer ? 'layer' : 'view'),
    last: t.slice(0, 2).map((p) => [...p.at]),
    from: onLayer ? poseOf(chosen) : null,
    middle: onLayer ? middleOf(cornersOf(chosen)) : null,
    by: { k: 1, turn: 0, dx: 0, dy: 0 },
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (!state.loaded) return;
  if (e.target.closest('.tag, .edge, .crumbs, .stage-bar')) return;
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
    if (state.penSeen || op || shown.on) {
      startGesture();
      return;
    }
  } else if (shown.on || (e.pointerType === 'mouse' && (e.button === 1 || spaceHeld))) {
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
      const { by } = gesture;
      by.k *= move.scale;
      by.turn += move.turn;
      by.dx += (move.mid1[0] - move.mid0[0]) / state.view.zoom;
      by.dy += (move.mid1[1] - move.mid0[1]) / state.view.zoom;
      putPose(gesture.from.map(([l, at]) => [l, G.about(at, gesture.middle, by)]));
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
    else op.op.up(e);
    op = null;
  }
  if (e.pointerType === 'touch') {
    const left = touchesNow();
    if (gesture?.kind === 'layer' && left.length < 2) {
      poseStep(gesture.from, 'Size and turn');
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
    .map((l) => ({ l, canvas: l.canvas, w: l.w, h: l.h, edits: l.edits }));
  const bigger = grown.map(({ l, canvas, w, h }) => {
    const nw = Math.max(state.sized ? w : 0, Math.ceil(W - l.x));
    const nh = Math.max(state.sized ? h : 0, Math.ceil(H - l.y));
    const c = makeCanvas(nw, nh);
    c.getContext('2d').drawImage(canvas, 0, 0);
    return { l, canvas: c, w: nw, h: nh, edits: (l.edits ?? 0) + 1 };
  });
  const put = (size, sets) => {
    Object.assign(state, size);
    for (const s of sets) Object.assign(s.l, { canvas: s.canvas, w: s.w, h: s.h, edits: s.edits });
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
      const grew = W > from.w || H > from.h;
      resizeBoard(W, H);
      if (grew && state.layers.length) note('Create → Resize can fill the new part.', 4000);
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

function slider(label, { min, max, step = 1, value, onInput, onDone = null, say = String }) {
  const input = fill(el('input', { type: 'range', min, max, step, value }));
  const said = el('output', { textContent: say(value) });
  input.addEventListener('input', () => {
    said.textContent = say(Number(input.value));
    onInput(Number(input.value));
  });
  if (onDone) input.addEventListener('change', () => onDone(Number(input.value)));
  return el('label', { className: 'sl' }, [el('span', { textContent: label }), input, said]);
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

const percent = (v) => `${v}%`;

function button(label, act, { main = false, name = null, title = '', disabled = false, cls = '' } = {}) {
  const b = el('button', { type: 'button', className: `small${main ? ' main' : ''}${cls ? ` ${cls}` : ''}`, title, disabled }, [...(name ? [icon(name)] : []), label]);
  b.addEventListener('click', act);
  return b;
}
/** The round black button at the left of the bar. */
function orb(name, title, act) {
  const b = el('button', { type: 'button', className: 'orb', title }, [icon(name)]);
  b.ariaLabel = title;
  b.addEventListener('click', act);
  return b;
}
/** The bar's middle: what it is about, in small letters, over its sliders. */
const barMain = (said, sliders) => el('div', { className: 'bar-main' }, [el('span', { className: 'mono', textContent: said }), el('div', { className: 'bar-row' }, sliders)]);

/** A layer's opacity, changed by a slider: seen at once, one step when it is let go. */
function opacityBy(layer, input) {
  let from = null;
  input.addEventListener('input', () => {
    from ??= layer.opacity;
    layer.opacity = Number(input.value) / 100;
    syncLayers();
  });
  input.addEventListener('change', () => {
    const to = Number(input.value) / 100;
    layer.opacity = from ?? to;
    from = null;
    setProps(layer, { opacity: to }, 'Opacity');
  });
}

/** With Move and choose, the chosen layer: how clear and how large it is, and what can be made of it. */
function chosenParts(layer) {
  const round = cornersOf(layer);
  const size = round ? [Math.hypot(round[1][0] - round[0][0], round[1][1] - round[0][1]), Math.hypot(round[3][0] - round[0][0], round[3][1] - round[0][1])].map(Math.round) : null;
  const sliders = [];
  if (!isMask(layer)) {
    const clear = slider('Opacity', { min: 0, max: 100, value: Math.round(layer.opacity * 100), onInput: () => {}, say: percent });
    opacityBy(layer, clear.querySelector('input'));
    sliders.push(clear);
  }
  if (round) {
    const from = poseOf(layer);
    const middle = middleOf(round);
    sliders.push(slider('Size', {
      min: -100, max: 100, value: 0, say: (v) => `${Math.round(4 ** (v / 100) * 100)}%`,
      onInput: (v) => putPose(from.map(([l, at]) => [l, G.about(at, middle, { k: 4 ** (v / 100) })])),
      onDone: () => poseStep(from, 'Size'),
    }));
  }
  const what = [layer.name || `#${layer.id}`, `#${layer.id}`, size ? size.join(' × ') : 'empty'].join(' · ');
  const parts = [orb('cube', 'See it in 3D (3)', () => three.open()), barMain(what, sliders)];
  if (layer.kind === 'image' || layer.kind === 'paint') {
    const why = split.whyNot(layer);
    parts.push(button('Split', () => split.open(layer), { title: why ?? 'Its objects as layers of their own', disabled: Boolean(why) }));
    parts.push(button('Edit only this', () => asking.edit(layer)));
  }
  if (T.isGroup(layer)) parts.push(button('Ungroup', () => ungroup(layer)));
  if (layer.kind !== 'mask') parts.push(button('Open in 3D', () => three.open(), { main: true, name: 'cube' }));
  return parts;
}

function renderOptions() {
  const box = $('options');
  // Not while a slider in it is being dragged.
  if (box.querySelector('input[type="range"]:active')) return;
  const held = [...box.querySelectorAll('input[type="range"]')].indexOf(document.activeElement);
  box.replaceChildren(...(shown.on ? shown.bar() : three.on ? three.bar() : toolParts()));
  if (held >= 0) box.querySelectorAll('input[type="range"]')[held]?.focus();
}

/** What the tool in hand can be set to. */
function toolParts() {
  const tool = state.tool;
  const parts = [];
  if (tool === 'brush') {
    const set = state.brushes[state.brush];
    const dot = orb('brush', 'Colour', () => $('colourChip').click());
    dot.style.background = state.colour;
    dot.style.color = P.rgbToHsv(P.hexToRgb(state.colour))[2] > 0.75 && P.rgbToHsv(P.hexToRgb(state.colour))[1] < 0.5 ? '#16161b' : '#fff';
    parts.push(dot);
    parts.push(seg(Object.fromEntries(Object.entries(BRUSHES).map(([k, v]) => [k, v.label])), state.brush, (k) => {
      state.brush = k;
      saved.set('brush', k);
      renderOptions();
    }));
    parts.push(slider('Size', { min: 1, max: maxSize(), value: Math.min(set.size, maxSize()), onInput: (v) => { set.size = v; saved.set('brushes', state.brushes); } }));
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(set.opacity * 100), say: percent, onInput: (v) => { set.opacity = v / 100; saved.set('brushes', state.brushes); } }));
    parts.push(selectOf(PRESSURE, set.pressure, (v) => { set.pressure = v; saved.set('brushes', state.brushes); }, 'What the pen’s pressure changes, for this brush'));
    if (state.brush !== 'airbrush') {
      parts.push(slider('Smoothing', { min: 0, max: 100, value: Math.round(state.smoothing * 100), say: percent, onInput: (v) => { state.smoothing = v / 100; saved.set('smoothing', state.smoothing); } }));
    }
  } else if (tool === 'eraser') {
    parts.push(slider('Size', { min: 1, max: maxSize(), value: Math.min(state.eraser.size, maxSize()), onInput: (v) => { state.eraser.size = v; saved.set('eraser', state.eraser); } }));
    parts.push(selectOf({ width: 'Pressure: width', none: 'Pressure: none' }, state.eraser.pressure === 'width' ? 'width' : 'none', (v) => { state.eraser.pressure = v; saved.set('eraser', state.eraser); }));
  } else if (tool === 'shapes') {
    const s = state.shape;
    const keep = () => saved.set('shape', s);
    // With a shape chosen these change it (D622), and are what the next one starts with.
    const own = chosenLayer()?.kind === 'shape' ? chosenLayer() : null;
    if (own) Object.assign(s, { kind: own.shape.kind, filled: own.shape.filled, size: own.shape.size, opacity: own.opacity });
    const change = (props) => {
      Object.assign(s, props);
      keep();
      if (own) changeShape(own, props);
      else renderOptions();
    };
    parts.push(seg(SHAPES, s.kind, (kind) => change({ kind })));
    if (s.kind === 'rect' || s.kind === 'ellipse') parts.push(seg({ outline: 'Outline', filled: 'Filled' }, s.filled ? 'filled' : 'outline', (k) => change({ filled: k === 'filled' })));
    const widest = Math.max(2, Math.round(own ? Math.max(state.width, state.height) / 2 : maxSize()));
    parts.push(slider('Width', { min: 1, max: widest, value: Math.min(s.size, widest), onInput: (v) => { s.size = v; keep(); }, onDone: own ? (size) => change({ size }) : null }));
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(s.opacity * 100), say: percent, onInput: (v) => { s.opacity = v / 100; keep(); }, onDone: own ? (v) => setProps(own, { opacity: v / 100 }, 'Opacity') : null }));
    if (own) {
      parts.push(button('Use the colour', () => changeShape(own, { color: state.colour }), { title: 'Give this shape the colour chosen at the left' }));
    }
  } else if (tool === 'fill') {
    parts.push(slider('Opacity', { min: 1, max: 100, value: Math.round(state.fillOpacity * 100), say: percent, onInput: (v) => { state.fillOpacity = v / 100; saved.set('fillOpacity', state.fillOpacity); } }));
    parts.push(el('span', { className: 'note', textContent: 'Fills the area of the chosen layer alone.' }));
  } else if (tool === 'text') {
    parts.push(el('span', { className: 'note', textContent: 'Tap the board to add text, or tap a text to change it.' }));
    parts.push(button('+ Font', () => $('fontInput').click()));
  } else if (tool === 'object') {
    const chosen = chosenLayer();
    if (isLayer(chosen)) parts.push(...chosenParts(chosen));
    else parts.push(orb('cube', 'See the board in 3D (3)', () => three.open()), el('span', { className: 'note', textContent: 'Tap to choose, again for what is inside a group. Drag to move, a corner to size, the top knob to turn; or two fingers on it.' }));
  } else if (tool === 'lasso') {
    parts.push(el('span', { className: 'note', textContent: 'Draw round an area: it becomes a new mask.' }));
  } else if (tool === 'eyedropper') {
    parts.push(el('span', { className: 'note', textContent: 'Tap the board to take the colour there.' }));
  } else if (tool === 'zoom') {
    parts.push(el('span', { className: 'note', textContent: 'Tap to zoom in, Alt-tap to zoom out. Pinch works with any tool.' }));
  }
  return parts;
}

for (const b of document.querySelectorAll('.tool[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));

/* ---------- colour (D439): palette and recent, a full picker with hex, the eyedropper ---------- */

let hsv = P.rgbToHsv(P.hexToRgb(state.colour));

function setColour(hex, { remember = true } = {}) {
  state.colour = hex;
  hsv = P.rgbToHsv(P.hexToRgb(hex));
  $('colourNow').style.background = hex;
  saved.set('colour', hex);
  if (remember) {
    state.recent = P.rememberColour(state.recent, hex);
    saved.set('recent', state.recent);
  }
  drawPicker();
  if (state.tool === 'brush') renderOptions();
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
  $('colourNow').style.background = hex;
  saved.set('colour', hex);
  drawPicker();
});
dragOn($('hueBar'), (x) => {
  hsv = [x * 359.9, hsv[1] || 1, hsv[2] || 1];
  const hex = P.rgbToHex(P.hsvToRgb(...hsv));
  state.colour = hex;
  $('colourNow').style.background = hex;
  saved.set('colour', hex);
  drawPicker();
});
$('hexInput').addEventListener('change', () => {
  const v = $('hexInput').value.trim();
  const hex = v.startsWith('#') ? v : `#${v}`;
  if (/^#[0-9a-f]{6}$/i.test(hex)) setColour(hex.toLowerCase());
  else $('hexInput').value = state.colour;
});
/* ---------- popovers: beside what opened them, shut by a touch anywhere else ---------- */

const narrow = window.matchMedia('(max-width: 1080px) and (orientation: portrait), (max-width: 760px)');
let popped = null;
function popDown() {
  if (!popped) return;
  popped.pop.hidden = true;
  popped.anchor.classList.remove('open');
  popped = null;
}
/** A popover by `anchor`; shut, when it is the one that is open. */
function popUp(pop, anchor) {
  const same = popped?.anchor === anchor;
  popDown();
  if (same) return;
  pop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const [w, h] = [pop.offsetWidth, pop.offsetHeight];
  const aside = anchor.closest('.rail') && !narrow.matches;
  const clamp = (v, most) => `${Math.max(8, Math.min(most, v))}px`;
  pop.style.left = clamp(aside ? r.right + 10 : Math.min(r.left, r.right - Math.min(w, r.width)), window.innerWidth - w - 8);
  // Over it, kept there by its foot: what is in it may grow.
  const over = !aside && r.bottom + 6 + h > window.innerHeight - 8;
  pop.style.bottom = over ? `${Math.max(8, window.innerHeight - r.top + 8)}px` : 'auto';
  pop.style.top = over ? 'auto' : clamp(aside ? r.top - 8 : r.bottom + 6, window.innerHeight - h - 8);
  anchor.classList.add('open');
  popped = { pop, anchor };
}
document.addEventListener('pointerdown', (e) => {
  if (popped && !popped.pop.contains(e.target) && !popped.anchor.contains(e.target) && !e.target.closest('.menu-pop')) popDown();
});

$('colourChip').addEventListener('click', () => {
  popUp($('colourPop'), $('colourChip'));
  drawPicker();
});
for (const id of ['set', 'export']) $(`${id}Open`).addEventListener('click', () => popUp($(`${id}Pop`), $(`${id}Open`)));
$('exportPop').addEventListener('click', popDown);
$('colourDone').addEventListener('click', popDown);
$('pickFromBoard').addEventListener('click', () => {
  popDown();
  setTool('eyedropper');
});

function closePops() {
  popDown();
  document.querySelector('.menu-pop')?.remove();
}

/* ---------- Layering (D439): rows, ticks, masks, dragging the order ---------- */

const thumbTimers = new Map();
function thumbSoon(layer) {
  clearTimeout(thumbTimers.get(layer.id));
  thumbTimers.set(layer.id, setTimeout(() => T.pathOf(state.layers, layer).forEach((l) => drawThumb(l)), 300));
}
function drawThumb(layer, canvas = document.querySelector(`.layer-row[data-id="${layer.id}"] canvas.thumb`)) {
  if (!canvas || !isLayer(layer)) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (T.isGroup(layer)) {
    const round = cornersOf(layer);
    if (!round) return;
    const [[x0, y0], , [x1, y1]] = round;
    const k = Math.min(canvas.width / (x1 - x0 || 1), canvas.height / (y1 - y0 || 1));
    drawLayers(ctx, T.childrenOf(state.layers, layer.id).filter((l) => l.visible), [k, 0, 0, k, (canvas.width - (x0 + x1) * k) / 2, (canvas.height - (y0 + y1) * k) / 2]);
    return;
  }
  const k = Math.min(canvas.width / layer.canvas.width, canvas.height / layer.canvas.height);
  const w = layer.canvas.width * k;
  const h = layer.canvas.height * k;
  ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

/** The layers that have a row: all but those in a folded group. Top first. */
const listed = () => [...state.layers].reverse().filter((l) => T.pathOf(state.layers, l).slice(0, -1).every((g) => !g.folded));

function renderList() {
  const rows = listed();
  $('layerList').replaceChildren(...rows.map((layer) => layerRow(layer)));
  for (const layer of rows) drawThumb(layer);
  renderCrumbs();
  three.renderSoon();
}

/** A group folded or unfolded in the list: kept with the board, not a step. */
function fold(group) {
  if (group.folded) delete group.folded;
  else group.folded = true;
  renderList();
  changed();
}

function layerRow(layer) {
  const row = el('li', { className: `layer-row${layer.id === state.chosen ? ' chosen' : ''}${layer.visible ? '' : ' off'}` });
  row.dataset.id = layer.id;
  row.style.setProperty('--deep', Math.min(8, T.depthOf(state.layers, layer)));
  const grip = el('span', { className: 'grip', title: 'Drag to move it, into a group or out' }, layer.kind === 'placement' ? [] : [icon('grip')]);
  const thumb = layer.kind === 'placement'
    ? el('span', { className: 'thumb', textContent: '' })
    : el('canvas', { className: 'thumb', width: 88, height: 88, title: 'Drag it to the chat, or out of the page as a PNG' });
  if (layer.kind !== 'placement' && isPixels(layer)) drops.layerSource(thumb, layer);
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
  const what = layer.maps ? `maps ${Object.keys(layer.maps).length + 1}/6` : { group: 'group', text: 'text', shape: 'shape', vector: 'vector', mask: 'mask' }[layer.kind];
  const head = el('div', { className: 'layer-head' }, [name, el('span', { className: 'layer-kind', textContent: [what, `#${layer.id}`].filter(Boolean).join(' · ') })]);
  if (T.isGroup(layer)) {
    row.classList.add('group-row');
    const b = el('button', { type: 'button', className: 'fold', title: layer.folded ? 'Unfold' : 'Fold' }, [icon(layer.folded ? 'right' : 'down')]);
    b.addEventListener('click', (e) => { e.stopPropagation(); fold(layer); });
    head.prepend(b);
  }
  const foot = el('div', { className: 'layer-foot' });
  const main = el('div', { className: 'layer-main' }, [head, foot]);
  if (layer.kind === 'mask') {
    const desc = el('input', { className: 'layer-desc', value: layer.description ?? '', placeholder: 'What is to happen here', title: 'Sent with the mask' });
    desc.addEventListener('click', (e) => e.stopPropagation());
    desc.addEventListener('change', () => setProps(layer, { description: desc.value.slice(0, 2000) }, 'Describe mask'));
    foot.append(desc);
  } else if (layer.kind !== 'placement') {
    const opacity = fill(el('input', { type: 'range', className: 'layer-opacity', min: 0, max: 100, value: Math.round(layer.opacity * 100), title: 'Opacity' }));
    opacity.addEventListener('pointerdown', (e) => e.stopPropagation());
    opacityBy(layer, opacity);
    foot.append(opacity);
  }
  const eye = el('button', { type: 'button', title: layer.visible ? 'Hide' : 'Show' }, [icon(layer.visible ? 'eye' : 'eyeoff')]);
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
  const more = el('button', { type: 'button', title: 'More' }, [icon('more')]);
  more.addEventListener('click', (e) => { e.stopPropagation(); layerMenu(layer, more); });
  side.append(more);
  foot.append(side);
  row.append(grip, thumb, main);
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
  // `why` it cannot be used now: grey, and said in its title.
  const item = (label, act, why = null) => {
    const b = el('button', { type: 'button', textContent: label, disabled: Boolean(why), title: why ?? '' });
    b.addEventListener('click', () => { menu.remove(); act(); });
    menu.append(b);
  };
  const group = T.isGroup(layer);
  if (layer.kind === 'image' || layer.kind === 'paint') item('Split into layers', () => split.open(layer), split.whyNot(layer));
  const drawn = layer.kind === 'image' || layer.kind === 'paint';
  if (layer.kind === 'image') item('Make maps', () => three.askMaps(layer));
  if (drawn || group) item('Make SVG', () => asking.svg(layer));
  if (drawn) item('Edit this layer only', () => asking.edit(layer));
  if (group) item('Ungroup', () => ungroup(layer));
  if (isLayer(layer) && !isMask(layer)) {
    item('Duplicate', () => duplicate(layer));
    if (layer.parent) item('Move out of group', () => moveOut(layer));
  }
  if (!group && isPixels(layer) && !isMask(layer) && layer.kind !== 'image') item('Distance in 3D', () => three.showDistance(layer));
  if (group) {
    item('↓ SVG', () => exportSvg(layer));
    item('↓ PNG', () => exportLayer(layer));
  } else if (isPixels(layer)) item('↓ Download this layer', () => exportLayer(layer));
  item('Delete', () => deleteLayer(layer));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - menu.offsetHeight - 8, r.bottom + 4))}px`;
  setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) menu.remove(); }, { once: true }), 0);
}

/**
 * Drag ≡ to move a layer, or a group with all in it: onto the middle of a
 * group is into it; between two rows, a line shows where, and how deep.
 */
function dragRow(row, grip, layer) {
  if (layer.kind === 'placement') return;
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    const list = $('layerList');
    const pane = list.closest('.pane');
    const own = new Set(T.withInside(state.layers, layer.id).map((l) => l.id));
    const rows = [...list.children];
    for (const x of rows) if (own.has(x.dataset.id)) x.classList.add('dragging');
    const line = el('div', { className: 'drop-line', hidden: true });
    list.append(line);
    let to = null;
    let at = null;
    /** Where in the tree a place in the list is: beside a layer, or at the top of a group. */
    const beside = (other, over) => {
      let l = other;
      if (!T.mayGoIn(state.layers, layer, l.parent ?? null)) [l] = T.pathOf(state.layers, other);
      const siblings = T.childrenOf(state.layers, l.parent ?? null).filter((x) => x !== layer && x.kind !== 'placement');
      const i = siblings.indexOf(l);
      return { parent: l.parent ?? null, index: i < 0 ? siblings.length : i + (over ? 1 : 0), deep: T.depthOf(state.layers, l) };
    };
    const look = (y) => {
      for (const x of rows) x.classList.remove('drop-in');
      line.hidden = true;
      to = null;
      const others = rows.filter((x) => !own.has(x.dataset.id));
      const boxes = others.map((x) => x.getBoundingClientRect());
      let i = boxes.findIndex((b) => y <= b.bottom + 2);
      if (i < 0) i = others.length - 1;
      const over = others[i] ? layerById(others[i].dataset.id) : null;
      if (!over) return;
      const b = boxes[i];
      const part = (y - b.top) / b.height;
      let edge;
      if (T.isGroup(over) && part > 0.25 && part < 0.75 && T.mayGoIn(state.layers, layer, over.id)) {
        others[i].classList.add('drop-in');
        to = { parent: over.id, index: Infinity };
        return;
      }
      if (part < 0.5) {
        to = beside(over, true);
        edge = b.top - 3;
      } else if (T.isGroup(over) && !over.folded && part < 1 && T.mayGoIn(state.layers, layer, over.id)) {
        to = { parent: over.id, index: Infinity, deep: T.depthOf(state.layers, over) + 1 };
        edge = b.bottom + 1;
      } else if (y > b.bottom) {
        // Under the whole list: at the bottom of the board.
        to = { parent: null, index: 0, deep: 0 };
        edge = b.bottom + 1;
      } else {
        to = beside(over, false);
        edge = b.bottom + 1;
      }
      line.style.top = `${edge - list.getBoundingClientRect().top}px`;
      line.style.setProperty('--deep', Math.min(8, to.deep));
      line.hidden = false;
    };
    // Near the top or bottom of the pane, the list goes by.
    const scroll = setInterval(() => {
      if (at === null) return;
      const b = pane.getBoundingClientRect();
      const by = at < b.top + 40 ? -10 : (at > b.bottom - 40 ? 10 : 0);
      if (!by) return;
      pane.scrollTop += by;
      look(at);
    }, 30);
    const move = (ev) => {
      at = ev.clientY;
      look(at);
    };
    const end = (act) => {
      clearInterval(scroll);
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', cancel);
      for (const x of rows) x.classList.remove('dragging', 'drop-in');
      line.remove();
      if (act && to) moveLayer(layer, to.parent, to.index);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', cancel);
  });
}

/* ---------- export (D439): a PNG on the device, kept in Manage → Image under Layer; an SVG (D622) ---------- */

/** What is seen of the board, bottom first: its layers and groups, with no masks. */
const shownLayers = () => T.childrenOf(state.layers).filter((l) => isLayer(l) && !isMask(l) && l.visible);

/** Layers drawn one over another, a group with its own opacity over all in it. `base` is where the board lies. */
function drawLayers(ctx, layers, base = [1, 0, 0, 1, 0, 0]) {
  for (const layer of layers) {
    if (T.isGroup(layer)) {
      const inside = T.childrenOf(state.layers, layer.id).filter((l) => l.visible);
      if (!inside.length) continue;
      if (layer.opacity >= 1) {
        drawLayers(ctx, inside, base);
        continue;
      }
      const own = makeCanvas(ctx.canvas.width, ctx.canvas.height);
      drawLayers(own.getContext('2d'), inside, base);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(own, 0, 0);
      ctx.restore();
      continue;
    }
    ctx.save();
    ctx.setTransform(...G.multiply(base, G.matrixOf(layer)));
    ctx.globalAlpha = isMask(layer) ? 1 : layer.opacity;
    // Text and shapes are drawn at the size they end up, not as a picture made larger.
    if (layer.kind === 'text' && layer.text) drawText(ctx, layer.text);
    else if (layer.kind === 'shape') {
      ctx.fillStyle = layer.shape.color;
      ctx.strokeStyle = layer.shape.color;
      drawShape(ctx, layer.shape, layer.shape.from, layer.shape.to);
    } else ctx.drawImage(layer.image ?? layer.canvas, 0, 0, layer.w, layer.h);
    ctx.restore();
  }
}

/** Layers as one picture of the board's size. */
function flatten(layers) {
  const c = makeCanvas(state.width, state.height);
  drawLayers(c.getContext('2d'), layers);
  return c;
}

/** Layers as the items `boardSvg` writes: text and shapes as they are, pixels as pictures inside. */
async function svgItems(layers) {
  const items = [];
  for (const layer of layers) {
    if (T.isGroup(layer)) {
      const inside = await svgItems(T.childrenOf(state.layers, layer.id).filter((l) => l.visible));
      if (inside.length) items.push({ layer, items: inside });
      continue;
    }
    const item = { layer, matrix: G.matrixOf(layer) };
    if (VECTOR.has(layer.kind)) item.svg = svgOf(layer);
    else Object.assign(item, { w: layer.w, h: layer.h, href: layer.canvas.toDataURL('image/png') });
    items.push(item);
  }
  return items;
}

/** The board, or one group, as an SVG. */
async function exportSvg(group = null) {
  const items = await svgItems(group ? [group] : shownLayers());
  if (!items.length) {
    note('There is nothing to put in an SVG.');
    return;
  }
  const words = S.boardSvg({ width: state.width, height: state.height, items, title: group?.name ?? state.title });
  const name = group ? `${safeName(state.title)} #${group.id} ${safeName(group.name)}.svg` : `${safeName(state.title)}.svg`;
  await downloadBlob(new Blob([words], { type: 'image/svg+xml' }), name);
}

async function download(canvas, name) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    note('The picture could not be made: it may be larger than this device can hold.');
    return;
  }
  await downloadBlob(blob, name);
}

/** A file on the device, and kept by the agent. */
async function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  try {
    await api.saveExport(state.id, name, blob);
  } catch (err) {
    note(`Downloaded, but not kept in Manage → ${blob.type === 'image/svg+xml' ? 'Downloads' : 'Image'}: ${err.message}`);
  }
}

const safeName = (s) => String(s || 'drawboard').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'drawboard';

function exportBoard() {
  download(flatten(shownLayers()), `${safeName(state.title)}.png`);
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
  if (key === '3') {
    three.toggle();
    return;
  }
  if (key === '0') {
    fitBoard();
    return;
  }
  if (key === 'escape') {
    if (document.querySelector('.menu-pop') || popped) closePops();
    else if (!split.cancel() && (three.on || state.tool === 'object')) choose(null);
    return;
  }
  // In 3D, Delete takes the chosen light away (D640).
  if (three.on && (key === 'delete' || key === 'backspace')) {
    if (three.removeChosenLamp()) e.preventDefault();
    return;
  }
  // In 3D the letters fly (D622).
  if (three.on) return;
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
  if (key === 'g' || key === 'r') {
    guides.toggle(key === 'g' ? 'grid' : 'rulers');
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

const showSide = () => $('app').classList.remove('side-hidden');

function setTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const p of document.querySelectorAll('.pane')) p.classList.toggle('active', p.dataset.pane === name);
  saved.set('tab', name);
  create.render();
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => {
  if (t.dataset.tab === 'three' && !three.on) three.open();
  else setTab(t.dataset.tab);
});
$('sideToggle').addEventListener('click', () => {
  $('app').classList.toggle('side-hidden');
  setTimeout(applyView, 0);
});
// On a phone, or a tablet held upright, the side is a drawer over the board: ✕, or a touch on the board, folds it away.
$('sideClose').addEventListener('click', () => $('app').classList.add('side-hidden'));

/* ---------- the side's width, by dragging its left edge (D630): kept on this device ---------- */

const SIDE_LEAST = 280;
/** As wide as it may be: half the window, and never past what the drawer has. */
const sideMost = () => Math.max(SIDE_LEAST, Math.round(narrow.matches ? window.innerWidth - 16 : window.innerWidth / 2));
function setSideWidth(w, { keep = true } = {}) {
  const app = $('app');
  if (w == null) {
    app.style.removeProperty('--side-w');
    if (keep) saved.set('side.w', null);
  } else {
    const n = Math.round(Math.min(sideMost(), Math.max(SIDE_LEAST, w)));
    app.style.setProperty('--side-w', `${n}px`);
    if (keep) saved.set('side.w', n);
  }
  $('sideGrip').setAttribute('aria-valuenow', String(Math.round($('side').getBoundingClientRect().width)));
}
{
  const grip = $('sideGrip');
  let from = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    from = { x: e.clientX, w: $('side').getBoundingClientRect().width };
    // The chat's frame would take the pointer as it passes over it.
    $('app').classList.add('sizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (from) setSideWidth(from.w + (from.x - e.clientX), { keep: false });
  });
  const done = () => {
    if (!from) return;
    from = null;
    $('app').classList.remove('sizing');
    setSideWidth($('side').getBoundingClientRect().width);
  };
  grip.addEventListener('pointerup', done);
  grip.addEventListener('pointercancel', done);
  grip.addEventListener('dblclick', () => setSideWidth(null));
  grip.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: 16, ArrowRight: -16 }[e.key];
    if (!by) return;
    e.preventDefault();
    setSideWidth($('side').getBoundingClientRect().width + by);
  });
  grip.setAttribute('aria-valuemin', String(SIDE_LEAST));
  const had = saved.get('side.w', null);
  if (Number.isFinite(had)) setSideWidth(had, { keep: false });
  // A window made smaller: the side no wider than it may be.
  window.addEventListener('resize', () => {
    const w = saved.get('side.w', null);
    if (Number.isFinite(w)) setSideWidth(w, { keep: false });
  });
}
stage.addEventListener('pointerdown', () => { if (narrow.matches && !three.on) $('app').classList.add('side-hidden'); }, { capture: true });

$('addLayer').addEventListener('click', addPaintLayer);
$('addGroup').addEventListener('click', groupChosen);
$('levels').addEventListener('change', () => {
  state.levels = Number($('levels').value) || 3;
  changed();
});
$('addMask').addEventListener('click', () => {
  const mask = newMask();
  addLayers([mask], 'Add mask');
});
$('makeSvg').addEventListener('click', () => asking.svg());
$('placePicture').addEventListener('click', () => $('pictureInput').click());
$('pictureInput').addEventListener('change', async () => {
  const file = $('pictureInput').files?.[0];
  $('pictureInput').value = '';
  if (file) await placePicture(file);
});
$('viewFlat').addEventListener('click', () => three.close());
$('viewThree').addEventListener('click', () => three.open());
$('exportBoard').addEventListener('click', exportBoard);
$('exportSvg').addEventListener('click', () => exportSvg());
$('zoomIn').addEventListener('click', () => zoomBy(1.25));
$('zoomOut').addEventListener('click', () => zoomBy(0.8));
$('zoomFit').addEventListener('click', fit);
$('zoomReset').addEventListener('click', fitBoard);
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
  for (const l of placedLayers()) {
    const pts = cornersOf(l);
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
    const { color, ...rest } = op.props ?? {};
    let props = rest;
    if (props.shape && layer.kind === 'shape') {
      const { shape, x, y, w, h, ...others } = props;
      if (JSON.stringify([shape, x, y, w, h]) !== JSON.stringify([layer.shape, layer.x, layer.y, layer.w, layer.h])) takeShape(layer, { shape, x, y, w, h }, 'Changed by the model');
      props = others;
    }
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
  } else if (op.op === 'layers') {
    // A group moved, sized or turned: every layer in it (D622).
    setEach((op.list ?? []).map(({ id, props }) => [layerById(id), props]).filter(([l, props]) => l && Object.keys(props).some((k) => l[k] !== props[k])), 'Changed by the model');
  } else if (op.op === 'move') {
    const layer = layerById(op.id);
    if (!layer) return;
    let parent = layer.parent ?? null;
    let at = null;
    if (op.to === 'top') at = Infinity;
    else if (op.to === 'bottom') at = 0;
    else if (op.to === 'into') {
      if (T.isGroup(layerById(op.of))) [parent, at] = [op.of, Infinity];
    } else {
      const other = layerById(op.of);
      if (other) {
        parent = other.parent ?? null;
        at = T.childrenOf(state.layers, parent).filter((l) => l !== layer).indexOf(other) + (op.to === 'above' ? 1 : 0);
      }
    }
    if (at !== null) moveLayer(layer, parent, at);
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
  } else if (op.op === 'maps') {
    const layer = layerById(op.id);
    if (!layer) return;
    layer.maps = { ...layer.maps, ...op.maps };
    for (const [map, info] of Object.entries(op.maps ?? {})) if (info === null) delete layer.maps[map];
    if (!Object.keys(layer.maps).length) delete layer.maps;
    renderList();
  } else if (op.op === 'size') {
    if (op.width !== state.width || op.height !== state.height) resizeBoard(op.width, op.height);
  } else if (op.op === 'add') {
    await applyAdd(op);
  }
}

/** A layer the agent made has pixels only the page can draw: a text layer's words, a Tray picture (D452). */
const needsPixels = (l) => (l.kind === 'text' && l.text) || l.kind === 'shape' || l.kind === 'vector' || (l.kind === 'image' && l.from?.tray);

/** Draw such a layer's pixels: text measured and drawn, its centre kept; a picture from the Tray. */
async function fillPixels(layer) {
  if (layer.kind === 'text' && layer.text) {
    const before = G.centreOf(layer);
    const made = await renderText(layer);
    Object.assign(layer, { canvas: made.canvas, node: made.node, w: made.w, h: made.h });
    const after = G.centreOf(layer);
    layer.x += before[0] - after[0];
    layer.y += before[1] - after[1];
  } else if (layer.kind === 'shape') {
    showShape(layer);
  } else if (layer.kind === 'vector') {
    await dress(layer);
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
  if (op.size || metas.some((m) => ['text', 'image', 'shape'].includes(m.kind))) state.sized = true;
  const made = [];
  for (const m of metas) {
    if (layerById(m.id)) continue;
    if (m.kind === 'placement' && state.layers.some((l) => l.kind === 'placement')) continue;
    const layer = { ...m };
    if (isPixels(m)) {
      layer.canvas = makeCanvas(m.w, m.h);
      await fillPixels(layer);
    }
    made.push(layer);
  }
  if (!made.length) return;
  const pixels = made.filter((l) => l.kind !== 'placement');
  const placement = made.filter((l) => l.kind === 'placement');
  // Its group may be gone from the page since: then it lies on the board.
  for (const l of made) if (l.parent && !T.isGroup(layerById(l.parent) ?? made.find((g) => g.id === l.parent))) delete l.parent;
  restructure('Added by the model', () => {
    const other = op.above ? layerById(op.above) : null;
    // A group (D622): in the place of the highest of what goes in it.
    const inside = state.layers.filter((l) => (op.inside ?? []).includes(l.id) && T.mayGoIn([...state.layers, ...pixels], l, pixels[0].id));
    const beside = other && other.kind !== 'placement' ? other : inside.at(-1);
    const at = beside ? state.layers.indexOf(beside) + 1 : state.layers.filter((l) => l.kind !== 'placement').length;
    state.layers.splice(at, 0, ...pixels);
    state.layers.push(...placement);
    for (const l of inside) l.parent = pixels[0].id;
  });
  note(`The model added ${pixels.map((l) => `#${l.id}`).join(', ')}.`);
}

/**
 * A picture split for the chat (D622), which is paid for: begun only if the
 * call is still waiting for it, and answered when it is done and saved.
 */
async function applySplit(op) {
  const id = state.id;
  try {
    const { waiting } = await api.opResult(id, op.n, { ok: true, started: true });
    if (!waiting) return;
    const layer = layerById(op.layer);
    if (!layer) throw new Error(`#${op.layer} is no longer on the board`);
    const { group, missing } = await split.now(layer, op);
    await saveNow();
    await api.opResult(id, op.n, { ok: true, group: group.id, missing });
    note(`The model split #${op.layer}.`);
  } catch (err) {
    api.opResult(id, op.n, { ok: false, error: err.message }).catch(() => {});
  }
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
      } else if (op.op === 'split') {
        // It goes on past this: what is made for it comes back here too.
        applySplit(op);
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
  } else if (m.type === 'aida-to-board' && m.file instanceof Blob) {
    // From the chat (D630): its picture as a layer.
    placePicture(m.file).catch((err) => note(`Not added: ${err.message}`));
  } else if (m.type === 'aida-not-found') {
    note('That picture is further up the chat than it shows: scroll up in Conversation.');
  }
});

/** The visible layers as one picture, attached to the message being written (D439), and kept under Layer. */
async function boardToChat() {
  const canvas = flatten(shownLayers());
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    note('The picture could not be made: it may be larger than this device can hold.');
    return;
  }
  const name = `${safeName(state.title)}.png`;
  toChat({ type: 'aida-attach', file: new File([blob], name, { type: 'image/png' }) });
  setTab('conversation');
  showSide();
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
    if (row.name === 'output') {
      const pick = () => seg({ picture: 'Picture', svg: 'SVG' }, sec.params.output ?? 'picture', (v) => {
        if (v === 'svg') sec.params.output = v;
        else delete sec.params.output;
        sectionsChanged();
        const now = pick();
        box.querySelector('.section-output .seg').replaceWith(now);
      });
      return el('div', { className: 'section-param section-output', title: row.note ?? '' }, [el('span', { textContent: row.label }), pick()]);
    }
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

/* ---------- Made: the Tray (D439, D441), every picture made for the board, along the foot (D628) ---------- */

const trayUrls = new Map();
function trayUrl(p) {
  const key = `${state.id}:${p.n}`;
  if (!trayUrls.has(key)) {
    trayUrls.set(key, api.trayPicture(state.id, p.n).then((blob) => URL.createObjectURL(blob)).catch(() => null));
  }
  return trayUrls.get(key);
}

/** What is made of a picture on the board, rather than from words. */
const EDITS = new Set(['Edit this layer', 'Resize', 'Sketch to render', 'Add words', 'Edit words', 'Translate', 'Wrap', 'Relight', 'Shadows', 'Reflect']);
/** Split's parts are kept too, each by the name of what it is (D631). */
const isPart = (p) => p.section === 'Split';
const MADE = {
  all: ['All', () => true],
  pictures: ['Pictures', (p) => !p.svg && !EDITS.has(p.section) && !isPart(p)],
  layers: ['Layers', isPart],
  edits: ['Edits', (p) => EDITS.has(p.section)],
  svg: ['SVG', (p) => Boolean(p.svg)],
};
/** What a made picture is called as a layer, and as a file. */
const madeLayerName = (p) => (isPart(p) && p.part) || (p.section ? `${p.section} ${p.n}` : `Picture ${p.n}`);
const madeFileName = (p) => `${safeName(isPart(p) && p.part ? `Split ${p.part}` : p.section ?? 'Picture')} ${p.n}.${p.svg ? 'svg' : 'png'}`;
let madeShown = 'all';
/** A picture is read only once its card is seen. */
const seen = new IntersectionObserver((list) => {
  for (const { target, isIntersecting } of list) {
    if (!isIntersecting) continue;
    seen.unobserve(target);
    trayUrl(target.made).then((url) => {
      if (!url) return;
      target.style.backgroundImage = `url(${url})`;
      target.dataset.thumb = url;
    });
  }
}, { rootMargin: '0px 400px' });

function shotOf(p) {
  const name = p.section ?? 'Picture';
  const part = isPart(p) && p.part;
  const said = el('span', { className: 'said' }, [part || (p.svg && name !== 'Make SVG' ? `${name} · SVG` : name), el('small', { textContent: [part ? 'Split' : null, p.width && p.height ? `${p.width}×${p.height}` : null, p.model].filter(Boolean).join(' · ') })]);
  const card = Object.assign(el('button', { type: 'button', className: 'shot', title: p.prompt ? p.prompt.slice(0, 200) : name }, [said]), { made: p });
  seen.observe(card);
  // Dragged (D630): onto the board, into the chat, out as a file.
  drops.madeSource(card, p);
  card.addEventListener('click', () => {
    $('madePop').replaceChildren(trayTile(p));
    popUp($('madePop'), card);
  });
  return card;
}

function renderTray() {
  const pictures = [...(state.tray ?? [])].sort((a, b) => b.n - a.n);
  if (popped?.anchor.made && !pictures.some((p) => p.n === popped.anchor.made.n)) popDown();
  const add = el('button', { type: 'button', className: 'shot new', title: 'Put a picture on the board' }, [icon('plus'), 'Picture']);
  add.addEventListener('click', () => $('pictureInput').click());
  $('filters').replaceChildren(...(pictures.length ? Object.entries(MADE) : []).map(([key, [label]]) => {
    const b = el('button', { type: 'button', textContent: label, className: key === madeShown ? 'on' : '' });
    b.addEventListener('click', () => {
      madeShown = key;
      renderTray();
    });
    return b;
  }));
  const none = el('p', { className: 'note film-none', textContent: 'What is made for this board comes here. Ask in Chat for a picture.' });
  $('trayList').replaceChildren(add, ...(pictures.length ? pictures.filter(MADE[madeShown][1]).map(shotOf) : [none]));
}
$('trayList').addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) $('trayList').scrollLeft += e.deltaY;
}, { passive: true });
$('film').classList.toggle('folded', saved.get('film', 'open') === 'folded');
$('filmFold').addEventListener('click', () => saved.set('film', $('film').classList.toggle('folded') ? 'folded' : 'open'));

function trayTile(p) {
  const img = el('img', { className: 'tray-img', alt: p.name ?? `Picture ${p.n}` });
  trayUrl(p).then((url) => { if (url) img.src = url; else img.alt = 'No longer in Downloads'; });
  const cost = typeof p.cost === 'number' && Number.isFinite(p.cost) ? `$${p.cost.toFixed(3)}` : null;
  const facts = el('div', { className: 'tray-facts' }, [
    el('div', { textContent: [`#ti${p.n}`, p.generator ? `#${p.generator} ${p.section ?? ''}`.trim() : (p.section ?? 'No generator'), isPart(p) ? p.part : null, p.model].filter(Boolean).join(' · ') }),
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
  const add = el('button', { type: 'button', className: 'small main', textContent: 'Put on the board' });
  add.addEventListener('click', async () => {
    const name = madeLayerName(p);
    try {
      if (p.svg) await placeSvg(await (await api.traySvg(state.id, p.n)).text(), name, { label: 'Put on the board' });
      else await placeBitmap(await createImageBitmap(await api.trayPicture(state.id, p.n)), name, { label: 'Put on the board' });
      popDown();
      setTab('layering');
    } catch (err) {
      note(`Not added: ${err.message}`);
    }
  });
  const down = p.svg ? el('button', { type: 'button', className: 'small', textContent: 'Save SVG' }) : null;
  down?.addEventListener('click', async () => {
    try {
      const url = URL.createObjectURL(await api.traySvg(state.id, p.n));
      const a = el('a', { href: url, download: `${safeName(p.name?.replace(/\.[^.]+$/, '') || `picture-${p.n}`)}.svg` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      note(`Not downloaded: ${err.message}`);
    }
  });
  const go = el('button', { type: 'button', className: 'small', textContent: 'In the chat' });
  go.addEventListener('click', () => {
    popDown();
    showSide();
    setTab('conversation');
    toChat({ type: 'aida-scroll', stored: p.stored });
  });
  const more = el('button', { type: 'button', className: 'small', title: 'More' }, [icon('more')]);
  more.addEventListener('click', () => trayMenu(p, more));
  img.addEventListener('click', async () => {
    const url = await trayUrl(p);
    if (url) window.open(url, '_blank');
  });
  return el('figure', { className: 'tray-tile' }, [el('div', { className: 'tray-shot' }, [img, p.svg ? el('span', { className: 'tray-svg', textContent: 'SVG' }) : '']), facts, prompt, refs, el('div', { className: 'tray-acts' }, [add, down ?? '', go, more])]);
}

function trayMenu(p, anchor) {
  document.querySelector('.menu-pop')?.remove();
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
  item('Remove from Made', async () => {
    try {
      await api.removeTray(state.id, p.n);
      state.tray = state.tray.filter((x) => x.n !== p.n);
      renderTray();
      note('Removed from Made; it is still in Manage → Image and Downloads.');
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

/* ---------- what is asked of Nano Banana 3, Sunburst and Flare (D622, D653) ---------- */

const making = createMaking({ state, el, api, note, saveNow, syncFromAgent, saved, onChoice: () => showDrawers() });
const split = createSplit({ state, el, api, note, making, makeCanvas, newLayer, setProps, restructure, asOne, choose, setTool, layerById, boardEl });

const asking = createAsking({ state, el, api, note, making, makeCanvas, newLayer, layerById, flatten, shownLayers, placeSvg, setProps, asOne, restructure, setTab });

/** Pictures dragged and dropped (D630). */
const drops = createDrops({
  $, el, state, note, stage, layerById, flatten, toChat, setTab, showSide, safeName,
  toBoard: (p) => G.toBoard(state.view, p),
  placeFile: (file, at) => placePicture(file, { at }),
  async placeMade(p, at) {
    const name = madeLayerName(p);
    if (p.svg) await placeSvg(await (await api.traySvg(state.id, p.n)).text(), name, { label: 'Put on the board' });
    else await placeBitmap(await createImageBitmap(await api.trayPicture(state.id, p.n)), name, { label: 'Put on the board', at });
    setTool('object');
  },
  async trayFile(p) {
    const blob = p.svg ? await api.traySvg(state.id, p.n) : await api.trayPicture(state.id, p.n);
    return new File([blob], madeFileName(p), { type: blob.type || 'image/png' });
  },
  madeFileName,
});

const three = createThreeD({ state, el, $, api, note, making, history, changed, choose, setTab, saved, layerById, drawLayers, makeCanvas, placeBitmap, renderList, setEach, asOne, moveLayer, newLayer, addLayers, renderOptions, button, orb, barMain, finishLight: () => {
  setTab('create');
  return create.finishLight();
}, onView: () => create.render() });

const shown = createShown({ el, G, boardEl, renderOptions, button, barMain, slider, download, note, flat: () => {
  three.close();
  // Where the side lies over the board, it is out of the way of what is shown.
  if (narrow.matches) $('app').classList.add('side-hidden');
} });
/** Create (D628): the eleven things made of what is on the board. */
const create = createCreate({
  state, el, $, G, T, api, note, making, three, shown, saved, makeCanvas, newLayer, layerById, isLayer, isMask, isGroup: T.isGroup, cornersOf, flatten, drawLayers, shownLayers,
  setEach, poseOf, asOne, addLayers, addPaintLayer, setColour, resizeBoard, fitTo, choose, setTab, setTool, slider, button, seg, boardEl, stage, download, downloadBlob, safeName, placeSvg, asking,
});

/* ---------- start ---------- */

// Every control's label, in a balloon (D630).
startTips();

async function start() {
  // A phone opens with the side folded away: the board keeps the screen (D439).
  if (narrow.matches) $('app').classList.add('side-hidden');
  const tab = saved.get('tab', 'layering');
  setTab(['conversation', 'create', 'generator'].includes(tab) ? tab : 'layering');
  setColour(state.colour, { remember: false });
  setTool('brush');
  try {
    const { fonts } = await api.fonts();
    await Promise.all(fonts.map(loadFont));
  } catch { /* the built-in faces still */ }
  const sessions = await loadSessions();
  conversations = sessions;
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
  await making.drawers();
  showDrawers();
}

/** Which model the board's jobs are asked of, in the head (D653), and all that says a price or a name by it. */
function showDrawers() {
  const { drawers: list } = making.known();
  const now = making.drawerFor('make');
  const box = $('drawsWith');
  box.replaceChildren(...(list.length ? list.map((d) => el('option', { value: drawerKey(d), textContent: making.nameOf(d) })) : [el('option', { value: '', textContent: 'No image key' })]));
  box.value = now ? drawerKey(now) : '';
  box.disabled = list.length < 2;
  $('drawsChip').hidden = false;
  $('drawsChip').title = now
    ? `Edits and Create are drawn by ${now.name}, on ${now.label}${now.can.includes('maps') ? '' : '. Maps, splitting, an SVG of a picture and reading words need Nano Banana 3'}`
    : making.noneFor('make');
  $('drawsChip').querySelector('.dot').classList.toggle('on', Boolean(now));
  // Its effort and quality (D656): what every job of it is asked at, unless a dialog says otherwise.
  const tune = making.tuneParts(now, making.tuned(now), (k, v) => making.tune(now, k, v), { words: false });
  $('drawsTune').replaceChildren(...tune);
  $('drawsTune').hidden = !tune.length;
  create.render();
  three.renderSoon();
}
$('drawsWith').addEventListener('change', () => making.choose($('drawsWith').value));

/**
 * The board, the conversations and the keys read again from the agent (D653):
 * what was changed here is saved first. The view, the tab and what is typed in
 * the chat stay; what could be undone does not. While something is being made,
 * or is shown to be kept, the board is left as it is, since that is to be put on it.
 */
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const button = $('boardRefresh');
  button.classList.add('busy');
  button.disabled = true;
  try {
    const list = await loadSessions();
    if (list.length) conversations = list;
    paramsCache.clear();
    await making.drawers();
    // Made and not kept yet, or being picked apart: gone, were the board read again now.
    const held = making.busy() || create.busy || shown.on || split.picking;
    if (state.id && held) {
      state.media = await api.media(state.id).catch(() => state.media);
      renderSections();
      await syncFromAgent();
      showChat(state.id);
    } else if (state.id) {
      await saveNow();
      const chosen = state.chosen;
      const was3d = three.on;
      const tab = document.querySelector('.tab.active')?.dataset.tab;
      await openBoard(state.id, { again: true });
      if (chosen && layerById(chosen)) choose(chosen);
      if (was3d) await three.open();
      if (tab && (tab !== 'three' || three.on)) setTab(tab);
    }
    showDrawers();
    const found = making.known();
    note(found.why ?? (held ? 'Your keys are read again. The board is left as it is until what is being made is done and kept, or closed.' : 'The board and your keys are read again.'), found.why ? 7000 : 3000);
  } catch (err) {
    note(`Not read again: ${err.message}`, 7000);
  } finally {
    refreshing = false;
    button.classList.remove('busy');
    button.disabled = false;
  }
}
$('boardRefresh').addEventListener('click', refresh);

start();
