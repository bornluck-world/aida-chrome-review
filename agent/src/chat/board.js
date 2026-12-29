import {
  addOp, addToTray, BoardError, changeBoard, generatorId, hasBoard, readBoardSync, readOps, readTray, sendFiles, ticksOf,
} from '../boards.js';
import { drawers } from '../board-jobs.js';
import { svgPrompt } from './board-maps.js';
import { geminiSpec, IMAGE_COUNT_MAX } from './image-params.js';
import { addTrayPicture } from './board-tools.js';
import { IMAGE_TOOL, makeImage, pictureRoute, takesMask, takesCount } from './images.js';

/**
 * A conversation's drawboard, as its turns see it (D441).
 *
 * The board goes with every message in its conversation, from the drawboard
 * or the side panel alike (D439): the agent reads it when a turn starts, so
 * neither front-end has to send it. What the model is told is in its system
 * text, last (it changes often): the ticked layers and masks by path, as the
 * page renders them at the board's size, and the Generator sections that are
 * on. `generate_image` then draws with every section on at once, each its own
 * image model, parameters and number of pictures; every picture made in a
 * board conversation goes to its Tray. `board_place` and `board_tick` let the
 * model put a Tray picture on the board and choose what is ticked.
 */

export const BOARD_PLACE_TOOL = 'board_place';
export const BOARD_TICK_TOOL = 'board_tick';

// The agent's home, or null: without one (a test's bare context) nothing here
// looks at the disk, never the real `.aida` by default.
const homeOf = (ctx) => ctx?.config?.home ?? null;
// A layer's id however it is written: `#l002`, `l002`, `l2` (D452).
const normalId = (v) => {
  const id = String(v ?? '').trim().replace(/^#/, '').toLowerCase();
  const m = /^l0*(\d{1,7})$/.exec(id);
  return m ? `l${m[1].padStart(3, '0')}` : id;
};

/** The sections that are on and have an image model, with who draws for each. */
export function sectionsOn(ctx, board, provider) {
  return (board?.sections ?? []).filter((s) => s.on && s.model).map((s) => {
    let target = null;
    try { target = ctx.providers?.resolve?.(s.model.provider) ?? null; } catch { target = null; }
    return {
      ...s,
      label: target?.label ?? s.model.provider,
      route: pictureRoute(ctx, { imageModel: s.model }, provider),
    };
  });
}

/** The layers that go to the model now: ticked, the model's pending ticks counted, bottom first. */
function tickedLayers(ctx, sessionId, board) {
  const ticks = ticksOf(board, readOps(sessionId, homeOf(ctx)));
  const files = sendFiles(sessionId, homeOf(ctx));
  return board.layers.filter((l) => ticks.get(l.id)).map((l) => {
    const name = l.kind === 'mask' ? `${l.id}-mask.png` : (l.kind === 'placement' ? `${l.id}-placement.png` : `${l.id}.png`);
    return { layer: l, path: files[name] ?? null, guide: l.kind === 'mask' ? files[`${l.id}-guide.png`] ?? null : null };
  });
}

/** A ticked layer's kind, in words. */
const TICKED = { image: 'a placed picture', text: 'text', group: 'a group, as one picture', shape: 'a shape', vector: 'shapes from an SVG' };

function paramWords(s) {
  const words = Object.entries(s.params ?? {}).map(([k, v]) => `${k} ${v === true ? 'on' : v === false ? 'off' : v}`);
  return words.length ? `, ${words.join(', ')}` : '';
}

/** The board as this turn's model is told it, or '' when the conversation has none. */
export function boardContextText(ctx, session, provider = null) {
  if (!homeOf(ctx) || !session?.id || !hasBoard(session.id, homeOf(ctx))) return '';
  const board = readBoardSync(session.id, homeOf(ctx));
  if (!board) return '';
  const lines = [`This conversation has a drawboard: the user draws on it at /drawboard, ${board.width}×${board.height} pixels, in layers named by id (#l001…).`];
  const sent = tickedLayers(ctx, session.id, board);
  if (sent.length) {
    lines.push('Ticked to go with this message, each a picture at the board\'s size, by path (not yet seen by you: call ready_images with a path to look):');
    for (const { layer, path } of sent) {
      const where = path ?? '(not rendered yet: it is saved while the board is open)';
      if (layer.kind === 'mask') {
        lines.push(`- #${layer.id} "${layer.name}", a mask${layer.description ? `: ${layer.description}` : ''}. ${where}`);
      } else if (layer.kind === 'placement') {
        lines.push(`- #${layer.id} "${layer.name}", the placement mask: where each numbered layer is. ${where}`);
      } else {
        lines.push(`- #${layer.id} "${layer.name}" (${TICKED[layer.kind] ?? 'drawing'}). ${where}`);
      }
    }
  } else {
    lines.push('No layer is ticked to go with this message.');
  }
  const sections = sectionsOn(ctx, board, provider);
  if (sections.length) {
    lines.push('Generators that are on: generate_image draws with every one of them at once, each with its own image model, parameters and number of pictures. Write each one\'s prompt in `generators`, using that generator\'s own prompt as you judge best:');
    for (const s of sections) {
      lines.push(`- #${s.id} "${s.name}": ${s.model.model} (${s.label}), ${s.count} picture${s.count === 1 ? '' : 's'}${paramWords(s)}.${s.prompt ? ` Its prompt: ${JSON.stringify(s.prompt)}` : ''}${s.route.offered ? '' : ' (cannot draw now: its image model is no longer ticked or gone)'}`);
    }
  }
  // The board tools only when the Tools tab's tick is on (D452).
  const tools = session.autoBoard === true
    ? ` The board tools read and change it: board_read (this board, or another conversation's by id or title; layers #l001…, Tray pictures #ti1…, generators #g1…), board_layer, board_add (groups and shapes too), board_generator, board_size, board_tray, board_place (a Tray picture onto the board) and board_tick${drawers(ctx, 'maps').length ? '; board_split and board_maps ask Nano Banana 3, which the user pays for' : ''}. Only the user moves the camera and the lamps of 3D.`
    : ' Changing the board from here is off (the Tools tab\'s Drawboard tick): the user changes it on the board.';
  lines.push(`Pass ticked picture layers in reference_images, and ticked masks by id in \`masks\`, each with its name and description. Every picture made goes to the board's Tray (#ti1…), not onto the board.${tools} Only draw when the user asks for a picture; talking about the board needs no picture.`);
  return lines.join('\n');
}

/**
 * `generate_image` for a board whose Generator has sections on (D441): the
 * sections, each with its prompt to write; the references; the masks by id.
 * Null when the conversation has no board or no section is on.
 */
export function boardImageTool(ctx, session, provider) {
  if (!homeOf(ctx) || !session?.id || !hasBoard(session.id, homeOf(ctx))) return null;
  const board = readBoardSync(session.id, homeOf(ctx));
  const sections = sectionsOn(ctx, board, provider);
  if (!sections.length) return null;
  const ids = sections.map((s) => `#${s.id}`);
  return {
    name: IMAGE_TOOL,
    description: [
      'Make pictures for the drawboard with its generators, all at once: each generator that is on draws with its own image model,',
      'parameters and number of pictures, as this conversation\'s context lists them. Write each generator\'s prompt in full (subject, style,',
      'composition, colours, any text), taking that generator\'s own prompt into account; with references, say what to keep and what to change.',
      'The pictures are shown to the user in the chat and go to the board\'s Tray; you get back their paths, not the pictures.',
      'Only call this when the user asks for a picture. It takes up to about two minutes.',
    ].join(' '),
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The prompt for any generator not given one in `generators`.' },
        generators: {
          type: 'array',
          description: 'One entry per generator to draw with; leave it out to draw with every generator on, each with `prompt`.',
          items: {
            type: 'object',
            properties: {
              generator: { type: 'string', enum: ids },
              prompt: { type: 'string', description: 'This generator\'s prompt, in full.' },
            },
            required: ['generator', 'prompt'],
          },
        },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          description: 'Pictures to change or take after, by path: the ticked layers listed in this conversation\'s context, or any picture of this chat.',
        },
        masks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ticked masks by id (as "l005"): each marks an area, with its own name and description of what is to happen there. Needs reference_images.',
        },
      },
    },
  };
}

/**
 * `board_place` and `board_tick`, where the conversation has a board and the
 * Tools tab's Drawboard tick is on (D452; offered with every board before).
 */
export function boardTools(ctx, session) {
  if (!homeOf(ctx) || !session?.id || session.autoBoard !== true || !hasBoard(session.id, homeOf(ctx))) return [];
  return [
    {
      name: BOARD_PLACE_TOOL,
      description: 'Put a picture from the drawboard\'s Tray on the board as a new layer, fitted inside the board and centred, for the user to move'
        + ' and size. Name it by its Tray id (#ti3) or its path as generate_image gave it. The user sees it on the board at once.',
      input_schema: {
        type: 'object',
        properties: {
          picture: { type: 'string', description: 'A Tray picture: its id, as #ti3, or its path.' },
          name: { type: 'string', description: 'The new layer\'s name (optional).' },
        },
        required: ['picture'],
      },
    },
    {
      name: BOARD_TICK_TOOL,
      description: 'Tick or untick drawboard layers or masks by id, which says what goes to you and to generate_image with each message. Applied at once.',
      input_schema: {
        type: 'object',
        properties: {
          layers: { type: 'array', items: { type: 'string' }, description: 'Layer ids, as "#l002".' },
          tick: { type: 'boolean', description: 'true to tick, false to untick.' },
        },
        required: ['layers', 'tick'],
      },
    },
  ];
}

/** The layer ids a list of paths names, from the board's renders, for the Tray's record. */
function layerIdsOf(paths = []) {
  return [...new Set(paths.map((p) => /[\\/](l\d{3,7})(?:-[a-z]+)?\.png$/i.exec(String(p))?.[1]).filter(Boolean))];
}

/** The person's last words in the conversation, for a Send's heading in the Tray. */
export function lastUserText(session) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    const text = typeof m.content === 'string'
      ? m.content
      : (Array.isArray(m.content) ? m.content.filter((c) => c?.type === 'text').map((c) => c.text).join(' ') : '');
    if (text.trim()) return text.trim().slice(0, 300);
  }
  return '';
}

/** Made pictures to the board's Tray (D441), one Send: what each was made with. */
export function trayPictures(ctx, sessionId, made, { send = Date.now() } = {}) {
  if (!homeOf(ctx) || !made.length || !hasBoard(sessionId, homeOf(ctx))) return [];
  try {
    const message = lastUserText(ctx.sessions?.get?.(sessionId));
    return addToTray(sessionId, made.map((m) => ({ message, ...m })), { send, home: homeOf(ctx) });
  } catch {
    return [];
  }
}

/**
 * Draw with the board's sections (D441): one `makeImage` per section, all at
 * once, each with its own image model, parameters, count and prompt; the
 * masks as each backend takes them. Some failing keeps the rest; nothing is
 * retried. Returns what `makeImage` does, for all of them together.
 */
export async function makeBoardImages({ ctx, session, provider, input, signal, workdir = null, attached = [] }) {
  const sessionId = session.id;
  const home = homeOf(ctx);
  const board = readBoardSync(sessionId, home);
  const on = sectionsOn(ctx, board, provider);
  const refused = (detail) => ({ payload: { status: 'refused', detail }, note: 'No picture' });
  if (!on.length) return refused('No generator is on.');

  // `generators` by id (D452); `sections` by name, as asked before D452, still read.
  const listed = Array.isArray(input?.generators) && input.generators.length ? input.generators
    : (Array.isArray(input?.sections) && input.sections.length ? input.sections : null);
  const asked = listed ?? on.map((s) => ({ generator: s.id, prompt: input?.prompt }));
  const plan = [];
  const failures = [];
  for (const item of asked) {
    const key = item?.generator ?? item?.name;
    const s = on.find((x) => x.id === generatorId(key)) ?? on.find((x) => x.name.toLowerCase() === String(key ?? '').trim().toLowerCase());
    if (!s) { failures.push({ section: String(key ?? '?'), detail: 'No generator of that id is on.' }); continue; }
    const prompt = typeof item.prompt === 'string' && item.prompt.trim() ? item.prompt.trim() : (typeof input?.prompt === 'string' ? input.prompt.trim() : '');
    if (!prompt) { failures.push({ section: `#${s.id}`, name: s.name, detail: 'No prompt was given for it.' }); continue; }
    if (!s.route.offered) { failures.push({ section: `#${s.id}`, name: s.name, detail: `${s.model.model} is no longer ticked on ${s.label}, or the key is gone.` }); continue; }
    plan.push({ s, prompt });
  }

  // The masks by id, from the board's renders.
  const ticks = ticksOf(board, readOps(sessionId, home));
  const files = sendFiles(sessionId, home);
  const masks = [];
  for (const raw of Array.isArray(input?.masks) ? input.masks : []) {
    const id = normalId(raw);
    const layer = board.layers.find((l) => l.id === id);
    if (!layer || layer.kind !== 'mask') return refused(`#${id} is not a mask on this board.`);
    if (!ticks.get(id)) return refused(`#${id} is not ticked: tick it (board_tick) so it goes with the message.`);
    const mask = files[`${id}-mask.png`];
    const guide = files[`${id}-guide.png`];
    if (!mask || !guide) return refused(`#${id} has not been rendered yet: the board saves it while it is open.`);
    masks.push({ id, name: layer.name, description: layer.description, mask, guide });
  }
  const refs = Array.isArray(input?.reference_images) ? input.reference_images : [];
  if (masks.length && !refs.length) return refused('A mask needs a picture to change: pass the ticked layers in reference_images.');

  const send = Date.now();
  const runs = await Promise.all(plan.map(async ({ s, prompt }) => {
    // Its effort (D656) goes beside the call, as Settings' does: not a tool parameter.
    const { output, effort = null, ...params } = s.params ?? {};
    // As an SVG (D622): of its own, so a mask is a guide here, with nothing pasted back.
    const svg = output === 'svg' && s.route.imageProvider?.type === 'gemini-key' && geminiSpec(s.route.model).svg;
    const sectionInput = {
      prompt,
      ...(refs.length ? { reference_images: [...refs] } : {}),
      ...params,
      ...(s.count > 1 && takesCount(s.route.imageProvider) ? { count: Math.min(IMAGE_COUNT_MAX, s.count) } : {}),
    };
    if (masks.length === 1 && !svg && takesMask(s.route.imageProvider, s.route.model)) {
      // One mask, and an image model that takes one: as a mask, the area outside it kept.
      sectionInput.mask_image = masks[0].mask;
      sectionInput.prompt = `${prompt}\n\nThe mask "${masks[0].name}"${masks[0].description ? `: ${masks[0].description}` : ''}.`;
    } else if (masks.length) {
      // Each mask its own guide picture, after the references, said by its number.
      sectionInput.reference_images = [...refs, ...masks.map((m) => m.guide)];
      const words = masks.map((m, i) => `Picture ${refs.length + i + 1} is a black-and-white guide for the mask "${m.name}": white marks the area where to ${m.description || 'make the change asked'}; keep everything else as it is in picture 1.`);
      sectionInput.prompt = `${prompt}\n\n${words.join('\n')} Do not draw the guides themselves.`;
    }
    const result = await makeImage({
      provider: s.route.imageProvider, model: s.route.model, input: svg ? { ...sectionInput, prompt: svgPrompt(sectionInput.prompt) } : sectionInput,
      signal, home, sessionId, workdir, attached, board: sessionId, svg, effort,
    });
    return { s, prompt: sectionInput.prompt, refs: sectionInput.reference_images ?? [], result };
  }));

  const made = [];
  const sections = [];
  for (const { s, prompt, refs: used, result } of runs) {
    const pictures = result.madeImages ?? (result.image ? [result.image] : []);
    sections.push({
      generator: `#${s.id}`,
      name: s.name,
      model: s.model.model,
      status: result.payload.status,
      ...(pictures.length ? { pictures: pictures.map((p) => p.path) } : {}),
      ...(pictures.some((p) => p.svg) ? { svgs: pictures.map((p) => p.svg).filter(Boolean) } : {}),
      ...(Number.isFinite(result.payload.cost) ? { cost: result.payload.cost } : {}),
      ...(result.payload.seconds ? { seconds: result.payload.seconds } : {}),
      ...(result.payload.status !== 'created' || /could not be made/.test(result.payload.detail ?? '') ? { detail: result.payload.detail } : {}),
    });
    const share = Number.isFinite(result.payload.cost) && pictures.length ? Math.round((result.payload.cost / pictures.length) * 1e6) / 1e6 : null;
    for (const p of pictures) {
      made.push({
        image: p,
        tray: {
          stored: p.stored, path: p.path, name: p.name, mediaType: p.mediaType, bytes: p.bytes, width: p.width ?? null, height: p.height ?? null,
          section: s.name, generator: s.id, model: p.model ?? s.model.model, provider: s.label, prompt,
          seconds: result.payload.seconds ?? null, cost: share, ...(p.svg ? { svg: p.svg } : {}),
          references: [...layerIdsOf(used), ...masks.map((m) => m.id)].filter((v, i, a) => a.indexOf(v) === i),
        },
      });
    }
  }
  for (const f of failures) sections.push({ generator: f.section, ...(f.name ? { name: f.name } : {}), status: 'refused', detail: f.detail });

  const tray = trayPictures(ctx, sessionId, made.map((m) => m.tray), { send });
  const images = made.map((m) => m.image);
  const failed = sections.filter((x) => x.status !== 'created');
  if (!images.length) {
    return {
      payload: { status: failed.every((x) => x.status === 'refused') ? 'refused' : 'failed', generators: sections, detail: failed.map((x) => `${x.name ?? x.generator}: ${x.detail}`).join(' ') },
      note: 'No picture',
    };
  }
  return {
    payload: {
      status: 'created',
      generators: sections,
      detail: [
        `${images.length} picture${images.length === 1 ? '' : 's'} from ${sections.length - failed.length} of ${sections.length} generator${sections.length === 1 ? '' : 's'}.`,
        failed.length ? `Not made: ${failed.map((x) => `${x.name ?? x.generator} (${x.detail})`).join('; ')}.` : null,
        `Each is in the chat and in the board's Tray (${tray.map((t) => `#ti${t.n}`).join(', ') || 'not kept'}), not on the board: the user adds the ones they want${session.autoBoard === true ? ', or call board_place with its id' : ''}.`,
      ].filter(Boolean).join(' '),
    },
    image: images[0],
    ...(images.length > 1 ? { madeImages: images } : {}),
    tray,
    note: `Made ${images.length} picture${images.length === 1 ? '' : 's'} · ${sections.length - failed.length} generator${sections.length - failed.length === 1 ? '' : 's'}${failed.length ? ` · ${failed.length} not` : ''}`,
  };
}

/** `board_place`: a Tray picture, by its path (or its number), to be put on the board. */
export function placeOnBoard(ctx, sessionId, input) {
  const home = homeOf(ctx);
  if (!home || !hasBoard(sessionId, home)) return { payload: { status: 'refused', detail: 'This conversation has no drawboard.' }, note: 'Not placed' };
  const asked = String(input?.picture ?? '').trim();
  if (!asked) return { payload: { status: 'refused', detail: '`picture` is a Tray picture\'s id, as #ti3, or its path.' }, note: 'Not placed' };
  // By its Tray id (#ti3), its number, or its path; applied by the agent, with the layer's id back (D452).
  return addTrayPicture(ctx, sessionId, { picture: asked, name: input?.name });
}

/** `board_tick`: layers ticked or unticked by id. */
export function tickOnBoard(ctx, sessionId, input) {
  const home = homeOf(ctx);
  const board = home ? readBoardSync(sessionId, home) : null;
  if (!board) return { payload: { status: 'refused', detail: 'This conversation has no drawboard.' }, note: 'Not ticked' };
  const ids = (Array.isArray(input?.layers) ? input.layers : []).map(normalId).filter(Boolean);
  if (!ids.length || typeof input?.tick !== 'boolean') {
    return { payload: { status: 'refused', detail: '`layers` is a list of ids and `tick` true or false.' }, note: 'Not ticked' };
  }
  const unknown = ids.filter((id) => !board.layers.some((l) => l.id === id));
  if (unknown.length) return { payload: { status: 'refused', detail: `Not on this board: ${unknown.map((u) => `#${u}`).join(', ')}.` }, note: 'Not ticked' };
  // Applied at once, the board open or not, and taken by an open page (D452).
  try {
    changeBoard(sessionId, { op: 'tick', ids, tick: input.tick }, home);
  } catch (err) {
    if (err instanceof BoardError) return { payload: { status: 'refused', detail: err.message }, note: 'Not ticked' };
    throw err;
  }
  return {
    payload: { status: 'updated', detail: `${ids.map((id) => `#${id}`).join(', ')} ${input.tick ? 'ticked' : 'unticked'}. A ticked layer goes with the next message once the board has rendered it (while it is open).` },
    note: `${input.tick ? 'Ticked' : 'Unticked'} ${ids.map((id) => `#${id}`).join(', ')}`,
  };
}
