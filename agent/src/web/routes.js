import { Router } from 'express';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { safeEqual } from '../token.js';
import { log } from '../logger.js';
import { REPOSITORY_ROOT } from '../config.js';
import { passwordStatus, hasPassword, setPassword, clearPassword, verifyPassword } from './password.js';

const here = dirname(fileURLToPath(import.meta.url));
const EXTENSION = join(REPOSITORY_ROOT, 'extension');

const SESSION_COOKIE = 'aida_session';
const CSRF_HEADER = 'x-aida-csrf';
const SESSION_TTL_MS = 12 * 60 * 60_000;

// Consecutive failures before the login locks, and how long the first lock
// lasts. Each further lock doubles, to the cap.
const FAILURES_BEFORE_LOCK = 5;
const FIRST_LOCK_MS = 60_000;
const MAX_LOCK_MS = 15 * 60_000;

/**
 * The parts of the extension the served panel needs, and nothing else. Not the
 * manifest, not the worker, not the options page: the served copy is the side
 * panel alone, and a directory listing of the whole extension is not a feature.
 */
const EXTENSION_DIRS = ['sidepanel', 'lib', 'vendor', 'web'];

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
export function panelHtml({ csrf, remote = false, source = readFileSync(join(EXTENSION, 'sidepanel', 'index.html'), 'utf8') }) {
  // The viewport is the web copy's alone: a side panel has no viewport to
  // declare, and a phone without one lays the page out 980px wide and shrinks
  // it. Zoom is locked by decision (D215), which also stops iOS zooming in on
  // a focused field. `resizes-content` has Android shrink the page for the
  // keyboard, so the composer stays above it; iOS is handled in the shim.
  const viewport = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';
  /*
   * Whether this reader is somewhere other than the agent's own machine.
   *
   * Sent because the page cannot work it out: `location.hostname` is what was
   * typed, and somebody at the machine may well type its LAN address. The
   * socket's address is the real answer and only the agent has it — the same
   * basis `remoteGuard` uses, and for the same reason.
   *
   * What it changes is small and is the shim's business: a subscription's
   * Connect and Sign out are hidden, because every provider's OAuth callback
   * goes to loopback and from another device that is the device itself.
   * Absent rather than present-and-false, so nothing has to be escaped.
   */
  const remoteMeta = remote ? '\n    <meta name="aida-remote" content="1" />' : '';
  const head = `<head>\n    <base href="/ext/sidepanel/" />\n    <meta name="viewport" content="${viewport}" />\n    <meta name="aida-csrf" content="${attr(csrf)}" />${remoteMeta}`;
  const shim = '<script type="module" src="/ext/web/shim.js"></script>\n    <script type="module" src="panel.js"></script>';
  const out = source
    .replace(/<head>/i, head)
    .replace(/<script type="module" src="panel\.js"><\/script>/, shim);
  if (!out.includes('/ext/web/shim.js')) {
    // The panel without its shim calls `chrome.runtime` on a page that has
    // none and dies on its first message. Better to say so than to serve that.
    throw Object.assign(new Error('side panel markup changed; the shim could not be injected'), {
      code: 'panel_unservable',
    });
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
  const lock = { failures: 0, locks: 0, until: 0 };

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
    try {
      // `remoteGuard` has already settled this from the socket's address.
      res.type('html').send(panelHtml({ csrf: session.csrf, remote: req.aidaRemote === true }));
    } catch (err) {
      next(err);
    }
  });

  router.post('/web/login', (req, res) => {
    if (!hasPassword(home())) return res.status(503).json({ error: 'password_not_set' });

    const now = Date.now();
    if (lock.until > now) {
      return res.status(429).json({ error: 'login_locked', retryAfterMs: lock.until - now });
    }

    if (!verifyPassword(home(), req.body?.password)) {
      lock.failures += 1;
      // One line per failure, not per lock: a burst of these is exactly the
      // thing someone reading the log needs to see.
      log.warn('web_login_rejected', { failures: lock.failures, peer: req.socket.remoteAddress ?? null });
      if (lock.failures >= FAILURES_BEFORE_LOCK) {
        lock.failures = 0;
        lock.locks += 1;
        const ms = Math.min(FIRST_LOCK_MS * 2 ** (lock.locks - 1), MAX_LOCK_MS);
        lock.until = now + ms;
        log.warn('web_login_locked', { ms });
      }
      return res.status(401).json({ error: 'invalid_password' });
    }

    lock.failures = 0;
    lock.locks = 0;
    lock.until = 0;
    const { id, csrf } = issue();
    res.setHeader(
      'set-cookie',
      // No `Secure`: the panel is plain http, on loopback or over Tailscale's
      // own encrypted link. HttpOnly keeps the session out of reach of any
      // script; SameSite=Strict is the first CSRF layer.
      `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    );
    log.info('web_login', { peer: req.socket.remoteAddress ?? null });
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
  const needSession = (req, res, next) => (authenticate(req)?.ok ? next() : res.status(401).json({ error: 'sign_in_required' }));
  for (const dir of EXTENSION_DIRS) {
    router.use(`/ext/${dir}`, needSession, express.static(join(EXTENSION, dir), { index: false, fallthrough: false }));
  }
  router.get('/ext/ui.css', needSession, (req, res) => res.sendFile(join(EXTENSION, 'ui.css')));
  router.use('/ext', (req, res) => res.status(404).json({ error: 'not_found' }));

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
      const status = setPassword(home(), req.body?.password);
      const revoked = revokeAll();
      lock.failures = 0;
      lock.locks = 0;
      lock.until = 0;
      log.info('web_password_set', { revoked });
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
