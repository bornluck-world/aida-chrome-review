import { log } from '../logger.js';
import { subStatus, subSelection, subLimits, setSubLimits } from './store.js';

/**
 * Keep a subscription's saved model list in step with the backend (D307).
 *
 * The limits saved beside a subscription — each model's context, its output
 * ceiling and, for Codex, whether it has the faster tier — were only written
 * when the Subs tab loaded the models or at sign-in. A model ticked in the
 * selection with no entry there (the backend added it later, or an older
 * client saved a shorter list) was offered with no Fast switch and a guessed
 * context, for as long as nobody opened the Subs tab.
 *
 * So when a ticked model has no entry, the list is fetched again and saved.
 * Asked at startup and whenever the panel reads the providers, at most once
 * per `everyMs` per subscription, one fetch at a time. A fallback list — the
 * hand-kept one a fetch returns when the backend could not be reached — is
 * never saved: it has no speed tiers, and saving it would take Fast away
 * from every model.
 */
export const REFRESH_EVERY_MS = 10 * 60_000;

export function createLimitsRefresher(ctx, { everyMs = REFRESH_EVERY_MS, now = Date.now } = {}) {
  const lastTried = new Map();
  const running = new Map();
  const home = () => ctx.config.home;

  /** The ticked models with no saved entry. */
  function missing(id) {
    const opts = { home: home() };
    const selected = subSelection(id, opts);
    if (!Array.isArray(selected) || !selected.length) return [];
    const limits = subLimits(id, null, opts) ?? {};
    return selected.filter((model) => !limits[model] || typeof limits[model] !== 'object');
  }

  async function refresh(id) {
    const sub = ctx.subs?.get(id);
    if (!sub?.built || typeof sub.api?.fetchModels !== 'function') return null;
    const token = await sub.auth.accessToken({ config: ctx.config, home: home() });
    const available = await sub.api.fetchModels(token, { config: ctx.config, home: home() });
    if (!available || available.fallback || !available.limits || !Array.isArray(available.models) || !available.models.length) {
      log.warn('sub_limits_refresh_skipped', { id, reason: available?.fallback ? 'backend_unreachable' : 'empty' });
      return null;
    }
    setSubLimits(id, available.limits, { home: home() });
    log.info('sub_limits_refreshed', { id, models: available.models.length });
    return available.limits;
  }

  /**
   * Refresh every connected subscription with a ticked model missing, unless
   * it was tried within `everyMs`. Never throws, never waits: the caller is a
   * route answering the panel, or startup.
   */
  function check() {
    for (const { id, built, connected } of ctx.subs?.list?.() ?? []) {
      if (!built || !connected || running.has(id)) continue;
      if (now() - (lastTried.get(id) ?? -Infinity) < everyMs) continue;
      let gaps;
      try {
        if (!subStatus(id, { home: home() }).connected) continue;
        gaps = missing(id);
      } catch {
        continue;
      }
      if (!gaps.length) continue;
      lastTried.set(id, now());
      log.info('sub_limits_stale', { id, missing: gaps });
      const job = refresh(id)
        .catch((err) => log.warn('sub_limits_refresh_failed', { id, code: err?.code ?? null, message: err?.message }))
        .finally(() => running.delete(id));
      running.set(id, job);
    }
    return Promise.all(running.values());
  }

  return { check, refresh, missing };
}
