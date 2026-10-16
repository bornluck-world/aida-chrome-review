/**
 * Mermaid diagrams in replies, drawn without letting Mermaid near the panel.
 *
 * Mermaid is several MB and builds its output as SVG markup. The transcript's
 * rule is nodes only, never HTML (markdown.js), so the library never runs here.
 * It runs in one hidden frame, `mermaid-frame.html`, sandboxed to an origin of
 * its own, started the first time a reply holds a diagram and kept for the
 * panel's life. The panel posts it the source and gets an SVG back as text.
 *
 * **Shown as an image.** The SVG becomes a `data:` URL on an `<img>`. In an
 * image nothing runs and nothing is fetched, so whatever a model wrote into a
 * diagram is a picture, and no markup from it is ever parsed into this page.
 *
 * **Drawn once per source.** A reply is redrawn on every chunk while it
 * streams, so finished drawings are kept by their source (and the theme), and
 * a redraw takes the image from here at once, with no flicker and no second
 * trip to the frame. A diagram still being written is a code block until its
 * fence closes.
 */

/** A source longer than this is shown as code: it is a dump, not a diagram. */
export const MAX_SOURCE = 50_000;
/** An SVG longer than this is not shown either. */
const MAX_SVG = 5_000_000;
/** How long the frame has to start, and then to answer. */
const START_MS = 20_000;
const DRAW_MS = 20_000;
/** Drawings kept, the oldest dropped first. */
const KEEP = 64;

const done = new Map();
const pending = new Map();
const waiting = new Map();
let frame = null;
let started = null;
let next = 0;

const keyOf = (source, dark) => `${dark ? 'd' : 'l'}:${source}`;

function remember(key, result) {
  done.delete(key);
  done.set(key, result);
  while (done.size > KEEP) done.delete(done.keys().next().value);
  return result;
}

/** What came back, as the panel will use it, or an error — never raw. */
export function checkAnswer(data) {
  if (!data || data.ok !== true) {
    return { error: typeof data?.error === 'string' && data.error ? data.error.slice(0, 300) : 'The diagram could not be drawn.' };
  }
  const { svg, width, height } = data;
  if (typeof svg !== 'string' || !/^\s*<svg[\s>]/.test(svg) || svg.length > MAX_SVG) return { error: 'The diagram came back in a shape that is not shown.' };
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0 && h > 0 && w < 100_000 && h < 100_000)) return { error: 'The diagram came back without a size.' };
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width: Math.round(w), height: Math.round(h) };
}

function onMessage(event) {
  if (!frame || event.source !== frame.contentWindow) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.ready === true) { started?.ready?.(); return; }
  const job = waiting.get(data.id);
  if (!job) return;
  waiting.delete(data.id);
  job(data);
}

/**
 * The frame, started once. Off screen rather than `display: none`: Mermaid
 * measures its text as it lays a diagram out, and nothing is measured in a
 * frame that is not drawn.
 */
function start() {
  if (started) return started.promise;
  let ready;
  const promise = new Promise((resolve, reject) => {
    ready = resolve;
    setTimeout(() => reject(new Error('The diagram frame did not start.')), START_MS);
  });
  started = { promise, ready };
  frame = document.createElement('iframe');
  frame.className = 'md-diagram-frame';
  frame.title = 'Diagram renderer';
  frame.ariaHidden = 'true';
  frame.tabIndex = -1;
  frame.src = 'mermaid-frame.html';
  window.addEventListener('message', onMessage);
  document.body.append(frame);
  // A frame that never started is started again next time, not waited on forever.
  promise.catch(() => {
    started = null;
    frame?.remove();
    frame = null;
  });
  return promise;
}

function ask(source, dark) {
  const id = `d${next += 1}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ ok: false, error: 'The diagram took too long to draw.' });
    }, DRAW_MS);
    waiting.set(id, (data) => { clearTimeout(timer); resolve(data); });
    frame.contentWindow.postMessage({ id, source, dark }, '*');
  });
}

/** A drawing already made for this source, or null. Synchronous, for a redraw. */
function cached(source, dark) {
  const key = keyOf(source, dark);
  const hit = done.get(key);
  return hit ? remember(key, hit) : null;
}

/** Draw `source`: `{ url, width, height }` or `{ error }`. One trip per source. */
function draw(source, dark) {
  const key = keyOf(source, dark);
  const hit = cached(source, dark);
  if (hit) return Promise.resolve(hit);
  if (pending.has(key)) return pending.get(key);
  if (typeof document === 'undefined' || !document.body || typeof window === 'undefined') {
    return Promise.resolve({ error: 'There is nowhere to draw the diagram.' });
  }
  if (source.length > MAX_SOURCE) return Promise.resolve(remember(key, { error: 'The diagram is too long to draw.' }));
  const job = start()
    .then(() => ask(source, dark))
    .then((data) => remember(key, checkAnswer(data)))
    .catch((err) => ({ error: err?.message ?? 'The diagram could not be drawn.' }))
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** Whether the panel is showing its dark scheme, which the drawing follows. */
export function prefersDark() {
  return Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
}

/** What markdown.js calls. An object, so a test can stand in for the frame. */
export const diagrams = { cached, draw };
