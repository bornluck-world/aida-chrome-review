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

  /** Remembered per browser: DevTools open, the size last typed, and the bottom bar's mode (D582). Never applied by itself. */
  const kept = readJson(MINE) ?? {};
  const view = {
    devtools: kept.devtools === true,
    bar: kept.bar === 'input' ? 'input' : 'clipboard',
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

  /* ---------- the remote clipboard, at the bottom (D555) ---------- */
  /*
   * The screencast sends Ctrl+C and Ctrl+V to the app as key presses, so they
   * copy to and paste from the clipboard of the PC the app runs on. The box
   * shows that clipboard's text, and what is typed or pasted into it is set
   * there, so Ctrl+V in the app pastes it. Text only.
   *
   * The box is yours while you edit it: a reading never replaces text not
   * yet sent, nor the box while it has focus (but for the one when it gets
   * it). An edit is sent a moment after typing stops, and at once when the
   * box loses focus, which is what clicking into the app does before Ctrl+V.
   */
  const CLIP_POLL_MS = 3_000;
  const CLIP_SEND_MS = 400;
  const clipBox = $('clip');
  const clipState = $('clipState');
  const clipCopy = $('clipCopy');
  const clipPaste = $('clipPaste');
  const bridge = { dirty: false, sending: null, timer: null, off: false };

  function clipSay(text, tone = '') {
    clipState.textContent = text;
    clipState.title = text;
    clipState.dataset.tone = tone;
  }

  /** The agent's answer: `{ ok, status, body }`, never throws. */
  async function clipCall(method, body, query = '') {
    try {
      const res = await fetch(`/electron/${port}/clipboard${query}`, {
        method,
        headers: { 'x-aida-csrf': BOOT.csrf ?? '', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
      return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
    } catch {
      return { ok: false, status: 0, body: { detail: 'the agent did not answer' } };
    }
  }

  function clipRefused(got) {
    if (got.status === 501) {
      bridge.off = true;
      clipBox.disabled = true;
      clipBox.placeholder = 'The clipboard of that PC cannot be reached from here.';
      clipSay('Not supported on that PC', 'bad');
    } else if (got.status === 401) {
      clipSay('Signed out: reload the page', 'bad');
    } else {
      clipSay(got.body?.detail ?? got.body?.error ?? `HTTP ${got.status}`, 'bad');
    }
  }

  async function readClip({ fresh = false, evenFocused = false } = {}) {
    // Not read while the bar is the Input Sender (D582): nothing shows it.
    if (view.bar !== 'clipboard') return;
    if (bridge.off || document.hidden || bridge.dirty) return;
    if (!evenFocused && document.activeElement === clipBox) return;
    const got = await clipCall('GET', null, fresh ? '?fresh=1' : '');
    if (!got.ok) { clipRefused(got); return; }
    // Typed into meanwhile: the edit wins.
    if (bridge.dirty) return;
    const text = typeof got.body.text === 'string' ? got.body.text : '';
    clipBox.placeholder = got.body.tooLarge
      ? 'The remote clipboard holds over 1 MB of text: not shown.'
      : 'No text on the remote clipboard. Type or paste here, then Ctrl+V in the app.';
    if (clipBox.value !== text) clipBox.value = text;
    if (clipState.dataset.tone === 'bad') clipSay('');
  }

  /** The box's text set on the remote clipboard, if it was edited. Resolves when done. */
  function sendClip() {
    clearTimeout(bridge.timer);
    if (!bridge.dirty || bridge.off) return bridge.sending ?? Promise.resolve();
    const text = clipBox.value;
    if (text === '') {
      bridge.dirty = false;
      clipSay('Empty: nothing sent');
      return Promise.resolve();
    }
    clipSay('Sending…');
    const sending = (async () => {
      const got = await clipCall('PUT', { text });
      if (!got.ok) { clipRefused(got); return; }
      if (clipBox.value === text) {
        bridge.dirty = false;
        clipSay('✓ On the remote clipboard', 'good');
      }
    })();
    bridge.sending = sending;
    sending.finally(() => { if (bridge.sending === sending) bridge.sending = null; });
    return sending;
  }

  clipBox.addEventListener('input', () => {
    bridge.dirty = true;
    clipSay('Not sent yet');
    clearTimeout(bridge.timer);
    bridge.timer = setTimeout(sendClip, CLIP_SEND_MS);
  });
  clipBox.addEventListener('blur', sendClip);
  clipBox.addEventListener('focus', () => readClip({ fresh: true, evenFocused: true }));

  /** The box's text on this PC's clipboard; over plain http, where the API is refused, by the older copy command. */
  clipCopy.addEventListener('click', async () => {
    const text = clipBox.value;
    if (!text) { clipSay('Nothing to copy'); return; }
    let copied = false;
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); copied = true; } catch { /* the older way below */ }
    }
    if (!copied) {
      const { selectionStart, selectionEnd } = clipBox;
      clipBox.focus();
      clipBox.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      clipBox.setSelectionRange(selectionStart, selectionEnd);
    }
    clipSay(copied ? '✓ Copied to this PC' : 'Copy was refused: select the text and press Ctrl+C', copied ? 'good' : 'bad');
  });

  /**
   * Ctrl+V pressed in the app, as DevTools sends it: Cmd+V on a Mac (D582).
   * Which one is asked of the window once per connection.
   */
  async function pressPaste(link) {
    if (link.mac === undefined) {
      const reply = await link.call('Runtime.evaluate', { expression: 'navigator.platform', returnByValue: true });
      link.mac = /^Mac/i.test(String(reply.result?.result?.value ?? ''));
    }
    const modifiers = link.mac ? 4 : 2;
    for (const type of ['keyDown', 'keyUp']) {
      const reply = await link.call('Input.dispatchKeyEvent', { type, modifiers, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86 });
      if (reply.error) return reply.error.message ?? 'no answer';
    }
    return null;
  }

  /**
   * Paste (D582): the box's text in the app, where its cursor is, in one
   * click — set on the remote clipboard if it is not there yet, then Ctrl+V
   * pressed in the app.
   */
  clipPaste.addEventListener('click', async () => {
    if (bridge.off) { clipSay('Not supported on that PC', 'bad'); return; }
    if (!clipBox.value) { clipSay('Nothing to paste'); return; }
    const link = control();
    if (!link) { clipSay('The window is not connected', 'bad'); return; }
    await sendClip();
    if (bridge.dirty) return; // not set there: sendClip said why
    const failed = await pressPaste(link);
    clipSay(failed ? `Not pasted: ${failed}` : '✓ Pasted in the app', failed ? 'bad' : 'good');
  });

  /**
   * Keys in the app's frame (DevTools, same origin): after Ctrl+C or Ctrl+X
   * the remote clipboard is read again, twice, as the app may set it late.
   * A Ctrl+V while the box's text is still on its way is held, and sent once
   * it has arrived, as DevTools would have sent it; otherwise it is DevTools'.
   */
  function onFrameKey(event) {
    const mod = event.ctrlKey || event.metaKey;
    const key = String(event.key ?? '').toLowerCase();
    if (!mod || event.altKey) return;
    if (key === 'c' || key === 'x') {
      setTimeout(() => readClip({ fresh: true }), 400);
      setTimeout(() => readClip({ fresh: true }), 1_500);
      return;
    }
    if (key !== 'v' || !event.ctrlKey || !(bridge.dirty || bridge.sending)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    sendClip().then(async () => {
      const link = control();
      if (!link) return;
      for (const type of ['keyDown', 'keyUp']) {
        await link.call('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86 });
      }
    });
  }
  frame.addEventListener('load', () => {
    try { frame.contentWindow.addEventListener('keydown', onFrameKey, true); } catch { /* not this origin: DevTools' keys alone */ }
  });

  /* ---------- two fingers on the picture scroll the app (D626) ---------- */
  /*
   * The screencast passes on the mouse and its wheel, and a touch screen has
   * no wheel: a tap clicked in the app, and nothing scrolled it. Two fingers
   * dragged are sent as the wheel, turned between them, as far as they moved.
   * One finger is DevTools' as before, and so is every other part of it,
   * which scrolls by itself.
   */
  const PICTURE = '.screencast-canvas-container'; // DevTools' name for it
  const SCROLL_WAIT_MS = 120;
  /** The scroll going on: the fingers' middle in the frame, the picture, and how far not sent yet. */
  let scrolling = null;
  let scrollSending = false;

  const pictureAt = (event) => event.composedPath?.().find((n) => n.matches?.(PICTURE))?.querySelector('canvas') ?? null;

  function middleOf(touches) {
    const [a, b] = touches;
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  }

  /** The window's own size, in the pixels input is given in: its CSS size by its zoom. */
  async function windowSize(link) {
    const [size, metrics] = await Promise.all([
      link.call('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true }),
      link.call('Page.getLayoutMetrics'),
    ]);
    const [width, height] = size.result?.result?.value ?? [];
    const zoom = Number(metrics.result?.cssVisualViewport?.zoom) || 1;
    return width > 0 && height > 0 ? { width: width * zoom, height: height * zoom } : null;
  }

  /** What the fingers moved, sent on: one at a time, what moved meanwhile going with the next. */
  async function sendScroll() {
    if (scrollSending) return;
    scrollSending = true;
    try {
      let s = scrolling;
      while (s && (s.dx || s.dy)) {
        const link = control();
        const size = link && await s.size;
        const box = s.canvas.getBoundingClientRect();
        if (!size || !box.width || !box.height) return;
        const across = size.width / box.width;
        const down = size.height / box.height;
        const { dx, dy } = s;
        s.dx = 0;
        s.dy = 0;
        const at = (value, most) => Math.min(Math.max(Math.round(value), 0), Math.floor(most) - 1);
        // Not held up by a window that is slow to answer.
        await Promise.race([pause(SCROLL_WAIT_MS), link.call('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: at((s.x - box.left) * across, size.width),
          y: at((s.y - box.top) * down, size.height),
          deltaX: -dx * across,
          deltaY: -dy * down,
        })]);
        // A scroll the fingers have left is sent to its end before the next.
        if (!s.dx && !s.dy) s = scrolling;
      }
    } finally {
      scrollSending = false;
    }
  }

  function onFrameTouch(event) {
    const two = event.touches.length === 2;
    if (event.type === 'touchstart') {
      const canvas = two ? pictureAt(event) : null;
      if (!canvas) { scrolling = null; return; }
      const link = control();
      scrolling = { ...middleOf(event.touches), canvas, dx: 0, dy: 0, size: link ? windowSize(link) : null };
    }
    if (!scrolling) return;
    // Not a pinch of the page, nor a click once they lift.
    if (event.cancelable) event.preventDefault();
    if (!two) {
      if (event.type !== 'touchmove') scrolling = null;
      return;
    }
    if (event.type !== 'touchmove') return;
    const to = middleOf(event.touches);
    scrolling.dx += to.x - scrolling.x;
    scrolling.dy += to.y - scrolling.y;
    Object.assign(scrolling, to);
    sendScroll();
  }
  frame.addEventListener('load', () => {
    try {
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
        frame.contentWindow.addEventListener(type, onFrameTouch, { capture: true, passive: false });
      }
      // The browser must not take the fingers for its own pan or pinch first.
      const style = frame.contentDocument.createElement('style');
      style.textContent = `${PICTURE} { touch-action: none; }`;
      frame.contentDocument.head.append(style);
    } catch { /* not this origin */ }
  });

  /* ---------- the Input Sender, the bar's other mode (D582) ---------- */
  /*
   * A box of its own, apart from the clipboard: typed on this PC, so any
   * language and its input method work, and Send writes the text where the
   * app's cursor is (`Input.insertText`), as if typed there. Neither PC's
   * clipboard is read or set. Enter is a new line; Ctrl+Enter sends.
   */
  const SEND_MAX_BYTES = 1024 * 1024;
  const sendBox = $('sendBox');
  const sendState = $('sendState');
  const sendGo = $('sendGo');
  const clipMode = $('clipMode');
  const clipBar = $('clipbar');
  let sending = false;

  function sendSay(text, tone = '') {
    sendState.textContent = text;
    sendState.title = text;
    sendState.dataset.tone = tone;
  }

  async function sendText() {
    if (sending) return;
    const text = sendBox.value;
    if (!text) { sendSay('Nothing to send'); return; }
    if (new TextEncoder().encode(text).length > SEND_MAX_BYTES) { sendSay('Over 1 MB: not sent', 'bad'); return; }
    const link = control();
    if (!link) { sendSay('The window is not connected', 'bad'); return; }
    sending = true;
    sendGo.disabled = true;
    sendSay('Sending…');
    try {
      const reply = await link.call('Input.insertText', { text });
      if (reply.error) { sendSay(`Not sent: ${reply.error.message ?? 'no answer'}`, 'bad'); return; }
      // Typed into meanwhile: what was added after stays.
      sendBox.value = sendBox.value === text ? '' : sendBox.value;
      sendSay(`✓ Sent ${text.length.toLocaleString('en-US')} character${text.length === 1 ? '' : 's'}`, 'good');
    } finally {
      sending = false;
      sendGo.disabled = false;
    }
  }

  sendGo.addEventListener('click', sendText);
  sendBox.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
    event.preventDefault();
    sendText();
  });
  sendBox.addEventListener('input', () => { if (sendState.dataset.tone) sendSay(''); });

  /** Remote clipboard or Input Sender: the label switches, and the choice is remembered. */
  function showBar() {
    const input = view.bar === 'input';
    clipBar.dataset.mode = view.bar;
    clipMode.querySelector('.label').textContent = input ? 'Input Sender' : 'Remote clipboard';
    clipMode.title = input
      ? 'Input Sender: type here, and Send writes it where the app\'s cursor is, without the clipboard. Click for Remote clipboard.'
      : 'Remote clipboard: the clipboard of the PC the app runs on. Click for Input Sender.';
    clipMode.setAttribute('aria-pressed', String(input));
  }
  clipMode.addEventListener('click', () => {
    // Leaving the clipboard: an edit not yet sent goes now, as on a blur.
    if (view.bar === 'clipboard') sendClip();
    view.bar = view.bar === 'input' ? 'clipboard' : 'input';
    remember();
    showBar();
    if (view.bar === 'input') sendBox.focus();
    else readClip({ fresh: true });
  });
  showBar();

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
  readClip({ fresh: true });
  setInterval(readClip, CLIP_POLL_MS);
  document.addEventListener('visibilitychange', () => readClip({ fresh: true }));
  window.addEventListener('pagehide', () => ctl?.close());
})();
