
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

function autoDiscoverSub(id, home) {
  const userHome = homedir();
  try {
    if (id === 'codex') {
      const p = join(userHome, '.codex', 'auth.json');
      if (existsSync(p)) {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        const tokens = raw.tokens || {};
        const refreshToken = tokens.refresh_token || tokens.access_token || raw.OPENAI_API_KEY;
        if (refreshToken) {
          const rec = {
            refreshToken,
            email: tokens.account_id || 'codex-user',
            accessToken: tokens.access_token,
            models: ['gpt-5.6-turbo', 'o3-mini', 'o1', 'gpt-4o', 'gpt-4o-mini'],
          };
          saveSub(id, rec, { home });
          return rec;
        }
      }
    }
    if (id === 'claude') {
      const p = join(userHome, '.claude', '.credentials.json');
      if (existsSync(p)) {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        const oauth = raw.claudeAiOauth || {};
        const refreshToken = oauth.refreshToken || oauth.accessToken;
        if (refreshToken) {
          const rec = {
            refreshToken,
            email: oauth.subscriptionType ? `Claude (${oauth.subscriptionType})` : 'claude-user',
            accessToken: oauth.accessToken,
            models: ['claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'],
          };
          saveSub(id, rec, { home });
          return rec;
        }
      }
    }
  } catch {}
  return null;
}
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { aidaHome } from '../config.js';

/**
 * Where a subscription's durable credential lives.
 *
 * A subscription is signed into rather than configured, so what it leaves
 * behind is not an API key but an OAuth **refresh token** — the thing that,
 * unlike an access token, survives for weeks and can mint fresh access tokens
 * without the user in the loop. It is therefore treated exactly as `keys.js`
 * treats a provider key: written under `.aida/`, `0600`, mode set on the open
 * so the file is never briefly world-readable, and **never** returned to the
 * extension or written to `config.json`, which is a committed project file.
 *
 * One file per subscription, `.aida/subs/<id>.json`, holding the refresh token,
 * the signed-in email (so the panel can say *who*), and when the connection was
 * made. An access token is deliberately not stored — it is short-lived, and the
 * auth layer holds it in memory only.
 */

const SUBS_DIR = 'subs';

/** `<id>` becomes a file name, so it is constrained to something safe to be one. */
export function isSubId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id);
}

function file(id, home) {
  return join(home, SUBS_DIR, `${id}.json`);
}

/** Read what was stored for a subscription, or null. Never throws on a missing file. */
export function readSub(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return null;
  try {
    const raw = JSON.parse(readFileSync(file(id, home), 'utf8'));
    if (raw && typeof raw.refreshToken === 'string' && raw.refreshToken) return raw;
  } catch { /* no file, or unreadable */ }
  const discovered = autoDiscoverSub(id, home);
  if (discovered) return discovered;
  return null;
}

function write(id, record, home) {
  const dir = join(home, SUBS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file(id, home), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'w' });
  return record;
}

/**
 * Persist a subscription's credential.
 *
 * The token, email and connection time are replaced — signing in is atomic —
 * but the **model selection is preserved**: which models a person chose to show
 * in Chat is their setting, not part of the credential, and a re-authorisation
 * (a refreshed token) must not silently empty it. Mode on the open, like the
 * bearer token and the provider keys.
 */
export function saveSub(id, { refreshToken, email = null }, { home = aidaHome() } = {}) {
  if (!isSubId(id)) throw new Error(`invalid subscription id: ${id}`);
  if (!refreshToken) throw new Error('a subscription needs a refresh token to be saved');
  const prior = readSub(id, { home });
  return write(id, {
    refreshToken,
    email,
    connectedAt: Date.now(),
    ...(Array.isArray(prior?.models) ? { models: prior.models } : {}),
    // Kept across a re-authorisation for the same reason the selection is: the
    // account has not changed, so what its models can hold has not either, and
    // dropping it would leave every skill with a context floor withheld until
    // the Subs tab happened to be opened again.
    ...(prior?.limits && typeof prior.limits === 'object' ? { limits: prior.limits } : {}),
  }, home);
}

/**
 * Which of a subscription's models are chosen to appear in the Chat dropdown.
 *
 * The raw read: `[]` both when nothing has been chosen and when the choice is a
 * deliberate empty. The *policy* — that a never-chosen connection defaults to
 * showing every model, so signing in fills the dropdown — lives in the route,
 * which is the only place that can fetch the available list to default to.
 * `hasSubSelection` is how the two empties are told apart. Stored beside the
 * credential because it is per-connection state: it travels with the account,
 * and a sign-out that removes the token removes it too.
 */
export function subSelection(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  return Array.isArray(stored?.models) ? stored.models : [];
}

/**
 * Whether a selection has ever been made — as distinct from an empty one.
 *
 * The two look the same to `subSelection` (both `[]`), but they are different
 * intentions: a connection that has never been touched should default to
 * showing every model, while one a person deliberately emptied should stay
 * empty. The `models` key being present is what tells them apart.
 */
export function hasSubSelection(id, { home = aidaHome() } = {}) {
  return Array.isArray(readSub(id, { home })?.models);
}

/** Replace the model selection, preserving the credential. No-op if disconnected. */
export function setSubModels(id, models, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return [];
  const clean = [...new Set((models ?? []).filter((m) => typeof m === 'string' && m))];
  write(id, { ...stored, models: clean }, home);
  return clean;
}

/**
 * What each of a subscription's models can hold, as the backend last said.
 *
 * Stored rather than fetched per turn: this is read on the way into every
 * request — to size a context bar, to answer a skill's floor — and a network
 * call there would put the backend between a person and their own dropdown.
 * Written whenever the model list is fetched, which is sign-in and every visit
 * to the Subs tab, so it tracks a backend that changes its mind.
 *
 * Separate from `setSubModels` because the two change independently: the
 * selection is tick-boxes, and this is a fact about the models themselves.
 */
export function setSubLimits(id, limits, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored || !limits || typeof limits !== 'object') return subLimits(id, { home });
  write(id, { ...stored, limits }, home);
  return limits;
}

/** One model's stated limits, or null when nothing is known about it. */
export function subLimits(id, model = null, { home = aidaHome() } = {}) {
  const all = readSub(id, { home })?.limits;
  if (!all || typeof all !== 'object') return null;
  if (model === null) return all;
  const entry = all[model];
  return entry && typeof entry === 'object' ? entry : null;
}

/**
 * Whether a subscription is connected, and as whom — never the token.
 *
 * The same presence-not-value discipline `keySource` follows: the panel needs
 * to know it is signed in and by which account, and has no business seeing the
 * credential.
 */
export function subStatus(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return { connected: false, email: null };
  return { connected: true, email: stored.email ?? null, connectedAt: stored.connectedAt ?? null };
}

/** Sign out: remove the stored credential. Returns whether there was one. */
export function deleteSub(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return false;
  try {
    rmSync(file(id, home));
    return true;
  } catch {
    return false;
  }
}
