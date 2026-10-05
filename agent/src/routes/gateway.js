import { Router } from 'express';
import { log } from '../logger.js';

/**
 * The two wires a coding client speaks, served from AIDA's own providers.
 *
 * `/v1/messages` is Anthropic's, for Claude Code; `/v1/responses` is OpenAI's,
 * for Codex. Both are translations rather than proxies: a request arrives in
 * one vendor's shape, is normalised to the provider contract, and the reply is
 * put back into that same vendor's shape — which is the only reason a
 * subscription bought for one client can answer another.
 *
 * Streaming is opt-in on both, as it is on both real APIs. A body with no
 * `stream: true` gets one JSON document.
 */

const ANTHROPIC_STOP_REASONS = new Set([
  'end_turn', 'max_tokens', 'stop_sequence', 'tool_use', 'pause_turn', 'refusal',
]);

// The provider contract's stop reasons are not the Anthropic wire's. `aborted`
// is ours alone, and a relayed tool call is only visible from having relayed
// one — a provider that runs its own tool loop finishes as `end_turn` and is
// telling the truth about itself, not about what the client is being handed.
function anthropicStopReason(stopReason, sawToolUse) {
  if (sawToolUse) return 'tool_use';
  return ANTHROPIC_STOP_REASONS.has(stopReason) ? stopReason : 'end_turn';
}

// Usage arrives in whichever dialect the provider speaks: claude.js reports
// both pairs, everything else only the OpenAI one. Reading a single pair meant
// a real count was there and went unread, which is worse than not having it —
// the estimate it fell back to (text length / 4) looks like a measurement.
//
// The two dialects also disagree about what the input count *is*. Anthropic's
// `input_tokens` is the uncached part only, and a client adds the cache reads
// and writes to it for the whole prompt; OpenAI's `prompt_tokens` is already
// the whole prompt, with the cached part a breakdown inside it. Copied across
// as it was, a cached OpenRouter turn reached Claude Code counted twice.
function anthropicUsage(usage) {
  if (!usage) return { input_tokens: 0, output_tokens: 0 };
  const cacheRead = Number.isFinite(usage.cache_read_input_tokens) ? usage.cache_read_input_tokens : 0;
  const cacheWrite = Number.isFinite(usage.cache_creation_input_tokens) ? usage.cache_creation_input_tokens : 0;
  const input = usage.input_tokens
    ?? (Number.isFinite(usage.prompt_tokens) ? Math.max(0, usage.prompt_tokens - cacheRead - cacheWrite) : 0);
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

/** The same numbers under the names the Responses wire uses. */
// The Responses wire counts like OpenAI: `input_tokens` is the whole prompt,
// and the cached part is a breakdown inside it.
function responsesUsage(usage) {
  const a = anthropicUsage(usage);
  const cached = a.cache_read_input_tokens ?? 0;
  const input = a.input_tokens + cached + (a.cache_creation_input_tokens ?? 0);
  return {
    input_tokens: input,
    ...(cached ? { input_tokens_details: { cached_tokens: cached } } : {}),
    output_tokens: a.output_tokens,
    total_tokens: input + a.output_tokens,
  };
}

/**
 * Either wire's `tool_choice`, as the contract spells it.
 *
 * Anthropic sends an object with a `type`; OpenAI sends a bare string, or an
 * object when naming a function. Both mean the same four things, and the
 * adapters put them back into their own vendor's spelling.
 */
function toContractToolChoice(raw) {
  if (!raw) return undefined;
  if (typeof raw === 'string') {
    if (raw === 'required') return 'any';
    if (raw === 'none' || raw === 'auto') return raw;
    return undefined;
  }
  if (typeof raw === 'object') {
    // Anthropic: {type:'tool', name}. OpenAI: {type:'function', name} or
    // {type:'function', function:{name}}.
    const named = raw.name ?? raw.function?.name;
    if (named) return { name: named };
    if (raw.type === 'any') return 'any';
    if (raw.type === 'none') return 'none';
    if (raw.type === 'auto') return 'auto';
  }
  return undefined;
}

/**
 * The Responses wire's `input`, as contract messages.
 *
 * Three shapes arrive here and only one of them used to survive. `input` may
 * legally be a bare string — the shorthand every quickstart uses — and the
 * array form carries more than messages: a client that ran a tool sends back
 * `function_call` and `function_call_output` items, which have no role at all.
 * Mapping those as messages turned each into an empty `user` turn, so the model
 * was shown a blank where its own tool's output should have been and reissued
 * the same call.
 */
function messagesFromResponsesInput(input) {
  if (typeof input === 'string') return [{ role: 'user', content: input }];
  if (!Array.isArray(input)) return [];

  const messages = [];
  /** Tool traffic attaches to the message before it, or opens one if there is none. */
  const carry = (item) => {
    if (!messages.length) messages.push({ role: 'user', content: '', items: [] });
    const last = messages[messages.length - 1];
    (last.items ??= []).push(item);
  };

  for (const entry of input) {
    if (entry?.type === 'function_call') {
      carry({
        type: 'function_call',
        id: entry.id,
        callId: entry.call_id ?? entry.id,
        name: entry.name,
        arguments: typeof entry.arguments === 'string' ? entry.arguments : JSON.stringify(entry.arguments ?? {}),
      });
      continue;
    }
    if (entry?.type === 'function_call_output') {
      carry({
        type: 'function_call_output',
        callId: entry.call_id ?? entry.id,
        output: typeof entry.output === 'string' ? entry.output : JSON.stringify(entry.output ?? ''),
      });
      continue;
    }

    const role = entry?.role === 'assistant' || entry?.role === 'developer' || entry?.role === 'system'
      ? entry.role
      : 'user';
    messages.push({ role, content: contentFromParts(entry?.content) });
  }
  return messages;
}

/**
 * Every part of a content list, not the first one.
 *
 * `content?.[0]?.text` dropped a second paragraph and every image silently.
 * Parts are handed on in the contract's own shape — `{type:'text'}` and
 * `{type:'image'}` — because that is what the adapters already translate.
 */
function contentFromParts(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  const parts = [];
  for (const part of content) {
    if (typeof part === 'string') { parts.push({ type: 'text', text: part }); continue; }
    if (part?.type === 'input_image' || part?.type === 'image') {
      const url = typeof part.image_url === 'string' ? part.image_url : (part.image_url?.url ?? part.url);
      const match = typeof url === 'string' ? url.match(/^data:([^;]+);base64,(.*)$/) : null;
      if (match) { parts.push({ type: 'image', mediaType: match[1], data: match[2] }); continue; }
      if (part.data) { parts.push({ type: 'image', mediaType: part.mediaType ?? 'image/png', data: part.data }); continue; }
      // An ordinary URL, which every one of these wires takes natively. It is
      // passed on rather than fetched: downloading it here would make a
      // localhost service that also runs shell commands fetch arbitrary URLs on
      // a caller's say-so, and none of the adapters need the bytes.
      if (typeof url === 'string' && url) { parts.push({ type: 'image', url, mediaType: part.mediaType ?? null }); continue; }
      continue;
    }
    if (typeof part?.text === 'string') parts.push({ type: 'text', text: part.text });
  }
  // One text part is a string, because that is the cheaper shape for every
  // adapter and the overwhelmingly common case.
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text;
  return parts;
}

export function gatewayRoutes(ctx) {
  const router = Router();

  /** Whichever provider is the closest match for the model that was asked for. */
  function providerFor(model, preferred) {
    try {
      if (preferred && ctx.providers.all().some((p) => p.name === preferred)) {
        return ctx.providers.resolve(preferred);
      }
      if (ctx.providers.all().some((p) => p.name === 'antigravity')) {
        return ctx.providers.resolve('antigravity');
      }
      return ctx.providers.default;
    } catch {
      return ctx.providers.default;
    }
  }

  // 1. Anthropic Messages API wire (Claude Code)
  router.post('/v1/messages', async (req, res) => {
    const body = req.body || {};
    const model = body.model || 'gemini-3.8-flash-high';
    // Both real APIs default to a single document; streaming is what you opt
    // into. A body that says nothing is not asking for SSE.
    const streaming = body.stream === true;
    log.info('gateway_messages_turn', { model, streaming });

    const write = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    if (streaming) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      });
    }

    const messageId = 'msg_' + Date.now();

    // The blocks, built the same way whether or not anyone is watching them
    // arrive: streaming writes each frame as it lands, and the non-streaming
    // reply is this list. One loop, so the two cannot drift.
    const blocks = [];
    let open = null;              // index of the block currently open, if any
    let sawToolUse = false;
    let stopReason = null;
    let usage = null;

    // Thinking is relayed only when the request asked for it. The wire produces
    // thinking blocks solely under `thinking`, so a client that did not ask has
    // no reason to expect the block type — and several providers here reason
    // whether or not anyone requested it.
    const wantsThinking = Boolean(body.thinking);

    const closeBlock = () => {
      if (open === null) return;
      if (streaming) write('content_block_stop', { type: 'content_block_stop', index: open });
      open = null;
    };
    const openBlock = (block) => {
      closeBlock();
      blocks.push(block);
      open = blocks.length - 1;
      if (streaming) {
        const start = block.type === 'tool_use'
          ? { type: 'tool_use', id: block.id, name: block.name, input: {} }
          : (block.type === 'thinking' ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' });
        write('content_block_start', { type: 'content_block_start', index: open, content_block: start });
      }
    };
    const delta = (d) => {
      if (streaming) write('content_block_delta', { type: 'content_block_delta', index: open, delta: d });
    };

    if (streaming) {
      write('message_start', {
        type: 'message_start',
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      });
    }

    try {
      const provider = providerFor(model, model.startsWith('claude-') ? 'claude' : null);

      for await (const event of provider.stream({
        model,
        messages: body.messages || [{ role: 'user', content: 'hello' }],
        system: body.system,
        maxTokens: body.max_tokens,
        temperature: body.temperature,
        tools: body.tools,
        toolChoice: toContractToolChoice(body.tool_choice),
        // The number the caller actually asked for, not a rung standing in for
        // it: claude.js takes a budget directly, and the round trip through six
        // named levels turned every request into 2,048 tokens.
        thinkingBudget: body.thinking?.budget_tokens,
        effort: body.effort,
        signal: req.signal,
      })) {
        if (event.type === 'error') {
          const detail = { type: 'api_error', message: event.message || 'Provider error' };
          if (streaming) {
            write('error', { type: 'error', error: detail });
            res.end();
          } else {
            res.status(502).json({ type: 'error', error: detail });
          }
          return;
        }
        if (event.type === 'text' && event.text) {
          if (blocks[open]?.type !== 'text') openBlock({ type: 'text', text: '' });
          blocks[open].text += event.text;
          delta({ type: 'text_delta', text: event.text });
        } else if (event.type === 'thinking' && event.text && wantsThinking) {
          if (blocks[open]?.type !== 'thinking') openBlock({ type: 'thinking', thinking: '' });
          blocks[open].thinking += event.text;
          delta({ type: 'thinking_delta', thinking: event.text });
        } else if (event.type === 'tool_use') {
          // One whole block per call: the provider hands over the input already
          // parsed, so there is no partial JSON to stream. The client still
          // needs the delta — `input` on content_block_start is always `{}`,
          // and a reader that trusted it would run every tool with no arguments.
          openBlock({ type: 'tool_use', id: event.id, name: event.name, input: event.input ?? {} });
          delta({ type: 'input_json_delta', partial_json: JSON.stringify(event.input ?? {}) });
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
      // than as empty. Opened through the same helper so the streaming path
      // gets the frames too, rather than only the JSON path getting the block.
      if (blocks.length === 0) {
        openBlock({ type: 'text', text: '' });
        closeBlock();
      }

      const finalStop = anthropicStopReason(stopReason, sawToolUse);
      const finalUsage = anthropicUsage(usage);

      if (!streaming) {
        res.json({
          id: messageId,
          type: 'message',
          role: 'assistant',
          model,
          content: blocks,
          stop_reason: finalStop,
          stop_sequence: null,
          usage: finalUsage,
        });
        return;
      }

      write('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: finalStop, stop_sequence: null },
        usage: finalUsage,
      });
      write('message_stop', { type: 'message_stop' });
      res.end();
    } catch (err) {
      log.error('gateway_messages_failed', { error: err.message });
      const detail = { type: 'api_error', message: err.message };
      if (streaming) {
        write('error', { type: 'error', error: detail });
        res.end();
      } else if (!res.headersSent) {
        res.status(502).json({ type: 'error', error: detail });
      } else {
        res.end();
      }
    }
  });

  // 2. OpenAI Responses API wire (Codex)
  router.post('/v1/responses', async (req, res) => {
    const body = req.body || {};
    const model = body.model || 'gpt-5.6-turbo';
    const streaming = body.stream === true;
    log.info('gateway_responses_turn', { model, streaming });

    const write = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    if (streaming) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      });
    }

    const respId = 'resp_' + Date.now();
    const msgId = 'msg_' + Date.now();

    // Output items, in the order they were produced. The message is opened
    // lazily like the Anthropic blocks are: a turn that is a tool call and no
    // prose should not ship an empty message item before it.
    const output = [];
    // The message currently being written, if any: its index in `output`, its
    // own id, and the text so far. A turn can produce more than one — prose,
    // a tool call, then more prose — and each is its own item on this wire.
    let message = null;
    let messageCount = 0;
    let stopReason = null;
    let usage = null;
    let calls = 0;

    const responseObject = (status, extra = {}) => ({
      id: respId,
      object: 'response',
      status,
      model,
      output,
      ...(usage ? { usage: responsesUsage(usage) } : {}),
      ...extra,
    });

    /** A failure is the response object, in a failed state — not a bare error. */
    const fail = (error, httpStatus = 502) => {
      if (streaming) {
        write('response.failed', { type: 'response.failed', response: responseObject('failed', { error }) });
        res.end();
      } else if (!res.headersSent) {
        res.status(httpStatus).json({ error });
      } else {
        res.end();
      }
    };

    if (streaming) {
      write('response.created', { type: 'response.created', response: responseObject('in_progress') });
    }

    try {
      const looksOpenAi = model.startsWith('gpt-') || model.startsWith('o1') || model.startsWith('o3');
      const provider = providerFor(model, looksOpenAi ? 'codex' : null);

      const messages = messagesFromResponsesInput(body.input);
      const system = body.instructions || body.system;

      const openMessage = () => {
        if (message) return;
        // A fresh id per item. Reusing one across two message items would give
        // a client two different pieces of content under the same identity.
        const id = messageCount === 0 ? msgId : `${msgId}_${messageCount}`;
        messageCount += 1;
        output.push({ id, type: 'message', status: 'in_progress', role: 'assistant', content: [] });
        message = { index: output.length - 1, id, text: '' };
        if (streaming) {
          write('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: message.index,
            item: { id, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
          });
          write('response.content_part.added', {
            type: 'response.content_part.added',
            item_id: id,
            output_index: message.index,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
          });
        }
      };

      /**
       * Finish the open message item.
       *
       * Called before a tool call opens its own item and again at the end, so
       * the output array reads in the order things were produced. Recomputing
       * an index at delta time — `output.length - 1` — was right only while the
       * message happened to be last, so on text → call → text the later deltas
       * addressed the function call instead.
       */
      const closeMessage = () => {
        if (!message) return;
        const { index, id, text } = message;
        output[index] = {
          id,
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text, annotations: [] }],
        };
        if (streaming) {
          write('response.output_text.done', {
            type: 'response.output_text.done',
            item_id: id,
            output_index: index,
            content_index: 0,
            text,
          });
          write('response.content_part.done', {
            type: 'response.content_part.done',
            item_id: id,
            output_index: index,
            content_index: 0,
            part: { type: 'output_text', text, annotations: [] },
          });
          write('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: index,
            item: output[index],
          });
        }
        message = null;
      };

      for await (const event of provider.stream({
        model,
        messages: messages.length ? messages : [{ role: 'user', content: 'hello' }],
        system,
        maxTokens: body.max_output_tokens || body.max_tokens,
        temperature: body.temperature,
        tools: body.tools,
        toolChoice: toContractToolChoice(body.tool_choice),
        effort: body.reasoning?.effort || body.effort,
        signal: req.signal,
      })) {
        if (event.type === 'error') {
          fail({ code: event.code ?? 'provider_error', message: event.message || 'Provider error' });
          return;
        }
        if (event.type === 'text' && event.text) {
          openMessage();
          message.text += event.text;
          if (streaming) {
            write('response.output_text.delta', {
              type: 'response.output_text.delta',
              item_id: message.id,
              output_index: message.index,
              content_index: 0,
              delta: event.text,
            });
          }
        } else if (event.type === 'tool_use') {
          // A relayed call is its own output item, exactly as the real wire
          // reports one: added, its arguments, then done. The client runs it
          // and comes back with a `function_call_output` in the next request.
          calls += 1;
          // Whatever prose came before this is a finished item: the call goes
          // after it, and any prose after the call is an item of its own.
          closeMessage();
          const args = typeof event.arguments === 'string'
            ? event.arguments
            : JSON.stringify(event.input ?? {});
          const callId = event.callId ?? event.id;
          const item = {
            id: event.id ?? callId,
            type: 'function_call',
            status: 'completed',
            call_id: callId,
            name: event.name,
            arguments: args,
          };
          output.push(item);
          if (streaming) {
            const index = output.length - 1;
            write('response.output_item.added', {
              type: 'response.output_item.added',
              output_index: index,
              item: { ...item, status: 'in_progress', arguments: '' },
            });
            write('response.function_call_arguments.delta', {
              type: 'response.function_call_arguments.delta',
              item_id: item.id,
              output_index: index,
              delta: args,
            });
            write('response.function_call_arguments.done', {
              type: 'response.function_call_arguments.done',
              item_id: item.id,
              output_index: index,
              arguments: args,
            });
            write('response.output_item.done', {
              type: 'response.output_item.done',
              output_index: index,
              item,
            });
          }
        } else if (event.type === 'done') {
          stopReason = event.stopReason ?? stopReason;
          usage = event.usage ?? usage;
        }
      }

      closeMessage();

      /*
       * A response carrying tool calls is *completed*.
       *
       * `requires_action` is the Assistants API's word for a run waiting on its
       * caller; this wire has no such status — `completed`, `failed`,
       * `in_progress`, `incomplete`, `cancelled`, `queued` — and a response
       * holding `function_call` items finishes normally. The client runs them
       * and opens a new request carrying the outputs, which is why nothing here
       * needs to stay open to wait for it.
       *
       * `incomplete` is for a turn that stopped before it was done, which is
       * the one case that was being reported as finished: a reply cut at the
       * token cap looked exactly like a reply that had said everything.
       */
      const cutShort = stopReason === 'max_tokens';
      const status = cutShort ? 'incomplete' : 'completed';
      const done = responseObject(status, cutShort
        ? { incomplete_details: { reason: 'max_output_tokens' } }
        : {});

      if (!streaming) {
        res.json(done);
        return;
      }
      write(status === 'completed' ? 'response.completed' : 'response.incomplete', {
        type: status === 'completed' ? 'response.completed' : 'response.incomplete',
        response: done,
      });
      res.end();
    } catch (err) {
      log.error('gateway_responses_failed', { error: err.message });
      fail({ code: err?.code ?? 'gateway_error', message: err.message });
    }
  });

  return router;
}
