import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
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
 */

const FILE = 'web-password';
export const MIN_PASSWORD_LENGTH = 8;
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

function derive(password, salt, { N, r, p }) {
  return scryptSync(password, salt, KEY_LENGTH, { N, r, p, maxmem: MAX_MEM });
}

/** `{ set, setAt }` — the only thing a caller outside this module learns. */
export function passwordStatus(home) {
  const record = read(home);
  return { set: Boolean(record), setAt: record?.setAt ?? null };
}

export function hasPassword(home) {
  return Boolean(read(home));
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
  };
  writeFileSync(join(home, FILE), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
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
