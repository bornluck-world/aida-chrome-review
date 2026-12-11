import { clearShare } from './asking.js';
import { band, outlineOf, pathOf, simpler, solidIn } from './edges.js';
import { inkOf } from './svgin.js';

/**
 * Stickers (D628): a thing on the board given a white edge, at no cost, or
 * one drawn from words on a clear ground; saved as a PNG, an SVG with its
 * outline, or all of them on a sheet.
 */

const SHEET_MOST = 24;
const CELL = 512;

export function createSticker(kit) {
  const { state, el, G, T, note, shown, makeCanvas, download, downloadBlob, safeName, addLayers, button } = kit;

  /**
   * A picture as a sticker: cut to what is in it, with its edge and shadow.
   * `{ canvas, x, y, plain, pad }`, `x` and `y` where its corner is in the
   * picture's own pixels; `plain` without the edge. Null for nothing.
   */
  function made(source, { edge, colour, shadow }) {
    const ink = inkOf(source);
    if (!ink) return null;
    // The edge is as wide however large the picture is.
    const wide = Math.round((edge / 1000) * Math.max(ink.w, ink.h));
    const drop = shadow ? Math.max(3, Math.round(Math.max(ink.w, ink.h) * 0.018)) : 0;
    const pad = wide + drop * 2 + 2;
    const plain = makeCanvas(ink.w + pad * 2, ink.h + pad * 2);
    plain.getContext('2d').drawImage(source, pad - ink.x, pad - ink.y);
    const { width: w, height: h } = plain;
    const alpha = band(solidIn(kit.pixels(plain)), w, h, wide);
    const data = new Uint8ClampedArray(w * h * 4);
    const rgb = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    for (let i = 0; i < alpha.length; i += 1) data.set([...rgb, wide ? alpha[i] : 0], i * 4);
    const canvas = kit.canvasOf({ data, width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(plain, 0, 0);
    if (drop) {
      const under = makeCanvas(w, h);
      const to = under.getContext('2d');
      to.shadowColor = 'rgba(0, 0, 0, 0.38)';
      to.shadowBlur = drop * 1.5;
      to.shadowOffsetY = drop * 0.6;
      to.drawImage(canvas, 0, 0);
      return { canvas: under, x: ink.x - pad, y: ink.y - pad, plain, alpha, wide };
    }
    return { canvas, x: ink.x - pad, y: ink.y - pad, plain, alpha, wide };
  }
  const look = () => kit.settings('sticker');
  const from = () => kit.subject(kit.chosen() ?? undefined, { alone: true });
  const source = () => (kit.chosen() ? from() : null);

  /** It as an SVG: its outline, for a cutter, under the picture. */
  function svgOf({ plain, alpha, wide }, colour) {
    const { width: w, height: h } = plain;
    const lines = outlineOf(alpha.map((v) => (v > 127 ? 1 : 0)), w, h).map((l) => simpler(l));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">`
      + `<path id="cut" fill="${wide ? colour : 'none'}" fill-rule="evenodd" d="${pathOf(lines)}"/><image width="${w}" height="${h}" href="${plain.toDataURL('image/png')}"/></svg>`;
  }

  /** Everything cut out that is seen on the board, on one sheet. */
  async function sheet() {
    const things = state.layers.filter((l) => (l.kind === 'vector' || l.kind === 'text' || (l.kind === 'image' && clearShare(kit.pixels(kit.sized(l.canvas, 200, 200))) > 0.03)) && T.isShown(state.layers, l)).slice(0, SHEET_MOST);
    const list = things.map((l) => made(kit.subject(l, { alone: true }).canvas, look())).filter(Boolean);
    if (!list.length) return note('Nothing cut out is on the board: split a picture first, or draw a sticker.', 5000);
    const across = Math.ceil(Math.sqrt(list.length));
    const c = makeCanvas(across * CELL, Math.ceil(list.length / across) * CELL);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    list.forEach(({ canvas }, i) => {
      const k = (CELL * 0.9) / Math.max(canvas.width, canvas.height);
      const [w, h] = [canvas.width * k, canvas.height * k];
      ctx.drawImage(canvas, (i % across) * CELL + (CELL - w) / 2, Math.floor(i / across) * CELL + (CELL - h) / 2, w, h);
    });
    await download(c, `${safeName(state.title)} stickers.png`);
    return note(`A sheet of ${list.length} is saved.`);
  }

  async function cut() {
    const of = source();
    const it = of && made(of.canvas, look());
    if (!it) return note('There is nothing in that layer.');
    const [x, y] = G.apply(G.matrixOf(of.at), [it.x, it.y]);
    kit.keep(it.canvas, { ...of, at: { ...of.at, x, y, w: it.canvas.width, h: it.canvas.height } }, `${of.name} sticker`);
    return undefined;
  }

  async function draw() {
    const got = await kit.ask('sticker', { opts: {}, ratio: '1:1', label: 'Drawing the sticker…' });
    if (!got) return;
    const name = (kit.words.sticker ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) || 'Sticker';
    const list = got.made.map(({ canvas }) => made(canvas, look())?.canvas ?? canvas);
    const k = Math.min(1, (0.6 * Math.min(state.width, state.height)) / Math.max(...list.map((c) => Math.max(c.width, c.height))));
    const place = (c, i, n) => ({ x: (state.width - c.width * k) / 2 + (i - (n - 1) / 2) * 40, y: (state.height - c.height * k) / 2 + (i - (n - 1) / 2) * 40, scale: k, rotation: 0, w: c.width, h: c.height });
    const put = (c, i, n) => kit.layerAt(c, place(c, i, n), name);
    shown.show({
      title: 'Sticker', said: got.said, plain: true, at: place(list[0], 0, 1), pictures: list.map((canvas) => ({ canvas })),
      keeps: [...(list.length > 1 ? [{ label: `Keep all ${list.length}`, act: () => addLayers(list.map((c, i) => put(c, i, list.length)), 'Stickers') }] : []),
        { label: 'Keep', main: true, act: (i) => addLayers([put(list[i], 0, 1)], 'Sticker') }],
    });
  }

  const COLOURS = { '#ffffff': 'White', '#16161b': 'Black', none: 'None' };
  const isCut = () => look().from === 'cut';
  const sticker = {
    icon: 'sticker', name: 'Stickers', title: 'Stickers',
    blurb: 'A thing cut out on the board with an edge round it, or one drawn from your words.',
    start: { from: 'cut', edge: 30, colour: '#ffffff', shadow: true },
    get ask() { return isCut() ? false : ['What it shows', 'A sleepy fox in a scarf']; },
    get one() { return isCut(); },
    go: () => (isCut() ? 'Put on the board' : 'Draw it'),
    card() {
      const s = look();
      const of = isCut() ? source() : null;
      const it = of ? made(of.canvas, s) : null;
      const set = (props) => {
        kit.set('sticker', props);
        kit.render();
      };
      const edge = s.edge ? s.colour : 'none';
      const parts = [
        kit.pills({ cut: 'From the board', draw: 'Draw a new one' }, s.from, (v) => set({ from: v })),
        kit.line('Edge', kit.pills(COLOURS, edge, (v) => set(v === 'none' ? { edge: 0 } : { colour: v, edge: s.edge || 30 }))),
      ];
      if (s.edge) parts.push(kit.slide('Width', 'edge', { min: 5, max: 90, say: String, after: () => preview() }));
      parts.push(kit.line('Shadow', kit.pills({ yes: 'Soft', no: 'None' }, s.shadow ? 'yes' : 'no', (v) => set({ shadow: v === 'yes' }))));
      if (!isCut()) return parts;
      const view = el('div', { className: 'make-view' });
      const preview = () => {
        const now = source();
        const next = now && made(now.canvas, look());
        view.replaceChildren(...(next ? [next.canvas] : []));
      };
      if (it) {
        view.append(it.canvas);
        const name = `${safeName(of.name)} sticker`;
        parts.push(view, kit.acts(
          button('PNG', () => download(made(of.canvas, look()).canvas, `${name}.png`), { name: 'save' }),
          button('SVG', () => downloadBlob(new Blob([svgOf(made(of.canvas, look()), look().colour)], { type: 'image/svg+xml' }), `${name}.svg`), { name: 'save', title: 'With its outline, for a cutting machine' }),
          button('Sheet', sheet, { name: 'save', title: 'Everything cut out that is on the board, on one PNG' }),
        ));
        if (of.layer.kind === 'image' && clearShare(kit.pixels(kit.sized(of.canvas, 200, 200))) < 0.03) parts.push(kit.hint('This is a whole picture. To cut a thing out of it, choose it and press Split.'));
      } else parts.push(kit.hint('Choose a thing on the board: something cut out, a text or a drawing.'));
      return parts;
    },
    price: () => (isCut() ? 0 : kit.count * kit.price().edit),
    why: () => (isCut() ? (source() ? null : 'Choose a thing on the board.') : (kit.words.sticker ?? '').trim() ? null : 'Say what it shows.'),
    run: () => (isCut() ? cut() : draw()),
  };

  return { features: { sticker } };
}
