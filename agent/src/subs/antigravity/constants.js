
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
  // `x-goog-api-client`. IDE 2.6 sends none on any call (captured 2026-11-14,
  // D406); before it, `gl-go/1.28`. Kept as a key so config can state one.
  apiClient: null,
};

/**
 * Config may override any of the above.
 *
 * A rotated client secret, a staging base, a different project — all reachable
 * without a code change. `config.subs?.antigravity` is merged over the
 * constants; anything it does not name keeps its default.
 *
 * The CLI (`type` `antigravity-cli`, D345) talks to the same backend with
 * the same sign-in, and sends no `x-goog-api-client` either; `config.subs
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
 * written by a Go binary — before IDE 2.6 the `x-goog-api-client: gl-go/1.28`
 * sent beside it was Google's own "Go client" token, and it was the tell. So
 * the strings on the wire are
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
 * The client the IDE says it is, as captured from Antigravity IDE 2.6.0 on
 * 2026-11-14 (D406) and IDE 2.8.0 on 2026-11-26 (D494,
 * docs/user-agent-findings.md).
 *
 * The IDE sends `antigravity/hub/2.35.2 (aidev_client; os_type=…; arch=…;
 * cl=1030252320)` on every backend call (2.6.0 sent `hub/2.31.2`,
 * `cl=1020628950`), the model list included, and the
 * backend picks the models by that client name: as `hub` the list has the
 * Gemini 4 models and the Orchestrator, as `ide/<version>` it does not,
 * whatever the version. So this is the IDE's identity, stated here as
 * captured. The IDE's install holds neither number, so it is not read from
 * there, and nothing here is taken from the CLI (`cli.js`), which is a client
 * of its own.
 *
 * Before 2.6 the header was `antigravity/ide/<the IDE's version>`, read from
 * the install with a 2.5.5 floor; that went with D406.
 */
export const HUB_VERSION = '2.35.2';
export const HUB_BUILD = 1030252320;

/**
 * The header. The platform half is worked out per machine; the rest is the
 * capture. A `userAgent` stated in config is sent as it is.
 */
export function userAgent({
  platform = process.platform,
  arch = process.arch,
  userAgent: override = null,
} = {}) {
  if (override) return override;
  return `antigravity/hub/${HUB_VERSION} (aidev_client; os_type=${goPlatform(platform)}; arch=${goArch(arch)}; cl=${HUB_BUILD})`;
}

/**
 * The higher of a detected version and a floor, segment by segment as numbers.
 * The CLI claims its installed `agy`'s version this way (`cli.js`).
 */
function compareVersions(a, b) {
  const seg = (v) => String(v).split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  const [A, B] = [seg(a), seg(b)];
  for (let i = 0; i < Math.max(A.length, B.length); i += 1) {
    const d = (A[i] ?? 0) - (B[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function claimedVersion(detected, floor) {
  if (!detected) return floor;
  return compareVersions(detected, floor) >= 0 ? detected : floor;
}

/**
 * Antigravity's request body has no reasoning-effort field, so there is no
 * rung to choose and `none` is the only honest option to offer.
 */
export const DEFAULT_EFFORT = 'none';
export const EFFORTS = ['none'];
