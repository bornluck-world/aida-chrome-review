import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * OpenAI Platform API keys, added on Model → Keys (D379).
 *
 * A key is billed to its API organization — the one a Pro plan's monthly API
 * credits are linked to — not to the ChatGPT subscription, so it is a source of
 * its own beside Subs. Each key becomes one provider, `key-<slug>`, answered by
 * the Codex adapter pointed at the platform Responses endpoint
 * (`providers/codex.js`, `platform` mode).
 *
 * **One file per key, `.aida/apikeys/<id>.json`, mode 0600.** The key is the
 * only secret in it, and it never leaves this module except to the provider
 * and to OpenAI: everything the panel reads goes through `publicKey`, which
 * carries the last four characters and nothing more. Never `config.json`.
 *
 * Which models are offered in Chat is the ordinary tick list,
 * `.aida/models.json` under the provider's name (`selection.js`), so a new key
 * offers nothing until something is ticked.
 *
 * Takes `home` from its caller, as `endpoints.js` does.
 */

export const KEYS_DIR = 'apikeys';
export const KEY_TYPE = 'codex-key';
export const KEY_PREFIX = 'key-';
export const LABEL_MAX = 60;
const KEY_MAX = 400;
const ID = /^key-[a-z0-9][a-z0-9-]{0,39}$/;

export const OPENAI_API = 'https://api.openai.com/v1';
const LIST_TIMEOUT_MS = 15_000;

/** Whether a provider name is a key's. */
export function isKeyId(name) {
  return typeof name === 'string' && ID.test(name);
}

function dir(home) {
  return join(home, KEYS_DIR);
}

function file(id, home) {
  if (!isKeyId(id)) throw Object.assign(new Error(`Not a key id: ${id}`), { code: 'invalid_key_id' });
  return join(dir(home), `${id}.json`);
}

function valid(record, id) {
  return record && typeof record === 'object' && record.id === id && typeof record.key === 'string' && record.key;
}

/** One key's record, key included, or null. For the provider and the routes only. */
export function readKey(id, { home } = {}) {
  if (!isKeyId(id)) return null;
  try {
    const record = JSON.parse(readFileSync(file(id, home), 'utf8'));
    return valid(record, id) ? record : null;
  } catch {
    return null;
  }
}

/** Every key's record, oldest first, so the list keeps the order keys were added in. */
export function listKeys({ home } = {}) {
  let names;
  try {
    names = readdirSync(dir(home));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => readKey(n.slice(0, -5), { home }))
    .filter(Boolean)
    .sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id.localeCompare(b.id));
}

/** Write a record. Mode on the open, as `keys.js` does, so it is never briefly readable. */
export function writeKey(record, { home } = {}) {
  mkdirSync(dir(home), { recursive: true, mode: 0o700 });
  writeFileSync(file(record.id, home), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'w' });
  return record;
}

export function removeKey(id, { home } = {}) {
  rmSync(file(id, home), { force: true });
}

/**
 * `sk-proj-…a1b2`: enough to tell two keys apart on your own screen. The kind
 * OpenAI writes into the key (project, service account, admin) is kept, since
 * it says what the key is; nothing else of it is.
 */
export function maskKey(key) {
  const k = String(key ?? '');
  if (k.length < 12) return '…';
  const kind = k.match(/^sk-(proj|svcacct|admin)-/)?.[0];
  const head = kind ?? (k.startsWith('sk-') ? 'sk-' : '');
  return `${head}…${k.slice(-4)}`;
}

/**
 * What a model is for, from its id: a hint beside its tick, never a gate.
 * Every model `/v1/models` lists can be ticked; one that cannot chat answers
 * with OpenAI's own error.
 */
export function modelKind(id) {
  const m = String(id).toLowerCase();
  if (m.includes('embedding')) return 'embedding';
  if (m.includes('moderation')) return 'moderation';
  if (/whisper|transcribe/.test(m)) return 'transcribe';
  if (/(^|-)tts(-|$)/.test(m)) return 'speech';
  if (m.includes('realtime')) return 'realtime';
  if (m.includes('audio')) return 'audio';
  if (/image|dall-e/.test(m)) return 'image';
  if (/sora|video/.test(m)) return 'video';
  if (m.includes('search')) return 'search';
  if (/^(babbage|davinci)/.test(m)) return 'legacy';
  if (/^(gpt|o\d|chatgpt|chat-|codex|computer)/.test(m)) return 'chat';
  return 'other';
}

/** A key as the panel may see it. Never the key. */
export function publicKey(record, { selected = [] } = {}) {
  return {
    id: record.id,
    label: record.label ?? record.id,
    vendor: record.vendor ?? 'openai',
    hint: maskKey(record.key),
    addedAt: record.addedAt ?? null,
    checkedAt: record.checkedAt ?? null,
    status: record.status ?? null,
    detail: record.detail ?? null,
    fast: record.fast === true,
    models: (record.models ?? []).map((m) => ({ id: m.id, kind: modelKind(m.id), created: m.created ?? null })),
    selected,
  };
}

/** A new key's id from its name: `key-` and its slug, numbered past any taken. */
export function keyIdFrom(label, taken = new Set()) {
  const slug = String(label ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '')
    .slice(0, 36).replace(/-+$/, '');
  const base = `${KEY_PREFIX}${slug || 'openai'}`;
  if (slug && !taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** A name as stored: trimmed text on one line, up to 60. */
export function cleanKeyLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw Object.assign(new Error('Name: say what this key is, e.g. "Personal".'), { code: 'invalid_label' });
  }
  const label = raw.trim();
  if (label.length > LABEL_MAX || /[\u0000-\u001f\u007f]/.test(label)) {
    throw Object.assign(new Error(`Name: up to ${LABEL_MAX} characters, on one line.`), { code: 'invalid_label' });
  }
  return label;
}

/** A key as typed: trimmed, one token, `sk-` shaped. */
export function cleanSecret(raw) {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) throw Object.assign(new Error('Key: paste the API key.'), { code: 'invalid_key' });
  if (key.length > KEY_MAX || /\s/.test(key) || !key.startsWith('sk-') || key.length < 20) {
    throw Object.assign(new Error('Key: an OpenAI API key starts with sk- and has no spaces.'), { code: 'invalid_key' });
  }
  return key;
}

/** Two keys may not share a name, compared as a person reads them. */
export function labelTaken(label, records, except = null) {
  const want = label.toLowerCase();
  return records.some((r) => r.id !== except && String(r.label ?? r.id).toLowerCase() === want);
}

/**
 * The models a key can call, from `GET /v1/models`: free, and the check that
 * the key works. Newest first. Throws `key_refused` on a 401 or 403.
 */
export async function fetchKeyModels(key, { fetchImpl = fetch, signal } = {}) {
  const limit = AbortSignal.timeout(LIST_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${OPENAI_API}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (err) {
    throw Object.assign(new Error(limit.aborted ? 'OpenAI did not answer within 15 s.' : `Could not reach OpenAI: ${err.message}`), { code: 'connection_failed' });
  }
  const text = await res.text().catch(() => '');
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`OpenAI refused the key (HTTP ${res.status}): ${errorText(text)}`), { code: 'key_refused' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`OpenAI answered HTTP ${res.status}: ${errorText(text)}`), { code: 'backend_error' });
  }
  let data;
  try { data = JSON.parse(text); } catch {
    throw Object.assign(new Error('OpenAI answered with something that is not JSON.'), { code: 'backend_error' });
  }
  const list = Array.isArray(data?.data) ? data.data : [];
  return list
    .filter((m) => typeof m?.id === 'string' && m.id)
    .map((m) => ({ id: m.id, created: Number.isFinite(m.created) ? m.created : null }))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
}

/** OpenAI's own words from an error body, short. */
export function errorText(text) {
  try {
    const parsed = JSON.parse(text);
    const msg = parsed?.error?.message ?? parsed?.message;
    if (typeof msg === 'string' && msg) return msg.slice(0, 300);
  } catch { /* as text */ }
  return String(text ?? '').slice(0, 300);
}

/**
 * Whether a refusal is the organization's credit running out rather than a
 * rate limit: `insufficient_quota` or `credit_balance_exhausted`. Retrying
 * either cannot help, so neither is retried.
 */
export function outOfCredit(text) {
  return /insufficient_quota|credit_balance_exhausted|billing_hard_limit/.test(String(text ?? ''));
}
