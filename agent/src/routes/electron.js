import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

import { Router } from 'express';

import {
  ELECTRON_PREFIX, allowedPorts, devtoolsFile, fetchFile, listTargets, portAllowed, portOf, probePort,
} from '../electron/debug.js';
import {
  CLOSE_WAIT_MS, EntryError, START_WAIT_MS, closeProgram, launch, parseEntry, programName, readApps, waitForPort, writeApps,
} from '../electron/apps.js';
import { restoreWindow } from '../electron/windows.js';
import { CLIPBOARD_MAX_BYTES, sharedClipboard } from '../electron/clipboard.js';
import { webPage } from '../web/routes.js';
import { sendMaybeGzipped } from '../web/gzip.js';
import { hasPassword } from '../web/password.js';
import { log } from '../logger.js';

/**
 * `/electron/<port>` (D503): an app's DevTools, opened from a browser on the
 * LAN or Tailscale. The socket half is `electron/debug.js`.
 *
 * Mounted before the token checks, like the panel's own pages, and checks
 * the web panel's session itself: a browser opens these by navigating, and a
 * navigation carries the cookie, never the token. Signed out, a page answers
 * with the login page, which reloads it once signed in; a DevTools file, 401.
 */

const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = `
  :root { --bg: #f6f7f9; --fg: #1d2129; --muted: #5d6573; --bad: #c0392b; --card: #fff; --line: #d6dae2; --accent: #2f6fed; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #14161a; --fg: #e6e8ec; --muted: #9aa1ad; --bad: #ff7b6e; --card: #1c1f25; --line: #343a45; --accent: #5b8cff; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
  main { max-width: 860px; margin: 0 auto; display: grid; gap: 16px; }
  h1 { margin: 0; font-size: 18px; }
  h2 { margin: 0 0 6px; font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
  .sub, .muted { color: var(--muted); font-size: 13px; margin: 0; }
  .bad { color: var(--bad); }
  ul { list-style: none; margin: 0; padding: 0; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
  li { padding: 10px 12px; border-top: 1px solid var(--line); display: grid; gap: 2px; min-width: 0; }
  li:first-child { border-top: 0; }
  .row { display: flex; gap: 10px; align-items: baseline; min-width: 0; }
  .row strong { overflow-wrap: anywhere; }
  .url { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  a { color: var(--accent); }
  .open { white-space: nowrap; font-weight: 600; }
  .plain { white-space: nowrap; font-size: 12px; }
  code { font-size: 12px; }
`;

/* ---------- the viewer, /electron/<port>/inspect/<id> (D506) ---------- */

const VIEWER_DIR = new URL('../electron/viewer/', import.meta.url);
const BALLOON_CSS = readFileSync(new URL('balloon.css', VIEWER_DIR), 'utf8');
const VIEWER_JS = readFileSync(new URL('viewer.js', VIEWER_DIR), 'utf8');

const VIEWER_STYLE = `
  :root { --bar: #f1f3f6; --fg: #1d2129; --muted: #5d6573; --line: #d6dae2; --tab: #e3e6eb; --tab-on: #fff; --accent: #2f6fed; --stage: #fff; --good: #1e8e3e; --bad: #c0392b; }
  @media (prefers-color-scheme: dark) {
    :root { --bar: #1c1f25; --fg: #e6e8ec; --muted: #9aa1ad; --line: #343a45; --tab: #272b33; --tab-on: #3a404b; --accent: #5b8cff; --stage: #202124; --good: #4cc274; --bad: #ff7b6e; }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--stage); color: var(--fg); font: 13px/1.4 system-ui, sans-serif; overflow: hidden; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 6px 8px; background: var(--bar); border-bottom: 1px solid var(--line); }
  .back { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 6px; color: var(--fg); text-decoration: none; font-size: 16px; }
  .back:hover { background: var(--tab); }
  .tabs { flex: 1 1 240px; min-width: 0; display: flex; gap: 4px; overflow-x: auto; scrollbar-width: thin; }
  .tab { flex: none; height: 30px; padding: 0 12px; border: 1px solid transparent; border-radius: 6px; background: var(--tab); color: var(--fg); font: inherit; white-space: nowrap; cursor: pointer; }
  .tab:hover { border-color: var(--line); }
  .tab[aria-selected="true"] { background: var(--tab-on); border-color: var(--accent); font-weight: 600; }
  .tools { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
  .size { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); }
  .size input { width: 64px; height: 30px; padding: 0 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--stage); color: var(--fg); font: inherit; text-align: right; -moz-appearance: textfield; }
  .size input::-webkit-outer-spin-button, .size input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .size input[aria-invalid="true"] { border-color: var(--bad); outline-color: var(--bad); }
  .shown .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .shown[data-state="visible"] .dot { background: var(--good); }
  .shown[data-state="hidden"] { border-color: var(--bad); color: var(--bad); }
  .shown[data-state="hidden"] .dot { background: transparent; border: 1.5px solid var(--bad); }
  /* above the middle, where DevTools writes its own "The tab is inactive" */
  .away { position: absolute; top: 25%; left: 50%; transform: translate(-50%, -50%); display: grid; gap: 4px; padding: 16px 20px; border-radius: 10px; background: rgba(16,16,16,.88); color: #fff; text-align: center; z-index: 2; max-width: calc(100% - 32px); }
  .away[hidden] { display: none; }
  .tool { height: 30px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: var(--fg); font: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .tool:hover { background: var(--tab); }
  .tool[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
  .tool:disabled { opacity: .45; cursor: default; }
  .tool .icon { font-size: 14px; line-height: 1; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* clip, not hidden: DevTools focusing itself would scroll a hidden one sideways, its side back in view */
  .stage { position: relative; flex: 1; min-height: 0; overflow: clip; }
  .stage iframe { position: absolute; inset: 0 auto 0 0; height: 100%; width: 100%; border: 0; background: var(--stage); }
  .note { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); margin: 0; padding: 6px 12px; border-radius: 6px; background: rgba(16,16,16,.9); color: #fff; font-size: 12px; z-index: 2; max-width: calc(100% - 32px); }
  /* D555: the remote PC's clipboard, at the bottom */
  .clipbar { border-bottom: 0; border-top: 1px solid var(--line); flex-wrap: nowrap; align-items: center; }
  .clipbar .clip-mode { flex: none; }
  .clipbar .clip-mode .label { white-space: nowrap; }
  .clipbar[data-mode="input"] .clip-only, .clipbar[data-mode="clipboard"] .input-only { display: none; }
  .clipbar textarea { flex: 1 1 auto; min-width: 0; height: 44px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--stage); color: var(--fg); font: 12px/1.45 ui-monospace, Consolas, monospace; resize: none; }
  .clipbar textarea:disabled { opacity: .55; }
  .clip-state, .send-state { flex: none; max-width: 30%; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .clip-state[data-tone="good"], .send-state[data-tone="good"] { color: var(--good); }
  .clip-state[data-tone="bad"], .send-state[data-tone="bad"] { color: var(--bad); }
  #balloon { position: fixed; pointer-events: none; z-index: 20; --balloon-font-size: 12px; --balloon-border-radius: 6px; }
  @media (max-width: 560px) {
    .tool .label { display: none; }
    .tools { margin-left: 0; }
    .clip-state, .send-state { display: none; }
  }
`;

/** The viewer: the app's windows as tabs above its DevTools, which starts closed. */
function viewerPage(res, { port, id, app, page: frontPage, pages, csrf }) {
  // `<` escaped: a title saying `</script>` stays inside the JSON. The CSRF
  // token for Restore (D509) and the remote clipboard (D555), as the panel has it.
  const boot = JSON.stringify({ port, id, app, page: frontPage, pages, csrf }).replace(/</g, '\\u003c');
  res.status(200);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(app)}</title><style>${BALLOON_CSS}${VIEWER_STYLE}</style></head>
<body>
<header class="bar">
  <a class="back" href="${ELECTRON_PREFIX}/${port}" aria-label="All windows" title="All windows">←</a>
  <nav class="tabs" id="tabs" role="tablist" aria-label="Windows"></nav>
  <div class="tools">
    <button class="tool shown" id="shown" type="button" data-state="unknown"><span class="dot" aria-hidden="true"></span><span class="label">Checking</span></button>
    <span class="size" role="group" aria-label="Page size">
      <input id="width" type="number" inputmode="numeric" min="200" max="7680" step="1" value="1280" aria-label="Width" />
      <span aria-hidden="true">×</span>
      <input id="height" type="number" inputmode="numeric" min="200" max="4320" step="1" value="720" aria-label="Height" />
      <button class="tool" id="apply" type="button" aria-pressed="false"><span class="icon">⛶</span><span class="label">Apply</span></button>
    </span>
    <button class="tool" id="reset" type="button" title="The size back to the window's own, the boxes to 1280×720"><span class="icon">⟲</span><span class="label">Default</span></button>
    <button class="tool" id="devtools" type="button" aria-pressed="false" title="Open or close DevTools"><span class="icon">{ }</span><span class="label">DevTools</span></button>
  </div>
</header>
<div class="stage" id="stage"><iframe id="frame" title="DevTools"></iframe><p class="note" id="note" role="status" hidden></p>
  <div class="away" id="away" hidden><strong>The window is minimized or covered</strong><span>No live picture while it is. Press <em>Inactive</em> to bring it back.</span></div></div>
<footer class="bar clipbar" id="clipbar" data-mode="clipboard">
  <button class="tool clip-mode" id="clipMode" type="button" title="Remote clipboard: the clipboard of the PC the app runs on. Click for Input Sender."><span class="icon">⇄</span><span class="label">Remote clipboard</span></button>
  <textarea class="clip-only" id="clip" rows="2" spellcheck="false" autocomplete="off" placeholder="Reading the remote clipboard…" aria-label="Remote clipboard" aria-describedby="clipState"
    title="Text copied in the app shows here. Type or paste here, and Ctrl+V in the app, or Paste, pastes it."></textarea>
  <textarea class="input-only" id="sendBox" rows="2" spellcheck="false" autocomplete="off" aria-label="Input Sender" aria-describedby="sendState"
    placeholder="Type or paste here, in any language. Send (Ctrl+Enter) writes it where the app's cursor is."
    title="Not the clipboard: Send writes this text where the app's cursor is, as if typed there."></textarea>
  <span class="clip-state clip-only" id="clipState" role="status"></span>
  <span class="send-state input-only" id="sendState" role="status"></span>
  <button class="tool clip-only" id="clipCopy" type="button" title="Copy this text to this PC's clipboard"><span class="icon">⧉</span><span class="label">Copy</span></button>
  <button class="tool clip-only" id="clipPaste" type="button" title="Paste this text in the app, where its cursor is: put on the remote clipboard, then Ctrl+V there"><span class="icon">↧</span><span class="label">Paste</span></button>
  <button class="tool input-only" id="sendGo" type="button" title="Write this text where the app's cursor is (Ctrl+Enter). The clipboard is not used."><span class="icon">➤</span><span class="label">Send</span></button>
</footer>
<span id="balloon" aria-hidden="true" data-balloon-pos="down" data-balloon-break data-balloon-length="xlarge"></span>
<script type="application/json" id="boot">${boot}</script>
<script>${VIEWER_JS}</script>
</body></html>`);
}

function page(res, status, title, body) {
  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`);
}

/** Where the DevTools page connects: this address, as the browser reached it. */
function socketParam(req, port, id) {
  const secure = req.secure || String(req.get('x-forwarded-proto') ?? '').split(',')[0].trim() === 'https';
  return [secure ? 'wss' : 'ws', `${req.get('host')}${ELECTRON_PREFIX}/${port}/devtools/page/${id}`];
}

/** The app's windows, as the viewer's tabs: `{ id, title, url }`. */
const windowsOf = (targets) => targets.filter((t) => t.type === 'page').map(({ id, title, url }) => ({ id, title, url }));

const GROUPS = [
  ['Windows', (t) => t.type === 'page'],
  ['Frames', (t) => t.type === 'iframe'],
  ['Workers', (t) => /worker/.test(t.type)],
  ['Other', () => true],
];

export function electronPageRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;

  /** The session, or the answer for a browser without one (already sent). */
  const signedIn = (req, res, { asPage }) => {
    if (ctx.web?.sessionFor?.(req)) return true;
    if (!asPage) {
      res.status(401).json({ error: 'sign_in_required' });
    } else if (!hasPassword(home())) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).sendFile(webPage('unset.html'));
    } else {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(webPage('login.html'));
    }
    return false;
  };

  /**
   * `POST /electron/<port>/restore/<id>` (D509): that window restored and
   * brought forward by Windows, for the viewer's Inactive when the app
   * itself would not. The session and its CSRF token, as any state-changing
   * call; the title is the app's own for that window, never the request's.
   */
  router.post(`${ELECTRON_PREFIX}/:port/restore/:id`, async (req, res, next) => {
    try {
      const auth = ctx.web?.authenticate?.(req);
      if (auth?.rejected) return res.status(403).json({ error: auth.rejected });
      if (!auth?.ok) return res.status(401).json({ error: 'sign_in_required' });
      const port = portOf(req.params.port);
      if (!portAllowed(ctx, port)) return res.status(403).json({ error: 'port_not_allowed' });
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
      let targets;
      try {
        targets = await listTargets(port);
      } catch {
        return res.status(502).json({ error: 'upstream_unreachable', detail: `Nothing answers on port ${port}.` });
      }
      const target = targets.find((t) => t.id === req.params.id && t.type === 'page');
      if (!target) return res.status(404).json({ error: 'not_found', detail: 'That window is not open.' });
      const done = await (ctx.restoreWindow ?? restoreWindow)({ port, title: target.title });
      log.info('electron_window_restored', { port, ok: done.ok, error: done.error, wasMinimized: done.wasMinimized, remote: req.aidaRemote === true });
      if (!done.ok) return res.status(done.error === 'not_supported' ? 501 : 409).json({ error: done.error, detail: done.detail });
      return res.json({ restored: true, wasMinimized: done.wasMinimized === true });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * `GET` / `PUT /electron/<port>/clipboard` (D555): this PC's clipboard, as
   * text, for the viewer's bottom bar. The session and its CSRF token on
   * both: a read hands out whatever was copied here, a password included, so
   * it is asked for like a change. Never logged but by its length.
   */
  const clipboard = () => ctx.clipboard ?? (ctx.clipboard = sharedClipboard());
  const sameToken = (a, b) => {
    const x = Buffer.from(String(a ?? ''));
    const y = Buffer.from(String(b ?? ''));
    return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
  };
  /** Signed in, with the token, on an added port; else the answer is sent and null comes back. */
  const clipboardCaller = (req, res) => {
    const session = ctx.web?.sessionFor?.(req);
    if (!session) return res.status(401).json({ error: 'sign_in_required' }) && null;
    if (!sameToken(req.get('x-aida-csrf'), session.csrf)) return res.status(403).json({ error: 'csrf_failed' }) && null;
    const port = portOf(req.params.port);
    if (!portAllowed(ctx, port)) return res.status(403).json({ error: 'port_not_allowed' }) && null;
    res.setHeader('Cache-Control', 'no-store');
    return { port };
  };
  const clipboardFailed = (res, got) => res.status(got.error === 'not_supported' ? 501 : 502).json({ error: got.error, detail: got.detail });

  router.get(`${ELECTRON_PREFIX}/:port/clipboard`, async (req, res, next) => {
    try {
      if (!clipboardCaller(req, res)) return undefined;
      const got = await clipboard().read({ fresh: req.query.fresh === '1' });
      if (!got.ok) return clipboardFailed(res, got);
      if (got.text !== null && Buffer.byteLength(got.text, 'utf8') > CLIPBOARD_MAX_BYTES) {
        return res.json({ text: null, tooLarge: true });
      }
      return res.json({ text: got.text });
    } catch (err) {
      return next(err);
    }
  });

  router.put(`${ELECTRON_PREFIX}/:port/clipboard`, async (req, res, next) => {
    try {
      const caller = clipboardCaller(req, res);
      if (!caller) return undefined;
      const text = req.body?.text;
      if (typeof text !== 'string' || text === '') return res.status(400).json({ error: 'text_required', detail: 'Only text, and not empty.' });
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > CLIPBOARD_MAX_BYTES) return res.status(413).json({ error: 'too_large', detail: 'At most 1 MB of text.' });
      const got = await clipboard().write(text);
      log.info('electron_clipboard_set', { port: caller.port, chars: text.length, ok: got.ok, error: got.error, remote: req.aidaRemote === true });
      if (!got.ok) return clipboardFailed(res, got);
      return res.json({ set: true });
    } catch (err) {
      return next(err);
    }
  });

  router.use(ELECTRON_PREFIX, async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).json({ error: 'not_found' });
    const m = /^\/(?:(\d{1,5})(?:\/(?:(devtools\/.*)|inspect\/([A-Za-z0-9._-]{1,128})|(pages)))?\/?)?$/.exec(req.path);
    if (!m) return res.status(404).json({ error: 'not_found' });
    const [, rawPort, rest, inspectId, pagesJson] = m;
    const asPage = !rest && !pagesJson;
    if (!signedIn(req, res, { asPage })) return undefined;

    try {
      // `/electron`: every port added, with what answers on each.
      if (!rawPort) {
        const ports = await Promise.all(allowedPorts(ctx).map(probePort));
        const rows = ports.map((p) => `<li><div class="row"><a class="open" href="${ELECTRON_PREFIX}/${p.port}">Port ${p.port}</a>
          <strong>${p.ok ? escape(p.app) : ''}</strong></div>
          <span class="${p.ok ? 'muted' : 'muted bad'}">${p.ok
            ? escape([p.electron ? `Electron ${p.electron}` : null, p.chrome ? `Chrome ${p.chrome}` : null, Number.isInteger(p.pages) ? `${p.pages} window${p.pages === 1 ? '' : 's'}` : null].filter(Boolean).join(' · '))
            : escape(p.detail)}</span></li>`).join('');
        return page(res, 200, 'Debugging Ports', `<h1>Debugging Ports</h1>
          <p class="sub">Apps started with <code>--remote-debugging-port</code>, added in the AIDA panel (Manage → Debugging Ports).</p>
          ${rows ? `<ul>${rows}</ul>` : '<p class="muted">None added yet.</p>'}`);
      }

      const port = portOf(rawPort);
      if (!portAllowed(ctx, port)) {
        if (!asPage) return res.status(403).json({ error: 'port_not_allowed' });
        return page(res, 403, 'Not a debug port', `<h1>Port ${escape(rawPort)} is not added</h1>
          <p class="sub">Only ports added in the AIDA panel (Manage → Debugging Ports) open here. <a href="${ELECTRON_PREFIX}">All debugging ports</a></p>`);
      }

      // `/electron/<port>/devtools/…`: the app's own DevTools, from its port.
      if (rest) {
        const file = devtoolsFile(rest.slice('devtools/'.length));
        if (!file) return res.status(404).json({ error: 'not_found' });
        let got;
        try {
          got = await fetchFile(port, file);
        } catch {
          return res.status(502).json({ error: 'upstream_unreachable', detail: `Nothing answers on port ${port}.` });
        }
        if (got.status !== 200) return res.status(got.status === 404 ? 404 : 502).json({ error: got.status === 404 ? 'not_found' : 'upstream_failed' });
        // Framed by DevTools itself at most; the panel's `DENY` would stop it.
        res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=600');
        return await sendMaybeGzipped(req, res, got.body, got.type);
      }

      // `/electron/<port>/pages`: the app's windows, for the viewer's tabs.
      if (pagesJson) {
        let targets;
        try {
          targets = await listTargets(port);
        } catch {
          return res.status(502).json({ error: 'upstream_unreachable', detail: `Nothing answers on port ${port}.` });
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ pages: windowsOf(targets) });
      }

      // `/electron/<port>`: the app's windows.
      const info = await probePort(port);
      if (!info.ok) {
        return page(res, 502, `Port ${port}`, `<h1>Nothing to open on port ${port}</h1>
          <p class="sub bad">${escape(info.detail)}</p>
          <p class="sub">Start the app with <code>--remote-debugging-port=${port}</code>, then reload. <a href="${ELECTRON_PREFIX}">All debugging ports</a></p>`);
      }
      const targets = await listTargets(port);

      // `/electron/<port>/inspect/<id>`: the viewer, on one of the app's windows.
      if (inspectId) {
        const pages = windowsOf(targets);
        const here = targets.find((t) => t.id === inspectId && t.type === 'page');
        if (!here) {
          return page(res, 404, 'Window closed', `<h1>That window is not open</h1>
            <p class="sub">It may have been closed or reloaded. <a href="${ELECTRON_PREFIX}/${port}">${escape(info.app)}'s windows</a></p>`);
        }
        log.info('electron_viewer_opened', { port, remote: req.aidaRemote === true });
        return viewerPage(res, { port, id: here.id, app: info.app, page: here.page, pages, csrf: ctx.web.sessionFor(req)?.csrf ?? null });
      }

      const sections = [];
      const left = [...targets];
      for (const [name, match] of GROUPS) {
        const mine = left.filter(match);
        for (const t of mine) left.splice(left.indexOf(t), 1);
        if (!mine.length) continue;
        const items = mine.map((t) => {
          const [scheme, where] = socketParam(req, port, t.id);
          const href = `${ELECTRON_PREFIX}/${port}/devtools/${t.page}?${new URLSearchParams({ [scheme]: where })}`;
          // A window opens in the viewer (D506); DevTools alone stays a link.
          const open = t.type === 'page'
            ? `<a class="open" href="${ELECTRON_PREFIX}/${port}/inspect/${escape(t.id)}" target="_blank" rel="noopener">Open</a>
              <a class="plain" href="${escape(href)}" target="_blank" rel="noopener">DevTools only</a>`
            : `<a class="open" href="${escape(href)}" target="_blank" rel="noopener">Open DevTools</a>`;
          return `<li><div class="row">${open}
            <strong>${escape(t.title || '(untitled)')}</strong></div><span class="url">${escape(t.url)}</span></li>`;
        }).join('');
        sections.push(`<section><h2>${name} · ${mine.length}</h2><ul>${items}</ul></section>`);
      }
      log.info('electron_targets_listed', { port, targets: targets.length, remote: req.aidaRemote === true });
      return page(res, 200, `${info.app} · port ${port}`, `<h1>${escape(info.app)}</h1>
        <p class="sub">Port ${port}${info.electron ? ` · Electron ${escape(info.electron)}` : ''}${info.chrome ? ` · Chrome ${escape(info.chrome)}` : ''} · <a href="${ELECTRON_PREFIX}">All debugging ports</a></p>
        ${sections.join('') || '<p class="muted">No windows to open.</p>'}`);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

/**
 * Manage → Debugging Ports (D505), behind the token or the session, from this
 * PC or anywhere signed in (the LAN, Tailscale): list, add, Start, Restart,
 * remove. An entry is a port alone, or a port with the program that serves it.
 *
 * Start and Restart run a program on this PC. Only one saved here, its path a
 * file that existed when it was added, never a path from the request that
 * starts it; and with no shell, so nothing in its arguments runs anything
 * else. Adding is open to the same sessions, by the user's choice: a session
 * signed in from the LAN can add a program and start it.
 */
export function debugPortRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;
  const startWait = () => ctx.electronStartWaitMs ?? START_WAIT_MS;
  const closeWait = () => ctx.electronCloseWaitMs ?? CLOSE_WAIT_MS;

  const row = async (app) => ({ ...app, name: programName(app.path), ...(await probePort(app.port)) });
  const list = async () => ({ ports: await Promise.all(readApps(home()).map(row)), agentPort: ctx.config.port });
  const find = (req, res) => {
    const port = portOf(req.params.port);
    const app = port ? readApps(home()).find((a) => a.port === port) : null;
    if (!app) res.status(404).json({ error: 'not_found', detail: `Port ${req.params.port} is not added.` });
    return app;
  };
  const noPath = (res, app) => res.status(409).json({
    error: 'no_path', detail: `Port ${app.port} was added without a program, so there is nothing to start. Remove it and add it with the path.`,
  });
  /** Started: then waited for, up to `startWait()`. */
  const startAndWait = async (app) => {
    const { pid } = await launch(app);
    const got = await waitForPort(app.port, probePort, startWait());
    return { pid, answered: got.ok === true };
  };
  const by = (req) => (req.aidaRemote === true ? 'remote' : 'local');

  router.get('/debug-ports', async (_req, res) => res.json(await list()));

  router.post('/debug-ports', async (req, res) => {
    let entry;
    try {
      entry = parseEntry(req.body ?? {}, { ownPort: ctx.config.port, taken: readApps(home()).map((a) => a.port) });
    } catch (err) {
      if (err instanceof EntryError) return res.status(400).json({ error: err.code, detail: err.message });
      throw err;
    }
    writeApps(home(), [...readApps(home()), entry]);
    log.info('electron_port_added', { port: entry.port, program: programName(entry.path), by: by(req) });
    return res.json(await list());
  });

  router.post('/debug-ports/:port/start', async (req, res) => {
    const app = find(req, res);
    if (!app) return undefined;
    if (!app.path) return noPath(res, app);
    const now = await probePort(app.port);
    if (now.ok) {
      return res.status(409).json({ error: 'already_running', detail: `Port ${app.port} already answers (${now.app}). Open it, or Restart.` });
    }
    let done;
    try {
      done = await startAndWait(app);
    } catch (err) {
      log.warn('electron_app_start_failed', { port: app.port, message: err?.message });
      return res.status(502).json({ error: 'start_failed', detail: `Could not start ${programName(app.path)}: ${err?.message ?? 'unknown error'}` });
    }
    log.info('electron_app_started', { port: app.port, program: programName(app.path), answered: done.answered, by: by(req) });
    return res.json({
      ...(await list()),
      said: {
        port: app.port,
        answered: done.answered,
        text: done.answered
          ? `Started ${programName(app.path)}; it answers on ${app.port}.`
          : `Started ${programName(app.path)}, but nothing answers on ${app.port}. If it was already open without the flag, it only brought that window forward: Restart closes it and starts it again.`,
      },
    });
  });

  router.post('/debug-ports/:port/restart', async (req, res) => {
    const app = find(req, res);
    if (!app) return undefined;
    if (!app.path) return noPath(res, app);
    let closed;
    try {
      closed = await closeProgram(app.path, { waitMs: closeWait() });
    } catch (err) {
      log.warn('electron_app_restart_failed', { port: app.port, message: err?.message });
      return res.status(502).json({ error: 'close_failed', detail: err?.message ?? 'Could not close it.' });
    }
    let done;
    try {
      done = await startAndWait(app);
    } catch (err) {
      log.warn('electron_app_restart_failed', { port: app.port, closed: closed.found, message: err?.message });
      return res.status(502).json({ error: 'start_failed', detail: `Closed ${closed.found}, but could not start ${programName(app.path)}: ${err?.message ?? 'unknown error'}` });
    }
    log.info('electron_app_restarted', { port: app.port, program: programName(app.path), closed: closed.found, forced: closed.forced, answered: done.answered, by: by(req) });
    const name = programName(app.path);
    const closedWords = closed.found
      ? `Closed ${closed.found} ${name} process${closed.found === 1 ? '' : 'es'}${closed.forced ? ` (${closed.forced} by force)` : ''}`
      : `${name} was not running`;
    return res.json({
      ...(await list()),
      said: {
        port: app.port,
        answered: done.answered,
        closed: closed.found,
        forced: closed.forced,
        text: `${closedWords}; started it again${done.answered ? `, and it answers on ${app.port}.` : `, but nothing answers on ${app.port} yet.`}`,
      },
    });
  });

  router.delete('/debug-ports/:port', async (req, res) => {
    const port = portOf(req.params.port);
    if (!port) return res.status(400).json({ error: 'invalid_port', detail: 'A port is a whole number from 1 to 65535.' });
    writeApps(home(), readApps(home()).filter((a) => a.port !== port));
    log.info('electron_port_removed', { port, by: by(req) });
    return res.json(await list());
  });

  return router;
}
