import { Router } from 'express';
import { openStream } from '../sse.js';
import { errorEvent } from '../providers/base.js';
import { shellToolDefinition, runShellTool } from '../tools/shell-tool.js';
import { log } from '../logger.js';

const MAX_MESSAGES = 200;
const MAX_CHARS = 400_000;
/** Bound the agentic loop — a model that keeps calling tools must still stop. */
const MAX_TOOL_ITERATIONS = 8;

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

/**
 * Only offer the shell tool when it could actually run *and* the provider can
 * use it. Handing tools to an adapter that drops them produces a model that
 * describes commands in prose instead of calling anything.
 */
function toolsFor(ctx, provider) {
  const enabled = ctx.config.shellMode !== 'off' && ctx.powershell && provider.supportsTools;
  return enabled ? [shellToolDefinition] : [];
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
    const tools = toolsFor(ctx, provider);
    const conversation = [...req.body.messages];
    let iterations = 0;
    let textChars = 0;

    try {
      for (;;) {
        const toolCalls = [];
        let assistantContent = null;
        let stopReason = null;

        for await (const event of provider.stream({
          messages: conversation,
          system: req.body.system,
          tools,
          effort: req.body.effort,
          signal: stream.signal,
        })) {
          if (stream.closed) break;

          if (event.type === 'tool_use') {
            toolCalls.push(event);
            continue; // surfaced as approval_required instead
          }
          if (event.type === 'done') {
            stopReason = event.stopReason;
            assistantContent = event.content ?? null;
            // Withhold `done` until the loop actually ends, so the client
            // doesn't mark the turn complete midway through a tool call.
            if (toolCalls.length === 0) stream.send(event);
            continue;
          }
          if (event.type === 'text') textChars += event.text.length;
          stream.send(event);
        }

        if (stream.closed || toolCalls.length === 0) break;

        if (++iterations > MAX_TOOL_ITERATIONS) {
          stream.send(errorEvent({ code: 'tool_loop_limit', message: `Stopped after ${MAX_TOOL_ITERATIONS} tool calls.` }));
          break;
        }

        const results = [];
        for (const call of toolCalls) {
          if (stream.closed) break;
          const result =
            call.name === shellToolDefinition.name
              ? await runShellTool({ ctx, input: call.input, emit: (e) => stream.send(e), signal: stream.signal })
              : { content: `Unknown tool "${call.name}".`, isError: true };

          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
          });
        }

        if (stream.closed) break;

        // Replay the assistant turn verbatim — thinking blocks included, which
        // the API requires — then hand back every result in one user turn.
        conversation.push({ role: 'assistant', content: assistantContent ?? [] });
        conversation.push({ role: 'user', content: results });

        log.info('tool_iteration', { n: iterations, calls: toolCalls.length, stopReason });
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
        toolIterations: iterations,
        aborted: stream.closed,
      });
      stream.close();
    }
  });

  return router;
}
