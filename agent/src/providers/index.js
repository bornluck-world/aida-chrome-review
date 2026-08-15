import { createAnthropicProvider } from './anthropic.js';
import { createOpenAICompatProvider } from './openai-compat.js';
import { createLocalProvider } from './local.js';
import { ProviderError } from './base.js';
import { resolveApiEntry } from './api-catalog.js';
import { providerKey } from './keys.js';

const FACTORIES = {
  anthropic: createAnthropicProvider,
  'openai-compat': createOpenAICompatProvider,
  local: createLocalProvider,
};

/**
 * Build the provider registry from config.
 *
 * A provider that fails to construct (missing key, no baseUrl) is recorded
 * rather than thrown — one misconfigured entry must not stop the agent from
 * starting, and the reason needs to reach the UI.
 */
export function createRegistry(config) {
  const providers = new Map();
  const broken = new Map();

  for (const [name, entry] of Object.entries(config.providers ?? {})) {
    const factory = FACTORIES[entry.type];
    if (!factory) {
      broken.set(name, { code: 'unknown_type', detail: `Unknown provider type "${entry.type}"` });
      continue;
    }
    try {
      // Environment first, then `.aida/keys/<name>` — never config.json.
      const apiKey = providerKey(name, entry.type);
      // A known hosted endpoint carries its own base URL and default model, so
      // the config entry only has to name it. An entry that names nothing
      // recognised passes through untouched.
      const resolved = entry.type === 'openai-compat' ? resolveApiEntry(name, entry) : entry;
      const provider = factory({ name, config: resolved, apiKey });
      // Any provider may describe itself in config — context window, release
      // date, what it is good at. The local adapter fills this from the
      // catalog; an API provider has no such catalog, and guessing on its
      // behalf would put invented numbers in the UI.
      if (!provider.meta && entry.meta) provider.meta = entry.meta;
      providers.set(name, provider);
    } catch (err) {
      broken.set(name, { code: err.code ?? 'invalid_config', detail: err.message });
    }
  }

  const defaultName =
    config.defaultProvider && providers.has(config.defaultProvider)
      ? config.defaultProvider
      : (providers.keys().next().value ?? null);

  return {
    get default() {
      return defaultName ? providers.get(defaultName) : null;
    },
    resolve(name) {
      const key = name ?? defaultName;
      if (!key) throw new ProviderError('no_provider_configured', 'No provider is configured.');
      const provider = providers.get(key);
      if (!provider) {
        const why = broken.get(key);
        throw new ProviderError(
          why?.code ?? 'unknown_provider',
          why?.detail ?? `No provider named "${key}".`,
        );
      }
      return provider;
    },
    /** Every configured provider object, for callers that need more than `list()`. */
    all() {
      return [...providers.values()];
    },
    /** Safe to send to a client: names, types, models — never key material. */
    list() {
      return [
        ...[...providers.values()].map((p) => ({
          name: p.name,
          type: p.type,
          model: p.model,
          ok: true,
          isDefault: p.name === defaultName,
          // The shortlist a hosted provider offers, so the panel can present a
          // choice instead of a fixed name. Absent for anything with one model.
          ...(p.models?.length ? { models: p.models } : {}),
          // Per-model controls the panel draws: reasoning effort, thinking.
          ...(p.options ? { options: p.options } : {}),
          // What the model is and what it claims to be for: context window,
          // publication date, strength tags. Populated from the catalog for a
          // known local model, and from `meta` on the config entry for
          // anything else — this is never invented for a provider that did not
          // state it.
          ...(p.meta ? { meta: p.meta } : {}),
          // A local provider is configured long before it is usable — the
          // weights are a separate, large, downloadable thing. The file it
          // wants travels with it so the route can report whether it is there.
          ...(p.type === 'local'
            ? { modelFile: p.modelFile, expectedBytes: p.expectedBytes }
            : {}),
        })),
        ...[...broken.entries()].map(([name, why]) => ({
          name,
          ok: false,
          error: why.code,
          detail: why.detail,
          isDefault: false,
        })),
      ];
    },
    get size() {
      return providers.size;
    },
  };
}

export { ProviderError };
