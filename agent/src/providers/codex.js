import { randomUUID } from 'node:crypto';

import { subUserAgent } from '../subs/user-agent.js';
import { ProviderError, textEvent, thinkingEvent, doneEvent, errorEvent } from './base.js';
import { accessToken } from '../subs/codex/auth.js';
import { DEFAULT_EFFORT, EFFORTS, MODEL_EFFORTS } from '../subs/codex/constants.js';
import { EFFORT_ORDER } from './api-catalog.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';
import { estimateTokens } from './tokenizer.js';
import { createLoopGuard, stuckMessage, REPEAT_LIMIT } from '../tools/loop-guard.js';
import {
  waitForStatus, retryWaitFor, sleep, tooLong, MAX_ATTEMPTS, OVERLOAD_ATTEMPTS, OVERLOAD_STATUSES, attemptsFor,
  streamRetryWait, streamFailureCode, streamFailureMessage,
} from './rate-limit.js';
import { compactResponsesTools, compactOpenAiTools } from '../chat/compact-tools.js';
import { runToolRound } from '../chat/tool-round.js';
import { promptCacheKeyFor } from '../sessions/keys.js';
import { aidaHome } from '../config.js';
import { readKey, KEY_TYPE, OPENAI_API, errorText, outOfCredit, imageModelsOf, tickedByUse } from './api-keys.js';
import { keyBudget, KEY_BUDGET_FALLBACK } from './key-windows.js';
import { selectedModels } from './selection.js';
import { modelPrice, openaiPictureCost } from './key-prices.js';
import { openaiImageSize, gifFrameSize, OPENAI_SVG_AUTHOR, GIF_FRAMES } from '../chat/image-params.js';
import { seenPicturesText } from './content.js';
import {
  isRoundLine, chatMessagesOf, responsesItemsOf, roundsFromChat, roundsFromResponses, withRounds, assistantText as assistantWords,
} from './openai-rounds.js';

const SUB_ID = 'codex';
const ROUNDS_WORTH_SAYING = 8;

const CODEX_ALIASES = {
  sol: 'gpt-5.6-sol',
  terra: 'gpt-5.6-terra',
  luna: 'gpt-5.6-luna',
};

function toWireModel(id) {
  return CODEX_ALIASES[id] || id;
}

/**
 * The image endpoint the Codex client uses (D378), measured: one JSON body,
 * `gpt-image-2`, and the picture back as base64 (docs/image-generation-findings.md).
 */
export const CODEX_IMAGE_MODEL = 'gpt-image-2';
export const CODEX_IMAGE_TIMEOUT_MS = 180_000;
/** How many pictures the platform's Images API makes in one request: `n`, 1–10 (D437). */
export const OPENAI_N_MAX = 10;
const CODEX_IMAGES = 'https://chatgpt.com/backend-api/codex/images';

/** A shape as one of the sizes the image model makes; `auto` lets it choose. */
export function codexImageSize(aspectRatio, resolution = null) {
  // The Codex client's three sizes for its shapes, or an exact size for a
  // resolution or a newer ratio (D411, chat/image-params.js).
  return openaiImageSize(resolution, aspectRatio);
}

/** gpt-image's optional fields, from what the call asked (D411): only those asked are sent. */
/**
 * What an OpenAI key's picture cost, in dollars (D657): its tokens at the
 * model's price (`usage`, all the pictures of a request), and an SVG's
 * author's at that model's (`svg_usage`). Null where neither is known.
 */
export function keyPictureCost(model, data) {
  const picture = openaiPictureCost(model, data?.usage ?? null);
  const u = data?.svg_usage ?? null;
  const author = u ? modelPrice('openai', OPENAI_SVG_AUTHOR) : null;
  const words = author && Number.isFinite(u.output_tokens)
    ? ((Number.isFinite(u.input_tokens) ? u.input_tokens : 0) * author.in + u.output_tokens * author.out) / 1e6
    : null;
  if (picture === null && words === null) return null;
  return (picture ?? 0) + (words ?? 0);
}

function imageExtras({ quality = null, outputFormat = null, compression = null } = {}) {
  return {
    quality: quality ?? 'auto',
    ...(outputFormat ? { output_format: outputFormat } : {}),
    ...(compression !== null && compression !== undefined ? { output_compression: compression } : {}),
  };
}

/** A platform API key rather than a ChatGPT session token, which is a JWT. */
function isApiKey(token) {
  return Boolean(token) && token.startsWith('sk-') && !token.includes('.');
}

/**
 * OpenAI Responses API (/backend-api/codex/responses or /v1/responses)
 * expects flattened tools where 'name', 'description', 'parameters' sit directly on the tool.
 */
function asResponsesTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema,
  }));
}

/**
 * OpenAI Chat Completions API (/v1/chat/completions)
 * expects nested tools where function properties are under a 'function' key.
 */
function asChatCompletionsTools(tools) {
  if (!Array.isArray(tools)) return [];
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
 * The contract's tool choice on the OpenAI wires.
 *
 * `any` is spelled `required` here — the same intention, a different word — and
 * naming a tool is an object rather than a string on both.
 */
function toResponsesToolChoice(choice) {
  if (choice === 'any') return 'required';
  if (choice === 'none') return 'none';
  if (choice && typeof choice === 'object' && choice.name) {
    return { type: 'function', name: choice.name };
  }
  return 'auto';
}

/**
 * An OpenAI key's rungs (D599): the platform's own, which has no `max` — that
 * is the Codex backend's. Its default is OpenAI's, `medium`; the subscription's
 * `max` was refused with HTTP 400 on every model of a key.
 */
export const PLATFORM_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'];
export const PLATFORM_DEFAULT_EFFORT = 'medium';

/**
 * Each model's rungs as its own page lists them (D643), read 2026-12-15 at
 * developers.openai.com/api/docs/models/<id>: `max` on GPT-6.3 Astra, GPT-6
 * Astra, GPT-6.1 Sol, GPT-6.1 Terra, GPT-6 Sol and Luna and GPT-5.6, which
 * D599's `gpt-5.4-mini` refusal had kept from every key. `none` only where the
 * page lists it: GPT-6.2 Astra and Sol's pages say the API rejects it and
 * list no rungs, so theirs stop at xhigh, as before. A model not here keeps
 * `PLATFORM_EFFORTS`; a refusal still narrows any model (D599).
 */
const TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'];
const NONE_TO_MAX = ['none', ...TO_MAX];
export const PAGE_EFFORTS = {
  'gpt-6.3-astra': TO_MAX,
  'gpt-6-astra': TO_MAX,
  'gpt-6.1-sol': TO_MAX,
  'gpt-6.1-terra': NONE_TO_MAX,
  'gpt-6-sol': NONE_TO_MAX,
  'gpt-6-luna': NONE_TO_MAX,
  'gpt-5.6-sol': NONE_TO_MAX,
  'gpt-5.6-terra': NONE_TO_MAX,
  'gpt-5.6-luna': NONE_TO_MAX,
  'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh'],
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh'],
};

/** A model's rungs from its page (D643), a dated snapshot as the model it pins; null for one not listed. */
export function pageEfforts(model) {
  if (typeof model !== 'string') return null;
  const id = Object.hasOwn(PAGE_EFFORTS, model) ? model : model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return Object.hasOwn(PAGE_EFFORTS, id) ? PAGE_EFFORTS[id] : null;
}

/** The rung to send for `asked` among `offered`: itself, else the nearest at or below it, else the least. */
export function fitRung(asked, offered) {
  if (!asked || !Array.isArray(offered) || offered.length === 0 || offered.includes(asked)) return asked;
  const at = EFFORT_ORDER.indexOf(asked);
  const ranked = offered.filter((r) => EFFORT_ORDER.includes(r)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  if (!ranked.length) return offered[0];
  return ranked.filter((r) => at >= 0 && EFFORT_ORDER.indexOf(r) <= at).at(-1) ?? ranked[0];
}

/**
 * What the platform says a model takes, from its refusal of a rung (D599):
 * `{ offered }`, the list after "Supported values are:", or `{ offered:
 * ['none'] }` when it takes no reasoning at all; null for any other 400.
 */
export function effortRefusal(text) {
  let error;
  try { error = JSON.parse(text)?.error; } catch { return null; }
  if (!error || !/^reasoning(\.effort)?$/.test(String(error.param ?? ''))) return null;
  const message = String(error.message ?? '');
  const list = message.match(/Supported values are:([^.]*)/i)?.[1];
  const offered = list ? [...list.matchAll(/'([a-z]+)'/g)].map((m) => m[1]) : [];
  if (offered.length) return { offered, message };
  if (/not supported/i.test(message) && !/value/i.test(message)) return { offered: ['none'], message };
  return { offered: null, message };
}

export function createCodexProvider({ name = SUB_ID, config = {} } = {}) {
  const home = config.home;
  const storeOpts = home ? { home } : {};
  // Which account (D344): `codex-2` for a second one, the type for the first.
  const account = config.account ?? SUB_ID;
  let active = typeof config.model === 'string' ? config.model : null;

  /*
   * An OpenAI Platform key from Model → Keys (D379): the same Responses body,
   * sent to `api.openai.com/v1/responses` with the key, and billed to the
   * key's API organization. Its key, name and Fast switch are read from
   * `.aida/keys/<name>.json` on every use, so an edit there is live; its
   * ticks are the ordinary `.aida/models.json` list.
   */
  const platform = config.platform === true;
  const keyHome = home ?? aidaHome();
  const keyRecord = () => (platform ? readKey(name, { home: keyHome }) : null);
  const who = () => (platform ? `OpenAI key "${keyRecord()?.label ?? name}"` : 'Codex');
  // The organization refused reasoning summaries (it is not verified): asked
  // once, then left out for as long as this provider lives.
  let summaryRefused = false;

  const connected = () => (platform ? Boolean(keyRecord()) : Boolean(readSub(account, storeOpts)));
  // A key's ticks by use (D385): picture and speech models are a chat's
  // Settings' to offer, not the Chat picker's.
  const keyTicks = () => tickedByUse(keyRecord(), selectedModels(name, { home: keyHome }));
  const offered = () => (platform ? keyTicks().chat : subSelection(account, storeOpts));

  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? (platform ? 'gpt-5.5' : 'gpt-5.6-turbo');
  }

  /**
   * The rung a turn that chose none runs at: the provider's configured one,
   * then the model's own on the subscription (D533), then the account's. A
   * key is billed by the token and keeps its single default.
   */
  function currentEffort(model = null) {
    if (platform) return fitRung(config.effort ?? PLATFORM_DEFAULT_EFFORT, effortsFor(model));
    return config.effort ?? modelEffort(model) ?? subEffort(account, { ...storeOpts, fallback: DEFAULT_EFFORT });
  }
  /**
   * The rungs offered on a model: a key's are the platform's, narrowed to
   * what the platform said the model takes once it refused one (D599).
   */
  const learnedEfforts = new Map();
  const effortsFor = (model = null) => (platform ? (learnedEfforts.get(model) ?? pageEfforts(model) ?? PLATFORM_EFFORTS) : EFFORTS);
  const modelEffort = (model) => (!platform && model && Object.hasOwn(MODEL_EFFORTS, model) ? MODEL_EFFORTS[model] : null);

  const limitsNow = () => (platform ? {} : subLimits(account, currentModel(), storeOpts) ?? {});

  /**
   * The parameters a turn carries, and `stream` builds its body from this.
   *
   * It used to be a second resolution beside the one `stream` made, and the two
   * had drifted: it ignored the model it was asked about and named whichever
   * one the provider was pointed at, and it reported an output cap and a
   * temperature that neither path sends. Overview read `gpt-6-astra`, 128,000
   * and 0.7 for a request carrying `gpt-6-luna` and neither field.
   *
   * Synchronous, so the API-key path is told apart by the stored record rather
   * than by a live token.
   *
   * **No `maxTokens` parameter.** Neither path forwards one: the subscription
   * backend rejects `max_output_tokens` outright and the Chat Completions branch
   * never set a cap. A field that is not on the wire is not reported as if it were.
   */
  function describe({ effort: reqEffort = null, model: forModel = null, temperature = undefined, viaKey = null, serviceTier = null } = {}) {
    // `stream` passes the answer its real token gave. A preview has no token,
    // so it reads the one `accessToken` would return, in its order: a stored
    // access token first, then an API key.
    if (platform) {
      // A platform key speaks Responses, as the subscription does: what
      // `viaKey` decides below is which body, not who is paying.
      viaKey = false;
    } else if (viaKey === null) {
      const stored = readSub(account, storeOpts);
      viaKey = isApiKey(stored?.accessToken || stored?.apiKey || '');
    }
    let model = toWireModel(forModel || currentModel());
    // The subscription backend has no `turbo`. The fallback id `currentModel`
    // returns with nothing ticked is swapped for a family member that is.
    if (!platform && !viaKey && model === 'gpt-5.6-turbo') {
      model = offered().find((m) => m.startsWith('gpt-5.6-')) || 'gpt-5.6-sol';
    }
    // A key sends only a rung its model takes (D599): `max`, or one the
    // platform refused, goes as the nearest it does.
    const asked = reqEffort ?? currentEffort(forModel || currentModel());
    const effort = platform ? fitRung(asked, effortsFor(model)) : asked;
    const rung = effort && effort !== 'none' ? effort : null;
    return {
      model,
      maxOutputTokens: null,
      stream: true,
      effort: rung,
      // `none` said, not left out (D643), where the model's page lists it:
      // left out, the model thinks at its own default, medium. Elsewhere still
      // left out, as a model with no reasoning may refuse the field.
      sendsNone: platform && effort === 'none' && Boolean(effortsFor(model).includes('none') && pageEfforts(model)),
      // What the Responses body asks for beside the rung. The Chat Completions
      // branch sends `reasoning_effort` alone.
      thinking: rung && !viaKey ? (summaryRefused ? 'no summary (organization not verified)' : 'summary auto') : null,
      // Forwarded on the Responses path when a caller names one; the route
      // never does, so a chat turn carries none.
      temperature: !viaKey && Number.isFinite(temperature) ? temperature : null,
      // OpenAI caches a matching prefix on its own; the key keeps a
      // conversation's requests together, so its prefix is found again (D276).
      cache: 'prompt_cache_key = UUIDv7 of the conversation',
      // Fast mode, on the subscription backend only (D277). A key has its own
      // switch on Model → Keys, and sends `priority` on every turn while on (D379).
      serviceTier: platform
        ? (keyRecord()?.fast === true ? 'priority' : null)
        : (!viaKey && serviceTier ? serviceTier : null),
      contextSize: null,
      ...(platform ? {
        billing: `${who()}: its API organization's credits`,
        ...(keyRecord()?.fast === true ? { serviceTierRate: 'platform priority price' } : {}),
      } : {}),
    };
  }

  function count(text) {
    return estimateTokens(text);
  }

  async function* stream({ messages = [], system, tools, toolChoice, executeTool, effort: turnEffort, signal, model: reqModel, maxTokens, temperature, thinkingBudget, sessionId = null, promptCacheKey = null, serviceTier = null, keepRounds = null } = {}) {
    if (!connected()) {
      yield errorEvent(platform
        ? new ProviderError('not_connected', `${who()} is gone: add it again on Model → Keys.`)
        : new ProviderError('not_connected', 'Not signed in to Codex — connect it on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = platform ? keyRecord().key : await accessToken({ home, account });
    } catch (err) {
      // The token endpoint refused the saved refresh token: the sign-in is
      // gone, said as the 401 below says it, with the way back.
      if (err?.code === 'oauth_failed') {
        yield errorEvent(new ProviderError('signin_expired', `Codex sign-in expired: sign in again, or Refetch, on the Subs tab. (${err.message})`));
        return;
      }
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message));
      return;
    }

    const stored = platform ? null : readSub(account, storeOpts);
    const viaKey = platform ? false : isApiKey(token);
    const accountId = stored?.accountId;
    // One resolution for the body and for Overview: the model, the rung and the
    // temperature are read off `describe`, never worked out again here.
    const params = describe({ model: reqModel, effort: turnEffort, temperature, viaKey, serviceTier });
    const { model, effort } = params;
    // Asked for a rung this key's model does not take (D599): said, then sent at its nearest.
    if (platform && turnEffort && turnEffort !== 'none' && (effort ?? 'none') !== turnEffort) {
      yield { type: 'effort_lowered', model, from: turnEffort, to: effort ?? 'none', offered: effortsFor(model) };
    }
    // Two questions, and they had one answer between them. *Whether to send the
    // tools* is about the request; *who runs them* is about who owns the
    // machine they run on. Tying both to `executeTool` meant a caller that owns
    // its own tools — a gateway client — never had them sent at all, so the
    // model was never told they existed and the turn could only be prose.
    const sendTools = Boolean(tools?.length);
    const runTools = sendTools && typeof executeTool === 'function';
    // The conversation, as OpenAI's `prompt_cache_key` (D276): a UUIDv7, as
    // the official client sends, the one on the conversation's record (D283).
    // A turn that names a conversation without a record gets the same key,
    // made from the id; a turn that names none sends no key.
    const cacheKey = (typeof promptCacheKey === 'string' && promptCacheKey)
      || (typeof sessionId === 'string' && sessionId.trim() ? promptCacheKeyFor(sessionId.trim()) : null);

    /*
     * What the whole turn cost, over every round this adapter runs itself —
     * cache reads and writes included, the way D274 banks them for
     * OpenRouter. Declared here because both branches bank into it: it sat
     * inside the subscription branch, so the API-key branch's first finished
     * round threw a ReferenceError (D276).
     */
    const spent = { prompt: 0, completion: 0, calls: 0, reported: false };
    const bank = (u) => {
      if (!u) return;
      spent.calls += 1;
      const p = u.turnPrompt ?? u.prompt_tokens ?? u.input_tokens;
      const c = u.turnCompletion ?? u.completion_tokens ?? u.output_tokens;
      if (Number.isFinite(p)) { spent.prompt += p; spent.reported = true; }
      if (Number.isFinite(c)) { spent.completion += c; spent.reported = true; }
      if (Number.isFinite(u.cache_read_input_tokens)) spent.cached = (spent.cached ?? 0) + u.cache_read_input_tokens;
      if (Number.isFinite(u.cache_creation_input_tokens)) spent.cacheWrite = (spent.cacheWrite ?? 0) + u.cache_creation_input_tokens;
    };
    const turnTotals = (roundUsage) => (spent.reported
      ? {
          ...roundUsage,
          prompt_tokens: roundUsage?.prompt_tokens ?? spent.prompt,
          completion_tokens: roundUsage?.completion_tokens ?? spent.completion,
          turnPrompt: spent.prompt,
          turnCompletion: spent.completion,
          turnCalls: spent.calls,
          ...(spent.cached !== undefined ? { turnCached: spent.cached } : {}),
          ...(spent.cacheWrite !== undefined ? { turnCacheWrite: spent.cacheWrite } : {}),
        }
      : roundUsage);

    if (!viaKey) {
      // ChatGPT subscription backend (Responses API)
      function formatResponsesContent(content) {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
          return content.map((part) => {
            if (part?.type === 'image' && part?.data) {
              return {
                type: 'input_image',
                image_url: `data:${part.mediaType || 'image/png'};base64,${part.data}`,
              };
            }
            // The same field carries an ordinary URL, which is what the client
            // sent when it did not inline the bytes.
            if (part?.type === 'image' && part?.url) {
              return { type: 'input_image', image_url: part.url };
            }
            if (part?.type === 'text') return { type: 'input_text', text: part.text };
            return part;
          });
        }
        return String(content ?? '');
      }

      // A message contributes itself, and then whatever tool traffic it
      // carries. `items` is how a call and its result survive the trip from a
      // client that ran the call itself: they are not messages, they have no
      // role, and turning them into prose loses the id that ties one to the
      // other — which is the only thing telling the model what its own call
      // returned.
      const inputItems = [];
      for (const m of messages) {
        // A reply's kept rounds (D477) go back as the items they were sent as.
        if (isRoundLine(m)) {
          inputItems.push(...responsesItemsOf(m));
          continue;
        }
        // A reply's words as blocks go back as the string an assistant
        // message takes: `input_text` is a user's part, not a reply's.
        const content = assistantWords(m) ?? formatResponsesContent(m.content);
        const hasContent = typeof content === 'string' ? content.length > 0 : Boolean(content?.length);
        if (hasContent) {
          inputItems.push({
            role: m.role === 'assistant' ? 'assistant' : (m.role === 'developer' || m.role === 'system' ? 'developer' : 'user'),
            content,
          });
        }
        for (const item of m.items ?? []) {
          if (item?.type === 'function_call') {
            inputItems.push({
              type: 'function_call',
              ...(item.id ? { id: item.id } : {}),
              call_id: item.callId,
              name: item.name,
              arguments: item.arguments ?? '{}',
            });
          } else if (item?.type === 'function_call_output') {
            inputItems.push({
              type: 'function_call_output',
              call_id: item.callId,
              output: String(item.output ?? ''),
            });
          }
        }
      }
      if (system && !inputItems.some((m) => m.role === 'system')) {
        inputItems.unshift({ role: 'system', content: system });
      }
      // What this turn adds from here is handed back on `done` (D477).
      const start = inputItems.length;
      const pictures = new Map();
      const skip = new Set();
      let lastText = '';
      // And the rounds finished so far, for a turn stopped before `done` (D537).
      keepRounds?.(() => roundsFromResponses(inputItems.slice(start), { pictures, skip }));

      // A platform key sends its key and nothing that names a ChatGPT
      // account or client: it is an ordinary API call.
      const headers = platform
        ? { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
        : {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'user-agent': subUserAgent(SUB_ID, { config, home, account }),
          };
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;
      const responsesUrl = platform ? `${OPENAI_API}/responses` : 'https://chatgpt.com/backend-api/codex/responses';

      const guard = createLoopGuard(REPEAT_LIMIT);

      while (true) {
        const reqBody = {
          model,
          input: inputItems,
          stream: true,
          store: false,
          ...(system && !inputItems.some((m) => m.role === 'system' || m.role === 'developer') ? { instructions: system } : {}),
          // Not `max_output_tokens`. This branch is the ChatGPT subscription
          // backend, which rejects that parameter outright — measured, HTTP 400
          // `Unsupported parameter: max_output_tokens` — so forwarding a cap
          // here failed every turn that carried one. Compaction always carries
          // one, which is why compaction was the thing that broke while plain
          // chat, which sends no cap, went on working.
          //
          // The platform Responses endpoint does accept it; this adapter only
          // reaches that one with an API key, and that path is the branch below.
          ...(params.temperature !== null ? { temperature: params.temperature } : {}),
          ...(sendTools ? { tools: asResponsesTools(tools) } : {}),
          ...(sendTools && toolChoice ? { tool_choice: toResponsesToolChoice(toolChoice) } : {}),
          ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
          /*
           * Fast mode (D277). The tier the models list calls `priority`, which
           * the extension shows as "Fast": `"fast"` itself is refused, HTTP
           * 400 `Unsupported service_tier: fast`. Measured live, four pairs
           * each, `priority` answered in 10.7 s at the median against 14.4 s
           * — though the completion echoes `service_tier: "default"` either
           * way, so the echo cannot say which tier ran. Left out when off.
           */
          ...(params.serviceTier ? { service_tier: params.serviceTier } : {}),
        };
        if (effort && effort !== 'none') {
          reqBody.reasoning = summaryRefused ? { effort } : { effort, summary: 'auto' };
        } else if (params.sendsNone) {
          reqBody.reasoning = { effort: 'none' };
        }

        /*
         * The round's ask, and the ask again after a failure inside its stream
         * (D457): \`response.failed\` saying overloaded, or a stream that broke,
         * while the round has shown nothing yet. Each round of Codex's own tool
         * loop is asked again on its own, so round five is retried even though
         * round one has already spoken.
         */
        let res;
        let currentCalls;
        // One ask again per round for a refused rung (D599).
        let effortRetried = false;
        let roundUsage;
        lastText = '';
        for (let streamTry = 0; ; streamTry += 1) {
          let spentText = null;
          for (let attempt = 0; attempt < OVERLOAD_ATTEMPTS; attempt++) {
            spentText = null;
            try {
              res = await fetch(responsesUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(reqBody),
                signal,
              });
            } catch (err) {
              if (signal?.aborted) { yield doneEvent('aborted'); return; }
              if (attempt >= MAX_ATTEMPTS - 1) {
                yield errorEvent(new ProviderError('connection_failed', err.message));
                return;
              }
              // A connection that never landed: the shared ladder, said, as the
              // other subscriptions do. It waited 0.4 s twice with no word, so
              // the turn sat still and then failed.
              const wait = retryWaitFor(null, attempt);
              yield { type: 'retrying', status: null, attempt: attempt + 1, waitMs: wait.ms, message: err.message };
              try {
                await sleep(wait.ms, signal);
              } catch {
                yield doneEvent('aborted');
                return;
              }
              continue;
            }

            if (res.ok) break;

            // A platform key's refusals that trying again cannot mend (D379).
            if (platform && [400, 401, 403, 429].includes(res.status)) {
              spentText = await res.text().catch(() => '');
              // A rung the model does not take (D599): the platform lists the
              // ones it does. Asked once more at the nearest, remembered for
              // the model, and said; a refusal that names none is said plainly.
              const refusal = res.status === 400 && reqBody.reasoning ? effortRefusal(spentText) : null;
              if (refusal?.offered && !effortRetried) {
                effortRetried = true;
                learnedEfforts.set(model, refusal.offered);
                const from = reqBody.reasoning.effort;
                const to = fitRung(from, refusal.offered);
                if (to && to !== 'none') reqBody.reasoning.effort = to;
                else delete reqBody.reasoning;
                yield { type: 'effort_lowered', model, from, to: to ?? 'none', offered: refusal.offered };
                attempt -= 1;
                continue;
              }
              if (refusal) {
                yield errorEvent(new ProviderError('effort_refused', `${who()}: ${model} does not take effort ${reqBody.reasoning.effort}. ${refusal.message} Choose another Effort.`));
                return;
              }
              if (res.status === 400 && !summaryRefused && reqBody.reasoning?.summary && /summar/i.test(spentText) && /verif/i.test(spentText)) {
                // An unverified organization may not have reasoning summaries:
                // asked without, at once, and never again from this provider.
                summaryRefused = true;
                delete reqBody.reasoning.summary;
                attempt -= 1;
                continue;
              }
              if (res.status === 401 || res.status === 403) {
                yield errorEvent(new ProviderError('key_refused', `${who()} was refused (HTTP ${res.status}): replace it on Model → Keys. ${errorText(spentText)}`));
                return;
              }
              if (res.status === 429 && outOfCredit(spentText)) {
                yield errorEvent(new ProviderError('credits_exhausted', `${who()}: the API organization has no credit left (${errorText(spentText)}). Check Billing → Credit grants on platform.openai.com.`));
                return;
              }
            }

            if (!platform && res.status === 401 && attempt === 0) {
              try {
                const freshToken = await accessToken({ home, forceRefresh: true, account });
                if (freshToken && freshToken !== token) {
                  token = freshToken;
                  headers.authorization = `Bearer ${freshToken}`;
                  continue;
                }
              } catch {}
            }

            const limited = res.status === 429;
            const wait = waitForStatus(res, attempt);
            if (!wait || attempt >= attemptsFor(res.status) - 1) {
              const text = spentText ?? await res.text().catch(() => '');
              const how = limited ? tooLong(res) : null;
              // Still 401 after the refresh above: the sign-in itself is gone,
              // and the way back is on the Subs tab, not in trying again.
              const expired = res.status === 401;
              const msg = how
                ? `${who()} is rate limited for ${how}. Try again later.`
                : expired
                  ? `Codex sign-in expired: Refetch, or sign in again, on the Subs tab. (HTTP 401 ${text.slice(0, 200)})`
                  : `${who()}: HTTP ${res.status} ${text.slice(0, 200)}`;
              const code = limited ? 'rate_limited' : expired ? 'signin_expired' : OVERLOAD_STATUSES.has(res.status) ? 'overloaded' : 'backend_error';
              yield errorEvent(new ProviderError(code, msg));
              return;
            }

            yield limited
              ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
              : { type: 'retrying', status: res.status, attempt: attempt + 1, waitMs: wait.ms };
            try {
              await sleep(wait.ms, signal);
            } catch {
              yield doneEvent('aborted');
              return;
            }
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          currentCalls = [];
          roundUsage = null;
          // Whether this ask has shown anything, and what failed inside it.
          let spoke = false;
          let failure = null;

          try {
            read: while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data: ')) continue;
                const payload = trimmed.slice(6);
                if (payload === '[DONE]') break;
                try {
                  const data = JSON.parse(payload);
                  const item = data.item || data.output_item;

                  if (data.type === 'response.done' || data.type === 'response.completed') {
                    const u = data.response?.usage || data.usage;
                    if (u) {
                      // `input_tokens_details`, plural, as codex.exe's own
                      // `ResponseCompletedUsage` reads it; this read the
                      // singular, so a cached prefix was never seen (D276).
                      // `input_tokens` is the whole prompt, the cache a
                      // breakdown inside it.
                      const details = u.input_tokens_details ?? u.input_token_details;
                      roundUsage = {
                        prompt_tokens: u.input_tokens ?? u.prompt_tokens,
                        completion_tokens: u.output_tokens ?? u.completion_tokens,
                        total_tokens: u.total_tokens,
                        input_tokens_details: details,
                        output_tokens_details: u.output_tokens_details ?? u.output_token_details,
                        ...(Number.isFinite(details?.cached_tokens) ? { cache_read_input_tokens: details.cached_tokens } : {}),
                        ...(Number.isFinite(details?.cache_write_tokens) ? { cache_creation_input_tokens: details.cache_write_tokens } : {}),
                      };
                    }
                  } else if (data.type === 'response.failed' || data.type === 'error') {
                    // A response that failed after the stream opened (D434): too
                    // long for the window (`context_length_exceeded`) arrives
                    // here, and ignoring it read as a reply that said nothing.
                    // Overloaded, too, which is asked again below (D457).
                    const failed = data.response?.error ?? data.error ?? {};
                    const code = typeof failed.code === 'string' && failed.code ? failed.code
                      : typeof failed.type === 'string' && failed.type ? failed.type : 'backend_error';
                    failure = { code, message: failed.message ?? 'the response failed' };
                    break read;
                  } else if (data.type === 'response.reasoning_summary_text.delta' && data.delta) {
                    spoke = true;
                    yield thinkingEvent(data.delta);
                  } else if (data.type === 'response.output_text.delta' && data.delta) {
                    spoke = true;
                    lastText += data.delta;
                    yield textEvent(data.delta);
                  } else if (data.type === 'response.content_part.delta' && data.delta?.text) {
                    spoke = true;
                    lastText += data.delta.text;
                    yield textEvent(data.delta.text);
                  } else if (data.type === 'response.output_item.added' && item?.type === 'function_call') {
                    currentCalls.push({
                      id: item.id || `fc_${currentCalls.length}`,
                      call_id: item.call_id || item.id,
                      name: item.name,
                      arguments: item.arguments || '',
                    });
                  } else if (data.type === 'response.function_call_arguments.delta') {
                    const target = currentCalls.find((c) => c.id === data.item_id) || currentCalls[currentCalls.length - 1];
                    if (target) target.arguments += (data.delta || '');
                  } else if (data.type === 'response.function_call_arguments.done') {
                    const target = currentCalls.find((c) => c.id === data.item_id) || currentCalls[currentCalls.length - 1];
                    if (target && data.arguments) target.arguments = data.arguments;
                  } else if (data.type === 'response.output_item.done' && item?.type === 'function_call') {
                    const target = currentCalls.find((c) => c.id === item.id || c.call_id === item.call_id);
                    if (target && item.arguments) {
                      target.arguments = item.arguments;
                    }
                  }
                } catch {}
              }
            }
          } catch (err) {
            if (signal?.aborted) { yield doneEvent('aborted'); return; }
            failure = { code: 'connection_failed', message: err.message, dropped: true };
          } finally {
            reader.releaseLock();
          }

          if (!failure) break;
          const again = spoke ? null : streamRetryWait(failure, streamTry);
          if (!again) {
            yield errorEvent(new ProviderError(streamFailureCode(failure), streamFailureMessage(who(), failure, { spoke, tries: streamTry + 1 })));
            return;
          }
          yield { type: 'retrying', status: null, kind: again.kind, attempt: streamTry + 1, waitMs: again.ms, message: failure.message };
          try {
            await sleep(again.ms, signal);
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }

        bank(roundUsage);

        // Calls with nobody here to run them belong to the caller: yield each
        // one and end the turn, which is what the client's own loop expects —
        // it runs them and comes back carrying the results.
        if (currentCalls.length > 0 && !runTools) {
          for (const call of currentCalls) {
            let input = {};
            try { input = call.arguments ? JSON.parse(call.arguments) : {}; } catch { input = {}; }
            yield { type: 'tool_use', id: call.id || call.call_id, callId: call.call_id, name: call.name, input, arguments: call.arguments };
          }
          yield doneEvent('tool_use', roundUsage);
          return;
        }

        if (currentCalls.length === 0 || !runTools) {
          yield withRounds(doneEvent('end_turn', turnTotals(roundUsage)), roundsFromResponses(inputItems.slice(start), { pictures, skip }), lastText);
          return;
        }

        const seen = guard.saw(currentCalls.map((c) => ({ name: c.name, arguments: c.arguments })));
        if (seen.round >= ROUNDS_WORTH_SAYING) {
          yield { type: 'tool_round', round: seen.round };
        }
        if (seen.stuck) {
          yield errorEvent(new ProviderError(
            'tool_loop_stuck',
            stuckMessage(currentCalls.map((c) => ({ name: c.name })), REPEAT_LIMIT),
          ));
          return;
        }

        // Execute tool calls and feed back into Responses API input. Agent calls
        // in the round run together, the rest in turn (`runToolRound`).
        const outcomes = await runToolRound(
          currentCalls.map((call) => {
            let input = {};
            try {
              input = call.arguments ? JSON.parse(call.arguments) : {};
            } catch {
              input = {};
            }
            return { name: call.name, input };
          }),
          executeTool,
          { stopped: () => Boolean(signal?.aborted) },
        );
        for (const [i, call] of currentCalls.entries()) {
          if (!outcomes[i]) { yield doneEvent('aborted'); return; }
          const { result } = outcomes[i];
          inputItems.push({
            id: call.id,
            type: 'function_call',
            call_id: call.call_id,
            name: call.name,
            arguments: call.arguments,
          });
          inputItems.push({
            type: 'function_call_output',
            call_id: call.call_id,
            output: String(result?.content ?? ''),
          });
        }
        // Pictures the model asked to see (D418): one message after every
        // output of the round, so each call keeps its output next to it.
        const seenPictures = outcomes.flatMap((o) => (Array.isArray(o?.result?.images) ? o.result.images : []));
        if (seenPictures.length) {
          const shown = {
            role: 'user',
            content: [
              { type: 'input_text', text: seenPicturesText(seenPictures) },
              ...seenPictures.map((i) => ({ type: 'input_image', image_url: `data:${i.mediaType};base64,${i.data}` })),
            ],
          };
          inputItems.push(shown);
          skip.add(shown);
          currentCalls.forEach((call, i) => {
            const images = outcomes[i]?.result?.images;
            if (Array.isArray(images) && images.length) pictures.set(call.call_id, images);
          });
        }

        // Condense older tool results in-flight so long agentic loops stay within budget
        // The model's own window: a flat 1,050,000 put the half-window trigger
        // at 525,000 tokens whatever the model was (D278).
        const contextLimit = (platform ? keyBudget(model) : subLimits(account, model, storeOpts)?.contextTokens) ?? 272_000;
      compactResponsesTools(inputItems, { contextLimit, from: start });
      }
    } else {
      // Pay-as-you-go developer API key fallback (Chat Completions API)
      // A reply's kept rounds (D477) go back as the messages they were sent
      // as, and a reply's words as blocks as its words.
      const conversation = messages.flatMap((m) => (isRoundLine(m) ? chatMessagesOf(m) : [{
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: typeof m.content === 'string' ? m.content : (assistantWords(m) ?? JSON.stringify(m.content)),
      }]));
      if (system && !conversation.some((m) => m.role === 'system')) {
        conversation.unshift({ role: 'system', content: system });
      }
      // What this turn adds from here is handed back on `done` (D477).
      const start = conversation.length;
      const pictures = new Map();
      const skip = new Set();
      // And the rounds finished so far, for a turn stopped before `done` (D537).
      keepRounds?.(() => roundsFromChat(conversation.slice(start), { pictures, skip }));

      const guard = createLoopGuard(REPEAT_LIMIT);

      while (true) {
        const reqBody = {
          model,
          messages: conversation,
          stream: true,
          ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
          ...(sendTools ? { tools: asChatCompletionsTools(tools) } : {}),
          ...(sendTools && toolChoice ? { tool_choice: toResponsesToolChoice(toolChoice) } : {}),
        };
        if (effort && effort !== 'none') {
          reqBody.reasoning_effort = effort;
        }

        // Asked again after a failure inside the stream, as above (D457).
        let res;
        let toolCalls;
        let assistantText;
        let roundUsage;
        for (let streamTry = 0; ; streamTry += 1) {
          for (let attempt = 0; attempt < OVERLOAD_ATTEMPTS; attempt++) {
            try {
              res = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                  authorization: `Bearer ${token}`,
                  'content-type': 'application/json',
                },
                body: JSON.stringify(reqBody),
                signal,
              });
            } catch (err) {
              if (signal?.aborted) { yield doneEvent('aborted'); return; }
              if (attempt >= MAX_ATTEMPTS - 1) {
                yield errorEvent(new ProviderError('connection_failed', err.message));
                return;
              }
              // A connection that never landed: the shared ladder, said, as the
              // other subscriptions do. It waited 0.4 s twice with no word, so
              // the turn sat still and then failed.
              const wait = retryWaitFor(null, attempt);
              yield { type: 'retrying', status: null, attempt: attempt + 1, waitMs: wait.ms, message: err.message };
              try {
                await sleep(wait.ms, signal);
              } catch {
                yield doneEvent('aborted');
                return;
              }
              continue;
            }

            if (res.ok) break;

            const limited = res.status === 429;
            const wait = waitForStatus(res, attempt);
            if (!wait || attempt >= attemptsFor(res.status) - 1) {
              const text = await res.text().catch(() => '');
              const code = limited ? 'rate_limited' : OVERLOAD_STATUSES.has(res.status) ? 'overloaded' : 'backend_error';
              yield errorEvent(new ProviderError(code, `OpenAI: HTTP ${res.status} ${text.slice(0, 200)}`));
              return;
            }

            yield limited
              ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
              : { type: 'retrying', status: res.status, attempt: attempt + 1, waitMs: wait.ms };
            try {
              await sleep(wait.ms, signal);
            } catch {
              yield doneEvent('aborted');
              return;
            }
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          toolCalls = [];
          assistantText = '';
          roundUsage = null;
          let spoke = false;
          let failure = null;

          try {
            read: while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data: ')) continue;
                const payload = trimmed.slice(6);
                if (payload === '[DONE]') break;
                try {
                  const data = JSON.parse(payload);
                  // An error chunk mid-stream: overloaded, as often as not (D457).
                  if (data.error) {
                    failure = { code: data.error.code ?? data.error.type, status: data.error.status, message: data.error.message };
                    break read;
                  }
                  const choice = data.choices?.[0];
                  const delta = choice?.delta;
                  if (delta?.reasoning_content) {
                    spoke = true;
                    yield thinkingEvent(delta.reasoning_content);
                  } else if (delta?.reasoning) {
                    spoke = true;
                    yield thinkingEvent(delta.reasoning);
                  }
                  if (delta?.content) {
                    spoke = true;
                    yield textEvent(delta.content);
                    assistantText += delta.content;
                  }
                  if (delta?.tool_calls) {
                    for (const tc of delta.tool_calls) {
                      const at = tc.index ?? toolCalls.length;
                      toolCalls[at] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
                      if (tc.id) toolCalls[at].id += tc.id;
                      if (tc.function?.name) toolCalls[at].function.name += tc.function.name;
                      if (tc.function?.arguments) toolCalls[at].function.arguments += tc.function.arguments;
                    }
                  }
                  if (data.usage) {
                    const cached = data.usage.prompt_tokens_details?.cached_tokens;
                    roundUsage = {
                      prompt_tokens: data.usage.prompt_tokens ?? data.usage.input_tokens,
                      completion_tokens: data.usage.completion_tokens ?? data.usage.output_tokens,
                      ...(Number.isFinite(cached) ? { cache_read_input_tokens: cached } : {}),
                    };
                  }
                } catch {}
              }
            }
          } catch (err) {
            if (signal?.aborted) { yield doneEvent('aborted'); return; }
            failure = { code: 'connection_failed', message: err.message, dropped: true };
          } finally {
            reader.releaseLock();
          }

          if (!failure) break;
          const again = spoke ? null : streamRetryWait(failure, streamTry);
          if (!again) {
            yield errorEvent(new ProviderError(streamFailureCode(failure), streamFailureMessage('OpenAI', failure, { spoke, tries: streamTry + 1 })));
            return;
          }
          yield { type: 'retrying', status: null, kind: again.kind, attempt: streamTry + 1, waitMs: again.ms, message: failure.message };
          try {
            await sleep(again.ms, signal);
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }

        bank(roundUsage);

        const validCalls = toolCalls.filter(Boolean);
        if (validCalls.length > 0 && !runTools) {
          for (const call of validCalls) {
            let input = {};
            try { input = call.function?.arguments ? JSON.parse(call.function.arguments) : {}; } catch { input = {}; }
            yield { type: 'tool_use', id: call.id, callId: call.id, name: call.function?.name, input, arguments: call.function?.arguments };
          }
          yield doneEvent('tool_use', roundUsage);
          return;
        }

        if (validCalls.length === 0 || !runTools) {
          yield withRounds(doneEvent('end_turn', turnTotals(roundUsage)), roundsFromChat(conversation.slice(start), { pictures, skip }), assistantText);
          return;
        }

        const seen = guard.saw(validCalls.map((c) => ({ name: c.function?.name, arguments: c.function?.arguments })));
        if (seen.round >= ROUNDS_WORTH_SAYING) {
          yield { type: 'tool_round', round: seen.round };
        }
        if (seen.stuck) {
          yield errorEvent(new ProviderError(
            'tool_loop_stuck',
            stuckMessage(validCalls.map((c) => ({ name: c.function?.name })), REPEAT_LIMIT),
          ));
          return;
        }

        conversation.push({
          role: 'assistant',
          content: assistantText || null,
          tool_calls: validCalls,
        });

        const outcomes = await runToolRound(
          validCalls.map((call) => {
            let input = {};
            try {
              input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
            } catch {
              input = {};
            }
            return { name: call.function.name, input };
          }),
          executeTool,
          { stopped: () => Boolean(signal?.aborted) },
        );
        for (const [i, call] of validCalls.entries()) {
          if (!outcomes[i]) { yield doneEvent('aborted'); return; }
          const { result } = outcomes[i];
          conversation.push({
            role: 'tool',
            tool_call_id: call.id,
            content: String(result?.content ?? ''),
          });
        }
        // Pictures the model asked to see (D418), as a user message after the tool messages.
        const seenPictures = outcomes.flatMap((o) => (Array.isArray(o?.result?.images) ? o.result.images : []));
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
          validCalls.forEach((call, i) => {
            const images = outcomes[i]?.result?.images;
            if (Array.isArray(images) && images.length) pictures.set(call.id, images);
          });
        }

        // Condense older tool results: this turn's only (D477).
        compactOpenAiTools(conversation, { from: start });
      }
    }
  }

  async function test() {
    if (platform) return connected() ? { ok: true } : { ok: false, code: 'not_connected', detail: `${who()} is gone.` };
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Codex.' };
    try {
      await accessToken({ home, account });
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err.code ?? 'oauth_failed', detail: err.message };
    }
  }

  function setModel(next) {
    active = next;
    return { name, model: next, changed: true };
  }

  /**
   * One picture, from the endpoint the Codex client calls (D378): generations,
   * or edits when there are pictures to change. Its own sign-in and headers,
   * as a turn sends them, and the client's turn header. One more try on a
   * dropped connection, a 5xx, or a 401 after refreshing the token.
   */
  async function generateImage(args = {}) {
    if (platform) return generatePlatformImage(args);
    return generateSubImage(args);
  }

  /** The picture model a key call uses: the one asked for, which the key must list, else its first ticked (D385). */
  function pictureModel(record, asked) {
    if (asked) {
      if (!imageModelsOf(record).includes(asked)) throw new ProviderError('no_image_model', `${who()} does not list ${asked}.`);
      return asked;
    }
    const first = keyTicks().image[0];
    if (!first) throw new ProviderError('no_image_model', `No picture model is ticked on ${who()}: tick one on Model → Keys, or choose one in this chat's Settings.`);
    return first;
  }

  /**
   * One picture through a platform key (D379): `/v1/images/generations`, or
   * `/v1/images/edits` as multipart when there are pictures to change. Billed
   * to the key's organization, so one try and no more, except a dropped
   * connection or a 5xx before anything was made.
   */
  async function generatePlatformImage({
    prompt, aspectRatio = null, resolution = null, quality = null, outputFormat = null, compression = null, transparent = false, references = [], mask = null, signal,
    model = null, count = 1, frames = null, frameMs = null, complexity = null,
  } = {}) {
    const record = keyRecord();
    if (!record) throw new ProviderError('not_connected', `${who()} is gone: add it again on Model → Keys.`);
    const edit = references.length > 0;
    // A mask marks what to redraw in the first picture (D410), so it needs one.
    if (mask && !edit) throw new ProviderError('image_failed', 'A mask needs a picture to edit: pass one in reference_images.');
    // The model a chat's Settings chose, else the first picture model ticked
    // on the key (D385).
    const imageModel = pictureModel(record, model);
    const gif = outputFormat === 'gif';
    const fields = {
      model: imageModel,
      prompt,
      // A GIF's frames sized to fit OpenAI's frame sheet (D648).
      size: gif ? gifFrameSize(aspectRatio, frames ?? GIF_FRAMES.default) : codexImageSize(aspectRatio, resolution),
      ...imageExtras({ quality, outputFormat, compression }),
      background: transparent ? 'transparent' : 'opaque',
      ...(gif && frames ? { frame_count: frames } : {}),
      ...(gif && frameMs ? { frame_duration_ms: frameMs } : {}),
      // How much it plans the picture (D656): gpt-image-2.6's alone; 2.5 refuses it.
      ...(complexity ? { complexity } : {}),
    };
    // An SVG needs the text model that writes it (D648); the effort it writes
    // at is the picture's (D656). In a form, from pictures, as `svg[model]`
    // and `svg[reasoning][effort]` (D668, measured).
    if (outputFormat === 'svg') fields.svg = { model: OPENAI_SVG_AUTHOR, ...(complexity ? { reasoning: { effort: complexity } } : {}) };
    const request = () => {
      if (!edit) {
        // Several in one request (D437): the Images API's `n`, 1–10.
        return { headers: { authorization: `Bearer ${record.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...fields, n: count }) };
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) {
        if (k !== 'svg') { form.append(k, v); continue; }
        form.append('svg[model]', v.model);
        if (v.reasoning?.effort) form.append('svg[reasoning][effort]', v.reasoning.effort);
      }
      if (count > 1) form.append('n', String(count));
      for (const [i, r] of references.entries()) {
        const ext = r.mediaType.split('/')[1] === 'jpeg' ? 'jpg' : r.mediaType.split('/')[1];
        form.append('image[]', new Blob([Buffer.from(r.data, 'base64')], { type: r.mediaType }), `reference-${i + 1}.${ext}`);
      }
      // Transparent where the first picture is to be redrawn (D410).
      if (mask) form.append('mask', new Blob([Buffer.from(mask.data, 'base64')], { type: 'image/png' }), 'mask.png');
      // No content-type: `fetch` writes the multipart boundary itself.
      return { headers: { authorization: `Bearer ${record.key}` }, body: form };
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const limit = AbortSignal.timeout(CODEX_IMAGE_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(`${OPENAI_API}/images/${edit ? 'edits' : 'generations'}`, {
          method: 'POST',
          ...request(),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
        if (attempt === 0 && !limit.aborted) continue;
        throw new ProviderError('connection_failed', limit.aborted
          ? `OpenAI made no picture within ${CODEX_IMAGE_TIMEOUT_MS / 1000} s.`
          : `Could not reach OpenAI: ${err.message}`);
      }
      const text = await res.text();
      if (!res.ok) {
        if (res.status >= 500 && attempt === 0) continue;
        if (res.status === 401 || res.status === 403) {
          throw new ProviderError('key_refused', `${who()} was refused (HTTP ${res.status}): replace it on Model → Keys.`);
        }
        if (res.status === 429 && outOfCredit(text)) {
          throw new ProviderError('credits_exhausted', `${who()}: the API organization has no credit left. Check Billing → Credit grants on platform.openai.com.`);
        }
        throw new ProviderError('image_failed', `OpenAI refused the picture (HTTP ${res.status}): ${errorText(text)}`);
      }
      let data;
      try { data = JSON.parse(text); } catch { throw new ProviderError('image_failed', 'OpenAI answered with something that is not JSON.'); }
      // Every picture it sent (D437), the first as before.
      const all = (Array.isArray(data?.data) ? data.data : []).map((d) => d?.b64_json).filter((b) => typeof b === 'string' && b);
      if (!all.length) throw new ProviderError('image_failed', 'OpenAI answered with no picture.');
      const format = data.output_format === 'jpg' ? 'jpeg' : (data.output_format || 'png');
      const mediaType = format === 'svg' ? 'image/svg+xml' : `image/${format}`;
      return {
        data: Buffer.from(all[0], 'base64'), mediaType, model: imageModel, size: data.size ?? null, usage: data.usage ?? null,
        // What it cost (D648 → D657): the picture by its tokens, an SVG's author by its own.
        cost: keyPictureCost(imageModel, data),
        ...(all.length > 1 ? { extra: all.slice(1).map((b) => ({ data: Buffer.from(b, 'base64'), mediaType })) } : {}),
      };
    }
    throw new ProviderError('image_failed', 'OpenAI made no picture.');
  }

  async function generateSubImage({ prompt, aspectRatio = null, resolution = null, quality = null, outputFormat = null, compression = null, transparent = false, references = [], signal } = {}) {
    if (!connected()) throw new ProviderError('not_connected', 'Not signed in to Codex — connect it on the Subs tab.');
    let token;
    try {
      token = await accessToken({ home, account });
    } catch (err) {
      throw new ProviderError('signin_expired', `Codex sign-in expired: sign in again, or Refetch, on the Subs tab. (${err.message})`);
    }
    if (isApiKey(token)) {
      throw new ProviderError('unsupported', 'Pictures are made through a Codex sign-in, not an API key.');
    }
    const accountId = readSub(account, storeOpts)?.accountId;
    const edit = references.length > 0;
    const body = {
      ...(edit ? { images: references.map((r) => ({ image_url: `data:${r.mediaType};base64,${r.data}` })) } : {}),
      prompt,
      model: CODEX_IMAGE_MODEL,
      background: transparent ? 'transparent' : 'opaque',
      ...imageExtras({ quality, outputFormat, compression }),
      size: codexImageSize(aspectRatio, resolution),
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const headers = {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': subUserAgent(SUB_ID, { config, home, account }),
        'x-codex-image-turn-id': randomUUID(),
        ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}),
      };
      const limit = AbortSignal.timeout(CODEX_IMAGE_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(`${CODEX_IMAGES}/${edit ? 'edits' : 'generations'}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
        if (attempt === 0) continue;
        throw new ProviderError('connection_failed', limit.aborted
          ? `Codex made no picture within ${CODEX_IMAGE_TIMEOUT_MS / 1000} s.`
          : `Could not reach Codex: ${err.message}`);
      }
      if (res.status === 401 && attempt === 0) {
        try {
          token = await accessToken({ home, forceRefresh: true, account });
          continue;
        } catch { /* said below, as the 401 it is */ }
      }
      const text = await res.text();
      if (!res.ok) {
        if (res.status >= 500 && attempt === 0) continue;
        let detail = text.slice(0, 300);
        try { detail = JSON.parse(text)?.error?.message ?? JSON.parse(text)?.detail ?? detail; } catch { /* as text */ }
        throw new ProviderError(res.status === 401 ? 'signin_expired' : 'image_failed', res.status === 401
          ? 'Codex sign-in expired: sign in again, or Refetch, on the Subs tab.'
          : `Codex refused the picture (HTTP ${res.status}): ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
      }
      let data;
      try { data = JSON.parse(text); } catch { throw new ProviderError('image_failed', 'Codex answered with something that is not JSON.'); }
      const b64 = data?.data?.[0]?.b64_json;
      if (typeof b64 !== 'string' || !b64) throw new ProviderError('image_failed', 'Codex answered with no picture.');
      const format = data.output_format === 'jpg' ? 'jpeg' : (data.output_format || 'png');
      return { data: Buffer.from(b64, 'base64'), mediaType: `image/${format}`, model: CODEX_IMAGE_MODEL, size: data.size ?? null };
    }
    throw new ProviderError('image_failed', 'Codex made no picture.');
  }

  const self = {
    name,
    type: platform ? KEY_TYPE : 'codex',
    generateImage,
    // A key's ticked picture and speech models, for a chat's Settings (D385).
    ...(platform ? { pictureModels: () => keyTicks().image, speechModels: () => keyTicks().speech } : {}),
    // How many pictures one request may ask for (D437): `n` goes to 10 on a key; a sign-in makes one.
    ...(platform ? { picturesPerRequest: () => OPENAI_N_MAX } : {}),
    supportsTools: true,
    count,
    get model() { return currentModel(); },
    // A key budgets by its model's page (D541); a sign-in by what its backend said.
    get contextTokens() { return platform ? keyBudget(currentModel()) ?? KEY_BUDGET_FALLBACK : limitsNow().contextTokens ?? 128000; },
    get models() {
      // The output ceiling rides here rather than on `describe`, which reports
      // only what a request carries — and no Codex request carries a cap.
      if (platform) return offered().map((id) => ({ id, vendor: 'openai', contextTokens: keyBudget(id) ?? KEY_BUDGET_FALLBACK }));
      return offered().map((id) => {
        const stated = subLimits(account, id, storeOpts);
        return { id, vendor: 'openai', contextTokens: stated?.contextTokens, maxOutputTokens: stated?.maxOutputTokens };
      });
    },
    // Whether this subscription can answer at all. `currentModel()` falls back
    // to a hard-coded id when nothing is ticked, so a signed-out subscription
    // still reports a model and was offered as a choice that could only fail —
    // the surfaces need to be able to tell those apart.
    get connected() { return connected(); },
    // The same shape `openai-compat` publishes, so a surface draws one effort
    // control for both kinds. A subscription's rung is per subscription rather
    // than per model, which is why there is no `byModel` here.
    // `fastModels`: the ticked models the backend offers at its faster tier,
    // which is where the panel offers the Fast switch (D277).
    get options() {
      // A ticked model with a rung of its own says it (D533), so the Chat
      // control shows what a turn on it would send.
      // A key (D587) names every ticked model, as an API provider does: the
      // panel reads a non-subscription's rungs per model, so a key that named
      // none had a control on its first model alone.
      const byModel = Object.fromEntries(offered().filter((id) => platform || modelEffort(id))
        .map((id) => [id, { efforts: effortsFor(id), effort: currentEffort(id) }]));
      return {
        efforts: platform ? PLATFORM_EFFORTS : EFFORTS,
        effort: currentEffort(),
        ...(Object.keys(byModel).length ? { byModel } : {}),
        // A key's Fast is its own switch on Model → Keys, not the Chat
        // dropdown, so it offers none here (D379).
        fastModels: platform ? [] : offered().filter((id) => subLimits(account, id, storeOpts)?.fast === true),
      };
    },
    describe,
    stream,
    test,
    setModel,
  };
  // What a key is called on Model → Keys, read live so a rename shows at the
  // next list. Defined, not spread: a spread reads a getter once.
  if (platform) Object.defineProperty(self, 'label', { get: () => keyRecord()?.label ?? name, enumerable: true });
  return self;
}
