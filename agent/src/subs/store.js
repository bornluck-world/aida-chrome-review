import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

import { aidaHome } from '../config.js';

const SUBS_DIR = 'subs';

export function isSubId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id);
}

function file(id, home) {
  return join(home, SUBS_DIR, `${id}.json`);
}

function decodeJwt(tok) {
  try {
    const parts = String(tok || '').split('.');
    if (parts.length < 2) return null;
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function extractCodexEmail(tokens = {}) {
  const idPayload = decodeJwt(tokens.id_token);
  if (idPayload?.email && typeof idPayload.email === 'string') return idPayload.email;
  const accessPayload = decodeJwt(tokens.access_token);
  if (accessPayload?.['https://api.openai.com/profile']?.email) {
    return accessPayload['https://api.openai.com/profile'].email;
  }
  if (accessPayload?.email && typeof accessPayload.email === 'string') return accessPayload.email;
  return tokens.email || null;
}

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
          const email = extractCodexEmail(tokens);
          const rec = {
            refreshToken,
            accessToken: tokens.access_token || refreshToken,
            accountId: tokens.account_id || null,
            email,
            connectedAt: Date.now(),
            // No model list and no ticks (D314). A hand-written list here was
            // a snapshot of one day's catalog, saved into the file as if the
            // backend had said it: it ticked models long retired, and a
            // Refresh that read the file showed it for ever. The first read
            // of the models now asks the backend, and ticks the defaults.
          };
          write(id, rec, home);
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
          // `null`, never a literal. The CLI's credential file carries no
          // email at all, so a hardcoded default is not a fallback — it is the
          // only value this ever produces, on every machine and every account.
          // Worse, it *looks* like a real address, which satisfies the
          // `includes('@')` guard the three backfill sites use to decide
          // whether to fetch the real one — so the seed permanently disabled
          // its own repair. Unknown has to read as unknown for that to work
          // ([D184](../../../SUMMARIZE.md#d184)).
          const email = oauth.email || raw.email || null;
          const rec = {
            refreshToken,
            accessToken: oauth.accessToken || refreshToken,
            subscriptionType: oauth.subscriptionType || 'pro',
            email,
            connectedAt: Date.now(),
            // No model list and no ticks, for the reason the Codex record
            // above gives (D314).
          };
          write(id, rec, home);
          return rec;
        }
      }
    }
  } catch {}
  return null;
}

function disconnectedFile(id, home) {
  return join(home, SUBS_DIR, `${id}.disconnected`);
}

export function clearSubDisconnected(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return;
  try {
    rmSync(disconnectedFile(id, home), { force: true });
  } catch {}
}


/** The CLI credential file each subscription can copy its tokens from. */
const CLI_FILES = {
  codex: ['.codex', 'auth.json'],
  claude: ['.claude', '.credentials.json'],
};

/** Where a subscription's CLI keeps its sign-in, as `~/…` for a label; `null` when it has none. */
export function cliCredentialLabel(id) {
  return CLI_FILES[id] ? `~/${CLI_FILES[id].join('/')}` : null;
}

/** Whether that file is on this machine, so the panel can say so before Refetch is pressed. */
export function cliCredentialFound(id) {
  return CLI_FILES[id] ? existsSync(join(homedir(), ...CLI_FILES[id])) : false;
}

/** The fields of `raw` the CLI's file states differently, as a patch. */
function cliPatch(id, cred, raw) {
  const want = {};
  if (id === 'claude') {
    const oauth = cred.claudeAiOauth || {};
    want.accessToken = oauth.accessToken;
    want.refreshToken = oauth.refreshToken;
    want.expiresAt = oauth.expiresAt;
    want.subscriptionType = oauth.subscriptionType;
    want.email = oauth.email || cred.email;
  } else if (id === 'codex') {
    const tokens = cred.tokens || {};
    want.accessToken = tokens.access_token;
    want.refreshToken = tokens.refresh_token;
    want.accountId = tokens.account_id;
    want.email = extractCodexEmail(tokens);
  }
  return Object.fromEntries(Object.entries(want).filter(([k, v]) => v && v !== raw[k]));
}

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * What a subscription's CLI credential file holds, without copying any of it:
 * the address it states (or `null`), and the access token and its expiry, so
 * a caller can ask the provider whose token it is. Throws `not_supported` or
 * `no_cli_credentials`, as Refetch reports them.
 */
export function cliCredentials(id) {
  const label = cliCredentialLabel(id);
  if (!label) throw coded('not_supported', `${id} has no CLI credential file to copy from.`);
  const p = join(homedir(), ...CLI_FILES[id]);
  if (!existsSync(p)) throw coded('no_cli_credentials', `No ${label} to copy from.`);
  let cred;
  try {
    cred = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    throw coded('no_cli_credentials', `${label} could not be read.`);
  }
  const offered = cliPatch(id, cred, {});
  if (!offered.accessToken && !offered.refreshToken) throw coded('no_cli_credentials', `${label} holds no sign-in.`);
  return { label, cred, email: offered.email ?? null, accessToken: offered.accessToken ?? null, expiresAt: offered.expiresAt ?? null };
}

const sameEmail = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isEmail = (v) => typeof v === 'string' && v.includes('@');

/**
 * Copy a subscription's tokens from its CLI's credential file into
 * `.aida/subs/<id>.json` — the Refetch button, and nothing else.
 *
 * Reads used to do this on every call, so the CLI's file silently won over
 * this one; now `.aida/subs/<id>.json` is the only source, and a copy happens
 * when somebody asks for it. A subscription with no record yet is created from
 * the file, as a first sign-in from it would be. Returns which fields changed,
 * by name only.
 *
 * **Only onto the same account.** A record that names an address is copied
 * over only by a file signed in as that address: otherwise the card would turn
 * into whoever the CLI is signed in as, keeping the other account's ticks.
 * `email` is the file's address as the caller found it (Claude's file states
 * none, so the route asks the provider); a file whose address is not known is
 * refused too. Signing out first is how to copy another account in.
 */
export function importCliCredentials(id, { home = aidaHome(), email } = {}) {
  const { label, cred, email: stated } = cliCredentials(id);
  const theirs = isEmail(email) ? email : (isEmail(stated) ? stated : null);
  let stored = null;
  try { stored = JSON.parse(readFileSync(file(id, home), 'utf8')); } catch { /* none yet */ }
  if (!stored || (typeof stored.refreshToken !== 'string' && typeof stored.accessToken !== 'string')) {
    clearSubDisconnected(id, { home });
    const made = autoDiscoverSub(id, home);
    if (!made) throw coded('no_cli_credentials', `${label} holds no sign-in.`);
    if (theirs && made.email !== theirs) write(id, { ...made, email: theirs }, home);
    return { from: label, created: true, changed: ['accessToken', 'refreshToken'] };
  }
  if (isEmail(stored.email)) {
    if (!theirs) {
      throw coded('account_unknown', `Can't tell which account ${label} is signed in as, so nothing was copied over ${stored.email}. To copy it anyway, sign out here first.`);
    }
    if (!sameEmail(theirs, stored.email)) {
      throw coded('account_mismatch', `${label} is signed in as ${theirs}, not ${stored.email}. Nothing was copied. To switch accounts, sign out here first.`);
    }
  }
  const patch = cliPatch(id, cred, stored);
  // The card's own address is kept; one is only learnt by a card that had none.
  if (theirs && !isEmail(stored.email)) patch.email = theirs; else delete patch.email;
  if (Object.keys(patch).length) write(id, { ...stored, ...patch }, home);
  return { from: label, created: false, changed: Object.keys(patch) };
}

export function readSub(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return null;
  try {
    const raw = JSON.parse(readFileSync(file(id, home), 'utf8'));
    // Read as it stands: nothing is copied in from a CLI's file on the way
    // (that is `importCliCredentials`, on request), so this file is the source.
    if (raw && (typeof raw.refreshToken === 'string' || typeof raw.accessToken === 'string')) return raw;
  } catch { /* no file or unreadable */ }
  // No record is no sign-in. A CLI's file used to be copied in here the first
  // time a subscription was read, which signed a fresh install in with a login
  // shared with the CLI — the one setup where a renewal on either side signs
  // the other out. It comes in on Refetch now, or not at all.
  return null;
}

function write(id, record, home) {
  const dir = join(home, SUBS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file(id, home), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'w' });
  return record;
}

export function saveSub(id, record, { home = aidaHome() } = {}) {
  if (!isSubId(id)) throw new Error(`invalid subscription id: ${id}`);
  clearSubDisconnected(id, { home });
  const refreshToken = record.refreshToken || record.accessToken || record.apiKey;
  if (!refreshToken) throw new Error('a subscription needs a refresh token to be saved');
  const prior = readSub(id, { home });
  return write(id, {
    ...prior,
    ...record,
    refreshToken,
    email: record.email !== undefined ? record.email : (prior?.email ?? null),
    connectedAt: record.connectedAt ?? prior?.connectedAt ?? Date.now(),
    models: Array.isArray(record.models) ? record.models : (Array.isArray(prior?.models) ? prior.models : undefined),
    limits: record.limits ?? prior?.limits ?? undefined,
    // No rung invented here. A stored `medium` written by this line was read
    // back by every surface as a choice somebody made, and outranked each
    // descriptor's own default — Codex's `max`, Claude's `high`. Left unset,
    // `subEffort` answers with the descriptor's fallback, which is the default.
    effort: record.effort !== undefined ? record.effort : prior?.effort,
  }, home);
}

/**
 * The effort rung in force for a subscription.
 *
 * `fallback` is the descriptor's own default, because the right unset value is
 * a property of the subscription rather than of the store: Antigravity sends no
 * effort at all, and a shared `medium` claimed a rung it has no field for.
 *
 * `efforts`, when the caller knows them, is what the answer is **clamped** to.
 * A rung outlives the ladder that offered it: Antigravity's stored `medium` was
 * written when this store had one shared default, and it survived the descriptor
 * narrowing to `['none']` — so every surface drew "medium (not offered)" on a
 * subscription whose request body has no effort field at all. Reporting a rung
 * the subscription cannot send is the wrong kind of honesty; the stored value is
 * not a choice anyone made here.
 */
export function subEffort(id, { home = aidaHome(), fallback = null, efforts = null } = {}) {
  const stored = readSub(id, { home });
  const rung = typeof stored?.effort === 'string' ? stored.effort : fallback;
  if (Array.isArray(efforts) && efforts.length && !efforts.includes(rung)) return fallback;
  return rung;
}

export function setSubEffort(id, effort, { home = aidaHome(), fallback = null } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return fallback;
  const val = typeof effort === 'string' && effort ? effort : fallback;
  write(id, { ...stored, effort: val }, home);
  return val;
}

/**
 * A model the backend lists switched off: its id says so
 * (`gemini-4-carbon-disabled`, D407). It is listed on the card but can never
 * be ticked, so it is never offered in Chat.
 */
export function isDisabledModel(model) {
  return typeof model === 'string' && /disabled/i.test(model);
}

export function subSelection(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  // A record ticked before D407 may name one; it is not offered.
  return Array.isArray(stored?.models) ? stored.models.filter((m) => !isDisabledModel(m)) : [];
}

export function hasSubSelection(id, { home = aidaHome() } = {}) {
  return Array.isArray(readSub(id, { home })?.models);
}

/**
 * Forget which models were ticked, and what the account could hold.
 *
 * Not the same as ticking none: `models: []` is a person saying "show me
 * nothing", and this removes the field entirely, which is how a connection says
 * it has never chosen. `ensureDefaultSelection` then seeds it again from what
 * the account actually serves.
 *
 * Called on both edges of a sign-in, because a selection belongs to the account
 * that made it. A tick list left over from another account names models this one
 * may not have, and the seeding that would have fixed it is skipped precisely
 * because a list is there — so the dropdown fills with models that do not
 * answer, which is what "the model did not apply" looked like on a fresh
 * install. `limits` goes with it for the same reason: it describes that
 * account's models, not these.
 */
export function clearSubSelection(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return false;
  const { models, limits, ...kept } = stored;
  if (models === undefined && limits === undefined) return false;
  write(id, kept, home);
  return true;
}

export function setSubModels(id, models, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return [];
  const clean = [...new Set((models ?? []).filter((m) => typeof m === 'string' && m && !isDisabledModel(m)))];
  write(id, { ...stored, models: clean }, home);
  return clean;
}

export function setSubLimits(id, limits, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored || !limits || typeof limits !== 'object') return subLimits(id, { home });
  write(id, { ...stored, limits }, home);
  return limits;
}

/**
 * The model ids the backend listed the last time it was asked (D314), or null
 * when it never has been — a file written before this was kept.
 *
 * Kept beside `limits` because the two answer different questions. `limits`
 * is the list as it stands, hand-added models included; this is what the
 * backend itself said, and it is what tells a model the backend has since
 * retired (it was here, and is no longer listed) from one somebody added by
 * hand (it never was).
 */
export function subCatalog(id, { home = aidaHome() } = {}) {
  const catalog = readSub(id, { home })?.catalog;
  if (!catalog || !Array.isArray(catalog.models)) return null;
  return {
    models: catalog.models.filter((m) => typeof m === 'string' && m),
    at: Number.isFinite(catalog.at) ? catalog.at : null,
  };
}

/** Save the merged list and the catalog it came from, in one write. */
export function setSubCatalog(id, { catalog, limits }, { home = aidaHome(), now = Date.now } = {}) {
  const stored = readSub(id, { home });
  if (!stored || !limits || typeof limits !== 'object' || !Array.isArray(catalog)) return null;
  write(id, { ...stored, limits, catalog: { models: catalog, at: now() } }, home);
  return limits;
}

export function subLimits(id, model = null, { home = aidaHome() } = {}) {
  const all = readSub(id, { home })?.limits;
  if (!all || typeof all !== 'object') return null;
  if (model === null) return all;
  const entry = all[model];
  return entry && typeof entry === 'object' ? entry : null;
}

export function subStatus(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return { connected: false, email: null };
  return { connected: true, email: stored.email ?? null, connectedAt: stored.connectedAt ?? null };
}

/**
 * Put a record back exactly as it was read, or remove it when there was none:
 * a sign-in refused after its exchange wrote (D344). Not `saveSub`, which
 * merges into what is there.
 */
export function replaceSub(id, record, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return;
  if (record) write(id, record, home);
  else rmSync(file(id, home), { force: true });
}

/**
 * Exchange two accounts' records (D491): Swap on an `#mN` card, with `#m1`.
 *
 * Everything an account is lives in its one file — tokens, address, ticks,
 * effort, limits, catalog — so exchanging the files moves each whole account to
 * the other's handle. The text is moved as it is, not parsed and written back.
 * Each side is written beside its target first and renamed over it, so a file
 * is never half written; a second rename that fails puts the first back, and
 * neither account is left holding the other's sign-in alone. `deps.rename` is
 * for tests.
 */
export function swapSubs(a, b, { home = aidaHome(), deps = {} } = {}) {
  if (!isSubId(a) || !isSubId(b) || a === b) throw coded('bad_swap', `Cannot swap ${a} with ${b}.`);
  const rename = deps.rename ?? renameSync;
  const pa = file(a, home);
  const pb = file(b, home);
  const textA = readFileSync(pa, 'utf8');
  const textB = readFileSync(pb, 'utf8');
  const ta = `${pa}.swap`;
  const tb = `${pb}.swap`;
  const drop = () => { for (const t of [ta, tb]) { try { rmSync(t, { force: true }); } catch {} } };
  try {
    writeFileSync(ta, textB, { mode: 0o600, flag: 'w' });
    writeFileSync(tb, textA, { mode: 0o600, flag: 'w' });
    rename(ta, pa);
  } catch (err) {
    drop();
    throw err;
  }
  try {
    rename(tb, pb);
  } catch (err) {
    writeFileSync(pa, textA, { mode: 0o600, flag: 'w' });
    drop();
    throw err;
  }
}

/**
 * Sign out. `mark` leaves a `.disconnected` beside it, so a CLI's file is not
 * read back in as a fresh sign-in; an account past the first has no CLI file
 * and is simply gone (D344).
 */
export function deleteSub(id, { home = aidaHome(), mark = true } = {}) {
  if (!isSubId(id)) return false;
  try {
    const p = file(id, home);
    const had = existsSync(p);
    if (had) rmSync(p);
    if (!mark) return had;
    try {
      const dir = join(home, SUBS_DIR);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(disconnectedFile(id, home), `${Date.now()}\n`, { mode: 0o600, flag: 'w' });
    } catch {}
    return had;
  } catch {
    return false;
  }
}

