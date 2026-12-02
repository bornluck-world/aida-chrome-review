import { Router } from 'express';

import { subStatus, deleteSub, setSubEnabled, subSelection, setSubModels, hasSubSelection, subEffort, setSubEffort, clearSubSelection, rememberedTicks, rememberSubTicks, importCliCredentials, cliCredentials, cliCredentialLabel, readSub, replaceSub, swapSubs } from '../subs/store.js';
import { accountType, accountHandle, isExtraAccount, nextAccount, sameAccountAs, beginSignIn, takeSignIn, MAX_ACCOUNTS } from '../subs/accounts.js';
import { setSubExpanded } from '../panel-state.js';
import { recordSubUserAgents } from '../subs/user-agent.js';
import { log } from '../logger.js';
import { loadCatalog } from '../subs/catalog.js';
import { openCallbackPort } from '../subs/callback-port.js';
import { forgetAuth } from '../subs/pkce.js';
import { TURN_STATE } from '../chat/turns.js';

const TURN_ENDED = new Set([TURN_STATE.DONE, TURN_STATE.STOPPED, TURN_STATE.FAILED]);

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
        // What was saved, which leaves out a disabled model (D407).
        return setSubModels(id, valid.length ? valid : available.models, { home });
      }
    }
    return existing;
  }
  try {
    // Recorded on the way past (D314), so a connection made before the Subs
    // tab is ever opened still knows what its models can hold. `loadCatalog`
    // never saves the hand-kept fallback (D307).
    const fetched = available ?? await loadCatalog(ctx, id, sub, token);
    const { models } = fetched;
    // The same address signed in again (D551): its own ticks and effort come
    // back, less any model this account no longer lists.
    const kept = rememberedTicks(id, { home });
    const back = kept ? kept.models.filter((m) => models.includes(m)) : [];
    if (back.length) {
      if (kept.effort) setSubEffort(id, kept.effort, { home, fallback: sub.defaultEffort ?? null });
      log.info('sub_ticks_restored', { id, models: back.length });
      return setSubModels(id, back, { home });
    }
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
 * `http://127.0.0.1:<port>/subs/<id>/callback`. Codex's states a port as
 * well, 1455, which `listenForCallback` opens for the sign-in. A stated
 * `config.subs.<id>.redirectUri` wins over all of them, so a registration that
 * moves can be followed without a release.
 */
function redirectUri(ctx, id = 'antigravity') {
  const stated = ctx.config.subs?.[id]?.redirectUri;
  if (stated) return stated;
  const shape = ctx.subs.get(id)?.auth?.REDIRECT;
  return `http://${shape?.host ?? '127.0.0.1'}:${shape?.port ?? ctx.config.port}${shape?.path ?? `/subs/${id}/callback`}`;
}

/**
 * When the redirect URI names a loopback port that is not the agent's own,
 * listen there until the callback comes back (`subs/callback-port.js`).
 * Nothing to do for a URI on the agent's port: its routes already serve it.
 * Throws `callback_port_busy` when another program holds the port.
 */
async function listenForCallback(ctx, type, uri) {
  let target;
  try { target = new URL(uri); } catch { return; }
  const port = Number(target.port);
  if (!['localhost', '127.0.0.1'].includes(target.hostname) || !port || port === Number(ctx.config.port)) return;
  await openCallbackPort({
    port,
    path: target.pathname,
    onCallback: (req, res) => answerCallback(ctx, type, req, res),
    // Cancelled or run out: nothing is left waiting for a code.
    onCancel: () => { forgetAuth(type); takeSignIn(type); },
  });
}

/** The refusal for a callback port somebody else holds. */
function portBusy(res, uri) {
  const port = new URL(uri).port;
  return res.status(409).json({
    error: 'callback_port_busy',
    detail: `Port ${port} is in use, most likely by a \`codex login\` waiting for its own sign-in. Finish or close that, then press Connect again.`,
  });
}

/**
 * Answer a provider's redirect: redeem the code, store the account, and leave
 * the browser on a small self-closing page. Served from the agent's own port,
 * or from the port a registration insists on (`subs/callback-port.js`).
 */
async function answerCallback(ctx, subId, req, res) {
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
    const home = ctx.config.home;
    const type = accountType(subId);
    // Which account this sign-in is for (D344): the type's first, unless Add
    // account or a later account's Connect started it.
    const account = takeSignIn(type);
    const before = readSub(account, { home });
    const { email } = await sub.auth.exchangeCode({
      // Handed to every subscription, checked by the ones that sent it. It is
      // the provider echoing back what `authUrl` minted, so it is what tells
      // this callback apart from a `GET` any page could have driven at a
      // loopback port.
      code,
      state,
      redirectUri: redirectUri(ctx, type),
      config: ctx.config,
      home,
      account,
    });
    /*
     * One person, one account slot. Two records holding one sign-in refresh
     * it in turn, and a rotated refresh token signs the other out. Refused
     * after the exchange, because the address is only known then, so the
     * slot is put back as it was.
     */
    const twin = sameAccountAs(account, email, { home });
    if (twin) {
      replaceSub(account, before, { home });
      sub.auth.forgetAccess?.({ home, account });
      log.warn('sub_account_duplicate', { id: account, same: twin });
      return done('Already signed in', `That account is already ${sub.label} ${accountHandle(twin)}. Sign in with another account.`, false);
    }
    /*
     * Whatever was ticked belonged to whoever was signed in before.
     *
     * Cleared here rather than trusted, because the seeding below only runs
     * for a connection that has *never* chosen — so a leftover list is not
     * corrected by it, it is what stops it running. Signing in as a different
     * account then kept the previous account's models in the dropdown, where
     * they do not answer.
     */
    // Kept under the address they were made under (D551): the exchange has
    // written the new one already, so the record as it was is what says.
    rememberSubTicks(account, before, { home });
    clearSubSelection(account, { home, remember: false });
    // An account past the first is a provider of its own, built now so its
    // models are in the picker without a restart.
    if (isExtraAccount(account)) ctx.providers?.reload?.(account);

    // Default the Chat dropdown to this account's models, so it is populated
    // the moment the panel refreshes rather than empty until a box is ticked.
    // The access token was just cached by the exchange.
    try {
      const token = await sub.auth.accessToken({ config: ctx.config, home, account });
      await ensureDefaultSelection(ctx, account, sub, token);
    } catch { /* a failed default is not a failed sign-in */ }
    log.info('sub_connected', { id: account, email: email ? '<set>' : null });
    const named = `${sub?.label || subId}${isExtraAccount(account) ? ` ${accountHandle(account)}` : ''}`;
    return done(`Signed in to ${named}`, 'You can close this window and return to AIDA.', true);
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
  const handle = (subId, req, res) => answerCallback(ctx, subId, req, res);

  router.get('/subs/:id/callback', (req, res) => handle(req.params.id || 'antigravity', req, res));

  // And whatever else a subscription's registration insists on. The path is
  // read from the same place `redirectUri` reads it, so the URL sent to the
  // provider and the route that catches it cannot disagree — which would fail
  // as a 404 in the user's browser, after a consent they already gave.
  const claimed = new Set();
  // By type: every account of one shares its callback (D344).
  for (const { id, type } of ctx.subs.list()) {
    if (type && id !== type) continue;
    const shape = ctx.subs.get(id)?.auth?.REDIRECT;
    // A shape with a port of its own is served there, not here.
    const path = shape?.port ? null : shape?.path;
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
  /**
   * Update a subscription's own program on this PC (D519): `agy update`. Only
   * a subscription whose program AIDA runs has one; refused while a turn runs
   * on it, since Windows will not replace a program in use.
   */
  router.post('/subs/:id/update', async (req, res) => {
    const id = req.params.id;
    const sub = ctx.subs.get(id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${id}".` });
    if (typeof sub.auth?.update !== 'function') {
      return res.status(404).json({ error: 'not_updatable', detail: `${sub.label} has no program on this PC to update.` });
    }
    try {
      const done = await sub.auth.update({ config: ctx.config });
      log.info('sub_program_updated', { id, before: done.before, after: done.after, updated: done.updated });
      return res.json(done);
    } catch (err) {
      const code = err?.code ?? 'update_failed';
      const status = code === 'agy_busy' ? 409 : code === 'agy_not_found' ? 404 : code === 'agy_timeout' ? 504 : 502;
      log.warn('sub_program_update_failed', { id, code });
      return res.status(status).json({ error: code, detail: err?.message ?? 'Update failed.' });
    }
  });

  /**
   * Run (D552): the program's installer in a window on this PC, in normal
   * mode, for a subscription whose program is not installed (`agy`).
   */
  router.post('/subs/:id/install', (req, res) => {
    const id = req.params.id;
    const sub = ctx.subs.get(id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${id}".` });
    if (typeof sub.auth?.install !== 'function') {
      return res.status(404).json({ error: 'not_installable', detail: `${sub.label} has no program to install.` });
    }
    try {
      const done = sub.auth.install({ config: ctx.config });
      log.info('sub_program_install_opened', { id });
      return res.json(done);
    } catch (err) {
      const code = err?.code ?? 'install_failed';
      log.warn('sub_program_install_failed', { id, code });
      return res.status(code === 'agy_installed' ? 409 : code === 'install_not_here' ? 501 : 502).json({ error: code, detail: err?.message ?? 'Could not open the installer.' });
    }
  });

  router.post('/subs/:id/login', async (req, res) => {
    const id = req.params.id;
    const sub = ctx.subs.get(id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${id}".` });
    const home = ctx.config.home;
    if (isExtraAccount(id)) {
      // An account past the first is added by Add account; this signs one
      // that is there in again.
      if (!subStatus(id, { home }).connected) {
        return res.status(404).json({ error: 'unknown_account', detail: `No ${sub.label} ${accountHandle(id)}: add one with Add account.` });
      }
    }
    // A subscription whose own program signs in (`agy`, D512): it either is
    // signed in now, and the card reloads, or says where to sign in.
    if (sub.auth.signIn) {
      try {
        const done = await sub.auth.signIn({ config: ctx.config, home });
        // Ticks the descriptor's defaults on a first sign-in, from the list
        // the check just read, so `agy models` is not run twice.
        if (done.connected) {
          await ensureDefaultSelection(ctx, id, sub, null, { models: done.models ?? [], limits: done.limits ?? {} });
          // Its chat provider, now that there is a sign-in to chat with (D514).
          if (!ctx.providers?.all?.().some((p) => p.name === id)) ctx.providers?.reload?.(id);
        }
        log.info('sub_connected', { id, by: 'program', email: done.email ? '<set>' : null });
        return res.json({ connected: Boolean(done.connected) });
      } catch (err) {
        const status = err?.code === 'sign_in_in_agy' ? 409 : err?.code === 'agy_not_found' ? 404 : 502;
        log.warn('sub_signin_elsewhere', { id, code: err?.code ?? null });
        return res.status(status).json({ error: err?.code ?? 'sign_in_failed', detail: err?.message ?? 'Sign-in failed.' });
      }
    }
    // Connect always signs in on the provider's page, and never copies a CLI's
    // file: that login would be shared with the CLI. Refetch copies, on request.
    const type = accountType(id);
    const uri = redirectUri(ctx, type);
    try {
      await listenForCallback(ctx, type, uri);
    } catch (err) {
      if (err?.code === 'callback_port_busy') return portBusy(res, uri);
      throw err;
    }
    beginSignIn(type, id);
    const url = sub.auth.authUrl({ redirectUri: uri, config: ctx.config });
    res.json({ authUrl: url });
  });

  /**
   * Add an account (D344): the lowest free `#mN` past the first, signed into
   * through the type's own consent page. The account exists once the callback
   * writes its record; until then there is nothing to list.
   */
  router.post('/subs/:id/accounts', async (req, res) => {
    const type = req.params.id;
    const sub = ctx.subs.get(type);
    if (!sub?.built || isExtraAccount(type)) {
      return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${type}".` });
    }
    if (sub.singleAccount) {
      return res.status(409).json({ error: 'single_account', detail: `${sub.label} has one sign-in: the one on this PC.` });
    }
    const next = nextAccount(type, { home: ctx.config.home });
    if (!next) {
      return res.status(409).json({ error: 'too_many_accounts', detail: `${sub.label} has ${MAX_ACCOUNTS} accounts already.` });
    }
    const uri = redirectUri(ctx, type);
    try {
      await listenForCallback(ctx, type, uri);
    } catch (err) {
      if (err?.code === 'callback_port_busy') return portBusy(res, uri);
      throw err;
    }
    beginSignIn(type, next);
    const url = sub.auth.authUrl({ redirectUri: uri, config: ctx.config, addAccount: true });
    log.info('sub_account_adding', { id: next });
    res.json({ account: next, handle: accountHandle(next), authUrl: url });
  });

  /**
   * Refetch: copy the tokens from the subscription's CLI credential file
   * (`~/.codex/auth.json`, `~/.claude/.credentials.json`, or on a Mac Claude
   * Code's Keychain entry, D492) into its `.aida/subs/<id>.json`, then drop the cached token so the next request
   * uses them. The only time that file is copied from; answers which fields
   * changed, by name, never a value.
   *
   * Only onto the account the card already is (`importCliCredentials`). The
   * file's address is read from its tokens, or — Claude's states none — from
   * `~/.claude.json`, or else asked of the provider with the file's own access
   * token while it is still good. An address that is already another account here is refused as well:
   * two records of one sign-in refresh it in turn and sign each other out.
   */
  router.post('/subs/:id/refetch', async (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    const home = ctx.config.home;
    try {
      const cli = cliCredentials(req.params.id);
      let email = cli.email;
      const live = cli.accessToken && !(Number(cli.expiresAt) > 0 && Number(cli.expiresAt) < Date.now());
      if (!email && live && sub.auth.fetchEmail) {
        email = await sub.auth.fetchEmail(cli.accessToken, { config: ctx.config, home });
      }
      const twin = sameAccountAs(req.params.id, email, { home });
      if (twin) {
        const err = new Error(`${cli.label} is signed in as ${email}, which is already ${sub.label} ${accountHandle(twin)}. Nothing was copied.`);
        err.code = 'account_duplicate';
        throw err;
      }
      const result = importCliCredentials(req.params.id, { home, email });
      sub.auth.forgetAccess?.({ home, account: req.params.id });
      log.info('sub_refetched', { id: req.params.id, from: result.from, created: result.created, changed: result.changed });
      res.json({ ...result, ...subStatus(req.params.id, { home }) });
    } catch (err) {
      const status = err?.code === 'not_supported' ? 400
        : err?.code === 'keychain_denied' ? 403
        : err?.code === 'no_cli_credentials' ? 404
          : ['account_mismatch', 'account_unknown', 'account_duplicate'].includes(err?.code) ? 409
            : 500;
      log.warn('sub_refetch_failed', { id: req.params.id, code: err?.code ?? null });
      res.status(status).json({ error: err?.code ?? 'refetch_failed', detail: err?.message ?? 'Refetch failed.' });
    }
  });

  /**
   * Swap (D491): exchange an account past the first with `#m1`, records and
   * all, so whoever was `#m2` is `#m1` now — the account Refetch copies into.
   *
   * Conversations stay bound to the handle (`claude`, `claude-2`), so they run
   * as whoever holds it after; the panel says so before it asks. Refused while
   * either account answers a turn or has a write to its record on the way (a
   * token refresh, an address being learnt): that write would land on the
   * other account's file once the two had moved.
   */
  router.post('/subs/:id/swap', (req, res) => {
    const id = req.params.id;
    const sub = ctx.subs.get(id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${id}".` });
    if (!isExtraAccount(id)) {
      return res.status(400).json({ error: 'not_extra_account', detail: `${sub.label} #m1 is the account the others swap with: press Swap on another account's card.` });
    }
    const home = ctx.config.home;
    const type = accountType(id);
    if (!subStatus(id, { home }).connected) {
      return res.status(404).json({ error: 'unknown_account', detail: `No ${sub.label} ${accountHandle(id)}: add one with Add account.` });
    }
    if (!subStatus(type, { home }).connected) {
      return res.status(409).json({ error: 'not_connected', detail: `${sub.label} #m1 is not signed in, so there is nothing to swap ${accountHandle(id)} with.` });
    }
    const turns = ctx.turns?.list?.() ?? [];
    const busy = [type, id].find((account) => sub.auth.writePending?.({ home, account })
      || turns.some((t) => t.provider === account && !TURN_ENDED.has(t.state)));
    if (busy) {
      return res.status(409).json({ error: 'account_busy', detail: `${sub.label} ${accountHandle(busy)} is answering or renewing its sign-in; swap when it is done.` });
    }
    try {
      swapSubs(type, id, { home });
    } catch (err) {
      log.warn('sub_swap_failed', { id, with: type, code: err?.code ?? null });
      return res.status(500).json({ error: 'swap_failed', detail: `Could not swap: ${err?.message ?? 'the files could not be written'}. Both accounts are as they were.` });
    }
    // Each cached token is the other person's now.
    sub.auth.forgetAccess?.({ home, account: type });
    sub.auth.forgetAccess?.({ home, account: id });
    log.info('sub_swapped', { id, with: type });
    res.json({ swapped: [type, id], first: subStatus(type, { home }), second: subStatus(id, { home }) });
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
    sub.auth.forgetAccess?.({ home: ctx.config.home, account: req.params.id });
    res.json({ reloaded: true, ...subStatus(req.params.id, { home: ctx.config.home }) });
  });

  /**
   * Sign out: drop the stored refresh token and the cached access token. An
   * account past the first goes with it, and its provider leaves the picker
   * (D344).
   */
  router.post('/subs/:id/logout', (req, res) => {
    const sub = ctx.subs.get(req.params.id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${req.params.id}".` });
    const extra = isExtraAccount(req.params.id);
    sub.auth.forgetAccess?.({ home: ctx.config.home, account: req.params.id });
    // Before the record goes, and not only as part of it going: a Refetch
    // afterwards makes a record again, and a signed-out subscription must not
    // come back wearing the last account's ticks. Harmless when the delete
    // below removes the file outright.
    clearSubSelection(req.params.id, { home: ctx.config.home });
    const had = deleteSub(req.params.id, { home: ctx.config.home, mark: !extra });
    if (extra) ctx.providers?.forget?.(req.params.id);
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
    /*
     * Opening a card and both Refresh buttons ask the backend for the list
     * (D314). Refresh used to read the file alone (`?source=saved`), so a
     * model the backend added after the list was first saved never appeared
     * however often it was pressed. The flag is still accepted and means
     * nothing now: the backend decides which models there are, a model added
     * to the file by hand stays, and a new one arrives unticked.
     */
    await withToken(ctx, req, res, async (sub, token) => {
      const home = ctx.config.home;
      const available = await loadCatalog(ctx, req.params.id, sub, token);
      // A model ticked with no entry is still listed, ticked, rather than
      // dropped for being unknown — unless the backend has just retired it,
      // which takes it off the selection too.
      const ticked = subSelection(req.params.id, { home });
      const extra = ticked.filter((m) => !available.models.includes(m) && !available.retired.includes(m));
      const models = [...available.models, ...extra];
      // Covers a connection made before this default existed — the first read
      // of its models selects them all, so the dropdown fills in without the
      // person re-signing in. Idempotent: once chosen (even to empty), left be.
      const selected = await ensureDefaultSelection(ctx, req.params.id, sub, token, { ...available, models });
      // `limits` rides along so the tab can label each model with the window it
      // holds — the "1050k ctx" fact an API model shows — read from the backend
      // rather than a hand-kept catalog.
      return {
        models,
        selected,
        limits: available.limits,
        source: available.source,
        added: available.added,
        retired: available.retired,
        ...(available.unauthorized ? { unauthorized: true } : {}),
      };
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
   * Enable or disable an account (D496): a disabled one is not offered in the
   * model pickers. Kept in its record, so an account must have one; nothing
   * else about it changes — ticks, quota, sign-in.
   */
  router.put('/subs/:id/enabled', (req, res) => {
    const id = req.params.id;
    const sub = ctx.subs.get(id);
    if (!sub?.built) return res.status(404).json({ error: 'unknown_subscription', detail: `No subscription "${id}".` });
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ error: 'invalid_request', detail: 'enabled must be a boolean' });
    }
    // A locked subscription (D511) is not switched on, and nothing is written;
    // switching one off is let through, and changes nothing anyone sees.
    if (sub.locked && req.body.enabled) {
      return res.status(409).json({ error: 'locked', detail: `${sub.label} is switched off in AIDA.` });
    }
    const enabled = setSubEnabled(id, req.body.enabled, { home: ctx.config.home });
    if (enabled === null) {
      return res.status(409).json({ error: 'not_connected', detail: `${sub.label} ${accountHandle(id)} is not signed in.` });
    }
    log.info('sub_enabled', { id, enabled });
    res.json({ enabled });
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
        recordSubUserAgents(accountType(req.params.id), { config: ctx.config, home: ctx.config.home, account: req.params.id });
      } catch (err) {
        // A quota reading is still worth having with a stale header, and this
        // route's job is the quota. Said out loud rather than swallowed,
        // because a header that will not re-derive is the thing that breaks
        // the subscription next.
        log.warn('sub_user_agent_not_recorded', { id: req.params.id, message: err?.message });
      }
      return sub.api.fetchQuota(token, { config: ctx.config, home: ctx.config.home, account: req.params.id });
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
  const opts = { config: ctx.config, home: ctx.config.home, account: req.params.id };
  try {
    const token = await sub.auth.accessToken(opts);
    let body = await askWith(handler, sub, token);
    if (body.unauthorized) {
      // The backend refused a token that looked good: one refresh and one more
      // ask, as a chat turn does. Only on a 401 — a refresh token rotates, so
      // spending one on every Refresh would sign a CLI sharing it out each time.
      let fresh = null;
      try {
        fresh = await sub.auth.accessToken({ ...opts, forceRefresh: true });
      } catch { /* refused: said below */ }
      if (fresh && fresh !== token) body = await askWith(handler, sub, fresh);
    }
    if (body.unauthorized) {
      // Refused again, or no new token to try: the sign-in is gone. What was
      // last saved still goes back, so the card keeps its list and bars.
      const detail = signInExpired(req.params.id, sub);
      log.warn('sub_signin_expired', { id: req.params.id });
      if (body.failed) return res.status(401).json({ error: 'signin_expired', detail });
      const rest = { ...body };
      delete rest.unauthorized;
      return res.json({ ...rest, signinExpired: true, detail });
    }
    res.json(body);
  } catch (err) {
    const code = err?.code ?? 'backend_error';
    if (code === 'oauth_failed') {
      // The token endpoint refused the stored refresh token before anything
      // was asked: the same dead sign-in, said the same way.
      log.warn('sub_signin_expired', { id: req.params.id, message: err?.message });
      return res.status(401).json({ error: 'signin_expired', detail: `${signInExpired(req.params.id, sub)} (${err.message})` });
    }
    const status = code === 'not_connected' ? 409
      : code === 'unauthorized' ? 401
        : 502;
    log.warn('sub_request_failed', { id: req.params.id, code, message: err?.message });
    res.status(status).json({ error: code, detail: err?.message ?? 'Request failed.' });
  }
}

/**
 * Run a route's request with `token`, turning a 401 into `{ unauthorized }`.
 * Codex and Claude say a 401 on the fallback they return; Antigravity throws
 * it, and has nothing to fall back to (`failed`).
 */
async function askWith(handler, sub, token) {
  try {
    return await handler(sub, token);
  } catch (err) {
    if (err?.code === 'unauthorized' && err.status === 401) return { unauthorized: true, failed: err };
    throw err;
  }
}

/** What a sign-in the backend no longer takes says, with the way back. */
export function signInExpired(id, sub) {
  const way = cliCredentialLabel(id) ? 'Refetch, or sign in again' : 'sign in again';
  const who = isExtraAccount(id) ? `${sub?.label ?? accountType(id)} ${accountHandle(id)}` : (sub?.label ?? id);
  return `${who} sign-in expired: ${way}.`;
}
