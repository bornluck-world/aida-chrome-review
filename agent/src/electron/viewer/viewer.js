/*
 * The viewer at /electron/<port>/inspect/<id> (D506, D508), run in the browser.
 *
 * The app's own DevTools fills the page below a bar of the app's windows as
 * tabs. Idle, only its screencast shows: the frame is made wider than the
 * page by exactly DevTools' side, which then sits past the right edge. The
 * DevTools button gives the frame the page's width again, so DevTools comes
 * back beside the screencast, with no reload.
 *
 * DevTools served this way keeps its settings in localStorage, and the
 * frame shares this page's address, so this page reads and writes them:
 *   - `screencast-enabled`: kept on, or there is nothing to see idle;
 *   - `inspector-view.screencast-split-view-state`: how wide DevTools' side is.
 *
 * Besides DevTools' own, the page keeps one connection of its own to the
 * window shown (D508): the size typed in the boxes, whether the window can
 * be seen (Active / Inactive), and bringing it to the front.
 */
(() => {
  'use strict';

  const BOOT = JSON.parse(document.getElementById('boot').textContent);
  const { port, page } = BOOT;
  const MINE = 'aida-electron-view';
  const SCREENCAST = 'screencast-enabled';
  const SPLIT = 'inspector-view.screencast-split-view-state';
  const DEFAULT_SIDE = 300; // DevTools' own, until the divider is dragged
  const SIZE = { width: 1280, height: 720 }; // the boxes' starting values
  const LIMITS = { width: [200, 7680], height: [200, 4320] };
  const POLL_MS = 3_000;
  const CALL_MS = 5_000;
  const LABEL_MAX = 10;
  const URL_MAX = 120;

  const $ = (id) => document.getElementById(id);
  const frame = $('frame');
  const stage = $('stage');
  const note = $('note');
  const away = $('away');
  const tabsEl = $('tabs');
  const balloon = $('balloon');
  const boxes = { width: $('width'), height: $('height') };
  const buttons = { devtools: $('devtools'), apply: $('apply'), reset: $('reset'), shown: $('shown') };

  /* ---------- storage: every read and write may fail (private windows) ---------- */
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* the view still works, unremembered */ } };
  const readJson = (key) => { try { return JSON.parse(read(key) ?? 'null'); } catch { return null; } };

  /** Remembered per browser: DevTools open, and the size last typed. Never applied by itself. */
  const kept = readJson(MINE) ?? {};
  const view = {
    devtools: kept.devtools === true,
    width: sizeOf(kept.width, 'width') ?? SIZE.width,
    height: sizeOf(kept.height, 'height') ?? SIZE.height,
  };
  const remember = () => write(MINE, JSON.stringify(view));

  let current = BOOT.id;
  let pages = BOOT.pages;
  /** The size the window is laid out at by this page, or null: its own. */
  let applied = null;
  /** 'visible' | 'hidden' | null (not known yet). */
  let shown = null;

  /** A whole number of pixels within its limits, or null. */
  function sizeOf(value, which) {
    const n = typeof value === 'number' ? value : (/^\s*\d{1,5}\s*$/.test(String(value ?? '')) ? Number(value) : NaN);
    const [lo, hi] = LIMITS[which];
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  }

  /* ---------- the frame ---------- */
  const socketUrl = (id) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/electron/${port}/devtools/page/${id}`;
  function frontUrl(id) {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return `/electron/${port}/devtools/${page}?${new URLSearchParams({ [scheme]: `${location.host}/electron/${port}/devtools/page/${id}` })}`;
  }

  /** DevTools' side, in pixels, as it last saved it. */
  function sideWidth() {
    const size = Number(readJson(SPLIT)?.vertical?.size);
    return Number.isFinite(size) && size >= 1 ? Math.round(size) : DEFAULT_SIDE;
  }

  /** Before DevTools starts: the screencast on, and its side half the page the first time. */
  function prepare() {
    write(SCREENCAST, 'true');
    const split = readJson(SPLIT) ?? {};
    if (!(Number(split?.vertical?.size) >= 1)) {
      write(SPLIT, JSON.stringify({ ...split, vertical: { ...(split.vertical ?? {}), size: Math.max(320, Math.round(stage.clientWidth / 2)) } }));
    }
  }

  function load(id) {
    showNote('Connecting…');
    prepare();
    layout();
    frame.src = frontUrl(id);
  }

  // Belt and braces with `overflow: clip`: nothing scrolls the stage.
  stage.addEventListener('scroll', () => { stage.scrollLeft = 0; stage.scrollTop = 0; });
  frame.addEventListener('load', () => { hideNote(); sync(); });

  /** Closed: DevTools' side past the right edge. Open: the page's own width. */
  function layout() {
    frame.style.width = view.devtools ? '100%' : `calc(100% + ${sideWidth()}px)`;
  }

  /* ---------- the page's own connection to the window shown ---------- */
  let ctl = null;

  /**
   * One connection to window `id`, through the same socket route as
   * DevTools'. `call` answers `{ result }` or `{ error }`, never throws, and
   * gives up after 5 s. Closing it gives the window its own size back:
   * DevTools drops what a connection set once it ends.
   */
  function connect(id) {
    if (ctl) ctl.close();
    const ws = new WebSocket(socketUrl(id));
    const waiting = new Map();
    let seq = 0;
    const opened = new Promise((resolve) => {
      ws.addEventListener('open', () => resolve(true), { once: true });
      ws.addEventListener('close', () => resolve(false), { once: true });
    });
    const me = {
      id,
      async call(method, params = {}) {
        if (!(await opened) || ws.readyState !== WebSocket.OPEN) return { error: { message: 'not connected' } };
        return new Promise((resolve) => {
          const n = ++seq;
          const timer = setTimeout(() => { waiting.delete(n); resolve({ error: { message: 'no answer' } }); }, CALL_MS);
          waiting.set(n, (reply) => { clearTimeout(timer); resolve(reply); });
          ws.send(JSON.stringify({ id: n, method, params }));
        });
      },
      close() {
        if (ctl === me) ctl = null;
        try { ws.close(1000); } catch { /* closed */ }
      },
    };
    ws.addEventListener('message', (event) => {
      let reply;
      try { reply = JSON.parse(event.data); } catch { return; }
      const answer = waiting.get(reply.id);
      if (answer) { waiting.delete(reply.id); answer(reply); }
    });
    ws.addEventListener('close', () => {
      for (const answer of waiting.values()) answer({ error: { message: 'closed' } });
      waiting.clear();
      if (ctl !== me) return;
      ctl = null;
      if (applied) {
        applied = null;
        showNote('The size stopped: the window closed or the connection dropped.', { brief: true });
      }
      shown = null;
      sync();
    });
    ctl = me;
    return me;
  }

  /** The connection to the window shown, made again if it dropped and the window is still there. */
  function control() {
    if (ctl?.id === current) return ctl;
    if (!pages.some((p) => p.id === current)) return null;
    return connect(current);
  }

  /* ---------- the size: typed, applied on Apply, back to the window's own on Default ---------- */
  function typed() {
    const width = sizeOf(boxes.width.value, 'width');
    const height = sizeOf(boxes.height.value, 'height');
    boxes.width.setAttribute('aria-invalid', String(width === null));
    boxes.height.setAttribute('aria-invalid', String(height === null));
    return width && height ? { width, height } : null;
  }

  async function applySize(size, link = control()) {
    if (!link) return false;
    const reply = await link.call('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 0, mobile: false });
    if (reply.error) {
      showNote(`The size was refused: ${reply.error.message ?? 'unknown error'}`, { brief: true });
      return false;
    }
    applied = { ...size };
    return true;
  }

  async function apply() {
    const size = typed();
    if (!size) {
      showNote(`Width is ${LIMITS.width[0]}–${LIMITS.width[1]}, height ${LIMITS.height[0]}–${LIMITS.height[1]}, whole pixels.`, { brief: true });
      sync();
      return;
    }
    view.width = size.width;
    view.height = size.height;
    remember();
    await applySize(size);
    sync();
  }

  buttons.apply.addEventListener('click', apply);
  for (const box of Object.values(boxes)) {
    box.addEventListener('keydown', (event) => { if (event.key === 'Enter') apply(); });
    box.addEventListener('input', () => { typed(); sync(); });
  }

  buttons.reset.addEventListener('click', async () => {
    boxes.width.value = String(SIZE.width);
    boxes.height.value = String(SIZE.height);
    view.width = SIZE.width;
    view.height = SIZE.height;
    remember();
    typed();
    if (applied) {
      applied = null;
      await ctl?.call('Emulation.clearDeviceMetricsOverride');
    }
    sync();
  });

  /* ---------- Active / Inactive: whether the window can be seen ---------- */
  async function checkShown() {
    if (document.hidden) return;
    const link = control();
    if (!link) return;
    const reply = await link.call('Runtime.evaluate', { expression: 'document.visibilityState', returnByValue: true });
    if (link !== ctl) return;
    const state = reply.result?.result?.value;
    shown = state === 'visible' || state === 'hidden' ? state : null;
    sync();
  }

  /**
   * Bring the window back: restored when the app says it is minimized
   * (`Browser.setWindowBounds`, which Chrome answers and an Electron app may
   * not), then brought to the front (`Page.bringToFront`). A maximized
   * window is left maximized.
   */
  async function bringBack(link = control()) {
    if (!link) return;
    const where = await link.call('Browser.getWindowForTarget');
    const windowId = where.result?.windowId;
    if (windowId !== undefined && where.result?.bounds?.windowState === 'minimized') {
      await link.call('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    }
    await link.call('Page.bringToFront');
  }

  /**
   * Restored by the agent through Windows (D509), when the app would not:
   * an Electron app answers neither `Browser.*` call, and bringing it to the
   * front does not restore it. Resolves the agent's word for why not, or ''.
   */
  async function restoreByAgent(id) {
    try {
      const res = await fetch(`/electron/${port}/restore/${encodeURIComponent(id)}`, {
        method: 'POST', headers: { 'x-aida-csrf': BOOT.csrf ?? '' }, cache: 'no-store',
      });
      if (res.ok) return '';
      const body = await res.json().catch(() => ({}));
      return body.detail ?? body.error ?? `HTTP ${res.status}`;
    } catch {
      return 'the agent did not answer';
    }
  }

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  buttons.shown.addEventListener('click', async () => {
    buttons.shown.disabled = true;
    try {
      await bringBack();
      await pause(800);
      await checkShown();
      if (shown !== 'hidden') return;
      const why = await restoreByAgent(current);
      await pause(800);
      await checkShown();
      if (shown === 'hidden') {
        showNote(`The window did not come back${why ? ` (${why})` : ''}. Restore it on the PC.`, { brief: true });
      }
    } finally {
      buttons.shown.disabled = false;
    }
  });

  /* ---------- the bar ---------- */
  function sync() {
    buttons.devtools.setAttribute('aria-pressed', String(view.devtools));
    const size = typed();
    const live = Boolean(applied && size && applied.width === size.width && applied.height === size.height);
    buttons.apply.setAttribute('aria-pressed', String(live));
    buttons.apply.title = live ? `The page is laid out at ${applied.width}×${applied.height}` : 'Lay the page out at this size';
    const atStart = !applied && size?.width === SIZE.width && size?.height === SIZE.height;
    buttons.reset.disabled = atStart;
    buttons.shown.dataset.state = shown ?? 'unknown';
    buttons.shown.querySelector('.label').textContent = shown === 'visible' ? 'Active' : shown === 'hidden' ? 'Inactive' : 'Checking';
    buttons.shown.title = shown === 'hidden'
      ? 'The window is minimized or covered: press to bring it back'
      : 'Whether the window can be seen on the PC; press to bring it to the front';
    away.hidden = shown !== 'hidden';
  }

  function showNote(text, { brief = false } = {}) {
    note.textContent = text;
    note.hidden = false;
    clearTimeout(showNote.timer);
    if (brief) showNote.timer = setTimeout(hideNote, 4_000);
  }
  function hideNote() { note.hidden = true; }

  buttons.devtools.addEventListener('click', () => {
    view.devtools = !view.devtools;
    remember();
    // Turned off in DevTools' own toolbar, the screencast would leave nothing.
    if (!view.devtools && read(SCREENCAST) === 'false') load(current);
    layout();
    sync();
  });

  // DevTools saving its divider in the frame tells this page.
  window.addEventListener('storage', (event) => {
    if (event.key === SPLIT && !view.devtools) layout();
  });

  /* ---------- the tabs: the app's windows ---------- */
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const chars = (text) => (segmenter ? [...segmenter.segment(text)].map((s) => s.segment) : Array.from(text));

  /** A title cut to its first ten characters, "…" when there was more. */
  function clip(text) {
    const all = chars(String(text ?? '').trim());
    return all.length > LABEL_MAX ? `${all.slice(0, LABEL_MAX).join('').trimEnd()}…` : all.join('');
  }

  /** An address for the balloon: a `data:` page's is the whole page. */
  const clipUrl = (url) => (String(url ?? '').length > URL_MAX ? `${String(url).slice(0, URL_MAX)}…` : String(url ?? ''));

  const titleOf = (p) => (p.title && p.title.trim() && p.title !== p.url ? p.title.trim() : '');

  function renderTabs() {
    const focused = document.activeElement?.closest?.('.tab')?.dataset.id;
    tabsEl.replaceChildren(...pages.map((p) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab';
      tab.setAttribute('role', 'tab');
      tab.dataset.id = p.id;
      tab.setAttribute('aria-selected', String(p.id === current));
      tab.textContent = clip(titleOf(p) || 'Untitled');
      tab.setAttribute('aria-label', titleOf(p) || 'Untitled');
      tab.dataset.full = `${titleOf(p) || 'Untitled'}\n${clipUrl(p.url)}`.trim();
      return tab;
    }));
    if (focused) tabsEl.querySelector(`.tab[data-id="${CSS.escape(focused)}"]`)?.focus();
    tabsEl.querySelector('.tab[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const here = pages.find((p) => p.id === current);
    document.title = `${titleOf(here ?? {}) || 'Untitled'} · ${BOOT.app}`;
  }

  /**
   * Another window: the frame, the address, and the page's own connection
   * move to it. A size applied to the last window is applied to this one;
   * the last one, its connection closed, has its own size back.
   */
  function switchTo(id) {
    if (id === current) return;
    current = id;
    history.replaceState(null, '', `/electron/${port}/inspect/${encodeURIComponent(id)}`);
    renderTabs();
    load(id);
    shown = null;
    const carry = applied;
    applied = null;
    const link = connect(id);
    if (carry) applySize(carry, link).then(sync);
    sync();
    checkShown();
  }

  // A tab clicked, the one shown too, brings its window to the front (D507).
  tabsEl.addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (!tab) return;
    switchTo(tab.dataset.id);
    bringBack().then(() => setTimeout(checkShown, 800));
  });

  async function poll() {
    if (document.hidden) return;
    try {
      const res = await fetch(`/electron/${port}/pages`, { headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      const got = await res.json();
      if (!Array.isArray(got.pages)) return;
      const before = JSON.stringify(pages);
      pages = got.pages;
      if (JSON.stringify(pages) !== before) renderTabs();
      if (!pages.some((p) => p.id === current)) showNote('This window is closed. Pick another tab.');
    } catch { /* the next try */ }
    checkShown();
  }

  /* ---------- the balloon: one, outside the scrolling tabs, so never cut off ---------- */
  function showBalloon(tab) {
    const box = tab.getBoundingClientRect();
    Object.assign(balloon.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const middle = box.left + box.width / 2;
    balloon.dataset.balloonPos = middle < 200 ? 'down-left' : (middle > window.innerWidth - 200 ? 'down-right' : 'down');
    balloon.setAttribute('aria-label', tab.dataset.full);
    balloon.setAttribute('data-balloon-visible', '');
  }
  const hideBalloon = () => balloon.removeAttribute('data-balloon-visible');
  for (const [type, show] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) {
    tabsEl.addEventListener(type, (event) => {
      const tab = event.target.closest?.('.tab');
      if (!tab) return;
      if (show) showBalloon(tab);
      else hideBalloon();
    });
  }
  tabsEl.addEventListener('scroll', hideBalloon, { passive: true });

  /* ---------- start: the boxes filled, nothing applied ---------- */
  boxes.width.value = String(view.width);
  boxes.height.value = String(view.height);
  renderTabs();
  load(current);
  connect(current);
  sync();
  checkShown();
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('pagehide', () => ctl?.close());
})();
