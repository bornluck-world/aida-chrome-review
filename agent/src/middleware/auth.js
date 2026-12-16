import { safeEqual } from '../token.js';

/**
 * Authentication (§6.2).
 *
 * Two credentials, one gate:
 *   - `Authorization: Bearer <token>` — the extension and any non-browser
 *     client (curl, MCP over HTTP).
 *   - a web-panel session cookie — the side panel served by the agent, which
 *     additionally has to clear CSRF (see web/routes.js).
 *
 * The token remains the primary control: a localhost port that runs
 * PowerShell must be unusable by anything that hasn't been paired.
 */
export function requireAuth(ctx) {
  return function auth(req, res, next) {
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());

    if (match) {
      if (!safeEqual(match[1], ctx.token)) {
        return res.status(401).json({ error: 'invalid_token' });
      }
      req.aidaAuthenticated = 'token';
      return next();
    }

    const session = ctx.web?.authenticate(req);
    if (session?.rejected) {
      // A valid session with a missing or wrong CSRF token is the shape a
      // cross-site attempt takes — refuse loudly rather than falling through
      // to a generic 401.
      return res.status(403).json({ error: session.rejected });
    }
    if (session?.ok) {
      req.aidaAuthenticated = 'session';
      return next();
    }

    res.setHeader('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'missing_bearer_token' });
  };
}

/**
 * Behind `requireAuth`: the paired extension's alone, and refused for a web
 * panel's session wherever it signed in from. For the locks that session came
 * through: the web panel's password, and Manage → Tunnel (D650).
 */
export function tokenOnly(req, res, next) {
  if (req.aidaAuthenticated === 'token') return next();
  return res.status(403).json({ error: 'token_required' });
}
