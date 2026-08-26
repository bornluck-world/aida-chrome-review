import { readFileSync } from 'node:fs';

/**
 * The fixed facts about Antigravity's backend, in one place.
 *
 * Everything here is a constant rather than a discovered value, and two of them
 * are constants *on purpose* against a reference that suggests otherwise:
 *
 *   - The OAuth client id and secret are Google's embedded desktop-app
 *     credentials for the Antigravity IDE. The reference document extracts them
 *     from the language-server binary with `strings | grep | head -1` — but the
 *     130 MB binary contains **more than one** Google client id, and the first
 *     match is a *different* client that the sign-in flow rejects. So these are
 *     the known-good pair the working scripts default to, overridable from
 *     config for the day Google rotates them, and never scraped blind on a
 *     keystroke (the scrape also costs ~16 s).
 *
 *   - `PROJECT` and the API base are the values the IDE itself sends. They are
 *     not secret — they identify a public consumer tier — and live here so the
 *     route layer reads one name instead of repeating a URL.
 */

export const ANTIGRAVITY = {
  clientId: '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com',
  clientSecret: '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',
  apiBase: 'https://daily-cloudcode-pa.googleapis.com',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  project: 'aicode-consumers',
  // Space-separated on the wire; kept as a list so it reads as three things.
  scopes: [
    'https://www.googleapis.com/auth/cloud-platform',
    'https://www.googleapis.com/auth/userinfo.email',
    'openid',
  ],
  apiClient: 'gl-go/1.28',
};

/**
 * Config may override any of the above.
 *
 * A rotated client secret, a staging base, a different project — all reachable
 * without a code change. `config.subs?.antigravity` is merged over the
 * constants; anything it does not name keeps its default.
 */
export function antigravityConfig(config = {}) {
  return { ...ANTIGRAVITY, ...(config.subs?.antigravity ?? {}) };
}

/**
 * The `User-Agent` the backend expects, derived from the installed IDE.
 *
 * The CloudCode backend filters on this header: a version that does not look
 * like a real Antigravity build is refused, and the refusal reads like a broken
 * token rather than a bad header. So it is built from the IDE actually on the
 * machine — its `Info.plist` version and this process's architecture — rather
 * than hard-coded, and falls back to a known-good string when the IDE is not
 * found (which is itself surfaced elsewhere, not swallowed here).
 *
 * Memoised: the plist read is a file open, and this is asked on every backend
 * call.
 */
const IDE_PLIST = '/Applications/Antigravity IDE.app/Contents/Info.plist';
let cachedUserAgent = null;

export function ideVersion(plistPath = IDE_PLIST) {
  try {
    const xml = readFileSync(plistPath, 'utf8');
    // `CFBundleShortVersionString` then the next <string>. A five-line plist
    // parser is the wrong dependency for one value read from a file that is
    // Apple's own format and does not vary in shape.
    const at = xml.indexOf('CFBundleShortVersionString');
    if (at === -1) return null;
    const m = xml.slice(at).match(/<string>([^<]+)<\/string>/);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

export function userAgent({ plistPath = IDE_PLIST, arch = process.arch } = {}) {
  if (cachedUserAgent) return cachedUserAgent;
  const version = ideVersion(plistPath) ?? '2.5.5';
  // Node's `arm64` is Antigravity's `arm64`; `x64` is theirs too. Anything else
  // is unknown territory, so fall back to the observed default rather than
  // inventing a triple the backend has never seen.
  const cpu = arch === 'arm64' ? 'arm64' : 'x64';
  cachedUserAgent = `antigravity/${version} darwin/${cpu}`;
  return cachedUserAgent;
}

/** Test seam: forget the memoised value so a different install can be simulated. */
export function resetUserAgentCache() {
  cachedUserAgent = null;
}
