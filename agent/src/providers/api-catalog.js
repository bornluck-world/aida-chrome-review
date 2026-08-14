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

export const API_CATALOG = {
  openrouter: {
    label: 'OpenRouter',
    type: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    vendor: 'openrouter',
    // A shortlist, not the catalogue. OpenRouter offers 411 text models; three
    // are chosen here so the picker is a choice rather than a search box, and
    // anything else is still reachable by writing `model` in config.json.
    //
    // Context windows and prices were read from
    // `GET /models?output_modalities=text` on the date below — not from a
    // model card, and not recalled. `pricedAt` is there because a price is a
    // fact with a shelf life, unlike a context window.
    models: [
      {
        id: 'openai/gpt-5.6-luna',
        vendor: 'openai',
        contextTokens: 1_050_000,
        pricePerM: { in: 0.1, out: 0.6 },
        pricedAt: '2026-08-15',
      },
      {
        id: 'openai/gpt-5.6-luna-pro',
        vendor: 'openai',
        contextTokens: 1_050_000,
        pricePerM: { in: 0.1, out: 0.6 },
        pricedAt: '2026-08-15',
      },
      {
        id: 'google/gemini-3.7-flash',
        vendor: 'google',
        contextTokens: 1_048_576,
        pricePerM: { in: 0.375, out: 1.875 },
        pricedAt: '2026-08-15',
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
    // No context window and no price: Agnes publishes neither through its API,
    // and the panel showing nothing is better than the panel showing a guess.
    // Measured here instead: it returns `reasoning_content`, so it thinks
    // before it answers.
    models: [{ id: 'agnes-2.5-flash', vendor: 'agnes-ai', strengths: ['thinks first'] }],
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
