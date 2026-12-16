/**
 * What a caller from another machine may reach (D210).
 *
 * With `host: "0.0.0.0"` the agent answers on every interface, so Tailscale,
 * the LAN and the Wi-Fi can all open a connection. Everything this agent was
 * built around assumed they could not, so a network caller gets **the web
 * panel and nothing else**:
 *
 *   - the panel's pages and its login, which are public by design;
 *   - the API, only on the cookie session that login issues;
 *   - the chat API under `/api/`, on the aida password or the bearer token,
 *     which it checks itself (D311) — the one place a token is taken from
 *     the network;
 *   - never the bearer token anywhere else — a token is the extension's and a CLI's
 *     credential, and neither is on another machine;
 *   - never pairing. The pairing code is eight characters, about 40 bits, with
 *     no rate limit of its own — guessable from anywhere on the network in the
 *     ten minutes it is open, and a successful guess is the token.
 *
 * Decided on the socket's address, not on a header: `Host`, `Origin` and
 * `X-Forwarded-For` are all the caller's to write. Two things only ever make
 * a caller more of a stranger, never less (`isRemote`, D649): having come in
 * through Manage → Tunnel's listener, and carrying a header Cloudflare puts
 * on what it forwards.
 */

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLoopback(address) {
  if (!address) return false;
  if (LOOPBACK.has(address)) return true;
  // The whole of 127/8 is loopback, in either notation.
  return /^(::ffff:)?127\./.test(address);
}

/**
 * Put by Manage → Tunnel's listener (D649) on each request it hands over:
 * which tunnel, or `true`. cloudflared connects from this PC, so the socket's
 * address alone would call everyone on the internet local.
 */
const VIA_TUNNEL = Symbol('aida tunnel');
export const markTunnel = (req, kind) => { req[VIA_TUNNEL] = kind ?? true; };
export const viaTunnel = (req) => req[VIA_TUNNEL] ?? null;

/**
 * Cloudflare's edge puts these on every request it forwards and a caller
 * cannot take them off, so a tunnel pointed at the agent's own port by
 * mistake is still a caller from elsewhere. A local program that sends one
 * only locks itself out.
 */
const EDGE_HEADERS = ['cf-ray', 'cf-connecting-ip', 'cdn-loop'];

/** Whether a request, or a WebSocket's handshake, comes from another machine. */
export function isRemote(req, peerAddress = (r) => r.socket.remoteAddress) {
  if (viaTunnel(req)) return true;
  if (EDGE_HEADERS.some((name) => req.headers?.[name] !== undefined)) return true;
  return !isLoopback(peerAddress(req));
}

/** The chat API, which checks the password or the token itself (`routes/api.js`). */
const isApi = (req) => req.path.startsWith('/api/');

/** Reachable without a session, by anyone. */
function isPublic(req) {
  if (req.method === 'GET' && req.path === '/') return true;
  // The drawboard (D440) is the panel's sibling: signed out, it answers with
  // the same login page, and signed in, its own; its calls stay behind the session.
  if (req.method === 'GET' && req.path === '/drawboard') return true;
  // An app's DevTools list (D503) and a window's viewer (D506), likewise: the
  // login page signed out. Its DevTools files, its tabs and the socket stay
  // behind the session.
  if (req.method === 'GET' && /^\/electron(\/\d{1,5}(\/inspect\/[A-Za-z0-9._-]{1,128})?)?\/?$/.test(req.path)) return true;
  if (req.method === 'POST' && (req.path === '/web/login' || req.path === '/web/logout')) return true;
  // The extension files answer 401 without a session on their own.
  return req.path.startsWith('/ext/');
}

/**
 * Refused to a network caller even with a session. Pairing and the password
 * are how the lock is made; the bridge and MCP are the extension's and the
 * local tools' channels, and a browser on another machine is neither. In any
 * case: Express matches `/MCP` to `/mcp`.
 */
const LOCAL_ONLY = [/^\/pair(\/|$)/i, /^\/web\/password(\/|$)/i, /^\/mcp(\/|$)/i, /^\/bridge(\/|$)/i, /^\/subs\/[^/]+\/callback(\/|$)/i];

/**
 * @param {object} ctx
 * @param {(req) => string|undefined} [peerAddress]  a seam for tests, which all
 *   connect over loopback; production reads the socket.
 */
export function remoteGuard(ctx, { peerAddress = (req) => req.socket.remoteAddress } = {}) {
  return function remote(req, res, next) {
    if (!isRemote(req, peerAddress)) {
      req.aidaRemote = false;
      return next();
    }
    req.aidaRemote = true;

    // The chat API checks its own keys, the token among them (D311).
    if (isApi(req)) return next();
    if (/^Bearer\s/i.test(req.get('authorization') ?? '')) {
      return res.status(403).json({ error: 'token_not_accepted_remotely' });
    }
    if (LOCAL_ONLY.some((pattern) => pattern.test(req.path))) {
      return res.status(403).json({ error: 'local_only' });
    }
    // Manage → Net Proxy (D588) and Manage → MCP (D613) are changed from any
    // signed-in panel (D621), as the rest of Manage is: no longer this PC's alone.
    if (isPublic(req)) return next();

    const session = ctx.web?.authenticate(req);
    if (session?.rejected) return res.status(403).json({ error: session.rejected });
    if (session?.ok) return next();
    return res.status(401).json({ error: 'sign_in_required' });
  };
}
