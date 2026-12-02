import { codexConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { deriveSubUserAgents } from '../user-agent.js';
import { beginAuth, takeAuth } from '../pkce.js';
import { tokenErrorDetail } from '../token-error.js';

const SUB_ID = 'codex';

/**
 * Where OpenAI sends the browser back to, and the only place it will.
 *
 * The registration accepts `http://localhost:1455/auth/callback` and refuses
 * anything else — the agent's own port included — so the agent opens 1455 for
 * the length of a sign-in, as the Codex CLI does (`subs/callback-port.js`). A
 * `config.subs.codex.redirectUri` still wins, which is how tests move it.
 */
export const REDIRECT = { host: 'localhost', port: 1455, path: '/auth/callback' };

/**
 * The consent URL the Codex extension sends: PKCE, a state, and the three flags
 * that ask for the account's organisations in the ID token and the short
 * consent page.
 *
 * `addAccount` asks OpenAI for its login form rather than the account the
 * browser is already signed in as, which would come back as a duplicate.
 */
export function authUrl({ redirectUri, config = {}, addAccount = false } = {}) {
  const c = codexConfig(config);
  const { state, codeChallenge } = beginAuth(SUB_ID);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: redirectUri,
    scope: c.scopes.join(' '),
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    id_token_add_organizations: 'true',
    codex_cli_simplified_flow: 'true',
    state,
    originator: c.originator,
  });
  if (addAccount) params.set('prompt', 'login');
  return `${c.authUrl}?${params.toString()}`;
}

/**
 * One call to the token endpoint. The code exchange is form-encoded, as the
 * capture shows the extension's was; a refresh is JSON, as the CLI sends it.
 */
async function tokenRequest(c, body, { fetchImpl = fetch } = {}, { form = false } = {}) {
  const res = await fetchImpl(c.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
    body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (!data.access_token && !data.refresh_token)) {
    // Either shape of refusal, in words (D395): OpenAI's `error` is an object.
    const err = new Error(`Codex token request failed: ${tokenErrorDetail(data, res.status)}`);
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

/**
 * The ChatGPT account the backend wants named in `ChatGPT-Account-Id`. The
 * token response does not state it; the ID token does, which is where the
 * Codex CLI reads it from before writing `tokens.account_id`.
 */
export function extractAccountId(data = {}) {
  for (const tok of [data.id_token, data.access_token]) {
    const id = decodeJwt(tok)?.['https://api.openai.com/auth']?.chatgpt_account_id;
    if (typeof id === 'string' && id) return id;
  }
  return data.account_id || null;
}

export async function exchangeCode({ code, state, redirectUri, config = {}, home, deps = {}, account = SUB_ID } = {}) {
  const c = codexConfig(config);
  // Before the network call: a code that came back with a state this agent
  // never minted is not redeemed.
  const { codeVerifier } = takeAuth(SUB_ID, state);
  const data = await tokenRequest(c, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: c.clientId,
    code_verifier: codeVerifier,
  }, deps, { form: true });

  const refreshToken = data.refresh_token || data.access_token;
  const email = extractEmail(data);
  saveSub(account, {
    refreshToken,
    accessToken: data.access_token,
    accountId: extractAccountId(data),
    email,
    // AIDA's own sign-in: no longer the app's login (D539).
    sharedWith: undefined,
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

/** Whether a refresh is writing this account's record now, so Swap is refused (D491). */
export function writePending({ home, account = SUB_ID } = {}) {
  return refreshing.has(cacheKey(home, account));
}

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
    // A refresh the backend refused is the error. The stored access token is
    // known bad by now — out of date, or just refused with a 401 — and the
    // refresh token is never sent as a bearer: it is the long-lived secret,
    // and no API takes it.
    return await refreshing.get(key);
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
  const accountId = extractAccountId(data);
  if (accountId) next.accountId = accountId;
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
