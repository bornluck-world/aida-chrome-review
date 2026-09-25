import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { API_CATALOG } from './api-catalog.js';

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
 * Check what a person typed, and return the record to store.
 *
 * `taken` is every provider name already in use that this endpoint must not
 * replace — the config's own entries, the catalogue and the subscriptions. A
 * name in the catalogue in particular: `resolveApiEntry` looks presets up *by
 * name*, so an endpoint called `openrouter` would silently be sent to
 * OpenRouter's URL instead of its own.
 */
export function validateEndpoint(input, { taken = new Set() } = {}) {
  const name = String(input?.name ?? '').trim().toLowerCase();
  if (!NAME.test(name)) {
    throw Object.assign(
      new Error('Name: lowercase letters, digits and dashes, up to 40, starting with a letter or digit.'),
      { code: 'invalid_name' },
    );
  }
  if (taken.has(name) || API_CATALOG[name]) {
    throw Object.assign(new Error(`"${name}" is already a provider. Pick another name.`), { code: 'name_taken' });
  }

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
      baseUrl,
      model,
      maxTokens,
      ...(context !== null ? { contextTokens: context } : {}),
      // On unless unticked (D253): anything but an explicit `false` is on.
      tools: input?.tools !== false,
    },
  };
}

/** One stored endpoint, as the edit form needs it, or null. */
export function readEndpoint(home, name) {
  const record = readEndpoints(home)[name];
  if (!record) return null;
  return {
    name,
    baseUrl: record.baseUrl,
    model: record.model,
    maxTokens: record.maxTokens,
    contextTokens: record.contextTokens ?? null,
    tools: record.tools !== false,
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
    baseUrl: record.baseUrl,
    model: record.model,
    maxTokens: record.maxTokens,
    requiresKey: true,
    ...(record.contextTokens ? { contextTokens: record.contextTokens } : {}),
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
