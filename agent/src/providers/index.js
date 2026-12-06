import { createCodexProvider } from './codex.js';
import { createClaudeSubProvider } from './claude.js';
import { createAnthropicProvider } from './anthropic.js';
import { createOpenAICompatProvider } from './openai-compat.js';
import { createLocalProvider } from './local.js';
import { createAntigravityProvider } from './antigravity.js';
import { SUB_IDS, accountEnabled } from '../subs/index.js';
import { accountType, accountNumber, accountHandle, isExtraAccount, extraAccounts } from '../subs/accounts.js';
import { ProviderError } from './base.js';
import { resolveApiEntry } from './api-catalog.js';
import { providerKey, keySource } from './keys.js';
import { listKeys, readKey, isKeyId, keyEnabled, KEY_TYPE, GOOGLE_KEY_TYPE, OPENROUTER_KEY_TYPE, KEY_TYPES, TYPE_OF_VENDOR, vendorOfKey } from './api-keys.js';
import { createOpenRouterKeyProvider } from './openrouter-key.js';
import { aidaHome } from '../config.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAgyProvider } from '../agy/provider.js';

/**
 * The subscriptions, whose provider name *is* their type.
 *
 * A subscription is signed into rather than configured, so its config entry is
 * only ever a model override — and every one written by hand or by the panel's
 * model picker has been `{ "model": ... }` with no `type`. Keyed on `type`
 * alone, those entries build nothing: measured on the committed config, all
 * three read `unknown_type` and the next restart would have lost every
 * subscription at once, silently, with the panel simply not offering them.
 *
 * Nothing else may be named this way. A provider called `openrouter` still has
 * to say it is `openai-compat`, because that name is a label the user chose and
 * carries no meaning; these three are the built-in ids the registry defines.
 */
export const SUB_NAMES = SUB_IDS;

/** A subscription's account past the first (`claude-2`), by its provider name (D344). */
const isSubAccount = (name) => isExtraAccount(name) && SUB_NAMES.has(accountType(name));

const FACTORIES = {
  anthropic: createAnthropicProvider,
  'openai-compat': createOpenAICompatProvider,
  local: createLocalProvider,
  // A subscription signed into on the Subs tab. Built like any other provider
  // so its models share the Chat dropdown; usable only once connected, which it
  // reads live from the subs store ([D178](../../SUMMARIZE.md#d178)).
  antigravity: createAntigravityProvider,
  // The Antigravity CLI: the IDE's adapter under the CLI's header (D345).
  'antigravity-cli': (args) => createAntigravityProvider({ ...args, config: { ...args.config, subType: 'antigravity-cli' } }),
  codex: createCodexProvider,
  claude: createClaudeSubProvider,
  // An OpenAI Platform key from Model → Keys (D379): the Codex adapter, sent
  // to the platform endpoint with the key.
  [KEY_TYPE]: (args) => createCodexProvider({ ...args, config: { ...args.config, platform: true } }),
  // A Google AI Studio key (D380): the Antigravity adapter, sent to the
  // public Gemini API with the key.
  [GOOGLE_KEY_TYPE]: (args) => createAntigravityProvider({ ...args, config: { ...args.config, platform: true } }),
  // An OpenRouter key (D416): chat through the OpenAI-compatible adapter,
  // pictures through OpenRouter's Images API.
  [OPENROUTER_KEY_TYPE]: createOpenRouterKeyProvider,
  // Google's own `agy`, run per turn (D514, docs/agy.md).
  agy: createAgyProvider,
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

  /**
   * Build one provider from config, replacing whatever is recorded for it.
   *
   * Rebuilding *one* rather than the whole registry, and that is the point: a
   * local provider holds a llama context, and constructing a fresh set while
   * one is resident strands the old object — the memory stays allocated and
   * nothing references it any more. So the old instance is disposed first, and
   * only the named entry is touched.
   */
  /**
   * An account past the first has no config entry of its own (D344). It is its
   * type's entry — a model named there applies to every account — plus which
   * account it is, and it exists while its record does.
   */
  function accountEntry(name) {
    if (!isSubAccount(name)) return null;
    const type = accountType(name);
    return { ...(config.providers?.[type] ?? {}), type, account: name };
  }

  /** A key from Model → Keys has no config entry either (D379): it exists while its file does. */
  const keyHome = () => config.home ?? aidaHome();
  function keyEntry(name) {
    const record = isKeyId(name) ? readKey(name, { home: keyHome() }) : null;
    return record ? { type: TYPE_OF_VENDOR[vendorOfKey(record)] } : null;
  }

  function build(name) {
    // `agy` needs no entry in config.json (D514): it is there when it is installed and signed in.
    const entry = config.providers?.[name] ?? accountEntry(name) ?? keyEntry(name) ?? (name === 'agy' ? {} : null);
    if (!entry) {
      broken.set(name, { code: 'unknown_provider', detail: `No provider named "${name}".` });
      return;
    }

    const previous = providers.get(name);
    if (previous && typeof previous.dispose === 'function') {
      Promise.resolve(previous.dispose()).catch(() => {});
    }
    providers.delete(name);
    broken.delete(name);

    const type = entry.type ?? (SUB_NAMES.has(name) ? name : undefined);
    const factory = FACTORIES[type];
    if (!factory) {
      broken.set(name, { code: 'unknown_type', detail: `Unknown provider type "${entry.type}"` });
      return;
    }
    try {
      // Environment first, then `.aida/keys/<name>` — never config.json.
      const apiKey = providerKey(name, type);
      // A known hosted endpoint carries its own base URL and default model, so
      // the config entry only has to name it. An entry that names nothing
      // recognised passes through untouched.
      // A subscription provider reads the store and sends a `User-Agent` that
      // comes out of it, so it needs to know which `.aida` and which stated
      // defaults apply. Its config entry is `config.providers.<name>`, which
      // carries neither — it had been falling through to `aidaHome()` by
      // accident, which is right in production and invisible everywhere else.
      const resolved = type === 'openai-compat'
        ? resolveApiEntry(name, entry)
        : {
            ...entry,
            type,
            ...(SUB_NAMES.has(type) ? { home: config.home, subs: config.subs } : {}),
            // Where `agy` is and how many may run: the agent's own settings.
            ...(type === 'agy' ? { agentConfig: config } : {}),
            ...(KEY_TYPES.has(type) ? { home: keyHome() } : {}),
          };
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

  /**
   * Pick up a key that appeared after startup.
   *
   * A provider with no key is recorded broken at construction, and stayed that
   * way until something rebuilt it. The panel's key dialog does rebuild it, so
   * that path always worked — but the key files are now created empty at
   * startup precisely so they can be *edited*, and an editor is not going to
   * call the route. Without this, the obvious way to add a key is the one that
   * needs a restart.
   *
   * Only providers already broken for a missing key, and only when a key is now
   * readable, so this is a `readFileSync` on a short list and never a rebuild
   * of anything that is working.
   */
  function revive() {
    for (const [name, why] of [...broken.entries()]) {
      if (why.code !== 'missing_api_key') continue;
      const entry = config.providers?.[name];
      if (!entry || !providerKey(name, entry.type)) continue;
      build(name);
    }
  }

  /** Stop offering a provider, disposing of what it holds. */
  function forget(name) {
    const previous = providers.get(name);
    if (previous && typeof previous.dispose === 'function') {
      Promise.resolve(previous.dispose()).catch(() => {});
    }
    providers.delete(name);
    broken.delete(name);
  }

  /**
   * Agree with `.aida/subs/` about which accounts past the first exist (D495).
   *
   * They are built at startup and on a sign-in from the panel, and nothing
   * else looked again — so a record copied in by hand, from another PC, had
   * its ticks shown on its card and no place in the model picker until the
   * agent restarted. This builds every account with a record that is not
   * built, and forgets every one whose record file is gone.
   *
   * Gone means no file, not a file that will not parse: a record the agent is
   * half-way through writing from another process must not take its account
   * out of the picker. `#m1` is a configured provider and never touched here.
   */
  function adoptAccounts() {
    const added = [];
    const dropped = [];
    for (const type of SUB_NAMES) {
      for (const name of extraAccounts(type, config.home ? { home: config.home } : {})) {
        if (providers.has(name)) continue;
        build(name);
        added.push(name);
      }
    }
    const subsDir = join(config.home ?? aidaHome(), 'subs');
    // A subscription's factory does not throw, so an account is never in `broken`.
    for (const name of [...providers.keys()]) {
      if (!isSubAccount(name) || existsSync(join(subsDir, `${name}.json`))) continue;
      forget(name);
      dropped.push(name);
    }
    return { added, dropped };
  }

  for (const name of Object.keys(config.providers ?? {})) build(name);
  // `agy` once it is signed in (D514): its record is there, or Connect builds it.
  if (!config.providers?.agy && existsSync(join(config.home ?? aidaHome(), 'subs', 'agy.json'))) build('agy');
  // Every signed-in account past the first, as a provider of its type.
  for (const type of SUB_NAMES) {
    for (const name of extraAccounts(type, config.home ? { home: config.home } : {})) build(name);
  }
  // Every key added on Model → Keys, after the configured providers.
  for (const record of listKeys({ home: keyHome() })) {
    if (!config.providers?.[record.id]) build(record.id);
  }

  /**
   * Marks a provider added from Models → API, so the panel can offer to remove
   * it. The host only — enough to tell two endpoints apart on your own screen,
   * and the path, which can name internal services, stays in `.aida/`.
   */
  function endpointOf(name) {
    const entry = config.providers?.[name];
    if (!entry?.endpoint) return {};
    let host = null;
    try { host = new URL(entry.baseUrl).host; } catch { /* a stored URL was validated on the way in */ }
    // The label it is shown by, and how many custom headers it sends — never
    // the headers themselves, which can carry a token (D377).
    return {
      ...(entry.label ? { label: entry.label } : {}),
      endpoint: {
        host,
        model: entry.model,
        maxTokens: entry.maxTokens,
        tools: entry.models?.[0]?.tools !== false,
        headers: Object.keys(entry.headers ?? {}).length,
      },
    };
  }

  const defaultName =
    config.defaultProvider && providers.has(config.defaultProvider)
      ? config.defaultProvider
      // Never `agy` by default: it is built whether or not config names it (D514).
      : ([...providers.keys()].find((n) => n !== 'agy') ?? null);

  return {
    get default() {
      return defaultName ? providers.get(defaultName) : null;
    },
    resolve(name) {
      const key = name ?? defaultName;
      if (!key) throw new ProviderError('no_provider_configured', 'No provider is configured.');
      if (broken.has(key)) revive();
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
    /**
     * Rebuild one provider — after its key changes, and nothing else.
     *
     * Without this, saving a key would appear to work and the provider would
     * stay `missing_api_key` until the agent restarted, because the failure is
     * recorded at construction.
     */
    reload(name) {
      build(name);
      return providers.has(name);
    },
    /**
     * Stop offering a provider whose config entry is gone — an endpoint that
     * was removed (D251). `build` cannot do this: it records a missing entry as
     * broken, and a removed endpoint listed forever as `unknown_provider` would
     * be a ghost row nobody can clear.
     */
    forget,
    adoptAccounts,
    /** Whether a provider currently has a key, and where it came from. Never the key. */
    keyStatus(name) {
      const entry = config.providers?.[name];
      if (!entry) return null;
      return keySource(name, entry.type);
    },
    /** Safe to send to a client: names, types, models — never key material. */
    list() {
      // The panel polls this, so a key dropped into a file shows up as a
      // working provider on the next refresh rather than at the next restart.
      revive();
      return inAccountOrder([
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
          // A subscription says whether it is signed in. Without it a
          // signed-out one is indistinguishable from a working provider —
          // it still reports a model — and gets offered as a choice that can
          // only answer `not_connected`.
          ...(typeof p.connected === 'boolean' ? { connected: p.connected } : {}),
          // OpenRouter, by its key or an endpoint's address: what Renew renews (D501).
          ...(p.isOpenRouter === true ? { openRouter: true } : {}),
          // The conversation ids its custom headers send (D527): Renew renews these too.
          ...(p.headerKeys?.length ? { headerKeys: p.headerKeys } : {}),
          // Whether a key is set and where it came from. Never the key.
          ...(p.type === 'openai-compat' || p.type === 'anthropic'
            ? { key: keySource(p.name, p.type) }
            : {}),
          ...endpointOf(p.name),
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
          // Which account of its type a subscription is, as the panel shows it
          // (D344): `#m1` for the type itself.
          // And whether it is offered in the pickers (D496): switched off on
          // its card, it stays built — a conversation already on it goes on.
          ...(SUB_NAMES.has(p.type) ? { handle: accountHandle(p.name), enabled: accountEnabled(p.name, config.home ? { home: config.home } : {}) } : {}),
          // A key's name from Model → Keys (D379), as an endpoint's label is.
          // And its Enabled box (D589), as an account's (D496).
          ...(KEY_TYPES.has(p.type) ? { label: p.label, enabled: keyEnabled(readKey(p.name, { home: keyHome() })) } : {}),
        })),
        ...[...broken.entries()].map(([name, why]) => ({
          name,
          ok: false,
          error: why.code,
          detail: why.detail,
          isDefault: false,
          // A broken provider is the one most likely to need a key typed in,
          // so it reports the same status a working one does.
          type: config.providers?.[name]?.type ?? null,
          key: keySource(name, config.providers?.[name]?.type ?? 'openai-compat'),
          ...endpointOf(name),
        })),
      ]);
    },
    get size() {
      return providers.size;
    },
  };
}

export { ProviderError };

/**
 * Each account right after its type (D344): `claude`, `claude-2`, `claude-3`,
 * then whatever came next. An account is built after every configured
 * provider, so in build order it would trail the whole list.
 */
function inAccountOrder(rows) {
  const at = new Map(rows.map((r, i) => [r.name, i]));
  const place = (r, i) => {
    if (!isSubAccount(r.name)) return i;
    const base = at.get(accountType(r.name));
    return base === undefined ? i : base + accountNumber(r.name) / 10;
  };
  return rows.map((r, i) => [place(r, i), r]).sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}
