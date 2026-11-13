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
 *
 * The CLI (`type` `antigravity-cli`, D345) is the IDE's backend and client
 * without `x-goog-api-client`, which it does not send; `config.subs
 * ['antigravity-cli']` is merged over that.
 */
export function antigravityConfig(config = {}, type = 'antigravity') {
  const ide = { ...ANTIGRAVITY, ...(config.subs?.antigravity ?? {}) };
  if (type !== 'antigravity-cli') return ide;
  return { ...ide, apiClient: null, ...(config.subs?.['antigravity-cli'] ?? {}) };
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
 * The IDE is a VS Code fork. Its own version is `ideVersion` in the Electron
 * app's `resources/app/product.json` — the one its updater compares — and that
 * is read first on every platform. Builds before 2.6 had no such key and kept
 * the IDE's version in `package.json`; 2.6.0 keeps VS Code's there (`1.107.0`),
 * which sits below the floor and would have claimed 2.5.5 for a 2.6.0 install.
 * So `package.json` is still read, but only after `product.json` has not
 * answered. macOS additionally has the bundle's `Info.plist`, read before its
 * `package.json` because it is the one this build has always read there.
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
      ...apps.map((a) => join('/Applications', a, 'Contents', 'Resources', 'app', 'product.json')),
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
      .flatMap((name) => appFiles(join(root, name))));
  }

  // Linux and every other unix: the packaged app, then a per-user install.
  const roots = ['/usr/share', '/opt', ...(at ? [join(at, '.local', 'share')] : [])];
  return roots.flatMap((root) => ['antigravity-ide', 'antigravity', 'Antigravity IDE', 'Antigravity']
    .flatMap((name) => appFiles(join(root, name))));
}

/** One install's two answers, the IDE's own version first. */
function appFiles(install) {
  return ['product.json', 'package.json'].map((file) => join(install, 'resources', 'app', file));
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

function versionFromPackage(text, key = 'version') {
  const v = JSON.parse(text)?.[key];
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
    if (path.endsWith('.plist')) return versionFromPlist(text);
    return versionFromPackage(text, path.endsWith('product.json') ? 'ideVersion' : 'version');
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
 * The lowest version worth claiming — a floor, not just a fallback.
 *
 * Measured against the live backend rather than reasoned about: the version in
 * this header decides **which models the subscription is offered**, and the cut
 * is between `2.5.0` and `2.5.2`. Below it `fetchAvailableModels` returns 26
 * models; at or above it, 32 — the extra six being the newest tiers
 * (`gemini-3.7-flash-*`, `gemini-3.8-flash-*`), which include the model this
 * repo ships as its default. A malformed version is treated as below the cut.
 *
 * So the claimed version is a **capability claim, not a description of the
 * machine**, and a detected install that sits below the floor is not more
 * honest — it is just a smaller dropdown. `2.5.5` clears the cut with room, and
 * that is why it was the constant here before any of this was measured.
 */
export const MIN_VERSION = '2.5.5';

/** Numeric segment compare. A non-numeric segment sorts below every number. */
function compareVersions(a, b) {
  const seg = (v) => String(v).split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  const [A, B] = [seg(a), seg(b)];
  for (let i = 0; i < Math.max(A.length, B.length); i += 1) {
    const d = (A[i] ?? 0) - (B[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The version to claim: whichever of the install and the floor is higher.
 *
 * A newer IDE than the floor is claimed as itself, so a machine that upgrades
 * gets whatever that unlocks. An older one — or none at all, which is the
 * normal case for AIDA, since what was signed into is the subscription and not
 * the editor — claims the floor instead of narrowing its own model list.
 */
export function claimedVersion(detected, floor = MIN_VERSION) {
  if (!detected) return floor;
  return compareVersions(detected, floor) >= 0 ? detected : floor;
}

let cachedUserAgent = null;

/**
 * The header, memoised — the lookup is up to a dozen file opens and this is
 * asked on every backend call.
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
  const version = pinned || claimedVersion(ideVersion({ platform, env, home, paths }));
  cachedUserAgent = `antigravity/ide/${version} (aidev_client; os_type=${goPlatform(platform)}; arch=${goArch(arch)})`;
  return cachedUserAgent;
}

/** Test seam: forget the memoised value so a different install can be simulated. */
export function resetUserAgentCache() {
  cachedUserAgent = null;
}

/**
 * Antigravity's request body has no reasoning-effort field, so there is no
 * rung to choose and `none` is the only honest option to offer.
 */
export const DEFAULT_EFFORT = 'none';
export const EFFORTS = ['none'];
