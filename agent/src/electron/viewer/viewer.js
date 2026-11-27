/*
 * The viewer at /electron/<port>/inspect/<id> (D506), run in the browser.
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
 *   - `inspector-view.screencast-split-view-state`: how wide DevTools' side is;
 *   - `inspector.drawer-split-view-state`: whether the console shows.
 */
(() => {
  'use strict';

  const BOOT = JSON.parse(document.getElementById('boot').textContent);
  const { port, page } = BOOT;
  const MINE = 'aida-electron-view';
  const SCREENCAST = 'screencast-enabled';
  const SPLIT = 'inspector-view.screencast-split-view-state';
  const DRAWER = 'inspector.drawer-split-view-state';
  const DEFAULT_SIDE = 300; // DevTools' own, until the divider is dragged
  const VIEWPORT = { width: 1280, height: 720 };
  const POLL_MS = 3_000;
  const LABEL_MAX = 10;
  const URL_MAX = 120;

  const $ = (id) => document.getElementById(id);
  const frame = $('frame');
  const stage = $('stage');
  const note = $('note');
  const tabsEl = $('tabs');
  const balloon = $('balloon');
  const buttons = { devtools: $('devtools'), console: $('console'), viewport: $('viewport'), reset: $('reset') };

  /* ---------- storage: every read and write may fail (private windows) ---------- */
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* the view still works, unremembered */ } };
  const forget = (key) => { try { localStorage.removeItem(key); } catch { /* nothing kept */ } };
  const readJson = (key) => { try { return JSON.parse(read(key) ?? 'null'); } catch { return null; } };

  const DEFAULTS = { devtools: false, viewport: false };
  let view = { ...DEFAULTS, ...(readJson(MINE) ?? {}) };
  const remember = () => write(MINE, JSON.stringify(view));

  let current = BOOT.id;
  let pages = BOOT.pages;
  let ready = false;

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
    ready = false;
    showNote('Connecting…');
    prepare();
    layout();
    frame.src = frontUrl(id);
  }

  // Belt and braces with `overflow: clip`: nothing scrolls the stage.
  stage.addEventListener('scroll', () => { stage.scrollLeft = 0; stage.scrollTop = 0; });

  frame.addEventListener('load', () => {
    ready = true;
    hideNote();
    sync();
  });

  /** Closed: DevTools' side past the right edge. Open: the page's own width. */
  function layout() {
    frame.style.width = view.devtools ? '100%' : `calc(100% + ${sideWidth()}px)`;
  }

  /* ---------- the console: DevTools' Esc ---------- */
  function consoleShown() {
    const state = readJson(DRAWER);
    return [state?.horizontal?.showMode, state?.vertical?.showMode].some((mode) => mode && mode !== 'OnlyMain');
  }

  function pressEscape() {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!ready || !doc?.body || !win) return false;
    const init = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true };
    doc.body.dispatchEvent(new win.KeyboardEvent('keydown', init));
    doc.body.dispatchEvent(new win.KeyboardEvent('keyup', init));
    return true;
  }

  /* ---------- 1280×720: a second DevTools connection of this page's own ---------- */
  let sizer = null;

  function sizeOn(id) {
    sizeOff();
    const ws = new WebSocket(socketUrl(id));
    sizer = ws;
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Emulation.setDeviceMetricsOverride',
        params: { ...VIEWPORT, deviceScaleFactor: 0, mobile: false },
      }));
    });
    ws.addEventListener('message', (event) => {
      let reply;
      try { reply = JSON.parse(event.data); } catch { return; }
      if (reply.id === 1 && reply.error) lost(`1280×720 was refused: ${reply.error.message ?? 'unknown error'}`);
    });
    ws.addEventListener('close', () => { if (sizer === ws) lost('1280×720 stopped: the window closed or the connection dropped.'); });
  }

  /** The size the window gives back once this connection ends; said first anyway. */
  function sizeOff() {
    const ws = sizer;
    sizer = null;
    if (!ws) return;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id: 2, method: 'Emulation.clearDeviceMetricsOverride' }));
      ws.close(1000);
    } else {
      ws.close();
    }
  }

  function lost(text) {
    sizeOff();
    view.viewport = false;
    remember();
    showNote(text, { brief: true });
    sync();
  }

  /* ---------- the bar ---------- */
  function sync() {
    document.body.classList.toggle('devtools-open', view.devtools);
    buttons.devtools.setAttribute('aria-pressed', String(view.devtools));
    buttons.viewport.setAttribute('aria-pressed', String(view.viewport));
    buttons.console.setAttribute('aria-pressed', String(consoleShown()));
    buttons.console.disabled = !ready;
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

  buttons.console.addEventListener('click', () => {
    if (pressEscape()) setTimeout(sync, 150);
  });

  buttons.viewport.addEventListener('click', () => {
    view.viewport = !view.viewport;
    remember();
    if (view.viewport) sizeOn(current);
    else sizeOff();
    sync();
  });

  buttons.reset.addEventListener('click', () => {
    if (consoleShown()) pressEscape();
    sizeOff();
    view = { ...DEFAULTS };
    forget(MINE);
    if (read(SCREENCAST) === 'false') load(current);
    layout();
    setTimeout(sync, 150);
    sync();
  });

  // DevTools saving a setting in the frame tells this page: the divider
  // dragged, Esc pressed inside it.
  window.addEventListener('storage', (event) => {
    if (event.key === SPLIT && !view.devtools) layout();
    if (event.key === DRAWER) sync();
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

  function switchTo(id) {
    if (id === current) return;
    current = id;
    history.replaceState(null, '', `/electron/${port}/inspect/${encodeURIComponent(id)}`);
    renderTabs();
    load(id);
    if (view.viewport) sizeOn(id);
  }

  /**
   * The window brought to the front in the app as well (D507): DevTools'
   * `Page.bringToFront`, on a short connection of its own, closed once it
   * answers or after 5 s. Windows may only flash it in the taskbar when the
   * app is not the one in front: that is Windows' rule, not the app's.
   */
  function bringToFront(id) {
    let ws;
    try { ws = new WebSocket(socketUrl(id)); } catch { return; }
    const done = () => { clearTimeout(timer); try { ws.close(1000); } catch { /* closed */ } };
    const timer = setTimeout(done, 5_000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Page.bringToFront' })));
    ws.addEventListener('message', done);
    ws.addEventListener('error', done);
  }

  tabsEl.addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (!tab) return;
    bringToFront(tab.dataset.id);
    switchTo(tab.dataset.id);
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

  /* ---------- start ---------- */
  renderTabs();
  load(current);
  if (view.viewport) sizeOn(current);
  sync();
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('pagehide', sizeOff);
})();
