import { clearShare } from './asking.js';

/**
 * Light, shadows and what things are made of (D628): the picture drawn again
 * in another light, a thing given the shadow it would have, or made of glass,
 * a mirror, water or metal. The lamps, the sun and the shadows of 3D are free
 * and seen at once; the finished picture can be told to follow them.
 */

const TIMES = { dawn: 'Dawn', noon: 'Noon', golden: 'Golden hour', sunset: 'Sunset', night: 'Night', studio: 'Studio' };
const WEATHER = { clear: 'Clear', rain: 'Rain', fog: 'Fog', snow: 'Snow' };
const MATERIALS = { glass: 'Glass', mirror: 'Mirror', water: 'Water', metal: 'Metal' };
const NAMELESS = /^(layer|object|picture|image|group|mask|cut|rectangle|ellipse)?[\s#l\d]*$/i;

export function createLight(kit) {
  const { state, note, three, isMask, layerById, flatten, shownLayers, button } = kit;

  /* ---------- another light ---------- */

  // Flat: by the hour and the weather. 3D: in the lamps set there (D630).
  const light = {
    icon: 'sun', name: 'Relight', views: ['flat', '3d'], ask: ['Anything else', 'Lit windows, long shadows'],
    get title() { return three.on ? 'In the 3D lights' : 'Another light'; },
    get blurb() { return three.on ? 'The picture finished in the lamps, the sun and the shadows you set in 3D.' : 'The picture again at another hour, or in other weather.'; },
    go: () => (three.on ? 'Finish it' : 'Relight'),
    start: { time: 'golden', weather: 'clear' },
    card() {
      if (!three.on) return [kit.pick('time', TIMES), kit.pick('weather', WEATHER)];
      return [kit.hint(three.isLit() ? 'The picture will follow the lights as they are now.' : 'Turn up Relight, Sun or Shadows under the board, or add a light in the 3D tab.')];
    },
    price: () => kit.count * kit.price().edit,
    why() {
      if (!kit.subject()) return 'Put a picture on the board first.';
      return !three.on || three.isLit() ? null : 'There is no light in 3D yet.';
    },
    async run() {
      const s = kit.settings('light');
      const lamps = three.on;
      // The scene is of all the board.
      const of = lamps ? kit.subject(null) : kit.subject();
      const guide = lamps ? three.shot() : null;
      const got = await kit.ask('light', {
        layer: of.layer, pictures: { '': of.canvas, ...(guide ? { '-guide': guide } : {}) },
        opts: lamps ? { guide: true } : { time: s.time, weather: s.weather }, label: 'Lighting it again…',
      });
      if (got) kit.offer('Relit', of, got, { recut: true, name: lamps ? 'Relit' : [TIMES[s.time], s.weather === 'clear' ? null : WEATHER[s.weather]].filter(Boolean).join(', ') });
    },
  };

  /* ---------- a thing on the board ---------- */

  /** The thing chosen: something cut out, or a mask drawn round one. */
  function thing() {
    const l = layerById(state.chosen);
    if (l && isMask(l)) return l;
    const c = kit.chosen();
    if (!c) return null;
    // A whole picture is not a thing in it.
    return c.kind === 'image' && clearShare(kit.pixels(kit.sized(c.canvas, 160, 160))) < 0.02 ? null : c;
  }
  const nameOf = (l) => [l.description, l.name].find((v) => v && !NAMELESS.test(v)) ?? '';
  const which = 'Choose a thing that is cut out (Split does it), or draw round one with the lasso.';
  const pictures = (l, guide = null) => ({ '': flatten(shownLayers()), '-mask': kit.whiteOf([l]), ...(guide ? { '-guide': guide } : {}) });
  /** Asked of the whole board, with that thing marked; what changed is kept over it, or with `instead` in its place. */
  async function make(what, title, opts, { guide = null, label, instead = false }) {
    const l = thing();
    const sent = pictures(l, guide);
    const got = await kit.ask(what, { pictures: sent, opts: { object: nameOf(l), ...(guide ? { guide: true } : {}), ...opts }, label });
    if (got) kit.offer(title, { layer: null, canvas: sent[''], at: kit.whole() }, got, { patch: true, recut: true, ...(instead ? { hide: isMask(l) ? [] : [l] } : { choose: l.id }), name: `${nameOf(l) || 'Thing'}: ${title.toLowerCase()}` });
  }

  const shadow = {
    icon: 'shadow', name: 'Shadows', views: ['flat', '3d'], title: 'Shadows that follow', go: 'Draw it', ask: ['Anything else', 'The sun is at the left'],
    get blurb() { return three.on ? 'Shadows follow as you drag, free. Draw it gives the chosen thing its shadow in these lights.' : 'A thing you moved is given the shadow it would have there.'; },
    start: { soft: 60, strength: 70 },
    said: () => { const l = thing(); return l ? `${l.name || 'Layer'} · #${l.id}` : ''; },
    card: () => [
      kit.slide('Softness', 'soft'), kit.slide('Strength', 'strength'),
      // Flat: the way to see them live. 3D: on, if they are off.
      ...(three.on && state.scene.shade ? [] : [kit.acts(button(three.on ? 'Turn live shadows on · free' : 'See it live in 3D · free', async () => {
        await three.open();
        if (three.on && !state.scene.shade) three.set({ shade: 0.7 }, 'Shadows');
        kit.render();
      }, { name: 'cube' }))]),
      ...(thing() ? [] : [kit.hint(which)]),
    ],
    price: () => kit.count * kit.price().edit,
    why: () => (thing() ? null : 'Choose a thing on the board.'),
    async run() {
      const { soft, strength } = kit.settings('shadow');
      await make('shadow', 'Shadow', { soft, strength }, { guide: three.on && state.scene.shade > 0 ? three.shot() : null, label: 'Drawing the shadow…' });
    },
  };

  const glass = {
    icon: 'glass', name: 'Reflect', title: 'Glass, mirrors, water', go: 'Make it', ask: ['Anything else', 'Green glass, half full'],
    blurb: 'A thing on the board made of something else: what is behind it shows through, and what is round it is reflected.',
    start: { material: 'glass', through: 75, bend: 45 },
    said: () => { const l = thing(); return l ? `${l.name || 'Layer'} · #${l.id}` : ''; },
    card() {
      const { material } = kit.settings('glass');
      const clear = material === 'glass' || material === 'water';
      return [
        kit.pick('material', MATERIALS), ...(clear ? [kit.slide('See through', 'through')] : []), kit.slide('Bend', 'bend'),
        ...(thing() ? [] : [kit.hint(which)]),
      ];
    },
    price: () => kit.count * kit.price().edit,
    why: () => (thing() ? null : 'Choose a thing on the board.'),
    async run() {
      const { material, through, bend } = kit.settings('glass');
      await make('glass', MATERIALS[material], { material, through, bend }, { label: `Making it ${MATERIALS[material].toLowerCase()}…`, instead: true });
    },
  };

  /** The picture finished in the lights of 3D, as its button there asks. */
  function finish() {
    if (!three.isLit()) return note('Turn up Relight, Sun or Shadows first, or add a light in the 3D tab.', 5000);
    kit.open('light');
    return kit.go();
  }

  return { features: { light, shadow, glass }, finish };
}
