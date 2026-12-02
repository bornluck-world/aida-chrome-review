import { createHash } from 'node:crypto';
import { subUserAgent, deriveSubUserAgents } from '../user-agent.js';
import { claudeConfig } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { beginAuth, takeAuth } from '../pkce.js';
import { tokenErrorDetail } from '../token-error.js';

const SUB_ID = 'claude';

/**
 * The loopback URL this client's registration will redirect to.
 *
 * Not the shape the other subscriptions use. Anthropic's own client builds
 * `http://localhost:<port>/callback` — `localhost` rather than `127.0.0.1`, and
 * a bare `/callback` rather than a path per subscription — and a registration
 * that pins a loopback shape rejects anything else with a `redirect_uri`
 * complaint at the consent page. Stated here, beside the client id it belongs
 * to, and read by the route that both builds the URL and serves the callback.
 */
export const REDIRECT = { host: 'localhost', path: '/callback' };

/**
 * The consent URL, with the two parameters Anthropic will not authorize without.
 *
 * `state` is required outright — omitting it answers *"Invalid OAuth Request —
 * Missing state parameter"* before the page is ever drawn — and PKCE is how
 * this flow proves the code came back to whoever asked for it. Both halves are
 * minted together in `pkce.js`; the private ones stay in this process and are
 * consumed by `exchangeCode` below.
 */
export function authUrl({ redirectUri, config = {} } = {}) {
  const c = claudeConfig(config);
  const { state, codeChallenge } = beginAuth(SUB_ID);
  const params = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: c.scopes.join(' '),
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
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
    // Either shape of refusal, in words (D395): OpenAI's `error` is an object.
    const err = new Error(`Claude token request failed: ${tokenErrorDetail(data, res.status)}`);
    err.code = 'oauth_failed';
    throw err;
  }
  return data;
}

/**
 * A stable, non-reversible mark for the credential an email was read from.
 *
 * Not the token, and not a slice of it: a subscription record is the one file
 * in `.aida` that must never leak key material, so what is stored is a hash
 * prefix — enough to tell "same credential" from "different credential", and
 * nothing that could be replayed.
 */
export function emailFingerprint(token) {
  if (!token || typeof token !== 'string') return null;
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * Whether the stored address still describes whoever these tokens belong to.
 *
 * The Claude CLI's credential file states no email at all, so a stored address
 * can only ever have come from the profile endpoint — and it stays right up
 * until the person signs in as someone else, at which point nothing in the file
 * contradicts it. The old check asked only whether the string *looked* like an
 * email, which a wrong address passes as easily as a right one, so a stale
 * label was indistinguishable from a fresh one ([D184](../../../../SUMMARIZE.md#d184)).
 *
 * This asks the question that actually matters: was this address fetched with
 * the credential we are holding now? A record written before this field existed
 * has no fingerprint, so it re-reads once and then settles.
 */
export function emailIsStale(stored) {
  if (!stored?.email || !String(stored.email).includes('@')) return true;
  const mark = emailFingerprint(stored.refreshToken || stored.accessToken);
  return !mark || stored.emailFrom !== mark;
}

export async function fetchEmail(accessToken, { fetchImpl = fetch, config = {}, home = config.home } = {}) {
  try {
    const res = await fetchImpl('https://api.anthropic.com/api/oauth/profile', {
      headers: {
        authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'user-agent': subUserAgent(SUB_ID, { kind: 'auth', config, home }),
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.account?.email ?? data?.email_address ?? data?.email ?? null;
  } catch {
    return null;
  }
}

export async function exchangeCode({ code, state, redirectUri, config = {}, home, deps = {}, account = SUB_ID } = {}) {
  const c = claudeConfig(config);
  // Before the network call, not after: a code that came back with the wrong
  // state is one this agent never asked for, and redeeming it would be the
  // thing the parameter exists to prevent.
  const { codeVerifier } = takeAuth(SUB_ID, state);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    // The other half of the challenge that travelled in the URL. Required by
    // the server once a challenge was sent, and sent unconditionally here
    // because `authUrl` always sends one.
    code_verifier: codeVerifier,
    state,
  }, deps);

  const refreshToken = data.refresh_token || data.access_token;

  /*
   * The address, and whether this credential is what it was read with.
   *
   * A `null` from the profile call used to be written straight through, and
   * `saveSub` treats a stated `null` as a decision rather than as silence — so
   * one unanswered request replaced a known address with nothing, and a card
   * that had named an account went back to saying only "Connected" at the very
   * moment somebody signed in. That is the wrong half of the trade to take.
   *
   * Keeping the address is the right half *provided nothing claims it was
   * checked*. `emailFrom` stays null, which is exactly what `emailIsStale`
   * reads, so the next use of this credential re-reads the profile and either
   * confirms this address or replaces it. Signing in as somebody else still
   * relabels the card ([D184](../../../../SUMMARIZE.md#d184)) — one token use
   * later rather than immediately, and never with a blank in between.
   */
  const fetched = (await fetchEmail(data.access_token, { ...deps, config, home })) || data.email || null;
  const email = fetched ?? (readSub(account, home ? { home } : {})?.email ?? null);

  saveSub(account, {
    refreshToken,
    accessToken: data.access_token,
    // Written here rather than left to merge: `saveSub` keeps a prior record's
    // fields, so a fresh token was inheriting the *previous* sign-in's expiry —
    // a new credential labelled with an old deadline, which reads as expired or
    // as good for an hour depending only on when the last one was minted.
    expiresAt: expiryFrom(data.expires_in),
    email,
    emailFrom: fetched ? emailFingerprint(refreshToken) : null,
    // AIDA's own sign-in: no longer the app's login (D539).
    sharedWith: undefined,
  // Recorded here because signing in is one of the two moments this value is
  // allowed to move. What the installed client says now is what this
  // subscription will present itself as until somebody presses Refresh — so a
  // VS Code update mid-session cannot quietly change who AIDA claims to be,
  // and a 403 about permission can be answered by editing this file.
    ...deriveSubUserAgents(SUB_ID, config),
  }, home ? { home } : {});
  /*
   * Cached only when the address was confirmed.
   *
   * `accessToken` re-reads the profile whenever the stored fingerprint does not
   * match the credential in hand — but a cache hit returns before it reaches
   * that check, and this cache lasts an hour. The callback route asks for a
   * token a moment later to pick default models, and an empty cache is what
   * turns that ask into the repair instead of an hour of waiting.
   */
  if (fetched) cacheAccess(data.access_token || refreshToken, data.expires_in || 3600, home, account);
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

export async function accessToken({ config = {}, home, deps = {}, forceRefresh = false, account = SUB_ID } = {}) {
  const cached = getCached(home, account);
  if (!forceRefresh && cached) return cached;

  if (forceRefresh) forgetAccess({ home, account });

  let stored = readSub(account, home ? { home } : {});
  if (!stored) {
    const err = new Error('Not signed in to Claude.');
    err.code = 'not_connected';
    throw err;
  }

  const isExpired = stored.expiresAt && Date.now() >= stored.expiresAt - SKEW_MS;
  if (!forceRefresh && stored.accessToken && !isExpired) {
    cacheAccess(stored.accessToken, stored.expiresAt ? Math.max(60, Math.floor((stored.expiresAt - Date.now()) / 1000)) : 3600, home, account);
    if (emailIsStale(stored)) {
      // Held in `repairing` while it runs: it writes `stored` back, and a
      // Swap meanwhile would have it land on the other account (D491).
      const key = cacheKey(home, account);
      repairing.add(key);
      fetchEmail(stored.accessToken, { ...deps, config, home }).then((em) => {
        if (em) {
          stored.email = em;
          stored.emailFrom = emailFingerprint(stored.refreshToken || stored.accessToken);
          saveSub(account, stored, home ? { home } : {});
        }
      }).catch(() => {}).finally(() => repairing.delete(key));
    }
    return stored.accessToken;
  }

  if (stored.refreshToken) {
    // One refresh at a time per home: the refresh token rotates, so a second
    // grant racing the first would spend a token that is already gone.
    const key = cacheKey(home, account);
    if (!refreshing.has(key)) {
      refreshing.set(key, refreshInto(stored, { config, home, deps, account }).finally(() => refreshing.delete(key)));
    }
    try {
      return await refreshing.get(key);
    } catch (refreshErr) {
      const reRead = readSub(account, home ? { home } : {});
      if (reRead?.accessToken && reRead.accessToken !== stored.accessToken) {
        cacheAccess(reRead.accessToken, 3600, home, account);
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

const refreshing = new Map();
const repairing = new Set();

/**
 * Whether a write to this account's record is on its way (D491): a refresh,
 * which writes the rotated tokens back, or an address being learnt. Swap waits
 * for neither and is refused instead, so neither lands on the other account.
 */
export function writePending({ home, account = SUB_ID } = {}) {
  const key = cacheKey(home, account);
  return refreshing.has(key) || repairing.has(key);
}

/** Spend the stored refresh token, and write what comes back to `claude.json`. */
async function refreshInto(stored, { config, home, deps, account }) {
  const c = claudeConfig(config);
  const data = await tokenRequest(c, {
    client_id: c.clientId,
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
  }, deps);

  cacheAccess(data.access_token, data.expires_in, home, account);
  stored.accessToken = data.access_token;
  if (data.refresh_token) stored.refreshToken = data.refresh_token;
  stored.expiresAt = expiryFrom(data.expires_in);
  if (emailIsStale(stored)) {
    const em = await fetchEmail(data.access_token, { ...deps, config, home });
    if (em) {
      stored.email = em;
      stored.emailFrom = emailFingerprint(stored.refreshToken || stored.accessToken);
    }
  }
  saveSub(account, stored, home ? { home } : {});
  return data.access_token;
}

export function forgetAccess({ home, account = SUB_ID } = {}) {
  if (home !== undefined && home !== null) {
    cachedByHome.delete(cacheKey(home, account));
  } else {
    cachedByHome.clear();
  }
}
