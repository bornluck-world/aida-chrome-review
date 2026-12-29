import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, sep } from 'node:path';

import {
  BoardError, SECTIONS_MAX, SHAPES, TEXT_FONTS, changeBoard, generatorId, groupBox, hasBoard, layerCentre, layerPath, listFontsSync,
  nextGeneratorId, pageOpen, readBoardSync, readOps, readTray, removeFromTray, addOp, waitOpResult,
} from '../boards.js';
import { imageDimensions } from './image-dims.js';
import { isSessionId } from '../sessions/store.js';
import { downloadsDir } from '../downloads.js';
import { geminiSpec, imageEfforts, imageFamily, imageParamsTable, openrouterSpec } from './image-params.js';
import { imageTypeOf, takesCount } from './images.js';
import { canSee } from './show.js';
import { pictureLimits, pictureTooLarge } from './picture-limits.js';
import { MAPS } from './board-maps.js';
import { childrenOf, isGroup } from '../../../extension/drawboard/tree.js';

/**
 * The drawboard from the chat (D452): read every part of a board, and change
 * what draws nothing, behind the Tools tab's Drawboard tick
 * (`session.autoBoard`, off until ticked).
 *
 * - `board_read`: this conversation's board, or another's by its id (read
 *   only): its size, Layering (`#l001`…), the Tray (`#ti1`…) and the
 *   Generator (`#g1`…), whole or one item; `see` also hands the model a
 *   layer's or Tray picture's pixels.
 * - `board_layer`, `board_generator`, `board_size`, `board_tray`: this
 *   conversation's board only. Applied at once, the board open or not, and
 *   taken by a page that has it open (`changeBoard`).
 * - `board_split` and `board_maps`, which are paid for: `board-make.js` (D622).
 */

export const BOARD_READ_TOOL = 'board_read';
export const BOARD_LAYER_TOOL = 'board_layer';
export const BOARD_GENERATOR_TOOL = 'board_generator';
export const BOARD_SIZE_TOOL = 'board_size';
export const BOARD_TRAY_TOOL = 'board_tray';
export const BOARD_ADD_TOOL = 'board_add';
export const BOARD_EDIT_TOOLS = [BOARD_LAYER_TOOL, BOARD_ADD_TOOL, BOARD_GENERATOR_TOOL, BOARD_SIZE_TOOL, BOARD_TRAY_TOOL];
/** The ones only an open page can do (D454): defined below. */
export const BOARD_PAGE_TOOLS = ['board_draw', 'board_export'];

/** The Tools tab's tick (D452): off until ticked. */
export const boardOffered = (session) => Boolean(session?.id) && session.autoBoard === true;

/** What a generator can set (D441), in this order. */
export const GENERATOR_ROWS = ['output', 'count', 'aspect_ratio', 'resolution', 'quality', 'effort', 'output_format', 'transparent_background'];
const homeOf = (ctx) => ctx?.config?.home ?? null;
const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** `2026-10-13 09:00`, this machine's local time. */
function stamp(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/* ---------- ids ---------- */

/** `l003` for `#l003`, `l3` or `L003`; null for anything else. */
export function layerIdOf(raw) {
  const m = /^#?l0*(\d{1,7})$/i.exec(String(raw ?? '').trim());
  return m ? `l${m[1].padStart(3, '0')}` : null;
}

/** A Tray picture's number for `#ti5`, `ti5` or `5`; null for anything else. */
export function trayNumberOf(raw) {
  const m = /^#?(?:ti)?(\d{1,9})$/i.exec(String(raw ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** Which kind an id names: `layer`, `tray`, `generator`, or null. */
function idKind(raw) {
  const v = String(raw ?? '').trim().replace(/^#/, '').toLowerCase();
  if (/^l\d/.test(v)) return 'layer';
  if (/^ti\d/.test(v)) return 'tray';
  if (/^g[0-9a-z]/.test(v)) return 'generator';
  return null;
}

/* ---------- what a generator can be set to ---------- */

/** The picture models ticked on keys, as `{ provider, label, model }`. */
export function pictureChoices(ctx) {
  const keys = (ctx.providers?.all?.() ?? []).filter((p) => typeof p.pictureModels === 'function');
  return keys.flatMap((p) => p.pictureModels().map((model) => ({ provider: p.name, label: p.label ?? p.name, model })));
}

/**
 * What a generator can set for one image model (D441): that model's family's
 * column of Settings → Image's table, the values it takes, `count` only where
 * a key draws several (D437). `{ target, family, rows }`, or `{ error }`.
 */
export function generatorRows(ctx, provider, model) {
  let target = null;
  try { target = ctx.providers?.resolve?.(provider) ?? null; } catch { target = null; }
  if (!target || typeof target.pictureModels !== 'function' || !target.pictureModels().includes(model)) {
    return { error: 'That picture model is not ticked on a key.' };
  }
  const family = imageFamily(target);
  // On Gemini, the chosen model's own shapes and sizes (D606).
  const table = family === 'openrouter'
    ? imageParamsTable(openrouterSpec(target.imageParamsOf?.(model)))
    // Through a key, always (D656): the OpenAI model's own qualities.
    : imageParamsTable(undefined, { geminiModel: family === 'gemini' ? model : null, openai: family === 'openai' ? { model, via: 'key' } : null });
  const rows = GENERATOR_ROWS.map((row) => {
    // A picture, or that and an SVG of it (D622): Nano Banana 3's, through a key.
    if (row === 'output') {
      return target.type === 'gemini-key' && geminiSpec(model).svg
        ? { name: row, label: 'Output', default: 'Picture', values: ['picture', 'svg'], note: 'svg: an SVG too, in groups; 1 to 3 minutes, and dearer' } : null;
    }
    // Its effort (D656): Nano Banana 3's thinking, gpt-image-2.6's complexity.
    if (row === 'effort') {
      const takes = imageEfforts(target.type, model);
      return takes ? {
        name: row, label: 'Effort', default: family === 'gemini' ? 'Google’s own' : 'the model’s own', values: takes.values,
        note: takes.sent === 'thinkingLevel' ? 'How much it thinks first: more costs a little more and takes longer' : 'How much it plans the picture (complexity)',
      } : null;
    }
    const found = table.find((r) => r.name === row);
    const cell = found?.[family];
    if (!cell || !Array.isArray(cell.values) || !cell.values.length) return null;
    if (row === 'count' && !takesCount(target)) return null;
    return { name: row, label: found.label, default: cell.default, values: cell.values, ...(cell.note ? { note: cell.note } : {}) };
  }).filter(Boolean);
  return { target, family, rows };
}

/** The values a row takes that can be chosen (not the table's prose ranges). */
const choosable = (row) => row.values.filter((v) => !/^up to|^a PNG|–/.test(v));

/* ---------- the board as the model reads it ---------- */

/** Each of a picture's maps (D622): made, or made before the picture last changed; null when it has none. */
export function mapsRead(l) {
  const made = MAPS.filter((m) => l.maps?.[m]);
  if (!made.length) return null;
  return Object.fromEntries(made.map((m) => [m, (l.maps[m].edits ?? 0) === (l.edits ?? 0) ? 'made' : 'out of date']));
}

const tenth = (v) => Math.round(v * 10) / 10;

export function layerRead(l, board) {
  const inside = l.parent ? { in: `#${l.parent}` } : {};
  if (isGroup(l)) {
    const box = groupBox(board.layers, l);
    return {
      id: `#${l.id}`,
      kind: l.kind,
      name: l.name,
      ...inside,
      visible: l.visible,
      tick: l.tick,
      opacity: l.opacity,
      holds: childrenOf(board.layers, l.id).map((x) => `#${x.id}`).reverse(),
      ...(box ? { size: `${Math.round(box.w)}×${Math.round(box.h)}`, centre: [tenth(box.x + box.w / 2), tenth(box.y + box.h / 2)] } : {}),
    };
  }
  const [cx, cy] = layerCentre(l);
  const maps = mapsRead(l);
  return {
    id: `#${l.id}`,
    kind: l.kind,
    name: l.name,
    ...inside,
    visible: l.visible,
    tick: l.tick,
    ...(l.kind === 'placement' ? {} : {
      opacity: l.opacity,
      size: `${l.w}×${l.h}`,
      centre: [tenth(cx), tenth(cy)],
      scale: l.scale,
      rotation: l.rotation,
    }),
    ...(l.kind === 'mask' ? { color: l.color, description: l.description } : {}),
    ...(l.kind === 'text' && l.text ? { text: l.text } : {}),
    ...(l.kind === 'shape' && l.shape ? { shape: { kind: l.shape.kind, size: l.shape.size, color: l.shape.color, filled: l.shape.filled } } : {}),
    ...(l.cut ? { cutOutOf: `#${l.cut.of}`, level: l.cut.level } : {}),
    ...(l.distance ? { distanceIn3D: l.distance } : {}),
    ...(maps ? { maps } : {}),
  };
}

/** How the board stands in 3D (D622): what lights it. Moved by hand only. */
function sceneRead(scene) {
  return {
    relight: scene.relight,
    sun: scene.sun,
    sunAngle: scene.angle,
    turned: Boolean(scene.view),
    lamps: scene.lamps.map((l) => ({ id: l.id, color: l.color, brightness: l.power })),
  };
}

function trayRead(p) {
  return {
    id: `#ti${p.n}`,
    send: stamp(p.send),
    message: p.message ?? '',
    generator: p.generator ? `#${p.generator}` : null,
    generatorName: p.section ?? null,
    // One of Split's parts (D631): what it is.
    ...(p.section === 'Split' && p.part ? { part: p.part } : {}),
    model: p.model ?? null,
    provider: p.provider ?? null,
    size: p.width && p.height ? `${p.width}×${p.height}` : null,
    made: stamp(p.at),
    seconds: p.seconds ?? null,
    cost: p.cost ?? null,
    prompt: p.prompt ?? '',
    references: (p.references ?? []).map((r) => `#${r}`),
    path: p.path ?? null,
  };
}

function generatorRead(ctx, g) {
  let label = null;
  try { label = g.model ? (ctx.providers?.resolve?.(g.model.provider)?.label ?? g.model.provider) : null; } catch { label = g.model?.provider ?? null; }
  const ticked = g.model ? pictureChoices(ctx).some((c) => c.provider === g.model.provider && c.model === g.model.model) : false;
  return {
    id: `#${g.id}`,
    name: g.name,
    on: g.on,
    model: g.model ? { provider: g.model.provider, label, model: g.model.model } : null,
    ...(g.model && !ticked ? { canDraw: false, why: 'its image model is no longer ticked on a key, or the key is gone' } : {}),
    prompt: g.prompt,
    params: g.params,
    count: g.count,
  };
}

/** The picture on disk for a layer or a Tray picture, or a reason it cannot be looked at. */
function pictureOf(ctx, boardId, kind, item) {
  const home = homeOf(ctx);
  if (kind === 'layer') {
    if (item.kind === 'placement') return { why: 'The placement mask is outlines the board draws; it has no pixels of its own.' };
    if (isGroup(item)) return { why: 'A group has no pixels of its own: look at a layer in it, or make it a picture with board_export.' };
    return { path: layerPath(boardId, item.id, home) };
  }
  const real = (() => { try { return realpathSync(item.path); } catch { return null; } })();
  const root = (() => { try { return realpathSync(downloadsDir(home)); } catch { return null; } })();
  if (!real || !root || !real.startsWith(`${root}${sep}`)) return { why: 'The picture is no longer in Downloads.' };
  return { path: real };
}

/** How many conversations with a board `board_read` lists when it cannot tell which was meant (D662). */
const BOARDS_LISTED = 20;

/** The other conversations that have a drawboard, most recent first: `{ id, title }`. */
export function boardConversations(ctx, sessionId, limit = BOARDS_LISTED) {
  const home = homeOf(ctx);
  if (!home) return [];
  const found = [];
  for (const s of ctx.sessions?.list?.() ?? []) {
    if (s.id === sessionId || !hasBoard(s.id, home)) continue;
    found.push({ id: s.id, title: s.title ?? null });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * The conversation `board_read` was asked for (D662): an id, or a title, as
 * a model that was told one writes it ("I need the conversation's ID", seen
 * 2026-12-07). The same title first, then one containing it, among those
 * with a board; `{ id }`, or `{ refused, boards }` saying which there are.
 */
function boardConversationOf(ctx, sessionId, asked) {
  if (isSessionId(asked)) return { id: asked };
  const boards = boardConversations(ctx, sessionId, Infinity);
  const wanted = asked.toLowerCase().replace(/\s+/g, ' ');
  const title = (b) => String(b.title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const same = boards.filter((b) => title(b) === wanted);
  const near = same.length ? same : boards.filter((b) => title(b).includes(wanted));
  if (near.length === 1) return { id: near[0].id };
  const listed = (near.length ? near : boards).slice(0, BOARDS_LISTED);
  return {
    refused: near.length
      ? `${near.length} conversations with a drawboard are called like "${asked}": name one by its id.`
      : `No other conversation with a drawboard is called "${asked}".${boards.length ? ' These have one; name one by its id or title.' : ' No other conversation has a drawboard.'}`,
    boards: listed,
  };
}

/**
 * `board_read`: `{ payload, note, images }`. Another conversation's board is
 * read by its id or its title (D662); nothing here changes anything.
 */
export function readBoardFor(ctx, sessionId, input = {}, provider = null) {
  const home = homeOf(ctx);
  const refused = (detail, extra = {}) => ({ payload: { status: 'refused', detail, ...extra }, note: 'Not read' });
  if (!home) return refused('The board store is not available.');
  const named = typeof input.conversation === 'string' && input.conversation.trim() ? input.conversation.trim() : sessionId;
  const which = boardConversationOf(ctx, sessionId, named);
  if (which.refused) return refused(which.refused, { conversations: which.boards });
  const asked = which.id;
  const own = asked === sessionId;
  const conversation = ctx.sessions?.get?.(asked) ?? null;
  if (!hasBoard(asked, home)) {
    return own
      ? { payload: { status: 'listed', conversation: { id: asked, own: true }, board: null, detail: 'This conversation has no drawboard yet: one is made by the first change to it, here or at /drawboard.' }, note: 'No board yet' }
      : refused(`Conversation ${asked} has no drawboard${conversation ? '' : ', or there is no such conversation'}.`);
  }
  const board = readBoardSync(asked, home);
  if (!board) return refused('The board could not be read.');
  const tray = readTray(asked, home).pictures;
  const queued = readOps(asked, home).ops.filter((o) => !o.applied);
  const about = {
    id: asked,
    own,
    title: conversation?.title ?? null,
    ...(own ? {} : { note: 'Another conversation\'s board: read only.' }),
  };

  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null;
  if (id) {
    const kind = idKind(id);
    let item = null;
    let read = null;
    if (kind === 'layer') {
      const lid = layerIdOf(id);
      item = board.layers.find((l) => l.id === lid) ?? null;
      read = item && layerRead(item, board);
    } else if (kind === 'tray') {
      const n = trayNumberOf(id);
      item = tray.find((p) => p.n === n) ?? null;
      read = item && trayRead(item);
    } else if (kind === 'generator') {
      const gid = generatorId(id);
      item = board.sections.find((g) => g.id === gid) ?? null;
      read = item && generatorRead(ctx, item);
    } else {
      return refused(`${id} is not an id here: a layer is #l001, a Tray picture #ti1, a generator #g1.`);
    }
    if (!item) return refused(`${id.startsWith('#') ? id : `#${id}`} is not on this board.`);
    const payload = { status: 'listed', conversation: about, item: read };
    if (input.see !== true) return { payload, note: `Read ${read.id}` };
    if (kind === 'generator') return { payload: { ...payload, notSent: 'A generator has no picture.' }, note: `Read ${read.id}` };
    if (!canSee(provider)) return { payload: { ...payload, notSent: 'This conversation\'s model does not read pictures.' }, note: `Read ${read.id}` };
    const where = pictureOf(ctx, asked, kind, item);
    if (where.why) return { payload: { ...payload, notSent: where.why }, note: `Read ${read.id}` };
    let bytes;
    try { bytes = readFileSync(where.path); } catch { return { payload: { ...payload, notSent: 'Its pixels have not been saved yet: the board saves them while it is open.' }, note: `Read ${read.id}` }; }
    const mediaType = imageTypeOf(bytes.subarray(0, 16));
    if (!mediaType) return { payload: { ...payload, notSent: 'It is not a PNG, JPEG, WebP or GIF picture.' }, note: `Read ${read.id}` };
    const dims = kind === 'layer' ? { width: item.w, height: item.h } : { width: item.width ?? null, height: item.height ?? null };
    const tooLarge = pictureTooLarge(pictureLimits(provider), { bytes: bytes.length, ...dims });
    if (tooLarge) return { payload: { ...payload, notSent: `Too large to look at: ${tooLarge}.` }, note: `Read ${read.id}` };
    return {
      payload: { ...payload, seen: true },
      note: `Read ${read.id}, and looked at it`,
      images: [{ path: where.path, mediaType, data: bytes.toString('base64') }],
    };
  }

  const part = typeof input.part === 'string' ? input.part : 'all';
  const parts = part === 'all' ? ['board', 'layers', 'tray', 'generators'] : [part];
  const known = new Set(['board', 'layers', 'tray', 'generators']);
  if (!parts.every((p) => known.has(p))) return refused('`part` is all, board, layers, tray or generators.');
  const payload = { status: 'listed', conversation: about };
  if (parts.includes('board')) {
    payload.board = {
      width: board.width,
      height: board.height,
      sized: board.sized,
      layers: board.layers.length,
      ticked: board.layers.filter((l) => l.tick).length,
      levels: board.levels,
      tray: tray.length,
      generatorsOn: board.sections.filter((g) => g.on && g.model).length,
      // Actions only the page can do, waiting for it to open (D452).
      ...(queued.length ? { waitingForThePage: queued.length } : {}),
      ...(board.scene ? { in3D: sceneRead(board.scene) } : {}),
    };
  }
  // Layering top first, as the tab shows it: a group, then what is in it.
  if (parts.includes('layers')) payload.layers = [...board.layers].reverse().map((l) => layerRead(l, board));
  if (parts.includes('tray')) payload.tray = [...tray].sort((a, b) => b.n - a.n).map(trayRead);
  if (parts.includes('generators')) payload.generators = board.sections.map((g) => generatorRead(ctx, g));
  return { payload, note: `Read the ${own ? '' : 'other conversation\'s '}board${part === 'all' ? '' : `'s ${part}`}` };
}

/* ---------- changes (own board only) ---------- */

const refusedChange = (detail, note = 'Not changed') => ({ payload: { status: 'refused', detail }, note });

function applied(ctx, sessionId, change, said) {
  try {
    const { op } = changeBoard(sessionId, change, homeOf(ctx));
    return { payload: { status: 'updated', detail: `${said} Applied now; the board shows it at once if it is open.` }, note: said, op };
  } catch (err) {
    if (err instanceof BoardError) return refusedChange(err.message);
    throw err;
  }
}

/** `board_layer`: one layer's settings, its place in the order, or deleting it. */
export function changeLayer(ctx, sessionId, input = {}) {
  if (!homeOf(ctx) || !hasBoard(sessionId, homeOf(ctx))) return refusedChange('This conversation has no drawboard yet.');
  const id = layerIdOf(input.layer);
  if (!id) return refusedChange('`layer` is a layer id, as #l002.');
  if (input.delete === true) return applied(ctx, sessionId, { op: 'delete', id }, `Deleted #${id}.`);
  const steps = [];
  if (input.move !== undefined) {
    const beside = ['above', 'below', 'into'].includes(input.move);
    const of = beside ? layerIdOf(input.of) : null;
    const words = { top: 'to the top', bottom: 'to the bottom', above: `above #${of}`, below: `below #${of}`, into: `into #${of}`, out: 'out of its group' }[input.move];
    if (!words) return refusedChange('`move` is top, bottom, above, below, into or out.');
    if (beside && !of) return refusedChange('Moving above, below or into needs `of`: another layer\'s id, or a group\'s.');
    steps.push({ change: { op: 'move', id, to: input.move, ...(of ? { of } : {}) }, said: `Moved #${id} ${words}.` });
  }
  const set = {};
  for (const k of LAYER_SETTINGS) if (input[k] !== undefined) set[k] = input[k];
  // A text layer's words, font, size and colour (D452): `color` is its text's colour.
  const kind = readBoardSync(sessionId, homeOf(ctx))?.layers.find((l) => l.id === id)?.kind;
  if (kind === 'text') {
    const t = {};
    if (input.text !== undefined) t.value = input.text;
    if (input.font !== undefined) {
      if (!fontChoices(ctx).includes(input.font)) return refusedChange(`The font is one of ${fontChoices(ctx).join(', ')}.`);
      t.font = input.font;
    }
    if (input.font_size !== undefined) t.size = Number(input.font_size);
    if (set.color !== undefined) { t.color = set.color; delete set.color; }
    if (Object.keys(t).length) set.text = t;
  }
  // A shape's kind, thickness and colour, filled or not (D622).
  if (kind === 'shape') {
    const s = {};
    if (input.shape !== undefined) {
      if (!SHAPES.includes(input.shape)) return refusedChange(`\`shape\` is ${SHAPES.join(', ')}.`);
      s.kind = input.shape;
    }
    if (input.size !== undefined) s.size = Number(input.size);
    if (input.filled !== undefined) s.filled = input.filled === true;
    if (set.color !== undefined) { s.color = set.color; delete set.color; }
    if (Object.keys(s).length) set.shape = s;
  }
  // What is for another kind of layer (some models send every field): left out, or, with nothing else, refused.
  const others = [];
  const notFor = (fields, why) => {
    const given = fields.filter((k) => input[k] !== undefined);
    for (const k of given) delete set[k];
    if (given.length) others.push({ given, why });
  };
  if (kind && kind !== 'text') notFor(['text', 'font', 'font_size'], `#${id} is not a text layer: only text has words, a font and a size.`);
  if (kind && kind !== 'shape') notFor(['shape', 'size', 'filled'], `#${id} is not a shape: only a shape has a kind, a thickness and a fill.`);
  if (kind && kind !== 'mask') notFor(['text', 'shape'].includes(kind) ? ['description'] : ['color', 'description'], `#${id} is not a mask: only a mask has a colour and a description.`);
  // A group moved, sized or turned is every layer in it: a change of its own (D622).
  if (kind === 'group') {
    const pose = {};
    for (const k of ['centre', 'scale', 'rotation']) if (set[k] !== undefined) { pose[k] = set[k]; delete set[k]; }
    if (Object.keys(pose).length) steps.push({ change: { op: 'layer', id, set: pose }, said: `#${id} and all it holds: ${Object.keys(pose).join(', ')} changed.` });
  }
  if (Object.keys(set).length) {
    const named = Object.keys(set).flatMap((k) => {
      if (k === 'text') return Object.keys(set.text).map((w) => ({ value: 'words', font: 'font', size: 'font size', color: 'text colour' })[w]);
      if (k === 'shape') return Object.keys(set.shape).map((w) => ({ kind: 'shape', size: 'thickness', color: 'colour', filled: 'fill' })[w]);
      return [k];
    });
    steps.push({ change: { op: 'layer', id, set }, said: `#${id}: ${named.join(', ')} changed.` });
  }
  if (!steps.length) return refusedChange(others[0]?.why ?? 'Nothing to change was given.');
  const said = [];
  for (const step of steps) {
    const done = applied(ctx, sessionId, step.change, step.said);
    if (done.payload.status !== 'updated') {
      return said.length ? { ...done, payload: { ...done.payload, detail: `${said.join(' ')} But: ${done.payload.detail}` } } : done;
    }
    said.push(step.said);
  }
  const left = others.length ? ` Left out, being for another kind of layer: ${others.flatMap((o) => o.given).join(', ')}.` : '';
  return { payload: { status: 'updated', detail: `${said.join(' ')}${left} Applied now; the board shows it at once if it is open.` }, note: said.join(' ') };
}

const LAYER_SETTINGS = ['name', 'visible', 'tick', 'opacity', 'centre', 'scale', 'rotation', 'color', 'description'];

/**
 * A generator as asked, checked against what its image model takes (D441):
 * `{ generator }` or `{ error }`. `base` is the generator changed, if any.
 */
function generatorFrom(ctx, input, base = null) {
  const g = base
    ? structuredClone(base)
    : { name: '', on: true, model: null, prompt: '', params: {}, count: 1 };
  if (typeof input.name === 'string' && input.name.trim()) g.name = input.name.trim().slice(0, 80);
  if (typeof input.on === 'boolean') g.on = input.on;
  if (typeof input.prompt === 'string') g.prompt = clip(input.prompt, 4000);
  const newModel = typeof input.model === 'string' && input.model.trim();
  if (newModel) {
    const provider = typeof input.provider === 'string' && input.provider.trim()
      ? input.provider.trim()
      : pictureChoices(ctx).find((c) => c.model === input.model.trim())?.provider;
    if (!provider) return { error: `${input.model} is not a picture model ticked on a key.` };
    const changedModel = !g.model || g.model.provider !== provider || g.model.model !== input.model.trim();
    g.model = { provider, model: input.model.trim() };
    if (changedModel) { g.params = {}; g.count = 1; }
  }
  const rows = g.model ? generatorRows(ctx, g.model.provider, g.model.model) : { rows: [] };
  if (rows.error && newModel) return { error: `${g.model.model} on ${g.model.provider}: ${rows.error}` };
  const byName = new Map((rows.rows ?? []).map((r) => [r.name, r]));
  if (input.params && typeof input.params === 'object') {
    for (const [k, raw] of Object.entries(input.params)) {
      if (k === 'count') continue;
      if (raw === null || raw === '' || raw === 'default') { delete g.params[k]; continue; }
      const row = byName.get(k);
      if (!row) return { error: `${k} is not a parameter ${g.model ? g.model.model : 'a generator with no image model'} takes${byName.size ? `: it takes ${[...byName.keys()].filter((n) => n !== 'count').join(', ')}` : ''}.` };
      const value = k === 'transparent_background' ? (raw === true || raw === 'on' ? 'on' : (raw === false || raw === 'off' ? 'off' : String(raw))) : String(raw);
      if (!choosable(row).includes(value)) return { error: `${k} is one of ${choosable(row).join(', ')}.` };
      g.params[k] = k === 'transparent_background' ? value === 'on' : value;
    }
  }
  const count = input.count ?? input.params?.count;
  if (count !== undefined) {
    const n = Math.round(Number(count));
    const row = byName.get('count');
    const most = row ? Math.max(...choosable(row).map(Number).filter(Number.isFinite), 1) : 1;
    if (!Number.isFinite(n) || n < 1 || n > Math.min(4, most)) return { error: `count is 1${most > 1 ? `–${Math.min(4, most)}` : ''} for this image model.` };
    g.count = n;
  }
  return { generator: g };
}

/** `board_generator`: add, change, or remove a generator. */
export function changeGenerator(ctx, sessionId, input = {}) {
  const home = homeOf(ctx);
  if (!home) return refusedChange('The board store is not available.');
  const board = readBoardSync(sessionId, home) ?? { sections: [] };
  const action = input.action === 'add' || input.action === 'change' || input.action === 'remove' ? input.action : null;
  if (!action) return refusedChange('`action` is add, change or remove.');
  if (action === 'add') {
    if (board.sections.length >= SECTIONS_MAX) return refusedChange(`A board has at most ${SECTIONS_MAX} generators.`);
    const id = nextGeneratorId(board);
    const made = generatorFrom(ctx, input);
    if (made.error) return refusedChange(made.error);
    if (!made.generator.name) made.generator.name = `Generator ${id.slice(1)}`;
    return applied(ctx, sessionId, { op: 'generator', action: 'add', id, generator: made.generator }, `Added #${id} "${made.generator.name}".`);
  }
  const id = generatorId(input.generator)
    ?? board.sections.find((g) => g.name.toLowerCase() === String(input.generator ?? '').trim().toLowerCase())?.id;
  const found = id ? board.sections.find((g) => g.id === id) : null;
  if (!found) return refusedChange(`${input.generator ?? '(none given)'} is not a generator on this board: name one by id, as #g1.`);
  if (action === 'remove') return applied(ctx, sessionId, { op: 'generator', action: 'remove', id }, `Removed #${id} "${found.name}".`);
  const made = generatorFrom(ctx, input, found);
  if (made.error) return refusedChange(made.error);
  return applied(ctx, sessionId, { op: 'generator', action: 'set', id, generator: made.generator }, `Changed #${id} "${made.generator.name}".`);
}

/** `board_size`: the board's width and height; larger only, once it is sized. */
export function changeSize(ctx, sessionId, input = {}) {
  const home = homeOf(ctx);
  if (!home) return refusedChange('The board store is not available.');
  const board = readBoardSync(sessionId, home);
  const width = input.width === undefined ? board?.width : Number(input.width);
  const height = input.height === undefined ? board?.height : Number(input.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return refusedChange('`width` and `height` are whole pixels.');
  return applied(ctx, sessionId, { op: 'size', width, height }, `The board is ${Math.round(width)}×${Math.round(height)}.`);
}

/**
 * A Tray picture as a new layer (D452): applied by the agent, its pixels
 * copied to the layer when they are a PNG; otherwise the page takes them
 * from the Tray when it has the board open. `{ payload, note }`.
 */
export function addTrayPicture(ctx, sessionId, { picture, name, above = null, into = null, tick = false } = {}) {
  const home = homeOf(ctx);
  const n = trayNumberOf(picture) ?? trayByPath(home, sessionId, picture);
  const found = n ? readTray(sessionId, home).pictures.find((p) => p.n === n) : null;
  if (!found) return refusedChange(`${picture ?? '(none given)'} is not in this board's Tray: name a picture by its id, as #ti3.`, 'Not placed');
  const where = pictureOf(ctx, sessionId, 'tray', found);
  if (where.why) return refusedChange(where.why, 'Not placed');
  let bytes = null;
  try { bytes = readFileSync(where.path); } catch { return refusedChange('The picture could not be read.', 'Not placed'); }
  const dims = Number.isInteger(found.width) && Number.isInteger(found.height) ? { width: found.width, height: found.height } : imageDimensions(bytes);
  if (!dims?.width || !dims?.height) return refusedChange('The picture\'s size could not be read.', 'Not placed');
  const layerName = typeof name === 'string' && name.trim() ? name.trim()
    : (found.section === 'Split' && found.part) || (found.section ? `${found.section} ${found.n}` : `Picture ${found.n}`);
  let done;
  try {
    done = changeBoard(sessionId, { op: 'add', kind: 'image', name: layerName, above, into, tick, picture: { tray: found.n, width: dims.width, height: dims.height } }, home);
  } catch (err) {
    if (err instanceof BoardError) return refusedChange(err.message, 'Not placed');
    throw err;
  }
  const layer = done.op.layers[0];
  // A PNG is the layer's pixels as they are; anything else the page draws from the Tray.
  if (imageTypeOf(bytes.subarray(0, 16)) === 'image/png') {
    try {
      const path = layerPath(sessionId, layer.id, home);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    } catch { /* the page takes it from the Tray */ }
  }
  const sized = done.op.size ? ` The board took its size, ${done.op.size.width}×${done.op.size.height}, from it (its first picture).` : ' Fitted inside the board and centred.';
  return {
    payload: { status: 'added', layer: `#${layer.id}`, detail: `#ti${found.n} is on the board as #${layer.id} "${layer.name}".${sized} The user sees it at once with the board open, or when it opens.` },
    note: `Placed #ti${found.n} as #${layer.id}`,
  };
}

/** A Tray picture's number from the path generate_image gave, or null. */
function trayByPath(home, sessionId, asked) {
  const said = String(asked ?? '').trim();
  if (!said) return null;
  const base = said.split(/[\\/]/).pop();
  return readTray(sessionId, home).pictures.find((p) => p.path === said || p.stored === base || p.name === base)?.n ?? null;
}

/** The fonts a text layer takes: the page's four, and every one uploaded. */
export function fontChoices(ctx) {
  let uploaded = [];
  try { uploaded = listFontsSync(homeOf(ctx)); } catch { uploaded = []; }
  return [...TEXT_FONTS, ...uploaded];
}

/** `board_add`: a new paint, mask, text or shape layer, a group, or a Tray picture, on this conversation's board. */
export function addToBoard(ctx, sessionId, input = {}) {
  const home = homeOf(ctx);
  if (!home) return refusedChange('The board store is not available.', 'Not added');
  const kind = input.kind === 'picture' ? 'image' : input.kind;
  const above = input.above === undefined ? null : layerIdOf(input.above);
  if (input.above !== undefined && !above) return refusedChange('`above` is a layer id, as #l002.', 'Not added');
  const into = input.in === undefined ? null : layerIdOf(input.in);
  if (input.in !== undefined && !into) return refusedChange('`in` is a group\'s id, as #l004.', 'Not added');
  if (kind === 'image') return addTrayPicture(ctx, sessionId, { picture: input.picture, name: input.name, above, into, tick: input.tick === true });
  const change = { op: 'add', kind, name: input.name, above, into, tick: input.tick === true };
  if (kind === 'shape') {
    if (input.color !== undefined && !HEX.test(input.color)) return refusedChange('`color` is #rrggbb.', 'Not added');
    Object.assign(change, {
      shape: { kind: input.shape, from: input.from, to: input.to, size: Number(input.size ?? 6), color: input.color, filled: input.filled === true },
      opacity: input.opacity,
    });
  }
  if (kind === 'group') {
    change.inside = Array.isArray(input.layers) ? input.layers.map(layerIdOf) : [];
    if (change.inside.some((l) => !l)) return refusedChange('`layers` is a list of layer ids, as #l002.', 'Not added');
  }
  if (kind === 'mask') Object.assign(change, { color: input.color, description: input.description });
  if (kind === 'text') {
    if (input.font !== undefined && !fontChoices(ctx).includes(input.font)) return refusedChange(`The font is one of ${fontChoices(ctx).join(', ')}.`, 'Not added');
    Object.assign(change, { text: { value: input.text, font: input.font, size: input.font_size, color: input.color }, centre: input.centre });
  }
  let done;
  try {
    done = changeBoard(sessionId, change, home);
  } catch (err) {
    if (err instanceof BoardError) return refusedChange(err.message, 'Not added');
    throw err;
  }
  const layer = done.op.layers[0];
  const held = done.op.inside ?? [];
  const what = {
    paint: 'a drawing layer',
    mask: `a mask (${layer.color})`,
    text: 'a text layer',
    shape: 'a shape layer',
    group: held.length ? `a group of ${held.map((l) => `#${l}`).join(', ')}` : 'an empty group',
  }[kind];
  return {
    payload: {
      status: 'added',
      layer: `#${layer.id}`,
      detail: `#${layer.id} "${layer.name}" is on the board, ${what}${kind === 'text' ? '; the board draws its words when it is open, and sets its exact size' : ''}.`,
    },
    note: `Added #${layer.id}`,
  };
}

/** `board_tray`: a Tray picture taken out of the Tray; its file stays in Manage → Image. */
export function changeTray(ctx, sessionId, input = {}) {
  const home = homeOf(ctx);
  if (!home || !hasBoard(sessionId, home)) return refusedChange('This conversation has no drawboard yet.');
  if (input.action !== 'remove') return refusedChange('`action` is remove.');
  const n = trayNumberOf(input.picture);
  if (!n) return refusedChange('`picture` is a Tray picture\'s id, as #ti3.');
  if (!removeFromTray(sessionId, n, home)) return refusedChange(`#ti${n} is not in this board's Tray.`);
  return {
    payload: { status: 'removed', detail: `#ti${n} is out of the Tray. Its file stays in Manage → Image and Downloads.` },
    note: `Took #ti${n} out of the Tray`,
  };
}

/* ---------- drawing and export: the open page does them (D454) ---------- */

export const BOARD_DRAW_TOOL = 'board_draw';
export const BOARD_EXPORT_TOOL = 'board_export';
/** How long a call waits for an open board to draw what it asked. */
export const PAGE_WAIT_MS = 15_000;
const BRUSHES = ['pen', 'pencil', 'marker', 'airbrush'];
const ACTIONS_MAX = 50;
const POINTS_MAX = 5_000;
const HEX = /^#[0-9a-f]{6}$/i;

const point = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** One drawing action as the page takes it, checked: `{ action }` or `{ error }`. */
function drawAction(a, i, board) {
  const where = `Action ${i + 1}`;
  if (!a || typeof a !== 'object') return { error: `${where} is not an object.` };
  const size = a.size === undefined ? undefined : Number(a.size);
  if (size !== undefined && (!Number.isFinite(size) || size < 1 || size > Math.max(board.width, board.height))) {
    return { error: `${where}: size is 1 to ${Math.max(board.width, board.height)} pixels.` };
  }
  const opacity = a.opacity === undefined ? undefined : Number(a.opacity);
  if (opacity !== undefined && (!Number.isFinite(opacity) || opacity < 0 || opacity > 1)) return { error: `${where}: opacity is 0 to 1.` };
  if (a.color !== undefined && !(typeof a.color === 'string' && HEX.test(a.color))) return { error: `${where}: color is #rrggbb.` };
  const common = {
    ...(size !== undefined ? { size } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(a.color ? { color: a.color.toLowerCase() } : {}),
  };
  const points = (min) => {
    if (!Array.isArray(a.points) || a.points.length < min || !a.points.every(point)) return null;
    return a.points.slice(0, POINTS_MAX).map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]);
  };
  if (a.tool === 'brush') {
    const brush = a.brush ?? 'pen';
    if (!BRUSHES.includes(brush)) return { error: `${where}: brush is ${BRUSHES.join(', ')}.` };
    const pts = points(1);
    if (!pts) return { error: `${where}: points is a list of [x, y] in board pixels.` };
    return { action: { tool: 'brush', brush, points: pts, ...common } };
  }
  if (a.tool === 'eraser') {
    const pts = points(1);
    if (!pts) return { error: `${where}: points is a list of [x, y] in board pixels.` };
    return { action: { tool: 'eraser', points: pts, ...(size !== undefined ? { size } : {}) } };
  }
  if (a.tool === 'shape') {
    const shape = a.shape ?? 'rect';
    if (!SHAPES.includes(shape)) return { error: `${where}: shape is ${SHAPES.join(', ')}.` };
    if (!point(a.from) || !point(a.to)) return { error: `${where}: from and to are [x, y] in board pixels.` };
    return { action: { tool: 'shape', shape, from: a.from.slice(0, 2), to: a.to.slice(0, 2), filled: a.filled === true, ...common } };
  }
  if (a.tool === 'fill') {
    if (!point(a.at)) return { error: `${where}: at is [x, y] in board pixels.` };
    return { action: { tool: 'fill', at: a.at.slice(0, 2), ...common } };
  }
  if (a.tool === 'lasso') {
    const pts = points(3);
    if (!pts) return { error: `${where}: a lasso is an outline of at least three [x, y] points.` };
    return { action: { tool: 'lasso', points: pts, ...common } };
  }
  return { error: `${where}: tool is brush, eraser, shape, fill or lasso.` };
}

/** Wait for the open page's result, or say it is queued: the payload's last words. */
async function pageAnswer(ctx, sessionId, n, wait) {
  if (!pageOpen(sessionId)) return { queued: true, said: 'The board is not open: it is drawn when the board next opens.' };
  const result = await wait(sessionId, n, PAGE_WAIT_MS);
  if (!result) return { queued: true, said: `The board is open but has not done it in ${PAGE_WAIT_MS / 1000} s; it does when it next looks.` };
  return { result };
}

/**
 * `board_draw`: strokes, shapes, fills, erasing and lasso outlines on one
 * layer of this conversation's board, queued for the page, which draws them
 * with its own tools; waited for when the board is open.
 */
export async function drawOnBoard(ctx, sessionId, input = {}, _provider = null, { wait = waitOpResult } = {}) {
  const home = homeOf(ctx);
  const board = home ? readBoardSync(sessionId, home) : null;
  if (!board) return refusedChange('This conversation has no drawboard yet.', 'Not drawn');
  const id = layerIdOf(input.layer);
  const layer = id ? board.layers.find((l) => l.id === id) : null;
  if (!layer) return refusedChange(`${input.layer ?? '(none given)'} is not a layer on this board.`, 'Not drawn');
  if (!['paint', 'image', 'mask'].includes(layer.kind)) {
    const is = {
      text: 'a text layer: change its words with board_layer',
      shape: 'a shape: change it with board_layer',
      group: 'a group: name a layer in it',
      vector: 'shapes from an SVG',
      placement: 'the placement mask',
    }[layer.kind];
    return refusedChange(`#${id} is ${is}; draw on a drawing layer, a picture or a mask.`, 'Not drawn');
  }
  const list = Array.isArray(input.actions) ? input.actions : [];
  if (!list.length || list.length > ACTIONS_MAX) return refusedChange(`\`actions\` is a list of 1 to ${ACTIONS_MAX}.`, 'Not drawn');
  const actions = [];
  for (const [i, a] of list.entries()) {
    const checked = drawAction(a, i, board);
    if (checked.error) return refusedChange(checked.error, 'Not drawn');
    actions.push(checked.action);
  }
  const op = addOp(sessionId, { op: 'draw', layer: id, actions }, home);
  const said = `${actions.length} action${actions.length === 1 ? '' : 's'} on #${id}${layer.kind === 'mask' ? ' (a mask: drawn in its own colour, marking its area)' : ''}`;
  const answer = await pageAnswer(ctx, sessionId, op.n, wait);
  if (answer.queued) return { payload: { status: 'queued', detail: `${said} queued. ${answer.said}` }, note: `Queued ${actions.length} for #${id}` };
  if (!answer.result.ok) return { payload: { status: 'failed', detail: `The board could not draw it: ${answer.result.error ?? 'no reason given'}.` }, note: 'Not drawn' };
  return { payload: { status: 'drawn', detail: `Drawn: ${said}. The user can undo it on the board.` }, note: `Drew on #${id}` };
}

/**
 * `board_export`: the board as it looks, or one layer, made into a PNG by
 * the open page, kept in Manage → Image (Layer), its path for the chat.
 */
export async function exportBoard(ctx, sessionId, input = {}, _provider = null, { wait = waitOpResult } = {}) {
  const home = homeOf(ctx);
  const board = home ? readBoardSync(sessionId, home) : null;
  if (!board) return refusedChange('This conversation has no drawboard yet.', 'Not exported');
  // An empty one is none: the whole board.
  const named = input.layer !== undefined && input.layer !== null && String(input.layer).trim() !== '';
  const id = named ? layerIdOf(input.layer) : null;
  if (named) {
    const layer = id ? board.layers.find((l) => l.id === id) : null;
    if (!layer || layer.kind === 'placement') return refusedChange(`${input.layer} is not a layer with pixels on this board.`, 'Not exported');
  }
  const op = addOp(sessionId, { op: 'export', ...(id ? { layer: id } : {}) }, home);
  const what = id ? `#${id}` : 'The board';
  const answer = await pageAnswer(ctx, sessionId, op.n, wait);
  if (answer.queued) return { payload: { status: 'queued', detail: `${what} as a PNG: queued. ${answer.said} It is kept in Manage → Image (Layer).` }, note: 'Export queued' };
  if (!answer.result.ok) return { payload: { status: 'failed', detail: `The board could not export it: ${answer.result.error ?? 'no reason given'}.` }, note: 'Not exported' };
  const e = answer.result.export ?? {};
  return {
    payload: {
      status: 'created',
      path: e.path ?? null,
      size: e.width && e.height ? `${e.width}×${e.height}` : null,
      detail: `${what} as a PNG, kept in Manage → Image (Layer). Show it in the chat with show_files, look at it with ready_images, or use it in generate_image's reference_images, by its path.`,
    },
    note: `Exported ${what === 'The board' ? 'the board' : what}`,
  };
}

function drawTools() {
  return [
    {
      name: BOARD_DRAW_TOOL,
      description: 'Draw on one layer of this conversation\'s drawboard (a drawing layer, a picture or a mask) with the board\'s own tools, in board pixels: '
        + '`brush` strokes along `points` (pen, pencil, marker, airbrush), the `eraser` along `points`, a `shape` from `from` to `to` (line, rect, ellipse, arrow; `filled` for rect and ellipse), '
        + 'a `fill` of the area at `at`, or a `lasso` outline filled in. Each takes `color` (#rrggbb), `size` and `opacity` where it applies. '
        + 'On a mask everything is drawn in the mask\'s colour and marks its area: to mark an area, board_add a mask, then lasso its outline into it. '
        + 'The open board draws it within seconds and this answers once drawn; with the board closed it is drawn when it opens. Each action is a step the user can undo.',
      input_schema: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'The layer\'s id, as #l002.' },
          actions: {
            type: 'array',
            description: `In order, 1 to ${ACTIONS_MAX}.`,
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string', enum: ['brush', 'eraser', 'shape', 'fill', 'lasso'] },
                brush: { type: 'string', enum: BRUSHES },
                shape: { type: 'string', enum: SHAPES },
                points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '[[x, y], …] in board pixels.' },
                from: { type: 'array', items: { type: 'number' } },
                to: { type: 'array', items: { type: 'number' } },
                at: { type: 'array', items: { type: 'number' } },
                filled: { type: 'boolean' },
                color: { type: 'string' },
                size: { type: 'number', description: 'Width in board pixels.' },
                opacity: { type: 'number', description: '0 to 1.' },
              },
              required: ['tool'],
            },
          },
        },
        required: ['layer', 'actions'],
      },
    },
    {
      name: BOARD_EXPORT_TOOL,
      description: 'Make this conversation\'s drawboard, as it looks (the layers shown, not the masks), or one `layer` or group, into a PNG, kept in Manage → Image (Layer). '
        + 'The open board makes it within seconds and this answers with its path, to show in the chat (show_files), look at (ready_images) or draw from (generate_image).',
      input_schema: {
        type: 'object',
        properties: { layer: { type: 'string', description: 'One layer or group only, as #l002. Leave it out for the whole board.' } },
      },
    },
  ];
}

/* ---------- the definitions ---------- */

const ID_WORDS = 'Layers are #l001…, Tray pictures #ti1…, generators #g1….';

export function boardReadTool() {
  return {
    name: BOARD_READ_TOOL,
    description: [
      'Read a drawboard: this conversation\'s, or another conversation\'s by its id or its title (read only); a title that matches none or several lists the conversations that have one.',
      'With no `id`: its size and how it is lit in 3D, Layering (top first: each layer\'s kind, name, the group it is `in`, eye, tick, opacity, size, centre, scale, rotation, a mask\'s colour and description, a picture\'s maps and what it was cut out of; a group before what it `holds`),',
      'the Tray (every picture made for it: the Send and message, generator, model, size, time, cost, prompt used, references, path) and the Generator (each generator\'s image model, prompt, parameters, count, on or off).',
      `\`part\` narrows it; \`id\` reads one item. ${ID_WORDS} With \`see: true\` and a layer's or Tray picture's id you also look at the picture.`,
    ].join(' '),
    input_schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Another conversation\'s id or title, to read its board. Leave it out for this one\'s.' },
        part: { type: 'string', enum: ['all', 'board', 'layers', 'tray', 'generators'], description: 'Which part; all by default.' },
        id: { type: 'string', description: 'One item: #l003, #ti5 or #g2.' },
        see: { type: 'boolean', description: 'With a layer\'s or Tray picture\'s id: look at the picture too.' },
      },
    },
  };
}

function editTools(ctx) {
  const models = pictureChoices(ctx).map((c) => `${c.model} (${c.provider})`).join(', ') || '(none: no picture model is ticked on a key)';
  const fonts = fontChoices(ctx).join(', ');
  return [
    {
      name: BOARD_LAYER_TOOL,
      description: 'Change one layer of this conversation\'s drawboard, applied at once: its name, eye (`visible`), tick, opacity, where it is (`centre`, in board pixels), '
        + '`scale` and `rotation` (degrees, about its centre); a mask\'s `color` (#rrggbb) and `description`; a text layer\'s `text`, `font`, `font_size` and `color`; '
        + 'a shape\'s `shape`, `size` (thickness), `color` and `filled`; its place (`move`: top or bottom of where it is, above or below `of`, into the group `of`, or out of its group); or `delete` it. '
        + 'A group is moved, sized, turned and deleted with all it holds: its `scale` and `rotation` are by how much more. '
        + 'A ticked layer goes to you and to generate_image with each message. Read the board first for the ids.',
      input_schema: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'The layer\'s id, as #l002.' },
          name: { type: 'string' },
          visible: { type: 'boolean' },
          tick: { type: 'boolean' },
          opacity: { type: 'number', description: '0 to 1.' },
          centre: { type: 'array', items: { type: 'number' }, description: '[x, y]: where its centre goes, in board pixels.' },
          scale: { type: 'number', description: '1 is its own size; for a group, how many times as large as it is now.' },
          rotation: { type: 'number', description: 'Degrees, clockwise, about its centre; for a group, how much further.' },
          color: { type: 'string', description: 'A mask\'s colour, or a text layer\'s or shape\'s, #rrggbb.' },
          description: { type: 'string', description: 'A mask\'s description: what is to happen in its area.' },
          text: { type: 'string', description: 'A text layer\'s words.' },
          font: { type: 'string', description: `A text layer's font: ${fonts}.` },
          font_size: { type: 'number', description: 'A text layer\'s letter size, in board pixels.' },
          shape: { type: 'string', enum: SHAPES, description: 'For a shape: which.' },
          size: { type: 'number', description: 'For a shape: how thick its line is, in pixels.' },
          filled: { type: 'boolean', description: 'For a rectangle or an ellipse.' },
          move: { type: 'string', enum: ['top', 'bottom', 'above', 'below', 'into', 'out'] },
          of: { type: 'string', description: 'For move above or below: the other layer\'s id; for into: the group\'s.' },
          delete: { type: 'boolean', description: 'true: delete the layer (the user can undo it on the board while it is open).' },
        },
        required: ['layer'],
      },
    },
    {
      name: BOARD_ADD_TOOL,
      description: 'Add a layer to this conversation\'s drawboard, applied at once, on top, `above` a layer (in its group too) or `in` a group: `paint` (an empty drawing layer, the board\'s size), '
        + '`mask` (an empty mask: its `color`, and `description` of what is to happen in its area; draw its area with board_draw), '
        + '`text` (its `text`, `font`, `font_size`, `color`, and `centre` in board pixels; the board\'s centre by default), '
        + '`shape` (a `shape`, `from` and `to` in board pixels, its `size`, `color`, `filled`; sharp at any zoom, changed later), '
        + '`group` (with the `layers` that go in it, in the place of the highest of them; groups go inside groups), '
        + 'or `picture` (a Tray picture by its id, fitted inside the board and centred; the first picture on a board gives it its size). '
        + 'Answers the new layer\'s id.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['paint', 'mask', 'text', 'shape', 'group', 'picture'] },
          name: { type: 'string' },
          above: { type: 'string', description: 'A layer id to put it above; on top by default.' },
          in: { type: 'string', description: 'A group\'s id to put it in, at the top.' },
          layers: { type: 'array', items: { type: 'string' }, description: 'For group: the ids of what goes in it.' },
          tick: { type: 'boolean', description: 'Tick it, to go with each message.' },
          color: { type: 'string', description: 'A mask\'s colour, or the text\'s or shape\'s, #rrggbb.' },
          shape: { type: 'string', enum: SHAPES, description: 'For shape: which.' },
          from: { type: 'array', items: { type: 'number' }, description: 'For shape: [x, y] it starts at.' },
          to: { type: 'array', items: { type: 'number' }, description: 'For shape: [x, y] it ends at.' },
          size: { type: 'number', description: 'For shape: how thick its line is, in pixels, 6 by default.' },
          filled: { type: 'boolean', description: 'For a rectangle or an ellipse.' },
          opacity: { type: 'number', description: 'For shape: 0 to 1.' },
          description: { type: 'string', description: 'A mask\'s description.' },
          text: { type: 'string', description: 'The words, for text.' },
          font: { type: 'string', description: `For text: ${fonts}.` },
          font_size: { type: 'number', description: 'For text: the letter size in board pixels, 48 by default.' },
          centre: { type: 'array', items: { type: 'number' }, description: 'For text: [x, y], where its centre goes.' },
          picture: { type: 'string', description: 'For picture: a Tray picture\'s id, as #ti3.' },
        },
        required: ['kind'],
      },
    },
    {
      name: BOARD_GENERATOR_TOOL,
      description: 'Add, change or remove a generator on this conversation\'s drawboard, applied at once. Each generator that is on draws with every picture asked, '
        + 'with its own image model, prompt (which you read and write the sent prompt from), parameters and count (1–4). '
        + `Picture models ticked now: ${models}. Parameters by name (aspect_ratio, resolution, quality, output_format, transparent_background), each one of the values its model takes; read the board to see a generator's.`,
      input_schema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'change', 'remove'] },
          generator: { type: 'string', description: 'For change or remove: its id, as #g2.' },
          name: { type: 'string' },
          on: { type: 'boolean' },
          provider: { type: 'string', description: 'The key the image model is on, when two have the same model.' },
          model: { type: 'string', description: 'Its image model.' },
          prompt: { type: 'string', description: 'Its own prompt: a style, a subject, what to keep.' },
          params: { type: 'object', description: 'Parameters to set, by name; null or "default" for its default.' },
          count: { type: 'integer', description: 'How many pictures it makes, 1–4, where its model makes several.' },
        },
        required: ['action'],
      },
    },
    {
      name: BOARD_SIZE_TOOL,
      description: 'Set this conversation\'s drawboard\'s size in pixels, applied at once. Once the board is sized it can only be made larger; flat drawing layers grow with it.',
      input_schema: {
        type: 'object',
        properties: { width: { type: 'integer' }, height: { type: 'integer' } },
      },
    },
    {
      name: BOARD_TRAY_TOOL,
      description: 'Take a picture out of this conversation\'s drawboard Tray. Its file stays in Manage → Image and Downloads.',
      input_schema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['remove'] },
          picture: { type: 'string', description: 'Its id, as #ti3.' },
        },
        required: ['action', 'picture'],
      },
    },
  ];
}

/** The board tools a turn is offered: none until the Tools tab's tick (D452). */
export function boardChatTools(ctx, session) {
  if (!homeOf(ctx) || !boardOffered(session)) return [];
  return [boardReadTool(), ...editTools(ctx), ...drawTools()];
}
