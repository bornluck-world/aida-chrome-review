/**
 * Origin control (§6.4, §6.5).
 *
 * The rule that matters: **a browser always sends `Origin` on a cross-origin
 * request.** So if `Origin` is present it must be on the allowlist; if it is
 * absent the caller is not a web page (curl, an MCP stdio client, a native
 * tool) and cannot be the cross-site attacker this guards against. Those
 * callers are still gated by the bearer token.
 *
 * This is deliberately *not* "reject when Sec-Fetch-Site is cross-site" —
 * extension service workers and non-browser clients populate that header
 * inconsistently, and building the control on it produces both false
 * rejections and a false sense of coverage.
 */
export function originGuard(ctx, { allowUnpaired = false } = {}) {
  return function origin(req, res, next) {
    const origin = req.get('origin');

    if (!origin) {
      req.aidaOrigin = null;
      return next();
    }

    if (isSameOrigin(req, origin)) {
      // The web panel, opened at whatever address reached it — 127.0.0.1, a
      // Tailscale IP, a MagicDNS name. Same-origin needs no CORS grant, so none
      // is sent. This lets a DNS-rebinding page through *this* check, and that
      // is safe only because of what follows: it still needs the token, or a
      // session cookie, which is host-only and SameSite=Strict and so is never
      // sent to the rebinding page's name (D210).
      req.aidaOrigin = origin;
      return next();
    }

    if (isAllowed(ctx, origin, allowUnpaired)) {
      // Echo exactly — never reflect an arbitrary Origin, never wildcard.
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      req.aidaOrigin = origin;
      return next();
    }

    return res.status(403).json({ error: 'origin_not_allowed' });
  };
}

/** `Origin` names the very host this request was sent to. */
export function isSameOrigin(req, origin) {
  const host = req.get('host');
  if (!host) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host === host;
  } catch {
    return false;
  }
}

export function isAllowed(ctx, origin, allowUnpaired = false) {
  if (ctx.allowedOrigins().includes(origin)) return true;
  // During the pairing window any extension may introduce itself; the origin
  // that succeeds gets pinned, and every later request is checked against it.
  if (allowUnpaired && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return true;
  return false;
}
