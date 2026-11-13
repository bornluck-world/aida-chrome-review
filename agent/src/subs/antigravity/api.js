import { antigravityConfig } from './constants.js';
import { subUserAgent } from '../user-agent.js';
import { log } from '../../logger.js';

/**
 * The backend half of the Antigravity subscription: models and quota.
 *
 * Pure over an access token — nothing here reads the store or refreshes a
 * credential, so the auth layer and the API layer can be tested apart. Each
 * call is the same POST shape the IDE sends: the CloudCode host, a bearer
 * token and the `User-Agent` (`subUserAgent`); `x-goog-api-client` only when
 * config states one, since neither IDE 2.6 nor the CLI sends it (D406). `type`
 * is `antigravity-cli` for the CLI (D345), with its own header.
 */

function headers(token, c, ua) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'user-agent': ua,
    ...(c.apiClient ? { 'x-goog-api-client': c.apiClient } : {}),
  };
}

async function post(path, body, token, { config = {}, fetchImpl = fetch, home = config.home, type = 'antigravity', account = type } = {}) {
  const c = antigravityConfig(config, type);
  const res = await fetchImpl(`${c.apiBase}${path}`, {
    method: 'POST',
    headers: headers(token, c, subUserAgent(type, { config, home, account })),
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(`Antigravity ${path} failed: ${detail}`);
    // A 401/403 here is a credential that no longer works, which the caller
    // wants to tell apart from a transport failure.
    err.code = res.status === 401 || res.status === 403 ? 'unauthorized' : 'backend_error';
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * The models the subscription exposes, de-duplicated and in discovery order.
 *
 * The backend answers in two shapes — a sorted, grouped structure for the
 * agent picker (`agentModelSorts`) and a flat `models` list — and a model can
 * appear in both. Both are read, the grouped one first because it carries the
 * intended order, and each id is kept once.
 */
/**
 * A container that may be an array *or* a map, as one list of entries.
 *
 * Google's backend returns some of this hierarchy as JSON maps keyed by id, not
 * arrays — which the reference's Python parser tolerates silently (iterating a
 * dict yields its keys) but a JS `for…of` throws on outright ("object is not
 * iterable"). So every level is coerced: an array stays itself, a map becomes
 * its values, and a leaf value is paired with its key so a model that lives
 * only as a map key is still found.
 */
function entriesOf(container) {
  if (Array.isArray(container)) return container.map((value) => ({ key: null, value }));
  if (container && typeof container === 'object') {
    return Object.entries(container).map(([key, value]) => ({ key, value }));
  }
  return [];
}

/** The model id an entry stands for: a `name`/`id` field, a bare string, or its map key. */
function idOf({ key, value }) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.name ?? value.id ?? key ?? '';
  return key ?? '';
}

export function normaliseModels(data) {
  const seen = new Set();
  const models = [];
  const add = (raw) => {
    const id = String(raw ?? '').replace(/^models\//, '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      models.push(id);
    }
  };

  // The grouped hierarchy for the agent picker, tolerant of an array or a map
  // at every level.
  for (const sort of entriesOf(data?.agentModelSorts)) {
    for (const group of entriesOf(sort.value?.groups)) {
      for (const model of entriesOf(group.value?.modelIds)) add(idOf(model));
    }
  }
  // The flat list, likewise — this is the one most often a map keyed by name.
  for (const model of entriesOf(data?.models)) add(idOf(model));

  return models;
}

/**
 * Each model's own limits, as the backend states them.
 *
 * `maxTokens` is the context window and `maxOutputTokens` the reply ceiling,
 * and both are read rather than written down. The other hosted adapters carry a
 * hand-maintained catalog (`api-catalog.js`) because their vendors publish the
 * numbers in documentation; this backend answers with them, so a model added
 * next month arrives correctly sized with no edit here.
 *
 * It matters beyond a display line: a skill can require a context floor, and a
 * provider that cannot say what its window is fails that check — "unknown is
 * not a pass" — so with no limits every tool-requiring, context-requiring skill
 * was silently withheld from a million-token model.
 */
export function normaliseLimits(data) {
  const limits = {};
  for (const entry of entriesOf(data?.models)) {
    const id = String(idOf(entry) ?? '').replace(/^models\//, '').trim();
    const value = entry.value;
    if (!id || !value || typeof value !== 'object') continue;
    const context = Number(value.maxTokens);
    const output = Number(value.maxOutputTokens);
    if (!Number.isFinite(context) && !Number.isFinite(output)) continue;
    limits[id] = {
      contextTokens: Number.isFinite(context) ? context : null,
      maxOutputTokens: Number.isFinite(output) ? output : null,
      // How the model reasons, as the backend publishes it — and exactly what
      // the IDE puts in `generationConfig.thinkingConfig`: 1024 for Claude,
      // 8192 for GPT-OSS, 1001 or 4000 or -1 (dynamic) across the Gemini
      // variants. Read rather than tabulated, for the reason the ceilings are.
      // Only when stated, so a record that never carried them is not handed a
      // budget nobody published.
      ...(typeof value.thinkingBudget === 'number' ? { thinkingBudget: value.thinkingBudget } : {}),
      ...(typeof value.supportsThinking === 'boolean' ? { supportsThinking: value.supportsThinking } : {}),
    };
  }
  return limits;
}

/**
 * The available models and what each of them can hold.
 *
 * Returns both from one request because they come from one response, and two
 * calls to say "which models" and "how big are they" would be a second round
 * trip for data already in hand.
 */
export async function fetchModels(token, opts = {}) {
  // The project in the body, as IDE 2.6 asks (captured 2026-11-14, D406).
  const { project } = antigravityConfig(opts.config ?? {}, opts.type);
  const data = await post('/v1internal:fetchAvailableModels', { project }, token, opts);
  const models = normaliseModels(data);
  const limits = normaliseLimits(data);
  // A diagnostic that costs nothing until the shape is one we did not expect:
  // if the tolerant parser still found nothing, record the response's outline
  // — top-level keys and their types, never the values — so an unfamiliar shape
  // is a line in the log rather than a silent empty dropdown.
  if (models.length === 0) {
    log.warn('sub_models_empty', {
      keys: Object.keys(data ?? {}),
      shape: Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [k, Array.isArray(v) ? 'array' : typeof v])),
    });
  }
  return { models, limits };
}

/**
 * The two quota responses folded into one shape the panel draws.
 *
 * `retrieveUserQuotaSummary` carries the rolling windows (a 5-hour and a weekly
 * bucket, named); `retrieveUserQuota` carries the per-model remaining fraction.
 * Both report `remainingFraction` in [0,1] and an ISO `resetTime`, so the panel
 * renders one kind of bar for both. A missing fraction is treated as full
 * rather than empty — an absent number is "not measured", and drawing it as 0%
 * would be a false alarm.
 */
export function normaliseQuota({ summary, perModel } = {}) {
  // Tolerant of an array or a map at every level, for the same reason
  // `normaliseModels` is: a `for…of` over a map is the crash that reads as
  // "object is not iterable".
  const windows = [];
  for (const { value: group } of entriesOf(summary?.groups)) {
    for (const { value: bucket } of entriesOf(group?.buckets)) {
      windows.push({
        group: group?.displayName ?? null,
        name: bucket?.displayName ?? bucket?.window ?? 'Limit',
        remainingFraction: clampFraction(bucket?.remainingFraction),
        resetTime: bucket?.resetTime ?? null,
      });
    }
  }
  const models = [];
  for (const { key, value: bucket } of entriesOf(perModel?.buckets)) {
    models.push({
      modelId: bucket?.modelId ?? key ?? 'unknown',
      remainingFraction: clampFraction(bucket?.remainingFraction),
      resetTime: bucket?.resetTime ?? null,
    });
  }
  return { windows, models };
}

function clampFraction(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

export async function fetchQuota(token, opts = {}) {
  const c = antigravityConfig(opts.config ?? {}, opts.type);
  const body = { project: c.project };
  const [summary, perModel] = await Promise.all([
    post('/v1internal:retrieveUserQuotaSummary', body, token, opts),
    post('/v1internal:retrieveUserQuota', body, token, opts),
  ]);
  return normaliseQuota({ summary, perModel });
}
