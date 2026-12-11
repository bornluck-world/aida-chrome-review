/**
 * The things Create makes on a drawboard (D628), as they are asked of Nano
 * Banana 3. Pure: nothing is sent here. Each takes the user's words and its
 * own settings, which are checked here, since they come from the page.
 */

const LINE_MAX = 200;
const PAIRS_MAX = 12;
export const COUNT_MAX = 4;
export const LANGUAGES_MAX = 6;
export const COLOURS_MAX = 12;

const line = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, LINE_MAX) : '');
const share = (v, fallback) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : fallback);
const oneOf = (list, v) => (Object.hasOwn(list, v ?? '') ? list[v] : null);
const object = (v) => line(v).replace(/^the /i, '') || 'thing marked in white';
/** Low, middle or high, of a slider. */
const third = (v, words) => words[v < 34 ? 0 : v < 67 ? 1 : 2];

const KEEP = 'Keep everything else exactly as it is: the same camera and framing, every thing in its place and at its size.';

export const STYLES = {
  photo: 'a realistic photograph, with natural light and real materials',
  watercolour: 'a loose watercolour painting on paper',
  clay: 'a model made of clay, softly lit',
  render: 'a polished 3D render',
  blueprint: 'an architect’s blueprint: fine white lines on deep blue',
  anime: 'a finished frame of hand-drawn anime',
};
export const LETTERING = {
  sign: 'on a painted sign that belongs in the place',
  poster: 'as large, well set poster type over the picture',
  neon: 'as a glowing neon sign, its light falling on what is near',
  carved: 'carved into a surface that is there',
  hand: 'in neat handwriting',
};
export const TIMES = {
  dawn: 'It is dawn: a low, cool pink light and a pale sky.',
  noon: 'It is noon: a high, bright sun, clear colours and short, crisp shadows.',
  golden: 'It is the golden hour: a low, warm sun from one side and long, soft shadows.',
  sunset: 'It is sunset: a glowing orange and violet sky, a low sun behind, and long shadows.',
  night: 'It is night: a dark blue sky; lamps, screens and windows that are in the picture are lit, and are the main light.',
  studio: 'It is lit as in a studio: a large soft light from one side, a faint one from the other, and an even, plain feel.',
};
export const WEATHER = {
  clear: '',
  rain: 'It is raining: the ground is wet and shines, and drops fall through the light.',
  fog: 'There is fog: what is farther off fades into it, and lights glow.',
  snow: 'It is snowing: snow lies on the ground and on ledges, and flakes fall.',
};
export const MATERIALS = {
  glass: 'clear, solid glass',
  mirror: 'a polished mirror',
  water: 'clear water, standing in the same shape',
  metal: 'polished metal',
};

/** What each is called in Made, and what it needs: `pictures` it is sent, the first what comes back is laid on; whether `words` are needed. */
export const MAKES = {
  fill: { section: 'Resize', label: 'Filling the new part', pictures: 2, plain: 128 },
  sketch: { section: 'Sketch to render', label: 'Finishing the sketch', pictures: 1 },
  map: { section: 'Painted map', label: 'Making the picture', pictures: 1 },
  words: { section: 'Add words', label: 'Drawing the words', pictures: 1 },
  edit: { section: 'Edit words', label: 'Changing the words', pictures: 1 },
  translate: { section: 'Translate', label: 'Translating', pictures: 1 },
  sticker: { section: 'Sticker', label: 'Drawing the sticker', pictures: 0, words: true, transparent: true },
  wrap: { section: 'Wrap', label: 'Blending it in', pictures: 2 },
  light: { section: 'Relight', label: 'Relighting', pictures: 1 },
  shadow: { section: 'Shadows', label: 'Finishing the shadows', pictures: 2 },
  glass: { section: 'Reflect', label: 'Changing what it is made of', pictures: 2 },
};

/** Why something cannot be made of these settings, in words; null when it can. */
export function makeRefused(what, o = {}) {
  if (!Object.hasOwn(MAKES, what)) return `what is one of ${Object.keys(MAKES).join(', ')}.`;
  if (what === 'words' && !String(o.text ?? '').trim()) return 'Say which words.';
  if (what === 'edit' && !pairsOf(o).length) return 'Say which words to change.';
  if (what === 'translate' && !languagesOf(o).length) return 'Choose a language.';
  if (what === 'map' && !coloursOf(o).length) return 'Say what each colour is.';
  return null;
}

/** The languages to translate into, each once. */
export const languagesOf = (o) => [...new Set((Array.isArray(o?.languages) ? o.languages : []).map(line).filter(Boolean))].slice(0, LANGUAGES_MAX);

const pairsOf = (o) => (Array.isArray(o?.pairs) ? o.pairs : [])
  .map((p) => ({ from: line(p?.from), to: line(p?.to) })).filter((p) => p.from && p.from !== p.to).slice(0, PAIRS_MAX);

const coloursOf = (o) => (Array.isArray(o?.colours) ? o.colours : [])
  .map((c) => ({ hex: /^#[0-9a-f]{6}$/i.test(c?.hex ?? '') ? c.hex.toLowerCase() : '', name: line(c?.name) })).filter((c) => c.hex && c.name).slice(0, COLOURS_MAX);

const BUILD = {
  fill: () => 'Image 1 is a picture that was given more room: its plain grey parts are empty. Image 2 shows those parts in white. Draw in them what would'
    + ' naturally be there, so the whole is one picture with no seam: the same place, light, perspective, focus and grain, carried on past the old edge.'
    + ' Keep the part that is there already exactly as it is, at the same place and size. Do not repeat it, frame it or move it.',
  sketch: (o) => `Image 1 is a rough sketch. Make it into ${oneOf(STYLES, o.style) ?? STYLES.photo}. ${third(share(o.follow, 80), [
    'Take it as an idea only: keep what it shows, and compose the picture well.',
    'Keep its layout: the same things in about the same places.',
    'Follow its lines closely: every thing stands just where it is drawn, at that size and in that pose.',
  ])} Fill the picture to its edges, and leave no sketch lines.`,
  map: (o) => `Image 1 is a painted map of a scene seen from eye level: each flat colour marks where something is. ${coloursOf(o).map((c) => `${c.hex} is ${c.name}.`).join(' ')}`
    + ' Make it into a realistic photograph laid out the same way: each thing fills the area of its colour, at that place and size, and nothing of the flat colours is left.',
  words: (o) => `Add these words to the picture, spelled exactly so, letter for letter, and no others: "${String(o.text).trim().slice(0, 400)}". Set them ${oneOf(LETTERING, o.style) ?? LETTERING.sign}.`
    + ` They are part of the scene, in its light and perspective, and easy to read. ${KEEP}`,
  edit: (o) => `Change the writing in this picture. ${pairsOf(o).map((p) => (p.to ? `Where it says "${p.from}", write "${p.to}" instead.` : `Take out the words "${p.from}" and show what is behind them.`)).join(' ')}`
    + ` Spell it exactly so, in the same lettering, colour, size and place. ${KEEP}`,
  translate: (o, each) => `Translate all the writing in this picture into ${each}, as a native speaker would put it. Only the words change: the same lettering style, colour and place, sized to fit. ${KEEP}`,
  sticker: () => 'Draw a sticker: one thing alone, whole, in the middle, in bold clean shapes and colours. No edge or outline round it, no shadow, no ground, on a transparent background.',
  wrap: (o) => `Image 1 is a picture with a graphic laid roughly over the ${object(o.object)}; image 2 shows in white where the graphic is. Make the graphic truly part of that surface:`
    + ` it follows its curves and folds, narrows where the surface turns away, and takes its texture, light and shadow. Keep its design, colours and spelling. ${KEEP}`,
  light: (o) => ['Light this picture again.', oneOf(TIMES, o.time), oneOf(WEATHER, o.weather),
    o.guide === true ? 'Image 2 is a rough guide to the light alone: match where it comes from, its colours and how strong it is, and nothing else in it.' : null,
    'The sky, shadows, highlights and reflections all agree with that light.', KEEP].filter(Boolean).join(' '),
  shadow: (o) => `In image 1 the ${object(o.object)}, shown in white in image 2, was put there by hand. Give it the shadows it would have there: dark where it touches, and a`
    + ` ${third(share(o.soft, 60), ['crisp', 'fairly soft', 'very soft'])}, ${third(share(o.strength, 70), ['faint', 'clear', 'deep'])} shadow falling from the light in the picture.`
    + `${o.guide === true ? ' Image 3 is a rough guide to where the shadows fall: follow it.' : ''} Take away any shadow that nothing casts any more. It should look as if it always stood there. ${KEEP}`,
  glass: (o) => {
    const key = Object.hasOwn(MATERIALS, o.material ?? '') ? o.material : 'glass';
    const through = third(share(o.through, 70), ['only a little', 'partly', 'clearly']);
    const bend = third(share(o.bend, 40), ['hardly bent', 'bent by its shape', 'strongly bent and flipped by its shape']);
    const how = key === 'glass' || key === 'water'
      ? `What is behind it shows ${through} through it, ${bend}, and it catches bright reflections of what is around.`
      : `It reflects what is around and in front of it, ${bend}.`;
    return `Make the ${object(o.object)}, shown in white in image 2, out of ${MATERIALS[key]}. ${how} Its shadow and the light it throws suit that. Keep its shape, size and place. ${KEEP}`;
  },
};

/** The words sent. `each`: what this one of several is for (a language). */
export function makePrompt(what, words, o = {}, each = null) {
  const asked = String(words ?? '').trim();
  const lead = { sticker: 'What it shows', translate: 'Leave these as they are', light: 'Also', shadow: 'Also', glass: 'Also', wrap: 'Also', words: 'Where and how', edit: 'Also', fill: 'What is there', sketch: 'What it shows', map: 'What it shows' }[what];
  return [BUILD[what](o, each), asked ? `${lead}: ${asked}` : null].filter(Boolean).join('\n\n');
}

/* ---------- reading a picture's words ---------- */

export const READ_PROMPT = 'List every piece of writing in this picture, exactly as it is spelled, as a JSON array of strings, one for each line or sign, top to bottom. Answer with the JSON alone; [] where there is none.';

/** The lines in an answer to that. */
export function wordsRead(text) {
  const from = String(text ?? '').indexOf('[');
  const to = String(text ?? '').lastIndexOf(']');
  if (from < 0 || to < from) return [];
  try {
    const list = JSON.parse(text.slice(from, to + 1));
    return list.filter((v) => typeof v === 'string').map(line).filter(Boolean).slice(0, 60);
  } catch {
    return [];
  }
}
