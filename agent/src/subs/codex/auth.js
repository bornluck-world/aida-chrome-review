import { codexConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';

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

export async function exchangeCode({ code, redirectUri, config = {}, home, deps = {} } = {}) {
  const c = codexConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }, deps);

  const refreshToken = data.refresh_token || data.access_token;
  saveSub(SUB_ID, { refreshToken, email: data.account_id || 'codex-user' }, home ? { home } : {});
  cacheAccess(data.access_token || refreshToken, data.expires_in || 3600);
  return { email: data.account_id || 'codex-user', expiresAt: expiryFrom(data.expires_in) };
}

let cached = { token: null, expiresAt: 0 };
const SKEW_MS = 60_000;

function expiryFrom(expiresIn) {
  return Date.now() + (Number(expiresIn) || 3600) * 1000;
}

function cacheAccess(token, expiresIn) {
  cached = { token, expiresAt: expiryFrom(expiresIn) };
}

export async function accessToken({ config = {}, home, deps = {} } = {}) {
  if (cached.token && Date.now() < cached.expiresAt - SKEW_MS) return cached.token;

  const stored = readSub(SUB_ID, home ? { home } : {});
  if (!stored) {
    const err = new Error('Not signed in to Codex.');
    err.code = 'not_connected';
    throw err;
  }

  // If token is direct API key or access token
  if (stored.apiKey) return stored.apiKey;
  if (stored.accessToken && (!stored.refreshToken || stored.refreshToken === stored.accessToken)) {
    return stored.accessToken;
  }

  const c = codexConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
  }, deps);

  cacheAccess(data.access_token, data.expires_in);
  return cached.token;
}

export function forgetAccess() {
  cached = { token: null, expiresAt: 0 };
}
