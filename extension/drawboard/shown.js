import { icon } from './look.js';

/**
 * Something made, shown over what it was made from (D628), before it is on
 * the board: a line to drag shows it before and after; Keep, Save or Discard
 * under the canvas. It is in Made whichever.
 */

export function createShown({ el, G, boardEl, renderOptions, button, barMain, slider, download, note, flat }) {
  let now = null;

  /**
   * `at`: where it lies on the board, as a layer's place and size. `pictures`:
   * `[{ canvas, label }]`, the first shown. `keeps`: `[{ label, act(i), main,
   * title }]`. `plain`: there is no before to show. `said`: more to say of it.
   */
  function show({ title, pictures, at, keeps, plain = false, said = '' }) {
    close();
    // It is shown on the flat board.
    flat();
    const box = el('div', { className: 'shown' });
    Object.assign(box.style, { width: `${at.w}px`, height: `${at.h}px`, transform: G.cssMatrix(G.matrixOf(at)) });
    const line = el('div', { className: 'shown-line stage-bar' }, plain ? [] : [icon('grip')]);
    const after = el('div', { className: 'shown-after' });
    box.append(after, ...(plain ? [] : [line]));
    now = { title, pictures, keeps, plain, said, box, after, line, i: 0, wipe: plain ? 0 : 50 };
    line.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      line.setPointerCapture(e.pointerId);
      const from = now.wipe;
      const move = (ev) => {
        // Along the picture's own width, however it is turned.
        const rad = ((at.rotation ?? 0) * Math.PI) / 180;
        const zoom = Number(boardEl.style.getPropertyValue('--zoom')) || 1;
        const by = ((ev.clientX - e.clientX) * Math.cos(rad) + (ev.clientY - e.clientY) * Math.sin(rad)) / (at.w * (at.scale ?? 1) * zoom);
        wipe(Math.min(100, Math.max(0, from + by * 100)));
      };
      line.addEventListener('pointermove', move);
      line.addEventListener('lostpointercapture', () => {
        line.removeEventListener('pointermove', move);
        renderOptions();
      }, { once: true });
    });
    boardEl.append(box);
    boardEl.parentElement.classList.add('showing');
    pick(0);
    wipe(now.wipe);
    renderOptions();
  }

  function pick(i) {
    now.i = i;
    now.after.replaceChildren(now.pictures[i].canvas);
  }
  function wipe(v) {
    if (!now) return;
    now.wipe = v;
    now.after.style.clipPath = `inset(0 0 0 ${v}%)`;
    now.line.style.left = `${v}%`;
  }
  function close() {
    if (!now) return;
    now.box.remove();
    boardEl.parentElement.classList.remove('showing');
    now = null;
    renderOptions();
  }

  /** The bar under the canvas, while it is shown. */
  function bar() {
    const it = now;
    const parts = [];
    if (it.pictures.length > 1) {
      const box = el('span', { className: 'seg' });
      it.pictures.forEach((p, i) => {
        const b = el('button', { type: 'button', textContent: p.label ?? String(i + 1), className: i === it.i ? 'on' : '' });
        b.addEventListener('click', () => {
          pick(i);
          renderOptions();
        });
        box.append(b);
      });
      parts.push(box);
    }
    const p = it.pictures[it.i];
    const before = it.plain ? [] : [slider('Before / after', { min: 0, max: 100, value: Math.round(it.wipe), onInput: wipe, say: (v) => `${v}%` })];
    parts.push(barMain([it.title, p.said, it.said].filter(Boolean).join(' · '), before));
    parts.push(button('Discard', () => {
      close();
      note('Not kept. It is in Made.');
    }, { cls: 'stay' }));
    parts.push(button('Save', () => download(p.canvas, `${it.title}.png`), { name: 'save', title: 'Save this picture on this device' }));
    for (const k of it.keeps) {
      parts.push(button(k.label, async () => {
        const i = now?.i ?? 0;
        close();
        await k.act(i);
      }, { main: k.main, name: k.main ? 'check' : null, title: k.title ?? '', cls: 'stay' }));
    }
    return parts;
  }

  return { show, close, bar, get on() { return Boolean(now); } };
}
