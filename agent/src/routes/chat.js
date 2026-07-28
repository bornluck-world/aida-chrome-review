import { Router } from 'express';
import { openStream } from '../sse.js';
import { errorEvent } from '../providers/base.js';
import { log } from '../logger.js';

const MAX_MESSAGES = 200;
const MAX_CHARS = 400_000;

/** Reject a malformed conversation before it reaches a provider. */
function validateBody(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty array';
  if (messages.length > MAX_MESSAGES) return `messages must be at most ${MAX_MESSAGES} entries`;

  let chars = 0;
  for (const m of messages) {
    if (m?.role !== 'user' && m?.role !== 'assistant') return 'each message needs role user|assistant';
    if (typeof m.content !== 'string' || !m.content) return 'each message needs non-empty string content';
    chars += m.content.length;
  }
  if (chars > MAX_CHARS) return 'conversation too large';
  if (messages.at(-1).role !== 'user') return 'the last message must be from the user';
  if (body.system !== undefined && typeof body.system !== 'string') return 'system must be a string';
  return null;
}

export function chatRoutes(ctx) {
  const router = Router();

  router.post('/chat', async (req, res) => {
    const invalid = validateBody(req.body);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });

    let provider;
    try {
      provider = ctx.providers.resolve(req.body.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }

    // Past this point the response is a stream, so errors are delivered as
    // events rather than status codes — the client has already had a 200.
    const stream = openStream(req, res);
    const started = Date.now();
    let textChars = 0;

    try {
      const events = provider.stream({
        messages: req.body.messages,
        system: req.body.system,
        effort: req.body.effort,
        signal: stream.signal,
      });

      for await (const event of events) {
        if (stream.closed) break;
        if (event.type === 'text') textChars += event.text.length;
        stream.send(event);
      }
    } catch (err) {
      if (err?.code !== 'aborted') {
        log.warn('chat_failed', { provider: provider.name, code: err?.code, message: err?.message });
        stream.send(errorEvent(err));
      }
    } finally {
      log.info('chat_finished', {
        provider: provider.name,
        model: provider.model,
        ms: Date.now() - started,
        chars: textChars,
        aborted: stream.closed,
      });
      stream.close();
    }
  });

  return router;
}
