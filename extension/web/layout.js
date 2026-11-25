/**
 * The web panel's width (D474): a centered column, 720px unless this browser
 * says otherwise, changed from Settings in the top bar or by dragging either
 * side. **Web only:** the shim mounts it, and the extension never loads this
 * file, so the Chrome side panel keeps whatever width Chrome gives it.
 *
 * Kept in this browser's `localStorage`, apart from the panel's own settings:
 * each device keeps its own width, and one that cannot be read is 720.
 */

export const DEFAULT_WIDTH = 720;
/** The panel's own minimum (`body.panel { min-width: 360px }`). */
export const MIN_WIDTH = 360;
/** What an arrow key moves a side by. */
export const STEP = 20;
/** A width saved past this is not one anybody dragged to. */
const MAX_SAVED = 10_000;
export const WIDTH_KEY = 'aida-web:width';

/**
 * A width the column can take: a whole number of pixels, at least the panel's
 * minimum, at most the room there is (`room`, the window's width). Null for
 * something that is not a number.
 */
export function clampWidth(value, room = Infinity) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  const max = Math.max(MIN_WIDTH, Math.floor(room));
  return Math.min(max, Math.max(MIN_WIDTH, n));
}

/** The column is centered, so a side dragged to `x` makes it twice as wide as `x` is from the middle. */
export function widthAt(x, room) {
  return clampWidth(2 * Math.abs(x - room / 2), room);
}

/** This browser's width, or 720 when it has none or it cannot be read. */
export function readWidth(storage) {
  try {
    const value = JSON.parse(storage?.getItem(WIDTH_KEY) ?? 'null');
    return Number.isInteger(value) && value >= MIN_WIDTH && value <= MAX_SAVED ? value : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

/** Kept for this browser; the default is kept as nothing. A storage that refuses is not an error. */
export function saveWidth(storage, width) {
  try {
    if (width === DEFAULT_WIDTH) storage?.removeItem(WIDTH_KEY);
    else storage?.setItem(WIDTH_KEY, JSON.stringify(width));
  } catch {
    /* a private window, a full quota: the width simply does not stick */
  }
}

/**
 * Mount it: the Settings button first in the top bar, its card, and the two
 * sides. `doc`, `win` and `storage` are the page's, passed in so it can be
 * driven without a browser. Answers the pieces, for whoever drives it.
 */
export function mountLayout({ doc, win, storage }) {
  const root = doc.documentElement;
  let width = readWidth(storage);

  /* ---------- the card ---------- */

  const button = doc.createElement('button');
  button.className = 'toolbar-button';
  button.id = 'webSettingsBtn';
  button.type = 'button';
  button.textContent = 'Settings';
  button.setAttribute('aria-label', 'Settings for this browser');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'webSettings');

  const card = doc.createElement('section');
  card.id = 'webSettings';
  card.className = 'web-settings';
  card.hidden = true;
  card.setAttribute('aria-label', 'Settings');

  const title = doc.createElement('strong');
  title.className = 'web-settings-title';
  title.textContent = 'Settings';

  const heading = doc.createElement('div');
  heading.className = 'web-settings-section';
  heading.textContent = 'Layout';

  const row = doc.createElement('label');
  row.className = 'web-settings-row';
  const name = doc.createElement('span');
  name.textContent = 'Width';
  const input = doc.createElement('input');
  input.type = 'number';
  input.id = 'webWidth';
  input.min = String(MIN_WIDTH);
  input.step = String(STEP);
  input.setAttribute('aria-label', 'Panel width in pixels');
  const unit = doc.createElement('span');
  unit.textContent = 'px';
  row.append(name, input, unit);

  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'linky';
  reset.id = 'webWidthReset';
  reset.textContent = `Reset to ${DEFAULT_WIDTH}`;

  const drag = doc.createElement('div');
  drag.className = 'web-settings-note';
  drag.textContent = 'Drag either side of the panel to change it too.';
  const where = doc.createElement('div');
  where.className = 'web-settings-note';
  where.textContent = 'Saved in this browser only.';

  const line = doc.createElement('div');
  line.className = 'web-settings-line';
  line.append(row, reset);
  card.append(title, heading, line, drag, where);

  /* ---------- the sides ---------- */

  const side = (which) => {
    const edge = doc.createElement('div');
    edge.className = `web-edge web-edge-${which}`;
    edge.tabIndex = 0;
    edge.setAttribute('role', 'separator');
    edge.setAttribute('aria-orientation', 'vertical');
    edge.setAttribute('aria-label', 'Panel width: drag, or use the arrow keys; double-click for 720');
    edge.title = `Drag to change the width · double-click for ${DEFAULT_WIDTH}`;
    return edge;
  };
  const edges = [side('left'), side('right')];

  /* ---------- the width ---------- */

  const room = () => win.innerWidth;
  /** Draw a width: the column, the box, the sides; kept only when `keep`. */
  function apply(next, { keep = true } = {}) {
    width = next;
    root.style.setProperty('--web-width', `${width}px`);
    input.value = String(width);
    for (const edge of edges) edge.setAttribute('aria-valuenow', String(width));
    fit();
    if (keep) saveWidth(storage, width);
  }
  /**
   * The sides, and the column's borders, only when the window is wider than
   * the column: on a phone the panel already fills it and there is nothing to
   * drag.
   */
  function fit() {
    const wide = room() > width;
    for (const edge of edges) edge.hidden = !wide;
    if (wide) root.dataset.webEdges = '1';
    else delete root.dataset.webEdges;
  }

  function typed() {
    const next = clampWidth(input.value, room());
    if (next === null) {
      input.value = String(width);
      return;
    }
    apply(next);
  }

  input.addEventListener('change', typed);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault?.();
      typed();
    }
  });
  reset.addEventListener('click', () => apply(DEFAULT_WIDTH));

  function toggle() {
    card.hidden = !card.hidden;
    const open = !card.hidden;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    button.classList.toggle('active', open);
  }
  button.addEventListener('click', toggle);

  for (const edge of edges) {
    let dragging = false;
    edge.addEventListener('pointerdown', (event) => {
      dragging = true;
      edge.setPointerCapture?.(event.pointerId);
      event.preventDefault?.();
    });
    edge.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      apply(widthAt(event.clientX, room()), { keep: false });
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      saveWidth(storage, width);
    };
    edge.addEventListener('pointerup', end);
    edge.addEventListener('pointercancel', end);
    edge.addEventListener('dblclick', () => apply(DEFAULT_WIDTH));
    edge.addEventListener('keydown', (event) => {
      const by = { ArrowRight: STEP, ArrowUp: STEP, ArrowLeft: -STEP, ArrowDown: -STEP }[event.key];
      if (!by) return;
      event.preventDefault?.();
      apply(clampWidth(width + by, room()));
    });
  }
  win.addEventListener('resize', fit);

  /* ---------- mounted ---------- */

  const bar = doc.querySelector('.bar-right');
  if (bar) bar.prepend(button);
  doc.querySelector('header.bar')?.append(card);
  doc.body?.append(...edges);
  apply(width, { keep: false });

  return { button, card, input, reset, edges, apply, width: () => width };
}
