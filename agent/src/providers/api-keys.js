import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { modelPrice, priceSource } from './key-prices.js';
import { openaiWindow, keyBudget, WINDOWS_PAGE, WINDOWS_READ } from './key-windows.js';

/**
 * API keys, added on Model → Keys: OpenAI Platform keys (D379) and Google AI
 * Studio keys (D380).
 *
 * A key is billed to its API organization — the one a Pro plan's monthly API
 * credits are linked to — not to the ChatGPT subscription, so it is a source of
 * its own beside Subs. Each key becomes one provider, `<vendor>-<slug>`
 * (`openai-personal`), answered by the Codex adapter pointed at the platform
 * Responses endpoint (`providers/codex.js`, `platform` mode).
 *
 * **One file per key, `.aida/keys/<vendor>-<slug>.json`, mode 0600** (D381).
 * The same folder as every other provider's key, `.aida/keys/<name>`, which
 * has no extension, so the two never share a file. The key is the only secret
 * in it, and it never leaves this module except to the provider and to its
 * vendor: everything the panel reads goes through `publicKey`, which carries
 * the kind of key and its last four characters. Never `config.json`.
 *
 * Which models are offered in Chat is the ordinary tick list,
 * `.aida/models.json` under the provider's name (`selection.js`), so a new key
 * offers nothing until something is ticked.
 *
 * An OpenRouter key (D416) is the same record with `vendor: 'openrouter'`: its
 * list is every model OpenRouter serves, each with its own price, and only a
 * model whose output is a picture, or text alone, can be ticked. A text model
 * chats through the OpenAI-compatible adapter, a picture model draws through
 * `POST /api/v1/images` (`providers/openrouter-key.js`).
 *
 * A Google key (D380) is the same record with `vendor: 'google'`, answered by
 * the Antigravity adapter pointed at the public Gemini API
 * (`providers/antigravity.js`, `platform` mode), and billed to the Cloud
 * billing account linked to the key's project, where a Google AI plan's
 * monthly credits go. A record written before D380 has no vendor and is
 * OpenAI's.
 *
 * Takes `home` from its caller, as `endpoints.js` does.
 */

export const KEYS_DIR = 'keys';
export const KEY_TYPE = 'codex-key';
export const GOOGLE_KEY_TYPE = 'gemini-key';
export const OPENROUTER_KEY_TYPE = 'openrouter-key';
export const VENDORS = ['openai', 'google', 'openrouter'];
/** The provider type that answers a vendor's key. */
export const TYPE_OF_VENDOR = { openai: KEY_TYPE, google: GOOGLE_KEY_TYPE, openrouter: OPENROUTER_KEY_TYPE };
export const KEY_TYPES = new Set(Object.values(TYPE_OF_VENDOR));
export const LABEL_MAX = 60;
const KEY_MAX = 400;
/** A key's id, its provider name and its file's: the vendor, then the name's slug (D381). */
const ID = /^(openai|google|openrouter)-[a-z0-9][a-z0-9-]{0,39}$/;

export const OPENAI_API = 'https://api.openai.com/v1';
export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
export const OPENROUTER_API = 'https://openrouter.ai/api/v1';
/** Where an OpenRouter key's prices are read from: its own model list, live (D416). */
export const OPENROUTER_MODELS_PAGE = 'https://openrouter.ai/models';
/** OpenRouter's optional attribution header: the app's name, nothing of the user's. */
export const OPENROUTER_HEADERS = { 'X-Title': 'AIDA' };

/** The picture model a key uses until one is chosen on its card. */

/** A record's vendor: what it says, or OpenAI for one written before there was a choice. */
export function vendorOfKey(record) {
  return record?.vendor === 'google' || record?.vendor === 'openrouter' ? record.vendor : 'openai';
}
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
  // Google's two shapes (D380): the classic `AIza…` and the newer `AQ.…`.
  const kind = k.match(/^sk-(proj|svcacct|admin|or-v1)-/)?.[0] ?? k.match(/^(AIza|AQ\.)/)?.[0];
  const head = kind ?? (k.startsWith('sk-') ? 'sk-' : '');
  return `${head}…${k.slice(-4)}`;
}

/**
 * What a model is for, from its id: a hint beside its tick, never a gate.
 * Every model `/v1/models` lists can be ticked; one that cannot chat answers
 * with OpenAI's own error.
 */
export function modelKind(id, { methods = null, name = '' } = {}) {
  const m = String(id).toLowerCase();
  // Google says what each model is for by the calls it takes (D380).
  const ways = Array.isArray(methods) ? methods : null;
  if (ways?.length && ways.every((w) => /^bidi/.test(w) || w === 'countTokens')) return 'live';
  if (m.includes('embedding')) return 'embedding';
  if (m.startsWith('lyria')) return 'music';
  if (/nano-banana/.test(m) || /nano banana/i.test(name)) return 'image';
  if (/^imagen/.test(m) || ways?.includes('predict')) return 'image';
  if (/^veo/.test(m) || ways?.includes('predictLongRunning')) return 'video';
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
  if (ways?.includes('generateContent')) return 'chat';
  return 'other';
}

/**
 * An OpenRouter model's kind (D416), from what it outputs rather than its id:
 * `image` when it draws through `/api/v1/images`, `chat` when its only output
 * is text, else the output it makes (`embedding`, `speech`, `video`,
 * `decisions` …).
 */
export function openrouterKind(m) {
  const out = Array.isArray(m?.output) ? m.output : [];
  if (m?.imageParams || (out.includes('image') && m?.imageEndpoint)) return 'image';
  if (out.length === 1 && out[0] === 'text') return 'chat';
  const other = out.find((o) => o !== 'text') ?? out[0];
  return { embeddings: 'embedding', transcription: 'transcribe' }[other] ?? other ?? 'other';
}

/**
 * Whether an OpenRouter model can be ticked, and why not (D416): a picture
 * model OpenRouter draws through `/api/v1/images`, or a model whose only
 * output is text and which answers chat completions. Every other model is
 * listed, searchable, and its box is off.
 */
export function openrouterTickable(m) {
  const kind = openrouterKind(m);
  if (kind === 'image') return { ok: true };
  if (kind === 'chat') {
    return m?.chatEndpoint === false
      ? { ok: false, why: 'OpenRouter serves it only in batches, not in a chat.' }
      : { ok: true };
  }
  return { ok: false, why: `Its output is ${(m?.output ?? []).join(' and ') || 'not a picture or text'}: only a picture model or a text-only model can be ticked.` };
}

/** A model's kind from its stored entry. */
const kindOf = (m) => (Array.isArray(m?.output) ? openrouterKind(m) : modelKind(m.id, { methods: m.methods, name: m.name }));

/** The ids a key's ticks may hold: every listed model, or on OpenRouter the tickable ones (D416). */
export function tickableIds(record) {
  const models = record?.models ?? [];
  return new Set((vendorOfKey(record) === 'openrouter' ? models.filter((m) => openrouterTickable(m).ok) : models).map((m) => m.id));
}

/**
 * The models a key can make a picture with: an image model, and on Google one
 * that answers `generateContent` (Imagen's `predict` is another call).
 */
export function imageModelsOf(record) {
  const google = vendorOfKey(record) === 'google';
  return (record?.models ?? [])
    .filter((m) => kindOf(m) === 'image' && (!google || m.methods?.includes('generateContent')))
    .map((m) => m.id);
}

/** An OpenRouter picture model's parameters, as `/images/models` listed them (D416), or null. */
export function imageParamsOfModel(record, id) {
  const m = (record?.models ?? []).find((x) => x.id === id);
  return m?.imageParams && typeof m.imageParams === 'object' ? m.imageParams : null;
}

/** Kinds a tick offers in a chat's Settings rather than in the Chat picker (D385). */
export const SETTINGS_KINDS = new Set(['image', 'speech']);

/**
 * A key's ticks by where each is offered (D385): `chat` in the Chat picker, in
 * the order ticked; `image` and `speech` in a chat's Settings, in the key's
 * list order (newest first where the vendor dates its models). A picture model
 * Google lists without `generateContent` is in neither: nothing here can call it.
 */
export function tickedByUse(record, selected = []) {
  const ticked = new Set(selected);
  const entries = new Map((record?.models ?? []).map((m) => [m.id, m]));
  const kindFor = (id) => (entries.has(id) ? kindOf(entries.get(id)) : modelKind(id));
  return {
    chat: selected.filter((id) => !SETTINGS_KINDS.has(kindFor(id))),
    image: imageModelsOf(record).filter((id) => ticked.has(id)),
    speech: (record?.models ?? []).filter((m) => ticked.has(m.id) && kindOf(m) === 'speech').map((m) => m.id),
  };
}

/**
 * The picture model a key draws with when a chat leaves Image at Default
 * (D385): the first picture model ticked on it, or null when none is.
 */
export function imageModelOf(record, selected = []) {
  return tickedByUse(record, selected).image[0] ?? null;
}

/** The model name a request sends: Google's `baseModelId` where its list gave one, else the id (D382). */
export function wireModelId(record, id) {
  const m = (record?.models ?? []).find((x) => x.id === id);
  return typeof m?.baseModelId === 'string' && m.baseModelId ? m.baseModelId : id;
}

/** What a key's model list says about one model: window, ceiling, whether it thinks. */
export function keyModelLimits(record, id) {
  const m = (record?.models ?? []).find((x) => x.id === id);
  if (!m) return {};
  return {
    ...(Number.isFinite(m.inputTokenLimit) ? { contextTokens: m.inputTokenLimit } : {}),
    ...(Number.isFinite(m.contextLength) ? { contextTokens: m.contextLength } : {}),
    ...(Number.isFinite(m.outputTokenLimit) ? { maxOutputTokens: m.outputTokenLimit } : {}),
    ...(typeof m.thinking === 'boolean' ? { thinking: m.thinking } : {}),
  };
}

/** A model's context window and output ceiling for its card (D387), from Google's list or OpenAI's pages. */
function windowOf(vendor, m) {
  if (vendor === 'openrouter') {
    return {
      ...(Number.isFinite(m.contextLength) && m.contextLength > 0 ? { contextTokens: m.contextLength } : {}),
      ...(Number.isFinite(m.maxOutput) && m.maxOutput > 0 ? { maxOutputTokens: m.maxOutput } : {}),
    };
  }
  if (vendor === 'google') {
    return {
      ...(Number.isFinite(m.inputTokenLimit) ? { contextTokens: m.inputTokenLimit } : {}),
      ...(Number.isFinite(m.outputTokenLimit) ? { maxOutputTokens: m.outputTokenLimit } : {}),
    };
  }
  const stated = openaiWindow(m.id);
  if (!stated) return {};
  return {
    contextTokens: stated.context,
    maxOutputTokens: stated.output,
    ...(stated.input ? { maxInputTokens: stated.input } : {}),
    // What a turn through the key budgets (D541).
    budgetTokens: keyBudget(m.id),
  };
}

/** A model's stage as the card shows it: only when it is not plain `STABLE` (D382). */
function stageOf(status) {
  if (!status || typeof status !== 'object') return {};
  const stage = typeof status.stage === 'string' && !['STABLE', 'MODEL_STAGE_UNSPECIFIED'].includes(status.stage)
    ? status.stage.toLowerCase() : null;
  const retires = typeof status.retirementTime === 'string' ? status.retirementTime : null;
  if (!stage && !retires) return {};
  return {
    ...(stage ? { stage } : {}),
    ...(retires ? { retires } : {}),
    ...(typeof status.message === 'string' && status.message ? { stageNote: status.message } : {}),
  };
}

/** Dollars a token, as OpenRouter writes it, to dollars per 1M; null where it says nothing. */
const perMillion = (value) => {
  const n = Number(value);
  return value === undefined || value === null || value === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 1e6 * 1e6) / 1e6;
};

/**
 * An OpenRouter model's price from its own listing (D416), per 1M tokens:
 * input, cached input (`input_cache_read`), cache write
 * (`input_cache_write`), output, and for a picture model its picture output
 * (`image_output`); with what a request, an input picture, a web search or
 * reasoning costs where it says. Null when it lists none.
 */
export function openrouterPrice(m) {
  const p = m?.pricing;
  if (!p || typeof p !== 'object') return null;
  const price = { in: perMillion(p.prompt) ?? 0 };
  const put = (field, value) => { if (value !== null) price[field] = value; };
  put('cached', perMillion(p.input_cache_read));
  put('cacheWrite', perMillion(p.input_cache_write));
  put('out', perMillion(p.completion));
  put('pictureOut', perMillion(p.image_output));
  put('imageTokenIn', perMillion(p.image_token));
  put('reasoning', perMillion(p.internal_reasoning));
  // Each, not per token.
  const each = (value) => { const n = Number(value); return value !== undefined && Number.isFinite(n) && n > 0 ? n : null; };
  if (each(p.image) !== null) price.imageIn = each(p.image);
  if (each(p.request) !== null) price.request = each(p.request);
  if (each(p.web_search) !== null) price.webSearch = each(p.web_search);
  if (openrouterKind(m) === 'image') price.picture = true;
  return price;
}

/**
 * Whether a key is offered in the model pickers and answers (D589), as a
 * subscription account's Enabled box says (D496, D550). Kept in the key's own
 * record as `disabled: true`; a record without it, which is every record
 * written before, is enabled.
 */
export function keyEnabled(record) {
  return record?.disabled !== true;
}

/** A key as the panel may see it. Never the key. */
export function publicKey(record, { selected = [], now = Date.now() } = {}) {
  const vendor = vendorOfKey(record);
  const openrouter = vendor === 'openrouter';
  return {
    id: record.id,
    label: record.label ?? record.id,
    vendor,
    hint: maskKey(record.key),
    addedAt: record.addedAt ?? null,
    checkedAt: record.checkedAt ?? null,
    status: record.status ?? null,
    detail: record.detail ?? null,
    fast: record.fast === true,
    // Its Enabled box (D589).
    enabled: keyEnabled(record),
    // Google keys (D383): whether requests follow the project's AI Studio
    // logging rather than being kept out of it, and the tier the last Fast
    // turn actually ran at.
    projectLogs: record.projectLogs === true,
    ...(record.lastServiceTier?.ran ? { lastServiceTier: record.lastServiceTier.ran } : {}),
    models: (record.models ?? []).map((m) => ({
      id: m.id,
      kind: kindOf(m),
      created: m.created ?? null,
      ...(m.name ? { name: m.name } : {}),
      // How much it takes and gives (D387): Google's list says, OpenAI's pages do.
      ...windowOf(vendor, m),
      // Google's word on its stage, from the last reply that carried one (D382).
      ...stageOf(record.modelStatus?.[m.id]),
      // Its vendor's published price, where the page lists it (D384); on
      // OpenRouter, its own listing's (D416).
      ...((price) => (price ? { price } : {}))(openrouter ? openrouterPrice(m) : modelPrice(vendor, m.id, { now })),
      // On OpenRouter, only a picture model or a text-only one can be ticked (D416).
      ...(openrouter && !openrouterTickable(m).ok ? { tickable: false, untickable: openrouterTickable(m).why } : {}),
    })),
    prices: openrouter
      ? { page: OPENROUTER_MODELS_PAGE, read: new Date(record.checkedAt ?? now).toISOString().slice(0, 10), live: true }
      : priceSource(vendor),
    // Where an OpenAI key's windows come from; a Google or OpenRouter key's are its own list's (D387).
    windows: vendor === 'openai' ? { page: WINDOWS_PAGE, read: WINDOWS_READ } : { list: true, from: openrouter ? 'OpenRouter' : 'Google' },
    // An OpenRouter key's credit at its last check (D660).
    ...(openrouter && record.credit ? { credit: record.credit } : {}),
    selected,
  };
}

/** A new key's id from its vendor and name: `openai-personal`, numbered past any taken (D381). */
export function keyIdFrom(label, vendor = 'openai', taken = new Set()) {
  const slug = String(label ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '')
    .slice(0, 36).replace(/-+$/, '');
  const base = `${vendor}-${slug || 'key'}`;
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

/** A vendor as asked for: OpenAI unless it says Google. */
export function cleanVendor(raw) {
  if (raw === undefined || raw === null || raw === '') return 'openai';
  if (!VENDORS.includes(raw)) throw Object.assign(new Error('Vendor: openai, google or openrouter.'), { code: 'invalid_vendor' });
  return raw;
}

/**
 * A key as typed: trimmed, one token, in its vendor's shape. Google's is
 * `AIza…` or, for newer keys, `AQ.…` (D380).
 */
export function cleanSecret(raw, vendor = 'openai') {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) throw Object.assign(new Error('Key: paste the API key.'), { code: 'invalid_key' });
  const plain = key.length <= KEY_MAX && key.length >= 20 && !/\s/.test(key);
  if (vendor === 'openrouter') {
    if (!plain || !/^sk-or-[A-Za-z0-9_-]+$/.test(key)) {
      throw Object.assign(new Error('Key: an OpenRouter key starts with sk-or- and has no spaces.'), { code: 'invalid_key' });
    }
    return key;
  }
  if (vendor === 'google') {
    if (!plain || !/^(AIza|AQ\.)[A-Za-z0-9._-]+$/.test(key)) {
      throw Object.assign(new Error('Key: a Google AI Studio key starts with AIza or AQ. and has no spaces.'), { code: 'invalid_key' });
    }
    return key;
  }
  if (!plain || !key.startsWith('sk-')) {
    throw Object.assign(new Error('Key: an OpenAI API key starts with sk- and has no spaces.'), { code: 'invalid_key' });
  }
  return key;
}

/** Two keys may not share a name, compared as a person reads them. */
export function labelTaken(label, records, except = null) {
  const want = label.toLowerCase();
  return records.some((r) => r.id !== except && String(r.label ?? r.id).toLowerCase() === want);
}

/** The models a key can call, from its vendor. Free, and the check that the key works. */
export async function fetchKeyModels(key, { vendor = 'openai', fetchImpl = fetch, signal, meta = null } = {}) {
  if (vendor === 'openrouter') return fetchOpenRouterModels(key, { fetchImpl, signal, meta });
  return vendor === 'google'
    ? fetchGoogleModels(key, { fetchImpl, signal })
    : fetchOpenAiModels(key, { fetchImpl, signal });
}

/** One OpenRouter read: JSON, or the error a key card says (D416). */
async function openrouterGet(path, key, { fetchImpl, signal }) {
  const limit = AbortSignal.timeout(LIST_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${OPENROUTER_API}${path}`, {
      headers: { authorization: `Bearer ${key}`, ...OPENROUTER_HEADERS },
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (err) {
    throw Object.assign(new Error(limit.aborted ? 'OpenRouter did not answer within 15 s.' : `Could not reach OpenRouter: ${err.message}`), { code: 'connection_failed' });
  }
  const text = await res.text().catch(() => '');
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`OpenRouter refused the key (HTTP ${res.status}): ${errorText(text)}`), { code: 'key_refused' });
  }
  if (!res.ok) throw Object.assign(new Error(`OpenRouter answered HTTP ${res.status}: ${errorText(text)}`), { code: 'backend_error' });
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('OpenRouter answered with something that is not JSON.'), { code: 'backend_error' });
  }
}

const strings = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);

/**
 * An OpenRouter key's credit (D660), from `GET /api/v1/key`: its spending
 * limit (null for none), what is left of it, and what it has used, in
 * dollars. Null when the answer says none of them.
 */
export function openrouterCredit(info) {
  const d = info?.data && typeof info.data === 'object' ? info.data : {};
  const dollars = (v) => (Number.isFinite(v) ? v : null);
  const credit = { limit: dollars(d.limit), remaining: dollars(d.limit_remaining), usage: dollars(d.usage) };
  return credit.limit === null && credit.remaining === null && credit.usage === null ? null : credit;
}

/**
 * OpenRouter's lists (D416). `GET /api/v1/key` first: the models list is
 * public, so this is the call that says whether the key works. Then every
 * model (`/models?output_modalities=all`; without it only text models come)
 * and the picture models with the parameters each takes (`/images/models`).
 * Kept to what the card and the calls read: id, name, date, window, input and
 * output, which endpoints serve it, its price, and a picture model's
 * parameters. Newest first.
 */
async function fetchOpenRouterModels(key, { fetchImpl, signal, meta = null }) {
  const info = await openrouterGet('/key', key, { fetchImpl, signal });
  // Its credit (D660), said by the same call, for the card.
  if (meta) meta.credit = openrouterCredit(info);
  const all = await openrouterGet('/models?output_modalities=all', key, { fetchImpl, signal });
  // The picture list adds each model's parameters; without it, a picture
  // model still draws, offered only a prompt.
  let images = [];
  try {
    images = (await openrouterGet('/images/models', key, { fetchImpl, signal }))?.data ?? [];
  } catch (err) {
    if (err.code === 'key_refused') throw err;
  }
  const paramsOf = new Map((Array.isArray(images) ? images : [])
    .filter((m) => typeof m?.id === 'string')
    .map((m) => [m.id, m.supported_parameters && typeof m.supported_parameters === 'object' ? m.supported_parameters : {}]));
  const list = Array.isArray(all?.data) ? all.data : [];
  return list
    .filter((m) => typeof m?.id === 'string' && m.id)
    .map((m) => {
      const endpoints = strings(m.endpoints);
      const pricing = m.pricing && typeof m.pricing === 'object'
        ? Object.fromEntries(Object.entries(m.pricing).filter(([, v]) => typeof v === 'string' || typeof v === 'number'))
        : null;
      return {
        id: m.id,
        created: Number.isFinite(m.created) ? m.created : null,
        ...(typeof m.name === 'string' && m.name ? { name: m.name } : {}),
        ...(Number.isFinite(m.context_length) ? { contextLength: m.context_length } : {}),
        ...(Number.isFinite(m.top_provider?.max_completion_tokens) ? { maxOutput: m.top_provider.max_completion_tokens } : {}),
        input: strings(m.architecture?.input_modalities),
        output: strings(m.architecture?.output_modalities),
        // Which calls serve it; an older listing without `endpoints` is taken to chat.
        chatEndpoint: endpoints.length ? endpoints.includes('/api/v1/chat/completions') : true,
        imageEndpoint: endpoints.includes('/api/v1/images') || paramsOf.has(m.id),
        params: strings(m.supported_parameters),
        ...(pricing ? { pricing } : {}),
        ...(paramsOf.has(m.id) ? { imageParams: paramsOf.get(m.id) } : {}),
      };
    })
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
}

/**
 * Google's list (D380): `GET /v1beta/models`, every page, with the key in
 * `x-goog-api-key` rather than the URL, where it would sit in logs. In
 * Google's order, which groups families. A bad key answers 400
 * `API_KEY_INVALID`, or 401/403; each is `key_refused`.
 */
async function fetchGoogleModels(key, { fetchImpl, signal }) {
  const models = [];
  let page = '';
  for (let n = 0; n < 20; n += 1) {
    const limit = AbortSignal.timeout(LIST_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(`${GEMINI_API}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, {
        headers: { 'x-goog-api-key': key },
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch (err) {
      throw Object.assign(new Error(limit.aborted ? 'Google did not answer within 15 s.' : `Could not reach Google: ${err.message}`), { code: 'connection_failed' });
    }
    const text = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403 || (res.status === 400 && /API_KEY_INVALID|API key not valid|API key/i.test(text))) {
      throw Object.assign(new Error(`Google refused the key (HTTP ${res.status}): ${errorText(text)}`), { code: 'key_refused' });
    }
    if (!res.ok) throw Object.assign(new Error(`Google answered HTTP ${res.status}: ${errorText(text)}`), { code: 'backend_error' });
    let data;
    try { data = JSON.parse(text); } catch {
      throw Object.assign(new Error('Google answered with something that is not JSON.'), { code: 'backend_error' });
    }
    for (const m of Array.isArray(data?.models) ? data.models : []) {
      const id = typeof m?.name === 'string' ? m.name.replace(/^models\//, '') : '';
      if (!id) continue;
      models.push({
        id,
        created: null,
        ...(typeof m.displayName === 'string' && m.displayName ? { name: m.displayName } : {}),
        methods: Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.filter((x) => typeof x === 'string') : [],
        ...(Number.isFinite(m.inputTokenLimit) ? { inputTokenLimit: m.inputTokenLimit } : {}),
        ...(Number.isFinite(m.outputTokenLimit) ? { outputTokenLimit: m.outputTokenLimit } : {}),
        thinking: m.thinking === true,
        // The name the reference says to send (D382). Not in any list seen
        // so far, though marked required; kept for when it is.
        ...(typeof m.baseModelId === 'string' && m.baseModelId ? { baseModelId: m.baseModelId } : {}),
      });
    }
    page = typeof data?.nextPageToken === 'string' ? data.nextPageToken : '';
    if (!page) break;
  }
  return models;
}

/**
 * OpenAI's list: `GET /v1/models`. Newest first. Throws `key_refused` on a
 * 401 or 403.
 */
async function fetchOpenAiModels(key, { fetchImpl, signal }) {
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

/**
 * Google's way of saying the same (D380): a billing account that is closed,
 * missing, or out of prepaid balance, or a spend cap reached. A plain
 * `RESOURCE_EXHAUSTED` is a rate or daily quota, which this does not match.
 */
export function googleOutOfCredit(text) {
  return /billing|prepay|prepaid|credits? (are|is|have been) (depleted|exhausted)|spend(ing)? cap/i.test(String(text ?? ''));
}
