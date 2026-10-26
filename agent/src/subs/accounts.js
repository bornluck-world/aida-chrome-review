import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';
import { readSub } from './store.js';

/**
 * More than one account per subscription (D344).
 *
 * Account 1 is the subscription as it always was: provider `claude`, record
 * `.aida/subs/claude.json`. Account N is provider `claude-N`, record
 * `.aida/subs/claude-N.json`, with its own token, ticks, effort and quota. Each
 * is shown by its handle, `#mN`, numbered within its type.
 *
 * Account 1 alone copies from a CLI's file and is found from one: the CLI holds
 * one sign-in, and two records refreshing it rotate each other's token out.
 */

/** Accounts per type, so a handle is `#m1`–`#m9`. */
export const MAX_ACCOUNTS = 9;

const EXTRA = /^([a-z0-9][a-z0-9-]*?)-([2-9])$/;

/** The subscription type an account belongs to: `claude-2` → `claude`. */
export function accountType(id) {
  const m = EXTRA.exec(String(id ?? ''));
  return m ? m[1] : id;
}

/** Which account of its type: 1 for the type itself. */
export function accountNumber(id) {
  const m = EXTRA.exec(String(id ?? ''));
  return m ? Number(m[2]) : 1;
}

/** The provider name and record name of account `n` of `type`. */
export function accountId(type, n) {
  return n === 1 ? type : `${type}-${n}`;
}

/** How an account is shown: `#m2`. */
export function accountHandle(id) {
  return `#m${accountNumber(id)}`;
}

/** Whether `id` is account 2 or later, rather than a type. */
export function isExtraAccount(id) {
  return EXTRA.test(String(id ?? ''));
}

/**
 * The accounts past the first that are signed in, in order. An extra account
 * exists only as its record: one with no record is not listed.
 */
export function extraAccounts(type, { home = aidaHome() } = {}) {
  let names = [];
  try { names = readdirSync(join(home, 'subs')); } catch { return []; }
  return names
    .map((f) => /^(.+)\.json$/.exec(f)?.[1])
    .filter((id) => id && isExtraAccount(id) && accountType(id) === type && readSub(id, { home }))
    .sort((a, b) => accountNumber(a) - accountNumber(b));
}

/** The lowest free account number past the first, as an id; null when all are taken. */
export function nextAccount(type, { home = aidaHome() } = {}) {
  const taken = new Set(extraAccounts(type, { home }).map(accountNumber));
  for (let n = 2; n <= MAX_ACCOUNTS; n += 1) if (!taken.has(n)) return accountId(type, n);
  return null;
}

/** Another account of the same type already signed in as `email`, or null. */
export function sameAccountAs(id, email, { home = aidaHome() } = {}) {
  if (typeof email !== 'string' || !email.includes('@')) return null;
  const type = accountType(id);
  const want = email.trim().toLowerCase();
  for (const other of [type, ...extraAccounts(type, { home })]) {
    if (other === id) continue;
    const theirs = readSub(other, { home })?.email;
    if (typeof theirs === 'string' && theirs.trim().toLowerCase() === want) return other;
  }
  return null;
}

/**
 * Which account a sign-in in flight is for, by type.
 *
 * The callback address is fixed per type by each registration, and Codex and
 * Antigravity send no `state` to carry it, so it is held here, one per type,
 * as `pkce.js` holds its verifier: starting another sign-in of that type
 * replaces it.
 */
const signingIn = new Map();
const SIGN_IN_TTL_MS = 10 * 60_000;

export function beginSignIn(type, account, { now = Date.now } = {}) {
  signingIn.set(type, { account, at: now() });
}

/** The account a callback of `type` is for, consumed; the type itself when none is held. */
export function takeSignIn(type, { now = Date.now } = {}) {
  const held = signingIn.get(type);
  signingIn.delete(type);
  if (!held || now() - held.at > SIGN_IN_TTL_MS) return type;
  return held.account;
}
