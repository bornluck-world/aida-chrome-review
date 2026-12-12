import { estimateTokens } from './tokenizer.js';
import {
  ProviderError, textEvent, thinkingEvent, doneEvent,
  retryableStatus, keyEnvVar, describeHttpError, describeBody,
} from './base.js';
import { createLoopGuard, stuckMessage, REPEAT_LIMIT } from '../tools/loop-guard.js';
import {
  waitForStatus, sleep, tooLong, attemptsFor, OVERLOAD_STATUSES,
  streamRetryWait, streamFailureCode, streamFailureMessage,
} from './rate-limit.js';
import { flatten, seenPicturesText } from './content.js';
import { log } from '../logger.js';
import { parseSSE } from './sse.js';
import { compactOpenAiTools } from '../chat/compact-tools.js';
import { runToolRound } from '../chat/tool-round.js';
import { isRoundLine, chatMessagesOf, roundsFromChat, withRounds } from './openai-rounds.js';
import { headersFor, headerKeysOf } from './header-ids.js';

/**
 * From here on the panel says which round it is on, so a long agentic run is
 * visible rather than silence behind a Stop button.
 */
const ROUNDS_WORTH_SAYING = 8;

/**
 * The finish reasons that mean "there was more to say".
 *
 * Two spellings for one condition: OpenAI's dialect says `length`, and enough
 * gateways pass through the vendor's own `max_tokens` that both have to be
 * read. Anything else - `stop`, `tool_calls`, or nothing at all - is a reply
 * that ended because it was over.
 */
const TRUNCATED = new Set(['length', 'max_tokens']);

/**
 * What to say to get the rest.
 *
 * Deliberately about the *seam*. Left to itself a model re-introduces the
 * answer, or restarts the list, and the join reads as a stutter - which is
 * worse than the truncation, because it looks like the model rambling rather
 * than like a limit being met.
 */
const CONTINUE = 'Your previous message was cut off at the output limit. '
  + 'Continue from exactly where it stopped, mid-word if that is where it ended. '
  + 'Do not repeat anything, do not summarise what you already wrote, and do not '
  + 'add a preamble - the two halves are joined verbatim.';

/**
 * The escape hatch: anything speaking the widely-cloned
 * `POST /v1/chat/completions` SSE shape — self-hosted gateways, local
 * runtimes, internal proxies. One adapter instead of one per vendor.
 *
 * Deliberately raw HTTP: the point is to work against endpoints that only
 * approximate the original API, so depending on a vendor SDK's stricter
 * expectations would defeat it.
 */
/**
 * How many times this adapter will hand results back and ask again.
 *
 * The route bounds its own loop the same way for the Anthropic path. A model
 * that keeps calling tools has to stop somewhere, and on a metered endpoint
 * every round is billed.
 */


/** The contract's tool choice on the `/v1/chat/completions` wire. */
function toolChoiceFor(choice) {
  if (choice === 'any') return 'required';
  if (choice === 'none') return 'none';
  if (choice && typeof choice === 'object' && choice.name) {
    return { type: 'function', function: { name: choice.name } };
  }
  return 'auto';
}

/**
 * The cache reads and writes in an OpenAI-dialect usage block.
 *
 * OpenRouter reports them under `prompt_tokens_details`; a gateway that
 * already speaks the Anthropic names is read as well. Either way they are a
 * **breakdown of** `prompt_tokens`, which stays the total — the gateway is
 * what turns that into Anthropic's uncached `input_tokens`.
 */
function cacheCounts(usage) {
  return {
    cached: usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens,
    cacheWrite: usage?.prompt_tokens_details?.cache_write_tokens ?? usage?.cache_creation_input_tokens,
  };
}

/**
 * What OpenRouter says one request cost, in dollars (D634), or null when it
 * says nothing.
 *
 * `usage.cost` is what it took from the account's credits. On a request
 * through the user's own provider key (`is_byok`) that is only OpenRouter's
 * fee, and `cost_details.upstream_inference_cost` is what the provider bills
 * the key, so the two are added: what the request cost, whoever sent the bill.
 * Read for OpenRouter only - on another gateway a `cost` field may mean
 * anything, and a wrong amount is worse than none.
 */
function billedOf(usage) {
  if (!usage || usage.cost === undefined || usage.cost === null) return null;
  const cost = Number(usage.cost);
  if (!Number.isFinite(cost) || cost < 0) return null;
  const upstream = usage.is_byok === true ? Number(usage.cost_details?.upstream_inference_cost) : NaN;
  return cost + (Number.isFinite(upstream) && upstream > 0 ? upstream : 0);
}

/** A usage block with its cache counts also under the Anthropic names, or null. */
function withCacheCounts(usage) {
  if (!usage) return null;
  const { cached, cacheWrite } = cacheCounts(usage);
  return {
    ...usage,
    ...(Number.isFinite(cached) ? { cache_read_input_tokens: cached } : {}),
    ...(Number.isFinite(cacheWrite) ? { cache_creation_input_tokens: cacheWrite } : {}),
  };
}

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
  const isOpenRouter = config.vendor === 'openrouter'
    || baseUrl.includes('openrouter.ai')
    || name === 'openrouter';
  // Mutable, because switching model is a setting rather than a rebuild: an
  // endpoint that serves hundreds of models is the same endpoint whichever one
  // you ask for, so there is nothing to tear down and nothing to reload.
  let model = config.model ?? 'gpt-4o-mini';
  const offered = (config.models ?? []).map((m) => m.id ?? m);

  /**
   * The catalogue entry for a model — the one named, or the one selected.
   *
   * Takes an id because a turn names its own model and the provider-wide
   * selection is only the default. Everything read out of here is per model —
   * the output cap, whether it can see, which rungs it offers — so resolving
   * them against the *selected* model while sending a *named* one described a
   * request that was not being made.
   */
  const entry = (id = model) => (config.models ?? []).find((m) => (m.id ?? m) === id);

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

  /**
   * One request, and the response whatever its status.
   *
   * A failing status is not an exception here. That was already true of a 429,
   * for a reason that was never specific to 429s: **only the caller can decide
   * whether to ask again, and the decision needs the status and the headers**,
   * which an exception throws away. So every status comes back the same way
   * and `callWithBackoff` below is the one place that decides.
   *
   * What is still raised is a request that never became a response at all.
   */
  async function call(body, signal, ids = null) {
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    // Stated headers last, by their lower-cased name, so one replaces ours
    // rather than being sent beside it: `Authorization` and `authorization`
    // in one object reach the wire as one header joined with a comma (D377).
    // `{{ conversation.<key> }}` in one is this conversation's id, and with
    // no conversation that header is not sent (D527).
    for (const [name, value] of Object.entries(headersFor(config.headers, ids))) headers[name.toLowerCase()] = value;

    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new ProviderError('aborted', 'Stream aborted.');
      // DNS, a reset, a TLS failure. Nothing reached the model, which makes
      // this the safest thing in the file to send again.
      throw new ProviderError('connection_failed', `Could not reach ${baseUrl}.`, { retryable: true });
    }
  }

  /**
   * What a failing response says, read from its own body.
   *
   * Consumes the body, so it is called once per response and only for one that
   * has already failed.
   */
  async function said(res) {
    return describeHttpError(
      res.status,
      await res.text().catch(() => ''),
      res.headers.get('content-type'),
    );
  }

  /** That, as the error it deserves. */
  const asError = (res, detail) => new ProviderError(OVERLOAD_STATUSES.has(res.status) ? 'overloaded' : `http_${res.status}`, detail, {
    retryable: retryableStatus(res.status),
  });

  /**
   * Ask, and ask again if the answer was a failure.
   *
   * Retried on **every** 4xx and 5xx, and on a connection that never landed —
   * and only here, before a single token has been yielded. A stream that
   * breaks halfway cannot be retried without saying the first half twice, so
   * the safe place for this is the one place where nothing has been emitted.
   *
   * It used to be 429 only, on the argument that a 500 may or may not have had
   * an effect and three server errors are worse than one. That argument does
   * not survive contact with what actually fails: a gateway 502, a Cloudflare
   * 520 and a dropped TLS handshake are all a request that never reached a
   * model, and they are most of the failures a hosted provider produces. The
   * narrow rule needed a list of the statuses that "cannot change", and the
   * list is wrong at both ends — see `retryableStatus`.
   *
   * The two ladders are the point. A 429 is a window the server described and
   * is worth fifteen seconds; anything else has nothing to wait for and gets
   * four hundred milliseconds. That is what makes "no exceptions" affordable:
   * a key that will never be accepted costs 2.4 seconds of ceremony instead of
   * forty-five, and there is still only one rule.
   */
  async function* callWithBackoff(body, signal, ids = null) {
    for (let attempt = 0; ; attempt += 1) {
      let res = null;
      let broke = null;
      try {
        res = await call(body, signal, ids);
        if (res.ok) return res;
      } catch (err) {
        // `aborted` is the user, and a missing base URL will not improve by
        // being asked twice. Only what claims to be retryable is retried,
        // which is finally a use for a flag that four layers carried and none
        // of them read.
        if (!err?.retryable) throw err;
        broke = err;
      }

      const limited = res?.status === 429;
      const last = attempt >= attemptsFor(res?.status) - 1;
      // `Retry-After` wins in both ladders. A 503 that sends one knows
      // something we do not, and the ladder is only for the silence.
      const wait = last ? null : waitForStatus(res, attempt);
      const detail = res ? await said(res) : broke.message;

      if (!wait) {
        // Out of attempts, or — for a limit — a window longer than a turn
        // should sit through, since a daily quota resets in hours and no
        // amount of waiting inside one request answers that.
        if (!limited) throw broke ?? asError(res, detail);
        const how = tooLong(res);
        log.warn('rate_limited_gave_up', { provider: name, model, attempt: attempt + 1, clears: how });
        throw new ProviderError('rate_limited', how && !last
          ? `${name} is rate limited for ${how}. Try a different model, or come back later.`
          : `${name} is rate limited and did not clear after ${attempt + 1} attempts. ${detail}`.trim(),
          { retryable: true });
      }

      log.info(limited ? 'rate_limited_waiting' : 'provider_retrying', {
        provider: name, model, attempt: attempt + 1, waitMs: wait.ms,
        ...(limited ? { stated: wait.stated } : { status: res?.status ?? null, detail }),
      });
      /*
       * Said out loud, because the alternative is a turn that appears to have
       * stopped. The same lesson as compaction: a wait nobody can see is
       * indistinguishable from a hang.
       *
       * Two events rather than one. Calling a 502 `rate_limited` would put a
       * sentence on screen that is not true about the thing that happened, and
       * the panel would have no way to tell a limit it should wait out from a
       * gateway it should worry about.
       */
      yield limited
        ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
        : {
          type: 'retrying',
          status: res?.status ?? 0,
          attempt: attempt + 1,
          waitMs: wait.ms,
          message: detail,
        };
      try {
        await sleep(wait.ms, signal);
      } catch {
        // Stop, pressed during the wait. It has to look like every other abort
        // or the route reports a crash for something the user chose.
        throw new ProviderError('aborted', 'Stream aborted.');
      }
    }
  }

  /**
   * Anthropic's `{ name, description, input_schema }` in this dialect's shape.
   * The schema itself is JSON Schema on both sides, so only the wrapper differs.
   */
  function asFunctions(tools) {
    return tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      },
    }));
  }

  /**
   * Streamed tool calls arrive in pieces.
   *
   * Each delta carries a fragment keyed by `index`: the id and name usually in
   * the first, then `arguments` as a run of string slices that only parse as
   * JSON once the last one has landed. Parsing early yields valid-looking but
   * truncated arguments, which is the failure worth guarding — it does not
   * throw, it runs the wrong command.
   */
  function mergeToolCalls(into, deltas) {
    for (const delta of deltas) {
      const at = delta.index ?? 0;
      into[at] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (delta.id) into[at].id = delta.id;
      if (delta.function?.name) into[at].function.name = delta.function.name;
      if (delta.function?.arguments) into[at].function.arguments += delta.function.arguments;
    }
  }

  /**
   * One request, consumed to the end.
   *
   * Yields display events as they arrive and returns what the caller needs to
   * decide whether another round is owed.
   */
  async function* round(body, signal, collected, ids = null) {
    /*
     * Asked again after a failure inside the stream (D457) — an error chunk,
     * a page that is not a stream, an empty stream, a connection that broke —
     * while the round has shown nothing. They were thrown as retryable and
     * nothing retried them; an error chunk was not read at all, and the turn
     * ended as an empty reply.
     */
    for (let streamTry = 0; ; streamTry += 1) {
      let spoke = false;
      try {
        for await (const event of ask(body, signal, collected, ids)) {
          if (event.type === 'text' || event.type === 'thinking') spoke = true;
          yield event;
        }
        return;
      } catch (err) {
        const failure = err?.inStream;
        if (!failure || signal?.aborted) throw err;
        const again = spoke ? null : streamRetryWait(failure, streamTry);
        if (!again) {
          throw new ProviderError(streamFailureCode(failure), streamFailureMessage(name, failure, { spoke, tries: streamTry + 1 }), { retryable: !spoke });
        }
        log.info('provider_retrying', { provider: name, model: body.model, attempt: streamTry + 1, waitMs: again.ms, kind: again.kind, detail: failure.message });
        yield { type: 'retrying', status: null, kind: again.kind, attempt: streamTry + 1, waitMs: again.ms, message: failure.message };
        try {
          await sleep(again.ms, signal);
        } catch {
          throw new ProviderError('aborted', 'Stream aborted.');
        }
        Object.assign(collected, { text: '', calls: [], finishReason: null, usage: null, inThinkTag: false });
      }
    }
  }

  /** A failure after the 200, marked so `round` knows it may ask again. */
  function inStream(error, failure) {
    error.inStream = failure;
    return error;
  }

  /** One ask of a round, consumed to the end. */
  async function* ask(body, signal, collected, ids = null) {
    const res = yield* callWithBackoff(body, signal, ids);

    /*
     * A 200 is not proof of an answer.
     *
     * A Cloudflare challenge, a captive portal and an interstitial all reply
     * `200 text/html`. `parseSSE` finds no `data:` frames in one, yields
     * nothing, and the turn used to end with an empty bubble and no error —
     * the one failure shape indistinguishable from a model that chose to say
     * nothing.
     *
     * Only a type that is *present and clearly not a stream* is refused here.
     * An endpoint that sends none, or something ambiguous, falls through to
     * the frame count below, which catches the same thing a moment later.
     */
    const type = res.headers.get('content-type') ?? '';
    if (type && !/event-stream|json|octet-stream/i.test(type)) {
      // Without the status, which was 200 and is the part that was fine.
      const page = describeBody(await res.text().catch(() => ''), type);
      throw inStream(new ProviderError('not_a_stream', page, { retryable: true }), { code: 'not_a_stream', message: page, dropped: true });
    }

    let frames = 0;
    const reading = parseSSE(res.body)[Symbol.asyncIterator]();
    for (;;) {
      let next;
      try {
        next = await reading.next();
      } catch (err) {
        if (signal?.aborted) throw err;
        throw inStream(new ProviderError('connection_failed', err.message, { retryable: true }), { code: 'connection_failed', message: err.message, dropped: true });
      }
      if (next.done) break;
      const payload = next.value;
      frames += 1;
      if (payload === '[DONE]') break;
      let chunk;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue; // a partial or non-JSON keepalive line
      }
      // An error chunk mid-stream, OpenRouter's way of saying the upstream
      // failed — overloaded, as often as not (D457).
      if (chunk.error) {
        const c = chunk.error.code;
        const failure = {
          code: typeof c === 'string' ? c : chunk.error.type,
          status: typeof c === 'number' ? c : chunk.error.status,
          message: chunk.error.message ?? 'the response failed',
        };
        throw inStream(new ProviderError(failure.code || 'backend_error', `${name}: ${failure.message}`), failure);
      }

      // `usage` may ride on the final chunk when the server supports it.
      if (chunk.usage) collected.usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) collected.finishReason = choice.finish_reason;
      // Reasoning models on this dialect put their thinking in a second field
      // beside `content` — Agnes calls it `reasoning_content`, others
      // `reasoning`. Dropping it makes a model that thinks before answering
      // look like one that stalled, which is exactly how the local Qwen
      // adapter appeared to return nothing.
      const thinking = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
      if (thinking) yield thinkingEvent(thinking);

      let text = choice.delta?.content;
      if (text) {
        // Parse inline <think>...</think> tags if model streams reasoning inside content
        if (text.includes('<think>')) {
          const parts = text.split('<think>');
          if (parts[0]) {
            collected.text += parts[0];
            yield textEvent(parts[0]);
          }
          if (parts[1]) {
            if (parts[1].includes('</think>')) {
              const sub = parts[1].split('</think>');
              yield thinkingEvent(sub[0]);
              if (sub[1]) {
                collected.text += sub[1];
                yield textEvent(sub[1]);
              }
            } else {
              collected.inThinkTag = true;
              yield thinkingEvent(parts[1]);
            }
          }
        } else if (collected.inThinkTag) {
          if (text.includes('</think>')) {
            const sub = text.split('</think>');
            yield thinkingEvent(sub[0]);
            collected.inThinkTag = false;
            if (sub[1]) {
              collected.text += sub[1];
              yield textEvent(sub[1]);
            }
          } else {
            yield thinkingEvent(text);
          }
        } else {
          collected.text += text;
          yield textEvent(text);
        }
      }
      if (choice.delta?.tool_calls) mergeToolCalls(collected.calls, choice.delta.tool_calls);
      // Non-streaming servers answer the same request with a whole message.
      if (choice.message?.tool_calls) mergeToolCalls(collected.calls, choice.message.tool_calls);
    }

    // Not one frame, from a response that said it was a stream. A body with
    // nothing in it is a broken response, not a short answer — and it is
    // retryable, because the usual cause is something between here and the
    // model that has not finished being itself yet.
    if (frames === 0) {
      throw inStream(new ProviderError('empty_response', `${name} returned an empty stream.`, { retryable: true }), { code: 'empty_response', message: `${name} returned an empty stream.`, dropped: true });
    }
  }

  /**
   * The effort chosen for one model, or its own default.
   *
   * Keyed by model rather than held once per provider, because the ladders
   * differ — Luna offers six rungs, Gemini three — so a single value is
   * either invalid for one of them or silently reset when you switch. Per
   * model, each row keeps its own setting and can show it.
   */
  function effortFor(id) {
    const m = (config.models ?? []).find((x) => (x.id ?? x) === id);
    const offered = m?.efforts ?? null;
    const stored = config.efforts?.[id] ?? config.effort ?? null;
    // A rung this model does not have is not a setting it has — it is a value
    // left behind by another model, and `config.effort` is the usual source:
    // one field, written before efforts were per model, inherited by all of
    // them. Gemini offers three rungs and read `max` from there, so its own
    // `high` never applied and the panel's dropdown, finding nothing to
    // select, displayed its *first* option instead. `knobs()` already refused
    // to put the stale value on the wire, which is why this only ever showed
    // as a wrong-looking dropdown and never as a rejected request.
    if (stored && (!offered || offered.includes(stored))) return stored;
    return m?.defaultEffort ?? null;
  }

  /** What the panel needs to draw the per-model controls. */
  function optionsView() {
    const current = entry();
    return {
      efforts: current?.efforts ?? null,
      effort: effortFor(model),
      thinkingToggle: Boolean(current?.thinkingToggle),
      enableThinking: config.enableThinking ?? null,
      // Every model's own setting, so the panel can draw a row for each
      // instead of only for the one in use.
      byModel: Object.fromEntries(
        (config.models ?? []).map((m) => {
          const id = m.id ?? m;
          return [id, { efforts: m.efforts ?? null, effort: effortFor(id) }];
        }),
      ),
    };
  }

  /**
   * Set an option for now and for the rest of this process.
   *
   * Validated by the route against `options`, not here — same split as
   * `setModel`, where the shortlist is the contract and the adapter enforces
   * it. This one only has to make the change effective.
   */
  function setOptions(fields = {}) {
    if (fields.effort !== undefined) {
      // Against the named model when one is given, so a row can set its own
      // effort without switching the provider to it first.
      const target = fields.model ?? model;
      config.efforts = { ...(config.efforts ?? {}), [target]: fields.effort };
    }
    if (fields.enableThinking !== undefined) config.enableThinking = fields.enableThinking;
    return optionsView();
  }

  /**
   * The per-model knobs, resolved for whichever model is selected.
   *
   * Both are the vendor's own shape rather than a house one:
   * `reasoning: { effort }` is how OpenRouter carries a reasoning budget, and
   * `chat_template_kwargs.enable_thinking` is Agnes's template argument. A
   * model that declares neither gets neither field on the wire.
   */
  function knobs(effortOverride = null, id = model) {
    const current = entry(id);
    const body = {};

    // An override is for one request — a summarisation turn asking for less
    // reasoning than the model's standing setting, say. It never touches the
    // stored value, so the next ordinary turn is unaffected.
    const chosen = effortOverride ?? effortFor(id);
    // Only an effort the model actually offers. A stale setting left over from
    // another model — six rungs on Luna, three on Gemini — would otherwise be
    // sent to a vendor that rejects it.
    if (chosen && current?.efforts?.includes(chosen)) body.reasoning = { effort: chosen };

    if (current?.thinkingToggle && config.enableThinking !== undefined) {
      body.chat_template_kwargs = { enable_thinking: Boolean(config.enableThinking) };
    }
    return body;
  }

  /**
   * The parameters a turn would be sent with, resolved without sending one.
   *
   * Overview showed no parameter at all while calling itself "the body that
   * goes out" — no `max_tokens`, no effort, no thinking toggle. It could not
   * show them honestly either: every value was computed inside the request
   * literal in `stream`, so a preview would have had to restate the
   * expressions, and a display that restates is a display that drifts. That is
   * exactly [D77](../../../SUMMARIZE.md#d77)'s stale-effort divergence, where
   * the request was right and only the pane was wrong.
   *
   * So the resolution lives here and `stream` reads it, which is what makes
   * this a view of the request rather than a second opinion about it
   * ([D76](../../../SUMMARIZE.md#d76)).
   *
   * Pure: no fetch, no model load, nothing mutated. Preview calls it on every
   * keystroke-debounced refresh.
   */
  function describe({ maxTokens = null, effort = null, model: reqModel = null } = {}) {
    // The turn's model when it named one, the provider's otherwise. A turn is
    // bound to a model ([D188](../../../SUMMARIZE.md#d188)) and this adapter
    // was the one that never read the binding, so `stream` sent whatever the
    // provider was last pointed at — see the note on its signature.
    const id = reqModel || model;
    const body = knobs(effort, id);
    return {
      model: id,
      // A model's own cap when it publishes one, rather than a flat 4,096 that
      // silently truncates a vendor offering sixteen times that.
      maxOutputTokens: maxTokens ?? config.maxTokens ?? entry(id)?.maxOutputTokens ?? 4096,
      stream: true,
      // What is *actually* going on the wire: an effort the model does not
      // offer is dropped by `knobs`, and reporting the stored one would say a
      // request carries something it does not.
      effort: body.reasoning?.effort ?? null,
      thinking: body.chat_template_kwargs?.enable_thinking ?? null,
      temperature: null,
      // OpenRouter's own two (D274): the conversation as `session_id`, and a
      // top-level breakpoint at the end of the request. Elsewhere, nothing.
      ...(isOpenRouter
        ? { cache: 'ephemeral · end of request · session_id = conversation id', cacheMarkers: ['end'] }
        : {}),
      contextSize: null,
    };
  }

  /**
   * `executeTool` rather than yielding `tool_use` for the route to loop on.
   *
   * The route's own loop speaks Anthropic's replay shape — an assistant turn
   * followed by `tool_result` blocks in a user turn — and this dialect wants an
   * assistant message carrying `tool_calls` followed by one `role: "tool"`
   * message per call. Owning the loop here keeps that difference inside the
   * adapter that has it, exactly as the local provider does, and execution
   * still lands in the caller's `runShellTool` with its approval card and
   * `shellMode` ceiling.
   */
  /**
   * The house content shape, in this dialect.
   *
   * A string stays a string: most turns have no picture in them, and wrapping
   * every one in a single-element array is a change to every request in order
   * to support a minority of them — servers on this dialect vary in how well
   * they take it, and the plain form is the one they all agree on.
   *
   * Images are sent as data URIs. Every OpenAI-dialect server that accepts an
   * image accepts one, and it needs no upload round trip or hosted URL.
   */
  function asContent(content, takesImages) {
    if (typeof content === 'string') return content;
    if (!takesImages) return flatten(content);
    return content.map((part) => (part.type === 'image'
      ? { type: 'image_url', image_url: { url: part.url ?? `data:${part.mediaType};base64,${part.data}` } }
      : {
        type: 'text',
        text: part.text,
        ...(part.cache_control ? { cache_control: part.cache_control } : {}),
      }));
  }

  /**
   * `model` is the turn's own, and until 2026-09-10 this adapter ignored it.
   *
   * Every other adapter resolves `reqModel || currentModel()`; this one
   * destructured no `model` at all, so the id on the wire was always the
   * provider-wide selection. Measured against a stub endpoint: a turn asking
   * for `google/gemini-3.7-flash` on a provider pointed at
   * `openai/gpt-5.6-luna` sent `openai/gpt-5.6-luna` — so choosing a model in
   * Chat did nothing here, and two conversations on one provider could not
   * hold different ones ([D189](../../../SUMMARIZE.md#d189)).
   *
   * It failed silently in the direction that hides it: a plausible answer
   * arrives from a real model, just not the one asked for, and the panel
   * labelled the reply with the provider's default — which is what the request
   * used — so the label and the wire agreed with each other and neither
   * agreed with the picker.
   */
  async function* stream({ messages, system, maxTokens, signal, tools, toolChoice, executeTool, effort = null, model: reqModel = null, sessionId = null, routerSessionId = null, conversationIds = null, keepRounds = null }) {
    // Sending the tools and running them are separate decisions — the same
    // split as codex.js. A caller with no executor owns its tools itself.
    const sendTools = Boolean(tools?.length);
    const useTools = sendTools && typeof executeTool === 'function';
    const validSessionId = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
    // A model that cannot see gets the text and a note where the picture was,
    // rather than a request the vendor rejects wholesale. The panel does not
    // let you attach one to such a model, but a model can be *switched* after
    // the image is already in the transcript.
    // The same resolution the body below uses, so a model that cannot see is
    // the model actually being sent to.
    const takesImages = entry(reqModel || model)?.images === true;
    // A reply's kept rounds (D477) go back as the messages they were sent as.
    const shaped = messages.flatMap((m) => (isRoundLine(m) ? chatMessagesOf(m) : [{ ...m, content: asContent(m.content, takesImages) }]));
    const conversation = system ? [{ role: 'system', content: system }, ...shaped] : [...shaped];
    // What this turn adds from here is handed back on `done` (D477), the
    // pictures a result showed beside its call, the messages that carried them
    // left out.
    const start = conversation.length;
    const pictures = new Map();
    const skip = new Set();
    // And the rounds finished so far, for a turn stopped before `done` (D537).
    keepRounds?.(() => roundsFromChat(conversation.slice(start), { pictures, skip }));

    // The same resolution the preview shows. One place decides `max_tokens`.
    const params = describe({ maxTokens, effort, model: reqModel });

    const guard = createLoopGuard();
    let contentLength = 0;
    let continued = 0;
    /**
     * What the whole turn cost, across every request made below.
     *
     * **This adapter owns its own tool loop** - the route's loop runs once
     * for it, because a `tool_calls` reply is answered here rather than
     * handed back. So the route cannot see the rounds and cannot add them
     * up: a two-command turn made three requests and reported the third,
     * which is the same failure the route was fixed for, one layer down
     * ([D173](../../../SUMMARIZE.md#d173)). Every continuation counts too -
     * an answer that met the output cap and was asked to carry on is one
     * answer on screen and two requests on the bill.
     */
    const spent = { prompt: 0, completion: 0, calls: 0, reported: false };
    const bank = (usage) => {
      spent.calls += 1;
      if (Number.isFinite(usage?.prompt_tokens)) { spent.prompt += usage.prompt_tokens; spent.reported = true; }
      if (Number.isFinite(usage?.completion_tokens)) { spent.completion += usage.completion_tokens; spent.reported = true; }
      const { cached, cacheWrite } = cacheCounts(usage);
      if (Number.isFinite(cached)) spent.cached = (spent.cached ?? 0) + cached;
      if (Number.isFinite(cacheWrite)) spent.cacheWrite = (spent.cacheWrite ?? 0) + cacheWrite;
      // What OpenRouter billed (D634), every request of the turn.
      const usd = isOpenRouter ? billedOf(usage) : null;
      if (usd !== null) { spent.usd = (spent.usd ?? 0) + usd; spent.usdCalls = (spent.usdCalls ?? 0) + 1; }
    };
    /** The turn's billed amount so far (D634), for a `done` usage, or nothing. */
    const billing = () => (spent.usd !== undefined ? { turnBilledUsd: spent.usd, turnBilledCalls: spent.usdCalls } : {});
    for (;;) {
      const collected = { text: '', calls: [], finishReason: null, usage: null };
      yield* round(
        {
          model: params.model,
          stream: params.stream,
          /*
           * Ask for the usage, or it never comes.
           *
           * In this dialect a streamed response carries `usage: null` on every
           * chunk unless the request opts in; the count then arrives on a final
           * chunk with an empty `choices`, which the parser above already
           * handles. Without this the turn is charged for and reports nothing,
           * so the cumulative total on a hosted provider stays blank forever
           * and looks like a panel that forgot to add up rather than a request
           * that never asked ([D173](../../../SUMMARIZE.md#d173)).
           *
           * Sent to every server on this dialect rather than gated per
           * provider. A server that rejects an unknown field answers 400 on the
           * first turn, which is loud and immediate; a per-provider flag would
           * default to off for anything unlisted and report no spend silently,
           * forever - and silence is the failure this is fixing.
           */
          ...(params.stream ? { stream_options: { include_usage: true } } : {}),
          max_tokens: params.maxOutputTokens,
          messages: conversation,
          ...knobs(effort, params.model),
          ...(sendTools ? { tools: asFunctions(tools) } : {}),
          ...(sendTools && toolChoice ? { tool_choice: toolChoiceFor(toolChoice) } : {}),
          // OpenRouter only, and only for a turn in a conversation: the
          // conversation's id as `session_id` keeps its rounds and turns on
          // one upstream, where the prefix just cached is, and the top-level
          // breakpoint caches up to the last block.
          // The conversation's id, or the one Renew gave it (D501).
          ...(isOpenRouter && validSessionId ? {
            session_id: (typeof routerSessionId === 'string' && routerSessionId) || validSessionId,
            cache_control: { type: 'ephemeral' },
          } : {}),
        },
        signal,
        collected,
        // For a custom header's `{{ conversation.<key> }}` (D527).
        conversationIds,
      );
      bank(collected.usage);

      const calls = collected.calls.filter(Boolean);
      // Calls nobody here can run belong to the caller, who gets them and the
      // turn back rather than a reply that quietly ignored its own tools.
      if (!useTools && calls.length > 0) {
        for (const call of calls) {
          let input = {};
          try { input = call.function?.arguments ? JSON.parse(call.function.arguments) : {}; } catch { input = {}; }
          yield { type: 'tool_use', id: call.id, callId: call.id, name: call.function?.name, input, arguments: call.function?.arguments };
        }
        const handed = withCacheCounts(collected.usage);
        yield doneEvent('tool_use', handed || spent.usd !== undefined ? { ...handed, ...billing() } : handed);
        return;
      }

      if (!useTools || calls.length === 0) {
        /*
         * A reply cut off at the output cap is half an answer, so ask for the
         * rest rather than handing it over.
         *
         * The cap is not the context window and is nowhere near it - 128,000
         * against 1,050,000 on Luna - so a long answer meets it while the
         * conversation is nowhere near full. Before this the turn simply
         * stopped mid-sentence, and the only sign was a `stopReason` the panel
         * had to explain.
         *
         * **No round cap**, by decision. What ends it is the model finishing,
         * the user pressing Stop, or a continuation that adds nothing - the
         * last being the only case where continuing again cannot help, and a
         * progress check rather than a count ([D126] makes the same
         * distinction for tool loops).
         *
         * The panel sees an unbroken run of `text` events, so the answer
         * arrives as one bubble: it is one answer that the wire split, and a
         * code fence cut across the seam has to render as one block.
         */
        if (TRUNCATED.has(collected.finishReason) && collected.text) {
          contentLength += collected.text.length;
          yield { type: 'continued', times: ++continued, chars: contentLength, cap: entry()?.maxOutputTokens ?? null };
          // Pushed as its own turn, then asked to carry on. An assistant
          // message left trailing is read as a finished turn by this dialect
          // rather than as something to extend, so the instruction has to be
          // explicit.
          conversation.push({ role: 'assistant', content: collected.text });
          conversation.push({ role: 'user', content: CONTINUE });
          continue;
        }
        /*
         * Two readings, and they are not the same number.
         *
         * `prompt_tokens` and `completion_tokens` stay the **last** request's,
         * because that is the one the window was fullest for and the context
         * line is asking about occupancy. The `turn*` fields are every
         * request added up, which is what the conversation was charged.
         *
         * Untouched when nothing was reported: a server that sends no usage
         * must leave `null` here rather than a set of zeroes, or the panel
         * draws a total nobody measured.
         */
        const finalUsage = withCacheCounts(collected.usage);
        yield withRounds(doneEvent(
          collected.finishReason ?? 'end_turn',
          spent.reported
            ? {
              ...finalUsage,
              turnPrompt: spent.prompt,
              turnCompletion: spent.completion,
              turnCalls: spent.calls,
              ...(spent.cached !== undefined ? { turnCached: spent.cached } : {}),
              ...(spent.cacheWrite !== undefined ? { turnCacheWrite: spent.cacheWrite } : {}),
              ...billing(),
            }
            : finalUsage,
        ), roundsFromChat(conversation.slice(start), { pictures, skip }), collected.text);
        return;
      }

      // No round cap: the number was never the signal, and eight was wrong in
      // both directions — it killed a model working through a directory a file
      // at a time, and did nothing about one that gets stuck in three.
      const seen = guard.saw(calls.map((c) => ({ name: c.function?.name, arguments: c.function?.arguments })));
      if (seen.round >= ROUNDS_WORTH_SAYING) yield { type: 'tool_round', round: seen.round };
      if (seen.stuck) {
        throw new ProviderError(
          'tool_loop_stuck',
          stuckMessage(calls.map((c) => ({ name: c.function?.name })), REPEAT_LIMIT),
        );
      }

      // Replayed verbatim. `content` must be present even when empty, and a
      // server that sent none gets null rather than an empty string.
      conversation.push({
        role: 'assistant',
        content: collected.text || null,
        tool_calls: calls,
      });

      // Agent calls in the round run together, the rest in turn, and the
      // results are pushed in the order the calls were made (`runToolRound`).
      const outcomes = await runToolRound(calls.map((call) => {
        try {
          const input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          return { name: call.function.name, input };
        } catch (err) {
          // Handed back to the model rather than thrown: a bad argument string
          // is something it can correct on the next round, and killing the turn
          // would lose the reply it had already written. `ready` keeps its
          // place in the order without running anything.
          return { name: call.function.name, ready: { content: `Arguments were not valid JSON: ${err.message}` } };
        }
      }), executeTool);
      for (const [i, call] of calls.entries()) {
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: String(outcomes[i]?.result?.content ?? ''),
        });
      }
      // Pictures the model asked to see (D418): a tool message carries text
      // only on this dialect, so they follow as a user message.
      const seenPictures = takesImages ? outcomes.flatMap((o) => (Array.isArray(o?.result?.images) ? o.result.images : [])) : [];
      if (seenPictures.length) {
        const shown = {
          role: 'user',
          content: [
            { type: 'text', text: seenPicturesText(seenPictures) },
            ...seenPictures.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } })),
          ],
        };
        conversation.push(shown);
        skip.add(shown);
        calls.forEach((call, i) => {
          const images = outcomes[i]?.result?.images;
          if (Array.isArray(images) && images.length) pictures.set(call.id, images);
        });
      }

      // The newest results stay whole and older ones shrink to what they
      // established, so a long run does not fill the window with output the
      // model has already acted on. Done here rather than in the route because
      // this adapter owns its loop: the route runs once for it and never sees
      // this conversation.
      // Only this turn's results (D477): earlier turns' went as they were sent.
      compactOpenAiTools(conversation, { from: start });
    }
  }

  async function test() {
    try {
      const res = await call({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] });
      // `call` hands a failing response back rather than throwing on one now,
      // so the check that used to live inside it lives here. Not retried: this
      // is the Setup pane asking whether a provider works, and an answer that
      // took three attempts to arrive at is the same answer.
      if (!res.ok) throw asError(res, await said(res));
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: err.message, code: err.code };
    }
  }

  return {
    name,
    count(text) { return estimateTokens(text); },
    type: 'openai-compat',
    // Whether this is OpenRouter (D274), which sends `session_id`: what Renew
    // renews for it (D501).
    isOpenRouter,
    // The conversation ids its custom headers send (D527): Renew renews these too.
    headerKeys: headerKeysOf(config.headers),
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
    // Per *model*, not per adapter: one endpoint can serve models that differ
    // on this. Both are getters because `setModel` changes which model is
    // selected, and a snapshot would keep answering for the previous one.
    //
    // **On unless a model says otherwise** (D253). Every API model AIDA lists
    // was either measured calling tools or added by a person for this agent,
    // and a model offered no tools can only describe commands in prose. The
    // way to turn it off for one model is `tools: false` on its entry — for an
    // added endpoint, the checkbox on its form.
    get supportsTools() {
      return Boolean(entry()?.tools ?? config.tools ?? true);
    },
    get contextTokens() {
      return entry()?.contextTokens ?? config.contextTokens ?? null;
    },
    // Whether the selected model reads pictures (D418): what `show_files`
    // asks before it offers `see`.
    get takesImages() {
      return entry()?.images === true;
    },
    get options() {
      return optionsView();
    },
    /**
     * Only the efforts somebody actually chose — what belongs in `config.json`.
     *
     * `options.byModel` is the *resolved* view, so every model in it carries a
     * value whether it was chosen or inherited from the catalogue. Persisting
     * that map froze three defaults into the config file the first time one
     * model's effort was saved, and a frozen default is one a later catalogue
     * change can never reach.
     */
    get chosenEfforts() {
      return { ...(config.efforts ?? {}) };
    },
    setOptions,
    setModel,
    describe,
    stream,
    test,
  };
}


