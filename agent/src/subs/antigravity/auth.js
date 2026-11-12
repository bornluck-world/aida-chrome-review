import { antigravityConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { deriveSubUserAgents } from '../user-agent.js';
import { tokenErrorDetail } from '../token-error.js';

/**
 * The OAuth half of the Antigravity subscription.
 *
 * Google's desktop "installed application" flow: the user authorises in a
 * browser, Google redirects to a loopback URL with a one-time code, and that
 * code is exchanged for a refresh token (durable) and an access token
 * (~1 hour). Only the refresh token is persisted — the access token is minted
 * on demand and held in memory, so a stolen `.aida/subs/*.json` cannot be
 * replayed against the API directly, only refreshed, which the same file
 * already allows.
 *
 * A desktop client accepts any loopback redirect (`127.0.0.1`, any port, any
 * path), so the redirect points back at the agent's own server rather than at a
 * transient listener — the route layer supplies the exact URI and passes it
 * through both `authUrl` and `exchangeCode`, because Google checks that the two
 * match.
 */

const SUB_ID = 'antigravity';

/**
 * The consent URL to send the browser to. Adding an account asks Google to
 * show its account chooser too (D344): with one Google session open it would
 * otherwise sign in as that one, which is the account already here.
 */
export function authUrl({ redirectUri, config = {}, addAccount = false } = {}) {
  const c = antigravityConfig(config);
  const params = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: c.scopes.join(' '),
    access_type: 'offline',
    // Forces a refresh token even on a re-authorisation Google would otherwise
    // answer without one — the durable credential is the whole point of the
    // flow, and a silent omission would leave the subscription unable to renew.
    prompt: addAccount ? 'consent select_account' : 'consent',
  });
  return `${c.authUrl}?${params.toString()}`;
}

/** POST to Google's token endpoint, shared by the code exchange and the refresh. */
async function tokenRequest(c, body, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(c.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    // Either shape of refusal, in words (D395): OpenAI's `error` is an object.
    const err = new Error(`Antigravity token request failed: ${tokenErrorDetail(data, res.status)}`);
    err.code = 'oauth_failed';
    throw err;
  }
  return data;
}

/**
 * The email behind an access token, so the panel can say who is signed in.
 *
 * Best-effort: a failure here does not fail the sign-in, because the
 * subscription works whether or not we can name the account. `openid` and the
 * userinfo scope are requested precisely so this can answer.
 */
async function fetchEmail(accessToken, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.email ?? null;
  } catch {
    return null;
  }
}

/**
 * Exchange an authorization code, persist the refresh token, and return the
 * live access token.
 *
 * The email is looked up and stored beside the refresh token so a reopened
 * panel can say who is connected without a network call. `home` is threaded
 * through to the store so the credential lands in the same `.aida` the rest of
 * the agent uses — which matters under an `AIDA_HOME` override and in tests.
 */
export async function exchangeCode({ code, redirectUri, config = {}, home, deps = {}, type = SUB_ID, account = type } = {}) {
  const c = antigravityConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    client_secret: c.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }, deps);

  if (!data.refresh_token) {
    const err = new Error('Google returned no refresh token — re-authorise with prompt=consent.');
    err.code = 'no_refresh_token';
    throw err;
  }

  const email = await fetchEmail(data.access_token, deps);
  saveSub(account, {
    refreshToken: data.refresh_token,
    email,
  // Recorded here because signing in is one of the two moments this value is
  // allowed to move. What the installed client says now is what this
  // subscription will present itself as until somebody presses Refresh — so a
  // VS Code update mid-session cannot quietly change who AIDA claims to be,
  // and a 403 about permission can be answered by editing this file.
    // The type's own header: the IDE's or the CLI's (D345).
    ...deriveSubUserAgents(type, config),
  }, storeOpts(home));
  cacheAccess(data.access_token, data.expires_in, home, account);
  return { email, expiresAt: expiryFrom(data.expires_in) };
}

/** `{ home }` for the store, omitted when unset so it falls back to `aidaHome()`. */
function storeOpts(home) {
  return home ? { home } : {};
}

/**
 * The in-memory access-token cache.
 *
 * Keyed on the home and the account (D344), and never written to disk. Refreshed a minute before expiry so a request never races the
 * boundary.
 */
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
 * A valid access token, refreshed from the stored credential when needed.
 *
 * Throws `not_connected` when there is no refresh token — the caller turns that
 * into "sign in again" rather than a blank list. A refresh that fails (a
 * revoked token) surfaces as `oauth_failed`, which is the same distinction: the
 * subscription is present but no longer valid.
 */
export async function accessToken({ config = {}, home, deps = {}, forceRefresh = false, account = SUB_ID } = {}) {
  // `forceRefresh` after a 401: Google's refresh token does not rotate, so
  // asking again spends nothing.
  const cached = forceRefresh ? null : getCached(home, account);
  if (cached) return cached;

  const stored = readSub(account, storeOpts(home));
  if (!stored) {
    const err = new Error('Not signed in to Antigravity.');
    err.code = 'not_connected';
    throw err;
  }

  const c = antigravityConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    client_secret: c.clientSecret,
    refresh_token: stored.refreshToken,
    grant_type: 'refresh_token',
  }, deps);

  cacheAccess(data.access_token, data.expires_in, home, account);
  return data.access_token;
}

/** Drop the cached access token — used on sign-out so a later call re-checks the store. */
export function forgetAccess({ home, account = SUB_ID } = {}) {
  if (home !== undefined && home !== null) {
    cachedByHome.delete(cacheKey(home, account));
  } else {
    cachedByHome.clear();
  }
}
