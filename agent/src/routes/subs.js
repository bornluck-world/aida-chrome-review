import { Router } from 'express';

import { subStatus, deleteSub, subSelection, setSubModels, setSubLimits, subLimits, hasSubSelection, subEffort, setSubEffort, reconnectSub, clearSubSelection, importCliCredentials } from '../subs/store.js';
import { setSubExpanded } from '../panel-state.js';
import { recordSubUserAgents } from '../subs/user-agent.js';
import { log } from '../logger.js';

/**
 * The first time a connection's models are seen, tick the ones it is for.
 *
 * Signing in should make a model appear in the dropdown, not leave it empty
 * until a box is ticked by hand — the checkboxes are for *narrowing* a list
 * that is there, not for building one from nothing. But "not empty" is not the
 * same as "all of them": Antigravity exposes ~28, and a picker that opens with
 * every one of them is a list to search rather than a choice to make. So a
 * connection that has never chosen defaults to its descriptor's stated models,
 * and one a person has deliberately emptied stays empty — which is why absence
 * is told apart from `[]`.
 *
 * A descriptor naming nothing, or naming models this account cannot see, falls
 * back to the whole list. That is the old behaviour, kept for the case it is
 * right in: when the named default is gone — renamed, or ungranted — "here is
 * everything" is honest, and an empty dropdown or an arbitrary first row is
 * not. Best effort throughout: a failed fetch does not fail the sign-in.
 */
async function ensureDefaultSelection(ctx, id, sub, token, available = null) {
  const home = ctx.config.home;
  if (hasSubSelection(id, { home })) {
    const existing = subSelection(id, { home });
    if (available && Array.isArray(available.models) && available.models.length > 0) {
      const valid = existing.filter((m) => available.models.includes(m));
      if (valid.length !== existing.length) {
        setSubModels(id, valid.length ? valid : available.models, { home });
        return valid.length ? valid : available.models;
      }
    }
    return existing;
  }
  try {
    const fetched = available ?? await sub.api.fetchModels(token, { config: ctx.config });
    const { models, limits } = fetched;
    // Recorded on the way past, so a connection made before the Subs tab is
    // ever opened still knows what its models can hold — unless it is the
    // hand-kept fallback (D307).
    if (!fetched.fallback) setSubLimits(id, limits, { home });
    // The rung a fresh sign-in runs at, written once so it is a stored choice
    // like the models are rather than a default re-derived on every read.
    if (sub.defaultEffort) setSubEffort(id, sub.defaultEffort, { home, fallback: sub.defaultEffort });
    const wanted = (sub.defaultModels ?? []).filter((m) => models.includes(m));
    return setSubModels(id, wanted.length ? wanted : models, { home });
  } catch (err) {
    log.warn('sub_default_selection_failed', { id, message: err?.message });
    return subSelection(id, { home });
  }
}

/**
 * The subscription surface: sign in, list models, read quota.
 *
 * Split into two mounts for one reason — the OAuth callback carries no bearer
 * token (it is Google's browser redirect), so it lives in the public zone
 * beside `/health` and `/pair`, while everything the panel calls sits behind
 * the origin guard and the token like the rest of the API.
 */

/**
 * The loopback URL a provider redirects to — the agent's own server.
 *
 * A desktop OAuth client is *allowed* to redirect anywhere on loopback, but a
 * given registration need not *accept* anywhere: Anthropic's pins the shape its
 * own client uses, so Claude states one (`REDIRECT` in its auth module) and
 * gets `http://localhost:<port>/callback` where everything else gets
 * `http://127.0.0.1:<port>/subs/<id>/callback`. A stated `config.subs.<id>
 * .redirectUri` wins over both, so a registration that moves can be followed
 * without a release.
 */
function redirectUri(ctx, id = 'antigravity') {
  const stated = ctx.config.subs?.[id]?.redirectUri;
  if (stated) return stated;
  const shape = ctx.subs.get(id)?.auth?.REDIRECT;
  return `http://${shape?.host ?? '127.0.0.1'}:${ctx.config.port}${shape?.path ?? `/subs/${id}/callback`}`;
}

/**
 * The public half: the OAuth callback only.
 *
 * A desktop OAuth client is allowed to redirect to any loopback URL, so the
 * agent catches its own callback rather than standing up a transient listener.
 * The code is exchanged here and the refresh token stored; the browser is left
 * on a small self-closing page, the same courtesy the reference script shows.
 */
export function subsCallbackRoutes(ctx) {
  const router = Router();

  const handle = async (subId, req, res) => {
    const { code, state, error } = req.query;
    // Every value on this page goes through here. `subId` is a path segment off
    // a URL anyone can hand the browser, and it is interpolated into the markup
    // twice — so a link could otherwise choose the script that runs on the
    // agent's own origin, which is the origin holding the pairing token.
    const esc = (v) => String(v).replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
    const done = (title, body, ok) => {
      res.status(ok ? 200 : 400).type('html').send(
        `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>`
        + '<body style="font-family:system-ui;text-align:center;padding-top:60px;color:#222">'
        + `<h1 style="color:${ok ? '#2e7d32' : '#c62828'}">${esc(title)}</h1><p>${esc(body)}</p>`
        + '<script>setTimeout(()=>window.close(),1500)</script></body>',
      );
    };

    if (error) return done('Sign-in cancelled', 'You can close this window.', false);
    if (typeof code !== 'string' || !code) {
      return done('Sign-in failed', 'No authorization code was returned.', false);
    }

    try {
      const sub = ctx.subs.get(subId);
      if (!sub) {
        return done('Sign-in failed', `Unknown subscription "${subId}".`, false);
      }
      const { email } = await sub.auth.exchangeCode({
        // Handed to every subscription, checked by the ones that sent it. It is
        // the provider echoing back what `authUrl` minted, so it is what tells
        // this callback apart from a `GET` any page could have driven at a
        // loopback port.
        code,
        state,
        redirectUri: redirectUri(ctx, subId),
        config: ctx.config,
        home: ctx.config.home,
      });
      /*
       * Whatever was ticked belonged to whoever was signed in before.
       *
       * Cleared here rather than trusted, because the seeding below only runs
       * for a connection that has *never* chosen — so a leftover list is not
       * corrected by it, it is what stops it running. Signing in as a different
       * account then kept the previous account's models in the dropdown, where
       * they do not answer.
       */
      clearSubSelection(subId, { home: ctx.config.home });

      // Default the Chat dropdown to this account's models, so it is populated
      // the moment the panel refreshes rather than empty until a box is ticked.
      // The access token was just cached by the exchange.
      try {
        const token = await sub.auth.accessToken({ config: ctx.config, home: ctx.config.home });
        await ensureDefaultSelection(ctx, subId, sub, token);
      } catch { /* a failed default is not a failed sign-in */ }
      log.info('sub_connected', { id: subId, email: email ? '<set>' : null });
      return done(`Signed in to ${sub?.label || subId}`, 'You can close this window and return to AIDA.', true);
    } catch (err) {
      log.warn('sub_callback_failed', { id: subId, code: err?.code, message: err?.message });
      // A rejected `state` already carries the sentence a person can act on —
      // start again, or "that did not come from you" — and replacing it with
      // "the token exchange did not complete" would describe a request that was
      // never made. Everything else keeps the generic line, which is right for
      // a failure whose detail belongs in the log rather than on a web page.
      const detail = err?.code === 'oauth_state'
        ? err.message
        : 'The token exchange did not complete. Try again from AIDA.';
      return done('Sign-in failed', detail, false);
    }
  };

  router.get('/subs/:id/callback', (req, res) => handle(req.params.id || 'antigravity', req, res));

  // And whatever else a subscription's registration insists on. The path is
  // read from the same place `redirectUri` reads it, so the URL sent to the
  // provider and the route that catches it cannot disagree — which would fail
  // as a 404 in the user's browser, after a consent they already gave.
  const claimed = new Set();
  for (const { id } of ctx.subs.list()) {
    const path = ctx.subs.get(id)?.auth?.REDIRECT?.path;
    if (!path || claimed.has(path)) continue;
    claimed.add(path);
    router.get(path, (req, res) => handle(id, req, res));
  }

  return router;
}

/**
 * The authenticated half: everything the panel calls.
 */
export function subsRoutes(ctx) {
  const router = Router();

  /** Every subscription, whether built, and — for built ones — connected as whom. */
  router.get('/subs', (_req, res) => {
    res.json({ subs: ctx.subs.list(), redirectUri: redirectUri(ctx) });
  });

  /**
   * Begin sign-in: hand the panel the consent URL to open.
   *
   * The agent does not open the browser itself — the panel does, so the URL
   * lands in the user's own default browser rather than in whatever the agent
   * process could reach. Connection is not complete until the callback fires;
   * the panel polls `/subs` until `connected` flips.
   */
  router.post('/subs/:id/login', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    const reconnected = reconnectSub(req.params.id, { home: ctx.config.home });
    if (reconnected) {
      log.info('sub_reconnected', { id: req.params.id });
      return res.json({ connected: true });
    }
    const url = sub.auth.authUrl({ redirectUri: redirectUri(ctx, req.params.id), config: ctx.config });
    res.json({ authUrl: url });
  });

  /**
   * Refetch: copy the tokens from the subscription's CLI credential file
   * (`~/.codex/auth.json`, `~/.claude/.credentials.json`) into its
   * `.aida/subs/<id>.json`, then drop the cached token so the next request
   * uses them. The only time that file is copied from; answers which fields
   * changed, by name, never a value.
   */
  router.post('/subs/:id/refetch', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    const home = ctx.config.home;
    try {
      const result = importCliCredentials(req.params.id, { home });
      sub.auth.forgetAccess?.({ home });
      log.info('sub_refetched', { id: req.params.id, from: result.from, created: result.created, changed: result.changed });
      res.json({ ...result, ...subStatus(req.params.id, { home }) });
    } catch (err) {
      const status = err?.code === 'not_supported' ? 400 : err?.code === 'no_cli_credentials' ? 404 : 500;
      log.warn('sub_refetch_failed', { id: req.params.id, code: err?.code ?? null });
      res.status(status).json({ error: err?.code ?? 'refetch_failed', detail: err?.message ?? 'Refetch failed.' });
    }
  });

  /**
   * Reload: forget the access token held in memory, so the next request reads
   * `.aida/subs/<id>.json` again — a hand edit or a Refetch takes effect now.
   * No call to the provider: the token is refreshed only if the file's one has
   * run out, as on any request.
   */
  router.post('/subs/:id/reload', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    sub.auth.forgetAccess?.({ home: ctx.config.home });
    res.json({ reloaded: true, ...subStatus(req.params.id, { home: ctx.config.home }) });
  });

  /** Sign out: drop the stored refresh token and the cached access token. */
  router.post('/subs/:id/logout', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    sub.auth.forgetAccess?.({ home: ctx.config.home });
    // Before the record goes, and not only as part of it going: the store
    // rebuilds a record from a CLI credential file when it finds one, and a
    // signed-out subscription must not come back wearing the last account's
    // ticks. Harmless when the delete below removes the file outright.
    clearSubSelection(req.params.id, { home: ctx.config.home });
    const had = deleteSub(req.params.id, { home: ctx.config.home });
    log.info('sub_disconnected', { id: req.params.id, had });
    res.json({ connected: false });
  });

  /**
   * The models this subscription exposes, and which of them are ticked to show
   * in the Chat dropdown.
   *
   * Both, because the tab draws a checkbox per available model and the tick
   * state is what a fresh paint has to restore. `selected` is read from the
   * store, so it survives a reopened panel and a restart.
   */
  router.get('/subs/:id/models', async (req, res) => {
    // `?source=saved` is what both Refresh buttons ask for: the list as the
    // subscription's file holds it now, edits included, with no call to the
    // backend — so a hand-edited `limits` or `models` shows up, and is not
    // written over by what the backend says. A file with no list yet has
    // nothing to show, and takes the fetch below like a first open.
    if (req.query.source === 'saved') {
      const sub = ctx.subs.get(req.params.id);
      if (!sub?.built) {
        return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
      }
      const home = ctx.config.home;
      if (!subStatus(req.params.id, { home }).connected) {
        return res.status(409).json({ error: 'not_connected', detail: `Not signed in to ${sub.label}.` });
      }
      const limits = subLimits(req.params.id, null, { home }) ?? {};
      if (Object.keys(limits).length) {
        // A model ticked by hand with no limits entry is still listed, ticked,
        // rather than dropped from the file for being unknown.
        const ticked = subSelection(req.params.id, { home });
        const models = [...Object.keys(limits), ...ticked.filter((m) => !(m in limits))];
        // Seeds a selection the file has none of, as a first open would; with
        // the list in hand it fetches nothing.
        const selected = await ensureDefaultSelection(ctx, req.params.id, sub, null, { models, limits });
        return res.json({ models, selected, limits, source: 'saved' });
      }
    }
    await withToken(ctx, req, res, async (sub, token) => {
      const available = await sub.api.fetchModels(token, { config: ctx.config });
      // Not the hand-kept fallback: it has no speed tiers, and saving it over
      // what the backend last said would take Fast away (D307).
      if (!available.fallback) setSubLimits(req.params.id, available.limits, { home: ctx.config.home });
      // Covers a connection made before this default existed — the first read
      // of its models selects them all, so the dropdown fills in without the
      // person re-signing in. Idempotent: once chosen (even to empty), left be.
      const selected = await ensureDefaultSelection(ctx, req.params.id, sub, token, available);
      // `limits` rides along so the tab can label each model with the window it
      // holds — the "1050k ctx" fact an API model shows — read from the backend
      // rather than a hand-kept catalog.
      res.json({ models: available.models, selected, limits: available.limits });
    });
  });

  /**
   * Choose which of a subscription's models appear in the Chat dropdown.
   *
   * The provider reads this selection live, so the picker updates the moment
   * this returns — no rebuild, no restart. An active model that is un-ticked
   * falls back to the first ticked one on the next turn.
   */
  router.put('/subs/:id/models', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    if (!Array.isArray(req.body?.models) || req.body.models.some((m) => typeof m !== 'string')) {
      return res.status(400).json({ error: 'invalid_request', detail: 'models must be an array of strings' });
    }
    if (!subStatus(req.params.id, { home: ctx.config.home }).connected) {
      return res.status(409).json({ error: 'not_connected', detail: `Not signed in to ${sub.label}.` });
    }
    const selected = setSubModels(req.params.id, req.body.models, { home: ctx.config.home });
    res.json({ selected });
  });

  /** Choose reasoning effort for a subscription (e.g. codex, claude). */
  router.put('/subs/:id/effort', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    const { effort } = req.body ?? {};
    // Against this subscription's own rungs rather than a shared list:
    // Antigravity's wire has no effort field, so `high` is not a level it sends
    // quietly — it is a value with nowhere to go.
    const valid = sub.efforts ?? ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
    if (typeof effort !== 'string' || !valid.includes(effort)) {
      return res.status(400).json({ error: 'invalid_request', detail: `effort must be one of: ${valid.join(', ')}` });
    }
    const saved = setSubEffort(req.params.id, effort, {
      home: ctx.config.home,
      fallback: sub.defaultEffort,
    });
    res.json({ effort: saved });
  });

  /**
   * Remember whether this subscription's card is folded open.
   *
   * Not gated on `built` or on `connected`, unlike everything else here: a
   * placeholder and a signed-out subscription are still cards that open and
   * shut, and refusing to remember their fold would leave exactly those two
   * springing back on every paint. Nothing is read from the subscription to
   * answer this, so there is nothing to be unauthorized for.
   */
  router.put('/subs/:id/expanded', (req, res) => {
    if (!ctx.subs.get(req.params.id)) {
      return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    }
    if (typeof req.body?.expanded !== 'boolean') {
      return res.status(400).json({ error: 'invalid_request', detail: 'expanded must be a boolean' });
    }
    const expanded = setSubExpanded(req.params.id, req.body.expanded, { home: ctx.config.home });
    res.json({ expanded });
  });

  /**
   * Remaining quota: the rolling windows and the per-model fractions.
   *
   * Also the second of the two moments a subscription re-reads which client it
   * is presenting itself as. This route is what the card's Refresh button
   * drives, and Refresh is the gesture that means "go and look again" — so the
   * `User-Agent` is re-derived here, before the quota call that will use it.
   * Ordered that way deliberately: a header that has just been repaired should
   * be on the request that reports whether the repair worked.
   */
  router.get('/subs/:id/quota', async (req, res) => {
    await withToken(ctx, req, res, async (sub, token) => {
      try {
        recordSubUserAgents(req.params.id, { config: ctx.config, home: ctx.config.home });
      } catch (err) {
        // A quota reading is still worth having with a stale header, and this
        // route's job is the quota. Said out loud rather than swallowed,
        // because a header that will not re-derive is the thing that breaks
        // the subscription next.
        log.warn('sub_user_agent_not_recorded', { id: req.params.id, message: err?.message });
      }
      const quota = await sub.api.fetchQuota(token, { config: ctx.config });
      res.json(quota);
    });
  });

  return router;
}

/**
 * Resolve a built subscription and a live access token, or answer with the
 * reason it could not.
 *
 * `not_connected` is a 409 rather than a 500 — it is an expected state (the
 * panel shows a Connect button), not a failure. `unauthorized` from a revoked
 * refresh token is a 401, so the panel can say "sign in again" rather than
 * drawing an empty list. Both are told apart from a genuine backend error.
 */
async function withToken(ctx, req, res, handler) {
  const sub = ctx.subs.get(req.params.id);
  if (!sub?.built) {
    return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
  }
  if (!subStatus(req.params.id, { home: ctx.config.home }).connected) {
    return res.status(409).json({ error: 'not_connected', detail: `Not signed in to ${sub.label}.` });
  }
  try {
    const token = await sub.auth.accessToken({ config: ctx.config, home: ctx.config.home });
    await handler(sub, token);
  } catch (err) {
    const code = err?.code ?? 'backend_error';
    const status = code === 'not_connected' ? 409
      : code === 'unauthorized' || code === 'oauth_failed' ? 401
        : 502;
    log.warn('sub_request_failed', { id: req.params.id, code, message: err?.message });
    res.status(status).json({ error: code, detail: err?.message ?? 'Request failed.' });
  }
}
