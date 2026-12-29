import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BoardError, addToTray, changeBoard, checkBoardId, checkLayerId, inputPath, layerPath, mapPath, madeDir, readBoard } from './boards.js';
import {
  MAPS, MAP_NAMES, MAP_SIZES, OBJECTS_MAX, OPENAI_QUALITY_SCALE, mapPrompt, namedColours, nearestRatio, objectNames, openaiPrices, placeBack, preparePicture, prices, splitNames, splitPrompt, svgPrompt,
} from './chat/board-maps.js';
import { COUNT_MAX, MAKES, READ_PROMPT, languagesOf, makePrompt, makeRefused, wordsRead } from './chat/board-makes.js';
import { geminiSpec, GEMINI_RATIOS, imageEfforts, OPENAI_DRAWER, OPENAI_RATIOS, openaiMotion, openaiQualities } from './chat/image-params.js';
import { imageDimensions } from './chat/image-dims.js';
import { imageFileName, imageTypeOf, keySwitchedOff } from './chat/images.js';
import { saveDownload } from './downloads.js';
import { log } from './logger.js';
import { openaiPictureCost } from './providers/key-prices.js';

/**
 * What a drawboard asks of Nano Banana 3 (D622), or, what they can do of it,
 * of OpenAI's Sunburst and Flare (D653), as jobs the page watches:
 * a picture's maps, a picture split into layers, an SVG, a layer edited
 * alone, whatever Create makes (D628), and the words in a picture read. A job runs in the agent whether or not the page stays open; its maps
 * are put on the board as they come, its other files are kept in the board's
 * `made/<job>/`. Jobs are for this run of the agent only.
 *
 * Every request is billed to the key, so each is sent once: what failed is
 * said, and tried again only when asked.
 */

export const JOB_KINDS = ['maps', 'split', 'svg', 'edit', 'make', 'read'];
/** Those that can be of the whole board, as the page sent it. */
const OF_BOARD = new Set(['svg', 'make', 'read']);
const JOBS_KEPT = 30;
/** Said rather than left to OpenAI's `auto`, so the price on the button is the price (D653); another where chosen (D656). */
const OPENAI_QUALITY = 'medium';
/** Nano Banana 3's thinking on a board unless another is chosen (D622, D656): what its prompts were tuned at. */
const GEMINI_EFFORT = 'medium';
const PROMPT_MAX = 4000;
/** An SVG past this is not kept: the ones measured were 3 to 4 MB, their pictures inside them. */
export const SVG_MAX_BYTES = 40 * 1024 * 1024;

const bad = (message, code = 'invalid_request') => { throw new BoardError(400, code, message); };
const cents = (v) => Math.round(v * 1e4) / 1e4;

/** All a board asks for: the kinds of job, and `svg-picture`, an SVG made from a picture rather than from words alone. */
const ALL = ['edit', 'make', 'svg', 'svg-picture', 'maps', 'split', 'read'];

/**
 * What a ticked picture model can do on a board: `{ name, can }`, or null for
 * one that is not offered there. Maps are asked for in words and colours
 * tuned to Nano Banana 3, a split needs several layers from one request, and
 * an OpenAI picture model answers with no words (D653).
 */
export function boardModel(type, model) {
  if (type === 'gemini-key' && geminiSpec(model).maps) return { name: 'Nano Banana 3', can: ALL };
  const m = type === 'codex-key' ? OPENAI_DRAWER.exec(model) : null;
  if (!m) return null;
  return {
    name: `${m[2][0].toUpperCase()}${m[2].slice(1)} ${m[1]}${m[3] ? ` (${m[3]})` : ''}`,
    // An SVG from words, and of a picture since D668, on gpt-image-2.6.
    can: ['edit', 'make', ...(openaiMotion(model, 'key') ? ['svg', 'svg-picture'] : [])],
  };
}

/**
 * The keys that draw on a board, Nano Banana 3's first; with `need`, those
 * that can do that. A key switched off on its card draws nothing (D589).
 */
export function drawers(ctx, need = null) {
  const keys = (ctx.providers?.all?.() ?? []).filter((p) => typeof p.pictureModels === 'function' && !keySwitchedOff(ctx, p));
  const all = keys.flatMap((p) => p.pictureModels().map((model) => {
    const is = boardModel(p.type, model);
    return is && { provider: p.name, label: p.label ?? p.name, model, ...is, prices: pricesOf(p.type), ...tuning(p.type, model) };
  })).filter((d) => d && (!need || d.can.includes(need)));
  return all.sort((a, b) => b.can.length - a.can.length);
}
/**
 * What can be set of a drawer (D656): its efforts and the one used unless
 * another is chosen (null: the model's own), and on Sunburst and Flare their
 * qualities (not auto: the price is said before it is asked) with each one's
 * share of medium's price.
 */
function tuning(type, model) {
  const takes = imageEfforts(type, model);
  const openai = type === 'codex-key';
  return {
    efforts: takes?.values ?? [],
    effort: takes && !openai ? GEMINI_EFFORT : null,
    ...(openai ? { qualities: openaiQualities(model, 'key').filter((q) => q !== 'auto'), quality: OPENAI_QUALITY, qualityScale: OPENAI_QUALITY_SCALE } : {}),
  };
}
const pricesOf = (type) => Object.fromEntries(MAP_SIZES.map((s) => [s, type === 'codex-key' ? openaiPrices(s) : prices(s)]));

export const NO_DRAWER = 'This needs Nano Banana 3: tick it on a Google key in Model → Keys.';
export const NO_DRAWER_ANY = 'This needs Nano Banana 3 on a Google key, or Sunburst or Flare on an OpenAI key: tick one in Model → Keys.';
/** What to say when nothing ticked can do it. An SVG is gpt-image-2.6's alone, of the two. */
export const noDrawer = (need) => ({
  edit: NO_DRAWER_ANY, make: NO_DRAWER_ANY, svg: NO_DRAWER_ANY.replace('Flare on', 'Flare 2.6 on'), 'svg-picture': NO_DRAWER_ANY.replace('Flare on', 'Flare 2.6 on'),
}[need] ?? NO_DRAWER);

function writeSync(path, data) {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path);
}

export function createBoardJobs(ctx) {
  const home = () => ctx.config.home;
  const boards = new Map();
  const of = (id) => {
    if (!boards.has(id)) boards.set(id, []);
    return boards.get(id);
  };

  /** A job as the page is told it. */
  const view = (j) => ({
    id: j.id, kind: j.kind, layer: j.layer, state: j.state, model: j.model, size: j.size, effort: j.effort ?? null, quality: j.quality ?? null,
    startedAt: j.startedAt, endedAt: j.endedAt ?? null, cost: j.cost,
    steps: j.steps.map(({ name, label, state, why, seconds }) => ({ name, label, state, ...(why ? { why } : {}), ...(seconds ? { seconds } : {}) })),
    files: j.files,
    ...(j.what ? { what: j.what } : {}),
    ...(j.words ? { words: j.words } : {}),
    ...(j.error ? { error: j.error } : {}),
  });

  function find(id, jobId) {
    const job = of(checkBoardId(id)).find((j) => j.id === jobId);
    if (!job) throw new BoardError(404, 'no_job', 'That is not running, and has not been.');
    return job;
  }

  function drawerFor(body, need) {
    const all = drawers(ctx);
    const able = all.filter((d) => d.can.includes(need));
    if (!able.length) throw new BoardError(409, 'no_drawer', noDrawer(need));
    const named = (d) => d.provider === body.provider && (!body.model || d.model === body.model);
    const found = body.provider ? able.find(named) : able[0];
    if (found) {
      // Its effort and quality (D656), where chosen: one it does not take is refused, not dropped.
      const effort = body.effort ?? null;
      if (effort !== null && !found.efforts.includes(effort)) {
        bad(found.efforts.length ? `effort is one of ${found.efforts.join(', ')} on ${found.name}.` : `${found.name} takes no effort.`);
      }
      const quality = body.quality ?? null;
      if (quality !== null && !(found.qualities ?? []).includes(quality)) {
        bad(found.qualities ? `quality is one of ${found.qualities.join(', ')} on ${found.name}.` : `${found.name} takes no quality.`);
      }
      return {
        provider: found.provider, label: found.label, model: found.model, openai: found.name !== 'Nano Banana 3',
        effort: effort ?? found.effort, quality: quality ?? found.quality ?? null,
      };
    }
    const other = all.find(named);
    throw new BoardError(409, 'no_drawer', other ? `${other.name} cannot do this: choose Nano Banana 3.` : 'That model is no longer ticked on that key: choose another.');
  }

  /** The picture a job is of: what the page sent for it, else the layer's own pixels. */
  function pictureOf(id, layer, body) {
    const sent = inputPath(id, layer ?? 'board', home());
    const path = body.input === true && existsSync(sent) ? sent : (layer ? layerPath(id, layer, home()) : null);
    if (!path || !existsSync(path)) throw new BoardError(409, 'no_pixels', `${layer ? `#${layer}` : 'The board'} has no pixels saved yet: open the board so it can save them.`);
    const bytes = readFileSync(path);
    return { bytes, mediaType: imageTypeOf(bytes.subarray(0, 16)) ?? 'image/png' };
  }

  /** One request, its time and its cost kept on the job. */
  async function ask(job, step, args) {
    const provider = ctx.providers.resolve(job.provider);
    step.state = 'running';
    const at = Date.now();
    try {
      const made = await provider.generateImage({
        model: job.model, resolution: job.size, signal: job.stop.signal,
        ...(job.openai ? { quality: job.quality ?? OPENAI_QUALITY, ...(job.effort ? { complexity: job.effort } : {}) } : { thinking: job.effort ?? GEMINI_EFFORT }),
        ...args,
      });
      // Costed by the key since D657; by its tokens here for one that says none.
      if (job.openai && !Number.isFinite(made.cost)) made.cost = openaiPictureCost(job.model, made.usage);
      if (Number.isFinite(made.cost)) job.cost = cents((job.cost ?? 0) + made.cost);
      step.seconds = Math.round((Date.now() - at) / 100) / 10;
      return made;
    } catch (err) {
      step.state = job.stop.signal.aborted ? 'stopped' : 'failed';
      step.why = job.stop.signal.aborted ? 'Stopped.' : (err?.message ?? String(err));
      throw err;
    }
  }

  /** The shapes the job's model draws: a picture is padded to the nearest. */
  const ratiosOf = (job) => (job.openai ? OPENAI_RATIOS : GEMINI_RATIOS);
  /** A shape the page chose, as near as the model has it. */
  function shapeOf(job) {
    if (!job.ratio || ratiosOf(job).includes(job.ratio)) return job.ratio;
    const [w, h] = job.ratio.split(':').map(Number);
    return nearestRatio(w, h, ratiosOf(job));
  }
  const reference = (p) => ({ mediaType: p.mediaType, data: Buffer.from(p.data).toString('base64') });

  /** A map kept as a file, then named on its layer (and to a page that has the board open). */
  function keepMap(job, map, png, extra = {}) {
    const path = mapPath(job.board, job.layer, map, home());
    writeSync(path, png.data);
    const info = { w: png.width, h: png.height, at: Date.now(), size: job.size, edits: job.edits, ...extra };
    try {
      changeBoard(job.board, { op: 'maps', id: job.layer, maps: { [map]: info } }, home());
    } catch (err) {
      // The layer went while its map was drawn: the map has nowhere to be.
      if (!(err instanceof BoardError)) throw err;
    }
  }

  async function runMaps(job) {
    const picture = preparePicture(job.picture.bytes, job.picture.mediaType, { size: job.size });
    const done = new Map();
    const step = (name) => job.steps.find((s) => s.name === name);
    const one = async (name, references) => {
      const s = step(name);
      const made = await ask(job, s, {
        prompt: mapPrompt(name, { names: job.names, part: job.part, of: job.of }), aspectRatio: picture.ratio, references,
      });
      try {
        const png = placeBack(made.data, imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType, picture.box);
        keepMap(job, name, png, name === 'segments' ? { names: namedColours(job.names) } : {});
      } catch (err) {
        s.state = 'failed';
        s.why = `It could not be read: ${err.message}`;
        throw err;
      }
      s.state = 'done';
      done.set(name, made);
      return made;
    };
    const skip = (name, why) => {
      const s = step(name);
      if (s && s.state === 'waiting') Object.assign(s, { state: job.stop.signal.aborted ? 'stopped' : 'failed', why });
    };
    const wants = (name) => Boolean(step(name));
    const me = reference(picture);
    // What stands on the map before it waits for it; the rest go at once.
    const behind = async () => {
      if (!wants('background') && !wants('background-depth')) return;
      let back = null;
      if (wants('background')) {
        let marks;
        const chosen = inputPath(job.board, `${job.layer}-marks`, home());
        if (job.marks && existsSync(chosen)) {
          marks = preparePicture(readFileSync(chosen), 'image/png', { size: job.size, plain: 0 });
        } else if (done.has('segments')) {
          const s = done.get('segments');
          marks = { data: s.data, mediaType: imageTypeOf(s.data.subarray(0, 16)) ?? s.mediaType };
        } else {
          marks = preparePicture(readFileSync(mapPath(job.board, job.layer, 'segments', home())), 'image/png', { size: job.size, plain: 0 });
        }
        back = await one('background', [me, reference(marks)]);
      }
      if (wants('background-depth')) {
        const from = back
          ? { data: back.data, mediaType: imageTypeOf(back.data.subarray(0, 16)) ?? back.mediaType }
          : preparePicture(readFileSync(mapPath(job.board, job.layer, 'background', home())), 'image/png', { size: job.size });
        await one('background-depth', [reference(from)]);
      }
    };
    const runs = [];
    for (const name of ['depth', 'normals']) if (wants(name)) runs.push(one(name, [me]));
    runs.push((async () => {
      if (wants('segments')) {
        await one('segments', [me]).catch((err) => {
          skip('background', 'It needs the Segments map, which was not made.');
          skip('background-depth', 'It needs the Background, which was not made.');
          throw err;
        });
      }
      await behind().catch((err) => {
        skip('background-depth', 'It needs the Background, which was not made.');
        throw err;
      });
    })());
    await Promise.allSettled(runs);
  }

  function keepFile(job, name, data) {
    writeSync(join(madeDir(job.board, home()), job.id, name), data);
  }

  async function runSplit(job) {
    const picture = preparePicture(job.picture.bytes, job.picture.mediaType, { size: job.size });
    const [s] = job.steps;
    const made = await ask(job, s, { prompt: splitPrompt(job.names), aspectRatio: picture.ratio, references: [reference(picture)], all: true });
    const pictures = made.pictures ?? [];
    const names = splitNames(job.names, pictures.length);
    pictures.forEach((p, i) => {
      const png = placeBack(p.data, imageTypeOf(p.data.subarray(0, 16)) ?? p.mediaType, picture.box);
      keepFile(job, `${i}.png`, png.data);
      job.files.push({ name: `${i}.png`, label: names[i], width: png.width, height: png.height, mediaType: 'image/png' });
    });
    if (pictures.length < 2) {
      s.state = 'failed';
      s.why = 'Google gave one picture back, not layers. Keep my pixels cuts it instead.';
      throw new Error(s.why);
    }
    // Each part in Made too, under Layers (D631): the split's cost is on the first.
    // Not kept there, the split is still made: its layers come from the job's own files.
    for (const [i, f] of job.files.entries()) {
      await keepPicture(job, { data: readFileSync(join(madeDir(job.board, home()), job.id, f.name)), mediaType: 'image/png', model: made.model }, {
        section: 'Split', part: f.label, fileName: `Split ${f.label}`, cost: i === 0 && Number.isFinite(job.cost) ? job.cost : null,
      }).catch((err) => log.warn('split_part_not_kept', { error: err?.message ?? String(err) }));
    }
    s.state = 'done';
  }

  /** A made picture, in Downloads and the Tray as every other: `{ stored, path }`. */
  async function keepPicture(job, made, { fileName, ...extra } = {}) {
    const mediaType = imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType;
    const dims = imageDimensions(made.data);
    const saved = await saveDownload({
      home: home(), name: imageFileName(fileName || job.prompt || extra.section || 'picture', mediaType), data: made.data,
      record: { kind: 'image', sessionId: job.board, mediaType, model: made.model ?? job.model, ...(dims ?? {}) },
    });
    addToTray(job.board, [{
      stored: saved.stored, path: saved.path, name: saved.name, mediaType, bytes: saved.bytes, width: dims?.width ?? null, height: dims?.height ?? null,
      section: job.kind === 'svg' ? 'Make SVG' : 'Edit this layer', model: job.model, provider: job.label, prompt: job.prompt,
      seconds: job.steps[0].seconds ?? null, cost: Number.isFinite(job.cost) ? job.cost : null, references: job.layer ? [job.layer] : [], ...extra,
    }], { home: home() });
    return saved;
  }

  async function runSvg(job) {
    const [s] = job.steps;
    const picture = job.picture ? preparePicture(job.picture.bytes, job.picture.mediaType, { size: job.size }) : null;
    const made = await ask(job, s, {
      prompt: svgPrompt(job.prompt, { picture: Boolean(picture) }), aspectRatio: shapeOf(job) ?? picture?.ratio ?? '1:1',
      references: picture ? [reference(picture)] : [], ...(job.openai ? { outputFormat: 'svg' } : { svg: true }),
    });
    // OpenAI's is the SVG alone, with no picture beside it (D648).
    if (job.openai) made.svg = made.data;
    if (made.svg.length > SVG_MAX_BYTES) {
      s.state = 'failed';
      s.why = `The SVG is over ${SVG_MAX_BYTES / 1048576} MB.`;
      throw new Error(s.why);
    }
    keepFile(job, 'picture.svg', made.svg);
    job.files.push({ name: 'picture.svg', label: 'SVG', mediaType: 'image/svg+xml' });
    const svg = await saveDownload({
      home: home(), name: imageFileName(job.prompt, 'image/png').replace(/\.png$/, '.svg'), data: made.svg,
      record: { kind: 'svg', sessionId: job.board, mediaType: 'image/svg+xml', model: made.model ?? job.model },
    });
    if (!job.openai) await keepPicture(job, made, { svg: svg.path });
    s.state = 'done';
  }

  async function runEdit(job) {
    const [s] = job.steps;
    const picture = preparePicture(job.picture.bytes, job.picture.mediaType, { size: job.size, ratios: ratiosOf(job) });
    const made = await ask(job, s, {
      prompt: `${job.prompt}\n\nChange only what is asked. Keep everything else, its size and its place in the picture exactly as they are.${picture.clear ? ' The plain white around it is not part of it: leave that transparent.' : ''}`,
      aspectRatio: picture.ratio, references: [reference(picture)], transparent: picture.clear,
    });
    const png = placeBack(made.data, imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType, picture.box);
    keepFile(job, '0.png', png.data);
    job.files.push({ name: '0.png', label: 'Edited', width: png.width, height: png.height, mediaType: 'image/png' });
    await keepPicture(job, { ...made, data: png.data, mediaType: 'image/png' });
    s.state = 'done';
  }

  /** Something Create makes: a request for each one wanted, all at once; what comes back is cut to the first picture sent. */
  async function runMake(job) {
    const it = MAKES[job.what];
    const sent = job.pictures.map((p, i) => preparePicture(p.bytes, p.mediaType, { size: job.size, plain: i ? 255 : it.plain ?? 255, ratios: ratiosOf(job) }));
    const references = sent.map(reference);
    await Promise.allSettled(job.steps.map(async (s, i) => {
      const prompt = makePrompt(job.what, job.prompt, job.opts, job.each[i]);
      const made = await ask(job, s, {
        prompt, references, aspectRatio: sent[0]?.ratio ?? shapeOf(job) ?? '1:1', ...(it.transparent ? { transparent: true } : {}),
      });
      try {
        const mediaType = imageTypeOf(made.data.subarray(0, 16)) ?? made.mediaType;
        const png = placeBack(made.data, mediaType, sent[0]?.box ?? { x: 0, y: 0, w: 1, h: 1 });
        keepFile(job, `${i}.png`, png.data);
        job.files.push({ name: `${i}.png`, label: job.each[i] ?? it.section, width: png.width, height: png.height, mediaType: 'image/png' });
        await keepPicture(job, { ...made, data: png.data, mediaType: 'image/png' }, {
          section: it.section, prompt, seconds: s.seconds ?? null, cost: Number.isFinite(made.cost) ? cents(made.cost) : null,
        });
      } catch (err) {
        s.state = 'failed';
        s.why = `It could not be read: ${err.message}`;
        throw err;
      }
      s.state = 'done';
    }));
    job.files.sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10));
  }

  async function runRead(job) {
    const [s] = job.steps;
    const picture = preparePicture(job.picture.bytes, job.picture.mediaType, { size: job.size });
    job.words = wordsRead((await ask(job, s, { prompt: READ_PROMPT, references: [reference(picture)], thinking: 'minimal', words: true })).text);
    s.state = 'done';
  }

  const RUN = { maps: runMaps, split: runSplit, svg: runSvg, edit: runEdit, make: runMake, read: runRead };

  async function run(job) {
    try {
      await RUN[job.kind](job);
    } catch (err) {
      if (!job.steps.some((s) => s.why)) job.error = err?.message ?? String(err);
    }
    for (const s of job.steps) if (s.state === 'waiting' || s.state === 'running') s.state = job.stop.signal.aborted ? 'stopped' : 'failed';
    job.endedAt = Date.now();
    job.picture = null;
    job.pictures = [];
    job.state = job.stop.signal.aborted ? 'stopped' : job.steps.some((s) => s.state === 'done') ? 'done' : 'failed';
    if (job.state === 'failed') job.error ??= job.steps.find((s) => s.why)?.why ?? 'It was not made.';
    log.info('board_job_ended', { kind: job.kind, state: job.state, steps: job.steps.length, cost: job.cost });
  }

  /** Start one. Everything that can be refused is refused here, before anything is spent. */
  async function start(id, body = {}) {
    checkBoardId(id);
    const kind = body.kind;
    if (!JOB_KINDS.includes(kind)) bad(`kind is one of ${JOB_KINDS.join(', ')}.`);
    const size = body.size ?? '1K';
    if (!MAP_SIZES.includes(size)) bad(`size is one of ${MAP_SIZES.join(', ')}.`);
    const layer = body.layer == null && OF_BOARD.has(kind) ? null : checkLayerId(body.layer);
    const board = await readBoard(id, home());
    const target = layer ? board.layers.find((l) => l.id === layer) : null;
    if (layer && !target) throw new BoardError(404, 'no_layer', `#${layer} is not on this board.`);
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, PROMPT_MAX) : '';
    if ((kind === 'svg' || kind === 'edit') && !prompt) bad('Say what to make of it.', 'no_prompt');
    const what = kind === 'make' ? body.what : null;
    const opts = body.opts && typeof body.opts === 'object' && !Array.isArray(body.opts) ? body.opts : {};
    if (kind === 'make') {
      const why = makeRefused(what, opts);
      if (why) bad(why);
      if (MAKES[what].words && !prompt) bad('Say what to draw.', 'no_prompt');
    }
    const ratio = body.ratio ?? null;
    if (ratio !== null && !GEMINI_RATIOS.includes(ratio)) bad(`ratio is one of ${GEMINI_RATIOS.join(', ')}.`);
    const drawer = drawerFor(body, kind === 'svg' && (layer || body.input === true) ? 'svg-picture' : kind);
    if (of(id).some((j) => j.state === 'running' && j.kind === kind && j.layer === layer && (j.what ?? null) === what)) {
      throw new BoardError(409, 'busy', 'That is being made already.');
    }
    let maps = [];
    if (kind === 'maps') {
      maps = MAPS.filter((m) => (body.maps ?? []).includes(m));
      if (!maps.length || maps.length !== new Set(body.maps).size) bad(`maps is a list of ${MAPS.join(', ')}.`);
      // What one map is drawn from must be there, or be made with it.
      const have = (m) => maps.includes(m) || existsSync(mapPath(id, layer, m, home()));
      if (maps.includes('background') && !have('segments') && body.marks !== true) bad('The Background needs the Segments map.', 'needs_segments');
      if (maps.includes('background-depth') && !have('background')) bad('The Background depth needs the Background.', 'needs_background');
    }
    // The pictures sent for it, named as the page saved them: the layer's (or the board's) own, its mask, a guide.
    const pictures = [];
    if (kind === 'make') {
      const names = ['', '-mask', '-guide'].slice(0, MAKES[what].pictures);
      if (opts.guide === true && MAKES[what].pictures && !names.includes('-guide')) names.push('-guide');
      for (const name of names) {
        const path = inputPath(id, `${layer ?? 'board'}${name}`, home());
        if (!existsSync(path)) throw new BoardError(409, 'no_pixels', 'The picture for it was not sent: try again.');
        pictures.push({ bytes: readFileSync(path), mediaType: 'image/png' });
      }
    }
    // One for each language, or as many of the same as are asked for.
    const each = what === 'translate' ? languagesOf(opts) : Array.from({ length: Math.min(COUNT_MAX, Math.max(1, Math.round(body.count) || 1)) }, () => null);
    const label = { read: 'Reading the words', split: 'Splitting into layers', svg: 'Making the SVG', edit: 'Editing the layer' }[kind];
    if (kind === 'read' && !layer && body.input !== true) bad('Say which picture to read.', 'no_pixels');
    const job = {
      id: `j${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
      board: id, kind, what, opts, each, pictures, layer, size, prompt, ratio,
      names: objectNames(body.objects).slice(0, OBJECTS_MAX),
      part: body.part === true, of: typeof body.of === 'string' ? body.of.slice(0, 60) : null, marks: body.marks === true,
      // The layer's pixels as they are now: changed after, its maps are out of date.
      edits: target?.edits ?? 0,
      ...drawer,
      steps: kind === 'maps' ? maps.map((name) => ({ name, label: MAP_NAMES[name], state: 'waiting' }))
        : kind === 'make' ? each.map((e, i) => ({ name: `${what}${i}`, label: e ?? MAKES[what].label, state: 'waiting' })) : [{ name: kind, label, state: 'waiting' }],
      files: [], cost: null, state: 'running', startedAt: Date.now(), stop: new AbortController(),
      // The whole board, as the page sent it, where no layer is named.
      picture: kind !== 'make' && (layer || body.input === true) ? pictureOf(id, layer, body) : null,
    };
    of(id).push(job);
    const old = of(id).length > JOBS_KEPT ? of(id).findIndex((j) => j.state !== 'running') : -1;
    if (old >= 0) of(id).splice(old, 1);
    job.done = run(job);
    return view(job);
  }

  return {
    start,
    list: (id) => of(checkBoardId(id)).map(view),
    get: (id, jobId) => view(find(id, jobId)),
    stop(id, jobId) {
      const job = find(id, jobId);
      if (job.state === 'running') job.stop.abort();
      return view(job);
    },
    /** When it has ended, for a call waiting on it. */
    async ended(id, jobId) {
      const job = find(id, jobId);
      await job.done;
      return view(job);
    },
    /** One of a job's files, by the name the job gave it. */
    file(id, jobId, name) {
      const file = find(id, jobId).files.find((f) => f.name === name);
      if (!file) throw new BoardError(404, 'not_found', 'No such file.');
      return { path: join(madeDir(id, home()), jobId, file.name), mediaType: file.mediaType };
    },
    drawers: (need = null) => drawers(ctx, need),
    prices: () => Object.fromEntries(MAP_SIZES.map((s) => [s, prices(s)])),
  };
}
