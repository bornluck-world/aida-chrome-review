import { createHash, randomBytes } from 'node:crypto';

/**
 * The half of an OAuth sign-in that never goes through the browser.
 *
 * Two values are generated when the consent URL is built and checked when the
 * callback comes back:
 *
 * - **`state`** is what the provider hands back untouched, and it is what makes
 *   the callback answerable at all — the agent's callback route is a plain
 *   `GET` on loopback, so without it any page the user visits could drive a
 *   code of its own into this agent. Anthropic rejects an authorize request
 *   that omits it outright: *"Invalid OAuth Request — Missing state parameter"*.
 * - **`codeVerifier`** is PKCE. The challenge travels in the URL, the verifier
 *   stays here, and the exchange proves they match — so a code intercepted on
 *   its way back is not enough to redeem.
 *
 * Held in memory rather than in `.aida`, deliberately. This is the one secret
 * in the flow with a lifetime of minutes, the process that builds the URL is
 * the same one that serves the callback, and an agent restarted mid-sign-in
 * cannot complete the exchange anyway — the provider is holding a challenge
 * whose verifier no longer exists. Better to say "start again" than to write a
 * verifier to disk for a sign-in nobody finished.
 */

const pending = new Map();

/** How long a consent page is worth waiting on. */
const TTL_MS = 10 * 60_000;

/** URL-safe, 256 bits, from the same source the token store trusts. */
function secret() {
  return randomBytes(32).toString('base64url');
}

/**
 * Begin a sign-in: mint the pair, keep the private half, hand back the public.
 *
 * One in flight per subscription. Pressing Connect twice replaces the first —
 * the tab that is open is the second one, and a first state left standing would
 * make its own callback the one that fails.
 */
export function beginAuth(id) {
  const state = secret();
  const codeVerifier = secret();
  pending.set(id, { state, codeVerifier, at: Date.now() });
  return {
    state,
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
  };
}

/**
 * Finish one: check the state the provider echoed, and consume the verifier.
 *
 * Single use and strict. A mismatch is the case this exists to catch, and an
 * expiry or a missing entry is told apart from it in the message, because they
 * are different things to do about it — one is "start again", the other is
 * "that did not come from you".
 */
export function takeAuth(id, state) {
  const held = pending.get(id);
  if (held) pending.delete(id);

  // Its own code, not the generic `oauth_failed` a token request throws: the
  // callback page shows this sentence to a person, and it can only do that
  // safely for text this file wrote.
  const fail = (detail) => {
    const err = new Error(detail);
    err.code = 'oauth_state';
    throw err;
  };

  if (!held) fail('That sign-in is no longer in progress — start it again from AIDA.');
  if (Date.now() - held.at > TTL_MS) fail('That sign-in took too long — start it again from AIDA.');
  // Compared as a whole string rather than a prefix: it is a random 256-bit
  // value either side, so there is no partial match worth accepting.
  if (typeof state !== 'string' || state !== held.state) {
    fail('The sign-in did not come back with the state it was started with.');
  }
  return { codeVerifier: held.codeVerifier };
}

/** Drop a sign-in nobody is going to finish. */
export function forgetAuth(id) {
  pending.delete(id);
}
