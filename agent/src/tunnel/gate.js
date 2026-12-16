import { createHmac } from 'node:crypto';

import { safeEqual } from '../token.js';
import { DIAGRAM_FILES } from '../web/routes.js';

/**
 * Who gets past the tunnel's listener (D649), before the agent's app sees
 * anything.
 *
 * The web panel's login locks for good after five wrong passwords, and a
 * tunnel's hostname can be found by anyone. So the login is not shown to a
 * stranger at all: `/open/<secret>` leaves a cookie in the browser, and
 * without it every address is a bare 404, the login's too.
 *
 * Two things are let by without the cookie:
 *   - `/api/…` with the agent's own token, which a program sends and which is
 *     checked here. The aida password is not taken for `/api/` through a
 *     tunnel: a wrong one would count towards the lock.
 *   - the diagram frame's three files, asked for by a sandboxed frame that
 *     can send no cookie (D327), and holding nothing private.
 */

export const LINK_COOKIE = 'aida_link';
const LINK_DAYS = 180;

const OPEN = /^\/open\/([A-Za-z0-9_-]{16,128})\/?$/;
const API = /^\/api(\/|$)/i;

/** What the cookie holds: worked out from the secret, so it ends with it, and is not it. */
export const linkCookie = (secret) => createHmac('sha256', secret).update('aida tunnel link').digest('base64url');

function cookieOf(req) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx !== -1 && part.slice(0, idx).trim() === LINK_COOKIE) return part.slice(idx + 1).trim();
  }
  return null;
}

const isDiagramFile = (path) => Object.hasOwn(DIAGRAM_FILES, path.replace(/^\/ext\/v-[0-9a-f]{6,64}\//, '/ext/'));

/**
 * `{ pass: true, kind }`, `{ link: secret, kind }` for the secret link itself,
 * or `null`: the bare 404. `secrets` is the running tunnels', by kind.
 */
export function admit(req, { secrets, token }) {
  let path;
  try {
    path = new URL(req.url, 'http://tunnel').pathname;
  } catch {
    return null;
  }
  const running = Object.entries(secrets).filter(([, secret]) => secret);

  const open = OPEN.exec(path);
  if (open) {
    if (req.method !== 'GET') return null;
    const found = running.find(([, secret]) => safeEqual(open[1], secret));
    return found ? { link: found[1], kind: found[0] } : null;
  }

  if (API.test(path)) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    return bearer && safeEqual(bearer, token) ? { pass: true, kind: null } : null;
  }

  const cookie = cookieOf(req);
  const holder = cookie && running.find(([, secret]) => safeEqual(cookie, linkCookie(secret)));
  if (holder) return { pass: true, kind: holder[0] };
  if ((req.method === 'GET' || req.method === 'HEAD') && isDiagramFile(path)) return { pass: true, kind: null };
  return null;
}

/**
 * The link's answer: the cookie, and a page that goes on to the panel. A page
 * rather than a redirect, because the login's session cookie is
 * `SameSite=Strict`: on a redirect from a link opened out of a chat or a mail
 * the browser would leave it off, and a signed-in browser would see the login.
 */
export function sendLink(res, secret) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'set-cookie': `${LINK_COOKIE}=${linkCookie(secret)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${LINK_DAYS * 24 * 60 * 60}`,
  });
  res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>AIDA</title><p><a href="/">Open AIDA</a></p>');
}
