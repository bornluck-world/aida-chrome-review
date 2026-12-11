/**
 * Pictures dragged and dropped (D630), between the board, Made, Layers and
 * the chat, and in from the computer.
 *
 *   Made → the board: a layer, where it is dropped.
 *   A layer (a Layers row's picture, or one moved on the board) → Chat:
 *     attached to the message being written.
 *   Made → Chat: attached too.
 *   A picture in the chat → the board: a layer, where it is dropped.
 *   A file → the board: a layer, where it is dropped.
 *   A layer or a Made picture → another app: as a PNG (by mouse).
 *
 * By mouse the browser's own drag and drop does it, which is what lets a
 * picture leave for another app. By finger a drag of its own, with the
 * picture under the finger: a Made picture is pulled up out of its strip (a
 * sideways stroke still scrolls it), a Layers row's picture any way. The
 * Chat tab, held over for a moment, opens, so a layer can go from Layers to
 * the chat. Where it may go lights up as it passes.
 *
 * The chat is a frame: while something is dragged it takes no pointer, so
 * the drop is seen here, over it, and sent in as "attach" (`aida-attach`).
 */

/** Ours, between the board's own parts: `{ kind: 'layer', id }` or `{ kind: 'made', n }`. */
const OURS = 'application/x-aida-board';
/** A picture dragged out of the chat (sidepanel/panel.js). */
const CHAT = 'application/x-aida-picture';
const SPRING_MS = 450;
/** Where each kind may go: the board, the chat, or the Chat tab (held over, it opens). */
export const ACCEPTS = { layer: ['chat', 'tab'], made: ['board', 'chat', 'tab'], picture: ['board'], file: ['board', 'chat', 'tab'] };
/** A finger moved this far has started a drag. */
const START_PX = 10;

export function createDrops(board) {
  const { $, el, state, note, stage, layerById, flatten, toChat, setTab, showSide, safeName, placeFile, placeMade, trayFile } = board;
  const app = $('app');
  const chatPane = document.querySelector('.pane-chat');
  const chatTab = document.querySelector('.tab[data-tab="conversation"]');
  let lit = null;
  let spring = 0;
  let springOn = null;

  const sideShown = () => !app.classList.contains('side-hidden') && getComputedStyle($('side')).display !== 'none';
  /** What is at a point of the window: the board, the chat, the Chat tab, or nothing. */
  function targetAt(x, y) {
    const at = document.elementFromPoint(x, y);
    if (!at) return null;
    if (sideShown() && $('side').contains(at)) {
      if (chatTab.contains(at)) return 'tab';
      if (chatPane.classList.contains('active') && chatPane.contains(at)) return 'chat';
      return null;
    }
    if (stage.contains(at) && !at.closest('.stage-bar, .crumbs') && !app.classList.contains('three')) return 'board';
    return null;
  }
  const allowed = (kind, target) => Boolean(target) && (ACCEPTS[kind] ?? []).includes(target);

  /** Light up where it would go; held over the Chat tab, the chat opens. */
  function hover(x, y, kind) {
    const t = targetAt(x, y);
    const on = allowed(kind, t) ? t : null;
    const node = on === 'board' ? stage : on === 'chat' ? chatPane : on === 'tab' ? chatTab : null;
    if (lit !== node) {
      lit?.classList.remove('drop-on');
      node?.classList.add('drop-on');
      lit = node;
    }
    if (on === 'tab') {
      if (springOn !== chatTab) {
        clearTimeout(spring);
        springOn = chatTab;
        spring = setTimeout(() => { setTab('conversation'); showSide(); }, SPRING_MS);
      }
    } else if (springOn) {
      clearTimeout(spring);
      springOn = null;
    }
    return on;
  }
  function clear() {
    lit?.classList.remove('drop-on');
    lit = null;
    clearTimeout(spring);
    springOn = null;
    app.classList.remove('dragging');
  }

  /** A point of the window as a point on the board. */
  function boardAt(x, y) {
    const r = stage.getBoundingClientRect();
    return board.toBoard([x - r.left, y - r.top]);
  }

  async function asFile(canvas, name) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The picture could not be made: it may be larger than this device can hold.');
    return new File([blob], `${safeName(name)}.png`, { type: 'image/png' });
  }
  function attach(file) {
    toChat({ type: 'aida-attach', file });
    setTab('conversation');
    showSide();
  }
  /** A layer, as it is seen, attached to the message being written. */
  async function attachLayer(layer) {
    try {
      attach(await asFile(flatten([layer]), `${state.title || 'Board'} #${layer.id} ${layer.name || ''}`.trim()));
    } catch (err) {
      note(`Not attached: ${err.message}`, 6000);
    }
  }

  /** What was dropped, where. */
  async function dropped(payload, x, y) {
    const target = targetAt(x, y);
    clear();
    if (!allowed(payload.kind, target)) return false;
    try {
      if (payload.kind === 'layer') {
        const layer = layerById(payload.id);
        if (layer) await attachLayer(layer);
      } else if (payload.kind === 'made') {
        const p = (state.tray ?? []).find((t) => t.n === payload.n);
        if (!p) return false;
        if (target === 'board') await placeMade(p, boardAt(x, y));
        else attach(await trayFile(p));
      } else if (payload.kind === 'file' || payload.kind === 'picture') {
        if (target === 'board') await placeFile(payload.file, boardAt(x, y));
        else attach(payload.file);
      }
    } catch (err) {
      note(`Not dropped: ${err.message}`, 6000);
    }
    return true;
  }

  /* ---------- by mouse: the browser's own ---------- */

  /** A source the browser drags: what it carries, and the file it is in another app. */
  function nativeSource(node, payload, outside) {
    node.addEventListener('pointerdown', (e) => { node.draggable = e.pointerType === 'mouse'; });
    node.addEventListener('dragstart', (e) => {
      const p = payload();
      if (!p) return e.preventDefault();
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData(OURS, JSON.stringify(p));
      // Out of the page: a PNG for another app or the desktop.
      try {
        const out = outside?.();
        if (out) e.dataTransfer.setData('DownloadURL', `image/png:${out.name}:${out.url}`);
      } catch { /* too large to carry out */ }
      app.classList.add('dragging');
    });
    node.addEventListener('dragend', clear);
  }

  const kindOf = (dt) => {
    const types = [...(dt?.types ?? [])];
    if (types.includes(OURS)) return 'ours';
    if (types.includes(CHAT)) return 'picture';
    if (types.includes('Files')) return 'file';
    return null;
  };
  /** The kind an `ours` drag carries cannot be read until the drop, so it is guessed from where it started. */
  let carrying = null;
  // After the source's own handler, which set it.
  document.addEventListener('dragstart', (e) => {
    try { carrying = JSON.parse(e.dataTransfer.getData(OURS) || 'null')?.kind ?? null; } catch { carrying = null; }
  });
  document.addEventListener('dragend', () => { carrying = null; clear(); }, true);
  let away = 0;
  document.addEventListener('dragover', (e) => {
    const k = kindOf(e.dataTransfer);
    if (!k) return;
    app.classList.add('dragging');
    clearTimeout(away);
    away = setTimeout(clear, 400);
    const on = hover(e.clientX, e.clientY, k === 'ours' ? carrying ?? 'made' : k);
    if (on) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  document.addEventListener('drop', async (e) => {
    const k = kindOf(e.dataTransfer);
    if (!k) return;
    e.preventDefault();
    const { clientX: x, clientY: y } = e;
    if (k === 'ours') {
      let p = null;
      try { p = JSON.parse(e.dataTransfer.getData(OURS)); } catch { /* not ours after all */ }
      if (p) await dropped(p, x, y);
      return;
    }
    if (k === 'picture') {
      // From the chat: its picture, read from the address the chat gave it.
      try {
        const { url, name } = JSON.parse(e.dataTransfer.getData(CHAT));
        const u = new URL(url, location.href);
        if (u.origin !== location.origin && u.protocol !== 'blob:') throw new Error('it is not one of the chat’s own');
        const blob = await (await fetch(u)).blob();
        await dropped({ kind: 'picture', file: new File([blob], name || 'Picture.png', { type: blob.type || 'image/png' }) }, x, y);
      } catch (err) {
        clear();
        note(`Not dropped: ${err.message}`, 6000);
      }
      return;
    }
    const files = [...(e.dataTransfer.files ?? [])].filter((f) => f.type.startsWith('image/') || /\.svg$/i.test(f.name));
    if (!files.length) {
      clear();
      note('Only pictures can be dropped here.', 5000);
      return;
    }
    for (const file of files.slice(0, 8)) await dropped({ kind: 'file', file }, x, y);
  });

  /* ---------- by finger: a drag of its own ---------- */

  /**
   * A source a finger drags. `up`: only a stroke that goes up starts one (a
   * Made picture, whose strip scrolls sideways); else any way.
   */
  function fingerSource(node, payload, picture, { up = false } = {}) {
    let from = null;
    let ghost = null;
    let carried = null;
    // The tap a drag ends with is not a tap.
    let dragged = 0;
    node.addEventListener('click', (c) => {
      if (performance.now() - dragged > 500) return;
      c.stopPropagation();
      c.preventDefault();
    }, { capture: true });
    node.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      from = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    node.addEventListener('pointermove', (e) => {
      if (!from || e.pointerId !== from.id) return;
      if (!ghost) {
        const dx = e.clientX - from.x;
        const dy = e.clientY - from.y;
        if (Math.hypot(dx, dy) < START_PX) return;
        if (up && !(dy < 0 && Math.abs(dy) > Math.abs(dx))) { from = null; return; }
        carried = payload();
        if (!carried) { from = null; return; }
        try { node.setPointerCapture(e.pointerId); } catch { /* gone */ }
        ghost = el('div', { className: 'drag-ghost' });
        const pic = picture?.();
        if (pic) ghost.style.backgroundImage = `url("${pic}")`;
        document.body.append(ghost);
        app.classList.add('dragging');
      }
      e.preventDefault();
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
      hover(e.clientX, e.clientY, carried.kind);
    });
    const end = async (e, cancelled) => {
      if (!from || e.pointerId !== from.id) return;
      from = null;
      if (!ghost) return;
      ghost.remove();
      ghost = null;
      dragged = performance.now();
      if (cancelled) return clear();
      return dropped(carried, e.clientX, e.clientY);
    };
    node.addEventListener('pointerup', (e) => end(e, false));
    node.addEventListener('pointercancel', (e) => end(e, true));
  }

  /* ---------- the sources ---------- */

  /** A Made picture: to the board, to the chat, out as a file. */
  function madeSource(card, p) {
    nativeSource(card, () => ({ kind: 'made', n: p.n }), () => (p.svg ? null : { name: `${safeName(p.section ?? 'Picture')} ${p.n}.png`, url: new URL(`/boards/${encodeURIComponent(state.id)}/tray/${encodeURIComponent(p.n)}/picture`, location.origin).href }));
    fingerSource(card, () => ({ kind: 'made', n: p.n }), () => card.dataset.thumb ?? null, { up: true });
  }
  /** A Layers row's picture: to the chat, out as a file. */
  function layerSource(thumb, layer) {
    const out = () => {
      const c = flatten([layer]);
      return { name: `${safeName(`${state.title || 'Board'} #${layer.id} ${layer.name || ''}`.trim())}.png`, url: c.toDataURL('image/png') };
    };
    nativeSource(thumb, () => ({ kind: 'layer', id: layer.id }), out);
    fingerSource(thumb, () => ({ kind: 'layer', id: layer.id }), () => thumb.toDataURL?.('image/png') ?? null);
  }

  /** A layer being moved on the board, over the chat: where it would go. */
  function moving(x, y) {
    return hover(x, y, 'layer');
  }
  /** It was let go: over the chat, attached, and its move undone by the caller. */
  function movedTo(x, y, layer) {
    const t = targetAt(x, y);
    clear();
    if (!allowed('layer', t)) return false;
    attachLayer(layer);
    return true;
  }

  return { madeSource, layerSource, moving, movedTo, clear, targetAt, attachLayer };
}
