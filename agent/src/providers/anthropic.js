import Anthropic from '@anthropic-ai/sdk';
import { flatten } from './content.js';
import { ProviderError, textEvent, thinkingEvent, doneEvent, retryableStatus } from './base.js';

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
  const client = new Anthropic({ apiKey });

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
    let handle;
    try {
      handle = client.messages.stream(
        {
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
        },
        { signal },
      );

      for await (const event of handle) {
        if (event.type !== 'content_block_delta') continue;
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

      // `content` rides along so the caller can replay this turn verbatim when
      // continuing a tool loop — thinking blocks included, which the API
      // requires be echoed back unchanged.
      yield { ...doneEvent(final.stop_reason, final.usage ?? null), content: final.content ?? [] };
    } catch (err) {
      handle?.abort?.();
      throw normalize(err);
    }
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
  if (status === 401) return new ProviderError('unauthorized', 'API key rejected.');
  if (status === 403) return new ProviderError('forbidden', 'API key lacks access to this model.');
  if (status === 404) return new ProviderError('unknown_model', 'Model not found for this key.');
  if (status === 429) return new ProviderError('rate_limited', 'Rate limited.', { retryable: true });
  if (typeof status === 'number') {
    return new ProviderError(`http_${status}`, err.message ?? 'Provider error', {
      retryable: retryableStatus(status),
    });
  }
  return new ProviderError('connection_failed', err?.message ?? 'Could not reach the provider.', {
    retryable: true,
  });
}

export { DEFAULT_MODEL };
