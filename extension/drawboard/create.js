import { clearShare } from './asking.js';
import { icon } from './look.js';
import { drawerKey, money } from './making.js';
import { createDrawn } from './makes-draw.js';
import { createLight } from './makes-light.js';
import { createResize } from './makes-resize.js';
import { createSticker } from './makes-sticker.js';
import { createWords } from './makes-words.js';
import { createWrap } from './makes-wrap.js';
import { changedIn } from './mend.js';

/**
 * Create (D628): eleven things made of what is on the board, each a button
 * with its own settings under it. Nothing is sent but by the black button,
 * which says its price; what comes back is shown over the picture (shown.js)
 * and is on the board only when it is kept.
 *
 * What is here is the tab and what the eleven share (`kit`); each of them is
 * in a `makes-….js`, which answers `{ key: feature }`:
 *   icon, name, title, blurb; start: its settings as they first are;
 *   card(): the parts of its card; said(): what the card says at its right;
 *   ask: [label, placeholder], or false for no words; go: the button's words;
 *   price(): about what it costs, 0 for free; why(): why it cannot be, or null;
 *   one: no choice of how many; run(): does it;
 *   views: where it is offered, ['flat'] unless it says (D630): Create
 *   shows what fits the view, Flat or 3D.
 */

/** The longest side a picture is sent at; the agent makes it smaller still. */
const SENT = 3072;
/** A picture drawn again that differs in more of it than this is kept whole. */
const PATCH_MOST = 0.45;

export function createCreate(board) {
  const { state, el, $, G, api, note, making, shown, saved, makeCanvas, newLayer, layerById, isLayer, isMask, isGroup, cornersOf, flatten, drawLayers, shownLayers, setEach, asOne, addLayers, setTool, slider, button } = board;
  const body = $('createBody');
  const foot = $('createFoot');
  const pane = body.closest('.pane');
  let now = saved.get('make', 'expand');
  /** The card last open in each view (D630), so switching back finds it. */
  const last = { flat: now, '3d': saved.get('make.3d', 'light') };
  const view = () => (board.three.on ? '3d' : 'flat');
  let drawnIn = 'flat';
  let size = '1K';
  let count = 1;
  let busy = null;
  /** What has been typed for each. */
  const words = {};
  const kept = saved.get('makes', {});
  /** A thing's settings, as they were last left on this device. */
  function settings(key) {
    kept[key] = { ...ALL[key].start, ...kept[key] };
    return kept[key];
  }
  function set(key, props) {
    Object.assign(settings(key), props);
    saved.set('makes', kept);
  }

  /* ---------- pictures ---------- */

  const asPng = (canvas) => new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  const pixels = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  function sized(source, w, h) {
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, c.width, c.height);
    return c;
  }
  function canvasOf({ data, width, height }) {
    const c = makeCanvas(width, height);
    c.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return c;
  }
  /** The board's own place, as a layer's. */
  const whole = () => ({ x: 0, y: 0, scale: 1, rotation: 0, w: state.width, h: state.height });

  /** The layer chosen, if there is something to see of it. */
  function chosen() {
    const l = layerById(state.chosen);
    return l && isLayer(l) && !isMask(l) && cornersOf(l) ? l : null;
  }
  /**
   * The pictures that lie exactly where one does, bottom first (a picture and
   * what was changed of it): they are one picture here. Null when it is alone.
   */
  function stackOf(l) {
    if (l.kind !== 'image') return null;
    const round = cornersOf(l);
    const same = state.layers.filter((x) => x.kind === 'image' && (x.parent ?? null) === (l.parent ?? null) && x.visible
      && cornersOf(x).every((p, i) => Math.hypot(p[0] - round[i][0], p[1] - round[i][1]) < 1));
    return same.length > 1 && same.includes(l) ? same : null;
  }
  /** What something is made of: a layer, or all that is seen. `{ layer, name, canvas, at }`; null for nothing. */
  function subject(l = chosen(), { alone = false } = {}) {
    if (!l) return shownLayers().length ? { layer: null, name: 'The board', canvas: flatten(shownLayers()), at: whole() } : null;
    const name = l.name || `#${l.id}`;
    const stack = alone ? null : stackOf(l);
    if (stack) {
      const [base] = stack;
      const c = makeCanvas(base.w, base.h);
      drawLayers(c.getContext('2d'), stack, G.invert(G.matrixOf(base)));
      return { layer: stack.at(-1), stack, name, canvas: c, at: { x: base.x, y: base.y, scale: base.scale, rotation: base.rotation, w: base.w, h: base.h } };
    }
    if (l.kind === 'image' || l.kind === 'paint') return { layer: l, name, canvas: l.canvas, opacity: l.opacity, at: { x: l.x, y: l.y, scale: l.scale, rotation: l.rotation, w: l.w, h: l.h } };
    const pts = cornersOf(l);
    const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
    const [x, y] = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys))];
    const [w, h] = [Math.max(1, Math.ceil(Math.max(...xs)) - x), Math.max(1, Math.ceil(Math.max(...ys)) - y)];
    const c = makeCanvas(w, h);
    drawLayers(c.getContext('2d'), [l], [1, 0, 0, 1, -x, -y]);
    return { layer: l, name, canvas: c, at: { x, y, scale: 1, rotation: 0, w, h } };
  }
  const subjectName = () => {
    const l = chosen();
    return l ? `${l.name || 'Layer'} · #${l.id}` : 'The board';
  };
  /** Layers in white on black, at the board's size: where a thing is. */
  function whiteOf(layers) {
    const c = flatten(layers);
    const ctx = c.getContext('2d');
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }

  /* ---------- asking ---------- */

  /** About what one costs, of the model it is asked of. */
  const price = (need = 'make') => making.priceOf(size, need);

  /** The pictures a request is made of, saved for it: `{ '': canvas, '-mask': canvas, '-guide': canvas }`. */
  async function send(layer, pictures) {
    for (const [end, canvas] of Object.entries(pictures)) {
      const k = Math.min(1, SENT / Math.max(canvas.width, canvas.height));
      await api.saveInput(state.id, `${layer?.id ?? 'board'}${end}`, await asPng(k < 1 ? sized(canvas, canvas.width * k, canvas.height * k) : canvas));
    }
  }
  /** One thing asked for, and what came of it as canvases; null when nothing did, which has been said. */
  async function ask(what, { layer = null, pictures = {}, opts = {}, n = count, label, prompt = words[now], ratio = null }) {
    const id = state.id;
    await send(layer, pictures);
    const ended = await making.run({ kind: 'make', what, layer: layer?.id ?? null, prompt: prompt?.trim() ?? '', opts, count: n, size, ratio, ...making.fromFor('make') }, label);
    if (!ended?.files.length || state.id !== id) return null;
    const made = await Promise.all(ended.files.map(async (f) => ({ label: f.label, canvas: await fileOf(ended.id, f.name) })));
    const seconds = Math.max(0, ...ended.steps.map((x) => x.seconds ?? 0));
    return { made, said: [seconds ? `${Math.round(seconds)} s` : null, ended.cost ? money(ended.cost) : null].filter(Boolean).join(' · ') };
  }
  async function fileOf(job, name) {
    const bitmap = await createImageBitmap(await api.jobFile(state.id, job, name));
    const c = sized(bitmap, bitmap.width, bitmap.height);
    bitmap.close?.();
    return c;
  }
  /** The words in a picture, read. Null when they could not be. */
  async function read(layer, canvas, label = 'Reading the words…') {
    await send(layer, { '': canvas });
    const ended = await making.run({ kind: 'read', layer: layer?.id ?? null, input: true, ...making.fromFor('read') }, label);
    return ended?.state === 'done' ? (ended.words ?? []) : null;
  }

  /* ---------- keeping ---------- */

  /** A made picture as a layer where `at` is. */
  function layerAt(canvas, at, name, fields = {}) {
    const l = newLayer('image', { name: name.slice(0, 200), x: at.x, y: at.y, scale: (at.scale * at.w) / canvas.width, rotation: at.rotation, w: canvas.width, h: canvas.height, ...fields });
    l.canvas = canvas;
    return l;
  }
  /** It on the board over what it was made from, which is hidden unless the new one is only a part of it. One step. */
  function keep(canvas, of, name, { patch = false, fields = {}, choose = null, hide: off = [] } = {}) {
    const l = layerAt(canvas, of.at, name, { opacity: of.opacity ?? 1, ...fields });
    const hide = patch ? off.filter((x) => layerById(x.id)) : of.layer ? (of.stack ?? [of.layer]) : shownLayers();
    asOne(name, () => {
      if (hide.length) setEach(hide.map((x) => [x, { visible: false }]), name);
      // Over the one it was made from, in its group too; over a group, or all of the board.
      addLayers([l], name, { choose: patch && choose ? choose : l.id, onBoard: !of.layer || isGroup(of.layer), beside: of.layer ? layerById(of.layer.id) ?? null : null });
    });
    note(hide.length ? `"${l.name}" is on the board. What it was made from is under it, hidden.` : `"${l.name}" is on the board, as a layer over it.`, 4000);
    return l;
  }
  /** Only what differs of a picture drawn again: `{ canvas, patch }`, the whole of it when most does. */
  function onlyChanged(before, made) {
    const k = Math.min(1, 480 / Math.max(made.width, made.height));
    const [w, h] = [Math.max(1, Math.round(made.width * k)), Math.max(1, Math.round(made.height * k))];
    const plain = (source) => {
      const c = makeCanvas(w, h);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, w, h);
      return pixels(c);
    };
    const diff = changedIn(plain(before), plain(made));
    if (!diff.share || diff.share > PATCH_MOST) return { canvas: made, patch: false };
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < diff.alpha.length; i += 1) data[i * 4 + 3] = diff.alpha[i];
    const c = sized(made, made.width, made.height);
    const to = c.getContext('2d');
    to.globalCompositeOperation = 'destination-in';
    to.imageSmoothingQuality = 'high';
    to.drawImage(canvasOf({ data, width: w, height: h }), 0, 0, c.width, c.height);
    return { canvas: c, patch: true };
  }
  /** Something with a clear ground that came back on a solid one: cut to its own shape again. */
  function ownShape(of, made) {
    const clear = (canvas) => clearShare(pixels(sized(canvas, Math.min(400, canvas.width), Math.min(400, canvas.height))));
    if (clear(of.canvas) < 0.03 || clear(made) > 0.005) return;
    const ctx = made.getContext('2d');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(of.canvas, 0, 0, made.width, made.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  /** Shown over what it was made from, to be kept: whole, or as only what changed. */
  function offer(title, of, got, { patch = false, recut = false, name = null, labels = false, keeps = [], said = '', choose = null, hide = [] } = {}) {
    if (recut) for (const m of got.made) ownShape(of, m.canvas);
    const nameOf = (i) => `${name ?? title}${labels ? ` · ${got.made[i].label}` : ''}`;
    const put = (i) => {
      const { canvas, patch: part } = patch ? onlyChanged(of.canvas, got.made[i].canvas) : { canvas: got.made[i].canvas, patch: false };
      return keep(canvas, of, nameOf(i), { patch: part, choose, hide });
    };
    shown.show({
      title, at: of.at, said: [got.said, said].filter(Boolean).join(' · '),
      pictures: got.made.map((m) => ({ canvas: m.canvas, said: m.said, label: labels ? m.label : undefined })),
      keeps: [...(typeof keeps === 'function' ? keeps(put) : keeps), { label: 'Keep', main: true, act: put }],
    });
  }

  /* ---------- the parts of a card ---------- */

  const line = (label, ...parts) => el('div', { className: 'make-line' }, [el('span', { textContent: label }), el('div', { className: 'make-rest' }, parts)]);
  /** Choices as pills: one of them; or, with `many`, a list of those taken. */
  function pills(list, value, onPick, { many = null } = {}) {
    const box = el('div', { className: 'make-pills' });
    for (const [key, label] of Object.entries(list)) {
      const b = el('button', { type: 'button', textContent: label, className: (many ? many.includes(key) : key === value) ? 'on' : '' });
      b.addEventListener('click', () => onPick(key));
      box.append(b);
    }
    return box;
  }
  /** Pills for a setting. */
  const pick = (key, list) => pills(list, settings(now)[key], (v) => {
    set(now, { [key]: v });
    render();
  });
  const slide = (label, key, { min = 0, max = 100, step = 1, say = (v) => `${v}%`, after = null } = {}) => slider(label, {
    min, max, step, value: settings(now)[key], say,
    onInput: (v) => {
      set(now, { [key]: v });
      after?.(v);
    },
  });
  const acts = (...parts) => el('div', { className: 'make-acts' }, parts);
  const hint = (textContent) => el('p', { className: 'note', textContent });
  /** A box to type in, kept as it is typed. */
  function typed(value, onType, { placeholder = '', rows = 0, max = 200, aria = '' } = {}) {
    const box = el(rows ? 'textarea' : 'input', { value, placeholder, maxLength: max, ...(rows ? { rows } : { type: 'text' }) });
    if (aria) box.ariaLabel = aria;
    box.addEventListener('input', () => {
      onType(box.value);
      renderGo();
    });
    return box;
  }

  /** A row of a list: what it is of, a box or words, and a little more at the right. */
  const named = (mark, middle, more = '') => el('div', { className: 'make-row' }, [mark, middle, typeof more === 'string' ? el('span', { className: 'mono', textContent: more }) : more]);

  /* ---------- the eleven ---------- */

  /** What the eleven are made with. */
  const kit = {
    ...board, words, price, settings, set, asPng, pixels, sized, canvasOf, whole, chosen, subject, whiteOf, ask, read, fileOf, layerAt, keep, offer, onlyChanged,
    line, pills, pick, slide, acts, hint, typed, named, money,
    render: () => render(),
    renderGo: () => renderGo(),
    open: (key) => open(key),
    go: () => run(),
    get now() { return now; },
    get count() { return count; },
    get active() { return active(); },
  };
  const resize = createResize(kit);
  const wrap = createWrap(kit);
  const lights = createLight(kit);
  const ALL = { ...createDrawn(kit).features, ...createSticker(kit).features, ...wrap.features, ...lights.features, ...createWords(kit).features, ...resize.features };
  /** Those offered in the view there is now (D630). */
  const inView = () => Object.fromEntries(Object.entries(ALL).filter(([, x]) => (x.views ?? ['flat']).includes(view())));
  let FEATURES = inView();

  /* ---------- the tab ---------- */

  const active = () => pane.classList.contains('active') && state.loaded;

  function render() {
    resize.ghost();
    wrap.soon();
    if (!active()) return;
    FEATURES = inView();
    // Back in a view, its own card again.
    if (drawnIn !== view()) {
      drawnIn = view();
      if (FEATURES[last[drawnIn]]) now = last[drawnIn];
    }
    if (!FEATURES[now]) now = Object.keys(FEATURES)[0];
    last[drawnIn] = now;
    const f = FEATURES[now];
    const top = body.scrollTop;
    const makes = el('div', { className: 'makes' }, Object.entries(FEATURES).map(([key, x]) => {
      const b = el('button', { type: 'button', className: `make${key === now ? ' on' : ''}`, title: x.title }, [icon(x.icon), el('span', { textContent: x.name })]);
      b.addEventListener('click', () => open(key));
      return b;
    }));
    const card = el('div', { className: 'make-card' }, [
      el('div', { className: 'make-top' }, [el('h2', { textContent: f.title }), el('span', { className: 'mono', textContent: f.said ? f.said() : subjectName() })]),
      hint(f.blurb), ...f.card(),
    ]);
    pane.dataset.view = view();
    body.replaceChildren(makes, card);
    body.scrollTop = top;
    renderFoot();
  }

  let box = null;
  function renderFoot() {
    const f = FEATURES[now];
    const go = el('div', { className: 'make-go' });
    if (!f.ask) box = null;
    else if (box?.dataset.of !== now) {
      box = el('textarea', { rows: 2, placeholder: f.ask[1], value: words[now] ?? '', maxLength: 4000 });
      box.dataset.of = now;
      box.addEventListener('input', () => {
        words[box.dataset.of] = box.value;
        renderGo();
      });
      foot.replaceChildren(el('label', { className: 'make-ask' }, [el('span', {}, [icon('spark'), f.ask[0]]), box]), go);
      return renderGo();
    }
    if (box) foot.lastElementChild.replaceWith(go);
    else foot.replaceChildren(go);
    return renderGo();
  }
  /** The black button with its price, how many, and how large. */
  function renderGo() {
    const f = FEATURES[now];
    const at = foot.querySelector('.make-go');
    if (!at) return;
    const can = making.able('make');
    const cost = f.price();
    const none = making.noneFor('make');
    const why = busy ? 'Being made…' : f.why?.() ?? (cost ? none : null);
    const label = busy === now ? 'Being made…' : `${typeof f.go === 'function' ? f.go() : f.go}${cost ? (none ? '' : ` · about ${money(cost)}`) : ' · free'}`;
    const go = button(label, run, { main: true, name: 'spark', disabled: Boolean(why), title: why ?? '' });
    const many = button(`×${count}`, () => {
      count = (count % 4) + 1;
      render();
    }, { title: 'How many to make' });
    const large = button(size, () => {
      size = size === '1K' ? '2K' : '1K';
      render();
    }, { title: 'How large: 2K costs more, and is better for small things' });
    // The same choice as the one in the head (D653).
    const which = can.length > 1 && cost ? el('select', { title: 'The model it is asked of' }, can.map((d) => el('option', { value: drawerKey(d), textContent: making.nameOf(d) }))) : null;
    if (which) {
      which.value = drawerKey(making.drawerFor('make'));
      which.addEventListener('change', () => making.choose(which.value));
    }
    // Its effort and quality (D656), the same as the ones in the head, which a phone does not show.
    const d = cost ? making.drawerFor('make') : null;
    const tune = d ? making.tuneParts(d, making.tuned(d), (k, v) => making.tune(d, k, v), { words: false }) : [];
    at.replaceChildren(go, ...(cost ? [...(f.one ? [] : [many]), large] : []), ...(which ? [which] : []), ...tune, ...(why && !busy ? [hint(why)] : []));
  }

  async function run() {
    if (busy) return;
    busy = now;
    renderGo();
    try {
      await ALL[busy].run();
    } catch (err) {
      note(`Not made: ${err.message}`, 7000);
    } finally {
      busy = null;
      renderGo();
      changed();
    }
  }

  /** One of the eleven, opened. */
  function open(key) {
    FEATURES = inView();
    if (!FEATURES[key]) return;
    now = key;
    last[view()] = key;
    saved.set(view() === '3d' ? 'make.3d' : 'make', key);
    if (state.tool !== 'object') setTool('object');
    render();
  }

  /** What is on the board, or chosen on it, is another. Not while something is being set. */
  let soon = 0;
  function changed() {
    wrap.soon();
    if (soon || !active()) return;
    soon = setTimeout(() => {
      soon = 0;
      if (body.querySelector(':active') || (body.contains(document.activeElement) && document.activeElement.matches('input[type="text"], input[type="number"], textarea, select'))) return;
      render();
    }, 80);
  }

  return { render, changed, open, finishLight: lights.finish, get busy() { return Boolean(busy); } };
}
