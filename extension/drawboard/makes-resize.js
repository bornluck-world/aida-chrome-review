import { emptyIn, fillOver } from './mend.js';

/**
 * Resize and fill the gaps (D628): the board made another shape, and Nano
 * Banana 3 asked for what would be in its empty parts. What comes back is
 * used there alone: the picture itself is never drawn again.
 */

const SHAPES = { as: 'As it is', '1:1': '1:1', '4:5': '4:5', '9:16': '9:16', '16:9': '16:9', '21:9': '21:9', free: 'Any' };

export function createResize(kit) {
  const { state, el, T, note, shown, makeCanvas, shownLayers, drawLayers, poseOf, setEach, asOne, addLayers, resizeBoard, fitTo, boardEl } = kit;

  /** The board to be: its size, and where what is there now lies in it. */
  function target() {
    const { shape, at, w, h } = kit.settings('expand');
    const [W0, H0] = [state.width, state.height];
    let [W, H] = [W0, H0];
    if (shape === 'free') [W, H] = [Math.max(W0, Math.round(w) || W0), Math.max(H0, Math.round(h) || H0)];
    else if (shape !== 'as') {
      const [a, b] = shape.split(':').map(Number);
      if (a / b > W0 / H0) W = Math.round((H0 * a) / b);
      else H = Math.round((W0 * b) / a);
    }
    const k = { start: 0, middle: 0.5, end: 1 }[at];
    return { W, H, x: Math.round((W - W0) * k), y: Math.round((H - H0) * k), grows: W !== W0 || H !== H0 };
  }

  /** Where the board would reach, drawn round it, and all of it brought into view. */
  const outline = el('div', { className: 'grow-box', hidden: true });
  boardEl.prepend(outline);
  let said = '';
  function ghost() {
    if (shown.on) return;
    const t = kit.active && kit.now === 'expand' ? target() : null;
    outline.hidden = !t?.grows;
    if (t?.grows) Object.assign(outline.style, { left: `${-t.x}px`, top: `${-t.y}px`, width: `${t.W}px`, height: `${t.H}px` });
    const key = t?.grows ? JSON.stringify(t) : '';
    if (key === said) return;
    said = key;
    if (key) fitTo(-t.x, -t.y, t.W, t.H);
    else fitTo(0, 0, state.width, state.height);
  }

  async function run() {
    const t = target();
    const base = makeCanvas(t.W, t.H);
    drawLayers(base.getContext('2d'), shownLayers(), [1, 0, 0, 1, t.x, t.y]);
    const before = kit.pixels(base);
    const { gap, n, share } = emptyIn(before);
    if (share > 0.97) return note('Put a picture on the board first.', 4000);
    if (n < 64) return note('Nothing is empty: choose another shape.', 4000);
    const mask = new Uint8ClampedArray(gap.length * 4).fill(255);
    for (let i = 0; i < gap.length; i += 1) if (!gap[i]) mask.fill(0, i * 4, i * 4 + 3);
    const got = await kit.ask('fill', { pictures: { '': base, '-mask': kit.canvasOf({ data: mask, width: t.W, height: t.H }) }, label: 'Filling the new part…' });
    if (!got) return undefined;
    const soft = Math.max(8, Math.round(Math.max(t.W, t.H) * 0.018));
    const fills = got.made.map(({ canvas }) => kit.canvasOf(fillOver(before, kit.pixels(kit.sized(canvas, t.W, t.H)), gap, { soft })));
    // Over the lowest layer alone, where that is what is at the seam: what is over it stays over.
    const lowest = shownLayers()[0];
    const under = makeCanvas(t.W, t.H);
    drawLayers(under.getContext('2d'), [lowest], [1, 0, 0, 1, t.x, t.y]);
    const low = emptyIn(kit.pixels(under)).n <= n * 1.01;
    const pictures = fills.map((f) => {
      const canvas = kit.sized(low ? under : base, t.W, t.H);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(f, 0, 0);
      if (low) drawLayers(ctx, shownLayers().slice(1), [1, 0, 0, 1, t.x, t.y]);
      return { canvas };
    });
    shown.show({
      title: 'Resize', said: got.said, pictures, at: { x: -t.x, y: -t.y, scale: 1, rotation: 0, w: t.W, h: t.H },
      keeps: [{
        label: 'Keep',
        main: true,
        act: (i) => {
          asOne('Resize', () => {
            if (t.x || t.y) setEach(T.childrenOf(state.layers).flatMap(poseOf).map(([l, at]) => [l, { x: at.x + t.x, y: at.y + t.y }]), 'Resize');
            resizeBoard(t.W, t.H);
            state.chosen = low && state.layers.includes(lowest) ? lowest.id : null;
            const l = kit.layerAt(fills[i], kit.whole(), 'Filled');
            addLayers([l], 'Resize', { choose: l.id, onBoard: true });
          });
          kit.set('expand', { shape: 'as' });
          said = '';
          fitTo(0, 0, state.width, state.height);
          kit.render();
          note('The new part is a layer of its own, "Filled". Your picture is as it was.', 4000);
        },
      }],
    });
    return undefined;
  }

  const expand = {
    icon: 'expand', name: 'Resize', title: 'Resize and fill', go: 'Fill the gaps', ask: ['What goes there', 'More of the same street…'],
    blurb: 'Choose a shape, or drag an edge of the board. Only the empty part is drawn; your picture is not touched.',
    start: { shape: '16:9', at: 'middle', w: 0, h: 0 },
    said() {
      const t = target();
      return `${state.width}×${state.height}${t.grows ? ` → ${t.W}×${t.H}` : ''}`;
    },
    card() {
      const s = kit.settings('expand');
      const t = target();
      const parts = [kit.pills(SHAPES, s.shape, (shape) => {
        kit.set('expand', { shape, ...(shape === 'free' ? { w: state.width, h: state.height } : {}) });
        kit.render();
      })];
      if (s.shape === 'free') {
        const box = (key, least, aria) => {
          const input = el('input', { type: 'number', min: least, value: Math.max(least, s[key] || least), inputMode: 'numeric', title: 'No smaller than the board is' });
          input.ariaLabel = aria;
          input.addEventListener('change', () => {
            kit.set('expand', { [key]: Number(input.value) });
            kit.render();
          });
          return input;
        };
        parts.push(kit.line('Size', box('w', state.width, 'Width'), '×', box('h', state.height, 'Height')));
      }
      if (t.grows) {
        const tall = t.W === state.width;
        parts.push(kit.line('Picture at', kit.pills({ start: tall ? 'Top' : 'Left', middle: 'Middle', end: tall ? 'Bottom' : 'Right' }, s.at, (at) => {
          kit.set('expand', { at });
          kit.render();
        })));
      }
      return parts;
    },
    price: () => kit.count * kit.price().edit,
    why: () => (shownLayers().length ? null : 'Put a picture on the board first.'),
    run,
  };

  return { features: { expand }, ghost };
}
