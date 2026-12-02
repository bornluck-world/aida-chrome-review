import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { API_CATALOG } from './api-catalog.js';
import { placeholdersIn } from './header-ids.js';
import { HEADER_KEYS } from '../sessions/keys.js';

/**
 * OpenAI-compatible endpoints a person added from Models → API (D251).
 *
 * The catalogue covers vendors AIDA already knows. This covers the rest: a
 * company gateway, a self-hosted server, anything that answers
 * `POST <base>/chat/completions` with a Bearer key. A person gives it a name, a
 * URL, a key and a model, and it becomes an `openai-compat` provider like any
 * other — the same adapter, the same streaming, the same Chat picker.
 *
 * **Stored in `.aida/endpoints.json`, never in `config.json`.** That file is
 * tracked in git and meant to be pasted into issues, and an endpoint's URL can
 * be as private as its key: an internal gateway, a tailnet host. `.aida/` is
 * gitignored and already holds the keys, so the URL lives beside the key it is
 * useless without. The key itself goes where every provider's key goes,
 * `.aida/keys/<name>`, and never into this file.
 *
 * Takes `home` from its caller rather than importing `aidaHome`: `config.js`
 * reads this module while it builds the config, and the import would be a cycle.
 */

const FILE = 'endpoints.json';

/** A name is a provider name, a key-file name and a URL segment: keep it plain. */
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * What a person calls an endpoint, apart from its id (D377).
 *
 * The id is fixed at Add, because it is also the key file's name, the ticks'
 * key, and what every conversation, agent row and task bound to it holds. The
 * label is only what is shown, so it can change at any time and can be any
 * text, but not two endpoints' at once: two "GPT" lines in one picker cannot
 * be told apart.
 */
export const LABEL_MAX = 60;

/** Custom headers (D377): what one endpoint may add to every request. */
export const HEADERS_MAX = 20;
export const HEADERS_MAX_BYTES = 8_192;

/**
 * Headers `fetch` decides for itself, or that would change how the request is
 * framed. Refused rather than sent, since undici throws on some of them and
 * a wrong `content-length` is a request the server cuts off.
 */
const RESERVED_HEADERS = new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'expect', 'te', 'trailer',
]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * The handover this was built for: the model reasons before it answers, and
 * the reasoning counts against `max_tokens`. Below this the reply is cut off
 * before a visible word — a `length` stop that looks like a model with nothing
 * to say.
 */
export const MIN_MAX_TOKENS = 256;
export const DEFAULT_MAX_TOKENS = 16_384;

function path(home) {
  return join(home, FILE);
}

/** `{ name: record }`, or empty. A damaged file is reported, not thrown. */
export function readEndpoints(home) {
  try {
    const parsed = JSON.parse(readFileSync(path(home), 'utf8'));
    const out = {};
    for (const [name, record] of Object.entries(parsed?.endpoints ?? {})) {
      if (NAME.test(name) && typeof record?.baseUrl === 'string' && typeof record?.model === 'string') {
        out[name] = record;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeEndpoints(home, endpoints) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = path(home);
  const temp = `${target}.${randomBytes(6).toString('hex')}`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, endpoints }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, target);
}

/**
 * The base the adapter wants: no trailing slash, and no `/chat/completions`.
 *
 * People paste either form — the handover itself gives the base in one place
 * and the full path in another — and the adapter appends `/chat/completions`
 * itself, so a full path would be sent to `…/chat/completions/chat/completions`.
 */
export function normalizeBaseUrl(raw) {
  const text = String(raw ?? '').trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw Object.assign(new Error('That is not a URL.'), { code: 'invalid_url' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw Object.assign(new Error('The URL must start with https:// or http://.'), { code: 'invalid_url' });
  }
  if (url.username || url.password) {
    // A key belongs in the key field, where it is stored 0600 and never shown.
    throw Object.assign(new Error('Put the key in the key field, not in the URL.'), { code: 'invalid_url' });
  }
  url.search = '';
  url.hash = '';
  let base = url.toString().replace(/\/+$/, '');
  base = base.replace(/\/chat\/completions$/i, '');
  return base;
}

/**
 * The id an endpoint gets from its label, made once at Add (D377).
 *
 * Lower case, every run of anything else becomes one dash, at most 40. A name
 * already taken gets `-2`, `-3`… and a label with nothing usable in it (all
 * symbols, or another script) gets `endpoint-1`, `endpoint-2`… The panel's
 * preview is the same rule (`endpointIdPreview`), and a test holds them equal.
 */
export function endpointIdFrom(label, taken = new Set()) {
  const slug = String(label ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '')
    .slice(0, 40).replace(/-+$/, '');
  const free = (id) => !taken.has(id) && !API_CATALOG[id];
  if (slug && free(slug)) return slug;
  const base = slug || 'endpoint';
  for (let n = slug ? 2 : 1; ; n += 1) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (free(id)) return id;
  }
}

/** A label as stored: trimmed text up to 60, or null for none. */
export function cleanLabel(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw Object.assign(new Error('Name: text, please.'), { code: 'invalid_label' });
  }
  const label = raw.trim();
  if (!label) return null;
  if (label.length > LABEL_MAX || /[\u0000-\u001f\u007f]/.test(label)) {
    throw Object.assign(new Error(`Name: up to ${LABEL_MAX} characters, on one line.`), { code: 'invalid_label' });
  }
  return label;
}

/**
 * Custom headers as stored: an object of name → text, or null for none (D377).
 *
 * Takes the JSON text the form has, or an object. A value goes into a request
 * header as it is, so it must be printable ASCII: a line break in one would be
 * a second header of the typist's choosing, and anything else is a TypeError
 * from inside `fetch` that reads as a broken endpoint. Numbers are accepted
 * and kept as text, since `{"X-Version": 2}` is what people type.
 */
export function parseHeaders(raw) {
  if (raw === undefined || raw === null) return null;
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      // Not the parser's message: newer ones quote the text, and the text can
      // hold a token.
      throw Object.assign(new Error('Custom headers: not valid JSON.'), { code: 'invalid_headers' });
    }
  }
  const bad = (message) => Object.assign(new Error(`Custom headers: ${message}`), { code: 'invalid_headers' });
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw bad('a JSON object, like {"X-Tenant": "acme"}.');
  }
  const out = {};
  const seen = new Set();
  let bytes = 0;
  for (const [name, v] of Object.entries(value)) {
    if (!HEADER_NAME.test(name)) throw bad(`"${name}" is not a header name.`);
    const lower = name.toLowerCase();
    if (RESERVED_HEADERS.has(lower)) throw bad(`${name} is set by the connection itself and cannot be sent.`);
    if (seen.has(lower)) throw bad(`${name} appears twice.`);
    seen.add(lower);
    if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) {
      throw bad(`${name} must be text.`);
    }
    const text = String(v);
    if (!/^[\x20-\x7E]*$/.test(text)) throw bad(`${name} must be printable ASCII on one line.`);
    // The conversation's ids (D527): `{{ conversation.<key> }}`, of these keys only.
    const found = placeholdersIn(text);
    if (found.bad !== undefined) {
      throw bad(`{{${found.bad}}} in ${name} is not a placeholder; use {{conversation.<key>}} with one of ${HEADER_KEYS.join(', ')}.`);
    }
    out[name] = text;
    bytes += name.length + text.length;
  }
  if (seen.size > HEADERS_MAX) throw bad(`at most ${HEADERS_MAX}.`);
  if (bytes > HEADERS_MAX_BYTES) throw bad(`at most ${HEADERS_MAX_BYTES / 1024} KB in all.`);
  return seen.size ? out : null;
}

/**
 * Check what a person typed, and return the record to store.
 *
 * `taken` is every provider name already in use that this endpoint must not
 * replace — the config's own entries, the catalogue and the subscriptions. A
 * name in the catalogue in particular: `resolveApiEntry` looks presets up *by
 * name*, so an endpoint called `openrouter` would silently be sent to
 * OpenRouter's URL instead of its own.
 *
 * The id comes from `name` when one is sent: an edit, which names the endpoint
 * it changes, or a client from before labels. Otherwise it is made from
 * `label` (D377). `shown` is every other endpoint's shown name, lower-cased,
 * which a label must not repeat.
 */
export function validateEndpoint(input, { taken = new Set(), shown = new Set() } = {}) {
  const label = cleanLabel(input?.label);
  const stated = String(input?.name ?? '').trim().toLowerCase();
  let name;
  if (stated) {
    if (!NAME.test(stated)) {
      throw Object.assign(
        new Error('Name: lowercase letters, digits and dashes, up to 40, starting with a letter or digit.'),
        { code: 'invalid_name' },
      );
    }
    if (taken.has(stated) || API_CATALOG[stated]) {
      throw Object.assign(new Error(`"${stated}" is already a provider. Pick another name.`), { code: 'name_taken' });
    }
    name = stated;
  } else {
    if (!label) throw Object.assign(new Error('Name: enter a name.'), { code: 'invalid_label' });
    name = endpointIdFrom(label, taken);
  }
  if (label && shown.has(label.toLowerCase())) {
    throw Object.assign(new Error(`Another endpoint is already called "${label}". Pick another name.`), { code: 'label_taken' });
  }
  const headers = parseHeaders(input?.headers);

  const baseUrl = normalizeBaseUrl(input?.baseUrl);

  const model = String(input?.model ?? '').trim();
  if (!model || model.length > 200 || /\s/.test(model)) {
    throw Object.assign(new Error('Model: the model id the endpoint expects, with no spaces.'), { code: 'invalid_model' });
  }

  const maxTokens = input?.maxTokens === undefined || input?.maxTokens === null || input?.maxTokens === ''
    ? DEFAULT_MAX_TOKENS
    : Number(input.maxTokens);
  if (!Number.isInteger(maxTokens) || maxTokens < MIN_MAX_TOKENS || maxTokens > 1_000_000) {
    throw Object.assign(
      new Error(`Max tokens: a whole number from ${MIN_MAX_TOKENS}. A reasoning model spends tokens before it answers.`),
      { code: 'invalid_max_tokens' },
    );
  }

  const context = input?.contextTokens === undefined || input?.contextTokens === null || input?.contextTokens === ''
    ? null
    : Number(input.contextTokens);
  if (context !== null && (!Number.isInteger(context) || context < maxTokens || context > 10_000_000)) {
    throw Object.assign(
      new Error('Context window: a whole number, at least max tokens — or leave it empty.'),
      { code: 'invalid_context' },
    );
  }

  return {
    name,
    record: {
      ...(label ? { label } : {}),
      baseUrl,
      model,
      maxTokens,
      ...(context !== null ? { contextTokens: context } : {}),
      // On unless unticked (D253): anything but an explicit `false` is on.
      tools: input?.tools !== false,
      ...(headers ? { headers } : {}),
    },
  };
}

/**
 * Every endpoint's shown name but one, lower-cased: what a label is checked
 * against (D377). An endpoint with no label is shown by its id.
 */
export function shownNames(home, except = null) {
  return new Set(Object.entries(readEndpoints(home))
    .filter(([id]) => id !== except)
    .map(([id, record]) => String(record.label || id).toLowerCase()));
}

/** One stored endpoint, as the edit form needs it, or null. */
export function readEndpoint(home, name) {
  const record = readEndpoints(home)[name];
  if (!record) return null;
  return {
    name,
    label: record.label ?? null,
    baseUrl: record.baseUrl,
    model: record.model,
    maxTokens: record.maxTokens,
    contextTokens: record.contextTokens ?? null,
    tools: record.tools !== false,
    headers: record.headers ?? null,
  };
}

export function saveEndpoint(home, name, record) {
  const all = readEndpoints(home);
  all[name] = { ...record, addedAt: all[name]?.addedAt ?? new Date().toISOString() };
  writeEndpoints(home, all);
  return all[name];
}

export function removeEndpoint(home, name) {
  const all = readEndpoints(home);
  if (!all[name]) return false;
  delete all[name];
  writeEndpoints(home, all);
  return true;
}

/**
 * The provider entry an endpoint becomes.
 *
 * One model, stated as the catalogue states one, so every per-model fact the
 * adapter reads — the output cap, the context window — comes from what the
 * person typed rather than from the adapter's 4,096 fallback. `requiresKey`,
 * because an endpoint added here was added with a key: a missing one is a
 * configuration fault to report, not a 401 to discover on the first message.
 */
export function endpointProvider(record) {
  return {
    type: 'openai-compat',
    endpoint: true,
    ...(record.label ? { label: record.label } : {}),
    baseUrl: record.baseUrl,
    model: record.model,
    maxTokens: record.maxTokens,
    requiresKey: true,
    ...(record.contextTokens ? { contextTokens: record.contextTokens } : {}),
    // Sent with every request, after AIDA's own, so one stated wins (D377).
    ...(record.headers ? { headers: record.headers } : {}),
    models: [{
      id: record.model,
      maxOutputTokens: record.maxTokens,
      ...(record.contextTokens ? { contextTokens: record.contextTokens } : {}),
      // A record saved before D253 has no `tools`, and is on like the rest.
      tools: record.tools !== false,
      // Said by the person who added it, not measured here — the panel's tool
      // tag must not claim otherwise.
      stated: true,
    }],
  };
}

/**
 * Add every stored endpoint to `providers`, never replacing an entry already
 * there — a name in `config.json` is the more deliberate of the two, and a
 * stale endpoint must not shadow it.
 */
export function mergeEndpoints(providers, home) {
  for (const [name, record] of Object.entries(readEndpoints(home))) {
    if (providers[name] || API_CATALOG[name]) continue;
    providers[name] = endpointProvider(record);
  }
  return providers;
}
