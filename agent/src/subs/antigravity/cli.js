import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import * as ideAuth from './auth.js';
import * as ideApi from './api.js';
import { goPlatform, goArch, claimedVersion } from './constants.js';

/**
 * Google Antigravity CLI (`agy`), as a subscription of its own (D345).
 *
 * The same backend as the IDE, measured on 2026-10-27 with a redacted capture
 * of `agy -p` 1.4.7: the same host (`daily-cloudcode-pa.googleapis.com`), the
 * same `v1internal:*` calls, and a binary that carries the IDE's OAuth client.
 * A token from the IDE's sign-in is answered 200 under the CLI's header. Two
 * things differ, and they are the whole of this file:
 *
 *   - the `User-Agent`, `antigravity/cli/<version> (aidev_client; os_type=…;
 *     arch=…; cl=<build>; auth_method=consumer)`;
 *   - no `x-goog-api-client`, which the CLI does not send (`apiClient: null`
 *     in `antigravityConfig(config, 'antigravity-cli')`).
 *
 * Everything else is the IDE's code, called with this type and its accounts,
 * so the CLI has its own records, accounts, ticks and quota.
 */

export const CLI_ID = 'antigravity-cli';

/** The version the capture was taken from: the CLI's floor. */
export const CLI_MIN_VERSION = '1.5.18';

/**
 * The build number each version sends as `cl=`, as captured. A version not
 * listed sends none rather than another version's number: the IDE's header,
 * which carries none, is answered, and a number paired with the wrong version
 * is a claim nothing made.
 */
export const CLI_BUILDS = { '1.4.7': 1006008713, '1.5.18': 1030252320 };

/** Where `agy` is installed, in the order looked at; a stated `cliPath` first. */
export function cliPaths({ platform = process.platform, env = process.env, home = homedir(), cliPath = null } = {}) {
  const found = cliPath ? [cliPath] : [];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    found.push(join(local, 'agy', 'bin', 'agy.exe'), join(home, '.gemini', 'bin', 'agy.exe'));
  } else {
    found.push(join(home, '.local', 'bin', 'agy'), '/usr/local/bin/agy', '/opt/homebrew/bin/agy');
  }
  return found;
}

/**
 * The installed CLI's version, from `agy --version`, or null when there is
 * none to ask. Run at sign-in and Refresh, which is when a header is written
 * down (user-agent.js), and memoised with the header for every call between.
 */
export function cliVersion({ paths = cliPaths(), exists = existsSync, run = runVersion } = {}) {
  for (const path of paths) {
    if (!exists(path)) continue;
    try {
      const version = /\d+\.\d+\.\d+/.exec(String(run(path)))?.[0];
      if (version) return version;
    } catch { /* a binary that will not answer is no install */ }
  }
  return null;
}

function runVersion(path) {
  return execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true });
}

let cachedUserAgent = null;

/** The CLI's header, as the capture recorded it; `userAgent` stated in config wins. */
export function cliUserAgent({
  platform = process.platform,
  arch = process.arch,
  userAgent: override = null,
  cliVersion: pinned = null,
  cliPath = null,
  version = null,
} = {}) {
  if (override) return override;
  if (cachedUserAgent && !version) return cachedUserAgent;
  const v = version || pinned || claimedVersion(cliVersion({ paths: cliPaths({ platform, cliPath }) }), CLI_MIN_VERSION);
  const cl = CLI_BUILDS[v];
  const ua = `antigravity/cli/${v} (aidev_client; os_type=${goPlatform(platform)}; arch=${goArch(arch)}${cl ? `; cl=${cl}` : ''}; auth_method=consumer)`;
  if (!version) cachedUserAgent = ua;
  return ua;
}

/** Forget the memoised header, so Refresh reads the installed CLI again. */
export function resetCliUserAgentCache() {
  cachedUserAgent = null;
}

/** The IDE's sign-in, for the CLI's type and accounts. */
export const auth = {
  authUrl: (opts) => ideAuth.authUrl(opts),
  exchangeCode: (opts = {}) => ideAuth.exchangeCode({ type: CLI_ID, ...opts }),
  accessToken: (opts = {}) => ideAuth.accessToken({ account: CLI_ID, ...opts }),
  forgetAccess: (opts = {}) => ideAuth.forgetAccess({ account: CLI_ID, ...opts }),
};

/** The IDE's model and quota calls, with the CLI's header. */
export const api = {
  fetchModels: (token, opts = {}) => ideApi.fetchModels(token, { ...opts, type: CLI_ID, account: opts.account ?? CLI_ID }),
  fetchQuota: (token, opts = {}) => ideApi.fetchQuota(token, { ...opts, type: CLI_ID, account: opts.account ?? CLI_ID }),
};
