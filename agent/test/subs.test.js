import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { saveSub, readSub, subStatus, deleteSub, isSubId, subSelection, setSubModels, setSubLimits, subLimits, hasSubSelection, clearSubSelection, subCatalog } from '../src/subs/store.js';
import { createSubs } from '../src/subs/index.js';
import { subsExpanded, setSubExpanded } from '../src/panel-state.js';
import { normaliseModels, normaliseQuota, normaliseLimits } from '../src/subs/antigravity/api.js';
import { authUrl, accessToken, exchangeCode, forgetAccess } from '../src/subs/antigravity/auth.js';
import { ideVersion, userAgent, resetUserAgentCache, idePaths, goPlatform, goArch, claimedVersion, MIN_VERSION } from '../src/subs/antigravity/constants.js';
import { createAntigravityProvider, vendorOf, sessionIdFor, thinkingLevelFor } from '../src/providers/antigravity.js';
import { trajectoryIdFor } from '../src/sessions/keys.js';
import { configUserAgent, shapeOf, withVersion } from './config-user-agents.js';

/** The captured Antigravity header from config.json, for another version and platform. */
const ag = (version, os, arch) => withVersion(configUserAgent('antigravity'), version, { os_type: os, arch });

/**
 * The Subs source: a subscription you sign into rather than configure.
 *
 * The auth half and the API half are tested apart, because they are apart in
 * the code — the API is pure over an access token and the auth layer is the
 * only thing that touches the credential store. Both normalisers are asserted
 * against the **recorded shapes** the reference documents, not a restatement of
 * the transform ([D139](../../SUMMARIZE.md#d139)).
 */

/**
 * A throwaway `.aida` for one test, removed after it — including after an
 * asynchronous one.
 *
 * The `await` is the whole point and was missing. Returning `fn(home)`
 * unawaited runs the `finally` at the body's *first* suspension, so the
 * directory was deleted while the test was still using it — and a provider that
 * reads its credential from disk on every call then reports "not signed in"
 * halfway through, having made one request instead of two. That reads as a
 * broken adapter rather than a broken fixture, which is how it cost an hour.
 */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-subs-'));
  /*
   * A throwaway `.aida` **and** a throwaway user home.
   *
   * The second half is not optional, and this file went without it. `readSub`
   * re-syncs a record from the CLI credential files under `os.homedir()` on
   * every call, whatever `home` it was handed — so a test that saved
   * `refreshToken: 'r'` and read it back got the developer's **live Anthropic
   * refresh token**, and printed it to stdout as an assertion diff. Seen twice
   * now; `subs-codex-claude.test.js` was fixed for it and this one was not.
   *
   * `os.homedir()` reads these per call, so swapping them is enough.
   */
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  const userHome = mkdtempSync(join(tmpdir(), 'aida-subs-user-'));
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  try {
    return await fn(home);
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

/* ---------- the credential store ---------- */

test('an id that becomes a file name is constrained to a safe shape', () => {
  // Any well-shaped id, whether or not the registry has one: this is the path
  // guard, and it runs before the registry is consulted.
  for (const good of ['antigravity', 'copilot', 'x', 'a-b-c']) assert.equal(isSubId(good), true);
  for (const bad of ['..', 'a/b', 'A', '', '-lead', null, 'x'.repeat(60)]) {
    assert.equal(isSubId(bad), false, `${bad} must not be a subscription id`);
  }
});

test('a refresh token round-trips at 0600 and is never handed back by status', async () => {
  await withHome((home) => {
    assert.deepEqual(subStatus('antigravity', { home }), { connected: false, email: null });

    saveSub('antigravity', { refreshToken: 'r-secret', email: 'me@example.com' }, { home });

    // Present as a connection, by whom — never the token.
    const status = subStatus('antigravity', { home });
    assert.equal(status.connected, true);
    assert.equal(status.email, 'me@example.com');
    assert.equal('refreshToken' in status, false, 'the token is not in the status');

    // On disk, 0600 like the bearer token and the provider keys.
    const file = join(home, 'subs', 'antigravity.json');
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
    assert.equal(readSub('antigravity', { home }).refreshToken, 'r-secret');

    assert.equal(deleteSub('antigravity', { home }), true);
    assert.equal(subStatus('antigravity', { home }).connected, false);
    assert.equal(deleteSub('antigravity', { home }), false, 'a second delete has nothing to remove');
  });
});

/* ---------- the API normalisers ---------- */

test('models are read from both shapes and de-duplicated in discovery order', () => {
  // The backend answers with a grouped structure for the agent picker and a
  // flat list, and a model can appear in both.
  const recorded = {
    agentModelSorts: [
      { groups: [{ modelIds: ['gemini-3.7-flash-high', 'claude-sonnet-4-6'] }] },
    ],
    models: [
      { name: 'models/claude-sonnet-4-6' }, // dup, prefixed
      { name: 'models/gpt-oss-120b-medium' },
      'gemini-3-flash',
    ],
  };
  assert.deepEqual(normaliseModels(recorded), [
    'gemini-3.7-flash-high',
    'claude-sonnet-4-6',
    'gpt-oss-120b-medium',
    'gemini-3-flash',
  ]);
  assert.deepEqual(normaliseModels({}), [], 'an empty answer is an empty list, not a throw');
});

test('a map-shaped response is read the way the Python reference reads it, not a crash', () => {
  // The real backend returns `models` as a JSON map keyed by model name, not an
  // array. A `for…of` over that throws "object is not iterable" — the error
  // seen live — while the reference's Python parser iterates the dict's keys and
  // is fine. So every level is coerced, and the map's keys are the ids.
  const asMap = {
    models: {
      'models/gemini-3.7-flash-high': { name: 'models/gemini-3.7-flash-high' },
      'models/claude-sonnet-4-6': {},          // no name field — the key is the id
      'gpt-oss-120b-medium': { id: 'gpt-oss-120b-medium' },
    },
    // And the grouped hierarchy as maps too.
    agentModelSorts: { flash: { groups: { g1: { modelIds: { a: 'gemini-3-flash' } } } } },
  };
  assert.deepEqual(normaliseModels(asMap), [
    'gemini-3-flash',              // grouped hierarchy first
    'gemini-3.7-flash-high',
    'claude-sonnet-4-6',
    'gpt-oss-120b-medium',
  ]);

  // Nothing about a hostile shape throws — the worst case is an empty list.
  for (const junk of [null, undefined, 42, 'x', { models: 7 }, { models: { x: null } }, { agentModelSorts: 'nope' }]) {
    assert.doesNotThrow(() => normaliseModels(junk));
  }
});

test('each model states its own window, and that is what a skill floor is measured against', () => {
  // The recorded shape: a map keyed by model id, `maxTokens` for the window and
  // `maxOutputTokens` for the reply. Read rather than written down, so a model
  // added next month arrives correctly sized with no edit to this repository.
  const recorded = {
    models: {
      'gemini-3-flash-agent': { displayName: 'Gemini 3.5 Flash (High)', maxTokens: 1_048_576, maxOutputTokens: 65_536 },
      'models/claude-sonnet-4-6': { maxTokens: 200_000, maxOutputTokens: 64_000 },
      'gpt-oss-120b-medium': { maxTokens: 131_072 },      // no output ceiling stated
      'mystery': { displayName: 'says nothing' },          // neither — not carried at all
    },
  };
  const limits = normaliseLimits(recorded);
  assert.deepEqual(limits['gemini-3-flash-agent'], { contextTokens: 1_048_576, maxOutputTokens: 65_536 });
  assert.deepEqual(limits['claude-sonnet-4-6'], { contextTokens: 200_000, maxOutputTokens: 64_000 }, 'the models/ prefix is stripped, as in the id parser');
  assert.deepEqual(limits['gpt-oss-120b-medium'], { contextTokens: 131_072, maxOutputTokens: null });
  assert.equal('mystery' in limits, false, 'a model that states no limit is absent, not zero');

  // An array container and hostile shapes, the same tolerance the id parser has.
  assert.deepEqual(
    normaliseLimits({ models: [{ name: 'models/x', maxTokens: 8 }] }),
    { x: { contextTokens: 8, maxOutputTokens: null } },
  );
  for (const junk of [null, undefined, 42, { models: 7 }, { models: { a: null } }]) {
    assert.doesNotThrow(() => normaliseLimits(junk));
  }
});

test('the provider reports the window it was told, which is what unlocks a gated skill', async () => {
  await withHome(async (home) => {
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    setSubModels('antigravity', ['big', 'small'], { home });
    const p = createAntigravityProvider({ config: { home } });

    // Nothing stated yet: unknown, and `capabilityChecks` reads unknown as a
    // failed floor. That was the whole bug — a million-token model was being
    // refused every skill that asks for 200k, because it could not say so.
    assert.equal(p.contextTokens, null);
    assert.equal(p.describe().maxOutputTokens, 8_192, 'the floor, until the backend says otherwise');

    setSubLimits('antigravity', {
      big: { contextTokens: 1_048_576, maxOutputTokens: 65_536 },
      small: { contextTokens: 32_768, maxOutputTokens: 4_096 },
    }, { home });

    assert.equal(p.contextTokens, 1_048_576);
    assert.equal(p.describe().maxOutputTokens, 65_536, 'not 8,192 — that truncates a reasoning model mid-answer');

    // Read live, so switching model in the picker is answered for at once.
    p.setModel('small');
    assert.equal(p.contextTokens, 32_768);
    assert.equal(p.describe().maxOutputTokens, 4_096);

    // `contextSize` stays null: that means "the window AIDA opens", which only
    // a local provider decides, and `composeSystem` reads it first.
    assert.equal(p.describe().contextSize, null);
  });
});

test('a re-authorisation keeps the limits, so gated skills do not vanish on sign-in', async () => {
  await withHome(async (home) => {
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    setSubModels('antigravity', ['big'], { home });
    setSubLimits('antigravity', { big: { contextTokens: 1_048_576, maxOutputTokens: 65_536 } }, { home });

    saveSub('antigravity', { refreshToken: 'r2', email: 'me@example.com' }, { home });
    assert.equal(createAntigravityProvider({ config: { home } }).contextTokens, 1_048_576);

    // Sign-out takes them with the credential, as it does the selection.
    deleteSub('antigravity', { home });
    assert.equal(subLimits('antigravity', 'big', { home }), null);
  });
});

test('the two quota responses fold into one shape the panel draws', () => {
  const summary = {
    groups: [{
      displayName: 'Consumer',
      buckets: [
        { displayName: '5-hour', remainingFraction: 0.71, resetTime: '2026-08-22T14:20:00Z' },
        { displayName: 'Weekly', remainingFraction: 0.4, resetTime: '2026-08-28T00:00:00Z' },
      ],
    }],
  };
  const perModel = {
    buckets: [
      { modelId: 'gemini-3.7-flash-high', remainingFraction: 0.81, resetTime: '2026-08-22T14:20:00Z' },
      // Out of range and missing values, to prove clamping and the full default.
      { modelId: 'claude-sonnet-4-6', remainingFraction: 1.5 },
      { modelId: 'oddball' },
    ],
  };

  const out = normaliseQuota({ summary, perModel });
  assert.equal(out.windows.length, 2);
  assert.deepEqual(out.windows[0], {
    group: 'Consumer', name: '5-hour', remainingFraction: 0.71, resetTime: '2026-08-22T14:20:00Z',
  });
  assert.equal(out.models[0].remainingFraction, 0.81);
  assert.equal(out.models[1].remainingFraction, 1, 'over 1 clamps to full');
  assert.equal(out.models[2].remainingFraction, 1, 'a missing fraction is "not measured", i.e. full');
  assert.equal(out.models[2].modelId, 'oddball');

  // And the same map tolerance the model parser has: buckets keyed by id.
  const asMap = normaliseQuota({
    summary: { groups: { c: { buckets: { '5h': { displayName: '5-hour', remainingFraction: 0.5 } } } } },
    perModel: { buckets: { 'gemini-3-flash': { remainingFraction: 0.9 } } },
  });
  assert.equal(asMap.windows[0].name, '5-hour');
  assert.equal(asMap.models[0].modelId, 'gemini-3-flash', 'a bucket keyed by id keeps the id');
  assert.equal(asMap.models[0].remainingFraction, 0.9);
});

/* ---------- the User-Agent, derived from the install ---------- */

/**
 * The header is Go's `GOOS/GOARCH`, not Node's `process.platform`/`process.arch`.
 *
 * Two of the six spellings collide - `darwin` and `arm64` are the same word in
 * both tables - and an Apple Silicon Mac is the machine this was written on, so
 * the wrong table passed every check that machine could make. These cases fix
 * each platform explicitly rather than asking the host what it is, because a
 * test that reads `process.platform` proves only the one row the CI box sits on.
 */

const PLIST = (v) => `<plist><dict><key>CFBundleShortVersionString</key><string>${v}</string></dict></plist>`;

/** A candidate file of either kind, written somewhere disposable. */
function installAt(name, body) {
  const file = join(mkdtempSync(join(tmpdir(), 'aida-ide-')), name);
  writeFileSync(file, body);
  return file;
}

test('the User-Agent names the running platform, not the one it was written on', () => {
  const plist = installAt('Info.plist', PLIST('9.9.9'));
  // `paths` pins the lookup so no case can be answered by an IDE that happens
  // to be installed on the machine running the suite.
  const ua = (platform, arch) => {
    resetUserAgentCache();
    return userAgent({ platform, arch, paths: [plist] });
  };

  assert.equal(ua('win32', 'x64'), ag('9.9.9', 'windows', 'amd64'), 'win32 is Node\u2019s word; the wire says windows');
  assert.equal(ua('win32', 'arm64'), ag('9.9.9', 'windows', 'arm64'));
  assert.equal(ua('darwin', 'x64'), ag('9.9.9', 'darwin', 'amd64'), 'x64 is Node\u2019s word; the wire says amd64');
  assert.equal(ua('darwin', 'arm64'), ag('9.9.9', 'darwin', 'arm64'), 'the one row the old table got right');
  assert.equal(ua('linux', 'x64'), ag('9.9.9', 'linux', 'amd64'));
  assert.equal(ua('linux', 'arm64'), ag('9.9.9', 'linux', 'arm64'));
  resetUserAgentCache();
});

test('an unknown platform or architecture claims a build Antigravity actually ships', () => {
  // Antigravity ships darwin/linux x amd64/arm64 plus windows/amd64. Translating
  // `freebsd` or `ppc64` honestly would put a triple on the wire that the
  // backend has never issued, which it refuses like a bad credential.
  assert.equal(goPlatform('freebsd'), 'linux');
  assert.equal(goPlatform('sunos'), 'linux');
  assert.equal(goArch('ia32'), 'amd64');
  assert.equal(goArch('ppc64'), 'amd64');
  // And the three that are real pass through unchanged.
  assert.equal(goPlatform('win32'), 'windows');
  assert.equal(goPlatform('darwin'), 'darwin');
  assert.equal(goPlatform('linux'), 'linux');
});

test('the version is read from a plist on macOS and a package.json everywhere else', () => {
  const plist = installAt('Info.plist', PLIST('2.9.1'));
  assert.equal(ideVersion({ paths: [plist] }), '2.9.1');

  // The IDE is a VS Code fork, so on Windows and Linux the truth is the
  // Electron app's own package.json.
  const pkg = installAt('package.json', JSON.stringify({ name: 'Antigravity IDE', version: '1.15.8' }));
  assert.equal(ideVersion({ paths: [pkg] }), '1.15.8');

  // First readable candidate wins, so a stale install listed later is ignored.
  assert.equal(ideVersion({ paths: ['/nope/Info.plist', pkg, plist] }), '1.15.8');
});

test('a 2.6 install is claimed as 2.6: its own version is product.json ideVersion, not package.json (D404)', () => {
  // 2.6.0 keeps VS Code's version in package.json, below the floor, so reading
  // that alone claimed 2.5.5 for it.
  const dir = mkdtempSync(join(tmpdir(), 'aida-ag-ide-'));
  const product = join(dir, 'product.json');
  const pkg = join(dir, 'package.json');
  writeFileSync(product, JSON.stringify({ nameShort: 'Antigravity IDE', version: '1.107.0', ideVersion: '2.6.0' }));
  writeFileSync(pkg, JSON.stringify({ name: 'antigravity-ide', version: '1.107.0' }));
  assert.equal(ideVersion({ paths: [product, pkg] }), '2.6.0');
  resetUserAgentCache();
  assert.equal(userAgent({ platform: 'win32', arch: 'x64', paths: [product, pkg] }), ag('2.6.0', 'windows', 'amd64'));
  resetUserAgentCache();

  // An older build's product.json has no ideVersion and does not answer, so
  // its package.json still does — with product.json's `version` never read.
  const olderProduct = installAt('product.json', JSON.stringify({ nameShort: 'Antigravity', version: '1.99.0' }));
  const olderPkg = installAt('package.json', JSON.stringify({ name: 'Antigravity', version: '2.5.7' }));
  assert.equal(ideVersion({ paths: [olderProduct, olderPkg] }), '2.5.7');
  // And no install's product.json at all is no answer, not a throw.
  assert.equal(ideVersion({ paths: [join(dir, 'missing', 'product.json'), olderPkg] }), '2.5.7');
});

test('a version lookup that fails cannot fail the request', () => {
  resetUserAgentCache();
  // No install at all.
  assert.equal(ideVersion({ paths: [] }), null);
  assert.equal(ideVersion({ paths: ['/nope/Info.plist', '/nope/package.json'] }), null);

  // A file that exists and says nothing useful: a plist without the key, a
  // package.json truncated mid-upgrade, one with no version. Each is "this
  // candidate does not answer" rather than a throw - a header is never worth
  // failing a sign-in over, let alone startup.
  const empty = installAt('Info.plist', '<plist><dict></dict></plist>');
  const torn = installAt('package.json', '{"name":"Antigravity IDE","vers');
  const bare = installAt('package.json', JSON.stringify({ name: 'Antigravity IDE' }));
  assert.equal(ideVersion({ paths: [empty] }), null);
  assert.equal(ideVersion({ paths: [torn] }), null);
  assert.equal(ideVersion({ paths: [bare] }), null);

  // And the header still comes out whole, on the known-good fallback, with the
  // platform half still correct - the half this suite is about.
  resetUserAgentCache();
  assert.equal(
    userAgent({ platform: 'win32', arch: 'x64', paths: [torn] }),
    ag(MIN_VERSION, 'windows', 'amd64'),
  );
  resetUserAgentCache();
  assert.match(userAgent({ platform: 'linux', arch: 'x64', paths: [] }), shapeOf(ag('0.0.0', 'linux', 'amd64')));
  resetUserAgentCache();
});

test('a detected version below the floor is not claimed, because it costs models', () => {
  // Measured live: the version in this header decides which models the
  // subscription is offered, and the cut is between 2.5.0 and 2.5.2 - below it
  // 26 models come back, at or above it 32, the extra six being the newest
  // tiers including this repo's own default (`gemini-3.8-flash-high`). So an
  // older install is not the more honest claim, just the smaller dropdown.
  assert.equal(claimedVersion('1.107.0'), MIN_VERSION, 'a real install below the cut still claims the floor');
  assert.equal(claimedVersion('2.5.0'), MIN_VERSION);
  assert.equal(claimedVersion(null), MIN_VERSION, 'no install at all');
  assert.equal(claimedVersion(''), MIN_VERSION);

  // At or above it, the install speaks for itself - so a machine that upgrades
  // gets whatever the newer build unlocks, without a code change.
  assert.equal(claimedVersion('2.5.5'), '2.5.5');
  assert.equal(claimedVersion('2.6.0'), '2.6.0');
  assert.equal(claimedVersion('10.0.0'), '10.0.0', 'segments compare as numbers, not as text');

  // 1.107.0 vs 1.15.8 is the case string comparison gets backwards.
  assert.equal(claimedVersion('1.107.0', '1.15.8'), '1.107.0');
  assert.equal(claimedVersion('1.15.8', '1.107.0'), '1.107.0');

  // A malformed version reads as below the cut on the wire, so it does here.
  assert.equal(claimedVersion('not-a-version'), MIN_VERSION);
  assert.equal(claimedVersion('2.5'), MIN_VERSION, 'a missing segment is zero, so 2.5 < 2.5.5');
});

test('the floor reaches the header a real install builds', () => {
  const old = installAt('package.json', JSON.stringify({ name: 'Antigravity IDE', version: '1.107.0' }));
  resetUserAgentCache();
  // The platform half is still detected; only the version is floored.
  assert.equal(userAgent({ platform: 'win32', arch: 'x64', paths: [old] }), ag(MIN_VERSION, 'windows', 'amd64'));

  const fresh = installAt('package.json', JSON.stringify({ name: 'Antigravity IDE', version: '2.9.0' }));
  resetUserAgentCache();
  assert.equal(userAgent({ platform: 'darwin', arch: 'arm64', paths: [fresh] }), ag('2.9.0', 'darwin', 'arm64'));
  resetUserAgentCache();
});

test('the candidate paths follow each platform\u2019s real install root', () => {
  const win = idePaths({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', ProgramFiles: 'C:\\Program Files' } });
  // The install folder was renamed from `Antigravity` to `Antigravity IDE`, so a
  // machine that upgraded through the rename can have either.
  assert.ok(win.some((p) => p.includes('Antigravity IDE') && p.includes('AppData')), 'the per-user install');
  assert.ok(win.some((p) => p.includes('Program Files')), 'the machine-wide install');
  assert.ok(win.every((p) => /(product|package)\.json$/.test(p)), 'there is no plist on Windows');
  // Each install's product.json is asked before its package.json (D404).
  for (let i = 0; i < win.length; i += 2) {
    assert.ok(win[i].endsWith('product.json') && win[i + 1].endsWith('package.json'));
    assert.equal(win[i].replace('product.json', ''), win[i + 1].replace('package.json', ''));
  }

  const mac = idePaths({ platform: 'darwin', env: {}, home: '/Users/a' });
  assert.ok(mac[0].endsWith('product.json'), 'the IDE’s own version first');
  assert.ok(mac.indexOf(mac.find((p) => p.endsWith('Info.plist'))) < mac.indexOf(mac.find((p) => p.endsWith('package.json'))),
    'then the bundle, as it always was, before VS Code’s version');
  assert.ok(mac.some((p) => p.includes('Antigravity IDE.app')));

  const lin = idePaths({ platform: 'linux', env: {}, home: '/home/a' });
  assert.ok(lin.some((p) => p.includes('usr') && p.includes('share')));
  assert.ok(lin.some((p) => p.includes('opt')));
  assert.ok(lin.every((p) => /(product|package)\.json$/.test(p)));
  assert.ok(lin[0].endsWith('product.json'));

  // An environment with nothing set yields no candidates rather than paths
  // built out of `undefined`.
  assert.deepEqual(idePaths({ platform: 'win32', env: {} }), []);
});

test('config can pin the header for the day the backend stops accepting it', () => {
  // The backend answers a too-old version with "this version of Antigravity is
  // no longer supported", which reads like a broken credential. A full override
  // is the escape hatch, and it bypasses the memo so a config reload is not
  // shadowed by whatever was computed first.
  resetUserAgentCache();
  userAgent({ platform: 'linux', arch: 'x64', paths: [] });
  assert.equal(userAgent({ userAgent: ag('3.0.0', 'windows', 'amd64') }), ag('3.0.0', 'windows', 'amd64'));

  resetUserAgentCache();
  assert.equal(
    userAgent({ platform: 'win32', arch: 'arm64', ideVersion: '1.104.0', paths: [] }),
    ag('1.104.0', 'windows', 'arm64'),
    'a pinned version still gets a detected platform',
  );
  resetUserAgentCache();
});

/* ---------- the OAuth layer ---------- */

test('the consent URL carries the scopes and forces a refresh token', () => {
  const url = new URL(authUrl({ redirectUri: 'http://127.0.0.1:8787/subs/antigravity/callback' }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent', 'so Google returns a refresh token');
  assert.match(url.searchParams.get('scope'), /cloud-platform/);
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:8787/subs/antigravity/callback');
});

test('an access token is refreshed only when the cached one is near expiry', async () => {
  forgetAccess();
  await withHome(async (home) => {
    saveSub('antigravity', { refreshToken: 'r-1' }, { home });
    let refreshes = 0;
    const fetchImpl = async (u) => {
      if (String(u).includes('oauth2.googleapis.com/token')) {
        refreshes += 1;
        return new Response(JSON.stringify({ access_token: `t-${refreshes}`, expires_in: 3600 }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${u}`);
    };

    const first = await accessToken({ home, deps: { fetchImpl } });
    assert.equal(first, 't-1');
    // A second call inside the window reuses the cache — no second refresh.
    const second = await accessToken({ home, deps: { fetchImpl } });
    assert.equal(second, 't-1');
    assert.equal(refreshes, 1, 'the token is cached, not re-fetched every call');
    forgetAccess();
  });
});

test('no stored credential is a distinct, catchable state', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await assert.rejects(
      () => accessToken({ home, deps: { fetchImpl: async () => new Response('{}') } }),
      (err) => err.code === 'not_connected',
    );
  });
});

test('exchanging a code stores the refresh token and looks up the email', async () => {
  forgetAccess();
  await withHome(async (home) => {
    const fetchImpl = async (u) => {
      if (String(u).includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 't-x', refresh_token: 'r-new', expires_in: 3600 }), { status: 200 });
      }
      if (String(u).includes('userinfo')) {
        return new Response(JSON.stringify({ email: 'who@example.com' }), { status: 200 });
      }
      throw new Error(`unexpected ${u}`);
    };
    const out = await exchangeCode({
      code: 'abc', redirectUri: 'http://127.0.0.1:8787/subs/antigravity/callback', home, deps: { fetchImpl },
    });
    assert.equal(out.email, 'who@example.com');
    assert.equal(readSub('antigravity', { home }).refreshToken, 'r-new');
    assert.equal(subStatus('antigravity', { home }).email, 'who@example.com');
    forgetAccess();
  });
});

/* ---------- which cards are folded open ---------- */

test('a fold is remembered in .aida, apart from the credential that may not exist', async () => {
  await withHome((home) => {
    // Nothing recorded is not the same as everything shut — the panel's own
    // rule applies to a card nobody has folded, so absence has to stay absent.
    assert.deepEqual(subsExpanded({ home }), {});

    // A subscription that is signed *out*, and a placeholder that was never
    // built, are still cards that open and shut. Neither has a credential file
    // to hang this off, which is why it is not a field on the record.
    assert.equal(subStatus('copilot', { home }).connected, false);
    setSubExpanded('copilot', true, { home });
    setSubExpanded('antigravity', false, { home });
    assert.deepEqual(subsExpanded({ home }), { copilot: true, antigravity: false });

    // And it does not go near the token: signing in, and out again, leaves the
    // fold alone.
    saveSub('antigravity', { refreshToken: 'r-fold' }, { home });
    deleteSub('antigravity', { home });
    assert.equal(subsExpanded({ home }).antigravity, false);

    // The file is state, not a secret, but it lives in the same directory as
    // one — so it is written at the same mode rather than world-readable.
    //
    // On Windows the mode is not the mechanism: NTFS ignores it, and what
    // actually keeps this directory closed is the ACL `restrictToOwner` puts on
    // the store — asserted in `private-files.test.js`, which is where the
    // guarantee lives on that platform ([D191](../../SUMMARIZE.md#d191)). This
    // used to fail here as `438 !== 384` and read as a platform quirk, which is
    // how a credential file sitting at `644` went unnoticed.
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(home, 'panel.json')).mode & 0o777, 0o600);
    }
    assert.equal(readFileSync(join(home, 'panel.json'), 'utf8').includes('refreshToken'), false);
  });
});

test('a panel.json edited into nonsense loses the fold, not the request', async () => {
  await withHome((home) => {
    writeFileSync(join(home, 'panel.json'), 'not json at all');
    // The answer to "which cards are open" is "nothing has been recorded",
    // which is exactly the answer for a machine that has never folded one.
    assert.deepEqual(subsExpanded({ home }), {});
    // And a write over the top repairs it rather than throwing.
    setSubExpanded('claude', true, { home });
    assert.deepEqual(subsExpanded({ home }), { claude: true });
  });
});

test('the subs list says which cards are folded, and null for the ones nobody has', async () => {
  await withHome((home) => {
    setSubExpanded('antigravity', false, { home });
    const listed = createSubs({ home }).list();
    const by = Object.fromEntries(listed.map((s) => [s.id, s]));

    assert.equal(by.antigravity.expanded, false, 'left shut, and it stays shut');
    // `null`, never `false`. The panel reads `false` as "deliberately folded",
    // so defaulting to it here would fold every connected card on first sight.
    assert.equal(by.claude.expanded, null);
    assert.equal(by.codex.expanded, null);
    // Only the subscriptions that are built. The GitHub Copilot and Cursor
    // placeholders were rows that could be folded and never signed into.
    assert.deepEqual(listed.map((s) => s.id), ['antigravity', 'antigravity-cli', 'codex', 'claude']);
  });
});

/* ---------- the routes ---------- */

test('the callback is public and the panel routes need a token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // The callback carries no bearer token — it is Google's redirect — so it must
  // answer without one. A bad code is a stated failure, not a 401.
  const cb = await agent.fetch('/subs/antigravity/callback');
  assert.equal(cb.status, 400);
  assert.match(await cb.text(), /Sign-in failed/);

  // Everything the panel calls does need the token.
  const noAuth = await agent.fetch('/subs');
  assert.equal(noAuth.status, 401);

  const list = await (await agent.fetch('/subs', { headers: { authorization: `Bearer ${agent.token}` } })).json();
  const ids = list.subs.map((s) => s.id);
  assert.deepEqual(ids, ['antigravity', 'antigravity-cli', 'codex', 'claude'], 'the built subscriptions, and nothing that is not');
  assert.ok(list.subs.every((s) => s.built), 'no placeholder rows');
  assert.match(list.redirectUri, /\/subs\/antigravity\/callback$/);
});

test('login hands back a consent URL; an unknown subscription is a 404', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };

  const res = await (await agent.fetch('/subs/antigravity/login', { method: 'POST', headers: auth })).json();
  assert.match(res.authUrl, /accounts\.google\.com/);

  const bad = await agent.fetch('/subs/nope/login', { method: 'POST', headers: auth });
  assert.equal(bad.status, 404);
});

test('the fold is saved for any card, signed in or not, and only for a real subscription', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const put = (id, body) => agent.fetch(`/subs/${id}/expanded`, { method: 'PUT', headers: auth, body: JSON.stringify(body) });

  // Not gated on `connected`, unlike models and quota below: a signed-out card
  // folds too, and refusing it would leave exactly that card springing open on
  // every paint.
  assert.equal((await put('antigravity', { expanded: false })).status, 200);
  assert.equal((await (await put('claude', { expanded: true })).json()).expanded, true);

  const listed = await (await agent.fetch('/subs', { headers: auth })).json();
  assert.equal(listed.subs.find((s) => s.id === 'antigravity').expanded, false);
  assert.equal(listed.subs.find((s) => s.id === 'claude').expanded, true);

  // A boolean, because this becomes a value the panel reads back as one —
  // "yes" the string would round-trip as something that is not a fold.
  assert.equal((await put('antigravity', { expanded: 'yes' })).status, 400);
  assert.equal((await put('antigravity', {})).status, 400);
  // And the id is checked against the registry before it is written, so the
  // file cannot grow an entry for a subscription that does not exist.
  assert.equal((await put('nope', { expanded: true })).status, 404);
});

test('models and quota refuse a disconnected subscription with 409, not a blank list', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };

  const models = await agent.fetch('/subs/antigravity/models', { headers: auth });
  assert.equal(models.status, 409);
  assert.equal((await models.json()).error, 'not_connected');

  const quota = await agent.fetch('/subs/antigravity/quota', { headers: auth });
  assert.equal(quota.status, 409);
});

test('a connected subscription lists its models and quota end to end', async (t) => {
  forgetAccess();
  const agent = await startTestAgent();
  t.after(() => { agent.close(); forgetAccess(); globalThis.fetch = realFetch; });
  const auth = { authorization: `Bearer ${agent.token}` };

  // Sign it in by writing the credential the callback would have written, then
  // route the outbound calls through a stub keyed by URL.
  saveSub('antigravity', { refreshToken: 'r-live', email: 'live@example.com' }, { home: agent.ctx.config.home });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 't-live', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('fetchAvailableModels')) {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-3.7-flash-high', maxTokens: 1_048_576, maxOutputTokens: 65_536 }] }), { status: 200 });
    }
    if (url.includes('retrieveUserQuotaSummary')) {
      return new Response(JSON.stringify({ groups: [{ displayName: 'Consumer', buckets: [{ displayName: '5-hour', remainingFraction: 0.7, resetTime: '2026-08-22T14:20:00Z' }] }] }), { status: 200 });
    }
    if (url.includes('retrieveUserQuota')) {
      return new Response(JSON.stringify({ buckets: [{ modelId: 'gemini-3.7-flash-high', remainingFraction: 0.81 }] }), { status: 200 });
    }
    return realFetch(u, init);
  };

  const models = await (await agent.fetch('/subs/antigravity/models', { headers: auth })).json();
  assert.deepEqual(models.models, ['gemini-3.7-flash-high']);
  // This account is not offered the descriptor's named default, so the fall
  // back is the whole list — signing in fills the dropdown rather than leaving
  // it empty until a box is ticked. The named case is asserted below.
  assert.deepEqual(models.selected, ['gemini-3.7-flash-high']);
  // The window each model holds rides along, so the tab can label a Subs model
  // with the same "Xk ctx" fact a hosted model shows.
  assert.deepEqual(models.limits['gemini-3.7-flash-high'], { contextTokens: 1_048_576, maxOutputTokens: 65_536 });

  const quota = await (await agent.fetch('/subs/antigravity/quota', { headers: auth })).json();
  assert.equal(quota.windows[0].name, '5-hour');
  assert.equal(quota.models[0].remainingFraction, 0.81);
});

test('a Refresh asks the backend: it decides the list, a hand-added model stays, a new one comes unticked (D314)', async (t) => {
  forgetAccess();
  const agent = await startTestAgent();
  const realFetch = globalThis.fetch;
  t.after(() => { agent.close(); forgetAccess(); globalThis.fetch = realFetch; });
  const auth = { authorization: `Bearer ${agent.token}` };
  const home = agent.ctx.config.home;
  const refresh = () => agent.fetch('/subs/antigravity/models?source=saved', { headers: auth });

  // Signed out, a Refresh is refused like any other read.
  assert.equal((await refresh()).status, 409);

  saveSub('antigravity', { refreshToken: 'r', email: 'me@x.y' }, { home });
  const outbound = [];
  let backend = [{ name: 'models/from-backend', maxTokens: 9 }];
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return realFetch(u, init);
    outbound.push(url);
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    if (url.includes('fetchAvailableModels')) return new Response(JSON.stringify({ models: backend }), { status: 200 });
    return realFetch(u, init);
  };

  const first = await (await refresh()).json();
  assert.deepEqual(first.models, ['from-backend']);
  assert.deepEqual(first.added, [], 'a first answer has nothing to be new against');
  assert.equal(first.source, 'backend');
  assert.deepEqual(subCatalog('antigravity', { home }).models, ['from-backend'], 'what the backend said is kept');
  const backendLimit = first.limits['from-backend'];

  // The file edited by hand: a listed model's limit changed, a model added,
  // one ticked that has no limits entry at all.
  setSubLimits('antigravity', { 'from-backend': { contextTokens: 5 }, 'hand-added': { contextTokens: 7 } }, { home });
  setSubModels('antigravity', ['hand-added', 'hand-ticked'], { home });
  outbound.length = 0;

  const read = await (await refresh()).json();
  assert.ok(outbound.some((u) => u.includes('fetchAvailableModels')), 'Refresh asked the backend');
  assert.deepEqual(read.models, ['from-backend', 'hand-added', 'hand-ticked']);
  assert.deepEqual(read.limits['from-backend'], backendLimit, 'the backend decides a listed model');
  assert.deepEqual(read.limits['hand-added'], { contextTokens: 7 }, 'a model it never listed stays');
  assert.deepEqual(read.selected, ['hand-added', 'hand-ticked'], 'the hand-ticked model is kept, not dropped');

  // The backend moves on: one retired, one new.
  setSubModels('antigravity', ['from-backend', 'hand-added'], { home });
  backend = [{ name: 'models/newer', maxTokens: 11 }];
  const moved = await (await refresh()).json();
  assert.deepEqual(moved.models, ['newer', 'hand-added']);
  assert.deepEqual([moved.added, moved.retired], [['newer'], ['from-backend']]);
  assert.deepEqual(moved.selected, ['hand-added'], 'the retired model is unticked, and the new one is not ticked');
  assert.deepEqual(Object.keys(subLimits('antigravity', null, { home })).sort(), ['hand-added', 'newer']);
});

test('a fresh sign-in ticks the model the subscription is for, not all 28', async (t) => {
  forgetAccess();
  const agent = await startTestAgent();
  const realFetch = globalThis.fetch;
  t.after(() => { agent.close(); forgetAccess(); globalThis.fetch = realFetch; });
  const auth = { authorization: `Bearer ${agent.token}` };

  // The registry's own default, taken from the registry — a test that spelled
  // the id out again would pass while the two disagreed.
  const [wanted] = createSubs().get('antigravity').defaultModels;
  assert.ok(wanted, 'the descriptor names a default');

  saveSub('antigravity', { refreshToken: 'r', email: 'me@x.y' }, { home: agent.ctx.config.home });
  const offer = (names) => async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    if (url.includes('fetchAvailableModels')) return new Response(JSON.stringify({ models: names.map((n) => ({ name: `models/${n}` })) }), { status: 200 });
    return realFetch(u, init);
  };
  globalThis.fetch = offer(['claude-sonnet-4-6', wanted, 'gemini-3-flash', 'gpt-oss-120b-medium']);

  const read = await (await agent.fetch('/subs/antigravity/models', { headers: auth })).json();
  assert.equal(read.models.length, 4, 'all four are offered as tickable');
  assert.deepEqual(read.selected, [wanted], 'exactly one is ticked, and it is the named one');

  // And the dropdown agrees — the provider reads the selection live.
  const listed = await (await agent.fetch('/providers', { headers: auth })).json();
  const anti = listed.providers.find((p) => p.name === 'antigravity');
  assert.deepEqual(anti.models.map((m) => m.id), [wanted]);
  assert.equal(anti.model, wanted, 'and it is what a turn would go to');
});

test('a default the account cannot see falls back to the whole list, not to nothing', async (t) => {
  forgetAccess();
  const agent = await startTestAgent();
  const realFetch = globalThis.fetch;
  t.after(() => { agent.close(); forgetAccess(); globalThis.fetch = realFetch; });
  const auth = { authorization: `Bearer ${agent.token}` };

  saveSub('antigravity', { refreshToken: 'r', email: 'me@x.y' }, { home: agent.ctx.config.home });
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    // A backend that renamed the default away, or an account not granted it.
    if (url.includes('fetchAvailableModels')) return new Response(JSON.stringify({ models: [{ name: 'models/gemini-9-zeta' }, { name: 'models/claude-sonnet-4-6' }] }), { status: 200 });
    return realFetch(u, init);
  };

  const read = await (await agent.fetch('/subs/antigravity/models', { headers: auth })).json();
  assert.deepEqual(read.selected, ['gemini-9-zeta', 'claude-sonnet-4-6'], 'everything, rather than an empty dropdown or an arbitrary first row');
});

/* ---------- the model selection ---------- */

test('a selection is preserved across a re-authorisation, and cleared on sign-out', async () => {
  await withHome((home) => {
    saveSub('antigravity', { refreshToken: 'r-1', email: 'a@b.c' }, { home });
    assert.deepEqual(subSelection('antigravity', { home }), [], 'nothing ticked by default');

    setSubModels('antigravity', ['gemini-3-flash', 'gemini-3-flash', 'claude-sonnet-4-6'], { home });
    assert.deepEqual(subSelection('antigravity', { home }), ['gemini-3-flash', 'claude-sonnet-4-6'], 'deduped');

    // A refreshed token must not empty the person's choice.
    saveSub('antigravity', { refreshToken: 'r-2', email: 'a@b.c' }, { home });
    assert.deepEqual(subSelection('antigravity', { home }), ['gemini-3-flash', 'claude-sonnet-4-6']);
    assert.equal(readSub('antigravity', { home }).refreshToken, 'r-2', 'but the token did rotate');

    // Selecting into a disconnected subscription is a no-op, not a new file.
    deleteSub('antigravity', { home });
    assert.deepEqual(setSubModels('antigravity', ['x'], { home }), []);
    assert.equal(readSub('antigravity', { home }), null);
  });
});

/* ---------- the provider adapter ---------- */

function stubFetch(map) {
  return async (u) => {
    const url = String(u);
    for (const [needle, fn] of map) if (url.includes(needle)) return fn();
    throw new Error(`unexpected fetch ${url}`);
  };
}

async function drain(iter) {
  const events = [];
  for await (const e of iter) events.push(e);
  return events;
}

/**
 * The backend's answer, as it actually arrives: `text/event-stream`, one
 * `data:` line per frame.
 *
 * Each frame is delivered as its own chunk so the adapter is driven the way the
 * network drives it, rather than handed one string it could get right by
 * accident.
 */
function sse(frames) {
  const body = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      for (const f of frames) controller.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** One SSE frame carrying a set of parts. */
function frame(parts, { finishReason = null, usage = null } = {}) {
  return {
    response: {
      candidates: [{ ...(finishReason ? { finishReason } : {}), content: { role: 'model', parts } }],
      ...(usage ? { usageMetadata: usage } : {}),
    },
  };
}

test('a disconnected or unselected subscription answers with a stated error, not a throw', async () => {
  forgetAccess();
  await withHome(async (home) => {
    const p = createAntigravityProvider({ config: { home } });
    assert.equal(p.type, 'antigravity');
    assert.equal(p.model, null, 'no model while signed out');
    assert.deepEqual(p.models, [], 'and nothing for the dropdown');

    let events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(events[0].type, 'error');
    assert.equal(events[0].code, 'not_connected');

    // Connected but nothing ticked is its own distinct, readable state.
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(events[0].code, 'no_model_selected');
  });
});

test('a connected, selected model answers a turn and separates thinking from text', async () => {
  forgetAccess();
  await withHome(async (home) => {
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    setSubModels('antigravity', ['gemini-3.7-flash-high'], { home });

    const p = createAntigravityProvider({ config: { home } });
    assert.equal(p.model, 'gemini-3.7-flash-high', 'the ticked model is the one a turn goes to');
    assert.deepEqual(p.models.map((m) => m.id), ['gemini-3.7-flash-high']);

    let sent = null;
    const real = globalThis.fetch;
    globalThis.fetch = stubFetch([
      ['oauth2.googleapis.com/token', () => new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 })],
      // Three frames, because that is what streaming means: the thinking, the
      // prose, and the totals that only exist once it has stopped.
      ['streamGenerateContent', () => sse([
        frame([{ thought: true, text: 'let me think' }]),
        frame([{ text: 'the answer' }]),
        frame([], { finishReason: 'STOP', usage: { promptTokenCount: 12, candidatesTokenCount: 5 } }),
      ])],
    ]);
    // Capture the request body by wrapping once more.
    const captured = globalThis.fetch;
    globalThis.fetch = async (u, init) => { if (String(u).includes('streamGenerateContent')) sent = JSON.parse(init.body); return captured(u, init); };

    try {
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hello' }], system: 'be brief' }));
      const kinds = events.map((e) => e.type);
      assert.deepEqual(kinds, ['thinking', 'text', 'done']);
      assert.equal(events[0].text, 'let me think');
      assert.equal(events[1].text, 'the answer');
      assert.equal(events[2].stopReason, 'end_turn');
      assert.equal(events[2].usage.prompt_tokens, 12);

      // The request the adapter actually built: Gemini roles and a system block.
      assert.equal(sent.model, 'gemini-3.7-flash-high');
      assert.equal(sent.request.contents[0].role, 'user');
      assert.equal(sent.request.systemInstruction.parts[0].text, 'be brief');
    } finally {
      globalThis.fetch = real;
    }
  });
});

/* ---------- the tool dialect ---------- */

/** A signed-in provider plus the fetch stub the round is driven through. */
async function withProvider(home, handler, fn) {
  saveSub('antigravity', { refreshToken: 'r' }, { home });
  setSubModels('antigravity', ['gemini-3.7-flash-high'], { home });
  const p = createAntigravityProvider({ config: { home } });
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('streamGenerateContent')) {
      sent.push(JSON.parse(init.body));
      return handler(sent.length);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    return await fn(p, sent);
  } finally {
    globalThis.fetch = real;
  }
}

const SHELL_TOOL = {
  name: 'run_shell',
  description: 'Run a command.',
  input_schema: {
    type: 'object',
    properties: { command: { type: 'string' }, shell: { type: 'string', enum: ['powershell'] } },
    required: ['command'],
  },
};

test('a tool call comes back as tool_use, and the model turn replays byte for byte', async () => {
  forgetAccess();
  await withHome(async (home) => {
    // The signature is the whole point of this test. Gemini 3 signs its
    // reasoning into `thoughtSignature`, and a continuation that has lost it is
    // refused with a 400 — measured against the live backend, not assumed. So
    // the parts that came back have to go out again untouched.
    const signed = {
      thoughtSignature: 'EuMCCuACARFNMg-opaque-blob',
      functionCall: { name: 'run_shell', args: { command: 'Get-Location' }, id: 'call_1166280' },
    };

    await withProvider(home, (round) => (round === 1
      ? sse([frame([signed]), frame([{ text: '' }], { finishReason: 'STOP', usage: { promptTokenCount: 15, candidatesTokenCount: 26, thoughtsTokenCount: 157 } })])
      : sse([frame([{ text: 'You are in D:\\workspace' }], { finishReason: 'STOP' })])), async (p, sent) => {
      const first = await drain(p.stream({
        messages: [{ role: 'user', content: 'where am I?' }],
        tools: [SHELL_TOOL],
      }));

      // The house tool shape went out in Gemini's dialect.
      const decl = sent[0].request.tools[0].functionDeclarations[0];
      assert.equal(decl.name, 'run_shell');
      assert.deepEqual(decl.parameters, SHELL_TOOL.input_schema, 'the schema transfers untouched');
      assert.equal('input_schema' in decl, false, 'and not under its Anthropic name');

      const call = first.find((e) => e.type === 'tool_use');
      assert.deepEqual(call, {
        type: 'tool_use', id: 'call_1166280', name: 'run_shell', input: { command: 'Get-Location' },
      });

      const done = first.at(-1);
      assert.equal(done.type, 'done');
      assert.deepEqual(done.content[0], signed, 'the raw parts ride out on `done` for the replay');
      // 26 candidates + 157 thoughts. Counting only the candidates would
      // under-report this turn by six times, and thinking is billed.
      assert.equal(done.usage.completion_tokens, 183);

      // Round two: exactly what the chat loop pushes into `conversation`.
      await drain(p.stream({
        messages: [
          { role: 'user', content: 'where am I?' },
          { role: 'assistant', content: done.content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1166280', content: 'D:\\workspace' }] },
        ],
        tools: [SHELL_TOOL],
      }));

      const { contents } = sent[1].request;
      assert.equal(contents[1].role, 'model');
      assert.deepEqual(contents[1].parts[0], signed, 'verbatim — a stripped signature is a 400');
      assert.deepEqual(contents[2], {
        role: 'user',
        parts: [{
          functionResponse: { id: 'call_1166280', name: 'run_shell', response: { output: 'D:\\workspace' } },
        }],
      });
    });
  });
});

/* ---------- one subscription, three houses' models ---------- */

/**
 * Limits as the backend publishes them, recorded from `fetchAvailableModels`:
 * the thinking budget is per model and it is what the IDE sends, to the token.
 */
const RESOLD = {
  'gemini-3.7-flash-high': { contextTokens: 1_048_576, maxOutputTokens: 65_536, thinkingBudget: -1, supportsThinking: true },
  'claude-sonnet-4-6': { contextTokens: 250_000, maxOutputTokens: 64_000, thinkingBudget: 1024, supportsThinking: true },
  'gpt-oss-120b-medium': { contextTokens: 131_072, maxOutputTokens: 32_768, thinkingBudget: 8192, supportsThinking: true },
};

test('the thinking budget and whether a model thinks are stored only when the backend states them', () => {
  const limits = normaliseLimits({
    models: {
      'claude-sonnet-4-6': { maxTokens: 250_000, maxOutputTokens: 64_000, thinkingBudget: 1024, supportsThinking: true },
      'gemini-3.8-flash-high': { maxTokens: 1_048_576, maxOutputTokens: 65_536, thinkingBudget: -1, supportsThinking: true },
      'plain': { maxTokens: 8_000, maxOutputTokens: 1_000 },
    },
  });
  assert.equal(limits['claude-sonnet-4-6'].thinkingBudget, 1024);
  assert.equal(limits['claude-sonnet-4-6'].supportsThinking, true);
  assert.equal(limits['gemini-3.8-flash-high'].thinkingBudget, -1, '-1 is dynamic, and it is a stated value');
  assert.deepEqual(limits.plain, { contextTokens: 8_000, maxOutputTokens: 1_000 }, 'nothing invented for a model that said nothing');
});

test('a turn is sized for the model it names, not the one the provider is pointed at', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      setSubModels('antigravity', Object.keys(RESOLD), { home });
      setSubLimits('antigravity', RESOLD, { home });
      assert.equal(p.model, 'gemini-3.7-flash-high', 'the provider is pointed at Gemini');

      // Bound to Claude. This used to go out with Gemini's 65,536 ceiling and
      // come back `Request contains an invalid argument` on every message.
      await drain(p.stream({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }], system: 's' }));
      assert.deepEqual(sent[0].request.generationConfig, {
        maxOutputTokens: 64_000,
        thinkingConfig: { includeThoughts: true, thinkingBudget: 1024 },
      }, 'the IDE body for Claude, to the field — and no temperature beside thinking');
      assert.equal(sent[0].request.systemInstruction.role, 'user');

      await drain(p.stream({ model: 'gpt-oss-120b-medium', messages: [{ role: 'user', content: 'hi' }] }));
      assert.deepEqual(sent[1].request.generationConfig, {
        maxOutputTokens: 32_768,
        thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 },
      });

      // An ask above the ceiling is only ever a 400, never a longer reply.
      await drain(p.stream({ model: 'gpt-oss-120b-medium', maxTokens: 100_000, messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(sent[2].request.generationConfig.maxOutputTokens, 32_768);

      // And Overview reads the same seam the request is built from.
      assert.equal(p.describe({ model: 'claude-sonnet-4-6' }).maxOutputTokens, 64_000);
      assert.equal(p.describe({ model: 'claude-sonnet-4-6' }).thinkingBudget, 1024);
    });
  });
});

test('a record that states nothing is asked for its thoughts anyway, on a dynamic budget', async () => {
  /*
   * The rule this inverts, and why. It used to require `supportsThinking:
   * true` *and* a stated budget, so a record carrying neither was treated as a
   * model that does not reason — and no record this subscription has written
   * carries either field. Gemini reasons regardless and bills for it: a live
   * call spent 460 thinking tokens and returned not a word of them, because
   * `thinkingConfig` was never in the request and Google streams thoughts only
   * when they are asked for.
   */
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      setSubLimits('antigravity', { 'gemini-3.7-flash-high': { contextTokens: 1_048_576, maxOutputTokens: 65_536 } }, { home });
      await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.deepEqual(sent[0].request.generationConfig, {
        maxOutputTokens: 65_536,
        // -1 is the backend's own spelling of "as long as you judge you need",
        // and no temperature beside thinking, which is the rule either way.
        thinkingConfig: { includeThoughts: true, thinkingBudget: -1 },
      });
    });
  });
});

test('thinking that was billed for and not returned is said out loud', async () => {
  /*
   * The bill and the words are two different facts. Google charges
   * `thoughtsTokenCount` whether or not the thoughts come back, so a turn that
   * spent 460 tokens reasoning and streamed not one `thought` part is a model
   * that thought in silence — and from the panel that is indistinguishable
   * from one that did not think at all. It took a capture of the wire to tell
   * the two apart, which is the reason this is now said rather than inferred.
   */
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([
      frame([{ text: 'ok' }], { finishReason: 'STOP', usage: { candidatesTokenCount: 26, thoughtsTokenCount: 460 } }),
    ]), async (p) => {
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      const said = events.filter((e) => e.type === 'thinking');
      assert.equal(said.length, 1);
      assert.equal(said[0].text, '', 'not the model\u2019s words, because there were none');
      assert.match(said[0].stated, /Reasoned/);
    });
  });
});

test('a turn whose thoughts arrived is not also reported as silent', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([
      frame([{ thought: true, text: 'Weighing it up.' }, { text: 'ok' }], {
        finishReason: 'STOP', usage: { candidatesTokenCount: 26, thoughtsTokenCount: 460 },
      }),
    ]), async (p) => {
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.deepEqual(events.filter((e) => e.type === 'thinking').map((e) => e.text), ['Weighing it up.']);
    });
  });
});

test('a model that was never asked for its thoughts is not reported as withholding them', async () => {
  // `supportsThinking: false` is the one thing that turns the request off, and
  // a model that was not asked is not keeping anything back.
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([
      frame([{ text: 'ok' }], { finishReason: 'STOP', usage: { candidatesTokenCount: 26, thoughtsTokenCount: 460 } }),
    ]), async (p) => {
      setSubLimits('antigravity', {
        'gemini-3.7-flash-high': { contextTokens: 1_048_576, maxOutputTokens: 65_536, supportsThinking: false },
      }, { home });
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(events.filter((e) => e.type === 'thinking').length, 0);
    });
  });
});

test('a model that states it does not think is not asked to', async () => {
  // The one thing that still turns it off, and it has to be said outright.
  // Silence is not a refusal; `supportsThinking: false` is.
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      setSubLimits('antigravity', {
        'gemini-3.7-flash-high': { contextTokens: 1_048_576, maxOutputTokens: 65_536, supportsThinking: false },
      }, { home });
      await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.deepEqual(sent[0].request.generationConfig, { temperature: 0.7, maxOutputTokens: 65_536 });
      assert.equal(p.describe().thinking, 'off · stated');
    });
  });
});

test('Claude\'s streamed reasoning is replayed as one signed thought, the way the IDE sends it', async () => {
  forgetAccess();
  await withHome(async (home) => {
    // The parts Claude streams through Antigravity, recorded: empty text, three
    // thought fragments, an empty one, the signature on a sixth, the call, and
    // another empty text. Replayed as they came, the backend made each fragment
    // its own thinking block — `thinking.signature: Field required` — and each
    // empty text its own text block — `text.text: Field required`.
    const streamed = [
      { text: '' },
      { thought: true, text: 'The user wants ' },
      { thought: true, text: 'me to run ' },
      { thought: true, text: 'echo.' },
      { thought: true, text: '' },
      { thought: true, thoughtSignature: 'SIG-A', text: '' },
      { functionCall: { name: 'run_shell', args: { command: 'echo hi' }, id: 'toolu_1' } },
      { text: '' },
    ];
    let round = 0;
    await withProvider(home, () => {
      round += 1;
      return round === 1
        ? sse([frame(streamed, { finishReason: 'STOP' })])
        : sse([frame([{ text: 'it printed hi' }], { finishReason: 'STOP' })]);
    }, async (p, sent) => {
      const first = await drain(p.stream({ messages: [{ role: 'user', content: 'run echo' }], tools: [SHELL_TOOL] }));
      const done = first.find((e) => e.type === 'done');
      const call = first.find((e) => e.type === 'tool_use');

      await drain(p.stream({
        messages: [
          { role: 'user', content: 'run echo' },
          { role: 'assistant', content: done.content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'hi' }] },
        ],
        tools: [SHELL_TOOL],
      }));

      const model = sent[1].request.contents[1];
      assert.equal(model.role, 'model');
      assert.deepEqual(model.parts, [
        { thought: true, text: 'The user wants me to run echo.', thoughtSignature: 'SIG-A' },
        { functionCall: { name: 'run_shell', args: { command: 'echo hi' }, id: 'toolu_1' } },
      ]);
      // What was collected is still what arrived. The shaping happens at replay,
      // so a conversation saved before this works again without a rewrite.
      assert.deepEqual(done.content, streamed);
    });
  });
});

test('a call with no arguments is replayed with args {}: Claude behind Antigravity sent none, and its tool_use needs input (D400)', async () => {
  forgetAccess();
  await withHome(async (home) => {
    // Recorded live: `list_memory {}` from Claude through Antigravity, with no `args`.
    const streamed = [
      { thought: true, thoughtSignature: 'SIG-B', text: 'Check memory first.' },
      { functionCall: { name: 'list_memory', id: 'toolu_9' } },
    ];
    let round = 0;
    await withProvider(home, () => {
      round += 1;
      return round === 1
        ? sse([frame(streamed, { finishReason: 'STOP' })])
        : sse([frame([{ text: 'done' }], { finishReason: 'STOP' })]);
    }, async (p, sent) => {
      const first = await drain(p.stream({ messages: [{ role: 'user', content: 'call me Sam' }], tools: [SHELL_TOOL] }));
      const done = first.find((e) => e.type === 'done');
      const call = first.find((e) => e.type === 'tool_use');
      assert.deepEqual(call.input, {}, 'the model is told it was called with nothing');
      await drain(p.stream({
        messages: [
          { role: 'user', content: 'call me Sam' },
          { role: 'assistant', content: done.content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: '{}' }] },
        ],
        tools: [SHELL_TOOL],
      }));
      assert.deepEqual(sent[1].request.contents[1].parts, [
        { thought: true, thoughtSignature: 'SIG-B', text: 'Check memory first.' },
        { functionCall: { name: 'list_memory', id: 'toolu_9', args: {} } },
      ]);
      assert.deepEqual(done.content, streamed, 'kept as it arrived; shaped at replay, so a saved conversation works again too');
    });
  });
});

test('two signed thoughts are never folded into one, and a turn of nothing is not sent', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      await drain(p.stream({
        messages: [
          { role: 'user', content: 'a' },
          {
            role: 'assistant',
            content: [
              { thought: true, text: 'first', thoughtSignature: 'S1' },
              { thought: true, text: 'second' },
              { thought: true, text: '', thoughtSignature: 'S2' },
              // A signature on an empty text is load-bearing and stays.
              { text: '', thoughtSignature: 'S3' },
            ],
          },
          { role: 'user', content: 'b' },
          { role: 'assistant', content: [{ text: '' }, { thought: true, text: '' }] },
          { role: 'user', content: 'c' },
        ],
      }));
      const contents = sent[0].request.contents;
      assert.deepEqual(contents.map((c) => c.role), ['user', 'model', 'user', 'user'],
        'the empty model turn is gone rather than sent as an empty parts array');
      assert.deepEqual(contents[1].parts, [
        { thought: true, text: 'first', thoughtSignature: 'S1' },
        { thought: true, text: 'second', thoughtSignature: 'S2' },
        { text: '', thoughtSignature: 'S3' },
      ]);
    });
  });
});

test('a failed command reaches the model as an error, not as output', async () => {
  forgetAccess();
  await withHome(async (home) => {
    const call = { functionCall: { name: 'run_shell', args: {}, id: 'c1' } };
    await withProvider(home, () => sse([frame([call], { finishReason: 'STOP' })]), async (p, sent) => {
      const first = await drain(p.stream({ messages: [{ role: 'user', content: 'go' }], tools: [SHELL_TOOL] }));
      const content = first.at(-1).content;
      await drain(p.stream({
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'not found', is_error: true }] },
        ],
        tools: [SHELL_TOOL],
      }));
      assert.deepEqual(
        sent[1].request.contents[2].parts[0].functionResponse.response,
        { error: 'not found' },
        'a model told a failure was output will build on a result that never happened',
      );
    });
  });
});

test('a result whose call cannot be named is sent as text, not under a guessed name', async () => {
  forgetAccess();
  await withHome(async (home) => {
    // Nothing in the history names `mystery-id` — a session resumed from disk
    // stores the assistant turn as prose, so the call it answered is gone. A
    // guessed name is a 400 that loses the whole turn; text still carries the
    // output to the model.
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      await drain(p.stream({
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: 'I ran it.' },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'mystery-id', content: 'the output' }] },
        ],
        tools: [SHELL_TOOL],
      }));
      const parts = sent[0].request.contents[2].parts;
      assert.equal(parts[0].functionResponse, undefined);
      assert.match(parts[0].text, /the output/);
    });
  });
});

test('a call the backend did not name still answers, through an id that carries the name', async () => {
  forgetAccess();
  await withHome(async (home) => {
    // `id` is the backend's field, and an absent one would leave a tool result
    // with nothing to attach it to. The synthesised id carries the name.
    const call = { functionCall: { name: 'run_shell', args: { command: 'ls' } } };
    await withProvider(home, () => sse([frame([call], { finishReason: 'STOP' })]), async (p, sent) => {
      const first = await drain(p.stream({ messages: [{ role: 'user', content: 'go' }], tools: [SHELL_TOOL] }));
      const use = first.find((e) => e.type === 'tool_use');
      assert.equal(use.id, 'ag-0-run_shell');

      await drain(p.stream({
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: first.at(-1).content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'files' }] },
        ],
        tools: [SHELL_TOOL],
      }));
      const { functionResponse } = sent[1].request.contents[2].parts[0];
      assert.equal(functionResponse.name, 'run_shell');
      assert.equal('id' in functionResponse, false, 'an id we invented is not offered back as a reference');
    });
  });
});

test('no tools on the request means no tools in the body', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'hi' }], { finishReason: 'STOP' })]), async (p, sent) => {
      await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal('tools' in sent[0].request, false, 'an empty tools key is not the same as none');
    });
  });
});

test('one unreadable frame does not cost the rest of the answer', async () => {
  forgetAccess();
  await withHome(async (home) => {
    const body = new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode(`data: ${JSON.stringify(frame([{ text: 'first' }]))}\n\n`));
        c.enqueue(enc.encode('data: {not json\n\n'));
        c.enqueue(enc.encode(`data: ${JSON.stringify(frame([{ text: 'second' }], { finishReason: 'STOP' }))}\n\n`));
        c.close();
      },
    });
    await withProvider(
      home,
      () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      async (p) => {
        const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
        assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => e.text), ['first', 'second']);
        assert.equal(events.at(-1).type, 'done', 'and the turn still ends properly');
      },
    );
  });
});

test('a backend refusal is a wrappable error event with the vendor message', async () => {
  forgetAccess();
  await withHome(async (home) => {
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    setSubModels('antigravity', ['gemini-3-flash'], { home });
    const p = createAntigravityProvider({ config: { home } });

    const real = globalThis.fetch;
    globalThis.fetch = stubFetch([
      ['oauth2.googleapis.com/token', () => new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 })],
      ['streamGenerateContent', () => new Response(JSON.stringify({ error: { message: 'quota exhausted for this model' } }), { status: 429 })],
    ]);
    try {
      const events = await drain(p.stream({ messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(events[0].type, 'error');
      assert.match(events[0].message, /quota exhausted/);
    } finally {
      globalThis.fetch = real;
    }
  });
});

test('setModel only accepts a ticked model, and describe reports what a turn sends', async () => {
  await withHome((home) => {
    saveSub('antigravity', { refreshToken: 'r' }, { home });
    setSubModels('antigravity', ['a', 'b'], { home });
    const p = createAntigravityProvider({ config: { home } });

    assert.throws(() => p.setModel('c'), (e) => e.code === 'model_not_offered');
    assert.deepEqual(p.setModel('b'), { name: 'antigravity', model: 'b', changed: true });
    assert.equal(p.model, 'b');

    // Un-tick the active one: the turn falls back to the first still-ticked.
    setSubModels('antigravity', ['a'], { home });
    assert.equal(p.model, 'a');

    const d = p.describe();
    assert.equal(d.model, 'a');
    assert.equal(d.stream, true, 'it streams like the other three now');
    assert.ok(Number.isFinite(d.maxOutputTokens));
  });
});

/* ---------- the provider in the registry and the picker ---------- */

test('the subscription is a provider, and its ticked models reach /providers', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };
  const home = agent.ctx.config.home;

  const before = await (await agent.fetch('/providers', { headers: auth })).json();
  const anti = before.providers.find((p) => p.name === 'antigravity');
  assert.ok(anti, 'listed as a provider even while signed out');
  assert.equal(anti.type, 'antigravity');
  assert.equal(anti.models, undefined, 'but offers nothing to the dropdown while signed out');

  // Sign it in, then read its models — the first read defaults the selection to
  // all available, which is what makes them appear in the dropdown on sign-in.
  saveSub('antigravity', { refreshToken: 'r', email: 'me@x.y' }, { home });
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; forgetAccess(); });
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    if (url.includes('fetchAvailableModels')) return new Response(JSON.stringify({ models: [{ name: 'models/gemini-3.7-flash-high' }, { name: 'models/gemini-3-flash' }] }), { status: 200 });
    return realFetch(u, init);
  };
  forgetAccess();
  const read = await (await agent.fetch('/subs/antigravity/models', { headers: auth })).json();
  assert.deepEqual(read.selected, ['gemini-3.7-flash-high', 'gemini-3-flash'], 'defaulted to all on first read');

  const after = await (await agent.fetch('/providers', { headers: auth })).json();
  const anti2 = after.providers.find((p) => p.name === 'antigravity');
  assert.deepEqual(anti2.models.map((m) => m.id), ['gemini-3.7-flash-high', 'gemini-3-flash'], 'now it offers them');
  assert.equal(anti2.model, 'gemini-3.7-flash-high', 'the first is active by default');

  // Narrowing through the route: untick one.
  await agent.fetch('/subs/antigravity/models', {
    method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ models: ['gemini-3-flash'] }),
  });
  const narrowed = await (await agent.fetch('/providers', { headers: auth })).json();
  assert.deepEqual(narrowed.providers.find((p) => p.name === 'antigravity').models.map((m) => m.id), ['gemini-3-flash']);

  // A deliberate empty stays empty — it is not re-defaulted on the next read.
  await agent.fetch('/subs/antigravity/models', {
    method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ models: [] }),
  });
  const reread = await (await agent.fetch('/subs/antigravity/models', { headers: auth })).json();
  assert.deepEqual(reread.selected, [], 'an emptied selection is respected, not re-filled');
  const cleared = await (await agent.fetch('/providers', { headers: auth })).json();
  assert.equal(cleared.providers.find((p) => p.name === 'antigravity').models, undefined);
});

test('a subscription states each model window where the context bar reads it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };
  const home = agent.ctx.config.home;

  saveSub('antigravity', { refreshToken: 'r', email: 'me@x.y' }, { home });
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; forgetAccess(); });
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    if (url.includes('fetchAvailableModels')) {
      return new Response(JSON.stringify({
        models: [
          { name: 'models/gemini-3.7-flash-high', maxTokens: 1_048_576, maxOutputTokens: 65_536 },
          { name: 'models/mystery-1' }, // states nothing about its window
        ],
      }), { status: 200 });
    }
    return realFetch(u, init);
  };
  forgetAccess();
  await agent.fetch('/subs/antigravity/models', { headers: auth });

  const listed = await (await agent.fetch('/providers', { headers: auth })).json();
  const anti = listed.providers.find((p) => p.name === 'antigravity');
  assert.equal(anti.models[0].contextTokens, 1_048_576, 'the window travels with the model, not only with the provider');
  assert.equal(anti.models[1].contextTokens, null, 'a model that stated no window is null, not a guess');

  // The panel is the thing that has to find it, so ask the panel's own
  // function rather than trusting the shape ([D139](../../SUMMARIZE.md#d139)).
  // `usageOf` was the bug: it looks the window up on the picked model's entry
  // in this list and nowhere else, so a subscription that stated it only on the
  // provider measured every turn against nothing.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const from = panelJs.indexOf('function usageOf(');
  const usageOf = new Function(
    'providerCache',
    `${panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2)}\nreturn usageOf;`,
  )(listed.providers);

  // The shape the Antigravity adapter reports: Gemini's own counts, mapped.
  const bar = usageOf({ prompt_tokens: 12_000, completion_tokens: 400 }, 'antigravity', 'gemini-3.7-flash-high');
  assert.deepEqual(bar, { used: 12_400, size: 1_048_576 }, 'both halves counted, against the model\'s window');
  // Autocompact needs the same denominator: no size, no share, no compaction.
  assert.ok(bar.used / bar.size > 0, 'the share has something to divide by');
  assert.equal(usageOf({ prompt_tokens: 10 }, 'antigravity', 'mystery-1').size, null, 'and stays dark where nothing is known');
});

test('setting models refuses a disconnected subscription and a bad shape', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const disc = await agent.fetch('/subs/antigravity/models', { method: 'PUT', headers: auth, body: JSON.stringify({ models: ['x'] }) });
  assert.equal(disc.status, 409);

  saveSub('antigravity', { refreshToken: 'r' }, { home: agent.ctx.config.home });
  const bad = await agent.fetch('/subs/antigravity/models', { method: 'PUT', headers: auth, body: JSON.stringify({ models: [1, 2] }) });
  assert.equal(bad.status, 400);
});

test('the picker skips a provider with no model and labels a subscription "subs"', () => {
  // `chatChoices` is panel-side and the panel cannot be imported, so it is
  // lifted and run — a subscription listed but unselected must not become an
  // option pointing at a null model ([D139](../../SUMMARIZE.md#d139)).
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const lift = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  };
  // The panel's own set, taken from the panel rather than restated here — a
  // test that spelled it out again would pass while the two disagreed.
  // And the keys' (D380), which the same line reads for a key's kind.
  const subTypes = [/^const SUB_TYPES = new Set\(\[.*\]\);$/m, /^const KEY_TYPES = new Set\(\[.*\]\);$/m].map((re) => panelJs.match(re)[0]).join('\n');
  const chatChoices = new Function(
    `${subTypes}\n${lift('subTypeOf')}\n${lift('subProviderName')}\n${lift('vendorModel')}\n${lift('chatChoices')}\nreturn chatChoices;`,
  )();

  const choices = chatChoices([
    { name: 'antigravity', type: 'antigravity', ok: true, model: null }, // signed out — no models
    {
      name: 'antigravity',
      type: 'antigravity',
      ok: true,
      model: 'gemini-3.8-flash-high',
      models: [{ id: 'gemini-3.8-flash-high', vendor: 'google' }, { id: 'claude-sonnet-4-6', vendor: 'anthropic' }],
    },
    {
      name: 'openrouter',
      type: 'openai-compat',
      ok: true,
      model: 'openai/gpt-5.6-luna',
      models: [{ id: 'openai/gpt-5.6-luna', vendor: 'openai' }],
    },
    { name: 'lfm2.5-230m', type: 'local', ok: true, model: 'LFM2.5-230M', meta: { vendor: 'liquidai' } },
  ]);
  // Three columns answering three questions: how the turn is paid for, whose
  // connection carries it, and which model. The provider fills the middle
  // column — a subscription standing in the maker's slot is the bug this
  // asserts against.
  const subs = choices.filter((c) => c.label.startsWith('subs · '));
  assert.equal(subs.length, 2, 'the signed-out subscription contributes nothing');
  assert.equal(subs[0].label, 'subs · antigravity · google/gemini-3.8-flash-high');
  assert.equal(subs[1].label, 'subs · antigravity · anthropic/claude-sonnet-4-6');
  // An id that already carries its vendor is not prefixed a second time.
  assert.equal(
    choices.find((c) => c.provider === 'openrouter').label,
    'api · openrouter · openai/gpt-5.6-luna',
  );
  // A local provider carries one model and is named after it, so there is no
  // middle column to fill — `lfm2.5-230m · liquidai/LFM2.5-230M` would be the
  // same word twice.
  assert.equal(
    choices.find((c) => c.provider === 'lfm2.5-230m').label,
    'local · liquidai/LFM2.5-230M',
  );
  assert.ok(!choices.some((c) => c.model == null), 'no option points at a null model');
});

test('a model that already names its vendor is not prefixed with it twice', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const from = panelJs.indexOf('function vendorModel(');
  const vendorModel = new Function(
    `${panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2)}\nreturn vendorModel;`,
  )();

  assert.equal(vendorModel('google', 'gemini-3.8-flash-high'), 'google/gemini-3.8-flash-high');
  assert.equal(vendorModel('openai', 'openai/gpt-5.6-luna'), 'openai/gpt-5.6-luna', 'already qualified');
  // Nothing known about the maker: the bare id, rather than a guessed prefix.
  assert.equal(vendorModel(null, 'something-new-1'), 'something-new-1');
  assert.equal(vendorModel('google', null), null);
});

test('a model is credited to whoever made it, not to the subscription reselling it', () => {
  // The families the subscription actually offers, plus the fallback. Asserted
  // on the agent's own function rather than on the label, so the mapping is
  // tested where it lives.
  assert.equal(vendorOf('gemini-3.8-flash-high'), 'google');
  assert.equal(vendorOf('claude-sonnet-4-6'), 'anthropic');
  assert.equal(vendorOf('gpt-oss-120b-medium'), 'openai');
  assert.equal(vendorOf('deepseek-v4-flash'), 'deepseek');
  assert.equal(vendorOf('Qwen3.5-32B'), 'alibaba', 'case is not part of the id');
  // A family nothing here knows answers null, and the picker names the
  // subscription instead — honest, rather than a guess in the maker's column.
  assert.equal(vendorOf('something-new-1'), null);
  assert.equal(vendorOf(''), null);
  assert.equal(vendorOf(undefined), null);
  // Prefix-anchored: a model that merely mentions a family is not credited to it.
  assert.equal(vendorOf('acme-gemini-clone'), null);
});

/**
 * The chat picker's two lifted helpers, run against the panel's own SUB_TYPES.
 *
 * Same reasoning as the test above: the panel touches the DOM at module scope
 * and cannot be imported, so the functions are lifted and run ([D139](../../SUMMARIZE.md#d139)).
 */
function liftPicker() {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const lift = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  };
  // And the keys' (D380), which the same line reads for a key's kind.
  const subTypes = [/^const SUB_TYPES = new Set\(\[.*\]\);$/m, /^const KEY_TYPES = new Set\(\[.*\]\);$/m].map((re) => panelJs.match(re)[0]).join('\n');
  return new Function(
    `${subTypes}\n${lift('subTypeOf')}\n${lift('subProviderName')}\n${lift('vendorModel')}\n${lift('chatChoices')}\n${lift('effortOptionsFor')}`
    + `\nreturn { chatChoices, effortOptionsFor };`,
  )();
}

test('a subscription that is not signed in is not offered in the chat picker', () => {
  // The provider reports a model even when signed out — `currentModel()` falls
  // back to a hard-coded id when nothing is ticked — so without `connected` a
  // signed-out Claude was a choice whose only answer is `not_connected`.
  const { chatChoices } = liftPicker();

  const choices = chatChoices([
    { name: 'claude', type: 'claude', ok: true, connected: false, model: 'claude-haiku-4-5-20251001' },
    {
      name: 'codex', type: 'codex', ok: true, connected: true,
      model: 'gpt-5.6-luna', models: [{ id: 'gpt-5.6-luna', vendor: 'openai' }],
    },
    // No `connected` field at all: an api provider, which is not a
    // subscription and must not be filtered by a question it never answers.
    { name: 'openrouter', type: 'openai-compat', ok: true, model: 'openai/gpt-5.6-luna' },
  ]);

  assert.ok(!choices.some((c) => c.provider === 'claude'), 'the signed-out subscription is gone entirely');
  assert.ok(choices.some((c) => c.provider === 'codex'), 'the connected one stays');
  assert.ok(choices.some((c) => c.provider === 'openrouter'), 'and a provider with no such field is untouched');
});

test('effort rungs come from the model, and a model with none disables the control', () => {
  const { effortOptionsFor } = liftPicker();
  const providers = [
    {
      name: 'claude', type: 'claude', ok: true, connected: true, model: 'claude-opus-5',
      options: { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], effort: 'high' },
    },
    {
      // Antigravity's request body has no effort field, so there is one rung
      // and nothing to choose between.
      name: 'antigravity', type: 'antigravity', ok: true, connected: true, model: 'gemini-3.8-flash-high',
      options: { efforts: ['none'], effort: 'none' },
    },
    {
      name: 'openrouter', type: 'openai-compat', ok: true, model: 'openai/gpt-5.6-luna',
      options: {
        efforts: ['low', 'high', 'max'],
        effort: 'max',
        byModel: {
          'openai/gpt-5.6-luna': { efforts: ['low', 'high', 'max'], effort: 'max' },
          'google/gemini-3.7-flash': { efforts: ['low', 'medium', 'high'], effort: 'high' },
        },
      },
    },
    { name: 'lfm2.5-230m', type: 'local', ok: true, model: 'LFM2.5-230M' },
  ];

  // A subscription's rung is per subscription, so it is the same whichever of
  // its models is picked.
  const claude = effortOptionsFor(providers, 'claude', 'claude-opus-5');
  assert.equal(claude.effort, 'high');
  assert.equal(claude.disabled, false);
  assert.ok(claude.efforts.includes('max'));

  const antigravity = effortOptionsFor(providers, 'antigravity', 'gemini-3.8-flash-high');
  assert.deepEqual(antigravity.efforts, ['none']);
  assert.equal(antigravity.effort, 'none');
  assert.equal(antigravity.disabled, true, 'one rung is not a choice');

  // An api provider's rungs are per model: two models of one provider differ,
  // which is the whole reason this is not a single value.
  const luna = effortOptionsFor(providers, 'openrouter', 'openai/gpt-5.6-luna');
  assert.deepEqual(luna.efforts, ['low', 'high', 'max']);
  assert.equal(luna.effort, 'max');
  const gemini = effortOptionsFor(providers, 'openrouter', 'google/gemini-3.7-flash');
  assert.deepEqual(gemini.efforts, ['low', 'medium', 'high']);
  assert.equal(gemini.effort, 'high');

  // A local model has no rungs to publish, and neither has a provider that is
  // not in the list at all.
  const local = effortOptionsFor(providers, 'lfm2.5-230m', 'LFM2.5-230M');
  assert.deepEqual(local.efforts, ['none']);
  assert.equal(local.disabled, true);
  assert.equal(effortOptionsFor(providers, 'gone', 'x').disabled, true);
});

/* ---------- a selection belongs to the account that made it ---------- */

test('clearing a selection puts a connection back to having never chosen', async () => {
  await withHome((home) => {
    saveSub('claude', { refreshToken: 'r', email: 'someone@example.com' }, { home });
    setSubModels('claude', ['claude-opus-5'], { home });
    setSubLimits('claude', { 'claude-opus-5': { contextTokens: 200_000 } }, { home });

    assert.equal(hasSubSelection('claude', { home }), true);
    assert.equal(clearSubSelection('claude', { home }), true);

    // Absent, not empty. `[]` is a person saying "show me nothing" and would
    // still count as a choice, which is what stops the defaults being seeded.
    assert.equal(hasSubSelection('claude', { home }), false);
    assert.deepEqual(subSelection('claude', { home }), []);
    assert.equal(subLimits('claude', { home }), null, 'and what the account could hold goes with them');

    // The credential and the address are not collateral: this is about which
    // boxes are ticked, not about who is signed in.
    const stored = readSub('claude', { home });
    assert.equal(stored.refreshToken, 'r');
    assert.equal(stored.email, 'someone@example.com');

    // Nothing to clear is not a failure, and a subscription nobody has signed
    // into is not given a record by being asked about.
    assert.equal(clearSubSelection('claude', { home }), false);
    assert.equal(clearSubSelection('codex', { home }), false);
    assert.equal(readSub('codex', { home }), null);
  });
});

test('signing in clears the ticks before it seeds them, and signing out clears them too', async (t) => {
  /*
   * The bug this closes: `ensureDefaultSelection` only seeds a connection that
   * has *never* chosen, so a tick list left by a previous account is not
   * corrected by it — it is the thing that stops it running. Signing in as
   * someone else kept the old account's models in the dropdown, where they do
   * not answer. On a fresh install the boxes had to be cleared by hand first,
   * which is exactly what was reported.
   */
  const source = readFileSync(new URL('../src/routes/subs.js', import.meta.url), 'utf8');
  const callback = source.slice(source.indexOf('const { email } = await sub.auth.exchangeCode('));
  const body = callback.slice(0, callback.indexOf('log.info(' + String.fromCharCode(39) + 'sub_connected'));
  // `account`: the account this sign-in is for (D344).
  assert.ok(body.includes('clearSubSelection(account'), 'the sign-in clears what was ticked');
  assert.ok(body.indexOf('clearSubSelection(account') < body.indexOf('ensureDefaultSelection('),
    'and clears it *before* seeding, or the seeding is skipped');

  // And the way out. Driven through the real route, because the store rebuilds
  // a record from a CLI credential file when it finds one — a signed-out
  // subscription must not come back wearing the last account's ticks.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };

  saveSub('antigravity', { refreshToken: 'r', email: 'someone@example.com' }, { home });
  setSubModels('antigravity', ['gemini-3.8-flash-high'], { home });
  assert.equal(hasSubSelection('antigravity', { home }), true);

  const out = await agent.fetch('/subs/antigravity/logout', { method: 'POST', headers: auth });
  assert.equal(out.status, 200);
  assert.equal(hasSubSelection('antigravity', { home }), false, 'the ticks went with the sign-out');
});


/* ---------- D275: the IDE's envelope, session and level ---------- */

test('a Claude model is asked at the level its name carries; no other family is', () => {
  assert.equal(thinkingLevelFor('claude-sonnet-5-5-low'), 'LOW');
  assert.equal(thinkingLevelFor('claude-opus-5-5-medium'), 'MEDIUM');
  assert.equal(thinkingLevelFor('claude-opus-5-5-high'), 'HIGH');
  assert.equal(thinkingLevelFor('claude-sonnet-4-6'), null, 'no suffix, no level');
  // The IDE sends these a budget and nothing else.
  assert.equal(thinkingLevelFor('gemini-3.8-flash-low'), null);
  assert.equal(thinkingLevelFor('gemini-3.8-flash-high'), null);
  assert.equal(thinkingLevelFor('gpt-oss-120b-medium'), null);
  assert.equal(thinkingLevelFor(null), null);
});

test("a conversation's session id is one signed 64-bit number, the same every time", () => {
  const id = sessionIdFor('c-mttc2ev3-1hqc');
  assert.match(id, /^-?\d{1,19}$/);
  assert.equal(sessionIdFor('c-mttc2ev3-1hqc'), id, 'stable across turns');
  assert.notEqual(sessionIdFor('c-other-1234'), id);
  // Pinned for one whose hash has its top bit set, where signed and unsigned
  // differ: the IDE's own is negative, and so is this.
  assert.equal(sessionIdFor('c-muvrmqag-m9ah'), '-6109469452641650453');
  // The IDE's own form is kept as it is.
  assert.equal(sessionIdFor('-3750763034362895579'), '-3750763034362895579');
  assert.equal(sessionIdFor(''), null);
  assert.equal(sessionIdFor(null), null);
});

test('the body is the IDE\'s: envelope fields, the session, and the level with budget 0', async () => {
  forgetAccess();
  await withHome(async (home) => {
    await withProvider(home, () => sse([frame([{ text: 'ok' }], { finishReason: 'STOP' })]), async (p, sent) => {
      const models = {
        'claude-sonnet-5-5-low': { contextTokens: 200_000, maxOutputTokens: 128_000, supportsThinking: true },
        'gemini-3.8-flash-low': { contextTokens: 1_048_576, maxOutputTokens: 65_536, thinkingBudget: 1000, supportsThinking: true },
      };
      setSubModels('antigravity', Object.keys(models), { home });
      setSubLimits('antigravity', models, { home });

      await drain(p.stream({ model: 'claude-sonnet-5-5-low', sessionId: 'c-abc', messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(sent[0].userAgent, 'antigravity');
      assert.equal(sent[0].requestType, 'agent');
      assert.equal(sent[0].request.sessionId, sessionIdFor('c-abc'));
      // Inside `request`, beside `sessionId`, as captured; not on the envelope (D284).
      assert.deepEqual(sent[0].request.labels, { trajectory_id: trajectoryIdFor('c-abc') });
      assert.equal('labels' in sent[0], false);
      assert.deepEqual(sent[0].request.generationConfig, {
        maxOutputTokens: 128_000,
        thinkingConfig: { includeThoughts: true, thinkingBudget: 0, thinkingLevel: 'LOW' },
      }, 'what the IDE sent for this model, to the field');

      await drain(p.stream({ model: 'gemini-3.8-flash-low', messages: [{ role: 'user', content: 'hi' }] }));
      assert.deepEqual(sent[1].request.generationConfig.thinkingConfig, { includeThoughts: true, thinkingBudget: 1000 });
      assert.equal('sessionId' in sent[1].request, false, 'no conversation, no session');
      assert.equal('labels' in sent[1].request, false, 'and no trajectory');

      // The record's trajectory, when the turn hands one over, as stored.
      const stored = 'c0646383-fa7c-408e-b79e-e923988d2da3';
      await drain(p.stream({ model: 'gemini-3.8-flash-low', sessionId: 'c-abc', trajectoryId: stored, messages: [{ role: 'user', content: 'hi' }] }));
      assert.equal(sent[2].request.labels.trajectory_id, stored);

      // Overview reads the same resolution.
      const shown = p.describe({ model: 'claude-sonnet-5-5-low' });
      assert.equal(shown.thinkingLevel, 'LOW');
      assert.equal(shown.thinkingBudget, 0);
      assert.equal(shown.thinking, 'level LOW · budget 0 · signed');
      assert.equal(p.describe({ model: 'gemini-3.8-flash-low' }).thinkingLevel, null);
      assert.equal(shown.labels, 'trajectory_id = UUIDv4 of the conversation');
    });
  });
});
