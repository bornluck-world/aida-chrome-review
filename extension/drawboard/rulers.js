/**
 * The grid and the rulers (D632): two switches in the tools, each kept on
 * the device. Both are drawn over the board on canvases of their own, so
 * neither is ever part of the picture, a layer or an export.
 *
 * The grid is the board's own: lines in board pixels, finer ones and
 * stronger ones, as many as the zoom leaves room for, only over the board.
 * The rulers run along the top and the left of the stage, in board pixels,
 * as it is panned and zoomed; on them, where the pointer is and the span of
 * the chosen layer.
 */

/** Steps that read well: 1, 2, 5, 10, 20, 25, 50, 100… */
const NICE = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000];
const nice = (least) => NICE.find((n) => n >= least) ?? NICE.at(-1);

/** The grid's spacing in board pixels: `{ minor, major }`, the finer ones at least 10 px apart on screen, the stronger at least 60 px, a whole number of finer ones. */
export function gridSteps(zoom) {
  const minor = nice(10 / zoom);
  const major = NICE.find((n) => n >= Math.max(minor * 5, 60 / zoom) && n % minor === 0) ?? minor * 10;
  return { minor, major };
}

/** A ruler's numbers, at least 64 px apart on screen; a tick for each tenth, or each fifth where tenths would crowd. */
export function rulerSteps(zoom) {
  const label = nice(64 / zoom);
  // Whole pixels only: zoomed far in, a tick for each.
  const tick = [10, 5, 2, 1].find((n) => Number.isInteger(label / n) && (label / n) * zoom >= 5) ?? label;
  return { label, tick: label / tick };
}

/** Each multiple of `step` from `from` to `to`. */
const multiples = (step, from, to) => {
  const out = [];
  for (let i = Math.ceil(from / step); i * step <= to && out.length < 4000; i += 1) out.push(i * step);
  return out;
};

export const RULER = 20;

/**
 * `board`: `{ stage, state, saved, chosenSpan }`, where `chosenSpan()` is the
 * chosen layer's `[x0, x1, y0, y1]` on the board, or null.
 */
export function createGuides({ stage, state, saved, chosenSpan }) {
  const gridCanvas = document.getElementById('gridCanvas');
  const top = document.getElementById('rulerTop');
  const left = document.getElementById('rulerLeft');
  const on = { grid: saved.get('grid', false) === true, rulers: saved.get('rulers', false) === true };
  let pointer = null;

  /** A canvas the size of what it covers, sharp on this screen. */
  function fit(canvas, w, h) {
    const k = Math.min(3, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(w * k));
    const H = Math.max(1, Math.round(h * k));
    if (canvas.width !== W || canvas.height !== H) Object.assign(canvas, { width: W, height: H });
    const ctx = canvas.getContext('2d');
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }

  const colours = () => {
    const css = getComputedStyle(stage);
    const v = (name) => css.getPropertyValue(name).trim();
    return { text: v('--muted'), faint: v('--faint'), back: v('--raise'), beyond: v('--canvas2'), line: v('--track'), chosen: v('--chosen') };
  };

  function drawGrid(w, h) {
    const ctx = fit(gridCanvas, w, h);
    const { zoom, x, y } = state.view;
    const { minor, major } = gridSteps(zoom);
    // Only over the board, and only what is on screen.
    const x0 = Math.max(0, -x / zoom);
    const x1 = Math.min(state.width, (w - x) / zoom);
    const y0 = Math.max(0, -y / zoom);
    const y1 = Math.min(state.height, (h - y) / zoom);
    if (x1 <= x0 || y1 <= y0) return;
    const sx = (v) => Math.round(x + v * zoom) + 0.5;
    const sy = (v) => Math.round(y + v * zoom) + 0.5;
    const lines = (step) => {
      ctx.beginPath();
      for (const v of multiples(step, x0, x1)) { ctx.moveTo(sx(v), sy(y0)); ctx.lineTo(sx(v), sy(y1)); }
      for (const v of multiples(step, y0, y1)) { ctx.moveTo(sx(x0), sy(v)); ctx.lineTo(sx(x1), sy(v)); }
      ctx.stroke();
    };
    // White, the canvas's blending makes it the opposite of what is under it: seen on a light picture and a dark one.
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    lines(minor);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    lines(major);
  }

  function drawRuler(canvas, across, length, origin) {
    const w = across ? length : RULER;
    const h = across ? RULER : length;
    const ctx = fit(canvas, w, h);
    const c = colours();
    const { zoom } = state.view;
    const { label, tick } = rulerSteps(zoom);
    const size = across ? state.width : state.height;
    const at = (v) => origin + v * zoom;
    // Beyond the board a shade darker than along it.
    ctx.fillStyle = c.beyond;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = c.back;
    if (across) ctx.fillRect(at(0), 0, size * zoom, h);
    else ctx.fillRect(0, at(0), w, size * zoom);
    // The chosen layer's span.
    const span = chosenSpan();
    if (span) {
      const [a, b] = across ? [span[0], span[1]] : [span[2], span[3]];
      ctx.fillStyle = c.chosen;
      ctx.globalAlpha = 0.28;
      if (across) ctx.fillRect(at(a), 0, (b - a) * zoom, h);
      else ctx.fillRect(0, at(a), w, (b - a) * zoom);
      ctx.globalAlpha = 1;
    }
    const from = -origin / zoom;
    const to = (length - origin) / zoom;
    ctx.strokeStyle = c.faint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const v of multiples(tick, from, to)) {
      const p = Math.round(at(v)) + 0.5;
      const long = v % label === 0 ? RULER : (v % (label / 2) === 0 ? 8 : 4);
      if (across) { ctx.moveTo(p, RULER); ctx.lineTo(p, RULER - long); } else { ctx.moveTo(RULER, p); ctx.lineTo(RULER - long, p); }
    }
    ctx.stroke();
    ctx.fillStyle = c.text;
    ctx.font = '9.5px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'top';
    for (const v of multiples(label, from, to)) {
      const p = Math.round(at(v));
      if (across) ctx.fillText(String(v), p + 3, 2);
      else {
        ctx.save();
        ctx.translate(2, p - 3);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'right';
        ctx.fillText(String(v), 0, 0);
        ctx.restore();
      }
    }
    // Where the pointer is.
    if (pointer) {
      const p = Math.round(across ? pointer[0] : pointer[1]) + 0.5;
      ctx.strokeStyle = c.chosen;
      ctx.beginPath();
      if (across) { ctx.moveTo(p, 0); ctx.lineTo(p, h); } else { ctx.moveTo(0, p); ctx.lineTo(w, p); }
      ctx.stroke();
    }
    // The edge against the board.
    ctx.fillStyle = c.line;
    if (across) ctx.fillRect(0, h - 1, w, 1);
    else ctx.fillRect(w - 1, 0, 1, h);
  }

  function render() {
    stage.classList.toggle('grid-on', on.grid);
    stage.classList.toggle('rulers-on', on.rulers);
    for (const [key, id] of [['grid', 'gridToggle'], ['rulers', 'rulersToggle']]) {
      document.getElementById(id)?.setAttribute('aria-pressed', String(on[key]));
    }
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    if (on.grid) drawGrid(w, h);
    if (on.rulers) {
      drawRuler(top, true, w, state.view.x);
      drawRuler(left, false, h, state.view.y);
    }
  }

  function toggle(key) {
    on[key] = !on[key];
    saved.set(key, on[key]);
    render();
  }

  // The pointer's place, as it moves over the stage.
  let queued = false;
  const later = () => {
    if (queued || !on.rulers) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; render(); });
  };
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    pointer = [e.clientX - r.left, e.clientY - r.top];
    later();
  }, { passive: true });
  stage.addEventListener('pointerleave', () => { pointer = null; later(); });
  new ResizeObserver(() => render()).observe(stage);

  document.getElementById('gridToggle')?.addEventListener('click', () => toggle('grid'));
  document.getElementById('rulersToggle')?.addEventListener('click', () => toggle('rulers'));

  return { render, toggle, get on() { return { ...on }; } };
}
