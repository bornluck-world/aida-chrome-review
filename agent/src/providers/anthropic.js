import Anthropic from '@anthropic-ai/sdk';
import { anthropicToolResult, flatten } from './content.js';
import {
  ProviderError, textEvent, thinkingEvent, doneEvent, retryableStatus, describeHttpError,
} from './base.js';
import {
  waitFor, retryWaitFor, overloadWaitFor, sleep, OVERLOAD_ATTEMPTS, OVERLOAD_STATUSES, attemptsFor,
} from './rate-limit.js';

const DEFAULT_MODEL = 'claude-opus-5';
// Streaming, so HTTP timeouts aren't the constraint — give the model room.
const DEFAULT_MAX_TOKENS = 64_000;
const DEFAULT_EFFORT = 'high';

/**
 * Anthropic adapter — the reference implementation of the provider contract,
 * built on the official SDK rather than raw HTTP so tool use, prompt caching,
 * and typed events stay available as later phases need them.
 */
export function createAnthropicProvider({ name, config, apiKey }) {
  if (!apiKey) {
    throw new ProviderError('missing_api_key', `${name}: set ANTHROPIC_API_KEY`);
  }

  const model = config.model ?? DEFAULT_MODEL;
  /*
   * `maxRetries: 0` because this adapter does its own.
   *
   * The SDK retries 408/409/429/5xx twice on a schedule of its own, and
   * silently — so the two adapters behaved differently, the panel could not
   * say a turn was being retried, and nothing in the tests knew either way.
   * One mechanism, in `attempts()` below, visible on both paths.
   */
  const client = new Anthropic({ apiKey, maxRetries: 0 });

  /**
   * The house content shape, in Anthropic's.
   *
   * Base64 in a `source` block rather than a data URI — this API takes the
   * media type as its own field, which is why the house shape keeps them apart
   * instead of storing the URI a different vendor happens to want.
   *
   * Assistant turns already carry Anthropic's own block arrays through the tool
   * loop ([D72](../../../SUMMARIZE.md#d72)), so only *our* part arrays are
   * translated: anything whose entries are not house parts is passed untouched.
   */
  function asContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return content;
    // Tool results, with any picture the model asked to see inside (D418).
    if (content.some((part) => part?.type === 'tool_result')) {
      return content.map((part) => (part?.type === 'tool_result' ? anthropicToolResult(part) : part));
    }
    if (!content.every((part) => part?.type === 'text' || part?.type === 'image')) return content;
    return content.map((part) => (part.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.data } }
      : { type: 'text', text: part.text }));
  }

  /**
   * The parameters a turn would be sent with, resolved without sending one.
   *
   * The house shape every adapter answers in, so Overview can render one block
   * rather than a branch per provider — and resolved *here* so the pane shows
   * what the request carries rather than a second guess at it
   * ([D76](../../../SUMMARIZE.md#d76)). `stream` reads it below.
   */
  function describe({ maxTokens = null, effort = null } = {}) {
    return {
      model,
      maxOutputTokens: maxTokens ?? config.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: true,
      effort: effort ?? config.effort ?? DEFAULT_EFFORT,
      // Not a toggle on this family: thinking is always on and always adaptive.
      // Named anyway, because "no thinking field" and "thinking that cannot be
      // turned off" are different facts about a request.
      thinking: 'adaptive · summarized',
      temperature: null,
      contextSize: null,
    };
  }

  async function* stream({ messages, system, tools, maxTokens, effort, signal }) {
    const params = describe({ maxTokens, effort });
    const request = {
      model: params.model,
      max_tokens: params.maxOutputTokens,
      // Adaptive thinking is the current mode; a fixed token budget is
      // rejected on this model family. `summarized` because the panel
      // renders reasoning — the default returns empty thinking blocks,
      // which looks like a long stall before any output appears.
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: params.effort },
      ...(system ? { system } : {}),
      ...(tools?.length ? { tools } : {}),
      messages,
    };

    for (let attempt = 0; ; attempt += 1) {
      let handle;
      // Whether anything has reached the caller. This is the whole condition
      // for retrying: a stream that broke after its first token cannot be
      // asked again without saying that token twice.
      let spoken = false;
      try {
        handle = client.messages.stream(request, { signal });

        for await (const event of handle) {
          if (event.type !== 'content_block_delta') continue;
          spoken = true;
          if (event.delta.type === 'text_delta') yield textEvent(event.delta.text);
          else if (event.delta.type === 'thinking_delta') yield thinkingEvent(event.delta.thinking);
        }

        const final = await handle.finalMessage();

        // Safety classifiers can decline with HTTP 200 and an empty or partial
        // content array. Check stop_reason before trusting content — code that
        // reads content[0] unconditionally breaks here.
        if (final.stop_reason === 'refusal') {
          throw new ProviderError(
            'refusal',
            final.stop_details?.category
              ? `Declined by safety classifier (${final.stop_details.category}).`
              : 'Declined by safety classifier.',
          );
        }

        for (const block of final.content ?? []) {
          if (block.type === 'tool_use') {
            yield { type: 'tool_use', id: block.id, name: block.name, input: block.input };
          }
        }

        // `content` rides along so the caller can replay this turn verbatim
        // when continuing a tool loop — thinking blocks included, which the
        // API requires be echoed back unchanged.
        yield { ...doneEvent(final.stop_reason, final.usage ?? null), content: final.content ?? [] };
        return;
      } catch (err) {
        handle?.abort?.();
        const failure = normalize(err);
        const wait = spoken ? null : nextWait(failure, err, attempt);
        if (!wait) throw failure;

        // The same two events the other adapter emits, for the same reason: a
        // wait nobody can see is indistinguishable from a hang.
        yield failure.code === 'rate_limited'
          ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
          : {
            type: 'retrying',
            status: err?.status ?? 0,
            attempt: attempt + 1,
            waitMs: wait.ms,
            message: failure.message,
          };
        try {
          await sleep(wait.ms, signal);
        } catch {
          throw new ProviderError('aborted', 'Stream aborted.');
        }
      }
    }
  }

  /**
   * How long to wait before asking again, or null for "do not".
   *
   * The ladders are the other adapter's: long for a limit the server described
   * a window for, short for anything else, and whatever `Retry-After` says
   * ahead of both.
   */
  function nextWait(failure, err, attempt) {
    if (!failure.retryable) return null;
    // An overload — 529, 503, or `overloaded_error` inside the stream —
    // waits 5 s, 10 s, 15 s (D457).
    const overloaded = failure.code === 'overloaded';
    if (attempt >= (overloaded ? OVERLOAD_ATTEMPTS : attemptsFor(err?.status)) - 1) return null;
    // The SDK hands its headers back on the error. On a version where they are
    // a plain object rather than a `Headers`, `retryAfterMs` finds no `get`
    // and falls through to the blind wait, which is the right answer anyway.
    const from = { headers: err?.headers };
    if (overloaded) return overloadWaitFor(from, attempt);
    return failure.code === 'rate_limited'
      ? waitFor(from, attempt)
      : retryWaitFor(from, attempt);
  }

  async function test() {
    try {
      // Cheapest possible round trip that still proves auth and model access.
      await client.messages.create({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ok' }],
      });
      return { ok: true };
    } catch (err) {
      const e = normalize(err);
      return { ok: false, detail: e.message, code: e.code };
    }
  }

  return { name, type: 'anthropic', model, supportsTools: true, describe, stream, test };
}

function normalize(err) {
  if (err instanceof ProviderError) return err;
  if (err?.name === 'AbortError') return new ProviderError('aborted', 'Stream aborted.');

  const status = err?.status;
  // The SDK carries the body on the error: `{ type: 'error', error: { type } }`.
  const type = err?.error?.error?.type ?? err?.error?.type;
  if (OVERLOAD_STATUSES.has(status) || type === 'overloaded_error') {
    return new ProviderError('overloaded', `Anthropic is overloaded${typeof status === 'number' ? ` (HTTP ${status})` : ''}.`, { retryable: true });
  }
  if (status === 401) return new ProviderError('unauthorized', 'API key rejected.');
  if (status === 403) return new ProviderError('forbidden', 'API key lacks access to this model.');
  if (status === 404) return new ProviderError('unknown_model', 'Model not found for this key.');
  if (status === 429) return new ProviderError('rate_limited', 'Rate limited.', { retryable: true });
  if (typeof status === 'number') {
    // Through the shared reader, so a Cloudflare page in front of the API
    // reads the same here as it does on the other adapter rather than as the
    // slab of markup the SDK puts in `message`.
    return new ProviderError(
      `http_${status}`,
      describeHttpError(status, err?.message ?? '', err?.headers?.get?.('content-type') ?? ''),
      { retryable: retryableStatus(status) },
    );
  }
  return new ProviderError('connection_failed', err?.message ?? 'Could not reach the provider.', {
    retryable: true,
  });
}

export { DEFAULT_MODEL };
