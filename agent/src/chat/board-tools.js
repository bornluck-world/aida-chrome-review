import { readFileSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';

import {
  BoardError, SECTIONS_MAX, changeBoard, generatorId, hasBoard, layerCentre, layerPath, nextGeneratorId,
  readBoardSync, readOps, readTray, removeFromTray,
} from '../boards.js';
import { isSessionId } from '../sessions/store.js';
import { downloadsDir } from '../downloads.js';
import { imageFamily, imageParamsTable, openrouterSpec } from './image-params.js';
import { imageTypeOf, takesCount } from './images.js';
import { canSee } from './show.js';
import { pictureLimits, pictureTooLarge } from './picture-limits.js';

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
 */

export const BOARD_READ_TOOL = 'board_read';
export const BOARD_LAYER_TOOL = 'board_layer';
export const BOARD_GENERATOR_TOOL = 'board_generator';
export const BOARD_SIZE_TOOL = 'board_size';
export const BOARD_TRAY_TOOL = 'board_tray';
export const BOARD_EDIT_TOOLS = [BOARD_LAYER_TOOL, BOARD_GENERATOR_TOOL, BOARD_SIZE_TOOL, BOARD_TRAY_TOOL];

/** The Tools tab's tick (D452): off until ticked. */
export const boardOffered = (session) => Boolean(session?.id) && session.autoBoard === true;

/** What a generator can set (D441), in this order. */
export const GENERATOR_ROWS = ['count', 'aspect_ratio', 'resolution', 'quality', 'output_format', 'transparent_background'];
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
  const table = family === 'openrouter' ? imageParamsTable(openrouterSpec(target.imageParamsOf?.(model))) : imageParamsTable();
  const rows = GENERATOR_ROWS.map((row) => {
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

function layerRead(l) {
  const [cx, cy] = layerCentre(l);
  return {
    id: `#${l.id}`,
    kind: l.kind,
    name: l.name,
    visible: l.visible,
    tick: l.tick,
    ...(l.kind === 'placement' ? {} : {
      opacity: l.opacity,
      size: `${l.w}×${l.h}`,
      centre: [Math.round(cx * 10) / 10, Math.round(cy * 10) / 10],
      scale: l.scale,
      rotation: l.rotation,
    }),
    ...(l.kind === 'mask' ? { color: l.color, description: l.description } : {}),
    ...(l.kind === 'text' && l.text ? { text: l.text } : {}),
  };
}

function trayRead(p) {
  return {
    id: `#ti${p.n}`,
    send: stamp(p.send),
    message: p.message ?? '',
    generator: p.generator ? `#${p.generator}` : null,
    generatorName: p.section ?? null,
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
    return { path: layerPath(boardId, item.id, home) };
  }
  const real = (() => { try { return realpathSync(item.path); } catch { return null; } })();
  const root = (() => { try { return realpathSync(downloadsDir(home)); } catch { return null; } })();
  if (!real || !root || !real.startsWith(`${root}${sep}`)) return { why: 'The picture is no longer in Downloads.' };
  return { path: real };
}

/**
 * `board_read`: `{ payload, note, images }`. Another conversation's board is
 * read by its id; nothing here changes anything.
 */
export function readBoardFor(ctx, sessionId, input = {}, provider = null) {
  const home = homeOf(ctx);
  const refused = (detail) => ({ payload: { status: 'refused', detail }, note: 'Not read' });
  if (!home) return refused('The board store is not available.');
  const asked = typeof input.conversation === 'string' && input.conversation.trim() ? input.conversation.trim() : sessionId;
  if (!isSessionId(asked)) return refused(`${asked} is not a conversation id.`);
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
      read = item && layerRead(item);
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
      tray: tray.length,
      generatorsOn: board.sections.filter((g) => g.on && g.model).length,
      // Actions only the page can do, waiting for it to open (D452).
      ...(queued.length ? { waitingForThePage: queued.length } : {}),
    };
  }
  // Layering top first, as the tab shows it.
  if (parts.includes('layers')) payload.layers = [...board.layers].reverse().map(layerRead);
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
    const of = input.move === 'above' || input.move === 'below' ? layerIdOf(input.of) : null;
    const words = { top: 'to the top', bottom: 'to the bottom', above: `above #${of}`, below: `below #${of}` }[input.move];
    if (!words) return refusedChange('`move` is top, bottom, above or below.');
    if ((input.move === 'above' || input.move === 'below') && !of) return refusedChange('Moving above or below needs `of`: another layer\'s id.');
    steps.push({ change: { op: 'move', id, to: input.move, ...(of ? { of } : {}) }, said: `Moved #${id} ${words}.` });
  }
  const set = {};
  for (const k of LAYER_SETTINGS) if (input[k] !== undefined) set[k] = input[k];
  if (Object.keys(set).length) steps.push({ change: { op: 'layer', id, set }, said: `#${id}: ${Object.keys(set).join(', ')} changed.` });
  if (!steps.length) return refusedChange('Nothing to change was given.');
  const said = [];
  for (const step of steps) {
    const done = applied(ctx, sessionId, step.change, step.said);
    if (done.payload.status !== 'updated') {
      return said.length ? { ...done, payload: { ...done.payload, detail: `${said.join(' ')} But: ${done.payload.detail}` } } : done;
    }
    said.push(step.said);
  }
  return { payload: { status: 'updated', detail: `${said.join(' ')} Applied now; the board shows it at once if it is open.` }, note: said.join(' ') };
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

/* ---------- the definitions ---------- */

const ID_WORDS = 'Layers are #l001…, Tray pictures #ti1…, generators #g1….';

export function boardReadTool() {
  return {
    name: BOARD_READ_TOOL,
    description: [
      'Read a drawboard: this conversation\'s, or another conversation\'s by its id (read only).',
      'With no `id`: its size, Layering (top first: each layer\'s kind, name, eye, tick, opacity, size, centre, scale, rotation, and a mask\'s colour and description),',
      'the Tray (every picture made for it: the Send and message, generator, model, size, time, cost, prompt used, references, path) and the Generator (each generator\'s image model, prompt, parameters, count, on or off).',
      `\`part\` narrows it; \`id\` reads one item. ${ID_WORDS} With \`see: true\` and a layer's or Tray picture's id you also look at the picture.`,
    ].join(' '),
    input_schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Another conversation\'s id, to read its board. Leave it out for this one\'s.' },
        part: { type: 'string', enum: ['all', 'board', 'layers', 'tray', 'generators'], description: 'Which part; all by default.' },
        id: { type: 'string', description: 'One item: #l003, #ti5 or #g2.' },
        see: { type: 'boolean', description: 'With a layer\'s or Tray picture\'s id: look at the picture too.' },
      },
    },
  };
}

function editTools(ctx) {
  const models = pictureChoices(ctx).map((c) => `${c.model} (${c.provider})`).join(', ') || '(none: no picture model is ticked on a key)';
  return [
    {
      name: BOARD_LAYER_TOOL,
      description: 'Change one layer of this conversation\'s drawboard, applied at once: its name, eye (`visible`), tick, opacity, where it is (`centre`, in board pixels), '
        + '`scale` and `rotation` (degrees, about its centre); a mask\'s `color` (#rrggbb) and `description`; its place in the order (`move`: top, bottom, above or below `of`); or `delete` it. '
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
          scale: { type: 'number', description: '1 is its own size.' },
          rotation: { type: 'number', description: 'Degrees, clockwise, about its centre.' },
          color: { type: 'string', description: 'A mask\'s colour, #rrggbb.' },
          description: { type: 'string', description: 'A mask\'s description: what is to happen in its area.' },
          move: { type: 'string', enum: ['top', 'bottom', 'above', 'below'] },
          of: { type: 'string', description: 'For move above or below: the other layer\'s id.' },
          delete: { type: 'boolean', description: 'true: delete the layer (the user can undo it on the board while it is open).' },
        },
        required: ['layer'],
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
  return [boardReadTool(), ...editTools(ctx)];
}
