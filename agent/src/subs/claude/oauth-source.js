import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { extensionInstalls } from '../extension-version.js';

/**
 * The OAuth client the Claude sign-in has to present itself as, read from the
 * installed VS Code extension.
 *
 * These are not values to keep a copy of. They are one vendor's client
 * registration, they move — `claude.ai/oauth/authorize` is now
 * `claude.com/cai/oauth/authorize`, the token endpoint moved to
 * `platform.claude.com`, and the scope vocabulary is `user:*` rather than the
 * OIDC three — and a stale copy fails at the consent page with an error about
 * whichever one moved. The extension on this machine is the client that works
 * today, and `extension-version.js` already finds it and follows it across
 * updates for the user agent ([D183](../../../../SUMMARIZE.md#d183)).
 *
 * The bundle is minified, so what is read is anchored on values rather than on
 * variable names: the production config object is the one whose `BASE_API_URL`
 * is `api.anthropic.com`, and every field is taken from inside that object.
 * The local and staging configs beside it build their URLs from template
 * literals, and the local one's `CLIENT_ID` is a plain string — which is why
 * the anchor is the object rather than the key.
 */

/** The recorded production values, for a machine with no extension installed. */
export const RECORDED = {
  clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
  authUrl: 'https://claude.com/cai/oauth/authorize',
  tokenUrl: 'https://platform.claude.com/v1/oauth/token',
  scopes: ['user:profile', 'user:inference', 'user:sessions:claude_code', 'user:mcp_servers', 'user:file_upload'],
};

/** Anchored on the value, because the object's own name is minified away. */
const PROD_ANCHOR = 'BASE_API_URL:"https://api.anthropic.com"';
/** Enough to cover the object, nowhere near enough to reach the next one. */
const BLOCK_CHARS = 2_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A client id of all zeroes and fours is the bundle's own design placeholder. */
const PLACEHOLDER = /^0{8}-0{4}-4000-8000-0{12}$/i;

const cache = new Map();

function readBundle(path) {
  const file = join(path, 'extension.js');
  const stat = statSync(file);
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  if (cache.has(key)) return cache.get(key);
  const parsed = parseBundle(readFileSync(file, 'utf8'));
  // Keyed on the file's own identity, so an extension update is read again
  // rather than answered from the version before it. One entry: the only
  // bundle worth remembering is the one this machine has now.
  cache.clear();
  cache.set(key, parsed);
  return parsed;
}

/** Exported for the tests, which build a bundle rather than install one. */
export function parseBundle(src) {
  const at = src.indexOf(PROD_ANCHOR);
  if (at < 0) return null;
  const block = src.slice(at, at + BLOCK_CHARS);
  const field = (key) => block.match(new RegExp(`\\b${key}:"([^"]{1,300})"`))?.[1] ?? null;

  const clientId = field('CLIENT_ID');
  const authUrl = field('CLAUDE_AI_AUTHORIZE_URL');
  const tokenUrl = field('TOKEN_URL');

  // The scope vocabulary is assembled from minified locals, so it is collected
  // from the whole bundle instead: every scope the client can ask for appears
  // there as a literal exactly once or twice, and nothing else in three
  // megabytes matches the shape. `org:` is left out on purpose — creating an
  // API key is the console flow's business, and this is a subscription
  // signing in to answer turns.
  const scopes = [...new Set(
    [...src.matchAll(/"(user:[a-z0-9_:]{1,60})"/g)].map((m) => m[1]),
  )];

  const https = (u) => typeof u === 'string' && u.startsWith('https://');
  if (!UUID.test(clientId ?? '') || PLACEHOLDER.test(clientId ?? '')) return null;
  if (!https(authUrl) || !https(tokenUrl)) return null;
  // A partial scrape is worse than none: a consent page opened without
  // `user:inference` authorises a token that cannot answer a turn, and the
  // failure surfaces much later than here.
  if (!scopes.includes('user:inference') || !scopes.includes('user:profile')) return null;

  return { clientId, authUrl, tokenUrl, scopes };
}

/**
 * What the installed extension says, or `null` if there is nothing to read.
 *
 * Newest install first, falling through to an older one: a half-written
 * extension.js during an update should cost the sign-in nothing.
 */
export function oauthFromExtension(opts = {}) {
  for (const install of extensionInstalls('claude', opts)) {
    try {
      const parsed = readBundle(install.path);
      if (parsed) return { ...parsed, version: install.version };
    } catch { /* Unreadable or mid-update: try the one below it. */ }
  }
  return null;
}
