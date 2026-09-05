import { claudeConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';

const SUB_ID = 'claude';

export function authUrl({ redirectUri, config = {} } = {}) {
  const c = claudeConfig(config);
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
    const err = new Error(`Claude token request failed: ${detail}`);
    err.code = 'oauth_failed';
    throw err;
  }
  return data;
}

export async function fetchEmail(accessToken, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl('https://api.anthropic.com/api/oauth/profile', {
      headers: {
        authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'user-agent': 'claude-code/2.1.260',
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.account?.email ?? data?.email_address ?? data?.email ?? null;
  } catch {
    return null;
  }
}

export async function exchangeCode({ code, redirectUri, config = {}, home, deps = {} } = {}) {
  const c = claudeConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }, deps);

  const refreshToken = data.refresh_token || data.access_token;
  const email = (await fetchEmail(data.access_token, deps)) || data.email || null;
  saveSub(SUB_ID, { refreshToken, accessToken: data.access_token, email }, home ? { home } : {});
  cacheAccess(data.access_token || refreshToken, data.expires_in || 3600);
  return { email, expiresAt: expiryFrom(data.expires_in) };
}

let cached = { token: null, expiresAt: 0 };
const SKEW_MS = 60_000;

function expiryFrom(expiresIn) {
  return Date.now() + (Number(expiresIn) || 3600) * 1000;
}

function cacheAccess(token, expiresIn) {
  cached = { token, expiresAt: expiryFrom(expiresIn) };
}

export async function accessToken({ config = {}, home, deps = {}, forceRefresh = false } = {}) {
  if (!forceRefresh && cached.token && Date.now() < cached.expiresAt - SKEW_MS) return cached.token;

  if (forceRefresh) forgetAccess();

  let stored = readSub(SUB_ID, home ? { home } : {});
  if (!stored) {
    const err = new Error('Not signed in to Claude.');
    err.code = 'not_connected';
    throw err;
  }

  const isExpired = stored.expiresAt && Date.now() >= stored.expiresAt - SKEW_MS;
  if (!forceRefresh && stored.accessToken && !isExpired) {
    cacheAccess(stored.accessToken, stored.expiresAt ? Math.max(60, Math.floor((stored.expiresAt - Date.now()) / 1000)) : 3600);
    if (!stored.email || !stored.email.includes('@')) {
      fetchEmail(stored.accessToken, deps).then((em) => {
        if (em) {
          stored.email = em;
          saveSub(SUB_ID, stored, home ? { home } : {});
        }
      }).catch(() => {});
    }
    return stored.accessToken;
  }

  if (stored.refreshToken) {
    try {
      const c = claudeConfig(config);
      const data = await tokenRequest(c, {
        client_id: c.clientId,
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }, deps);

      cacheAccess(data.access_token, data.expires_in);
      stored.accessToken = data.access_token;
      if (data.refresh_token) stored.refreshToken = data.refresh_token;
      stored.expiresAt = expiryFrom(data.expires_in);
      if (!stored.email || !stored.email.includes('@')) {
        const em = await fetchEmail(data.access_token, deps);
        if (em) stored.email = em;
      }
      saveSub(SUB_ID, stored, home ? { home } : {});
      return cached.token;
    } catch (refreshErr) {
      const reRead = readSub(SUB_ID, home ? { home } : {});
      if (reRead?.accessToken && reRead.accessToken !== stored.accessToken) {
        cacheAccess(reRead.accessToken, 3600);
        return reRead.accessToken;
      }
      if (stored.accessToken && !forceRefresh) {
        return stored.accessToken;
      }
      throw refreshErr;
    }
  }

  if (stored.accessToken) return stored.accessToken;

  const err = new Error('Not signed in to Claude.');
  err.code = 'not_connected';
  throw err;
}

export function forgetAccess() {
  cached = { token: null, expiresAt: 0 };
}
