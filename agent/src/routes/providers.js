import { Router } from 'express';
import { downloadModel, modelStatus, deleteModel } from '../providers/model-store.js';
import { saveProviderKey, deleteProviderKey, providerKey } from '../providers/keys.js';
import { resolveApiEntry } from '../providers/api-catalog.js';
import { createOpenAICompatProvider } from '../providers/openai-compat.js';
import { createAnthropicProvider } from '../providers/anthropic.js';

/** Only the keyed types can be probed with a candidate key. */
const FACTORIES_FOR_TEST = {
  'openai-compat': createOpenAICompatProvider,
  anthropic: createAnthropicProvider,
};
import { persistProviderDevice, persistProviderModel, persistProviderFields, aidaHome } from '../config.js';
import {
  validateEndpoint, saveEndpoint, removeEndpoint, endpointProvider, readEndpoint, shownNames,
  MIN_MAX_TOKENS, DEFAULT_MAX_TOKENS,
} from '../providers/endpoints.js';
import { selectedModels, setSelectedModels } from '../providers/selection.js';
import { listKeys } from '../providers/api-keys.js';
import { SUB_NAMES } from '../providers/index.js';
import { accountHandle } from '../subs/accounts.js';
import { log } from '../logger.js';

/**
 * The download in flight, if any, agent-wide.
 *
 * Module state rather than a per-request stream, and that is the design rather
 * than a shortcut. The file is ~182MB: tying it to the request that started it
 * means closing the side panel cancels it, which is exactly when someone would
 * wander off. This way the transfer belongs to the agent, the panel polls
 * `/providers` to watch it, and closing the panel costs nothing.
 *
 * One at a time, because two writers would race the same `.part` file.
 */
let active = null; // { name, received, total, startedAt }
let lastFailure = null; // { name, code, message } — cleared when a new one starts

/** The ids keys on Model → Keys hold, which an endpoint may not take (D381). */
const keyIds = (ctx) => listKeys({ home: ctx.config.home ?? aidaHome() }).map((r) => r.id);

/** The model ids a provider offers: its shortlist, else the one model it serves. */
function offeredOf(provider) {
  return provider?.models?.length
    ? provider.models.map((m) => m.id ?? m)
    : (provider?.model ? [provider.model] : []);
}

/**
 * Saved ticks a provider no longer offers (D636), as `{ kept, dropped }`.
 *
 * A shortlist changes (D608 replaced OpenRouter's), and a tick for a model it
 * dropped stayed in `.aida/models.json`, unseen: no row showed it, and every
 * save sent it back and was refused whole. What it no longer offers is not a
 * choice anyone can make, so it is left out. A provider that cannot be built
 * now offers nothing anyone can see, and its ticks are kept as they are.
 */
export function liveTicks(provider, ticks) {
  const offered = offeredOf(provider);
  if (!provider || !offered.length) return { kept: ticks, dropped: [] };
  return { kept: ticks.filter((m) => offered.includes(m)), dropped: ticks.filter((m) => !offered.includes(m)) };
}

export function providerRoutes(ctx) {
  const router = Router();

  /**
   * Names, types, models, and why a broken one is broken. Never key material.
   *
   * A local provider also reports its weights. "Configured" and "usable" are
   * different states for it in a way they are not for an API provider, and
   * collapsing them would show a model as ready that cannot answer a thing.
   */
  router.get('/providers', async (req, res) => {
    const home = ctx.config.home;
    // Not awaited: a subscription whose saved list lacks a ticked model is
    // fetched again in the background, and the next read shows it (D307).
    ctx.subLimits?.check();
    /**
     * Which of this provider's models are offered in Chat.
     *
     * Not reported for a subscription: it keeps its tick list beside its
     * credential in `.aida/subs/`, and its provider already filters on it — a
     * second `selected` here would be a second answer to one question.
     */
    const ticks = (entry) => {
      if (SUB_NAMES.has(entry.type)) return {};
      // Only what it still offers (D636): a tick for a model its list dropped
      // would go back with every save and have it refused.
      let provider = null;
      try { provider = ctx.providers.resolve(entry.name); } catch { /* broken: kept as saved */ }
      return { selected: liveTicks(provider, selectedModels(entry.name, home ? { home } : {})).kept };
    };
    const providers = await Promise.all(
      ctx.providers.list().map(async (entry) => {
        if (entry.type !== 'local') return { ...entry, ...ticks(entry) };
        const status = await modelStatus(entry.modelFile, entry.expectedBytes);
        const downloading = active?.name === entry.name ? active : null;
        const provider = ctx.providers.resolve(entry.name);
        return {
          ...entry,
          ...ticks(entry),
          // Whether the weights are loaded right now, and on what. The panel
          // shows a reload in progress from `state`, which is why this is not
          // folded into `weights` — one is about the file, the other about the
          // process holding it.
          state: provider.state ?? null,
          device: provider.device ?? null,
          contextSize: provider.contextSize ?? null,
          lastError: provider.lastError ?? null,
          weights: {
            present: status.present,
            complete: status.complete,
            bytes: status.bytes,
            expectedBytes: entry.expectedBytes ?? null,
            downloading: Boolean(downloading),
            received: downloading?.received ?? 0,
            total: downloading?.total ?? entry.expectedBytes ?? 0,
            error: lastFailure?.name === entry.name ? lastFailure : null,
          },
        };
      }),
    );
    res.json({ providers });
  });

  /* ---------- endpoints added from Models → API (D251) ---------- */

  const homeOpts = () => (ctx.config.home ? { home: ctx.config.home } : {});
  const isEndpoint = (name) => Boolean(ctx.config.providers?.[name]?.endpoint);

  /**
   * Send one short message to an endpoint that is not saved yet, and say what
   * came back.
   *
   * A real completion through the adapter's own `stream`, not the provider
   * test's one-token ping: the endpoints this is for reason before they answer,
   * so a one-token request proves the URL and the key and nothing about whether
   * a reply ever arrives. This proves the whole path Chat will use, and shows
   * the reply.
   *
   * Throwaway: nothing is written, and the key is used for this one request.
   *
   * With no key but the name of an added endpoint, its stored key is used
   * (D253): the edit form has no key field — the key is changed from its own
   * dialog — and editing the URL or the model still deserves a Test.
   */
  /**
   * Look in `.aida/subs/` again for accounts past the first (D495): one whose
   * record was copied in is offered, one whose record was deleted is not. The
   * Live mark's press asks this before it reads `/providers`, so a copied
   * account's models are in the picker without a restart. Ids and handles
   * only — nothing from the records.
   */
  router.post('/providers/rescan', (req, res) => {
    const { added, dropped } = ctx.providers.adoptAccounts();
    // A record that comes back later is read afresh, not through a token
    // cached for the one that left.
    for (const id of dropped) ctx.subs?.get?.(id)?.auth?.forgetAccess?.({ home: ctx.config.home, account: id });
    if (added.length || dropped.length) log.info('accounts_rescanned', { added, dropped });
    const named = (ids) => ids.map((id) => ({ id, handle: accountHandle(id) }));
    res.json({ added: named(added), dropped: named(dropped) });
  });

  router.post('/endpoints/test', async (req, res) => {
    const typed = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const stored = !typed && isEndpoint(req.body?.name) ? providerKey(req.body.name, 'openai-compat') : null;
    const key = typed || stored || '';
    if (!key) return res.status(400).json({ ok: false, error: 'invalid_key', detail: 'Enter the API key.' });
    let record;
    try {
      // Validated as an add would be, minus the name — a test needs none.
      ({ record } = validateEndpoint({ ...req.body, name: 'endpoint-test' }));
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.code ?? 'invalid_request', detail: err.message });
    }

    const provider = createOpenAICompatProvider({ name: 'endpoint-test', config: endpointProvider(record), apiKey: key });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 90_000);
    const started = Date.now();
    let reply = '';
    let reasoning = '';
    let stopReason = null;
    let failure = null;
    try {
      for await (const event of provider.stream({
        messages: [{ role: 'user', content: 'Reply with one short sentence confirming you received this.' }],
        // Enough for a reasoning model to finish thinking and still answer,
        // and never more than the endpoint was told it may write.
        maxTokens: Math.min(record.maxTokens, 1024),
        signal: abort.signal,
      })) {
        if (event.type === 'text') reply += event.text;
        else if (event.type === 'thinking') reasoning += event.text ?? '';
        else if (event.type === 'done') stopReason = event.stopReason ?? null;
        else if (event.type === 'error') failure = event;
      }
    } catch (err) {
      failure = { code: err.code ?? (abort.signal.aborted ? 'timeout' : 'test_failed'), message: err.message };
    } finally {
      clearTimeout(timer);
    }
    const ms = Date.now() - started;
    // The outcome only — never the key, never the URL.
    log.info('endpoint_tested', { ok: !failure, ms, stopReason, replied: reply.length > 0 });
    if (failure) {
      return res.status(502).json({
        ok: false,
        error: failure.code ?? 'test_failed',
        detail: abort.signal.aborted ? 'No answer within 90 seconds.' : (failure.message ?? 'The endpoint refused the request.'),
        ms,
      });
    }
    res.json({
      ok: true,
      ms,
      model: record.model,
      reply: reply.trim().slice(0, 400),
      reasoned: reasoning.length > 0,
      stopReason,
      // A reasoning model cut off mid-thought answers 200 and says nothing.
      // Worth telling apart from "it works", because the fix is a number.
      truncated: !reply.trim() && (stopReason === 'max_tokens' || stopReason === 'length'),
    });
  });

  /** Add an endpoint: store it, store its key, and offer its model in Chat. */
  router.post('/endpoints', (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'invalid_key', detail: 'Enter the API key.' });
    let name;
    let record;
    try {
      // The id is made from the label here, never by the panel, so two
      // devices adding at once cannot be handed the same one (D377).
      ({ name, record } = validateEndpoint(req.body, {
        taken: new Set([...Object.keys(ctx.config.providers ?? {}), ...SUB_NAMES, ...keyIds(ctx)]),
        shown: shownNames(ctx.config.home),
      }));
    } catch (err) {
      return res.status(400).json({ error: err.code ?? 'invalid_request', detail: err.message });
    }

    const home = ctx.config.home;
    saveEndpoint(home, name, record);
    // Where every other key route saves one, because it is where the registry
    // reads one: `aidaHome()`, not `ctx.config.home`. The two are the same
    // directory in production; a test that separates them learns it here.
    saveProviderKey(name, key);
    ctx.config.providers[name] = endpointProvider(record);
    const usable = ctx.providers.reload(name);
    // Ticked at once. The catalogue's rule — nothing offered until ticked —
    // exists because a catalogue lists models nobody has a key for. This one
    // was added a moment ago, with its key, for this model.
    setSelectedModels(name, [record.model], homeOpts());
    // How many headers, never which: a value can be a token.
    log.info('endpoint_added', { name, usable, headerCount: Object.keys(record.headers ?? {}).length });
    res.json({ name, usable, model: record.model, ...ctx.providers.keyStatus(name) });
  });

  /**
   * Change an endpoint's name, URL, model, limits, tool calls or custom
   * headers (D253, D377).
   *
   * Never its key — that has its own dialog, the same one every keyed provider
   * uses — and never its id, which is also its key file's name, its ticks' key
   * and what every conversation, agent row and task bound to it holds. The
   * name shown is the label, which is free to change. A key sent here is
   * ignored rather than saved. A client from before D377 sends no label or
   * headers, and keeps the stored ones.
   */
  router.put('/endpoints/:name', (req, res) => {
    const { name } = req.params;
    if (!isEndpoint(name)) {
      return res.status(404).json({ error: 'not_an_endpoint', detail: `"${name}" was not added from Models → API.` });
    }
    let record;
    try {
      const taken = new Set([...Object.keys(ctx.config.providers ?? {}), ...SUB_NAMES, ...keyIds(ctx)]);
      taken.delete(name);
      const stored = readEndpoint(ctx.config.home, name);
      ({ record } = validateEndpoint(
        { label: stored?.label ?? null, headers: stored?.headers ?? null, ...req.body, name },
        { taken, shown: shownNames(ctx.config.home, name) },
      ));
    } catch (err) {
      return res.status(400).json({ error: err.code ?? 'invalid_request', detail: err.message });
    }

    const before = ctx.config.providers[name].model;
    saveEndpoint(ctx.config.home, name, record);
    ctx.config.providers[name] = endpointProvider(record);
    const usable = ctx.providers.reload(name);
    // A tick names a model id. Renaming the model moves the tick with it, so
    // the endpoint does not vanish from Chat for having been corrected.
    if (record.model !== before) {
      const ticked = selectedModels(name, homeOpts());
      if (ticked.includes(before)) {
        setSelectedModels(name, ticked.map((id) => (id === before ? record.model : id)), homeOpts());
      }
    }
    log.info('endpoint_updated', {
      name, usable, modelChanged: record.model !== before, headerCount: Object.keys(record.headers ?? {}).length,
    });
    res.json({ name, usable, model: record.model, ...ctx.providers.keyStatus(name) });
  });

  /** Remove an endpoint, its key and its tick. Only an endpoint — never a configured provider. */
  router.delete('/endpoints/:name', (req, res) => {
    const { name } = req.params;
    if (!isEndpoint(name)) {
      return res.status(404).json({ error: 'not_an_endpoint', detail: `"${name}" was not added from Models → API.` });
    }
    removeEndpoint(ctx.config.home, name);
    deleteProviderKey(name);
    setSelectedModels(name, [], homeOpts());
    delete ctx.config.providers[name];
    ctx.providers.forget(name);
    log.info('endpoint_removed', { name });
    res.json({ name, removed: true });
  });

  /** What the add form needs to know without hard-coding it twice. */
  router.get('/endpoints/limits', (req, res) => {
    res.json({ minMaxTokens: MIN_MAX_TOKENS, defaultMaxTokens: DEFAULT_MAX_TOKENS });
  });

  /**
   * One endpoint, whole, for the edit form (D253) — after `limits`, which this
   * would otherwise swallow as a name.
   *
   * The full URL comes back here and nowhere else: `/providers` shows the host
   * only. This route is behind the same token as the one that stored it, and
   * the form cannot edit a URL it is not shown. The key never comes back.
   */
  router.get('/endpoints/:name', (req, res) => {
    const found = isEndpoint(req.params.name) ? readEndpoint(ctx.config.home, req.params.name) : null;
    if (!found) {
      return res.status(404).json({ error: 'not_an_endpoint', detail: `"${req.params.name}" was not added from Models → API.` });
    }
    res.json(found);
  });

  router.post('/providers/:name/test', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ ok: false, error: err.code, detail: err.message });
    }
    const result = await provider.test();
    res.status(result.ok ? 200 : 502).json({ name: provider.name, model: provider.model, ...result });
  });

  /**
   * Bring a model into memory, or let it go.
   *
   * Two verbs rather than one Reload, because they are the two states worth
   * being in. Nothing unloads on idle: a model stays resident until another is
   * used or this says otherwise, so chatting once with the 1B model held ~1.7GB
   * for the life of the agent with no way to ask for it back.
   *
   * `load` returns as soon as it has *started* — loading takes seconds, and the
   * panel would rather render `loading` than sit on a pending request. It polls
   * `GET /providers` for the state, the same shape the download already uses.
   * `unload` is fast enough to await.
   */
  router.post('/providers/:name/load', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (typeof provider.load !== 'function') {
      return res.status(400).json({ error: 'not_loadable', detail: `${provider.name} holds nothing to load.` });
    }

    provider.load().catch((err) => {
      log.warn('provider_load_failed', { provider: provider.name, message: err?.message });
    });
    res.status(202).json({ started: true, name: provider.name });
  });

  router.post('/providers/:name/unload', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (typeof provider.dispose !== 'function') {
      return res.status(400).json({ error: 'not_loadable', detail: `${provider.name} holds nothing to unload.` });
    }

    await provider.dispose().catch((err) => {
      log.warn('provider_unload_failed', { provider: provider.name, message: err?.message });
    });
    log.info('provider_unloaded', { provider: provider.name });
    res.json({ name: provider.name, state: provider.state ?? 'idle' });
  });

  /** Load this model on the GPU or the CPU, and remember which. */
  router.post('/providers/:name/device', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (typeof provider.setDevice !== 'function') {
      return res.status(400).json({ error: 'not_a_local_provider', detail: `${provider.name} has no device to choose.` });
    }

    const device = req.body?.device;
    try {
      const result = await provider.setDevice(device);
      // Persisted so it survives a restart. Best effort: a read-only config
      // should not turn a working switch into an error, but the caller is told.
      let persisted = true;
      try {
        persistProviderDevice({
          provider: provider.name,
          device: result.device,
          catalog: provider.meta?.catalog,
          configFile: ctx.config.configFile,
        });
      } catch (err) {
        persisted = false;
        log.warn('provider_device_not_persisted', { provider: provider.name, message: err?.message });
      }
      // Reload in the background so the next turn does not pay for it.
      if (result.changed) {
        provider.reload().catch((err) => {
          log.warn('provider_reload_failed', { provider: provider.name, message: err?.message });
        });
      }
      res.json({ ...result, persisted });
    } catch (err) {
      res.status(400).json({ error: err.code ?? 'invalid_device', detail: err.message });
    }
  });

  /**
   * Choose which model a hosted provider talks to — effective immediately.
   *
   * No restart and no reload: unlike a local model, there is nothing resident
   * to evict. The same endpoint serves every model it offers, so the switch is
   * one field on the next request body. The adapter validates the name against
   * the shortlist it published, so a model the panel had no business asking
   * for is refused there rather than trusted here.
   */
  /**
   * Tick which of a provider's models appear in the Chat picker.
   *
   * The same gesture a subscription has had since it had a tick list, for the
   * same reason: one API provider's catalog can list a dozen models and the
   * dropdown was every one of them. **Nothing is ticked until something is** —
   * there is no seeding here, unlike a subscription, because a catalog lists
   * what could be configured rather than what this machine has a key for.
   *
   * Validated against what the provider actually offers, so a tick cannot
   * name a model no request could be sent to. A provider that serves one model
   * offers exactly that one.
   */
  router.put('/providers/:name/models', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (SUB_NAMES.has(provider.type)) {
      return res.status(400).json({
        error: 'use_subs_route',
        detail: `${provider.name} is a subscription — tick its models at PUT /subs/${provider.name}/models.`,
      });
    }
    const { models } = req.body ?? {};
    if (!Array.isArray(models) || models.some((m) => typeof m !== 'string')) {
      return res.status(400).json({ error: 'invalid_request', detail: 'models must be an array of strings' });
    }
    const homeOpt = ctx.config.home ? { home: ctx.config.home } : {};
    const offered = offeredOf(provider);
    // A tick already saved for a model the list has since dropped is left out
    // (D636), not a reason to refuse the rest; a new one it does not offer is.
    const before = new Set(selectedModels(provider.name, homeOpt));
    const unknown = models.filter((m) => !offered.includes(m) && !before.has(m));
    if (unknown.length) {
      return res.status(400).json({
        error: 'unknown_model',
        detail: `${provider.name} does not offer: ${unknown.join(', ')}`,
      });
    }
    const { kept, dropped } = liveTicks(provider, models);
    const saved = setSelectedModels(provider.name, kept, homeOpt);
    if (dropped.length) log.info('provider_ticks_dropped', { name: provider.name, dropped });
    res.json({ name: provider.name, models: saved, ...(dropped.length ? { dropped } : {}) });
  });

  router.post('/providers/:name/model', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (typeof provider.setModel !== 'function') {
      return res.status(400).json({
        error: 'model_not_switchable',
        detail: `${provider.name} serves one model.`,
      });
    }

    let result;
    try {
      result = provider.setModel(req.body?.model);
    } catch (err) {
      return res.status(400).json({ error: err.code ?? 'invalid_model', detail: err.message });
    }

    // Persisted so it survives a restart. Best effort, as with the device
    // switch: a read-only config must not turn a working switch into an
    // error, but the caller is told which of the two happened.
    let persisted = true;
    try {
      // An endpoint is never written to config.json (D251): the entry would
      // land there without its URL and shadow the stored endpoint on the next
      // start. It serves one model, which its own record already holds.
      if (ctx.config.providers?.[provider.name]?.endpoint) throw Object.assign(new Error('endpoint'), { skip: true });
      persistProviderModel({
        provider: provider.name,
        model: result.model,
        catalog: provider.name,
        configFile: ctx.config.configFile,
      });
    } catch (err) {
      if (!err?.skip) {
        persisted = false;
        log.warn('provider_model_not_persisted', { provider: provider.name, message: err?.message });
      }
    }
    log.info('provider_model_chosen', { provider: provider.name, model: result.model, persisted });
    res.json({ ...result, persisted });
  });

  /**
   * Set, test or remove a provider's API key.
   *
   * The key travels panel -> worker -> here -> `.aida/keys/<name>`, and is
   * never written to `config.json`, never returned by any GET, and never
   * logged. The panel holds it in a field for the life of the dialog and does
   * not persist it.
   *
   * Every one of these reloads *that provider only*. Without it, saving a key
   * would appear to work and the provider would stay `missing_api_key` until
   * the agent restarted, because the failure is recorded at construction.
   */
  router.post('/providers/:name/key/test', async (req, res) => {
    const name = req.params.name;
    const entry = ctx.config.providers?.[name];
    if (!entry) return res.status(404).json({ error: 'unknown_provider', detail: `No provider named "${name}".` });

    const key = req.body?.key;
    if (typeof key !== 'string' || !key.trim()) {
      return res.status(400).json({ error: 'invalid_key', detail: 'key must be a non-empty string' });
    }

    // A throwaway provider, so a key that does not work is never saved and
    // never disturbs the one already in use.
    try {
      const resolved = entry.type === 'openai-compat' ? resolveApiEntry(name, entry) : entry;
      const probe = FACTORIES_FOR_TEST[entry.type]?.({ name, config: resolved, apiKey: key.trim() });
      if (!probe) return res.status(400).json({ error: 'not_testable', detail: `${name} cannot be tested.` });
      const result = await probe.test();
      log.info('provider_key_tested', { provider: name, ok: result.ok });
      // `error` rather than `code`, matching every other route here: the
      // extension client reads `error` when it turns a non-2xx into a thrown
      // AgentError, so a `code`-only body arrived at the panel as a bare
      // http_502 and the reason was lost.
      res.status(result.ok ? 200 : 502).json(
        result.ok ? result : { ok: false, error: result.code ?? 'test_failed', detail: result.detail },
      );
    } catch (err) {
      res.status(400).json({ ok: false, error: err.code ?? 'test_failed', detail: err.message });
    }
  });

  router.put('/providers/:name/key', (req, res) => {
    const name = req.params.name;
    if (!ctx.config.providers?.[name]) {
      return res.status(404).json({ error: 'unknown_provider', detail: `No provider named "${name}".` });
    }
    const key = req.body?.key;
    if (typeof key !== 'string' || !key.trim()) {
      return res.status(400).json({ error: 'invalid_key', detail: 'key must be a non-empty string' });
    }

    saveProviderKey(name, key);
    const ok = ctx.providers.reload(name);
    // No key material in the log line, now or ever.
    log.info('provider_key_saved', { provider: name, usable: ok });
    res.json({ name, usable: ok, ...ctx.providers.keyStatus(name) });
  });

  router.delete('/providers/:name/key', (req, res) => {
    const name = req.params.name;
    if (!ctx.config.providers?.[name]) {
      return res.status(404).json({ error: 'unknown_provider', detail: `No provider named "${name}".` });
    }
    const removed = deleteProviderKey(name);
    const ok = ctx.providers.reload(name);
    log.info('provider_key_removed', { provider: name, removed, usable: ok });
    res.json({ name, removed, usable: ok, ...ctx.providers.keyStatus(name) });
  });

  /**
   * Delete a local model's weights.
   *
   * Refused while the model is resident, and that refusal lives here rather
   * than only on the button: a disabled control is a suggestion, and unlinking
   * a file that llama.cpp has mapped is not something to leave to the panel
   * being correct. Refused mid-download for the same reason — the transfer
   * would keep writing a `.part` file for a model the user just removed.
   */
  router.delete('/providers/:name/weights', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (provider.type !== 'local' || !provider.modelFile) {
      return res.status(400).json({
        error: 'not_a_local_provider',
        detail: `${provider.name} has no weights on disk.`,
      });
    }
    if (provider.state === 'ready' || provider.state === 'loading') {
      return res.status(409).json({
        error: 'model_loaded',
        detail: `${provider.name} is in memory. Unload it first.`,
      });
    }
    if (active?.name === provider.name) {
      return res.status(409).json({
        error: 'download_in_progress',
        detail: `${provider.name} is downloading.`,
      });
    }

    try {
      const { freed } = await deleteModel(provider.modelFile);
      log.info('model_deleted', { provider: provider.name, freed });
      res.json({ name: provider.name, freed });
    } catch (err) {
      log.warn('model_delete_failed', { provider: provider.name, message: err?.message });
      res.status(500).json({ error: 'delete_failed', detail: err.message });
    }
  });

  /**
   * Per-model options: reasoning effort, and whether thinking is on.
   *
   * Both are vendor-shaped and model-specific, so both are validated against
   * what the selected model publishes rather than against a house list. They
   * take effect on the next message — nothing is resident to reload — and are
   * persisted so they survive a restart.
   */
  router.post('/providers/:name/options', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }

    const available = provider.options;
    if (!available) {
      return res.status(400).json({ error: 'no_options', detail: `${provider.name} has no options to set.` });
    }

    const fields = {};
    if (req.body?.effort !== undefined) {
      const { effort } = req.body;
      // Which model this is for. Defaults to the one in use, so an older
      // caller that sends only `effort` still means what it used to.
      const target = req.body.model ?? provider.model;
      const offered = available.byModel?.[target]?.efforts ?? available.efforts;
      if (!offered?.includes(effort)) {
        return res.status(400).json({
          error: 'effort_not_offered',
          detail: `${target} offers ${offered?.join(', ') || 'no effort levels'}.`,
        });
      }
      fields.effort = effort;
      fields.model = target;
    }
    if (req.body?.enableThinking !== undefined) {
      if (!available.thinkingToggle) {
        return res.status(400).json({
          error: 'thinking_not_toggleable',
          detail: `${provider.model} has no thinking switch.`,
        });
      }
      fields.enableThinking = Boolean(req.body.enableThinking);
    }
    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'nothing_to_set', detail: 'send effort or enableThinking' });
    }

    // Effective now, not at the next start: the adapter holds these in the
    // config object it closed over.
    provider.setOptions(fields);

    let persisted = true;
    try {
      // Never for an endpoint — see the model route above (D251).
      if (ctx.config.providers?.[provider.name]?.endpoint) throw Object.assign(new Error('endpoint'), { skip: true });
      // Persist the whole per-model map rather than the single field, or a
      // second model's effort would overwrite the first on the next save.
      // `chosenEfforts` and not `options.byModel`: the latter resolves every
      // model to a value, so writing it would store the catalogue's defaults
      // as though they had been picked.
      const { model: _target, effort: _effort, ...rest } = fields;
      persistProviderFields({
        provider: provider.name,
        fields: {
          ...rest,
          ...(fields.effort !== undefined ? { efforts: provider.chosenEfforts ?? {} } : {}),
        },
        catalog: provider.name,
        configFile: ctx.config.configFile,
      });
    } catch (err) {
      if (!err?.skip) {
        persisted = false;
        log.warn('provider_options_not_persisted', { provider: provider.name, message: err?.message });
      }
    }
    log.info('provider_options_set', { provider: provider.name, ...fields, persisted });
    res.json({ name: provider.name, ...provider.options, persisted });
  });

  /**
   * Start fetching a local provider's weights.
   *
   * Returns as soon as the transfer has started, not when it finishes — a
   * silent multi-minute POST is indistinguishable from a hung one, and the
   * client would have to hold the connection open to learn anything. Progress
   * is read from `GET /providers`.
   */
  router.post('/providers/:name/download', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (provider.type !== 'local') {
      return res.status(400).json({
        error: 'not_a_local_provider',
        detail: `${provider.name} has no weights to download.`,
      });
    }
    if (active) {
      return res.status(409).json({ error: 'download_in_progress', name: active.name });
    }

    const existing = await modelStatus(provider.modelFile, provider.expectedBytes);
    if (existing.complete) {
      return res.json({ started: false, alreadyPresent: true, bytes: existing.bytes });
    }

    active = {
      name: provider.name,
      received: 0,
      total: provider.expectedBytes ?? 0,
      startedAt: Date.now(),
    };
    lastFailure = null;

    // Deliberately not awaited: the response goes out now and the transfer
    // continues in the background. Every failure path clears `active`, or the
    // UI would show a download that is no longer running forever.
    downloadModel({
      file: provider.modelFile,
      url: provider.modelUrl ?? undefined,
      expectedBytes: provider.expectedBytes,
      onProgress: ({ received, total }) => {
        if (!active) return;
        active.received = received;
        if (total) active.total = total;
      },
    })
      .then((result) => {
        log.info('model_downloaded', {
          provider: provider.name,
          bytes: result.bytes,
          seconds: Math.round((Date.now() - active.startedAt) / 1000),
        });
      })
      .catch((err) => {
        log.warn('model_download_failed', { provider: provider.name, message: err?.message });
        lastFailure = {
          name: provider.name,
          code: err?.code ?? 'download_failed',
          message: err?.message ?? String(err),
        };
      })
      .finally(() => {
        active = null;
      });

    res.status(202).json({ started: true, total: provider.expectedBytes ?? null });
  });

  return router;
}
