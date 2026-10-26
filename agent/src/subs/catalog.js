import { log } from '../logger.js';
import { subLimits, subCatalog, setSubCatalog } from './store.js';

/**
 * A subscription's model list, as the backend states it now (D314).
 *
 * The backend decides which models there are. Each listed model's context, its
 * output ceiling and — for Codex — its Fast tier come from what it says, so a
 * new model appears and a retired one goes. One thing it does not decide: a
 * model somebody added to the file by hand, which the backend has never
 * listed, stays. `catalog` in the file is what tells the two apart — a model
 * that was in the backend's last list and is not in this one was retired; one
 * that was never in it was added by hand. A file with no catalog yet was only
 * ever written from backend answers, so everything in it counts as the
 * backend's.
 *
 * A newly listed model is not ticked: it shows in the subscription's list, and
 * the person decides whether it goes in the Chat picker.
 */
export function mergeCatalog(saved, previous, fetched) {
  const listed = new Set(fetched.models);
  const before = previous ? new Set(previous) : null;
  const savedLimits = saved && typeof saved === 'object' ? saved : {};
  // By hand: in the file, not in this answer, and never in a previous one.
  const handAdded = before
    ? Object.keys(savedLimits).filter((m) => !listed.has(m) && !before.has(m))
    : [];
  const limits = { ...fetched.limits };
  for (const m of handAdded) limits[m] = savedLimits[m];
  const known = before ?? new Set(Object.keys(savedLimits));
  return {
    models: [...fetched.models, ...handAdded],
    limits,
    // What changed, for the card to say so: models the backend lists that this
    // file has never had, and models it had from the backend that are gone.
    // A first answer has nothing to be new against.
    added: known.size ? fetched.models.filter((m) => !known.has(m)) : [],
    retired: [...known].filter((m) => !listed.has(m) && !handAdded.includes(m)),
  };
}

/**
 * Ask the backend for the list, merge it into the file, and say what it is.
 *
 * When the backend cannot be reached, the adapter answers with its hand-kept
 * list marked `fallback`. That list is not saved (D307), and is not shown
 * either while the file has a better one: the list last merged from the
 * backend, which is what this answers with instead. The hand-kept list is only
 * for a subscription that has never had an answer.
 */
export async function loadCatalog(ctx, id, sub, token) {
  const home = ctx.config.home;
  // `id` is the account (D344): its record names the account the list is for.
  const fetched = await sub.api.fetchModels(token, { config: ctx.config, home, account: id });
  const valid = fetched && Array.isArray(fetched.models) && fetched.models.length > 0 && fetched.limits;
  if (!valid || fetched.fallback) {
    // A 401 rides along, so the route can refresh the token and ask again.
    const unauthorized = fetched?.unauthorized ? { unauthorized: true } : {};
    const saved = subLimits(id, null, { home });
    if (saved && Object.keys(saved).length) {
      log.warn('sub_catalog_unreachable', { id, using: 'saved' });
      return { models: Object.keys(saved), limits: saved, fallback: true, source: 'saved', added: [], retired: [], ...unauthorized };
    }
    return { ...(fetched ?? { models: [], limits: {} }), fallback: true, source: 'builtin', added: [], retired: [], ...unauthorized };
  }
  const merged = mergeCatalog(subLimits(id, null, { home }), subCatalog(id, { home })?.models ?? null, fetched);
  setSubCatalog(id, { catalog: fetched.models, limits: merged.limits }, { home });
  if (merged.added.length || merged.retired.length) {
    log.info('sub_catalog_changed', { id, added: merged.added, retired: merged.retired });
  }
  return { ...merged, source: 'backend' };
}
