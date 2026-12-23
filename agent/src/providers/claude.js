import { subUserAgent } from '../subs/user-agent.js';
import { ProviderError, textEvent, thinkingEvent, doneEvent, errorEvent } from './base.js';
import { accessToken } from '../subs/claude/auth.js';
import { DEFAULT_EFFORT, EFFORTS, MODEL_EFFORTS } from '../subs/claude/constants.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';
import { estimateTokens } from './tokenizer.js';
import {
  waitForStatus, sleep, tooLong, MAX_ATTEMPTS, OVERLOAD_ATTEMPTS, OVERLOAD_STATUSES, attemptsFor,
  streamRetryWait, streamFailureCode, streamFailureMessage,
} from './rate-limit.js';
import { anthropicToolResult } from './content.js';

const SUB_ID = 'claude';
// Where a turn goes when its own model stays rate limited (D279).
const HAIKU = 'claude-haiku-4-5-20251001';

// Stable prefix observed in a decoded official /v1/messages request. The
// official client appends per-request correlation fields; AIDA must not copy
// identifiers captured from somebody else's turn.
//
// The three characters after the version are not part of the version: 2.1.289
// sent `81d`, `f4d` and `69e` in one capture, the same one for the same first
// user message whatever the model. It is derived from that message, by a
// formula not yet known, and the backend has accepted a fixed one so far (D275).
export const CLAUDE_BILLING_HEADER =
  'x-anthropic-billing-header: cc_version=2.1.357.b80; cc_entrypoint=claude-vscode;';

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

/** A fixed thinking budget per rung, for the families that take one. */
const BUDGET_FOR_RUNG = {
  low: 1024,
  medium: 2048,
  high: 4096,
  xhigh: 8192,
  max: 16384,
};

/** A platform API key, which is billed as itself and carries no billing line. */
function isApiKey(token) {
  return Boolean(token) && token.startsWith('sk-ant-api');
}

/**
 * The system a subscription request actually carries.
 *
 * A subscription token is answered only beside the billing line the official
 * client sends, so it is put first unless the caller's text already has one.
 * Shared by `stream` and by Overview's preview (`wireSystem`), which showed
 * the system text without it — short by a line, and by that line's characters
 * in the count.
 *
 * **The billing line is a block of its own, never a prefix on the text.** It
 * was prepended to the system string, and the backend discards a system block
 * that carries the billing line — so it discarded the whole prompt with it.
 * Measured: a 33,600-character system string counted as 16 input tokens, and
 * asked about its own contents the model answered that it had been given no
 * text. The same text as a second block counted 14,420 tokens, was answered
 * from, and was read back from the cache on the next request. Claude Code
 * sends the line as a separate first block, which is the shape kept here.
 */
/**
 * The system prompt's parts as Claude's system blocks, with a cache breakpoint
 * at the end of the stable prefix (D276).
 *
 * The parts come from the route in the order they are sent: the instruction,
 * the skills and the working directory, which hold for the whole conversation,
 * then memory, which changes on every compaction and every long-memory edit.
 * A breakpoint is only written where a marker is, so with one at the end of
 * the request alone a memory change missed everything after the tools. With
 * one here too, it still reads the stable part back. Five minutes by default,
 * with no `ttl` sent; an hour when the conversation asks for it (D306), as
 * `ttl: "1h"` on this breakpoint and on the request's, so the two never mix
 * lengths. No `scope`.
 *
 * Returns null for no text at all, which leaves `system` off the request.
 */
export function systemBlocks(parts, cacheTtl = null) {
  const text = (list) => list.map((part) => part.text).filter(Boolean).join('\n\n');
  const stable = text(parts.filter((part) => part.stable));
  const changing = text(parts.filter((part) => !part.stable));
  const blocks = [
    ...(stable ? [{ type: 'text', text: stable, cache_control: cacheControl(cacheTtl) }] : []),
    ...(changing ? [{ type: 'text', text: changing }] : []),
  ];
  return blocks.length ? blocks : null;
}

/** The cache lengths a conversation can choose (D306): five minutes, or an hour. */
export const CACHE_TTLS = ['5m', '1h'];

/**
 * The models the hour is offered on: the ones measured reading their cache
 * back on the subscription (D325). `claude-opus-5` wrote its whole prefix
 * again on every request and read 0 of 9, so a longer cache only costs more
 * there; it and every model not measured keep five minutes, and the panel
 * hides the switch for them. `claude-fable-5-2` was measured later (D605):
 * 32,307 tokens written for the hour, then read back 2 of 2.
 */
export const CACHE_TTL_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-fable-5-2'];

/**
 * One breakpoint's `cache_control`. Five minutes is the wire's default and is
 * sent as it always was, with no `ttl`; an hour says so.
 */
export function cacheControl(cacheTtl = null) {
  return cacheTtl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

export function withBillingHeader(system, { viaKey, header }) {
  if (viaKey) return system;
  if (!system) return header;
  if (typeof system === 'string') {
    return system.includes('x-anthropic-billing-header')
      ? system
      : [{ type: 'text', text: header }, { type: 'text', text: system }];
  }
  if (Array.isArray(system)) {
    const hasBilling = system.some((item) => typeof item?.text === 'string' && item.text.includes('x-anthropic-billing-header'));
    return hasBilling ? system : [{ type: 'text', text: header }, ...system];
  }
  return system;
}

/**
 * Which schema a model's thinking takes, by name.
 *
 * Two shapes, and a model accepts exactly one of them. The older families take
 * a fixed budget — `thinking: { type: 'enabled', budget_tokens }`. Opus 4.7
 * and later, the whole 5 family and Fable take **adaptive** thinking, where
 * the model decides how long to reason and `output_config.effort` is the only
 * dial: a fixed budget is refused outright.
 *
 * **Sending the wrong one is worse than an error.** A fixed budget on an
 * adaptive-only model is not rejected — it comes back as a thinking block
 * carrying a signature and no text at all, which looks exactly like a model
 * that did not reason. That is what was happening: Opus 5 *was* thinking on
 * every turn, and the panel had nothing to show for it because the request
 * asked in a dialect the model no longer speaks.
 *
 * **A name rule, deliberately, rather than a capability read.** Anthropic
 * publishes this per model on `GET /v1/models` and `subs/claude/api.js` throws
 * it away, so there is nothing in the record to read. A rule here is a table
 * to maintain — a family released next month is guessed until someone edits
 * this — and it is chosen because it works on a record that has already been
 * saved, needs no Refresh, and cannot be wrong about a model that is offline.
 * The version comparison is numeric rather than a list of ids for the one case
 * a list gets wrong: `claude-opus-4-9` has to be adaptive before anyone here
 * has heard of it.
 */
export function thinksAdaptively(model) {
  const id = String(model ?? '');
  // The 5 family and Fable, in either spelling the catalog carries
  // (`claude-opus-5` and `claude-5-opus` are both in `CLAUDE_MODELS`).
  if (/^claude-(fable|5-|(opus|sonnet|haiku)-5)/.test(id)) return true;
  // Point releases on 4: 4.7 and later reason adaptively, 4.6 and earlier take
  // a budget.
  const four = id.match(/^claude-(?:opus|sonnet|haiku)-4-(\d+)/);
  if (four) return Number(four[1]) >= 7;
  return false;
}

/**
 * How many cache breakpoints a request already carries, wherever they sit.
 *
 * The wire allows four, and the top-level one asked for below takes a slot of
 * its own — so a caller that already spent all four (Claude Code through the
 * gateway does its own placement) has to be left alone, or the request is
 * refused rather than cached.
 */
export function countCacheBreakpoints({ tools, system, messages } = {}) {
  let n = 0;
  const visit = (block) => { if (block && typeof block === 'object' && block.cache_control) n++; };
  for (const tool of Array.isArray(tools) ? tools : []) visit(tool);
  for (const block of Array.isArray(system) ? system : []) visit(block);
  for (const m of Array.isArray(messages) ? messages : []) {
    if (Array.isArray(m?.content)) m.content.forEach(visit);
  }
  return n;
}

const MAX_CACHE_BREAKPOINTS = 4;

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
  // Which account (D344): `claude-2` for a second one, the type for the first.
  const account = config.account ?? SUB_ID;
  let active = typeof config.model === 'string' ? config.model : null;

  const connected = () => Boolean(readSub(account, storeOpts));
  const offered = () => subSelection(account, storeOpts);

  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? 'claude-haiku-4-5-20251001';
  }

  /** The provider's configured rung, then the model's own (D533), then the account's. */
  function currentEffort(model = null) {
    return config.effort ?? modelEffort(model) ?? subEffort(account, { ...storeOpts, fallback: DEFAULT_EFFORT });
  }
  const modelEffort = (model) => (model && Object.hasOwn(MODEL_EFFORTS, model) ? MODEL_EFFORTS[model] : null);

  const limitsFor = (model) => subLimits(account, model, storeOpts) ?? {};
  const limitsNow = () => limitsFor(currentModel());
  const billingHeader = () => config.subs?.claude?.billingHeader || CLAUDE_BILLING_HEADER;

  /**
   * The system text a turn would carry, for a preview that has no token.
   *
   * Told apart by the stored access token's shape — the same test `stream`
   * makes of the live one.
   */
  function wireSystem(system) {
    const viaKey = isApiKey(readSub(account, storeOpts)?.accessToken ?? '');
    const wire = withBillingHeader(system, { viaKey, header: billingHeader() });
    // Overview shows text; the wire's blocks are read in order, one per line.
    return Array.isArray(wire) ? wire.map((block) => block?.text ?? '').join('\n') : wire;
  }

  /**
   * The parameters a turn carries, and `stream` builds its body from this.
   *
   * Two resolutions had drifted: the body took its output cap from the
   * provider's current model rather than the one named, raised it past a
   * thinking budget without saying so, and Overview claimed a temperature of
   * 0.7 that the route never passes and so never goes out. Everything that
   * decides a field is here now, and `thinkingFields` is the very pair the body
   * carries, so there is nothing left for `stream` to work out a second way.
   *
   * `effort` is what is on the wire: `output_config.effort` on an adaptive
   * model — `low` when the rung is `none`, because an adaptive model cannot be
   * told not to reason — and nothing on a budget model, whose rung becomes
   * `budget_tokens` instead.
   */
  function describe({ maxTokens = null, effort: reqEffort = null, model: forModel = null, thinkingBudget = null, temperature = undefined, cacheTtl = null } = {}) {
    const id = forModel || currentModel();
    const effort = reqEffort ?? currentEffort(id);
    const rung = effort && effort !== 'none' ? effort : null;
    // The named model's own ceiling, not whichever model the provider happens
    // to be pointed at — the distinction [D188](../../../SUMMARIZE.md#d188)
    // drew on the adapter next door.
    const stated = limitsFor(id);
    const model = toWireModel(id);
    const adaptive = thinksAdaptively(model);
    // A caller that named a budget wants the reasoning whatever the rung says.
    const wantsReasoning = Boolean(rung) || Boolean(thinkingBudget);
    let maxOutputTokens = maxTokens ?? config.maxTokens ?? stated.maxOutputTokens ?? 8192;

    let thinkingFields = {};
    let budget = null;
    if (adaptive) {
      /*
       * Adaptive: the model decides how long to reason, and `display` decides
       * whether it says any of it out loud.
       *
       * `summarized` is what makes the reasoning arrive as text — without it
       * the blocks come back empty and signed, which is a model thinking in
       * silence. So `none` gets adaptive thinking with no display and the
       * lowest effort: it still reasons, because it cannot be told not to,
       * and nothing is streamed for the panel to draw a box around.
       */
      thinkingFields = {
        thinking: wantsReasoning ? { type: 'adaptive', display: 'summarized' } : { type: 'adaptive' },
        output_config: { effort: rung ?? 'low' },
      };
    } else if (wantsReasoning) {
      // A stated budget wins over the rung. This wire takes the number, and the
      // rung is only ever this layer's approximation of one — a caller asking
      // for 32k that arrives as `medium` is handed 2048, a sixteenth of what it
      // asked for, with nothing anywhere reporting the cut.
      budget = Number.isFinite(thinkingBudget) && thinkingBudget > 0
        ? Math.floor(thinkingBudget)
        : (BUDGET_FOR_RUNG[effort] ?? 2048);
      thinkingFields = { thinking: { type: 'enabled', budget_tokens: budget } };
      // The cap has to clear the budget or the reply has no room at all.
      if (maxOutputTokens <= budget) maxOutputTokens = budget + 2048;
    }
    const thinks = Boolean(thinkingFields.thinking);

    return {
      model,
      maxOutputTokens,
      stream: true,
      effort: adaptive ? (rung ?? 'low') : null,
      /*
       * Which dialect this model's thinking is asked for in, and whether any
       * of it comes back as words.
       *
       * It said `adaptive` for every model on every rung, which was a claim
       * about the family rather than a reading of the request — and it was
       * wrong in both directions at once: the request went out with a fixed
       * budget, and on the rung that shows nothing it still read as if
       * reasoning would appear. Overview exists to show what is sent.
       */
      thinking: adaptive
        ? (wantsReasoning ? 'adaptive · summarized' : 'adaptive · quiet')
        : (budget ? `budget ${budget} · summarized` : 'off'),
      thinkingBudget: budget,
      thinkingFields,
      /*
       * No temperature beside thinking, in either dialect.
       *
       * Anthropic refuses any temperature but 1 on a request that thinks — it is
       * a rejected request rather than a cooler reply. Otherwise only the one a
       * caller passed: the route passes none, so a chat turn carries none.
       */
      temperature: !thinks && Number.isFinite(temperature) ? temperature : null,
      // Two breakpoints: the end of the stable system prefix, and the end of
      // the request (D271, D276) — five minutes, or an hour when the
      // conversation chose it (D306).
      cache: `ephemeral ${cacheTtl === '1h' ? '1h' : '5m'} · end of stable system, end of request`,
      cacheTtl: cacheTtl === '1h' ? '1h' : '5m',
      cacheMarkers: ['stable', 'end'],
      contextSize: null,
    };
  }

  function count(text) {
    return estimateTokens(text);
  }

  async function* stream({ messages = [], system, systemParts = null, tools, toolChoice, effort: turnEffort, signal, model: reqModel, maxTokens, temperature, thinkingBudget, cacheTtl = null } = {}) {
    if (!connected()) {
      yield errorEvent(new ProviderError('not_connected', 'Not signed in to Claude — connect it on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = await accessToken({ home, account });
    } catch (err) {
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message));
      return;
    }

    // One resolution for the body and for Overview: model, output cap, thinking
    // and temperature are all read off `describe`.
    const params = describe({ maxTokens, effort: turnEffort, model: reqModel || currentModel(), thinkingBudget, temperature, cacheTtl });
    const { model } = params;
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
          // Pictures the model asked to see go inside its tool result (D418).
          if (part?.type === 'tool_result') return anthropicToolResult(part);
          // A caller's cache breakpoint survives the rebuild: dropping it moves
          // where the cache ends without anyone asking.
          if (part?.type === 'text') {
            return part.cache_control
              ? { type: 'text', text: part.text, cache_control: part.cache_control }
              : { type: 'text', text: part.text };
          }
          return part;
        });
      }
      return String(content ?? '');
    }

    const formatted = messages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: formatClaudeContent(m.content),
    }));

    // Whether the request asked for the reasoning in words: a summarized
    // adaptive block or a budget. Read off what `describe` put on the wire, so
    // the silent-block remark below answers to the same request.
    const thinkingAsked = params.thinkingFields.thinking;
    const wantsReasoning = thinkingAsked?.type === 'enabled' || thinkingAsked?.display === 'summarized';
    const viaKey = isApiKey(token);
    // The route's parts when it sent them, so the stable prefix carries its
    // own breakpoint; a gateway caller's `system` goes as it came.
    const composed = Array.isArray(systemParts) && systemParts.length ? systemBlocks(systemParts, cacheTtl) : system;
    const effectiveSystem = withBillingHeader(composed, { viaKey, header: billingHeader() });

    const reqBody = {
      model,
      messages: formatted,
      max_tokens: params.maxOutputTokens,
      ...(params.temperature !== null ? { temperature: params.temperature } : {}),
      stream: true,
      ...(effectiveSystem ? { system: effectiveSystem } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(tools?.length && toolChoice ? { tool_choice: toAnthropicToolChoice(toolChoice) } : {}),
      // The thinking dialect and its effort, exactly as `describe` resolved
      // them for Overview — see the reasoning there.
      ...params.thinkingFields,
    };
    /*
     * Prompt caching, the server's KV cache for the prefix.
     *
     * Without a breakpoint nothing is cached, and every turn of a conversation
     * paid full input price for the whole history again. A top-level
     * `cache_control` puts the breakpoint on the last cacheable block, so each
     * turn writes the prefix and the next one reads it back at a tenth of the
     * price. Skipped only when the caller has used every slot already. The
     * stable system block carries the other one (`systemBlocks`, D276).
     */
    if (countCacheBreakpoints(reqBody) < MAX_CACHE_BREAKPOINTS) {
      reqBody.cache_control = cacheControl(cacheTtl);
    }
    const headers = {
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    };
    if (viaKey) {
      headers['x-api-key'] = token;
    } else {
      headers['authorization'] = `Bearer ${token}`;
      headers['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20';
      headers['user-agent'] = subUserAgent(SUB_ID, { config, home, account });
    }

    let res = null;
    let fallbackUsed = false;
    let refreshed = false;
    let attemptedModel = model;

    /*
     * One rule for every failure, the shared one in `rate-limit.js` (D279):
     * three attempts, a 429 or 529 waiting what the server asks or 15 s then
     * 30 s, anything else 0.4 s then 2 s, a dropped connection included. It
     * retried a 5xx and a limit and nothing else — a dropped connection or a
     * 4xx ended the turn on the first try. A 529 or 503 is an overload, and
     * waits 5 s, 10 s, 15 s (D457).
     *
     * The outer loop is the ask again after a failure inside the stream
     * (D457): an SSE \`error\` event, \`overloaded_error\` most of all, which
     * was not read at all and ended the turn as an empty reply, or a stream
     * that broke — while nothing of the reply has been shown.
     */
    for (let streamTry = 0; ; streamTry += 1) {
      for (let attempt = 0; attempt < OVERLOAD_ATTEMPTS; attempt++) {
        let dropped = null;
        try {
          res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers,
            body: JSON.stringify(reqBody),
            signal,
          });
        } catch (err) {
          if (signal?.aborted) { yield doneEvent('aborted'); return; }
          dropped = err;
          res = null;
        }
        if (res?.ok) break;

        // An expired or revoked session token: refresh it and send again at
        // once, the first time. This tested the helper `isApiKey` rather than
        // its answer, which is always truthy, so it never ran (D279).
        if (res?.status === 401 && !viaKey && !refreshed) {
          refreshed = true;
          try {
            const freshToken = await accessToken({ home, forceRefresh: true, account });
            if (freshToken && freshToken !== token) {
              token = freshToken;
              headers['authorization'] = `Bearer ${freshToken}`;
              attempt -= 1;
              continue;
            }
          } catch { /* The refresh failed: the ladder below decides. */ }
        }

        const limited = res?.status === 429 || res?.status === 529;
        const last = attempt >= attemptsFor(res?.status) - 1;
        const wait = last ? null : waitForStatus(res, attempt);
        if (wait) {
          yield res?.status === 429
            ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
            : { type: 'retrying', status: res?.status ?? null, attempt: attempt + 1, waitMs: wait.ms, ...(dropped ? { message: dropped.message } : {}) };
          try {
            await sleep(wait.ms, signal);
            continue;
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }

        /*
         * Still limited after the waits: once, on Haiku, and **said** — the
         * transcript names the model that answered, and a reply from another
         * model under the one picked is the surprise this used to be (D279).
         */
        if (limited && attemptedModel !== HAIKU && !fallbackUsed) {
          fallbackUsed = true;
          yield { type: 'model_fallback', from: attemptedModel, to: HAIKU, reason: `HTTP ${res.status}` };
          attemptedModel = HAIKU;
          reqBody.model = attemptedModel;
          const haikuMax = subLimits(account, attemptedModel, storeOpts)?.maxOutputTokens ?? 64000;
          if (reqBody.max_tokens > haikuMax) reqBody.max_tokens = haikuMax;
          attempt = -1; // three attempts of its own
          continue;
        }

        if (dropped) {
          yield errorEvent(new ProviderError('connection_failed', dropped.message));
          return;
        }
        break;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        // Still 401 after the refresh above: the sign-in itself is gone.
        const expired = res.status === 401 && !viaKey;
        const message = res.status === 429
          ? `Anthropic: HTTP 429 — ${attemptedModel} is rate limited and did not clear after ${MAX_ATTEMPTS} attempts${fallbackUsed ? ', on Haiku too' : ''}. ${text.slice(0, 200)}`.trim()
          : expired
            ? `Claude sign-in expired: Refetch, or sign in again, on the Subs tab. (HTTP 401 ${text.slice(0, 200)})`
            : `Anthropic: HTTP ${res.status} ${text.slice(0, 200)}`;
        const code = res.status === 429 ? 'rate_limited' : expired ? 'signin_expired' : OVERLOAD_STATUSES.has(res.status) ? 'overloaded' : 'backend_error';
        yield errorEvent(new ProviderError(code, message));
        return;
      }

      // A fallback is said by the `model_fallback` event above, beside the reply.
      // It was written into the reply itself, where it was saved as something
      // the model said, sent back to it next turn, and left under Opus's name (D279).

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const contentBlocks = [];
      let currentBlock = null;
      let stopReason = 'end_turn';
      /*
       * Whether the model reasoned, and whether it said any of it.
       *
       * A block that arrives signed and empty is a model that thought in
       * silence, and from the panel that is indistinguishable from one that did
       * not think at all — which is precisely the confusion that cost a live API
       * capture to settle. Told apart here, and said once at the end of the
       * block rather than guessed at above.
       */
      let reasoned = false;
      let reasonedAloud = false;
      let usage = { input_tokens: 0, output_tokens: 0, reported: false };
      // Whether this ask has shown anything, and what failed inside it (D457).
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
            try {
              const data = JSON.parse(trimmed.slice(6));
              if (data.type === 'error') {
                const failed = data.error ?? {};
                failure = { code: failed.type ?? 'api_error', message: failed.message ?? 'the response failed' };
                break read;
              }
              if (data.type === 'message_start') {
                if (data.message?.usage) {
                  const u = data.message.usage;
                  if (Number.isFinite(u.input_tokens)) usage.input_tokens = u.input_tokens;
                  if (Number.isFinite(u.output_tokens)) usage.output_tokens = u.output_tokens;
                  if (Number.isFinite(u.cache_creation_input_tokens)) usage.cache_creation_input_tokens = u.cache_creation_input_tokens;
                  if (Number.isFinite(u.cache_read_input_tokens)) usage.cache_read_input_tokens = u.cache_read_input_tokens;
                  if (Number.isFinite(u.cache_creation?.ephemeral_1h_input_tokens)) usage.write1h = u.cache_creation.ephemeral_1h_input_tokens;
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
                  spoke = true;
                  yield textEvent(text);
                } else if (data.delta?.type === 'thinking_delta' || data.delta?.thinking) {
                  const thinking = data.delta.thinking ?? '';
                  if (currentBlock && currentBlock.type === 'thinking') {
                    currentBlock.thinking += thinking;
                  }
                  if (thinking) reasonedAloud = true;
                  spoke = true;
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
                    spoke = true;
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
                    reasoned = true;
                    /*
                     * Once, at the end of the first silent block — saying it per
                     * block would write the same line three times in a turn that
                     * reasoned three times and showed none of it.
                     *
                     * And only where words were asked for. On the `none` rung
                     * the request deliberately carries no `display`, so every
                     * block is empty by arrangement: remarking on it would put a
                     * box on screen on exactly the rung that exists to have none.
                     */
                    if (!reasonedAloud && wantsReasoning) {
                      reasonedAloud = true;
                      spoke = true;
                      yield thinkingEvent('', 'Reasoned \u2014 no summary returned.');
                    }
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
                  if (Number.isFinite(data.usage.cache_creation_input_tokens)) usage.cache_creation_input_tokens = data.usage.cache_creation_input_tokens;
                  if (Number.isFinite(data.usage.cache_read_input_tokens)) usage.cache_read_input_tokens = data.usage.cache_read_input_tokens;
                  if (Number.isFinite(data.usage.cache_creation?.ephemeral_1h_input_tokens)) usage.write1h = data.usage.cache_creation.ephemeral_1h_input_tokens;
                  usage.reported = true;
                }
              }
            } catch {}
          }
        }
        if (!failure) {
          const finalUsage = usage.reported
            ? {
                /*
                 * The whole prompt, cached parts included.
                 *
                 * Anthropic's `input_tokens` is only what was *not* read from or
                 * written to the cache, so once caching works it collapses to the
                 * last few hundred tokens of a turn. The panel's context meter and
                 * its auto-compaction read `prompt_tokens` as the prompt's size: a
                 * conversation 100,000 tokens deep would have read as nearly
                 * empty and never compacted. `input_tokens` stays Anthropic's own,
                 * for the gateway's Claude Code clients, which read it that way.
                 */
                prompt_tokens: usage.input_tokens
                  + (usage.cache_creation_input_tokens ?? 0)
                  + (usage.cache_read_input_tokens ?? 0),
                completion_tokens: usage.output_tokens,
                input_tokens: usage.input_tokens,
                output_tokens: usage.output_tokens,
                /*
                 * Kept when zero (D461): Anthropic says both on every call, and
                 * a read of 0 is the miss Overview exists to show. Dropped, it
                 * read as a call that said nothing about its cache.
                 */
                ...(Number.isFinite(usage.cache_creation_input_tokens) ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}),
                ...(Number.isFinite(usage.cache_read_input_tokens) ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}),
                // How much of the write was for an hour, as Anthropic splits it.
                ...(Number.isFinite(usage.write1h) ? {
                  cache_creation: {
                    ephemeral_5m_input_tokens: Math.max(0, (usage.cache_creation_input_tokens ?? 0) - usage.write1h),
                    ephemeral_1h_input_tokens: usage.write1h,
                  },
                } : {}),
              }
            : null;
          yield { ...doneEvent(stopReason, finalUsage), content: contentBlocks };
        }
      } catch (err) {
        if (signal?.aborted) { yield doneEvent('aborted'); return; }
        failure = { code: 'connection_failed', message: err.message, dropped: true };
      } finally {
        reader.releaseLock();
      }

      if (!failure) return;
      const again = spoke ? null : streamRetryWait(failure, streamTry);
      if (!again) {
        yield errorEvent(new ProviderError(streamFailureCode(failure), streamFailureMessage('Claude', failure, { spoke, tries: streamTry + 1 })));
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
  }

  async function test() {
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Claude.' };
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

  return {
    name,
    type: 'claude',
    supportsTools: true,
    count,
    get model() { return currentModel(); },
    get contextTokens() { return limitsNow().contextTokens ?? 200000; },
    get models() {
      return offered().map((id) => ({ id, vendor: 'anthropic', contextTokens: subLimits(account, id, storeOpts)?.contextTokens }));
    },
    // Whether this subscription can answer at all. `currentModel()` falls back
    // to a hard-coded id when nothing is ticked, so a signed-out subscription
    // still reports a model and was offered as a choice that could only fail —
    // the surfaces need to be able to tell those apart.
    get connected() { return connected(); },
    // The same shape `openai-compat` publishes, so a surface draws one effort
    // control for both kinds. A subscription's rung is per subscription rather
    // than per model, which is why there is no `byModel` here.
    // `cacheTtls`: the cache lengths a conversation can pick for this
    // subscription, which is where the panel offers the 5m / 1h switch (D306);
    // `cacheTtlModels`, the models it is offered on (D326).
    get options() {
      // A ticked model with a rung of its own says it (D533).
      const byModel = Object.fromEntries(offered().filter((id) => modelEffort(id))
        .map((id) => [id, { efforts: EFFORTS, effort: currentEffort(id) }]));
      return { efforts: EFFORTS, effort: currentEffort(), ...(Object.keys(byModel).length ? { byModel } : {}), cacheTtls: CACHE_TTLS, cacheTtlModels: CACHE_TTL_MODELS };
    },
    describe,
    wireSystem,
    stream,
    test,
    setModel,
  };
}
