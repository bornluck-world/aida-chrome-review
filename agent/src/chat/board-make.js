import { BoardError, addOp, pageOpen, readBoardSync, waitOpResult } from '../boards.js';
import { drawers } from '../board-jobs.js';
import { MAPS, MAP_SIZES, objectNames } from './board-maps.js';
import { PAGE_WAIT_MS, boardOffered, layerIdOf, layerRead, mapsRead } from './board-tools.js';

/**
 * What the chat asks Nano Banana 3 for on a drawboard (D622), behind the
 * Drawboard tick, where a Google key has it ticked: `board_split`, a picture's
 * objects as layers of their own, and `board_maps`, what 3D and splitting are
 * made of. Both are paid for, without asking each time, as `generate_image` is.
 *
 * A split is worked out by the open page, so it is asked of one that is
 * looking now and never left for later: a page that comes to it once the call
 * has stopped waiting does nothing, and nothing is spent.
 */

export const BOARD_SPLIT_TOOL = 'board_split';
export const BOARD_MAPS_TOOL = 'board_maps';
export const BOARD_MAKE_TOOLS = [BOARD_SPLIT_TOOL, BOARD_MAPS_TOOL];

/** How many objects are cut out when none are named. */
const OBJECTS_FIRST = 6;
const OBJECTS_MOST = 40;
/** A split is looked at this often, and given up on when nothing has been being made for so long. */
const LOOK_MS = 15_000;
const QUIET_MS = 90_000;

const homeOf = (ctx) => ctx?.config?.home ?? null;
const refused = (detail, note) => ({ payload: { status: 'refused', detail }, note });

/** The layer a call names, on this conversation's board: `{ board, layer }` or `{ why }`. */
function layerOf(ctx, sessionId, input, kinds, what) {
  const home = homeOf(ctx);
  const board = home && ctx.boardJobs ? readBoardSync(sessionId, home) : null;
  if (!board) return { why: 'This conversation has no drawboard yet.' };
  const id = layerIdOf(input.layer);
  const layer = id ? board.layers.find((l) => l.id === id) : null;
  if (!layer) return { why: `${input.layer ?? '(none given)'} is not a layer on this board.` };
  if (!kinds.includes(layer.kind)) return { why: `#${id} is not ${what}.` };
  return { board, layer };
}

const costOf = (jobs) => {
  const costs = jobs.map((j) => j.cost).filter(Number.isFinite);
  return costs.length ? { cost: Math.round(costs.reduce((a, b) => a + b, 0) * 1e4) / 1e4 } : {};
};

/** `board_maps`: a picture's maps, made by the agent whether or not the board is open. */
export async function makeMaps(ctx, sessionId, input = {}) {
  const { why, board, layer } = layerOf(ctx, sessionId, input, ['image'], 'a picture: only a picture has maps');
  if (why) return refused(why, 'No maps made');
  const from = layer.cut && !layer.maps ? board.layers.find((l) => l.id === layer.cut.of) : null;
  if (from) return refused(`#${layer.id} is cut out of #${from.id} and has its shape from that one's maps: make those.`, 'No maps made');
  const asked = Array.isArray(input.maps) && input.maps.length ? [...new Set(input.maps)] : ['depth', 'normals'];
  if (!asked.every((m) => MAPS.includes(m))) return refused(`\`maps\` is a list of ${MAPS.join(', ')}.`, 'No maps made');
  const have = mapsRead(layer) ?? {};
  const maps = input.again === true ? asked : asked.filter((m) => have[m] !== 'made');
  if (!maps.length) {
    return {
      payload: { status: 'made', layer: `#${layer.id}`, maps: have, detail: 'Made already: nothing was asked for. `again: true` makes them again.' },
      note: 'Made already',
    };
  }
  let job;
  try {
    const started = await ctx.boardJobs.start(sessionId, { kind: 'maps', layer: layer.id, maps, objects: objectNames(input.objects), size: input.size });
    job = await ctx.boardJobs.ended(sessionId, started.id);
  } catch (err) {
    if (err instanceof BoardError) return refused(err.message, 'No maps made');
    throw err;
  }
  const made = job.steps.filter((s) => s.state === 'done').map((s) => s.name);
  return {
    payload: {
      status: made.length ? 'made' : 'failed',
      layer: `#${layer.id}`,
      maps: Object.fromEntries(job.steps.map((s) => [s.name, s.state === 'done' ? 'made' : (s.why ?? s.state)])),
      ...costOf([job]),
      detail: made.length ? `Made: ${made.join(', ')}. The board has them.` : (job.error ?? 'They were not made.'),
    },
    note: made.length ? `${made.length} map${made.length === 1 ? '' : 's'} of #${layer.id}` : 'No maps made',
  };
}

/** The page's answer to a split, waited for as long as something is being made; null when it has gone quiet. */
async function splitResult(ctx, sessionId, n, wait) {
  for (let quiet = 0; quiet < QUIET_MS;) {
    const result = await wait(sessionId, n, LOOK_MS);
    if (result) return result;
    quiet = ctx.boardJobs.list(sessionId).some((j) => j.state === 'running') ? 0 : quiet + LOOK_MS;
  }
  return null;
}

/** `board_split`: a picture's objects cut out, or its layers drawn again, by the open board. */
export async function splitLayer(ctx, sessionId, input = {}, _provider = null, { wait = waitOpResult } = {}) {
  const { why, board, layer } = layerOf(ctx, sessionId, input, ['image', 'paint'], 'a picture or a drawing: only those are split');
  if (why) return refused(why, 'Not split');
  const way = input.way ?? 'keep';
  if (way !== 'keep' && way !== 'fill') return refused('`way` is keep or fill.', 'Not split');
  const level = layer.cut?.level ?? 1;
  if (level >= board.levels) {
    return refused(`#${layer.id} is already ${level} level${level === 1 ? '' : 's'} down, the most this board allows: the user raises Levels in Layering to split it again.`, 'Not split');
  }
  if (!drawers(ctx, 'split').length) return refused('This needs Nano Banana 3, which is not ticked on a Google key.', 'Not split');
  if (!pageOpen(sessionId)) {
    return refused('Splitting is done by the open board, and it is not open: ask the user to open it (/drawboard, on this conversation), then try again. Nothing was spent.', 'The board is not open');
  }
  const most = Math.min(OBJECTS_MOST, Math.max(1, Math.round(Number(input.most)) || OBJECTS_FIRST));
  const at = Date.now();
  const op = addOp(sessionId, { op: 'split', layer: layer.id, way, objects: objectNames(input.objects), most }, homeOf(ctx));
  const started = await wait(sessionId, op.n, PAGE_WAIT_MS);
  if (!started) {
    return { payload: { status: 'failed', detail: `The board is open but did not begin in ${PAGE_WAIT_MS / 1000} s, and will not now. Nothing was spent: try again.` }, note: 'Not split' };
  }
  const result = started.started ? await splitResult(ctx, sessionId, op.n, wait) : started;
  const cost = costOf(ctx.boardJobs.list(sessionId).filter((j) => j.layer === layer.id && j.startedAt >= at));
  if (!result) {
    return { payload: { status: 'unknown', ...cost, detail: 'The board began and has not said how it ended; it may have been closed. Read the board to see.' }, note: 'Not known' };
  }
  if (!result.ok) return { payload: { status: 'failed', ...cost, detail: `Not split: ${result.error ?? 'no reason given'}` }, note: 'Not split' };
  const now = readBoardSync(sessionId, homeOf(ctx));
  const inside = (now?.layers ?? []).filter((l) => l.parent === result.group).reverse();
  return {
    payload: {
      status: 'split',
      group: `#${result.group}`,
      layers: inside.map((l) => layerRead(l, now)),
      ...(result.missing?.length ? { notFound: result.missing } : {}),
      ...cost,
      detail: `#${layer.id} is in the group #${result.group} now, hidden, under its layers (top first here). The user can undo it on the board.`,
    },
    note: `Split #${layer.id} into ${Math.max(0, inside.length - 1)}`,
  };
}

/** The two, as a turn is offered them: none without the tick, or with nothing to draw them. */
export function boardMakeTools(ctx, session) {
  if (!homeOf(ctx) || !ctx.boardJobs || !boardOffered(session) || !drawers(ctx, 'maps').length) return [];
  const price = ctx.boardJobs.prices()['1K'];
  const about = (v) => `about $${v.toFixed(2)}`;
  return [
    {
      name: BOARD_SPLIT_TOOL,
      description: 'Split a picture on this conversation\'s drawboard into layers, in a group in its place, the picture kept in it, hidden. Needs the board open, and Nano Banana 3, which the user pays for. '
        + `\`way: keep\` (by default) cuts objects out of the picture's own pixels and fills in what was behind them: up to two requests, ${about(price.map * 2)}. Name the \`objects\` ("lantern", "bicycle"), or leave them out for the largest. `
        + `\`way: fill\` has 3 to 6 layers drawn again, with soft edges and what was hidden drawn in; some may come back wrong: one request, ${about(price.split)}. `
        + 'A cut-out can be split again into its parts, as deep as the board\'s `levels`. It takes about a minute. Answers the new group and its layers. Only when the user asks for it.',
      input_schema: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'The picture\'s or drawing\'s id, as #l002.' },
          way: { type: 'string', enum: ['keep', 'fill'] },
          objects: { type: 'array', items: { type: 'string' }, description: 'The objects to cut out, by name, in a word or two each; at most 12.' },
          most: { type: 'integer', description: `With none named: how many of the largest to cut out, ${OBJECTS_FIRST} by default.` },
        },
        required: ['layer'],
      },
    },
    {
      name: BOARD_MAPS_TOOL,
      description: 'Make a picture\'s maps on this conversation\'s drawboard with Nano Banana 3, which the user pays for: one request a map, '
        + `${about(price.map)} each. \`depth\` and \`normals\` (by default) give it its shape in 3D and let it be lit; \`segments\` its objects; \`background\` (needs segments) the picture without them; \`background-depth\` (needs background) the shape behind. `
        + 'Ones made already are not made again. The board need not be open. Only when the user asks for it.',
      input_schema: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'The picture\'s id, as #l002.' },
          maps: { type: 'array', items: { type: 'string', enum: MAPS } },
          objects: { type: 'array', items: { type: 'string' }, description: 'For segments: the objects to find, by name.' },
          size: { type: 'string', enum: MAP_SIZES, description: 'How large they are drawn, 1K by default; larger costs more.' },
          again: { type: 'boolean', description: 'true: make them again though they are made.' },
        },
        required: ['layer'],
      },
    },
  ];
}
