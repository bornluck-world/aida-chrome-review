import { Router } from 'express';
import { log } from '../logger.js';

// The provider contract's stop reasons are not the Anthropic wire's. `aborted`
// is ours alone, and a relayed tool call is only visible from having relayed
// one — a provider that runs its own tool loop finishes as `end_turn` and is
// telling the truth about itself, not about what the client is being handed.
const ANTHROPIC_STOP_REASONS = new Set([
  'end_turn', 'max_tokens', 'stop_sequence', 'tool_use', 'pause_turn', 'refusal',
]);

function anthropicStopReason(stopReason, sawToolUse) {
  if (sawToolUse) return 'tool_use';
  return ANTHROPIC_STOP_REASONS.has(stopReason) ? stopReason : 'end_turn';
}

// Usage arrives in whichever dialect the provider speaks: claude.js reports
// both pairs, everything else only the OpenAI one. Reading a single pair meant
// a real count was there and went unread, which is worse than not having it —
// the estimate it fell back to (text length / 4) looks like a measurement.
function anthropicUsage(usage) {
  if (!usage) return { input_tokens: 0, output_tokens: 0 };
  const input = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const output = usage.output_tokens ?? usage.completion_tokens ?? 0;
  return {
    input_tokens: Number.isFinite(input) ? input : 0,
    output_tokens: Number.isFinite(output) ? output : 0,
    ...(usage.cache_creation_input_tokens
      ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}),
    ...(usage.cache_read_input_tokens
      ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}),
  };
}

export function gatewayRoutes(ctx) {
  const router = Router();

  // 1. Anthropic Messages API wire (Claude Code)
  router.post('/v1/messages', async (req, res) => {
    const body = req.body || {};
    const model = body.model || 'gemini-3.8-flash-high';
    log.info('gateway_messages_turn', { model });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    });

    try {
      // Find a matching provider in AIDA (antigravity, claude, or default)
      let provider;
      try {
        if (model.startsWith('claude-') && ctx.providers.all().some(p => p.name === 'claude')) {
          provider = ctx.providers.resolve('claude');
        } else if (ctx.providers.all().some(p => p.name === 'antigravity')) {
          provider = ctx.providers.resolve('antigravity');
        } else {
          provider = ctx.providers.default;
        }
      } catch {
        provider = ctx.providers.default;
      }

      // Blocks are opened lazily, in the order the provider emits them.
      // Opening a text block up front made every turn start with one, so a
      // reply that led with thinking — or that was a tool call and no prose at
      // all — shipped an empty text block the client still had to render.
      let index = -1;
      let open = null;            // type of the block currently open, if any
      let sawToolUse = false;
      let stopReason = null;
      let usage = null;

      // Thinking is relayed only when the request asked for it. The wire
      // produces thinking blocks solely under `thinking`, so a client that did
      // not ask has no reason to expect the block type — and several providers
      // here reason whether or not anyone requested it.
      const wantsThinking = Boolean(body.thinking);

      const closeBlock = () => {
        if (open === null) return;
        res.write(`event: content_block_stop\ndata: ${JSON.stringify({
          type: 'content_block_stop', index
        })}\n\n`);
        open = null;
      };

      const openBlock = (type, contentBlock) => {
        closeBlock();
        index += 1;
        open = type;
        res.write(`event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start', index, content_block: contentBlock
        })}\n\n`);
      };

      const writeDelta = (delta) => {
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta', index, delta
        })}\n\n`);
      };

      res.write(`event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: {
          id: 'msg_' + Date.now(),
          type: 'message',
          role: 'assistant',
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        }
      })}\n\n`);

      for await (const event of provider.stream({
        model,
        messages: body.messages || [{ role: 'user', content: 'hello' }],
        system: body.system,
        maxTokens: body.max_tokens,
        temperature: body.temperature,
        tools: body.tools,
        effort: body.effort || (body.thinking?.budget_tokens ? 'medium' : undefined),
        signal: req.signal,
      })) {
        if (event.type === 'error') {
          res.write(`event: error\ndata: ${JSON.stringify({
            type: 'error',
            error: { type: 'api_error', message: event.message || 'Provider error' }
          })}\n\n`);
          res.end();
          return;
        }
        if (event.type === 'text' && event.text) {
          if (open !== 'text') openBlock('text', { type: 'text', text: '' });
          writeDelta({ type: 'text_delta', text: event.text });
        } else if (event.type === 'thinking' && event.text && wantsThinking) {
          if (open !== 'thinking') openBlock('thinking', { type: 'thinking', thinking: '' });
          writeDelta({ type: 'thinking_delta', thinking: event.text });
        } else if (event.type === 'tool_use') {
          // One whole block per call: the provider hands over the input already
          // parsed, so there is no partial JSON to stream. The client still
          // needs the delta — `input` on content_block_start is always `{}`,
          // and a reader that trusted it would run every tool with no arguments.
          openBlock('tool_use', {
            type: 'tool_use', id: event.id, name: event.name, input: {}
          });
          writeDelta({
            type: 'input_json_delta',
            partial_json: JSON.stringify(event.input ?? {}),
          });
          closeBlock();
          sawToolUse = true;
        } else if (event.type === 'done') {
          stopReason = event.stopReason ?? stopReason;
          usage = event.usage ?? usage;
        }
      }

      closeBlock();

      // A turn that produced nothing still owes the client one block: readers
      // index into content[0], and no blocks at all reads as malformed rather
      // than as empty.
      if (index === -1) {
        openBlock('text', { type: 'text', text: '' });
        closeBlock();
      }

      res.write(`event: message_delta\ndata: ${JSON.stringify({
        type: 'message_delta',
        delta: {
          stop_reason: anthropicStopReason(stopReason, sawToolUse),
          stop_sequence: null,
        },
        usage: anthropicUsage(usage),
      })}\n\n`);
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
      res.end();
    } catch (err) {
      log.error('gateway_messages_failed', { error: err.message });
      res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: err.message } })}\n\n`);
      res.end();
    }
  });

  // 2. OpenAI Responses API wire (Codex)
  router.post('/v1/responses', async (req, res) => {
    const body = req.body || {};
    const model = body.model || 'gpt-5.6-turbo';
    log.info('gateway_responses_turn', { model });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    });

    const respId = 'resp_' + Date.now();
    const msgId = 'msg_' + Date.now();

    res.write(`event: response.created\ndata: ${JSON.stringify({
      type: 'response.created',
      response: { id: respId, status: 'in_progress', model, output: [] }
    })}\n\n`);

    res.write(`event: response.output_item.added\ndata: ${JSON.stringify({
      type: 'response.output_item.added', output_index: 0, item: { id: msgId, type: 'message', role: 'assistant', content: [] }
    })}\n\n`);

    res.write(`event: response.content_part.added\ndata: ${JSON.stringify({
      type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'text', text: '' }
    })}\n\n`);

    try {
      let provider;
      try {
        if ((model.startsWith('gpt-') || model.startsWith('o1') || model.startsWith('o3')) && ctx.providers.all().some(p => p.name === 'codex')) {
          provider = ctx.providers.resolve('codex');
        } else if (ctx.providers.all().some(p => p.name === 'antigravity')) {
          provider = ctx.providers.resolve('antigravity');
        } else {
          provider = ctx.providers.default;
        }
      } catch {
        provider = ctx.providers.default;
      }

      let fullText = '';
      const messages = (body.input || []).map((item) => {
        let role = item.role;
        if (role !== 'assistant' && role !== 'developer' && role !== 'system') {
          role = 'user';
        }
        return {
          role,
          content: typeof item.content === 'string' ? item.content : (item.content?.[0]?.text || ''),
        };
      });

      const system = body.instructions || body.system;
      const maxTokens = body.max_output_tokens || body.max_tokens;
      const effort = body.reasoning?.effort || body.effort;
      const tools = body.tools;
      const temperature = body.temperature;

      for await (const event of provider.stream({
        model,
        messages: messages.length ? messages : [{ role: 'user', content: 'hello' }],
        system,
        maxTokens,
        temperature,
        tools,
        effort,
        signal: req.signal,
      })) {
        if (event.type === 'error') {
          res.write(`event: response.failed\ndata: ${JSON.stringify({
            type: 'response.failed',
            error: { message: event.message, code: event.code }
          })}\n\n`);
          res.end();
          return;
        }
        if (event.type === 'text' && event.text) {
          fullText += event.text;
          res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({
            type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: event.text
          })}\n\n`);
        }
      }

      res.write(`event: response.output_text.done\ndata: ${JSON.stringify({
        type: 'response.output_text.done', output_index: 0, content_index: 0, text: fullText
      })}\n\n`);

      res.write(`event: response.content_part.done\ndata: ${JSON.stringify({
        type: 'response.content_part.done', output_index: 0, content_index: 0, part: { type: 'text', text: fullText }
      })}\n\n`);

      res.write(`event: response.output_item.done\ndata: ${JSON.stringify({
        type: 'response.output_item.done', output_index: 0, item: { id: msgId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'text', text: fullText }] }
      })}\n\n`);

      res.write(`event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed', response: { id: respId, status: 'completed', model, output: [{ id: msgId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'text', text: fullText }] }] }
      })}\n\n`);

      res.write('data: [DONE]\n\n');
      res.end();
    } catch (err) {
      log.error('gateway_responses_failed', { error: err.message });
      res.write(`event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', error: { message: err.message } })}\n\n`);
      res.end();
    }
  });

  return router;
}
