import { Router } from 'express';
import { log } from '../logger.js';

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

      res.write(`event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', content: [], model, usage: { input_tokens: 0, output_tokens: 0 } }
      })}\n\n`);

      res.write(`event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' }
      })}\n\n`);

      let totalTokens = 0;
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
          res.write(`event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: event.text }
          })}\n\n`);
          totalTokens += Math.ceil(event.text.length / 4);
        }
      }

      res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`);
      res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: totalTokens } })}\n\n`);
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
