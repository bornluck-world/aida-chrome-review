/**
 * How the drawboard looks (D628): its icons, drawn as lines in the colour of
 * what they are in, and a slider's filled part.
 */

const PATHS = {
  brush: '<path d="M14 3l7 7-9.5 9.5a4 4 0 0 1-2.2 1.1L4 21l.5-5.2a4 4 0 0 1 1.1-2.3z"/><path d="M12 5l7 7"/>',
  eraser: '<path d="M8 20l-5-5a2 2 0 0 1 0-2.8L12.2 3a2 2 0 0 1 2.8 0l6 6a2 2 0 0 1 0 2.8L13 20z"/><path d="M8 8l8 8M8 20h13"/>',
  lasso: '<path d="M7 17c-3-1-5-3-5-6 0-4 4.5-7 10-7s10 3 10 7-4.5 7-10 7c-1 0-2 0-3-.3"/><circle cx="6.5" cy="17.5" r="2"/><path d="M6.5 19.5c0 1.5-1 2.5-2.5 2.5"/>',
  place: '<path d="M4 3l6.5 17 2.5-7 7-2.5z"/>',
  fill: '<path d="M12 3l8 8-7.5 7.5a2 2 0 0 1-2.8 0L4 12.8a2 2 0 0 1 0-2.8z"/><path d="M4 11.5h15.5M21 15s1.5 2 1.5 3.3a1.5 1.5 0 0 1-3 0C19.5 17 21 15 21 15z"/>',
  shapes: '<rect x="3" y="12" width="9" height="9" rx="1.5"/><circle cx="16.5" cy="7.5" r="4.5"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  pick: '<path d="M15 4a2.8 2.8 0 0 1 4 0l1 1a2.8 2.8 0 0 1 0 4l-3 3-5-5zM13.5 8.5L5 17l-1 4 4-1 8.5-8.5"/>',
  zoom: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8.5 11h5M11 8.5v5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5.5-5 4 3.5L17 13l4 4"/>',
  mask: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>',
  undo: '<path d="M9 14l-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-4.500L4 8.500M4 13a8 8 0 0 0 14 4.500l2-2"/><path d="M4 4v4.500h4.500M20 20v-4.500h-4.500"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  gear: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>',
  export: '<path d="M12 15V4M8 8l4-4 4 4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  save: '<path d="M12 4v11M8 11l4 4 4-4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  spark: '<path d="M11 4l1.9 5.1L18 11l-5.1 1.9L11 18l-1.9-5.1L4 11l5.1-1.9zM19 3v4M17 5h4M18.5 17v3M17 18.5h3"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>',
  sticker: '<path d="M20 13V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h6z"/><path d="M20 13h-4a3 3 0 0 0-3 3v4"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3M13 20h7"/>',
  edit: '<path d="M4 6V4h10v2M9 4v12M7 16h4"/><path d="M18 8v12M16 8h4M16 20h4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
  glass: '<path d="M6 3h12l-1.5 17a1.5 1.5 0 0 1-1.5 1H9a1.5 1.5 0 0 1-1.5-1z"/><path d="M6.7 9c2 1.5 3.5-1 5.3 0s3.3 1 5.3 0"/>',
  wrap: '<ellipse cx="12" cy="5" rx="7" ry="2.5"/><path d="M5 5v14c0 1.4 3 2.5 7 2.5s7-1.1 7-2.5V5M5 11c0 1.4 3 2.5 7 2.5s7-1.1 7-2.5"/>',
  shadow: '<circle cx="11" cy="9" r="6"/><path d="M6 19.5c3 1.5 11 1.5 15-.5"/>',
  words: '<path d="M4 18L9 5l5 13M5.7 14h6.6M17 18v-7M15 11h4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  eyeoff: '<path d="M4 4l16 16M9.5 5.4A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.700M6 7.200A17 17 0 0 0 2 12s3.500 7 10 7a9.700 9.700 0 0 0 4-.9"/><path d="M10 10a3 3 0 0 0 4 4"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.8"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  grip: '<path d="M5 9h14M5 15h14"/>',
  chat: '<path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-5l-5 4v-4a3 3 0 0 1-3-3z"/>',
  layers: '<path d="M12 4l9 5-9 5-9-5zM3 14l9 5 9-5"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  ruler: '<path d="M3 16.5L16.5 3 21 7.5 7.5 21z"/><path d="M7 12.5l2 2M10 9.5l1.5 1.5M13 6.5l2 2M8.5 11l1 1M11.5 8l1 1"/>',
  split: '<path d="M4 4h7v7H4zM13 13h7v7h-7zM13 7h4v3M11 17H7v-3"/>',
};

/** An icon's drawing, for innerHTML. */
export const drawing = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;

/** An icon as an element. */
export function icon(name) {
  const span = document.createElement('span');
  span.className = 'ic';
  span.innerHTML = drawing(name);
  return span;
}

/** Each icon the page names, drawn in it. */
export function drawIcons(root = document) {
  for (const e of root.querySelectorAll('[data-i]')) e.innerHTML = drawing(e.dataset.i);
}

/** A slider filled up to where it is. */
export function fill(input) {
  const [lo, hi] = [Number(input.min || 0), Number(input.max || 100)];
  input.style.setProperty('--p', `${hi > lo ? ((Number(input.value) - lo) / (hi - lo)) * 100 : 0}%`);
  return input;
}
if (typeof document !== 'undefined') document.addEventListener('input', (e) => { if (e.target.type === 'range') fill(e.target); }, { capture: true });
