import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Constant-time string comparison. Hashing first means the comparison is over
 * two fixed-length buffers, so it can't leak length either.
 */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Read the bearer token, creating it on first run. */
export function ensureToken(home) {
  const path = join(home, 'token');
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (existing) return existing;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const token = randomBytes(32).toString('base64url');
  // Mode on the open, not just after — otherwise the token is briefly
  // world-readable. chmod again for the case where the file already existed.
  writeFileSync(path, `${token}\n`, { mode: 0o600, flag: 'w' });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows ACLs don't map onto POSIX modes; the file still lands in the
    // user profile directory, which is the practical boundary there.
  }
  return token;
}

const PAIRED_FILE = 'paired.json';

export function readPairedOrigins(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, PAIRED_FILE), 'utf8'));
    return Array.isArray(data.origins) ? data.origins : [];
  } catch {
    return [];
  }
}

export function addPairedOrigin(home, origin) {
  const origins = readPairedOrigins(home);
  if (!origins.includes(origin)) {
    origins.push(origin);
    writeFileSync(join(home, PAIRED_FILE), `${JSON.stringify({ origins }, null, 2)}\n`, { mode: 0o600 });
  }
  return origins;
}

/**
 * A short code, valid for a window after startup, exchanged once for the
 * long-lived bearer token (§6.3). The user types 8 characters instead of a
 * 43-character token, and a stale printed code stops working on its own.
 */
export class PairingWindow {
  #code;
  #expiresAt;
  #used = false;

  constructor({ windowMinutes = 10, now = Date.now() } = {}) {
    // Crockford-ish alphabet: no I/L/O/U, so nothing is ambiguous when read
    // off a terminal and typed into a browser.
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const bytes = randomBytes(8);
    this.#code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    this.#expiresAt = now + windowMinutes * 60_000;
  }

  get code() {
    return this.#code;
  }

  get expiresAt() {
    return this.#expiresAt;
  }

  status(now = Date.now()) {
    if (this.#used) return 'used';
    if (now > this.#expiresAt) return 'expired';
    return 'open';
  }

  /** Single-use: a correct code consumes the window whether or not it races. */
  consume(candidate, now = Date.now()) {
    if (this.status(now) !== 'open') return false;
    if (!safeEqual(candidate ?? '', this.#code)) return false;
    this.#used = true;
    return true;
  }
}
