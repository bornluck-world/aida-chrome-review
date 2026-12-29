import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { aidaHome } from './config.js';
import { downloadPart, placeDownload } from './downloads.js';
import { isSessionId } from './sessions/store.js';
import { MAPS } from './chat/board-maps.js';
import { childrenOf, hasPixels, inOrder, insideOf, isGroup, placed, withInside, wrongWith } from '../../extension/drawboard/tree.js';
import { shapeBox } from '../../extension/drawboard/svg.js';
import { cleanScene } from '../../extension/drawboard/scene.js';

/**
 * Drawboards (D440): one board a conversation, under
 * `.aida/drawboards/<conversation id>/`:
 *   - `board.json`, the board: its size, the next layer id, its layers
 *     (bottom first) and, later, its Generator sections and Tray;
 *   - `layers/<layer id>.png`, each layer's pixels;
 *   - `maps/<layer id>-<map>.png`, a picture's depth, normals, segments,
 *     background and its depth (D622), named on its layer;
 *   - `input/`, what the page sends a request for Nano Banana 3 to be made
 *     of, and `made/<job>/`, what came back of one;
 *   - `board.v1.json`, the board as it was before it had groups (D622);
 *   - `exports/`, what was downloaded from it (listed in Manage → Image).
 * `.aida/drawboards/last.json` names the board last saved, for `/drawboard`
 * opened with none chosen. Uploaded fonts are `.aida/fonts/`, on every board.
 *
 * The page is the one that knows what a board looks like; this keeps it, and
 * checks only what would be unsafe or unreadable to keep: ids, kinds,
 * numbers, lengths. A board removed with its conversation is kept (D439).
 */

export const BOARDS_DIR = 'drawboards';
export const FONTS_DIR = 'fonts';
export const LAYER_KINDS = ['paint', 'image', 'text', 'mask', 'placement', 'group', 'shape', 'vector'];
export const SHAPES = ['line', 'rect', 'ellipse', 'arrow'];
/** A vector layer's SVG, at most; a longer one is kept as a picture. */
export const VECTOR_MAX = 512 * 1024;
/** How many times down a picture may be split (D622): what a new board starts with, and the most. */
export const LEVELS = 3;
export const LEVELS_MAX = 6;
/** A layer's pixels, as one PNG: past this, refused (an 8K board is 256 MB raw, far less as PNG). */
export const LAYER_MAX_BYTES = 512 * 1024 * 1024;
export const FONT_MAX_BYTES = 20 * 1024 * 1024;
export const NEW_BOARD_SIZE = 1024;

const LAYER_ID = /^l\d{3,7}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FONT_TYPES = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };

export class BoardError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const boardsDir = (home = aidaHome()) => join(home, BOARDS_DIR);
const boardDir = (id, home) => join(boardsDir(home), id);
const fontsDir = (home = aidaHome()) => join(home, FONTS_DIR);

/** A board is named by its conversation's id, and nothing else reaches the disk. */
export function checkBoardId(id) {
  if (!isSessionId(id)) throw new BoardError(400, 'invalid_board', 'A board is named by its conversation id.');
  return id;
}

export function checkLayerId(id) {
  if (typeof id !== 'string' || !LAYER_ID.test(id)) throw new BoardError(400, 'invalid_layer', 'A layer id is l and three or more digits, as l001.');
  return id;
}

/** A layer's id from its number: `l001`, …, `l999`, `l1000`. */
export function layerId(n) {
  return `l${String(n).padStart(3, '0')}`;
}

/** An empty board: the starting size, nothing drawn, ids from l001. */
export function newBoard() {
  return { version: 2, width: NEW_BOARD_SIZE, height: NEW_BOARD_SIZE, sized: false, nextId: 1, levels: LEVELS, layers: [], sections: [], opsSeen: 0 };
}

const finite = (v, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const COLOUR = /^#[0-9a-f]{6}$/i;

/** A shape (D622): which, from and to where on its own layer, how thick, its colour, filled or not. */
function cleanShape(shape) {
  const s = shape && typeof shape === 'object' ? shape : {};
  const point = (p) => (Array.isArray(p) ? [finite(p[0]), finite(p[1])] : [0, 0]);
  return {
    kind: SHAPES.includes(s.kind) ? s.kind : 'rect',
    from: point(s.from),
    to: point(s.to),
    size: Math.min(4000, Math.max(0.1, finite(s.size, 6))),
    color: COLOUR.test(s.color ?? '') ? s.color : '#000000',
    filled: s.filled === true,
  };
}

/** A layer's maps (D622), each what the agent or the page says of it; null when it has none. */
function cleanMaps(maps) {
  if (!maps || typeof maps !== 'object') return null;
  const out = {};
  for (const map of MAPS) {
    const m = maps[map];
    if (!m || typeof m !== 'object') continue;
    out[map] = {
      w: Math.max(0, Math.round(finite(m.w))),
      h: Math.max(0, Math.round(finite(m.h))),
      at: Math.max(0, Math.round(finite(m.at))),
      edits: Number.isInteger(m.edits) ? m.edits : 0,
      ...(typeof m.size === 'string' ? { size: m.size.slice(0, 8) } : {}),
      ...(m.dropped === true ? { dropped: true } : {}),
      ...(Array.isArray(m.names) && m.names.length ? {
        names: m.names.slice(0, 40).filter((n) => n && typeof n.name === 'string' && Array.isArray(n.color))
          .map((n) => ({ name: n.name.slice(0, 60), color: n.color.slice(0, 3).map((v) => Math.min(255, Math.max(0, Math.round(finite(v))))) })),
      } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** One layer as kept: what the page sent, its fields checked and bounded. */
function cleanLayer(layer) {
  if (!layer || typeof layer !== 'object') throw new BoardError(400, 'invalid_board', 'Each layer is an object.');
  const id = checkLayerId(layer.id);
  if (!LAYER_KINDS.includes(layer.kind)) throw new BoardError(400, 'invalid_board', `A layer's kind is one of ${LAYER_KINDS.join(', ')}.`);
  const out = {
    id,
    kind: layer.kind,
    name: text(layer.name, 200),
    visible: layer.visible !== false,
    tick: layer.tick === true,
    opacity: Math.min(1, Math.max(0, finite(layer.opacity, 1))),
    x: finite(layer.x),
    y: finite(layer.y),
    scale: Math.min(1000, Math.max(0.001, finite(layer.scale, 1))),
    rotation: finite(layer.rotation),
    w: Math.max(0, Math.round(finite(layer.w))),
    h: Math.max(0, Math.round(finite(layer.h))),
  };
  // Its group (D622). Masks and the placement mask stay outside groups.
  if (layer.parent != null && layer.kind !== 'mask' && layer.kind !== 'placement') out.parent = checkLayerId(layer.parent);
  if (layer.kind === 'group' && layer.folded === true) out.folded = true;
  // Where it stands in 3D, when it was moved nearer or farther.
  if (layer.distance > 0) out.distance = Math.min(1000, Math.max(0.01, finite(layer.distance, 1)));
  if (layer.kind === 'shape') out.shape = cleanShape(layer.shape);
  if (layer.kind === 'vector') out.svg = text(layer.svg, VECTOR_MAX);
  // An object cut out of a picture: which, and where in it, so it finds its part of the picture's maps.
  if (layer.kind === 'image' && layer.cut && typeof layer.cut === 'object' && LAYER_ID.test(layer.cut.of ?? '')) {
    out.cut = {
      of: layer.cut.of,
      x: finite(layer.cut.x),
      y: finite(layer.cut.y),
      k: Math.min(1000, Math.max(0.001, finite(layer.cut.k, 1))),
      level: Math.min(99, Math.max(1, Math.round(finite(layer.cut.level, 1)))),
      ...(layer.cut.back === true ? { back: true } : {}),
    };
  }
  if (layer.kind === 'mask') {
    out.color = COLOUR.test(layer.color ?? '') ? layer.color : '#ff3b30';
    out.description = text(layer.description, 2000);
  }
  // A picture the agent put on the board from the Tray (D452): where the page
  // takes its pixels from while the board has none saved for it.
  if (layer.kind === 'image' && Number.isInteger(layer.from?.tray) && layer.from.tray > 0) out.from = { tray: layer.from.tray };
  // How many times its pixels have changed, so a map knows whether it still fits them (D622).
  if (Number.isInteger(layer.edits) && layer.edits !== 0) out.edits = layer.edits;
  const maps = cleanMaps(layer.maps);
  if (maps) out.maps = maps;
  if (layer.kind === 'text' && layer.text && typeof layer.text === 'object') {
    out.text = {
      value: text(layer.text.value, 20_000),
      font: text(layer.text.font, 200),
      size: Math.min(4000, Math.max(1, finite(layer.text.size, 48))),
      color: COLOUR.test(layer.text.color ?? '') ? layer.text.color : '#000000',
      // As a line of an SVG set it (D622).
      ...(Number.isFinite(layer.text.weight) && layer.text.weight !== 400 ? { weight: Math.min(1000, Math.max(1, layer.text.weight)) } : {}),
      ...(layer.text.italic === true ? { italic: true } : {}),
      ...(Number.isFinite(layer.text.spacing) && layer.text.spacing !== 0 ? { spacing: Math.min(1000, Math.max(-1000, layer.text.spacing)) } : {}),
    };
  }
  return out;
}

/** The board the page sent, checked: refused with why if it cannot be kept. */
export function cleanBoard(board) {
  if (!board || typeof board !== 'object' || Array.isArray(board)) throw new BoardError(400, 'invalid_board', 'A board is an object.');
  const width = Math.round(finite(board.width));
  const height = Math.round(finite(board.height));
  if (width < 1 || height < 1) throw new BoardError(400, 'invalid_board', 'A board is at least 1 × 1.');
  if (!Array.isArray(board.layers)) throw new BoardError(400, 'invalid_board', 'layers is a list.');
  const cleaned = board.layers.map(cleanLayer);
  // Groups (D622): a tree, or refused; then each group's layers together.
  const wrong = wrongWith(cleaned);
  if (wrong) throw new BoardError(400, 'invalid_board', wrong);
  const layers = inOrder(cleaned);
  const ids = new Set(layers.map((l) => l.id));
  if (ids.size !== layers.length) throw new BoardError(400, 'invalid_board', 'Two layers have the same id.');
  if (layers.filter((l) => l.kind === 'placement').length > 1) throw new BoardError(400, 'invalid_board', 'A board has one placement mask.');
  const highest = Math.max(0, ...layers.map((l) => Number(l.id.slice(1))));
  return {
    version: 2,
    width,
    height,
    sized: board.sized === true,
    // Never reused (D439): at least one past every id the board holds.
    nextId: Math.max(highest + 1, Math.round(finite(board.nextId, 1))),
    levels: Math.min(LEVELS_MAX, Math.max(1, Math.round(finite(board.levels, LEVELS)))),
    // How it stands in 3D (D622), once it has been looked at there.
    ...(board.scene && typeof board.scene === 'object' ? { scene: cleanScene(board.scene) } : {}),
    layers,
    sections: uniqueIds((Array.isArray(board.sections) ? board.sections : []).slice(0, SECTIONS_MAX).map(cleanSection)),
    // The model's actions the page has applied (D441), so a save never undoes one it has not seen.
    opsSeen: Math.max(0, Math.round(finite(board.opsSeen, 0))),
  };
}

export const SECTIONS_MAX = 12;
export const SECTION_PARAMS = ['output', 'aspect_ratio', 'resolution', 'quality', 'effort', 'output_format', 'transparent_background'];

/**
 * A generator's id (D452): `g1`, `g2`… shown as `#g1`. Boards saved before
 * named them `s1`… (sections, D441): read as `g1`…, the same number.
 */
const GENERATOR_ID = /^[sg]([0-9a-z]{1,16})$/;
export const generatorId = (raw) => {
  const m = GENERATOR_ID.exec(String(raw ?? '').trim().replace(/^#/, '').toLowerCase());
  return m ? `g${m[1]}` : null;
};

/** Two generators never share an id: a later one takes the next free number. */
function uniqueIds(generators) {
  const seen = new Set();
  return generators.map((g) => {
    if (!seen.has(g.id)) {
      seen.add(g.id);
      return g;
    }
    let n = 1;
    while (seen.has(`g${n}`)) n += 1;
    seen.add(`g${n}`);
    return { ...g, id: `g${n}` };
  });
}

/** The id the next generator gets on this board. */
export function nextGeneratorId(board) {
  let n = (board?.sections?.length ?? 0) + 1;
  while ((board?.sections ?? []).some((g) => g.id === `g${n}`)) n += 1;
  return `g${n}`;
}

/**
 * A generator (D441, called a section until D452): its name, whether it is
 * on, its image model (`{ provider, model }`, any picture model ticked on a
 * key), its prompt, its parameters, and how many pictures it makes (1–4).
 * Kept under `sections` in `board.json`, as before.
 */
function cleanSection(section, i) {
  const s = section && typeof section === 'object' ? section : {};
  const model = s.model && typeof s.model.provider === 'string' && typeof s.model.model === 'string'
    ? { provider: s.model.provider.slice(0, 200), model: s.model.model.slice(0, 200) }
    : null;
  const params = {};
  for (const key of SECTION_PARAMS) {
    const v = s.params?.[key];
    if (key === 'transparent_background') {
      if (v === true || v === false) params[key] = v;
    } else if (typeof v === 'string' && v && v.length <= 40) params[key] = v;
  }
  return {
    id: generatorId(s.id) ?? `g${i + 1}`,
    // A name the page gave by default before D452 is renamed with it.
    name: (text(s.name, 80) || `Generator ${i + 1}`).replace(/^Section (\d+)$/, 'Generator $1'),
    on: s.on !== false,
    model,
    prompt: text(s.prompt, 4000),
    params,
    count: Math.min(4, Math.max(1, Math.round(finite(s.count, 1)))),
  };
}

async function writeAtomic(path, data) {
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, path);
}

/** The board, or an empty one when it has never been saved. */
export async function readBoard(id, home = aidaHome()) {
  checkBoardId(id);
  try {
    const kept = JSON.parse(await readFile(join(boardDir(id, home), 'board.json'), 'utf8'));
    return { ...cleanBoard(kept), saved: true };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ...newBoard(), saved: false };
    if (err instanceof BoardError || err instanceof SyntaxError) return { ...newBoard(), saved: false, unreadable: true };
    throw err;
  }
}

/**
 * Keep the board, and drop the pixels of any layer it no longer has. The page
 * saves the board before a new layer's pixels, so a layer just made is never
 * one dropped.
 */
export async function saveBoard(id, board, home = aidaHome()) {
  checkBoardId(id);
  const clean = cleanBoard(board);
  // The model acted on the board since the page last looked (D441): the page
  // applies that first, so its save never undoes a layer placed or a tick.
  if (readOps(id, home).ops.some((op) => op.n > clean.opsSeen)) {
    throw new BoardError(409, 'board_changed', 'The model changed the board: read it again, then save.');
  }
  const dir = boardDir(id, home);
  await mkdir(join(dir, 'layers'), { recursive: true, mode: 0o700 });
  keepFirst(dir);
  await writeAtomic(join(dir, 'board.json'), `${JSON.stringify({ ...clean, savedAt: Date.now() }, null, 2)}\n`);
  const kept = new Set(clean.layers.map((l) => `${l.id}.png`));
  for (const file of await readdir(join(dir, 'layers'))) {
    if (file.endsWith('.png') && !kept.has(file)) await rm(join(dir, 'layers', file), { force: true });
  }
  // What goes to the model is only what is ticked: an unticked layer's render goes.
  const ticked = new Set(clean.layers.filter((l) => l.tick).map((l) => l.id));
  for (const file of listDir(join(dir, SEND_DIR))) {
    const m = SEND_NAME.exec(file);
    if (!m || !ticked.has(m[1])) await rm(join(dir, SEND_DIR, file), { force: true });
  }
  await writeAtomic(join(boardsDir(home), 'last.json'), `${JSON.stringify({ id })}\n`);
  return clean;
}

/** The board as it was before it had groups (D622), kept once, before it is first saved with them. */
function keepFirst(dir) {
  const from = join(dir, 'board.json');
  const to = join(dir, 'board.v1.json');
  if (existsSync(to) || !existsSync(from)) return;
  try {
    const text = readFileSync(from, 'utf8');
    if ((JSON.parse(text).version ?? 1) === 1) writeFileSync(to, text, { mode: 0o600 });
  } catch { /* one that cannot be read is refused where it is read */ }
}

/** The board last saved, or null. */
export async function lastBoard(home = aidaHome()) {
  try {
    const { id } = JSON.parse(await readFile(join(boardsDir(home), 'last.json'), 'utf8'));
    return isSessionId(id) ? id : null;
  } catch {
    return null;
  }
}

export const layerPath = (id, layer, home = aidaHome()) => join(boardDir(checkBoardId(id), home), 'layers', `${checkLayerId(layer)}.png`);

/**
 * Save a stream as a file, refused past `max` bytes or when its first bytes
 * are not what `check` wants. Written beside, then moved into place, so a
 * failed upload leaves what was there.
 */
async function saveStream(stream, path, { max, check }) {
  const temp = `${path}.${randomBytes(4).toString('hex')}.part`;
  let bytes = 0;
  let head = Buffer.alloc(0);
  const counter = async function* count(source) {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > max) throw new BoardError(413, 'too_large', `Past ${Math.round(max / 1048576)} MB.`);
      if (head.length < 24) {
        head = Buffer.concat([head, chunk]).subarray(0, 24);
        // Refused as soon as its first bytes say what it is not.
        const why = head.length >= 24 ? check(head) : null;
        if (why) throw new BoardError(415, 'unsupported_type', why);
      }
      yield chunk;
    }
  };
  try {
    await pipeline(stream, counter, createWriteStream(temp, { mode: 0o600 }));
    const why = check(head);
    if (why) throw new BoardError(415, 'unsupported_type', why);
    await rename(temp, path);
    return { bytes, head };
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

const notSvg = (head) => (head.length && head.toString('latin1').replace(/^\xEF\xBB\xBF/, '').trimStart().startsWith('<') ? null : 'An SVG is sent as one.');
const notPng = (head) => (head.subarray(0, 8).equals(PNG_MAGIC) ? null : 'A layer is sent as a PNG.');

/** A layer's pixels, as a PNG. Its board must be saved first, so the layer is one it has. */
export async function saveLayer(id, layer, stream, home = aidaHome()) {
  const path = layerPath(id, layer, home);
  await mkdir(join(boardDir(id, home), 'layers'), { recursive: true, mode: 0o700 });
  return (await saveStream(stream, path, { max: LAYER_MAX_BYTES, check: notPng })).bytes;
}

/* ---------- a picture's maps, and what goes to and comes from Nano Banana 3 (D622) ---------- */

export function checkMap(map) {
  if (!MAPS.includes(map)) throw new BoardError(400, 'invalid_map', `A map is one of ${MAPS.join(', ')}.`);
  return map;
}

export const mapPath = (id, layer, map, home = aidaHome()) => join(boardDir(checkBoardId(id), home), 'maps', `${checkLayerId(layer)}-${checkMap(map)}.png`);
export const madeDir = (id, home = aidaHome()) => join(boardDir(checkBoardId(id), home), 'made');

const INPUT_NAME = /^(l\d{3,7}|board)(-marks|-mask|-guide)?$/;
export function inputPath(id, name, home = aidaHome()) {
  if (!INPUT_NAME.test(name ?? '')) throw new BoardError(400, 'invalid_layer', 'What is sent is named by its layer, as l001.');
  return join(boardDir(checkBoardId(id), home), 'input', `${name}.png`);
}

/** A map dropped on the board, as a PNG; its layer is told of it by the page. */
export async function saveMap(id, layer, map, stream, home = aidaHome()) {
  const path = mapPath(id, layer, map, home);
  await mkdir(join(boardDir(id, home), 'maps'), { recursive: true, mode: 0o700 });
  const { bytes, head } = await saveStream(stream, path, { max: LAYER_MAX_BYTES, check: notPng });
  return { bytes, ...(pngSize(head) ?? {}) };
}

/** What a request is to be made of, as the page drew it: a group flattened, the objects to take away. */
export async function saveInput(id, name, stream, home = aidaHome()) {
  const path = inputPath(id, name, home);
  await mkdir(join(boardDir(id, home), 'input'), { recursive: true, mode: 0o700 });
  return (await saveStream(stream, path, { max: LAYER_MAX_BYTES, check: notPng })).bytes;
}

/**
 * Something downloaded from the board (D440), kept in its `exports/` for
 * Manage → Image: `{ path, bytes }`.
 */
export async function saveExport(id, stream, home = aidaHome()) {
  checkBoardId(id);
  const dir = join(boardDir(id, home), 'exports');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const path = join(dir, `${stamp}-${randomBytes(6).toString('hex')}.png`);
  const { bytes, head } = await saveStream(stream, path, { max: LAYER_MAX_BYTES, check: notPng });
  return { path, bytes, ...(pngSize(head) ?? {}) };
}

/**
 * A part Keep my pixels cut out on the page (D633), kept as Split's own
 * are: in Downloads and in Made, under Layers. `{ part, of, fileName }`;
 * answers what the Tray added.
 */
export async function keepCutPart(id, stream, { part, of = null, fileName }, home = aidaHome()) {
  checkBoardId(id);
  const name = String(part ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!name) throw new BoardError(400, 'invalid_request', 'Say what the part is.');
  const layer = of == null || of === '' ? null : checkLayerId(of);
  const temp = downloadPart(home);
  try {
    const { bytes, head } = await saveStream(stream, temp, { max: LAYER_MAX_BYTES, check: notPng });
    const size = pngSize(head);
    const placed = await placeDownload({ home, part: temp, name: fileName, record: { kind: 'image', sessionId: id, mediaType: 'image/png', ...(size ?? {}) } });
    return addToTray(id, [{
      stored: placed.stored, path: placed.path, name: placed.name, mediaType: 'image/png', bytes, width: size?.width ?? null, height: size?.height ?? null,
      section: 'Split', part: name, way: 'keep', model: null, cost: null, references: layer ? [layer] : [],
    }], { home })[0];
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

/** An SVG downloaded from a board (D622), kept in Downloads: text, so never among the pictures AIDA shows. */
export async function saveSvgExport(id, stream, name, home = aidaHome()) {
  checkBoardId(id);
  const part = downloadPart(home);
  const { bytes } = await saveStream(stream, part, { max: LAYER_MAX_BYTES, check: notSvg });
  const placed = await placeDownload({ home, part, name, record: { kind: 'svg', sessionId: id, mediaType: 'image/svg+xml' } });
  return { ...placed, bytes };
}

/** A PNG's width and height from its header, or null. */
export function pngSize(head) {
  if (!Buffer.isBuffer(head) || head.length < 24 || !head.subarray(0, 8).equals(PNG_MAGIC)) return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** What a font file is by its first bytes: `woff2`, `woff`, `ttf`, `otf`, or null. */
export function fontKind(head) {
  const tag = head.subarray(0, 4).toString('latin1');
  if (tag === 'wOF2') return 'woff2';
  if (tag === 'wOFF') return 'woff';
  if (tag === 'OTTO') return 'otf';
  if (tag === 'true' || head.subarray(0, 4).equals(Buffer.from([0, 1, 0, 0]))) return 'ttf';
  return null;
}

/** A font's name for the list, from its file name: letters, digits, spaces, dashes. */
export function fontName(name) {
  const base = String(name ?? '').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 80);
  return base || 'Font';
}

/** The uploaded fonts: `[{ file, name, mediaType }]`, by name. */
export async function listFonts(home = aidaHome()) {
  let files;
  try {
    files = await readdir(fontsDir(home));
  } catch {
    return [];
  }
  return files
    .map((file) => {
      const m = /^(.+)\.([0-9a-f]{8})\.(woff2|woff|ttf|otf)$/.exec(file);
      return m ? { file, name: m[1], mediaType: FONT_TYPES[m[3]] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The uploaded fonts' names, read at once, for a text layer the chat adds (D452). */
export function listFontsSync(home = aidaHome()) {
  return listDir(fontsDir(home))
    .map((file) => /^(.+)\.([0-9a-f]{8})\.(woff2|woff|ttf|otf)$/.exec(file)?.[1])
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

/** Save an uploaded font, refused unless its bytes are a font. */
export async function saveFont(name, stream, home = aidaHome()) {
  await mkdir(fontsDir(home), { recursive: true, mode: 0o700 });
  const temp = join(fontsDir(home), `upload.${randomBytes(4).toString('hex')}.tmp`);
  const { head } = await saveStream(stream, temp, { max: FONT_MAX_BYTES, check: (h) => (fontKind(h) ? null : 'Not a font file: TTF, OTF, WOFF or WOFF2.') });
  const kind = fontKind(head);
  const file = `${fontName(name)}.${randomBytes(4).toString('hex')}.${kind}`;
  await rename(temp, join(fontsDir(home), file));
  return { file, name: fontName(name), mediaType: FONT_TYPES[kind] };
}

/** An uploaded font's path and type, if `file` is one of them; else null. */
export async function fontFile(file, home = aidaHome()) {
  const found = (await listFonts(home)).find((f) => f.file === file);
  if (!found) return null;
  const path = join(fontsDir(home), found.file);
  try {
    return (await stat(path)).isFile() ? { path, mediaType: found.mediaType } : null;
  } catch {
    return null;
  }
}

/* ---------- what goes to the model (D441) ---------- */

/**
 * Each ticked layer as the page renders it for the model, at the board's
 * size, kept as the board changes (D439: "those mask is generate in real
 * time"): `l002.png` a picture layer, `l005-mask.png` a drawn mask
 * (transparent where the picture may change, as `mask_image` takes it) and
 * `l005-guide.png` the same as a black-and-white guide, `l003-placement.png`
 * the placement mask.
 */
export const SEND_DIR = 'send';
export const SEND_NAME = /^(l\d{3,7})(-mask|-guide|-placement)?\.png$/;

export const sendDir = (id, home = aidaHome()) => join(boardDir(checkBoardId(id), home), SEND_DIR);

function listDir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export async function saveSend(id, name, stream, home = aidaHome()) {
  const m = SEND_NAME.exec(name ?? '');
  if (!m) throw new BoardError(400, 'invalid_layer', 'A render is named by its layer, as l002.png or l005-mask.png.');
  const board = await readBoard(id, home);
  const layer = board.layers.find((l) => l.id === m[1]);
  if (!layer || !layer.tick) throw new BoardError(409, 'not_ticked', 'Only a ticked layer goes to the model.');
  const dir = sendDir(id, home);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return (await saveStream(stream, join(dir, name), { max: LAYER_MAX_BYTES, check: notPng })).bytes;
}

/** The renders on disk, `{ name: path }`. */
export function sendFiles(id, home = aidaHome()) {
  const dir = sendDir(id, home);
  return Object.fromEntries(listDir(dir).filter((name) => SEND_NAME.test(name)).map((name) => [name, join(dir, name)]));
}

/** The board as saved, read at once, for a turn's context (D441); null when there is none. */
export function readBoardSync(id, home = aidaHome()) {
  try {
    if (!isSessionId(id)) return null;
    return cleanBoard(JSON.parse(readFileSync(join(boardDir(id, home), 'board.json'), 'utf8')));
  } catch {
    return null;
  }
}

/** Whether a conversation has a board. */
export function hasBoard(id, home = aidaHome()) {
  return isSessionId(id) && existsSync(join(boardDir(id, home), 'board.json'));
}

function writeJsonSync(path, value) {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/* ---------- the Tray (D441): every picture made for the board, kept by the agent ---------- */

const trayFile = (id, home) => join(boardDir(checkBoardId(id), home), 'tray.json');

/** `{ next, pictures }`, oldest first. */
export function readTray(id, home = aidaHome()) {
  try {
    const t = JSON.parse(readFileSync(trayFile(id, home), 'utf8'));
    return { next: Math.max(1, Math.round(finite(t.next, 1))), pictures: Array.isArray(t.pictures) ? t.pictures : [] };
  } catch {
    return { next: 1, pictures: [] };
  }
}

/**
 * Add made pictures to the Tray as one Send (`send`, its time): read and
 * written at once, nothing awaited between, so two calls in one turn keep
 * each other's. Returns the pictures with their numbers.
 */
export function addToTray(id, pictures, { send = Date.now(), home = aidaHome() } = {}) {
  const tray = readTray(id, home);
  const added = pictures.map((p) => ({ n: tray.next++, send, at: Date.now(), ...p }));
  tray.pictures.push(...added);
  writeJsonSync(trayFile(id, home), tray);
  return added;
}

export function removeFromTray(id, n, home = aidaHome()) {
  const tray = readTray(id, home);
  const before = tray.pictures.length;
  tray.pictures = tray.pictures.filter((p) => p.n !== n);
  if (tray.pictures.length === before) return false;
  writeJsonSync(trayFile(id, home), tray);
  return true;
}

/* ---------- the model's actions on the board (D441) ---------- */

/**
 * `board_place` and `board_tick` are kept here for the page to apply: the
 * page holds the board while it is open, so the agent never writes
 * `board.json` behind it. `{ next, ops }`; an op is `{ n, op, ... }`.
 */
const opsFile = (id, home) => join(boardDir(checkBoardId(id), home), 'ops.json');

export function readOps(id, home = aidaHome()) {
  try {
    const o = JSON.parse(readFileSync(opsFile(id, home), 'utf8'));
    return { next: Math.max(1, Math.round(finite(o.next, 1))), ops: Array.isArray(o.ops) ? o.ops : [] };
  } catch {
    return { next: 1, ops: [] };
  }
}

export function addOp(id, op, home = aidaHome()) {
  const ops = readOps(id, home);
  const added = { n: ops.next++, at: Date.now(), ...op };
  ops.ops.push(added);
  // A board never opened keeps only so many: the oldest the agent applied
  // itself go first, since the board already holds them (D452).
  while (ops.ops.length > OPS_KEPT) {
    const i = ops.ops.findIndex((o) => o.applied);
    ops.ops.splice(i < 0 ? 0 : i, 1);
  }
  writeJsonSync(opsFile(id, home), ops);
  return added;
}

/** The page applied every op up to `upTo`: they go; the numbering goes on. */
export function ackOps(id, upTo, home = aidaHome()) {
  const ops = readOps(id, home);
  ops.ops = ops.ops.filter((op) => op.n > upTo);
  writeJsonSync(opsFile(id, home), ops);
  return ops;
}

/** The ticks as they will be once the page applies the model's pending `board_tick`s. */
export function ticksOf(board, ops) {
  const ticks = new Map(board.layers.map((l) => [l.id, l.tick]));
  for (const op of ops.ops) {
    // One the agent applied itself is in the board already (D452).
    if (op.op !== 'tick' || op.applied) continue;
    for (const lid of op.ids ?? []) if (ticks.has(lid)) ticks.set(lid, op.tick === true);
  }
  return ticks;
}

/* ---------- changes the agent applies itself (D452) ---------- */

/**
 * The model's changes that draw nothing: a layer's settings, its place in the
 * order, a layer deleted, a generator, the board's size, ticks. Applied to
 * `board.json` at once, so they hold with the board closed, and queued with
 * their final values (`applied: true`) so a page that has the board open
 * takes the same change: applying one twice changes nothing more. The page's
 * save is refused until it has taken them (`saveBoard`), so a page left open
 * cannot write over one.
 */
export const DIRECT_OPS = new Set(['layer', 'layers', 'move', 'delete', 'generator', 'size', 'tick', 'add', 'maps']);
/** How many queued actions are kept for a page that never opens: the oldest applied ones go first. */
const OPS_KEPT = 500;
const LAYER_PROPS = ['name', 'visible', 'tick', 'opacity', 'x', 'y', 'scale', 'rotation', 'color', 'description'];

/** A layer's centre on the board: its own centre through its matrix (rotation in degrees, about its top-left). */
export function layerCentre(l) {
  const r = (finite(l.rotation) * Math.PI) / 180;
  const s = finite(l.scale, 1);
  const cos = Math.cos(r) * s;
  const sin = Math.sin(r) * s;
  return [cos * (l.w / 2) - sin * (l.h / 2) + finite(l.x), sin * (l.w / 2) + cos * (l.h / 2) + finite(l.y)];
}

/** Where a layer's top-left goes for its centre to be at `[cx, cy]` at `scale` and `rotation`. */
function cornerFor(l, [cx, cy], scale, rotation) {
  const r = (rotation * Math.PI) / 180;
  const cos = Math.cos(r) * scale;
  const sin = Math.sin(r) * scale;
  return { x: cx - (cos * (l.w / 2) - sin * (l.h / 2)), y: cy - (sin * (l.w / 2) + cos * (l.h / 2)) };
}

const round = (v, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/** Where a point of a layer's own is on the board. */
function onBoard(l, [x, y]) {
  const r = (finite(l.rotation) * Math.PI) / 180;
  const s = finite(l.scale, 1);
  return [s * (Math.cos(r) * x - Math.sin(r) * y) + finite(l.x), s * (Math.sin(r) * x + Math.cos(r) * y) + finite(l.y)];
}

/** The rectangle of the board all a group holds lies in (D622): `{ x, y, w, h }`, or null when it holds nothing. */
export function groupBox(layers, group) {
  const points = insideOf(layers, group.id).filter(hasPixels)
    .flatMap((l) => [[0, 0], [l.w, 0], [0, l.h], [l.w, l.h]].map((p) => onBoard(l, p)));
  if (!points.length) return null;
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

const SHAPE_NAMES = { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow' };
const SHAPE_PROPS = ['kind', 'size', 'color', 'filled'];
const pointOf = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
/** A shape as drawn: only a rectangle and an ellipse are filled. */
function shapeOf(shape) {
  const s = cleanShape(shape);
  return { ...s, filled: s.filled && (s.kind === 'rect' || s.kind === 'ellipse') };
}

/** A mask's colour by how many masks there are, as the page gives one (`paint.js`). */
export const MASK_COLOURS = ['#ff3b30', '#007aff', '#34c759', '#ff9500', '#af52de', '#00c7be', '#ff2d55', '#ffcc00'];
export const TEXT_FONTS = ['Inter', 'Lora', 'JetBrains Mono', 'Caveat'];

/**
 * About the size a text layer comes to, from the page's own measure
 * (`renderText`): the page draws it, measures it and sets the true size,
 * keeping its centre (D452).
 */
export function textBox({ value, size }) {
  const lines = String(value || ' ').split('\n');
  const pad = Math.ceil(size * 0.2);
  const longest = Math.max(...lines.map((l) => l.length), 1);
  return { w: Math.ceil(longest * size * 0.55) + pad * 2, h: Math.ceil(size * 1.25) * lines.length + pad * 2 };
}

/** Flat drawing layers grow (or, on a board not yet sized, take) the board's size, as the page's resize does. */
function growFlat(board, W, H) {
  for (const l of board.layers) {
    if ((l.kind !== 'paint' && l.kind !== 'mask') || l.scale !== 1 || l.rotation !== 0) continue;
    l.w = Math.max(board.sized ? l.w : 0, Math.ceil(W - l.x));
    l.h = Math.max(board.sized ? l.h : 0, Math.ceil(H - l.y));
  }
}

/** Where a new layer goes: above `above`, at the top of the group `into`, or on top (under the placement mask). */
function insertAt(board, layers, above, into) {
  const pixels = layers.filter((l) => l.kind !== 'placement');
  const placement = layers.filter((l) => l.kind === 'placement');
  let at = board.layers.filter((l) => l.kind !== 'placement').length;
  if (above) {
    const other = findLayer(board, above);
    if (other.kind === 'placement') throw new BoardError(400, 'not_movable', 'Nothing goes above the placement mask.');
    at = board.layers.indexOf(other) + 1;
    // Above a layer that is in a group is in that group too (D622), but for a mask.
    if (other.parent) for (const l of pixels) if (l.kind !== 'mask') l.parent = other.parent;
  } else if (into) {
    const group = findLayer(board, into);
    if (!isGroup(group)) throw new BoardError(400, 'not_a_group', `#${group.id} is not a group.`);
    if (pixels.some((l) => l.kind === 'mask')) throw new BoardError(400, 'not_movable', 'A mask stays outside groups.');
    for (const l of pixels) l.parent = group.id;
  }
  board.layers.splice(at, 0, ...pixels);
  board.layers.push(...placement);
  board.layers = inOrder(board.layers);
}

/**
 * A new layer (D452), with the next id: `paint`, `mask` (its colour, a
 * description), `text` (`text: { value, font, size, color }`, placed by its
 * centre) or `image` (`picture: { tray, width, height }`, a Tray picture:
 * fitted inside the board and centred, or the board's size taken from it
 * when the board has none yet, as the page places one), `shape` (`shape:
 * { kind, from, to, size, color, filled }`, from and to in board points) or
 * `group` (`inside`, the layers that go in it, D622). Text and pictures get
 * the placement mask with them when the board has none.
 */
function addLayer(board, change) {
  const kind = change.kind;
  if (!['paint', 'mask', 'text', 'image', 'shape', 'group'].includes(kind)) throw new BoardError(400, 'invalid_kind', 'A new layer is paint, mask, text, a shape, a group or a picture.');
  const id = layerId(board.nextId);
  board.nextId += 1;
  const count = board.layers.filter((l) => l.kind === kind).length + 1;
  const defaults = { paint: `Layer ${count}`, mask: `Mask ${count}`, text: 'Text', image: `Picture ${count}`, group: `Group ${count}`, shape: SHAPE_NAMES[change.shape?.kind] ?? 'Shape' };
  const layer = {
    id, kind, name: (typeof change.name === 'string' && change.name.trim() ? change.name.trim() : defaults[kind]).slice(0, 200),
    visible: true, tick: change.tick === true, opacity: 1, x: 0, y: 0, scale: 1, rotation: 0, w: board.width, h: board.height,
  };
  let size = null;
  if (kind === 'mask') {
    layer.color = typeof change.color === 'string' && COLOUR.test(change.color) ? change.color.toLowerCase() : MASK_COLOURS[(count - 1) % MASK_COLOURS.length];
    layer.description = text(change.description, 2000);
  }
  if (kind === 'text') {
    const t = change.text ?? {};
    const value = text(t.value, 20_000);
    if (!value.trim()) throw new BoardError(400, 'no_text', 'A text layer needs its words.');
    layer.text = {
      value,
      font: text(t.font, 200) || 'Inter',
      size: Math.min(4000, Math.max(1, Math.round(finite(t.size, 48)))),
      color: COLOUR.test(t.color ?? '') ? t.color.toLowerCase() : '#000000',
    };
    if (!(typeof change.name === 'string' && change.name.trim())) layer.name = value.split('\n')[0].slice(0, 40) || 'Text';
    Object.assign(layer, textBox(layer.text));
    const centre = Array.isArray(change.centre) && change.centre.every(Number.isFinite) ? change.centre : [board.width / 2, board.height / 2];
    Object.assign(layer, cornerFor(layer, centre, 1, 0));
    board.sized = true;
  }
  if (kind === 'image') {
    const p = change.picture ?? {};
    const w = Math.round(finite(p.width));
    const h = Math.round(finite(p.height));
    if (w < 1 || h < 1) throw new BoardError(400, 'no_size', 'The picture\'s size is not known.');
    Object.assign(layer, { w, h, from: { tray: p.tray } });
    if (!board.sized) {
      // The first picture gives the board its size (D439).
      growFlat(board, w, h);
      board.width = w;
      board.height = h;
      board.sized = true;
      size = { width: w, height: h };
    } else {
      const scale = Math.min(1, board.width / w, board.height / h);
      Object.assign(layer, { x: round((board.width - w * scale) / 2), y: round((board.height - h * scale) / 2), scale: round(scale, 6) });
    }
  }
  if (kind === 'shape') {
    const s = change.shape ?? {};
    if (!SHAPES.includes(s.kind)) throw new BoardError(400, 'invalid_shape', `A shape is one of ${SHAPES.join(', ')}.`);
    if (!pointOf(s.from) || !pointOf(s.to)) throw new BoardError(400, 'invalid_shape', 'A shape goes from one [x, y] to another, in board pixels.');
    const shape = shapeOf(s);
    const { x, y, w, h, from, to } = shapeBox(shape, s.from, s.to);
    Object.assign(layer, { x, y, w, h, shape: { ...shape, from, to } });
    if (Number.isFinite(change.opacity)) layer.opacity = Math.min(1, Math.max(0, change.opacity));
    board.sized = true;
  }
  if (kind === 'group') return addGroup(board, layer, change);
  const added = [layer];
  if ((kind === 'text' || kind === 'image') && !board.layers.some((l) => l.kind === 'placement')) {
    added.push({ id: layerId(board.nextId), kind: 'placement', name: 'Placement', visible: true, tick: false, opacity: 1, x: 0, y: 0, scale: 1, rotation: 0, w: 0, h: 0 });
    board.nextId += 1;
  }
  insertAt(board, added, change.above ?? null, change.into ?? null);
  return { board, op: { op: 'add', layers: added, ...(change.above ? { above: change.above } : {}), ...(size ? { size } : {}) } };
}

/** A new group (D622), in the place of the highest of what goes in it, or where a new layer would go. */
function addGroup(board, group, change) {
  Object.assign(group, { w: 0, h: 0, tick: change.tick === true });
  const named = new Set((change.inside ?? []).map((id) => findLayer(board, id)));
  const wrong = [...named].find((l) => l.kind === 'mask' || l.kind === 'placement');
  if (wrong) throw new BoardError(400, 'not_movable', `#${wrong.id} is a mask: masks stay outside groups.`);
  // What is in a group that goes in already is left where it is.
  const within = new Set([...named].flatMap((l) => insideOf(board.layers, l.id)));
  const inside = board.layers.filter((l) => named.has(l) && !within.has(l));
  if (inside.length && !change.above && !change.into) {
    const top = inside.at(-1);
    if (top.parent) group.parent = top.parent;
    board.layers.splice(board.layers.indexOf(top) + 1, 0, group);
  } else insertAt(board, [group], change.above ?? null, change.into ?? null);
  for (const l of inside) l.parent = group.id;
  const why = wrongWith(board.layers);
  if (why) throw new BoardError(400, 'not_movable', why);
  board.layers = inOrder(board.layers);
  const { above } = change;
  return { board, op: { op: 'add', layers: [group], ...(inside.length ? { inside: inside.map((l) => l.id) } : {}), ...(above ? { above } : {}) } };
}

const findLayer = (board, id) => {
  const layer = board.layers.find((l) => l.id === id);
  if (!layer) throw new BoardError(404, 'no_layer', `#${id} is not on this board.`);
  return layer;
};

/** A group moved, sized and turned (D622): each layer in it, about the middle of them all. */
function moveGroup(board, group, set) {
  const box = groupBox(board.layers, group);
  if (!box) throw new BoardError(400, 'not_movable', `#${group.id} is an empty group.`);
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const [tx, ty] = pointOf(set.centre) ? set.centre : [cx, cy];
  const k = Number.isFinite(set.scale) ? Math.min(1000, Math.max(0.001, set.scale)) : 1;
  const turn = Number.isFinite(set.rotation) ? set.rotation % 360 : 0;
  const r = (turn * Math.PI) / 180;
  const list = insideOf(board.layers, group.id).filter(hasPixels).map((l) => {
    const [x, y] = layerCentre(l);
    const [dx, dy] = [(x - cx) * k, (y - cy) * k];
    const scale = Math.min(1000, Math.max(0.001, l.scale * k));
    const rotation = (l.rotation + turn) % 360;
    const at = cornerFor(l, [tx + Math.cos(r) * dx - Math.sin(r) * dy, ty + Math.sin(r) * dx + Math.cos(r) * dy], scale, rotation);
    const props = { x: round(at.x), y: round(at.y), scale: round(scale, 6), rotation: round(rotation, 4) };
    Object.assign(l, props);
    return { id: l.id, props };
  });
  return { board, op: { op: 'layers', list } };
}

/**
 * One change applied to a board (a copy): `{ board, op }`, `op` the change
 * with its final values, as the page applies it. Refused with a BoardError
 * saying why.
 *
 * - `layer`: `{ id, set }`, `set` any of name, visible, tick, opacity,
 *   centre `[x, y]`, scale, rotation (degrees, about its centre), and a
 *   mask's color and description. Turning or sizing keeps the centre where
 *   it was unless a centre is given. Of a group (D622), all it holds is moved,
 *   sized and turned by so much about their middle: queued as `layers`.
 * - `tick`: `{ ids, tick }`.
 * - `move`: `{ id, to: top|bottom|above|below|into|out, of }`; `into` a group, `out` of the one it is in.
 * - `delete`: `{ id }`.
 * - `generator`: `{ action: add|set|remove, id, generator }`, the generator
 *   already checked (`cleanGenerator`).
 * - `maps`: `{ id, maps }`: maps made for a picture (D622), or `null` for one taken off.
 * - `size`: `{ width, height }`: only larger once the board is sized, as on
 *   the page; flat drawing layers grow with it.
 */
export function applyChange(input, change) {
  const board = structuredClone(input);
  const op = change?.op;
  if (op === 'layer') {
    const layer = findLayer(board, change.id);
    const set = change.set ?? {};
    const props = {};
    if (typeof set.name === 'string' && set.name.trim()) props.name = set.name.trim().slice(0, 200);
    if (typeof set.visible === 'boolean') props.visible = set.visible;
    if (typeof set.tick === 'boolean') props.tick = set.tick;
    if (Number.isFinite(set.opacity)) props.opacity = Math.min(1, Math.max(0, set.opacity));
    // A shape's kind, thickness, colour, filled or not (D622): its box grows with it, staying where it is.
    if (layer.kind === 'shape' && SHAPE_PROPS.some((k) => set.shape?.[k] !== undefined)) {
      const shape = shapeOf({ ...layer.shape, ...set.shape });
      const box = shapeBox(shape, shape.from, shape.to);
      const [x, y] = onBoard(layer, [box.x, box.y]);
      Object.assign(props, { shape: { ...shape, from: box.from, to: box.to }, x: round(x), y: round(y), w: box.w, h: box.h });
      Object.assign(layer, props);
    } else if (set.shape !== undefined) throw new BoardError(400, 'not_a_shape', `#${layer.id} is not a shape.`);
    if (layer.kind === 'mask') {
      if (typeof set.color === 'string' && COLOUR.test(set.color)) props.color = set.color.toLowerCase();
      if (typeof set.description === 'string') props.description = set.description.slice(0, 2000);
    } else if (set.color !== undefined || set.description !== undefined) {
      throw new BoardError(400, 'not_a_mask', `#${layer.id} is not a mask: only a mask has a colour and a description.`);
    }
    // A text layer's words, font, size and colour (D452): its pixels are drawn
    // again by the page, which measures it; the centre stays.
    const words = ['value', 'font', 'size', 'color'].filter((k) => set.text?.[k] !== undefined);
    if (words.length) {
      if (layer.kind !== 'text') throw new BoardError(400, 'not_text', `#${layer.id} is not a text layer.`);
      const t = { ...layer.text };
      if (typeof set.text.value === 'string') {
        if (!set.text.value.trim()) throw new BoardError(400, 'no_text', 'A text layer needs its words.');
        t.value = set.text.value.slice(0, 20_000);
      }
      if (typeof set.text.font === 'string' && set.text.font.trim()) t.font = set.text.font.trim().slice(0, 200);
      if (Number.isFinite(set.text.size)) t.size = Math.min(4000, Math.max(1, Math.round(set.text.size)));
      if (typeof set.text.color === 'string' && COLOUR.test(set.text.color)) t.color = set.text.color.toLowerCase();
      const centre = layerCentre(layer);
      Object.assign(layer, textBox(t));
      const { x, y } = cornerFor(layer, centre, layer.scale, layer.rotation);
      Object.assign(props, { text: t, w: layer.w, h: layer.h, x: round(x), y: round(y) });
    }
    const placing = Array.isArray(set.centre) || Number.isFinite(set.scale) || Number.isFinite(set.rotation);
    if (isGroup(layer) && placing) return moveGroup(board, layer, set);
    if (placing) {
      if (layer.kind === 'placement') throw new BoardError(400, 'not_movable', 'The placement mask follows the layers; it is not moved itself.');
      const scale = Number.isFinite(set.scale) ? Math.min(1000, Math.max(0.001, set.scale)) : layer.scale;
      const rotation = Number.isFinite(set.rotation) ? set.rotation % 360 : layer.rotation;
      const centre = Array.isArray(set.centre) && set.centre.length === 2 && set.centre.every(Number.isFinite) ? set.centre : layerCentre(layer);
      const { x, y } = cornerFor(layer, centre, scale, rotation);
      Object.assign(props, { x: round(x), y: round(y), scale: round(scale, 6), rotation: round(rotation, 4) });
    }
    if (!Object.keys(props).length) throw new BoardError(400, 'nothing_to_change', 'Nothing to change was given.');
    Object.assign(layer, props);
    return { board, op: { op: 'layer', id: layer.id, props } };
  }
  if (op === 'add') return addLayer(board, change);
  if (op === 'maps') {
    const layer = findLayer(board, change.id);
    if (layer.kind === 'mask' || layer.kind === 'placement') throw new BoardError(400, 'not_a_picture', `#${layer.id} is not a picture.`);
    layer.maps = { ...layer.maps, ...change.maps };
    for (const [map, info] of Object.entries(change.maps ?? {})) if (info === null) delete layer.maps[map];
    return { board, op: { op: 'maps', id: layer.id, maps: change.maps } };
  }
  if (op === 'tick') {
    const ids = [...new Set(change.ids ?? [])];
    for (const id of ids) findLayer(board, id).tick = change.tick === true;
    return { board, op: { op: 'tick', ids, tick: change.tick === true } };
  }
  if (op === 'move') {
    const layer = findLayer(board, change.id);
    if (layer.kind === 'placement') throw new BoardError(400, 'not_movable', 'The placement mask stays over the layers.');
    let parent = layer.parent ?? null;
    let at;
    if (change.to === 'top') at = Infinity;
    else if (change.to === 'bottom') at = 0;
    else if (change.to === 'above' || change.to === 'below') {
      if (change.of === layer.id) throw new BoardError(400, 'same_layer', 'A layer is moved above or below another one.');
      const other = findLayer(board, change.of);
      if (other.kind === 'placement') throw new BoardError(400, 'not_movable', 'Nothing goes above the placement mask.');
      parent = other.parent ?? null;
      at = childrenOf(board.layers, parent).filter((l) => l !== layer).indexOf(other) + (change.to === 'above' ? 1 : 0);
    } else if (change.to === 'into') {
      const group = findLayer(board, change.of);
      if (!isGroup(group)) throw new BoardError(400, 'not_a_group', `#${group.id} is not a group.`);
      parent = group.id;
      at = Infinity;
    } else if (change.to === 'out') {
      if (!parent) throw new BoardError(400, 'not_in_a_group', `#${layer.id} is not in a group.`);
      // Just above the group it was in: the same again is nothing more.
      return applyChange(input, { op: 'move', id: layer.id, to: 'above', of: parent });
    } else throw new BoardError(400, 'invalid_move', '`to` is top, bottom, above, below, into or out.');
    const list = placed(board.layers, layer.id, parent, at);
    if (!list) throw new BoardError(400, 'not_movable', layer.kind === 'mask' ? 'A mask stays outside groups.' : 'A group cannot go inside itself.');
    board.layers = list.map(({ layer: l, parent: p }) => {
      const { parent: was, ...own } = l;
      return p ? { ...own, parent: p } : own;
    });
    return { board, op: { op: 'move', id: layer.id, to: change.to, ...(change.of ? { of: change.of } : {}) } };
  }
  if (op === 'delete') {
    const layer = findLayer(board, change.id);
    // A group goes with all it holds (D622).
    const gone = new Set(withInside(board.layers, layer.id));
    board.layers = board.layers.filter((l) => !gone.has(l));
    return { board, op: { op: 'delete', id: layer.id } };
  }
  if (op === 'generator') {
    const at = board.sections.findIndex((g) => g.id === change.id);
    if (change.action === 'remove') {
      if (at < 0) throw new BoardError(404, 'no_generator', `#${change.id} is not on this board.`);
      board.sections.splice(at, 1);
      return { board, op: { op: 'generator', action: 'remove', id: change.id } };
    }
    if (change.action === 'add' && board.sections.length >= SECTIONS_MAX) {
      throw new BoardError(409, 'too_many', `A board has at most ${SECTIONS_MAX} generators.`);
    }
    if (change.action === 'set' && at < 0) throw new BoardError(404, 'no_generator', `#${change.id} is not on this board.`);
    const generator = { ...change.generator, id: change.id };
    if (at < 0) board.sections.push(generator);
    else board.sections[at] = generator;
    return { board, op: { op: 'generator', action: at < 0 ? 'add' : 'set', id: change.id, generator } };
  }
  if (op === 'size') {
    const W = Math.round(finite(change.width, board.width));
    const H = Math.round(finite(change.height, board.height));
    if (W < 1 || H < 1) throw new BoardError(400, 'invalid_size', 'A board is at least 1 × 1.');
    if (board.sized && (W < board.width || H < board.height)) {
      throw new BoardError(400, 'only_larger', `The board can be made larger only: it is ${board.width}×${board.height}.`);
    }
    // As the page's resize: a flat drawing layer grows with the board, its pixels where they were.
    growFlat(board, W, H);
    board.width = W;
    board.height = H;
    return { board, op: { op: 'size', width: W, height: H } };
  }
  throw new BoardError(400, 'invalid_change', `Not a change the agent applies: ${op}.`);
}

/**
 * Apply a change to a conversation's board and queue it for the page (D452):
 * read, changed, written and queued in one synchronous step, so nothing the
 * page sends lands between. A conversation with no board yet gets one.
 * `{ board, op }`, the op as queued.
 */
export function changeBoard(id, change, home = aidaHome()) {
  checkBoardId(id);
  const dir = boardDir(id, home);
  let board;
  try {
    board = cleanBoard(JSON.parse(readFileSync(join(dir, 'board.json'), 'utf8')));
  } catch (err) {
    if (err?.code !== 'ENOENT') throw new BoardError(409, 'unreadable', 'The board could not be read.');
    board = newBoard();
  }
  const { board: next, op } = applyChange(board, change);
  const clean = cleanBoard(next);
  keepFirst(dir);
  writeJsonSync(join(dir, 'board.json'), { ...clean, savedAt: Date.now() });
  // A deleted layer's pixels, and the renders of what is no longer ticked, go (as `saveBoard`).
  const kept = new Set(clean.layers.map((l) => `${l.id}.png`));
  // Text or a shape changed: its old pixels go, and the page draws it again (D452).
  if (op.op === 'layer' && (op.props.text || op.props.shape)) kept.delete(`${op.id}.png`);
  for (const file of listDir(join(dir, 'layers'))) {
    if (file.endsWith('.png') && !kept.has(file)) rmSync(join(dir, 'layers', file), { force: true });
  }
  const ticked = new Set(clean.layers.filter((l) => l.tick).map((l) => l.id));
  for (const file of listDir(join(dir, SEND_DIR))) {
    const m = SEND_NAME.exec(file);
    if (!m || !ticked.has(m[1])) rmSync(join(dir, SEND_DIR, file), { force: true });
  }
  return { board: clean, op: addOp(id, { ...op, applied: true }, home) };
}

/* ---------- drawing from the chat: the open page draws it (D454) ---------- */

/** When a page last looked at each board (its status, every 3 s while it is shown). */
const looks = new Map();
/** A board is open when a page looked within this long. */
export const OPEN_WITHIN_MS = 8_000;

export function notePageLook(id, now = Date.now()) {
  looks.set(id, now);
}

/** Whether a page has the board open and shown now. */
export function pageOpen(id, now = Date.now()) {
  const at = looks.get(id);
  return at !== undefined && now - at <= OPEN_WITHIN_MS;
}

/** What the page said of each action it drew or exported, for a call waiting on it. */
const results = new Map();
const waiting = new Map();
const RESULTS_KEPT = 200;

/** Answers whether a call was waiting on it: `{ started }` (D622) is only for one that is. */
export function setOpResult(id, n, result) {
  const key = `${id}:${n}`;
  const wake = waiting.get(key);
  if (wake) {
    waiting.delete(key);
    wake(result);
    return true;
  }
  if (result.started) return false;
  results.set(key, result);
  while (results.size > RESULTS_KEPT) results.delete(results.keys().next().value);
  return false;
}

/** The page's result for an action, or null after `ms`. */
export function waitOpResult(id, n, ms) {
  const key = `${id}:${n}`;
  if (results.has(key)) {
    const r = results.get(key);
    results.delete(key);
    return Promise.resolve(r);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(key);
      resolve(null);
    }, ms);
    timer.unref?.();
    waiting.set(key, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
  });
}

/**
 * What the side panel says under its text box (D439): the sections on and
 * how many layers are ticked, for a conversation that has a board.
 */
export function boardSummary(id, home = aidaHome()) {
  const board = readBoardSync(id, home);
  if (!board) return { exists: false };
  const ticks = ticksOf(board, readOps(id, home));
  return {
    exists: true,
    width: board.width,
    height: board.height,
    ticked: [...ticks.values()].filter(Boolean).length,
    sections: board.sections.filter((s) => s.on && s.model).map((s) => ({ id: s.id, name: s.name, model: s.model, count: s.count })),
  };
}
