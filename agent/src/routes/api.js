import { Router } from 'express';

import { log } from '../logger.js';
import { safeEqual } from '../token.js';
import { isSessionId } from '../sessions/store.js';
import { accountSwitchedOff, switchedOffText } from '../subs/index.js';
import { hasPassword, isPasswordLocked, verifyPassword, recordFailure, clearFailures, FAILURES_BEFORE_LOCK } from '../web/password.js';
import { isFree, isClaimed, claim, unclaim } from '../chat/delegate.js';
import { headlessBody, runHeadless } from '../chat/headless-turn.js';
import { runChatTurn, validateBody } from './chat.js';

/**
 * The chat API: a script, a phone shortcut or another program talking to a
 * conversation the way a person at the panel would.
 *
 *   GET  /api/conversation-list           the conversations, newest first
 *   POST /api/<chat-id>/conversation      { message } → the reply, once written
 *
 * **Two keys, either one, on every call** (D311):
 *
 *   - `Authorization: Bearer <token>` — the agent's own token, `.aida/token`.
 *     Enough on its own: no password has to be set. Wrong is `401
 *     invalid_token`, as everywhere else on the agent, and never counts toward
 *     the lock — a stale token in a script must not lock the web panel. When
 *     it is sent, a password header beside it is ignored.
 *   - `X-Aida-Password` — the web panel's password, with its lock (D210,
 *     D248): nothing until one is set from the extension's Options page, a
 *     wrong one counts toward the five that lock the login for good, and a
 *     locked login refuses here too.
 *
 * Both from the network as well as from loopback. For the token that is a
 * deliberate exception to D210's rule that a network caller never gets in
 * with it, made for this API alone: `remoteGuard` lets a bearer through to
 * `/api/` and still refuses it everywhere else. Headers rather than a cookie,
 * so there is no CSRF to answer for — a browser cannot send either
 * cross-site without a preflight, which this never grants.
 *
 * A message is sent exactly as a scheduled task's is (D287): the
 * conversation's own model, effort, instruction and transcript, plus one new
 * user line, run with no panel attached. The question and the reply are
 * written into the conversation, and any panel looking at it sees them arrive.
 */

export const PASSWORD_HEADER = 'x-aida-password';
/** A message longer than this is refused rather than sent. */
export const MESSAGE_LIMIT = 100_000;

function listed(session) {
  return {
    id: session.id,
    title: session.title ?? null,
    provider: session.provider ?? null,
    model: session.model ?? null,
    messageCount: session.messageCount ?? 0,
    createdAt: session.createdAt ?? null,
    updatedAt: session.updatedAt ?? null,
  };
}

export function apiRoutes(ctx, { runTurn = (options) => runChatTurn(ctx, options), validate = validateBody } = {}) {
  const router = Router();
  const home = () => ctx.config.home;

  /**
   * The password, checked before anything else on `/api`. The lock is read
   * before the password is, so a locked login costs a guesser nothing and
   * gets them nothing — as on the web panel's login.
   */
  router.use('/api', (req, res, next) => {
    // The token first: valid, it is the whole answer; wrong, it is refused
    // without touching the password's count.
    const bearer = /^Bearer\s+(.+)$/i.exec((req.get('authorization') ?? '').trim());
    if (bearer) {
      if (!safeEqual(bearer[1], ctx.token)) {
        log.warn('api_token_rejected', { peer: req.socket.remoteAddress ?? null });
        return res.status(401).json({ error: 'invalid_token' });
      }
      return next();
    }
    if (!hasPassword(home())) {
      return res.status(503).json({ error: 'password_not_set', detail: 'Set the aida password on the extension\'s Options page first, or send the agent\'s token as a bearer.' });
    }
    if (isPasswordLocked(home())) {
      return res.status(403).json({ error: 'login_locked', failures: FAILURES_BEFORE_LOCK });
    }
    const given = req.get(PASSWORD_HEADER);
    if (!given) {
      return res.status(401).json({ error: 'password_required', detail: `Send the aida password as ${PASSWORD_HEADER}, or the agent's token as a bearer.` });
    }
    const peer = req.socket.remoteAddress ?? null;
    if (!verifyPassword(home(), given)) {
      const after = recordFailure(home());
      log.warn('api_password_rejected', { failures: after.failures, remaining: after.remaining, peer });
      if (after.locked) {
        log.warn('web_login_locked', { failures: after.failures, peer });
        return res.status(403).json({ error: 'login_locked', failures: after.failures });
      }
      return res.status(401).json({ error: 'invalid_password', remaining: after.remaining });
    }
    clearFailures(home());
    return next();
  });

  router.get('/api/conversation-list', (_req, res) => {
    res.json({ conversations: ctx.sessions.list().map(listed) });
  });

  router.post('/api/:id/conversation', async (req, res) => {
    const { id } = req.params;
    if (!isSessionId(id)) return res.status(400).json({ error: 'invalid_conversation_id' });
    const message = req.body?.message;
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'invalid_request', detail: 'message must be a non-empty string' });
    }
    if (message.length > MESSAGE_LIMIT) {
      return res.status(400).json({ error: 'invalid_request', detail: `message is longer than ${MESSAGE_LIMIT} characters` });
    }
    const session = ctx.sessions.get(id);
    if (!session) return res.status(404).json({ error: 'conversation_not_found' });
    // Nothing is answered on a guess (D188).
    if (!session.provider) {
      return res.status(409).json({ error: 'no_model', detail: 'This conversation has no model chosen.' });
    }
    let provider;
    try {
      provider = ctx.providers.resolve(session.provider);
    } catch (err) {
      return res.status(409).json({ error: 'model_unavailable', detail: err?.message ?? session.provider });
    }
    // Switched off on its card (D550).
    if (accountSwitchedOff(provider.name, ctx.config?.home ? { home: ctx.config.home } : {})) {
      return res.status(409).json({ error: 'account_disabled', detail: switchedOffText(provider.name) });
    }
    const model = session.model ?? provider.model;
    // Compacted first when it no longer fits its model (D467).
    const fitted = ((await ctx.fitForModel?.(session, provider, model)) ?? session);
    const body = headlessBody(fitted, { provider, model, effort: fitted.effort ?? null, ask: message });
    const invalid = validate(body);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });

    // Checked and held in one synchronous step, so a scheduled task or a
    // subagent call cannot start in it between the two. Busy is said, not
    // queued: the caller decides whether to try again.
    if (!isFree(ctx, id) || isClaimed(ctx, id) || !claim(ctx, id)) {
      return res.status(409).json({ error: 'busy', detail: 'The conversation is running a turn.' });
    }

    let turn = null;
    try {
      // The turn is the agent's once started: a caller that hangs up does not
      // stop it, and the reply is still written into the conversation.
      await runHeadless({ body, provider, runTurn, onTurn: (t) => { turn = t; } });
    } catch (err) {
      log.warn('api_turn_failed', { sessionId: id, message: err?.message });
      return res.status(502).json({ error: 'turn_failed', detail: err?.message ?? 'The turn did not run.' });
    } finally {
      unclaim(ctx, id);
    }
    if (!turn) return res.status(502).json({ error: 'turn_failed', detail: 'The turn did not start.' });

    const snap = ctx.turns.snapshot(turn);
    const status = snap.state === 'done' ? 'done' : (snap.state === 'stopped' ? 'stopped' : 'failed');
    const out = {
      status,
      conversation: { id, title: ctx.sessions.get(id)?.title ?? session.title ?? null },
      provider: provider.name,
      model,
      turnId: snap.id,
      reply: snap.text ?? '',
      ...(snap.error ? { detail: snap.error.message ?? String(snap.error.code ?? 'failed') } : {}),
    };
    return res.status(status === 'failed' ? 502 : 200).json(out);
  });

  return router;
}
