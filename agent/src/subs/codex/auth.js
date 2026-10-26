import { codexConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { deriveSubUserAgents } from '../user-agent.js';

const SUB_ID = 'codex';

export function authUrl({ redirectUri, config = {} } = {}) {
  const c = codexConfig(config);
  const params = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: c.scopes.join(' '),
  });
  return `${c.authUrl}?${params.toString()}`;
}

async function tokenRequest(c, body, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(c.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (!data.access_token && !data.refresh_token)) {
    const detail = data.error_description || data.error || `HTTP ${res.status}`;
    const err = new Error(`Codex token request failed: ${detail}`);
    err.code = 'oauth_failed';
    throw err;
  }
  return data;
}

function decodeJwt(tok) {
  try {
    const parts = String(tok || '').split('.');
    if (parts.length < 2) return null;
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function extractEmail(data = {}) {
  const idPayload = decodeJwt(data.id_token);
  if (idPayload?.email && typeof idPayload.email === 'string') return idPayload.email;
  const accessPayload = decodeJwt(data.access_token);
  if (accessPayload?.['https://api.openai.com/profile']?.email) {
    return accessPayload['https://api.openai.com/profile'].email;
  }
  if (accessPayload?.email && typeof accessPayload.email === 'string') return accessPayload.email;
  return data.email || null;
}

export async function exchangeCode({ code, redirectUri, config = {}, home, deps = {}, account = SUB_ID } = {}) {
  const c = codexConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }, deps);

  const refreshToken = data.refresh_token || data.access_token;
  const email = extractEmail(data);
  saveSub(account, {
    refreshToken,
    accessToken: data.access_token,
    accountId: data.account_id,
    email,
  // Recorded here because signing in is one of the two moments this value is
  // allowed to move. What the installed client says now is what this
  // subscription will present itself as until somebody presses Refresh — so a
  // VS Code update mid-session cannot quietly change who AIDA claims to be,
  // and a 403 about permission can be answered by editing this file.
    ...deriveSubUserAgents(SUB_ID, config),
  }, home ? { home } : {});
  cacheAccess(data.access_token || refreshToken, data.expires_in || 3600, home, account);
  return { email, expiresAt: expiryFrom(data.expires_in) };
}

const cachedByHome = new Map();
const SKEW_MS = 60_000;

/** Per home and per account (D344): two accounts of one type hold two tokens. */
function cacheKey(home, account = SUB_ID) {
  return `${home ? String(home) : '__default__'}|${account}`;
}

function expiryFrom(expiresIn) {
  return Date.now() + (Number(expiresIn) || 3600) * 1000;
}

function cacheAccess(token, expiresIn, home = null, account = SUB_ID) {
  cachedByHome.set(cacheKey(home, account), { token, expiresAt: expiryFrom(expiresIn) });
}

function getCached(home = null, account = SUB_ID) {
  const entry = cachedByHome.get(cacheKey(home, account));
  if (entry?.token && Date.now() < entry.expiresAt - SKEW_MS) {
    return entry.token;
  }
  return null;
}

/**
 * When a stored access token stops working, in ms — read from its own `exp`
 * claim. `null` for a token that states none (an opaque one, or an API key),
 * which is used as it is, as it always was.
 */
function tokenExpiry(token) {
  const exp = Number(decodeJwt(token)?.exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
}

/** One refresh at a time per home: a refresh token is spent by the first. */
const refreshing = new Map();

/**
 * The bearer for a Codex request, from `.aida/subs/codex.json` alone.
 *
 * The stored access token is used until its `exp` (less a minute); after that,
 * or when a 401 asks for `forceRefresh`, the stored refresh token buys a new
 * one, and both — the refresh token rotates — are written back to the same
 * file. Nothing is read from `~/.codex` here: that file seeds a record that
 * does not exist yet, and is not consulted after.
 */
export async function accessToken({ config = {}, home, deps = {}, forceRefresh = false, account = SUB_ID } = {}) {
  const cached = getCached(home, account);
  if (!forceRefresh && cached) return cached;

  if (forceRefresh) forgetAccess({ home, account });

  const stored = readSub(account, home ? { home } : {});
  if (!stored) {
    const err = new Error('Not signed in to Codex.');
    err.code = 'not_connected';
    throw err;
  }

  const expiresAt = tokenExpiry(stored.accessToken);
  const usable = stored.accessToken && (expiresAt === null || Date.now() < expiresAt - SKEW_MS);
  if (usable && !(forceRefresh && stored.refreshToken)) {
    const left = expiresAt === null ? 3600 : (expiresAt - Date.now()) / 1000;
    cacheAccess(stored.accessToken, Math.min(3600, left), home, account);
    const em = extractEmail({ access_token: stored.accessToken });
    if (em && stored.email !== em) {
      stored.email = em;
      saveSub(account, stored, home ? { home } : {});
    }
    return stored.accessToken;
  }

  if (!stored.accessToken && stored.apiKey) return stored.apiKey;

  if (stored.refreshToken) {
    const key = cacheKey(home, account);
    if (!refreshing.has(key)) {
      refreshing.set(key, refreshInto(stored, { config, home, deps, account }).finally(() => refreshing.delete(key)));
    }
    try {
      return await refreshing.get(key);
    } catch {
      // A refresh the backend refused: the stored access token, if any, goes
      // out and its 401 says so; failing that, the old last resort.
      return stored.accessToken || stored.refreshToken;
    }
  }

  if (stored.accessToken) return stored.accessToken;

  const err = new Error('Not signed in to Codex.');
  err.code = 'not_connected';
  throw err;
}

async function refreshInto(stored, { config, home, deps, account }) {
  const c = codexConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
  }, deps);
  if (!data.access_token) {
    const err = new Error('Codex token refresh returned no access token.');
    err.code = 'oauth_failed';
    throw err;
  }
  const exp = tokenExpiry(data.access_token);
  cacheAccess(data.access_token, data.expires_in || (exp ? (exp - Date.now()) / 1000 : 3600), home, account);
  const next = { ...stored, accessToken: data.access_token };
  if (data.refresh_token) next.refreshToken = data.refresh_token;
  const email = extractEmail(data);
  if (email) next.email = email;
  saveSub(account, next, home ? { home } : {});
  return data.access_token;
}

export function forgetAccess({ home, account = SUB_ID } = {}) {
  if (home !== undefined && home !== null) {
    cachedByHome.delete(cacheKey(home, account));
  } else {
    cachedByHome.clear();
  }
}
