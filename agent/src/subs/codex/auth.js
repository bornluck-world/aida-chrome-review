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

export async function exchangeCode({ code, redirectUri, config = {}, home, deps = {} } = {}) {
  const c = codexConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }, deps);

  const refreshToken = data.refresh_token || data.access_token;
  const email = extractEmail(data);
  saveSub(SUB_ID, {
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
  cacheAccess(data.access_token || refreshToken, data.expires_in || 3600, home);
  return { email, expiresAt: expiryFrom(data.expires_in) };
}

const cachedByHome = new Map();
const SKEW_MS = 60_000;

function cacheKey(home) {
  return home ? String(home) : '__default__';
}

function expiryFrom(expiresIn) {
  return Date.now() + (Number(expiresIn) || 3600) * 1000;
}

function cacheAccess(token, expiresIn, home = null) {
  cachedByHome.set(cacheKey(home), { token, expiresAt: expiryFrom(expiresIn) });
}

function getCached(home = null) {
  const entry = cachedByHome.get(cacheKey(home));
  if (entry?.token && Date.now() < entry.expiresAt - SKEW_MS) {
    return entry.token;
  }
  return null;
}

export async function accessToken({ config = {}, home, deps = {}, forceRefresh = false } = {}) {
  const cached = getCached(home);
  if (!forceRefresh && cached) return cached;

  if (forceRefresh) forgetAccess({ home });

  const stored = readSub(SUB_ID, home ? { home } : {});
  if (!stored) {
    const err = new Error('Not signed in to Codex.');
    err.code = 'not_connected';
    throw err;
  }

  // If active accessToken is stored, use it directly
  if (stored.accessToken) {
    cacheAccess(stored.accessToken, 3600, home);
    const em = extractEmail({ access_token: stored.accessToken });
    if (em && stored.email !== em) {
      stored.email = em;
      saveSub(SUB_ID, stored, home ? { home } : {});
    }
    return stored.accessToken;
  }

  if (stored.apiKey) return stored.apiKey;

  if (stored.refreshToken) {
    try {
      const c = codexConfig(config);
      const data = await tokenRequest(c, {
        client_id: c.clientId,
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }, deps);

      cacheAccess(data.access_token, data.expires_in, home);
      stored.accessToken = data.access_token;
      saveSub(SUB_ID, stored, home ? { home } : {});
      return data.access_token;
    } catch {
      // If refresh fails, fall back to refreshToken as bearer if plausible
      return stored.refreshToken;
    }
  }

  const err = new Error('Not signed in to Codex.');
  err.code = 'not_connected';
  throw err;
}

export function forgetAccess({ home } = {}) {
  if (home !== undefined && home !== null) {
    cachedByHome.delete(cacheKey(home));
  } else {
    cachedByHome.clear();
  }
}
