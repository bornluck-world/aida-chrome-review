import { safeEqual } from '../token.js';

/**
 * Bearer auth (§6.2). The token is the primary control: a localhost port that
 * runs PowerShell must be unusable by anything that hasn't been paired, and an
 * unguessable header is what stops a random local process from driving it.
 */
export function requireAuth(ctx) {
  return function auth(req, res, next) {
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());

    if (!match) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'missing_bearer_token' });
    }
    if (!safeEqual(match[1], ctx.token)) {
      return res.status(401).json({ error: 'invalid_token' });
    }

    req.aidaAuthenticated = true;
    return next();
  };
}
