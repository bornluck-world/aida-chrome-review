import { coloursIn, guessName } from './mend.js';

/**
 * Two things made of a drawing (D628): a sketch finished, and a map painted
 * in flat colours made into the place it is a map of, which opens in 3D.
 */

const STYLES = { photo: 'Photo', watercolour: 'Watercolour', clay: 'Clay', render: '3D', blueprint: 'Blueprint', anime: 'Anime' };
/** Paints to start a map with: what each is, unless it is named otherwise. */
export const PAINTS = { sky: '#8ec5f2', water: '#2f6fb5', grass: '#79b04f', trees: '#2f6b35', sand: '#e2cb8c', rock: '#8d8d92', road: '#4b4b52', houses: '#b4553b' };
const QUICK = ['depth', 'normals'];

export function createDrawn(kit) {
  const { state, el, making, three, note, T, layerById, choose, makeCanvas, addPaintLayer, setTool, setColour, button } = kit;

  /* ---------- sketch to render ---------- */

  const sketch = {
    icon: 'pencil', name: 'Sketch', title: 'Sketch to picture', go: 'Finish it', ask: ['What it shows', 'A wooden cabin by a lake, in autumn'],
    blurb: 'A rough drawing is made into a finished picture: the layer you choose, or all that is seen.',
    start: { style: 'photo', follow: 80 },
    card: () => [
      kit.pick('style', STYLES),
      kit.slide('Follow it', 'follow'),
      kit.acts(button('New drawing layer', () => {
        addPaintLayer();
        setTool('brush');
      }, { name: 'brush' })),
    ],
    price: () => kit.count * kit.price().edit,
    why: () => (kit.subject() ? null : 'Draw something first.'),
    async run() {
      const of = kit.subject();
      const { style, follow } = kit.settings('sketch');
      const got = await kit.ask('sketch', { layer: of.layer, pictures: { '': of.canvas }, opts: { style, follow }, label: 'Finishing the sketch…' });
      if (got) kit.offer('Finished sketch', of, got, { name: STYLES[style] });
    },
  };

  /* ---------- a painted map ---------- */

  const SMALL = 160;
  /** The colours of what it is made of, the largest first, each with its name. */
  function colours(of = kit.subject()) {
    if (!of) return [];
    const k = Math.min(1, SMALL / Math.max(of.canvas.width, of.canvas.height));
    const { names } = kit.settings('map');
    // Its pixels as they are, not the colours between two.
    const small = makeCanvas(of.canvas.width * k, of.canvas.height * k);
    const ctx = small.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(of.canvas, 0, 0, small.width, small.height);
    return coloursIn(kit.pixels(small))
      .map((c) => ({ ...c, name: names[c.hex] ?? Object.keys(PAINTS).find((p) => PAINTS[p] === c.hex) ?? guessName(c) }));
  }
  function paintWith(hex) {
    setColour(hex);
    if (!['brush', 'fill', 'shapes'].includes(state.tool)) setTool('brush');
    if (state.tool === 'shapes' || layerById(state.chosen)?.kind === 'paint') return;
    const there = [...state.layers].reverse().find((l) => l.kind === 'paint' && T.isShown(state.layers, l));
    if (there) choose(there.id);
    else addPaintLayer();
  }

  const map = {
    icon: 'map', name: 'Map to 3D', title: 'Painted map to 3D', go: 'Make the place', ask: ['What it shows', 'A mountain valley in the morning'],
    blurb: 'Paint a scene in flat colours and say what each is. It is made into a real place, which can then be opened in 3D.',
    start: { names: {} },
    card() {
      const paints = el('div', { className: 'make-paints' }, Object.entries(PAINTS).map(([name, hex]) => {
        const b = el('button', { type: 'button', title: `Paint ${name}` }, [el('i', { style: `background:${hex}` }), name]);
        b.addEventListener('click', () => paintWith(hex));
        return b;
      }));
      const found = colours();
      const rows = found.map((c) => kit.named(el('i', { style: `background:${c.hex}` }), kit.typed(c.name, (v) => {
        kit.set('map', { names: { ...kit.settings('map').names, [c.hex]: v } });
      }, { placeholder: 'What it is', aria: `What ${c.hex} is` }), `${Math.max(1, Math.round(c.share * 100))}%`));
      return [paints, ...(rows.length ? [el('div', { className: 'make-list' }, rows)] : [])];
    },
    price: () => kit.count * kit.price().edit,
    why: () => (kit.subject() ? null : 'Paint something first.'),
    async run() {
      const of = kit.subject();
      const list = colours(of).filter((c) => c.name.trim()).map(({ hex, name }) => ({ hex, name }));
      if (!list.length) return note('Say what one of the colours is.');
      const got = await kit.ask('map', { layer: of.layer, pictures: { '': of.canvas }, opts: { colours: list }, label: 'Making the place…' });
      if (!got) return undefined;
      kit.offer('Painted map', of, got, {
        keeps: (put) => [{
          label: `Keep, and open in 3D · about ${kit.money(2 * kit.price('maps').map)}`, title: 'Its depth and shape are drawn, then it opens in 3D',
          async act(i) {
            const l = put(i);
            const ended = await making.run({ kind: 'maps', layer: l.id, maps: QUICK, size: '1K', ...making.fromFor('maps') }, 'Making its depth and shape…');
            if (ended?.state === 'done' && T.hasPixels(layerById(l.id) ?? {})) await three.open();
          },
        }],
      });
      return undefined;
    },
  };

  return { features: { map, sketch } };
}
