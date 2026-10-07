import { Router } from 'express';

import { log } from '../logger.js';
import { isSessionId } from '../sessions/store.js';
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
 * **The aida password is the key**, sent as `X-Aida-Password` on every call.
 * Nothing works until one is set from the extension's Options page — the same
 * password, and the same lock, as the web panel's (D210, D248): a wrong one
 * counts toward the five that lock the login for good, and a locked login
 * refuses here too. Not the bearer token: that is the extension's, and never
 * leaves this machine; a password is something a person chose to hand out.
 *
 * Reachable from the network as well as from loopback, because a password-
 * guarded door is what makes that safe. A header of its own rather than a
 * cookie, so there is no CSRF to answer for — a browser cannot send it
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
    if (!hasPassword(home())) {
      return res.status(503).json({ error: 'password_not_set', detail: 'Set the aida password on the extension\'s Options page first.' });
    }
    if (isPasswordLocked(home())) {
      return res.status(403).json({ error: 'login_locked', failures: FAILURES_BEFORE_LOCK });
    }
    const given = req.get(PASSWORD_HEADER);
    if (!given) {
      return res.status(401).json({ error: 'password_required', detail: `Send the aida password as ${PASSWORD_HEADER}.` });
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
    const model = session.model ?? provider.model;
    const body = headlessBody(session, { provider, model, effort: session.effort ?? null, ask: message });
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
