import { keyEnvVar } from './base.js';

/**
 * Hosted endpoints AIDA already knows how to reach.
 *
 * Neither of these needs an adapter: both speak the widely-cloned
 * `POST /v1/chat/completions` SSE dialect that `openai-compat.js` exists for.
 * What they need is a base URL, a default model and the name of the
 * environment variable holding the key — three facts per vendor, which is
 * configuration, not code. Keeping them here means a user turns a provider on
 * by exporting one variable instead of first going to find a URL.
 *
 * This is deliberately *not* `MODEL_CATALOG`. That catalogue's numbers are
 * measured from files on disk — bytes by HEAD request, context from the GGUF
 * header. Nothing here can be measured without a key, so nothing here claims
 * a context window, a size or a release date. An invented number in a
 * confident font is the failure mode that rule exists to prevent.
 */
/**
 * The hosted provider and model to fall back on.
 *
 * Named here rather than left implicit so the panel, the config defaults and
 * the tests all mean the same thing by "the API default".
 */
export const DEFAULT_API_ID = 'openrouter';
export const DEFAULT_API_MODEL = 'openai/gpt-5.6-luna';

/**
 * Reasoning rungs, cheapest first.
 *
 * A ladder rather than the order a model happens to list them in: the two
 * ladders here are already different lengths, and a caller that wants "as
 * little thinking as possible" should not have to know that Luna's list starts
 * at `none` and Gemini's at `low`.
 */
export const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The least a model will think, or null if it has no say in the matter. */
export function lowestEffort(efforts) {
  if (!Array.isArray(efforts) || efforts.length === 0) return null;
  return EFFORT_ORDER.find((rung) => efforts.includes(rung)) ?? efforts[0];
}

export const API_CATALOG = {
  openrouter: {
    label: 'OpenRouter',
    type: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    vendor: 'openrouter',
    // A shortlist, not the catalogue. OpenRouter offers 475 text models; nine
    // are chosen here, each vendor's low-cost line with its newest beside the
    // one before it, so the picker is a choice rather than a search box. Anything else is still
    // reachable by writing `model` in config.json.
    //
    // Context windows, output caps, picture input, effort rungs and prices
    // were read from `GET /models` on the date below — not from a model card,
    // and not recalled. `pricedAt` is there because a price is a fact with a
    // shelf life, unlike a context window.
    models: [
      {
        id: 'openai/gpt-6-luna',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 128_000,
        label: 'GPT-6 Luna',
        vendor: 'openai',
        contextTokens: 1_050_000,
        // `input_modalities`: text, image, file. `tools` is in
        // `supported_parameters`.
        images: true,
        tools: true,
        // `reasoning.supported_efforts` lists all six.
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.1, out: 0.5 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'openai/gpt-6-luna-pro',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 128_000,
        label: 'GPT-6 Luna Pro',
        vendor: 'openai',
        contextTokens: 1_050_000,
        // `input_modalities`: text, image, file. `tools` is in
        // `supported_parameters`.
        images: true,
        tools: true,
        // `reasoning.supported_efforts` lists all six.
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.1, out: 0.5 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'openai/gpt-5.6-luna',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 128_000,
        label: 'GPT-5.6 Luna',
        vendor: 'openai',
        contextTokens: 1_050_000,
        // `input_modalities`: text, image, file. `tools` is in
        // `supported_parameters`.
        images: true,
        tools: true,
        // `reasoning.supported_efforts` lists all six.
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.2, out: 1.2 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'openai/gpt-5.6-luna-pro',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 128_000,
        label: 'GPT-5.6 Luna Pro',
        vendor: 'openai',
        contextTokens: 1_050_000,
        // `input_modalities`: text, image, file. `tools` is in
        // `supported_parameters`.
        images: true,
        tools: true,
        // `reasoning.supported_efforts` lists all six.
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.2, out: 1.2 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'google/gemini-3.8-flash',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 65_536,
        label: 'Gemini 3.8 Flash',
        vendor: 'google',
        contextTokens: 1_048_576,
        // `input_modalities` takes pictures (and video, audio, files).
        images: true,
        tools: true,
        // Three rungs, and reasoning is mandatory: no `none`.
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
        pricePerM: { in: 0.825, out: 4.125 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'google/gemini-3.7-flash',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 65_536,
        label: 'Gemini 3.7 Flash',
        vendor: 'google',
        contextTokens: 1_048_576,
        // `input_modalities` takes pictures (and video, audio, files).
        images: true,
        tools: true,
        // Three rungs, and reasoning is mandatory: no `none`.
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
        pricePerM: { in: 0.75, out: 3.75 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'deepseek/deepseek-v4.1-flash-1017',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 384_000,
        label: 'DeepSeek V4.1 Flash 1017',
        vendor: 'deepseek',
        contextTokens: 1_048_576,
        // `input_modalities` is `['text', 'image']`: it sees.
        images: true,
        // `tools` and `reasoning_effort` are both in `supported_parameters`.
        tools: true,
        // `reasoning.supported_efforts`: four rungs, `none` among them.
        efforts: ['none', 'low', 'high', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.02, out: 0.2 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'deepseek/deepseek-v4.1-flash',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 393_216,
        label: 'DeepSeek V4.1 Flash',
        vendor: 'deepseek',
        contextTokens: 1_048_576,
        // `input_modalities` is `['text', 'image']`: it sees.
        images: true,
        // `tools` and `reasoning_effort` are both in `supported_parameters`.
        tools: true,
        // `reasoning.supported_efforts`: four rungs, `none` among them.
        efforts: ['none', 'low', 'high', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.12, out: 0.48 },
        pricedAt: '2026-12-10',
      },
      {
        id: 'deepseek/deepseek-v4-flash-0731',
        // The **output** cap, which is not the context window and is nowhere
        // near it. Refreshed from OpenRouter at startup; this is the value
        // read on `pricedAt`, kept as the answer when the network is not there.
        maxOutputTokens: 384_000,
        label: 'DeepSeek V4 Flash',
        vendor: 'deepseek',
        contextTokens: 1_048_576,
        // `input_modalities` is `['text']` alone: no pictures. Said rather
        // than left out, because the panel hides the attach control on a model
        // that cannot see, and a missing field would read as one nobody checked.
        images: false,
        // `tools` and `reasoning_effort` are both in `supported_parameters`.
        tools: true,
        // `reasoning.supported_efforts`: four rungs, `none` among them.
        efforts: ['none', 'low', 'high', 'max'],
        defaultEffort: 'max',
        pricePerM: { in: 0.06, out: 0.18 },
        pricedAt: '2026-12-10',
      },
    ],
    model: DEFAULT_API_MODEL,
    // Optional on OpenRouter's side, and only ever identifying — they title
    // and attribute traffic with these. No user data goes in them.
    headers: { 'X-Title': 'AIDA' },
    docs: 'https://openrouter.ai/docs',
  },
  agnes: {
    label: 'Agnes',
    type: 'openai-compat',
    baseUrl: 'https://apihub.agnes-ai.com/v1',
    vendor: 'agnes-ai',
    // `GET /v1/models` lists seven, including image and video endpoints this
    // adapter cannot drive. One text model, the one asked for.
    model: 'agnes-2.5-flash',
    // The limits come from Agnes's own documentation, not from its API — its
    // `/v1/models` returns ids and nothing else. Documented rather than
    // measured, and the panel says so.
    //
    // `tools` is the exception: measured here. Handed one function definition
    // it answered with a real `tool_calls` array and
    // `finish_reason: "tool_calls"`.
    //
    // `rpm` is worth carrying because it is the limit a chat surface actually
    // hits: 20 a minute is three seconds between turns, and a tool loop can
    // spend several of them on one question.
    models: [
      {
        id: 'agnes-2.5-flash',
        label: 'Agnes 2.5 Flash',
        vendor: 'agnes-ai',
        tools: true,
        contextTokens: 512_000,
        maxOutputTokens: 65_500,
        rpm: 20,
        // Free at the time of writing, and shown as a price rather than as an
        // absence -- "no price published" and "costs nothing" are different
        // facts and the row should not blur them.
        pricePerM: { in: 0, out: 0 },
        // Thinking is opt-in on this vendor, through a template argument
        // rather than a standard field: `chat_template_kwargs.enable_thinking`.
        // It already returns `reasoning_content` without being asked, so the
        // toggle governs how much of it there is, not whether it is shown.
        thinkingToggle: true,
        documented: true,
        strengths: ['thinks first'],
      },
    ],
    docs: 'https://www.agnes-ai.com/zh-Hans/docs/agnes-25-flash',
  },
};

/**
 * Fill a config entry in from its preset.
 *
 * The entry always wins: naming a preset is a starting point, and someone who
 * wrote their own `model` or `baseUrl` meant it.
 */
export function resolveApiEntry(name, entry) {
  const preset = API_CATALOG[entry.catalog ?? name];
  if (!preset) return entry;
  const { label, docs, ...settings } = preset;
  return {
    ...settings,
    ...entry,
    headers: { ...(preset.headers ?? {}), ...(entry.headers ?? {}) },
    // Every hosted endpoint here is authenticated, so a missing key is a
    // configuration error to report at startup rather than a 401 to discover
    // on the first message.
    requiresKey: entry.requiresKey ?? true,
  };
}

/** The environment variable a preset provider reads its key from. */
export function apiKeyEnv(name) {
  const preset = API_CATALOG[name];
  return keyEnvVar(name, preset?.type ?? 'openai-compat');
}

/**
 * Ask OpenRouter what its models will actually write.
 *
 * The **output** cap is a separate number from the context window and nowhere
 * near it: a model with a 1,050,000-token window emits at most 128,000 in one
 * reply. Neither is guessable, and getting it wrong is silent — a budget
 * smaller than the answer truncates mid-sentence and reports nothing but a
 * `stopReason` nobody used to read.
 *
 * Queried rather than only written down, for the reason [D67] gives about
 * prices: a cap has a shelf life. A vendor that raises one should reach a
 * running AIDA without an edit here. The measured values stay in the entries
 * as the answer when this cannot run — offline, behind a proxy, or on a
 * vendor having a bad morning — because a stale real number beats the flat
 * 4,096 fallback by a factor of thirty.
 *
 * Unauthenticated: `/api/v1/models` is a public listing and no key is spent on
 * it. Nothing is sent but the request.
 *
 * **Never throws and never blocks startup.** This is a refinement of numbers
 * that already exist, so a failure is a log line and the previous answer, not
 * an agent that will not start.
 */
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const REFRESH_TIMEOUT_MS = 8_000;

export async function refreshApiCatalog({ fetchImpl = fetch, log = null } = {}) {
  const preset = API_CATALOG.openrouter;
  if (!preset?.models?.length) return { updated: [] };

  const stop = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
  let listing;
  try {
    const res = await fetchImpl(OPENROUTER_MODELS_URL, { signal: stop });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    listing = await res.json();
  } catch (err) {
    log?.info?.('catalog_refresh_skipped', { why: err.message });
    return { updated: [], why: err.message };
  }

  const byId = new Map((listing?.data ?? []).map((m) => [m.id, m]));
  const updated = [];
  for (const model of preset.models) {
    const live = byId.get(model.id);
    // `max_completion_tokens` is optional on their side and null for some
    // routes. Absent is not zero: keep what is already known.
    const cap = live?.top_provider?.max_completion_tokens;
    if (!Number.isInteger(cap) || cap <= 0) continue;
    if (cap === model.maxOutputTokens) continue;
    updated.push({ id: model.id, was: model.maxOutputTokens, now: cap });
    model.maxOutputTokens = cap;
  }
  if (updated.length) log?.info?.('catalog_refreshed', { updated });
  return { updated };
}
