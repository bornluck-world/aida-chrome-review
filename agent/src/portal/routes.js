import { Router } from 'express';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { safeEqual } from '../token.js';
import { log } from '../logger.js';
import { REPOSITORY_ROOT } from '../config.js';

const here = dirname(fileURLToPath(import.meta.url));

const SESSION_COOKIE = 'aida_session';
const CSRF_HEADER = 'x-aida-csrf';
const SESSION_TTL_MS = 12 * 60 * 60_000;

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

/**
 * The portal is a second front-end for the same human (D3). It is served from
 * the agent's own origin, so it needs no CORS grant — but a cookie session
 * introduces CSRF, which a bearer-only API did not have. Hence the paired
 * CSRF token, `SameSite=Strict`, and the origin check still sitting in front.
 */
export function createPortal(ctx) {
  const sessions = new Map(); // id → { csrf, expires }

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

  /** Resolve a cookie session, enforcing CSRF on anything state-changing. */
  function authenticate(req) {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!id) return null;
    const session = sessions.get(id);
    if (!session || session.expires < Date.now()) return null;

    const safeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    if (!safeMethod && !safeEqual(req.get(CSRF_HEADER) ?? '', session.csrf)) {
      return { rejected: 'csrf_failed' };
    }
    return { ok: true };
  }

  const router = Router();

  router.use('/portal/assets', express.static(join(here, 'public'), { index: false }));

  // Third-party CSS is vendored once, under extension/vendor/, and served from
  // there rather than copied. The extension is the constrained consumer — an
  // extension page can only load resources inside its own package — so that is
  // where the single copy has to live; the agent has no such limit and can
  // reach across. Read-only static, no index, so it exposes nothing but the
  // files themselves. If the agent is ever shipped without the extension
  // directory this 404s and the portal simply loses its tooltips.
  router.use(
    '/portal/vendor',
    express.static(join(REPOSITORY_ROOT, 'extension', 'vendor'), { index: false }),
  );

  router.get('/', (req, res) => {
    res.sendFile(join(here, 'public', 'index.html'));
  });

  router.post('/portal/login', (req, res) => {
    if (!safeEqual(req.body?.token ?? '', ctx.token)) {
      log.warn('portal_login_rejected', { origin: req.aidaOrigin ?? null });
      return res.status(401).json({ error: 'invalid_token' });
    }
    const { id, csrf } = issue();
    res.setHeader(
      'set-cookie',
      // No `Secure`: loopback http only. HttpOnly keeps the session out of
      // reach of any script; SameSite=Strict is the first CSRF layer.
      `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    );
    log.info('portal_login');
    res.json({ ok: true, csrf });
  });

  router.post('/portal/logout', (req, res) => {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (id) sessions.delete(id);
    res.setHeader('set-cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  return { router, authenticate, sessionCount: () => sessions.size };
}

export { SESSION_COOKIE, CSRF_HEADER };
