import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { safeEqual } from '../token.js';
import { log } from '../logger.js';
import { REPOSITORY_ROOT } from '../config.js';
import {
  passwordStatus, hasPassword, setPassword, clearPassword, verifyPassword,
  isPasswordLocked, recordFailure, clearFailures, FAILURES_BEFORE_LOCK,
} from './password.js';
import { sendMaybeGzipped } from './gzip.js';
import { createFileServer, safeRelative } from './files.js';
import { viaTunnel } from '../middleware/remote.js';

const here = dirname(fileURLToPath(import.meta.url));
/** A page of the web panel's own (`login.html`, `unset.html`), for a route elsewhere that answers signed out as the panel does (D503). */
export const webPage = (name) => join(here, 'public', name);
const EXTENSION = join(REPOSITORY_ROOT, 'extension');

const SESSION_COOKIE = 'aida_session';
const CSRF_HEADER = 'x-aida-csrf';
const SESSION_TTL_MS = 12 * 60 * 60_000;

/**
 * The parts of the extension the served panel needs, and nothing else. Not the
 * manifest, not the worker, not the options page: the served copy is the side
 * panel alone, and a directory listing of the whole extension is not a feature.
 */
const EXTENSION_DIRS = ['sidepanel', 'lib', 'vendor', 'web', 'drawboard'];
/** The diagram frame's files, served to a frame that has no session (D327). */
export const DIAGRAM_FILES = {
  '/ext/sidepanel/mermaid-frame.html': 'sidepanel/mermaid-frame.html',
  '/ext/sidepanel/mermaid-frame.js': 'sidepanel/mermaid-frame.js',
  '/ext/vendor/mermaid.min.js': 'vendor/mermaid.min.js',
};

/**
 * The extension files' version (D481): a hash of every served file's path,
 * size and modification time, so any edit on disk gives a new one. The pages
 * put it in their file addresses (`/ext/v-<version>/…`), and a file asked for
 * under the version now in force may be kept by the browser without asking
 * again. Worked out at most once a second: a page load stats a few dozen
 * files.
 */
const VERSION_TTL_MS = 1_000;
let versionAt = 0;
let versionNow = null;

export function extensionVersion({ root = EXTENSION, now = Date.now() } = {}) {
  if (root === EXTENSION && versionNow && now - versionAt < VERSION_TTL_MS) return versionNow;
  const hash = createHash('sha256');
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const info = statSync(join(root, path));
        hash.update(`${path}\0${info.size}\0${Math.floor(info.mtimeMs)}\n`);
      }
    }
  };
  for (const dir of EXTENSION_DIRS) walk(dir);
  try {
    const info = statSync(join(root, 'ui.css'));
    hash.update(`ui.css\0${info.size}\0${Math.floor(info.mtimeMs)}\n`);
  } catch {
    // No ui.css: nothing to add.
  }
  const version = hash.digest('hex').slice(0, 12);
  if (root === EXTENSION) {
    versionNow = version;
    versionAt = now;
  }
  return version;
}

/** Where the pages' files are: under the version when there is one. */
const extPrefix = (version) => (version ? `/ext/v-${version}/` : '/ext/');

/** Kept for a year by the browser that asked, never by a cache between: it is behind the login. */
const KEEP = 'private, max-age=31536000, immutable';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    try {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      // A malformed cookie is somebody else's; it is not a reason to fail.
    }
  }
  return out;
}

/**
 * The HTML-attribute form of a value we generated ourselves. The CSRF token is
 * base64url and cannot contain any of these — escaped anyway, because "it
 * cannot happen" is the sentence that precedes every injection.
 */
function attr(value) {
  return String(value).replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c]));
}

/**
 * The real side panel, served from the agent's own origin (D210).
 *
 * The page is `extension/sidepanel/index.html` itself, rewritten on the way out
 * rather than copied: a `<base>` so its relative paths resolve under `/ext/`,
 * the session's CSRF token, and the shim that stands in for `chrome.*`. The
 * extension's own file is never edited for this, so the extension cannot drift
 * from what is served.
 */
export function panelHtml({ csrf, version = null, source = readFileSync(join(EXTENSION, 'sidepanel', 'index.html'), 'utf8') }) {
  // The viewport is the web copy's alone: a side panel has no viewport to
  // declare, and a phone without one lays the page out 980px wide and shrinks
  // it. Zoom is locked by decision (D215), which also stops iOS zooming in on
  // a focused field. `resizes-content` has Android shrink the page for the
  // keyboard, so the composer stays above it; iOS is handled in the shim.
  const viewport = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';
  // Under the version (D481): every relative address resolves under it, the
  // shim's and the panel's imports alike, so both share one copy of each
  // module and the browser keeps them all until a file changes.
  const prefix = extPrefix(version);
  const head = `<head>\n    <base href="${prefix}sidepanel/" />\n    <meta name="viewport" content="${viewport}" />\n    <meta name="aida-csrf" content="${attr(csrf)}" />`;
  const shim = `<script type="module" src="${prefix}web/shim.js"></script>\n    <script type="module" src="panel.js"></script>`;
  const out = source
    .replace(/<head>/i, head)
    .replace(/<script type="module" src="panel\.js"><\/script>/, shim);
  if (!out.includes(`${prefix}web/shim.js`)) {
    // The panel without its shim calls `chrome.runtime` on a page that has
    // none and dies on its first message. Better to say so than to serve that.
    throw Object.assign(new Error('side panel markup changed; the shim could not be injected'), {
      code: 'panel_unservable',
    });
  }
  return out;
}

/**
 * The drawboard (D440), `extension/drawboard/index.html` served as the panel
 * is: a `<base>` under `/ext/drawboard/`, the viewport, and the session's
 * CSRF token for the page's own calls.
 */
export function drawboardHtml({ csrf, version = null, source = readFileSync(join(EXTENSION, 'drawboard', 'index.html'), 'utf8') }) {
  // Zoom is the board's own (pinch on the canvas), so the page itself never zooms.
  const viewport = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';
  const head = `<head>
    <base href="${extPrefix(version)}drawboard/" />
    <meta name="viewport" content="${viewport}" />
    <meta name="aida-csrf" content="${attr(csrf)}" />`;
  const out = source.replace(/<head>/i, head);
  if (!out.includes('name="aida-csrf"')) {
    throw Object.assign(new Error('drawboard markup changed; the session could not be injected'), { code: 'board_unservable' });
  }
  return out;
}

/**
 * The web panel's session, login and pages.
 *
 * A cookie session introduces CSRF, which a bearer-only API did not have:
 * hence the paired CSRF token, `SameSite=Strict`, HttpOnly. The session is only
 * as good as the password behind it, so a session also stops counting the
 * moment no password is set, and setting or clearing one ends them all.
 */
export function createWeb(ctx) {
  const sessions = new Map(); // id → { csrf, expires }
  const home = () => ctx.config.home;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
  }, 60_000);
  sweep.unref?.();

  function issue() {
    const id = randomBytes(32).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    sessions.set(id, { csrf, expires: Date.now() + SESSION_TTL_MS });
    return { id, csrf };
  }

  function sessionOf(req) {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!id) return null;
    const session = sessions.get(id);
    if (!session || session.expires < Date.now()) return null;
    return session;
  }

  /** Resolve a cookie session, enforcing CSRF on anything state-changing. */
  function authenticate(req) {
    if (!hasPassword(home())) return null;
    const session = sessionOf(req);
    if (!session) return null;
    const safeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    if (!safeMethod && !safeEqual(req.get(CSRF_HEADER) ?? '', session.csrf)) {
      return { rejected: 'csrf_failed' };
    }
    return { ok: true };
  }

  function revokeAll() {
    const count = sessions.size;
    sessions.clear();
    return count;
  }

  const page = (name) => join(here, 'public', name);
  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

  /* ---------- public: pages, login ---------- */

  const router = Router();

  router.get('/', (req, res, next) => {
    noStore(res);
    if (!hasPassword(home())) return res.status(503).sendFile(page('unset.html'));
    const session = sessionOf(req);
    if (!session) return res.sendFile(page('login.html'));
    let html;
    try {
      html = panelHtml({ csrf: session.csrf, version: extensionVersion() });
    } catch (err) {
      return next(err);
    }
    // Gzipped (D480): the page is 80 KB of markup.
    return sendMaybeGzipped(req, res, html, 'html').catch(next);
  });

  /**
   * Sign in — or find the login locked (D248).
   *
   * Five wrong passwords in a row lock it, and nothing here unlocks it: no
   * timer, no restart, no waiting. The way back is to remove the password from
   * the extension's Options page and set one again, which is the one act this
   * lock is meant to insist on. The lock is read before the password is
   * checked, so a locked login costs an attacker nothing and gets them nothing.
   *
   * Sessions already signed in are deliberately left alone. Five guesses from a
   * stranger should not be a way to throw the owner off their own panel.
   */
  // The drawboard (D440): behind the same login as the panel. Signed out, the
  // login page, which reloads this address once signed in.
  router.get('/drawboard', (req, res, next) => {
    noStore(res);
    if (!hasPassword(home())) return res.status(503).sendFile(page('unset.html'));
    const session = sessionOf(req);
    if (!session) return res.sendFile(page('login.html'));
    let html;
    try {
      html = drawboardHtml({ csrf: session.csrf, version: extensionVersion() });
    } catch (err) {
      return next(err);
    }
    return sendMaybeGzipped(req, res, html, 'html').catch(next);
  });

  router.post('/web/login', (req, res) => {
    if (!hasPassword(home())) return res.status(503).json({ error: 'password_not_set' });

    // Through Manage → Tunnel (D649) the socket is cloudflared's, on this PC.
    const tunnel = viaTunnel(req);
    const peer = tunnel ? `tunnel ${tunnel}` : (req.socket.remoteAddress ?? null);
    if (isPasswordLocked(home())) {
      return res.status(403).json({ error: 'login_locked', failures: FAILURES_BEFORE_LOCK });
    }

    if (!verifyPassword(home(), req.body?.password)) {
      const after = recordFailure(home());
      // One line per failure, not per lock: a burst of these is exactly the
      // thing someone reading the log needs to see.
      log.warn('web_login_rejected', { failures: after.failures, remaining: after.remaining, peer });
      if (after.locked) {
        log.warn('web_login_locked', { failures: after.failures, peer });
        return res.status(403).json({ error: 'login_locked', failures: after.failures });
      }
      return res.status(401).json({ error: 'invalid_password', remaining: after.remaining });
    }

    clearFailures(home());
    const { id, csrf } = issue();
    res.setHeader(
      'set-cookie',
      // No `Secure`: the panel is plain http, on loopback or over Tailscale's
      // own encrypted link. HttpOnly keeps the session out of reach of any
      // script; SameSite=Strict is the first CSRF layer. A tunnel (D649) is
      // https, so there it is `Secure` too.
      `${SESSION_COOKIE}=${id}; HttpOnly;${tunnel ? ' Secure;' : ''} SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    );
    log.info('web_login', { peer });
    res.json({ ok: true });
  });

  router.post('/web/logout', (req, res) => {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (id) sessions.delete(id);
    res.setHeader('set-cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  // The extension files, behind the session. They are not secret — the same
  // code is in the repository — but serving them to someone who has not
  // signed in helps nobody and tells a scanner what is listening.

  // The Mermaid frame and the two scripts it loads (D327), without a session:
  // the frame is sandboxed to an origin of its own, and a request it makes
  // carries no cookie, so behind the session it could never load its library.
  // Nothing here is private — a page, the library, and the glue between them.
  // The page is the one thing on this server that may be framed, by the panel
  // alone, and only ever sandboxed.
  //
  // One handler for all of it (D480): each file gzipped once and kept, with an
  // ETag, in place of `express.static`.
  const diagram = new Set(Object.values(DIAGRAM_FILES));
  const files = createFileServer(EXTENSION);
  router.use('/ext', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).json({ error: 'not_found' });
    // `/ext/v-<version>/…` (D481): the same file, kept by the browser when the
    // version is the one in force. An older or unknown one is still served —
    // a page opened before an edit finishes loading — but asked about again.
    const versioned = /^\/v-([0-9a-f]{6,64})(\/.*)$/.exec(req.path);
    const target = safeRelative(EXTENSION, versioned ? versioned[2] : req.path);
    const served = target && (target.rel === 'ui.css' || (EXTENSION_DIRS.includes(target.rel.split('/')[0]) && target.rel.includes('/')));
    if (!served) return res.status(404).json({ error: 'not_found' });
    const headers = { 'Cache-Control': versioned && versioned[1] === extensionVersion() ? KEEP : 'no-cache' };
    if (diagram.has(target.rel)) {
      if (target.rel.endsWith('.html')) {
        headers['Content-Security-Policy'] = "sandbox allow-scripts; frame-ancestors 'self'";
        headers['X-Frame-Options'] = 'SAMEORIGIN';
      }
    } else if (!authenticate(req)?.ok) {
      return res.status(401).json({ error: 'sign_in_required' });
    }
    return files.send(req, res, target, headers).catch(next);
  });

  /* ---------- token-only: setting the password ---------- */

  /**
   * Mounted behind `requireAuth`, and refused for a cookie session: the
   * password is set from the paired extension, and a browser signed in with
   * the password must not be able to change the lock it came through.
   */
  const tokenRouter = Router();
  const tokenOnly = (req, res, next) => (req.aidaAuthenticated === 'token'
    ? next()
    : res.status(403).json({ error: 'token_required' }));

  tokenRouter.get('/web/password', tokenOnly, (req, res) => res.json(passwordStatus(home())));

  tokenRouter.post('/web/password', tokenOnly, (req, res) => {
    try {
      // A new password is a new record, so this is also the unlock: the
      // failures and the lock went out with the hash they were counted against.
      const wasLocked = isPasswordLocked(home());
      const status = setPassword(home(), req.body?.password);
      const revoked = revokeAll();
      log.info('web_password_set', { revoked, unlocked: wasLocked });
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: err.code ?? 'invalid_password', detail: err.message });
    }
  });

  tokenRouter.delete('/web/password', tokenOnly, (req, res) => {
    const status = clearPassword(home());
    const revoked = revokeAll();
    log.info('web_password_cleared', { revoked });
    res.json(status);
  });

  /**
   * The session behind a request's cookie, or null — for a caller that has to
   * check CSRF itself.
   *
   * `authenticate` cannot answer for a WebSocket. It reads `req.method`, and a
   * handshake is a GET, so it waves the token through as a safe method — and
   * unlike `fetch`, a WebSocket is not subject to CORS, so nothing else would
   * be standing in the way either. The socket therefore asks for the session
   * here and demands the CSRF token in the connection's first frame, which is
   * the only place a browser can still be made to prove it.
   */
  function sessionFor(req) {
    if (!hasPassword(home())) return null;
    return sessionOf(req);
  }

  return { router, tokenRouter, authenticate, sessionFor, revokeAll, sessionCount: () => sessions.size };
}

export { SESSION_COOKIE, CSRF_HEADER };
