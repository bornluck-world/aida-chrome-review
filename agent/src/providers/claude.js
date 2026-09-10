import { subUserAgent } from '../subs/user-agent.js';
import { ProviderError, textEvent, thinkingEvent, doneEvent, errorEvent } from './base.js';
import { accessToken } from '../subs/claude/auth.js';
import { DEFAULT_EFFORT, EFFORTS } from '../subs/claude/constants.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';
import { estimateTokens } from './tokenizer.js';
import { waitFor, retryWaitFor, sleep, tooLong, MAX_ATTEMPTS } from './rate-limit.js';

const SUB_ID = 'claude';

const CLAUDE_ALIASES = {
  fable: 'claude-fable-5-1',
  'claude-fable': 'claude-fable-5-1',
  opus: 'claude-opus-5',
  'claude-opus': 'claude-opus-5',
  sonnet: 'claude-sonnet-4-6',
  'claude-sonnet': 'claude-sonnet-4-6',
  haiku: 'claude-haiku-4-5-20251001',
  'claude-haiku': 'claude-haiku-4-5-20251001',
};

function toWireModel(id) {
  return CLAUDE_ALIASES[id] || id;
}

/**
 * The contract's tool choice on Anthropic's wire.
 *
 * Four spellings for the same four intentions; naming a tool is `type: 'tool'`
 * with the name beside it rather than a type of its own.
 */
function toAnthropicToolChoice(choice) {
  if (choice === 'any') return { type: 'any' };
  if (choice === 'none') return { type: 'none' };
  if (choice && typeof choice === 'object' && choice.name) return { type: 'tool', name: choice.name };
  return { type: 'auto' };
}

export function createClaudeSubProvider({ name = SUB_ID, config = {} } = {}) {
  const home = config.home;
  const storeOpts = home ? { home } : {};
  let active = typeof config.model === 'string' ? config.model : null;

  const connected = () => Boolean(readSub(SUB_ID, storeOpts));
  const offered = () => subSelection(SUB_ID, storeOpts);

  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? 'claude-haiku-4-5-20251001';
  }

  function currentEffort() {
    return config.effort ?? subEffort(SUB_ID, { ...storeOpts, fallback: DEFAULT_EFFORT });
  }

  const limitsNow = () => subLimits(SUB_ID, currentModel(), storeOpts) ?? {};

  function describe({ maxTokens = null, effort: reqEffort = null } = {}) {
    const stated = limitsNow();
    const effort = reqEffort ?? currentEffort();
    return {
      model: currentModel(),
      maxOutputTokens: maxTokens ?? config.maxTokens ?? stated.maxOutputTokens ?? 8192,
      stream: true,
      effort: effort && effort !== 'none' ? effort : null,
      thinking: 'adaptive',
      temperature: config.temperature ?? 0.7,
      contextSize: null,
    };
  }

  function count(text) {
    return estimateTokens(text);
  }

  async function* stream({ messages = [], system, tools, toolChoice, effort: turnEffort, signal, model: reqModel, maxTokens, temperature, thinkingBudget } = {}) {
    if (!connected()) {
      yield errorEvent(new ProviderError('not_connected', 'Not signed in to Claude — connect it on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = await accessToken({ home });
    } catch (err) {
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message));
      return;
    }

    const model = toWireModel(reqModel || currentModel());
    function formatClaudeContent(content) {
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content.map((part) => {
          if (part?.type === 'image' && part?.data) {
            return {
              type: 'image',
              source: {
                type: 'base64',
                media_type: part.mediaType || 'image/png',
                data: part.data,
              },
            };
          }
          // An image given as a URL stays one. This wire fetches it itself, so
          // nothing has to be downloaded here to pass it on.
          if (part?.type === 'image' && part?.url) {
            return { type: 'image', source: { type: 'url', url: part.url } };
          }
          if (part?.type === 'text') return { type: 'text', text: part.text };
          return part;
        });
      }
      return String(content ?? '');
    }

    const formatted = messages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: formatClaudeContent(m.content),
    }));

    const effort = turnEffort ?? currentEffort();
    const isApiKey = Boolean(token.startsWith('sk-ant-api'));
    let effectiveSystem = system;
    if (!isApiKey) {
      const BILLING_HEADER = 'x-anthropic-billing-header: cc_version=2.1.261.a78; cc_entrypoint=sdk-cli;';
      if (!system) {
        effectiveSystem = BILLING_HEADER;
      } else if (typeof system === 'string') {
        if (!system.includes('x-anthropic-billing-header')) {
          effectiveSystem = `${BILLING_HEADER}\n${system}`;
        }
      } else if (Array.isArray(system)) {
        const hasBilling = system.some((item) => typeof item?.text === 'string' && item.text.includes('x-anthropic-billing-header'));
        if (!hasBilling) {
          effectiveSystem = [{ type: 'text', text: BILLING_HEADER }, ...system];
        }
      }
    }

    const reqBody = {
      model,
      messages: formatted,
      max_tokens: maxTokens ?? describe().maxOutputTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      stream: true,
      ...(effectiveSystem ? { system: effectiveSystem } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(tools?.length && toolChoice ? { tool_choice: toAnthropicToolChoice(toolChoice) } : {}),
    };
    const headers = {
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    };
    if (isApiKey) {
      headers['x-api-key'] = token;
    } else {
      headers['authorization'] = `Bearer ${token}`;
      headers['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20';
      headers['user-agent'] = subUserAgent(SUB_ID, { config, home });
    }

    if (thinkingBudget || (effort && effort !== 'none')) {
      const budgetMap = {
        low: 1024,
        medium: 2048,
        high: 4096,
        xhigh: 8192,
        max: 16384,
      };
      // A stated budget wins over the rung. This wire takes the number, and the
      // rung is only ever this layer's approximation of one — a caller asking
      // for 32k that arrives as `medium` is handed 2048, a sixteenth of what it
      // asked for, with nothing anywhere reporting the cut.
      const budget = Number.isFinite(thinkingBudget) && thinkingBudget > 0
        ? Math.floor(thinkingBudget)
        : (budgetMap[effort] ?? 2048);
      reqBody.thinking = { type: 'enabled', budget_tokens: budget };
      if (reqBody.max_tokens <= budget) {
        reqBody.max_tokens = budget + 2048;
      }
    }

    let res;
    let fallbackUsed = false;
    let attemptedModel = model;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        const endpointUrl = isApiKey ? 'https://api.anthropic.com/v1/messages' : 'https://api.anthropic.com/v1/messages?beta=true';
        res = await fetch(endpointUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqBody),
          signal,
        });
      } catch (err) {
        if (signal?.aborted) { yield doneEvent('aborted'); return; }
        yield errorEvent(new ProviderError('connection_failed', err.message));
        return;
      }

      // If 401 token revoked/expired, refresh token and retry turn once
      if (res.status === 401 && attempt === 0 && !isApiKey) {
        try {
          const freshToken = await accessToken({ home, forceRefresh: true });
          if (freshToken && freshToken !== token) {
            token = freshToken;
            headers['authorization'] = `Bearer ${freshToken}`;
            continue;
          }
        } catch {}
      }

      if (res.ok) break;

      // Rate limit or server overload (429 / 529): wait according to server guidance or ladder
      if (res.status === 429 || res.status === 529) {
        const wait = waitFor(res, attempt);
        if (wait && attempt < MAX_ATTEMPTS - 1) {
          yield { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated };
          try {
            await sleep(wait.ms, signal);
            continue;
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }

        // If rate limit persists on primary model, fallback to Haiku
        if (attemptedModel !== 'claude-haiku-4-5-20251001' && !fallbackUsed) {
          fallbackUsed = true;
          attemptedModel = 'claude-haiku-4-5-20251001';
          reqBody.model = attemptedModel;
          const haikuMax = subLimits(SUB_ID, attemptedModel, storeOpts)?.maxOutputTokens ?? 64000;
          if (reqBody.max_tokens > haikuMax) {
            reqBody.max_tokens = haikuMax;
          }
          attempt = -1; // reset attempts for fallback model
          continue;
        }
      }

      // 5xx transient server errors
      if (res.status >= 500 && attempt < MAX_ATTEMPTS - 1) {
        const retryWait = retryWaitFor(res, attempt);
        if (retryWait) {
          yield { type: 'retrying', status: res.status, attempt: attempt + 1, waitMs: retryWait.ms };
          try {
            await sleep(retryWait.ms, signal);
            continue;
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }
      }

      break;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let friendlyMessage = `Anthropic: HTTP ${res.status} ${text.slice(0, 200)}`;
      if (res.status === 429) {
        friendlyMessage = `Anthropic: HTTP 429 Rate Limit on ${model}. Frontier models (Sonnet/Opus) are currently capacity-limited on your Claude Pro tier. Switch to Claude Haiku or retry later.`;
      }
      yield errorEvent(new ProviderError('backend_error', friendlyMessage));
      return;
    }

    if (fallbackUsed) {
      yield textEvent(`*[Anthropic capacity limit on ${model} - fell back to Claude Haiku 4.5]*\n\n`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const contentBlocks = [];
    let currentBlock = null;
    let stopReason = 'end_turn';
    let usage = { input_tokens: 0, output_tokens: 0, reported: false };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          try {
            const data = JSON.parse(trimmed.slice(6));
            if (data.type === 'message_start') {
              if (data.message?.usage) {
                const u = data.message.usage;
                if (Number.isFinite(u.input_tokens)) usage.input_tokens = u.input_tokens;
                if (Number.isFinite(u.output_tokens)) usage.output_tokens = u.output_tokens;
                if (Number.isFinite(u.cache_creation_input_tokens)) usage.cache_creation_input_tokens = u.cache_creation_input_tokens;
                if (Number.isFinite(u.cache_read_input_tokens)) usage.cache_read_input_tokens = u.cache_read_input_tokens;
                usage.reported = true;
              }
            } else if (data.type === 'content_block_start') {
              if (data.content_block?.type === 'tool_use') {
                currentBlock = {
                  type: 'tool_use',
                  id: data.content_block.id,
                  name: data.content_block.name,
                  inputJson: '',
                };
              } else if (data.content_block?.type === 'text') {
                currentBlock = { type: 'text', text: data.content_block.text ?? '' };
              } else if (data.content_block?.type === 'thinking') {
                currentBlock = {
                  type: 'thinking',
                  thinking: data.content_block.thinking ?? '',
                  signature: data.content_block.signature ?? '',
                };
              }
            } else if (data.type === 'content_block_delta') {
              if (data.delta?.type === 'text_delta' || data.delta?.text) {
                const text = data.delta.text ?? '';
                if (currentBlock && currentBlock.type === 'text') {
                  currentBlock.text += text;
                }
                yield textEvent(text);
              } else if (data.delta?.type === 'thinking_delta' || data.delta?.thinking) {
                const thinking = data.delta.thinking ?? '';
                if (currentBlock && currentBlock.type === 'thinking') {
                  currentBlock.thinking += thinking;
                }
                yield thinkingEvent(thinking);
              } else if (data.delta?.type === 'signature_delta' || data.delta?.signature) {
                const sig = data.delta.signature ?? '';
                if (currentBlock && currentBlock.type === 'thinking') {
                  currentBlock.signature = (currentBlock.signature || '') + sig;
                }
              } else if (data.delta?.type === 'input_json_delta' || data.delta?.partial_json) {
                if (currentBlock && currentBlock.type === 'tool_use') {
                  currentBlock.inputJson += (data.delta.partial_json ?? '');
                }
              }
            } else if (data.type === 'content_block_stop') {
              if (currentBlock) {
                if (currentBlock.type === 'tool_use') {
                  let input = {};
                  try {
                    input = currentBlock.inputJson ? JSON.parse(currentBlock.inputJson) : {};
                  } catch {
                    input = {};
                  }
                  const block = {
                    type: 'tool_use',
                    id: currentBlock.id,
                    name: currentBlock.name,
                    input,
                  };
                  contentBlocks.push(block);
                  yield { type: 'tool_use', id: block.id, name: block.name, input: block.input };
                } else if (currentBlock.type === 'text') {
                  contentBlocks.push({ type: 'text', text: currentBlock.text });
                } else if (currentBlock.type === 'thinking') {
                  const block = {
                    type: 'thinking',
                    thinking: currentBlock.thinking,
                  };
                  if (currentBlock.signature) {
                    block.signature = currentBlock.signature;
                  }
                  contentBlocks.push(block);
                }
                currentBlock = null;
              }
            } else if (data.type === 'message_delta') {
              if (data.delta?.stop_reason) {
                stopReason = data.delta.stop_reason;
              }
              if (data.usage) {
                if (Number.isFinite(data.usage.output_tokens)) usage.output_tokens = data.usage.output_tokens;
                if (Number.isFinite(data.usage.input_tokens)) usage.input_tokens = data.usage.input_tokens;
                usage.reported = true;
              }
            }
          } catch {}
        }
      }
      const finalUsage = usage.reported
        ? {
            prompt_tokens: usage.input_tokens,
            completion_tokens: usage.output_tokens,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            ...(usage.cache_creation_input_tokens ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}),
            ...(usage.cache_read_input_tokens ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}),
          }
        : null;
      yield { ...doneEvent(stopReason, finalUsage), content: contentBlocks };
    } catch (err) {
      if (signal?.aborted) { yield doneEvent('aborted'); return; }
      yield errorEvent(new ProviderError('connection_failed', err.message));
    } finally {
      reader.releaseLock();
    }
  }

  async function test() {
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Claude.' };
    try {
      await accessToken({ home });
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err.code ?? 'oauth_failed', detail: err.message };
    }
  }

  function setModel(next) {
    active = next;
    return { name, model: next, changed: true };
  }

  return {
    name,
    type: 'claude',
    supportsTools: true,
    count,
    get model() { return currentModel(); },
    get contextTokens() { return limitsNow().contextTokens ?? 200000; },
    get models() {
      return offered().map((id) => ({ id, vendor: 'anthropic', contextTokens: subLimits(SUB_ID, id, storeOpts)?.contextTokens }));
    },
    // Whether this subscription can answer at all. `currentModel()` falls back
    // to a hard-coded id when nothing is ticked, so a signed-out subscription
    // still reports a model and was offered as a choice that could only fail —
    // the surfaces need to be able to tell those apart.
    get connected() { return connected(); },
    // The same shape `openai-compat` publishes, so a surface draws one effort
    // control for both kinds. A subscription's rung is per subscription rather
    // than per model, which is why there is no `byModel` here.
    get options() { return { efforts: EFFORTS, effort: currentEffort() }; },
    describe,
    stream,
    test,
    setModel,
  };
}
