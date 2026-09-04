import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

/* ---------------------------------------------------------------------------
 * The `User-Agent` the backend expects.
 * ------------------------------------------------------------------------ */

/**
 * The platform half of the header is **Go's** `GOOS/GOARCH`, not Node's.
 *
 * That distinction is the whole bug this table exists to fix. The header is
 * written by the Antigravity language server, which is a Go binary — the
 * `x-goog-api-client: gl-go/1.28` sent beside it is Google's own "Go client"
 * token, and it is the tell. So the strings on the wire are
 * `antigravity/1.15.8 windows/amd64`, `antigravity/1.104.0 darwin/arm64`,
 * `antigravity/1.15.8 linux/amd64` — three spellings that Node's
 * `process.platform`/`process.arch` gets **twice** wrong:
 *
 *   - `win32` is Node's word for Windows; Go's, and the wire's, is `windows`.
 *   - `x64` is Node's word for 64-bit Intel; Go's, and the wire's, is `amd64`.
 *
 * `darwin` and `arm64` happen to be spelled the same in both, which is exactly
 * why this went unnoticed: the machine it was written on was an Apple Silicon
 * Mac, where the wrong table and the right one agree. Everywhere else the
 * backend saw a triple it has never issued, and refuses the request in a way
 * that reads like a broken token rather than a bad header.
 */
const GOOS = {
  win32: 'windows',
  darwin: 'darwin',
  linux: 'linux',
};

const GOARCH = {
  x64: 'amd64',
  arm64: 'arm64',
};

/**
 * Antigravity ships four builds — darwin/linux × amd64/arm64 — plus Windows
 * amd64. Anything outside that set is a triple the backend has never issued, so
 * an unknown value falls back to the commonest real one rather than being
 * translated honestly into something that would simply be refused. `linux` for
 * an unknown platform because every other Node platform is a unix.
 */
export function goPlatform(platform = process.platform) {
  return GOOS[platform] ?? 'linux';
}

export function goArch(arch = process.arch) {
  return GOARCH[arch] ?? 'amd64';
}

/**
 * Where an Antigravity install keeps its version, per platform.
 *
 * The IDE is a VS Code fork, so on every platform the truth is the Electron
 * app's `resources/app/package.json`. macOS additionally has the bundle's
 * `Info.plist`, which is read first there because it is the one this build has
 * always read and is known to work.
 *
 * Several candidates per platform rather than one, because the install root has
 * moved: Windows renamed `…\Programs\Antigravity\` to `…\Programs\Antigravity
 * IDE\`, and a machine that upgraded through that rename can have either. The
 * list is ordered most-likely-first and the first readable version wins.
 */
export function idePaths({ platform = process.platform, env = process.env, home = null } = {}) {
  const at = (() => {
    try { return home ?? homedir(); } catch { return ''; }
  })();

  if (platform === 'darwin') {
    const apps = ['Antigravity IDE.app', 'Antigravity.app'];
    return [
      ...apps.map((a) => join('/Applications', a, 'Contents', 'Info.plist')),
      ...(at ? apps.map((a) => join(at, 'Applications', a, 'Contents', 'Info.plist')) : []),
      ...apps.map((a) => join('/Applications', a, 'Contents', 'Resources', 'app', 'package.json')),
    ];
  }

  if (platform === 'win32') {
    const roots = [
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : null,
      env.ProgramFiles ?? null,
      env['ProgramFiles(x86)'] ?? null,
    ].filter(Boolean);
    return roots.flatMap((root) => ['Antigravity IDE', 'Antigravity']
      .map((name) => join(root, name, 'resources', 'app', 'package.json')));
  }

  // Linux and every other unix: the packaged app, then a per-user install.
  const roots = ['/usr/share', '/opt', ...(at ? [join(at, '.local', 'share')] : [])];
  return roots.flatMap((root) => ['antigravity-ide', 'antigravity', 'Antigravity IDE', 'Antigravity']
    .map((name) => join(root, name, 'resources', 'app', 'package.json')));
}

/**
 * `CFBundleShortVersionString` then the next `<string>`.
 *
 * A plist parser is the wrong dependency for one value read from a file that is
 * Apple's own format and does not vary in shape.
 */
function versionFromPlist(xml) {
  const at = xml.indexOf('CFBundleShortVersionString');
  if (at === -1) return null;
  const m = xml.slice(at).match(/<string>([^<]+)<\/string>/);
  return m ? m[1].trim() : null;
}

function versionFromPackage(text) {
  const v = JSON.parse(text)?.version;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * One candidate, read defensively.
 *
 * A missing file, an unreadable one, a truncated `package.json` mid-upgrade —
 * all of them are "this candidate does not answer", never a throw. A header
 * that cannot be built is a request that cannot be made, and a version lookup
 * is not worth a failed sign-in, let alone a failed startup.
 */
function versionAt(path) {
  try {
    const text = readFileSync(path, 'utf8');
    return path.endsWith('.plist') ? versionFromPlist(text) : versionFromPackage(text);
  } catch {
    return null;
  }
}

/**
 * The installed IDE's version, or `null` when no install answers.
 *
 * `paths` is the test seam and the escape hatch: pass an explicit list and only
 * those are consulted.
 */
export function ideVersion({ platform, env, home, paths } = {}) {
  try {
    for (const path of paths ?? idePaths({ platform, env, home })) {
      const version = versionAt(path);
      if (version) return version;
    }
  } catch {
    // idePaths itself is defensive, but a header is never worth a throw.
  }
  return null;
}

/**
 * The version to claim when no install is found.
 *
 * The backend filters on this: too old and it answers "this version of
 * Antigravity is no longer supported", which reads like a broken credential. So
 * a machine with no IDE installed — which is the normal case for AIDA, since
 * the subscription is what was signed into, not the editor — claims a
 * known-good build rather than nothing. Overridable from config for the day it
 * goes stale, alongside `userAgent` for a full override.
 */
export const FALLBACK_VERSION = '2.5.5';

let cachedUserAgent = null;

/**
 * The header, memoised — the lookup is up to eight file opens and this is asked
 * on every backend call.
 *
 * A config-supplied `userAgent` bypasses the cache entirely: it is already a
 * literal, and caching it would let a config reload be shadowed by whatever was
 * computed first.
 */
export function userAgent({
  platform = process.platform,
  arch = process.arch,
  env,
  home,
  paths,
  userAgent: override = null,
  ideVersion: pinned = null,
} = {}) {
  if (override) return override;
  if (cachedUserAgent) return cachedUserAgent;
  const version = pinned || ideVersion({ platform, env, home, paths }) || FALLBACK_VERSION;
  cachedUserAgent = `antigravity/${version} ${goPlatform(platform)}/${goArch(arch)}`;
  return cachedUserAgent;
}

/** Test seam: forget the memoised value so a different install can be simulated. */
export function resetUserAgentCache() {
  cachedUserAgent = null;
}
