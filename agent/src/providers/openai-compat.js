import { ProviderError, textEvent, doneEvent, retryableStatus } from './base.js';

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
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const model = config.model ?? 'gpt-4o-mini';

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
  return { name, type: 'openai-compat', model, baseUrl, supportsTools: false, stream, test };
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
