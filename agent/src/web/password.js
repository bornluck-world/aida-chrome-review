import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The web panel's password (D210).
 *
 * Set by a person, from the extension's Options page, which is already paired —
 * never from the web panel itself. A "choose a password" page served to anyone
 * who reached the port first would belong to whoever that was.
 *
 * Stored as an scrypt hash in `.aida/web-password`, beside the token and inside
 * the directory `restrictToOwner` already locks down. Never in `config.json`,
 * for the reason keys are not: that file is the one people paste into issues.
 *
 * The hash never leaves this module. `passwordStatus` is all any route gets.
 *
 * The failure count lives in the same record (D248), and that is the point of
 * putting it there: five wrong passwords lock the login for good, and the file
 * that holds the lock is the file that holds the password. Removing the
 * password removes the lock with it, because they are one object — there is no
 * second file to find and no timer that lifts it while nobody is watching.
 */

const FILE = 'web-password';
export const MIN_PASSWORD_LENGTH = 8;
/** Consecutive wrong passwords before the login locks. */
export const FAILURES_BEFORE_LOCK = 5;
// A password here is the only lock on a port that can run commands, and it is
// checked a handful of times a day — so the cost is set for the attacker, not
// for throughput. N=2^15 is about 50 ms and 32 MB per attempt.
const PARAMS = { N: 32768, r: 8, p: 1 };
const KEY_LENGTH = 32;
const MAX_MEM = 64 * 1024 * 1024;

function read(home) {
  try {
    const record = JSON.parse(readFileSync(join(home, FILE), 'utf8'));
    if (record?.algo !== 'scrypt' || typeof record.salt !== 'string' || typeof record.hash !== 'string') return null;
    return record;
  } catch {
    return null;
  }
}

/**
 * Replace the record whole, by rename.
 *
 * A failed login now writes this file, which means an attacker's guesses are
 * what drive it — so a half-written record is no longer a theoretical crash
 * window. A rename either happened or did not, and the password survives
 * either way.
 */
function write(home, record) {
  const path = join(home, FILE);
  const temp = `${path}.${randomBytes(6).toString('hex')}`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

function derive(password, salt, { N, r, p }) {
  return scryptSync(password, salt, KEY_LENGTH, { N, r, p, maxmem: MAX_MEM });
}

/**
 * `{ set, setAt, locked, failures, remaining }` — the only thing a caller
 * outside this module learns. Counts, never the hash.
 */
export function passwordStatus(home) {
  const record = read(home);
  const failures = Number.isInteger(record?.failures) ? record.failures : 0;
  return {
    set: Boolean(record),
    setAt: record?.setAt ?? null,
    locked: Boolean(record?.lockedAt),
    lockedAt: record?.lockedAt ?? null,
    failures,
    remaining: record ? Math.max(0, FAILURES_BEFORE_LOCK - failures) : FAILURES_BEFORE_LOCK,
  };
}

export function hasPassword(home) {
  return Boolean(read(home));
}

/** Is the login locked? Asked before the password is checked, not after. */
export function isPasswordLocked(home) {
  return Boolean(read(home)?.lockedAt);
}

/**
 * Count a wrong password, and lock on the fifth in a row.
 *
 * Returns the status after counting, so the caller can say the same number to
 * the person typing that it wrote to the file.
 */
export function recordFailure(home) {
  const record = read(home);
  if (!record) return passwordStatus(home);
  const failures = (Number.isInteger(record.failures) ? record.failures : 0) + 1;
  const lockedAt = record.lockedAt ?? (failures >= FAILURES_BEFORE_LOCK ? new Date().toISOString() : null);
  write(home, { ...record, failures, lockedAt });
  return passwordStatus(home);
}

/**
 * Forget the failures behind a correct password.
 *
 * Only writes when there is something to forget: the ordinary sign-in touches
 * nothing. A locked record is never cleared here — a correct password does not
 * reach this function once the lock is on, and if it somehow did, the lock
 * outranks it.
 */
export function clearFailures(home) {
  const record = read(home);
  if (!record || record.lockedAt || !record.failures) return passwordStatus(home);
  write(home, { ...record, failures: 0 });
  return passwordStatus(home);
}

export function setPassword(home, password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw Object.assign(new Error(`password must be at least ${MIN_PASSWORD_LENGTH} characters`), {
      code: 'password_too_short',
    });
  }
  const salt = randomBytes(16);
  const hash = derive(password, salt, PARAMS);
  const record = {
    v: 1,
    algo: 'scrypt',
    ...PARAMS,
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
    setAt: new Date().toISOString(),
    failures: 0,
    lockedAt: null,
  };
  write(home, record);
  return passwordStatus(home);
}

export function clearPassword(home) {
  rmSync(join(home, FILE), { force: true });
  return passwordStatus(home);
}

export function verifyPassword(home, candidate) {
  const record = read(home);
  if (!record || typeof candidate !== 'string' || !candidate) return false;
  // The parameters come from the record rather than from PARAMS, so raising
  // the cost later does not lock out a password set before the change.
  const params = { N: record.N ?? PARAMS.N, r: record.r ?? PARAMS.r, p: record.p ?? PARAMS.p };
  const expected = Buffer.from(record.hash, 'base64');
  let actual;
  try {
    actual = derive(candidate, Buffer.from(record.salt, 'base64'), params);
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
