import { ProviderError, textEvent, thinkingEvent, doneEvent, retryableStatus, keyEnvVar } from './base.js';

/**
 * The escape hatch: anything speaking the widely-cloned
 * `POST /v1/chat/completions` SSE shape — self-hosted gateways, local
 * runtimes, internal proxies. One adapter instead of one per vendor.
 *
 * Deliberately raw HTTP: the point is to work against endpoints that only
 * approximate the original API, so depending on a vendor SDK's stricter
 * expectations would defeat it.
 */
export function createOpenAICompatProvider({ name, config, apiKey }) {
  if (!config.baseUrl) {
    throw new ProviderError('missing_base_url', `${name}: baseUrl is required`);
  }
  // Only for endpoints known to require one. A self-hosted gateway on the
  // loopback interface legitimately has no key, and demanding one would break
  // the case this adapter was written for.
  if (config.requiresKey && !apiKey) {
    throw new ProviderError(
      'missing_api_key',
      `${name}: set ${keyEnvVar(name, 'openai-compat')} in the agent's environment, then restart it`,
    );
  }
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  // Mutable, because switching model is a setting rather than a rebuild: an
  // endpoint that serves hundreds of models is the same endpoint whichever one
  // you ask for, so there is nothing to tear down and nothing to reload.
  let model = config.model ?? 'gpt-4o-mini';
  const offered = (config.models ?? []).map((m) => m.id ?? m);

  /**
   * Point this provider at another model, now.
   *
   * A request already in flight is unaffected: `stream` reads `model` once
   * while building its body, so a switch mid-answer cannot change the model
   * halfway through the reply it is already receiving.
   */
  function setModel(next) {
    if (typeof next !== 'string' || !next.trim()) {
      throw new ProviderError('invalid_model', 'model must be a non-empty string');
    }
    // The shortlist is a contract when there is one. Without one — a
    // self-hosted gateway — any name is the caller's business.
    if (offered.length && !offered.includes(next)) {
      throw new ProviderError('model_not_offered', `${name} does not offer "${next}".`);
    }
    const changed = next !== model;
    model = next;
    return { name, model, changed };
  }

  async function call(body, signal) {
    const headers = { 'content-type': 'application/json', ...(config.headers ?? {}) };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    let res;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new ProviderError('aborted', 'Stream aborted.');
      throw new ProviderError('connection_failed', `Could not reach ${baseUrl}.`, { retryable: true });
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new ProviderError(`http_${res.status}`, trim(detail) || `HTTP ${res.status}`, {
        retryable: retryableStatus(res.status),
      });
    }
    return res;
  }

  async function* stream({ messages, system, maxTokens, signal }) {
    const res = await call(
      {
        model,
        stream: true,
        max_tokens: maxTokens ?? config.maxTokens ?? 4096,
        messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
      },
      signal,
    );

    let finishReason = null;
    let usage = null;

    for await (const payload of parseSSE(res.body)) {
      if (payload === '[DONE]') break;
      let chunk;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue; // a partial or non-JSON keepalive line
      }

      // `usage` may ride on the final chunk when the server supports it.
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      // Reasoning models on this dialect put their thinking in a second field
      // beside `content` — Agnes calls it `reasoning_content`, others
      // `reasoning`. Dropping it makes a model that thinks before answering
      // look like one that stalled, which is exactly how the local Qwen
      // adapter appeared to return nothing.
      const thinking = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
      if (thinking) yield thinkingEvent(thinking);
      const text = choice.delta?.content;
      if (text) yield textEvent(text);
    }

    yield doneEvent(finishReason ?? 'end_turn', usage);
  }

  async function test() {
    try {
      await call({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] });
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: err.message, code: err.code };
    }
  }

  // Tool use is not mapped onto this API's function-calling shape yet, so the
  // chat route must not offer tools to it — a model handed tools by an adapter
  // that drops them describes commands in prose instead of calling anything.
  // See PLAN.md open question 5.
  return {
    name,
    type: 'openai-compat',
    // A getter, not a snapshot: `setModel` changes what this provider talks
    // to, and a plain property would have frozen the value taken at startup —
    // leaving `/providers` reporting the old model forever after a switch.
    get model() {
      return model;
    },
    // The shortlist this provider offers, when it has one. A router serves
    // hundreds of models; the picker shows the few that were chosen.
    models: config.models ?? null,
    baseUrl,
    supportsTools: false,
    setModel,
    stream,
    test,
  };
}

/**
 * Minimal SSE frame parser. Buffers across chunk boundaries — a `data:` line
 * is not guaranteed to arrive whole, and splitting mid-frame is the classic
 * way to lose tokens.
 */
async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trim();
}

function trim(text) {
  return typeof text === 'string' ? text.slice(0, 300) : '';
}
