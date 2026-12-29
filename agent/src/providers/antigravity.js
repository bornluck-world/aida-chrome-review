
import { estimateTokens } from './tokenizer.js';
import {
  waitForStatus, sleep, OVERLOAD_ATTEMPTS, OVERLOAD_STATUSES, attemptsFor,
  streamRetryWait, streamFailureCode, streamFailureMessage,
} from './rate-limit.js';
import { ProviderError, textEvent, thinkingEvent, doneEvent, errorEvent } from './base.js';
import { antigravityConfig, DEFAULT_EFFORT, EFFORTS } from '../subs/antigravity/constants.js';
import { subUserAgent } from '../subs/user-agent.js';
import { trajectoryIdFor } from '../sessions/keys.js';
import { accessToken, forgetAccess } from '../subs/antigravity/auth.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';
import { flatten, seenPicturesText } from './content.js';
import { parseSSE } from './sse.js';
import { log } from '../logger.js';
import { aidaHome } from '../config.js';
import {
  readKey, writeKey, GEMINI_API, GOOGLE_KEY_TYPE, keyModelLimits, imageModelsOf, tickedByUse, errorText, googleOutOfCredit, wireModelId,
} from './api-keys.js';
import { selectedModels } from './selection.js';
import { pictureCost, wordsCost } from './key-prices.js';
import { geminiPerRequest } from '../chat/image-params.js';

/**
 * A conversation's id as the IDE's `request.sessionId`: a signed 64-bit
 * integer, written as a decimal string (D275).
 *
 * The IDE sends the same one on every turn of a conversation, and the schema
 * names it `LLM_SESSION_ID`. It is sent to match the IDE, not for caching:
 * requests without it, or with a random one, still read the cached prefix, so
 * the cache is Google's own prefix match. FNV-1a, so one conversation always
 * hashes to the same number; an id that is already such a number is kept.
 */
export function sessionIdFor(id) {
  if (typeof id !== 'string' || !id) return null;
  if (/^-?\d{1,19}$/.test(id) && BigInt.asIntN(64, BigInt(id)) === BigInt(id)) return BigInt(id).toString();
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= BigInt(id.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return BigInt.asIntN(64, hash).toString();
}

/**
 * The `thinkingLevel` the IDE sends for a model, or null for none (D275).
 *
 * Only Claude models carry one, and it is the suffix of their name: the
 * backend turns it into Anthropic's `effort`. A Gemini or GPT-OSS model with a
 * `-low` or `-high` name sends a budget and no level — the capture shows
 * `gemini-3.8-flash-low` with `thinkingBudget: 1000` and nothing else.
 */
export function thinkingLevelFor(model) {
  if (typeof model !== 'string' || !/^claude-/.test(model)) return null;
  return { low: 'LOW', medium: 'MEDIUM', high: 'HIGH' }[model.match(/-(low|medium|high)$/)?.[1]] ?? null;
}

/**
 * The Antigravity subscription, as a provider.
 *
 * A subscription differs from the other three sources in *how you get to it* —
 * an OAuth sign-in on the Subs tab rather than a key or a download — but once
 * connected it answers a Chat turn like any other provider, so it is one. That
 * is what puts its models in the same dropdown, behind the same context line
 * and Overview, with no special case above this layer ([D178](../../../SUMMARIZE.md#d178)).
 *
 * Everything about its usability is read **live from the subs store** through
 * getters: whether it is connected, and which models the person ticked to show
 * in Chat. So connecting on the Subs tab makes its models appear in the picker
 * without the registry being rebuilt, and signing out removes them the same way.
 *
 * It speaks Gemini's dialect — `contents` rather than messages, `model` rather
 * than assistant, `functionDeclarations` rather than tools — and this file is
 * where that dialect stops. Above it a turn is the same turn, tools and skills
 * included ([D181](../../../SUMMARIZE.md#d181)).
 */

const SUB_ID = 'antigravity';

/** Gemini finish reasons → the house `stopReason`. */
function stopReasonOf(reason) {
  switch (reason) {
    case 'MAX_TOKENS': return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'LANGUAGE':
    case 'IMAGE_SAFETY':
    case 'IMAGE_PROHIBITED_CONTENT':
    case 'IMAGE_RECITATION': return 'refusal';
    default: return STOP_WORDS[reason] ? 'other' : 'end_turn';
  }
}

/**
 * Why Google ended a reply, in words, for every finish reason the reference
 * lists that is not an ordinary end (D383). Without these a reply that stopped
 * on a malformed tool call, a missing thought signature or personal data read
 * as an answer with nothing in it.
 */
const STOP_WORDS = {
  SAFETY: 'it was flagged for safety',
  RECITATION: 'it would have repeated source material',
  BLOCKLIST: 'it contained a blocked term',
  PROHIBITED_CONTENT: 'it was prohibited content',
  SPII: 'it contained sensitive personal information',
  LANGUAGE: 'the language is not supported',
  IMAGE_SAFETY: 'the picture was flagged for safety',
  IMAGE_PROHIBITED_CONTENT: 'the picture was prohibited content',
  IMAGE_RECITATION: 'the picture would have repeated source material',
  IMAGE_OTHER: 'the picture could not be made',
  NO_IMAGE: 'no picture was made',
  MALFORMED_FUNCTION_CALL: 'the model wrote a tool call that could not be read',
  UNEXPECTED_TOOL_CALL: 'the model called a tool it was not offered',
  TOO_MANY_TOOL_CALLS: 'the model made too many tool calls in one reply',
  MISSING_THOUGHT_SIGNATURE: 'a tool round went back without its thought signature',
  MALFORMED_RESPONSE: 'Google could not form a reply',
  OTHER: 'for a reason Google did not name',
};

/** The sentence a reply's end is said with, or null for an ordinary end (D383). */
export function stopDetailOf(reason, message = null, blocked = null) {
  if (blocked) {
    const words = STOP_WORDS[blocked] ?? 'for a reason Google did not name';
    return `Google blocked the message before answering (${blocked}): ${words}.${message ? ` ${message}` : ''}`;
  }
  if (!reason || !STOP_WORDS[reason]) return null;
  return `Google stopped the reply (${reason}): ${STOP_WORDS[reason]}.${message ? ` ${message}` : ''}`;
}

/**
 * Anthropic's `{ name, description, input_schema }` → Gemini's declarations.
 *
 * The house tool shape is Anthropic's, as it is for `openai-compat`, and
 * `input_schema` transfers to `parameters` untouched because `buildShellTool`
 * writes plain OpenAPI: object, properties, description, enum, required. If a
 * tool ever grows `$schema` or `additionalProperties`, Gemini refuses the whole
 * request with a 400 rather than ignoring the key — so that is the thing to
 * check first if a new tool will not go out.
 */
function toFunctionDeclarations(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    ...(tool.input_schema ? { parameters: tool.input_schema } : {}),
  }));
}

/**
 * Who made a model, read from its id.
 *
 * A subscription is not a vendor. Antigravity resells several houses' models —
 * Gemini, Claude, GPT-OSS — so stamping every one of them `antigravity` put the
 * *subscription* in the slot the Chat picker reserves for the maker, and a
 * Claude model read as `subs · antigravity · claude-sonnet-4-6`. The picker's
 * three columns are meant to answer three different questions, and two of them
 * were answering the same one.
 *
 * By prefix rather than a table of ids, because the list is the backend's and it
 * changes: `gemini-3.9-*` should be Google the day it appears, with no edit
 * here. Lowercase to match the vendors `api-catalog.js` already publishes, so
 * one dropdown does not mix `google` with `Google`.
 *
 * An unrecognised family answers `null`, and the picker falls back to naming the
 * subscription — which is the honest answer to "who made this?" when nothing
 * here knows.
 */
const VENDORS = [
  [/^gemini[-.]/, 'google'],
  [/^gemma[-.]/, 'google'],
  [/^claude[-.]/, 'anthropic'],
  [/^(gpt|o[134])[-.]/, 'openai'],
  [/^llama[-.]/, 'meta'],
  [/^(mistral|mixtral|codestral|magistral|devstral)[-.]/, 'mistral'],
  [/^qwen/, 'alibaba'],
  [/^deepseek[-.]/, 'deepseek'],
  [/^grok[-.]/, 'xai'],
  [/^kimi[-.]/, 'moonshot'],
  [/^glm[-.]/, 'zhipu'],
];

export function vendorOf(id) {
  const name = String(id ?? '').trim().toLowerCase();
  return VENDORS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/**
 * A part with nothing in it: no text, no call, no signature.
 *
 * Claude streams these through Antigravity — an empty `{ text: "" }` before a
 * function call and another after it — and the backend turns each one it is
 * sent back into an Anthropic text block, which Anthropic refuses outright:
 * `messages.1.content.0.text.text: Field required`. Gemini's side shrugs at
 * them, which is why a tool loop worked on every Gemini model and failed on
 * the second round of every Claude one.
 *
 * Narrow on purpose. "Replay verbatim" is still the rule ([D181](../../../SUMMARIZE.md#d181)):
 * a part can carry a signature on an empty text, and that one is load-bearing
 * — only a part whose every key is empty prose is dropped.
 */
function isEmptyPart(part) {
  if (!part || typeof part !== 'object') return false;
  const keys = Object.keys(part);
  return keys.every((k) => k === 'text' || k === 'thought') && !part.text;
}

/**
 * A model turn's parts, shaped the way the IDE sends them back.
 *
 * Claude's reasoning arrives through Antigravity in fragments — a `thought`
 * part per streamed chunk, then one more carrying the only `thoughtSignature`.
 * Replayed as they came, the backend made each fragment its own Anthropic
 * thinking block and Anthropic refused every block but the signed one:
 * `messages.1.content.1.thinking.signature: Field required`. The IDE never sends
 * fragments. It sends one `thought` part holding the whole of the reasoning,
 * signed — measured in its own capture, for Claude and for Gemini alike.
 *
 * So a run of consecutive `thought` parts becomes one, text joined in order
 * and the signature kept. **A signature ends a run**, which is what keeps this
 * inside the verbatim rule ([D181](../../../SUMMARIZE.md#d181)): two signed
 * thoughts are never folded together, so no signature is ever lost or moved
 * onto reasoning it did not sign. Then parts with nothing left in them go.
 */
function forReplay(parts) {
  const out = [];
  let run = null;
  const close = () => {
    if (run) out.push(run);
    run = null;
  };
  for (const part of parts) {
    if (part && typeof part === 'object' && part.thought === true && !part.functionCall) {
      if (!run) {
        run = { ...part, text: part.text ?? '' };
      } else {
        run.text += part.text ?? '';
        if (part.thoughtSignature) run.thoughtSignature = part.thoughtSignature;
      }
      if (part.thoughtSignature) close();
      continue;
    }
    close();
    out.push(withArgs(part));
  }
  close();
  return out.filter((part) => !isEmptyPart(part));
}

/**
 * A call with no arguments, given `args: {}` (D400).
 *
 * Claude behind Antigravity streams a call to a tool that takes nothing
 * (`list_memory {}`) with no `args` at all. Replayed as it came, the backend
 * turns it into a Claude `tool_use` with no `input`, and the next request is
 * refused: "tool_use.input: Field required". `args: {}` says the same thing;
 * the rest of the part, its id and thought signature included, is kept.
 */
function withArgs(part) {
  const call = part?.functionCall;
  if (!call || typeof call !== 'object' || (call.args !== undefined && call.args !== null)) return part;
  return { ...part, functionCall: { ...call, args: {} } };
}

/** A part this adapter produced, as opposed to prose the panel stored. */
function isModelPart(part) {
  return Boolean(part) && typeof part === 'object'
    && ('functionCall' in part || 'thoughtSignature' in part || 'thought' in part
      || (typeof part.text === 'string' && !('type' in part)));
}

/**
 * A call id we can read a name back out of, for calls the backend does not name.
 *
 * `functionResponse` has to say which function it answers. The id is the normal
 * way, but it is the backend's field and an absent one would leave a tool result
 * with nothing to attach it to — so a synthesised id carries the name in itself
 * and `nameFor` reads it back. Nothing else parses ids; this is the one pair.
 */
function synthId(index, name) {
  return `ag-${index}-${name}`;
}

function nameFor(id, known) {
  if (known.has(id)) return known.get(id);
  const m = /^ag-\d+-(.+)$/.exec(String(id ?? ''));
  return m ? m[1] : null;
}

/**
 * The house message shape → Gemini `contents`.
 *
 * Three shapes arrive here and only one of them is prose:
 *
 *   - **A model turn this adapter produced**, whose content is the raw parts
 *     array from `done`. Replayed **verbatim, byte for byte**. Gemini 3 signs
 *     its reasoning into `thoughtSignature` and rejects a continuation that has
 *     lost it — measured, not assumed: echoing the parts unchanged answers 200
 *     and the same request with the signatures stripped answers **400**. This is
 *     the same rule Anthropic states about thinking blocks, and it is why `done`
 *     carries `content` at all.
 *   - **Tool results**, a user turn of `tool_result` blocks, which become
 *     `functionResponse` parts named from the call they answer.
 *   - **Everything else** — ordinary conversation, including history the panel
 *     stored as text — flattened to one text part.
 *
 * A result whose call cannot be named is sent as text rather than as a
 * `functionResponse` with a guessed name. The model still reads the output; a
 * wrong name is a 400 that loses the whole turn.
 */
export function toContents(messages) {
  const known = new Map();
  const contents = [];

  for (const m of messages) {
    const raw = m.content;

    if (m.role === 'assistant' && Array.isArray(raw) && raw.some(isModelPart)) {
      for (const part of raw) {
        if (part?.functionCall?.id) known.set(part.functionCall.id, part.functionCall.name);
      }
      // Filtered at replay rather than when the parts were collected, so a
      // conversation already saved with the empty parts in it works again
      // without being rewritten.
      const parts = forReplay(raw);
      // A model turn that was nothing but empty parts carries nothing, and an
      // empty `parts` array is its own 400.
      if (parts.length) contents.push({ role: 'model', parts });
      continue;
    }

    const results = Array.isArray(raw) ? raw.filter((b) => b?.type === 'tool_result') : [];
    if (results.length) {
      const parts = [];
      for (const block of results) {
        const output = String(block.content ?? '');
        const fn = nameFor(block.tool_use_id, known);
        if (!fn) {
          parts.push({ text: `Tool result:\n${output}` });
          continue;
        }
        parts.push({
          functionResponse: {
            // Only when the backend gave us one. A synthesised id means the
            // call had none, and offering it back invents a reference.
            ...(known.has(block.tool_use_id) ? { id: block.tool_use_id } : {}),
            name: fn,
            response: block.is_error ? { error: output } : { output },
          },
        });
      }
      // Pictures the model asked to see (D418): after every response, as
      // parts of the same turn, so each call still has its response first.
      const seen = results.flatMap((block) => (Array.isArray(block.images) ? block.images : []));
      if (seen.length) {
        parts.push({ text: seenPicturesText(seen) });
        for (const i of seen) parts.push({ inlineData: { mimeType: i.mediaType, data: i.data } });
      }
      contents.push({ role: 'user', parts });
      continue;
    }

    if (Array.isArray(raw)) {
      const parts = [];
      for (const part of raw) {
        if (part?.type === 'image' && part?.data) {
          parts.push({
            inlineData: {
              mimeType: part.mediaType || 'image/png',
              data: part.data,
            },
          });
        } else if (part?.type === 'image' && part?.url) {
          // `fileData` is the only URI-shaped image this wire has, and it is
          // the narrowest of the three: it is documented for URIs Google itself
          // serves rather than for any public URL, so an arbitrary one may come
          // back as a 400 from the backend. Sent as itself regardless — a
          // stated rejection from the model beats dropping the picture here and
          // answering as though the question had arrived without one.
          parts.push({
            fileData: {
              mimeType: part.mediaType || 'image/png',
              fileUri: part.url,
            },
          });
        } else if (typeof part === 'string') {
          parts.push({ text: part });
        } else if (part?.text) {
          parts.push({ text: part.text });
        }
      }
      contents.push({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: parts.length ? parts : [{ text: '' }],
      });
      continue;
    }

    contents.push({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: flatten(raw) }],
    });
  }

  return contents;
}

/**
 * The contract's tool choice on Gemini's wire.
 *
 * The shape is a mode rather than a choice — `AUTO`, `ANY`, `NONE` — and naming
 * a tool is `ANY` narrowed by `allowedFunctionNames`, which is the only place
 * these three wires disagree about more than spelling.
 */
function toGeminiToolConfig(choice) {
  if (choice === 'none') return { functionCallingConfig: { mode: 'NONE' } };
  if (choice === 'any') return { functionCallingConfig: { mode: 'ANY' } };
  if (choice && typeof choice === 'object' && choice.name) {
    return { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [choice.name] } };
  }
  return { functionCallingConfig: { mode: 'AUTO' } };
}

/**
 * Pictures, as the IDE makes them (D378): `generateContent`, not the streaming
 * call, with the model the server names in `imageGenerationModelIds`. This one
 * when it names none or cannot be asked (docs/image-generation-findings.md).
 */
export const ANTIGRAVITY_IMAGE_MODEL = 'gemini-3.1-flash-image';
/**
 * Per attempt. The first attempt often never answers: the IDE's own call
 * timed out waiting for headers at about 60 s and was answered 11 s into its
 * retry, and the confirming call did the same. A short wait and another try
 * gets the picture sooner than one long wait.
 */
export const ANTIGRAVITY_IMAGE_ATTEMPT_MS = 60_000;
export const ANTIGRAVITY_IMAGE_ATTEMPTS = 3;
const IMAGE_MODEL_TTL_MS = 60 * 60 * 1000;
/**
 * Whether a model through a Google key takes `thinkingLevel` rather than a
 * budget (D382): Gemini 3 and later, and the `-latest` aliases, which point
 * at them. The reference says a level on an earlier model is an error, and a
 * model's `version` in the list does not tell (`gemini-3.8-flash` says
 * `3.0`, an alias says its display name), so the id decides. Gemma, 2.x and
 * every other family keep the budget, which they take.
 */
export function usesThinkingLevel(model) {
  const m = String(model ?? '').toLowerCase();
  const major = m.match(/^gemini-(\d+)(?:[.-]|$)/);
  if (major) return Number(major[1]) >= 3;
  return /^gemini-(flash|flash-lite|pro)-latest$/.test(m);
}

/** The Chat effort control's rungs for a level model, and the level each sends (D382). */
export const KEY_THINKING_EFFORTS = ['minimal', 'low', 'medium', 'high'];
const LEVEL_OF_EFFORT = { minimal: 'MINIMAL', low: 'LOW', medium: 'MEDIUM', high: 'HIGH', xhigh: 'XHIGH' };

/**
 * The rungs one model takes through a key (D532), from Google's thinking
 * page: `xhigh` on Gemini 4 Hydrogen and Neon only, no `minimal` on any
 * Gemini 4, 3.8 Flash or 3.1 Pro, `low` and `high` alone on 3 Pro; every
 * other level model the four of D382.
 */
export function keyThinkingEfforts(model) {
  const m = String(model ?? '').toLowerCase();
  if (/^gemini-4-(hydrogen|neon)(-|$)/.test(m)) return ['low', 'medium', 'high', 'xhigh'];
  if (/^gemini-3-pro-preview$/.test(m)) return ['low', 'high'];
  if (/^gemini-4-/.test(m) || /^gemini-3\.8-flash(-preview)?$/.test(m) || /^gemini-3\.1-pro-preview(-|$)/.test(m)) {
    return ['low', 'medium', 'high'];
  }
  return KEY_THINKING_EFFORTS;
}

/** A picture through a Google key: one call, which answers in seconds when it answers (D380). */
export const KEY_IMAGE_TIMEOUT_MS = 120_000;
/** A 4K or 8K picture through a key (D606): Google says to allow 300 s or more. */
export const KEY_IMAGE_LARGE_TIMEOUT_MS = 360_000;
/**
 * How many candidates a key's picture request asks for at most (D437). Google
 * documents `candidateCount` but shows it at 1 for its picture models; a model
 * that refuses more says so, and is asked one picture at a time instead.
 */
export const GEMINI_CANDIDATES_MAX = 4;

export function createAntigravityProvider({ name = SUB_ID, config = {} } = {}) {
  // The IDE, or the CLI on the same backend under its own header (D345).
  const type = config.subType ?? SUB_ID;
  // `home` is seeded onto the provider entry so the store reads the same
  // `.aida` the rest of the agent does — it matters under an `AIDA_HOME`
  // override and in tests, where `aidaHome()` and the agent's home diverge.
  const home = config.home;
  const storeOpts = home ? { home } : {};
  // Which account (D344): `antigravity-2` for a second one, the type for the first.
  const account = config.account ?? type;
  const c = antigravityConfig({ subs: { antigravity: config.antigravity ?? {} } }, type);
  // Only reached when the backend has stated nothing and the config asks for
  // nothing — a floor, not a policy.
  const FALLBACK_MAX_OUTPUT = 8_192;
  /*
   * "Reason as long as you judge you need to", in the backend's own spelling.
   *
   * The value the backend publishes for every Gemini variant that states a
   * budget at all, and what the IDE sends for them. Used here as the default
   * for a model whose record states nothing, because the alternative — a
   * number chosen here — would be this layer rationing a model's reasoning by
   * guesswork.
   */
  const DYNAMIC_THINKING = -1;
  const temperature = config.temperature ?? 0.7;

  // The chosen active model, if any. Set by the Chat picker through `setModel`;
  // reset below whenever it is no longer among the ticked models.
  let active = typeof config.model === 'string' ? config.model : null;

  /*
   * A Google AI Studio key from Model → Keys (D380): the same Gemini request,
   * without the Antigravity envelope, sent to the public Gemini API with the
   * key, and billed to the Cloud billing account linked to the key's project.
   * Its key, name, chosen picture model and model list are read from
   * `.aida/keys/<name>.json` on every use; its ticks are `.aida/models.json`.
   */
  const platform = config.platform === true;
  const keyHome = home ?? aidaHome();
  const keyRecord = () => (platform ? readKey(name, { home: keyHome }) : null);
  const who = () => (platform ? `Google key "${keyRecord()?.label ?? name}"` : 'Antigravity');
  // `model:LEVEL` pairs Google refused (D382), sent with the budget instead
  // for as long as this provider lives.
  const refusedLevels = new Set();

  /**
   * How a turn through a key asks to think (D382): nothing for a model Google
   * lists as not thinking; the Chat rung as `thinkingLevel` on Gemini 3+, or
   * the model's own level when no rung was chosen; the dynamic budget on
   * anything else, and on a level Google has refused for this model.
   */
  function keyThinkingFor(model, stated, effort) {
    if (stated.supportsThinking === false) {
      return { config: null, budget: null, level: null, label: 'off · Google lists it as not thinking' };
    }
    // A rung this model does not take (a conversation's `minimal` moved onto
    // Gemini 4) sends no level, so the model uses its own (D532).
    const level = keyThinkingEfforts(model).includes(effort) ? LEVEL_OF_EFFORT[effort] ?? null : null;
    if (usesThinkingLevel(model) && !(level && refusedLevels.has(`${model}:${level}`))) {
      return {
        config: { includeThoughts: true, ...(level ? { thinkingLevel: level } : {}) },
        budget: null,
        level,
        label: level ? `level ${level} · signed` : 'the model\'s own level · signed',
      };
    }
    return {
      config: { includeThoughts: true, thinkingBudget: DYNAMIC_THINKING },
      budget: DYNAMIC_THINKING,
      level: null,
      label: 'budget dynamic · signed',
    };
  }

  /**
   * The tier Google says it ran a Fast turn at (D383), kept on the key so its
   * card can say when
   * priority was asked for and not given. Written only when it changed.
   */
  function rememberTier(ran) {
    if (!platform || typeof ran !== 'string' || !ran) return;
    try {
      const record = keyRecord();
      if (!record || record.fast !== true || record.lastServiceTier?.ran === ran) return;
      writeKey({ ...record, lastServiceTier: { ran, at: Date.now() } }, { home: keyHome });
    } catch (err) {
      log.warn('key_service_tier_not_kept', { name, error: err.message });
    }
  }

  /**
   * What Google said about a model's stage (D382): `modelStatus` on a reply,
   * kept on the key's record for its card, and written only when it changed.
   * Never a reason to fail a turn.
   */
  function rememberStatus(model, status) {
    if (!platform || !status || typeof status !== 'object') return;
    try {
      const record = keyRecord();
      if (!record) return;
      const next = {
        stage: typeof status.modelStage === 'string' ? status.modelStage : null,
        retirementTime: typeof status.retirementTime === 'string' ? status.retirementTime : null,
        message: typeof status.message === 'string' ? status.message.slice(0, 300) : null,
      };
      const prev = record.modelStatus?.[model];
      if (prev && prev.stage === next.stage && prev.retirementTime === next.retirementTime && prev.message === next.message) return;
      writeKey({ ...record, modelStatus: { ...(record.modelStatus ?? {}), [model]: { ...next, seenAt: Date.now() } } }, { home: keyHome });
    } catch (err) {
      log.warn('key_model_status_not_kept', { name, model, error: err.message });
    }
  }

  const connected = () => (platform ? Boolean(keyRecord()) : Boolean(readSub(account, storeOpts)));
  // A key's ticks by use (D385): picture and speech models are a chat's
  // Settings' to offer, not the Chat picker's.
  const keyTicks = () => tickedByUse(keyRecord(), selectedModels(name, { home: keyHome }));
  const offered = () => (platform ? keyTicks().chat : subSelection(account, storeOpts));

  /** The model a turn would go to: the active choice if still ticked, else the first ticked. */
  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? null;
  }

  /**
   * What a model can hold and how it reasons, as the backend last stated it.
   *
   * **Per model, not per provider.** This read `currentModel()` — the model
   * the provider happens to be pointed at — while a turn names its own
   * ([D188](../../../SUMMARIZE.md#d188)). So a conversation bound to Claude,
   * on a provider whose active model was Gemini, was sent Gemini's 65,536
   * output ceiling against Claude's 64,000, and every message it sent came
   * back `Request contains an invalid argument`. The subscription resells
   * three houses' models; one set of numbers for all of them was never right.
   */
  const limitsFor = (model) => {
    if (!platform) return subLimits(account, model, storeOpts) ?? {};
    // A key's model list states the window, the ceiling and whether a model
    // thinks, as Google lists them (D380).
    const listed = keyModelLimits(keyRecord(), model);
    return {
      ...(listed.contextTokens ? { contextTokens: listed.contextTokens } : {}),
      ...(listed.maxOutputTokens ? { maxOutputTokens: listed.maxOutputTokens } : {}),
      ...(listed.thinking === false ? { supportsThinking: false } : {}),
    };
  };
  const limitsNow = () => limitsFor(currentModel());

  /**
   * The parameters a turn carries, resolved by the code that sends them.
   *
   * The same seam every other adapter exposes for Overview ([D76](../../../SUMMARIZE.md#d76)).
   * `stream` reads it below, so the pane cannot drift from the request.
   */
  function describe({ maxTokens = null, model: forModel = null, effort = null } = {}) {
    const model = forModel || currentModel();
    const stated = limitsFor(model);
    /*
     * The request the IDE sends, which differs per family only through what
     * the backend publishes for each model: its output ceiling and its
     * thinking budget.
     *
     * **Silence is not a refusal.** This read `supportsThinking === true` and
     * a stated budget, which made a record that carries neither — every record
     * this subscription has written since, all thirty-two of them — a model
     * that does not reason. It reasons: a live call spent 460 thinking tokens
     * and several seconds before answering, and returned not a word of it,
     * because `thinkingConfig` was left out of the request and Google only
     * streams thoughts when they are asked for.
     *
     * So the default is inverted. A model is asked for its thoughts unless the
     * record says outright that it has none, and a record with no budget in it
     * gets `-1` — dynamic, the model's own choice, and the value the backend
     * itself publishes for every Gemini variant that states one.
     */
    // A Claude model's depth is its name's level, and the IDE sends that with a
    // budget of 0 — the level is the setting, not a number of tokens. The CLI
    // sends the level alone, with no budget field at all (D346).
    const thinkingLevel = stated.supportsThinking === false ? null : thinkingLevelFor(model);
    const levelOnly = Boolean(thinkingLevel) && type === 'antigravity-cli';
    const thinkingBudget = stated.supportsThinking === false
      ? null
      : thinkingLevel ? 0
      : (Number.isFinite(stated.thinkingBudget) ? stated.thinkingBudget : DYNAMIC_THINKING);
    // A key decides its own (D382); the fields it sets win over the ones above.
    const key = platform ? keyThinkingFor(model, stated, effort) : null;
    const ceiling = Number.isFinite(stated.maxOutputTokens) ? stated.maxOutputTokens : null;
    const asked = maxTokens ?? config.maxTokens ?? ceiling ?? FALLBACK_MAX_OUTPUT;
    return {
      model,
      // Its window, by name, for a caller asking about a model that is not
      // ticked and so not in `models` — the skill floor, which must not borrow
      // another model's number or call a stated one unknown.
      contextTokens: Number.isFinite(stated.contextTokens) ? stated.contextTokens : null,
      // The model's own ceiling before the fallback, because 8,192 is not a
      // conservative default here — it is a truncated reply. Gemini 3 reasons
      // on every turn and charges the thinking to this same budget: a probe
      // that answered in 26 tokens spent 157 thinking, so a cap sized for a
      // non-reasoning model cuts the answer off before it starts. An explicit
      // `maxTokens` from the caller still wins over both.
      //
      // Clamped to the ceiling when there is one: an ask above it is never a
      // larger reply, only a 400.
      maxOutputTokens: ceiling === null ? asked : Math.min(asked, ceiling),
      stream: true,
      effort: null,
      // Gemini 3 reasons on every turn and bills it as `thoughtsTokenCount`,
      // and there is no field to turn it off. Named for the reason the
      // Anthropic adapter names its own: "no thinking field" and "thinking that
      // cannot be turned off" are different facts about a request.
      thinking: thinkingBudget === null
        ? 'off · stated'
        : thinkingLevel
          ? `level ${thinkingLevel}${levelOnly ? '' : ' · budget 0'} · signed`
          : `budget ${thinkingBudget === DYNAMIC_THINKING ? 'dynamic' : thinkingBudget} · signed`,
      thinkingBudget,
      thinkingLevel,
      // Not sent alongside thinking, which is what the IDE does and what the
      // Anthropic side requires: a temperature other than 1 with thinking on is
      // a rejected request, not a cooler one.
      temperature: thinkingBudget === null ? temperature : null,
      // Nothing in the body asks for it: Google matches the prefix itself,
      // and `sessionId` is the IDE's, not a cache key (D275, D276).
      cache: 'implicit prefix match',
      // What the IDE labels a request with, as far as AIDA sends it (D284).
      // The public API has no labels; a key sends none (D380).
      labels: platform ? null : 'trajectory_id = UUIDv4 of the conversation',
      contextSize: null,
      ...(platform ? {
        billing: `${who()}: the Cloud billing account linked to its project`,
        serviceTier: keyRecord()?.fast === true ? 'priority' : null,
        ...(keyRecord()?.fast === true ? { serviceTierRate: 'Google priority price, 75–100% above standard; may run at standard' } : {}),
        logs: keyRecord()?.projectLogs === true ? 'the project\'s own AI Studio logging' : 'store: false (kept out of AI Studio logs)',
      } : {}),
      ...(key ? {
        effort: key.level ? effort : null,
        thinking: key.label,
        thinkingBudget: key.budget,
        thinkingLevel: key.level,
        thinkingConfig: key.config,
        temperature: key.config ? null : temperature,
      } : {}),
    };
  }

  async function* stream({ messages, system, tools, toolChoice, maxTokens, signal, model: reqModel, temperature: reqTemp, sessionId = null, trajectoryId = null, effort = null } = {}) {
    if (!connected()) {
      // A turn to a signed-out subscription is a stated failure the panel can
      // read, not a throw that ends the turn without a reason.
      yield errorEvent(platform
        ? new ProviderError('not_connected', `${who()} is gone: add it again on Model → Keys.`)
        : new ProviderError('not_connected', 'Not signed in to Antigravity — connect it on the Subs tab.'));
      return;
    }
    const model = reqModel || currentModel();
    if (!model) {
      yield errorEvent(new ProviderError('no_model_selected', platform
        ? `No model of ${who()} is ticked — tick one on Model → Keys.`
        : 'No Antigravity model is selected — tick one on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = platform ? keyRecord().key : await accessToken({ home, account });
    } catch (err) {
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message, { retryable: false }));
      return;
    }

    const params = describe({ maxTokens, model, effort });
    // The public API takes neither the IDE's session id nor its labels (D380).
    const llmSession = platform ? null : sessionIdFor(sessionId);
    // The conversation's trajectory, as the IDE labels every request of a
    // cascade with one (D284): the record's, else the same one made from the
    // id; none without a conversation.
    const trajectory = platform ? null : ((typeof trajectoryId === 'string' && trajectoryId) || trajectoryIdFor(sessionId));
    const envelope = {
      project: c.project,
      model,
      // The envelope's own two fields, as the IDE sends them on every family (D275).
      userAgent: 'antigravity',
      requestType: 'agent',
      request: {
        contents: toContents(messages),
        // `role: 'user'` is what the IDE sends on every family.
        ...(system ? { systemInstruction: { role: 'user', parts: [{ text: system }] } } : {}),
        ...(tools?.length ? { tools: [{ functionDeclarations: toFunctionDeclarations(tools) }] } : {}),
        ...(tools?.length && toolChoice ? { toolConfig: toGeminiToolConfig(toolChoice) } : {}),
        ...(llmSession ? { sessionId: llmSession } : {}),
        // Beside `sessionId`, inside `request`, as captured (D284).
        ...(trajectory ? { labels: { trajectory_id: trajectory } } : {}),
        generationConfig: {
          ...(params.temperature === null ? {} : { temperature: reqTemp ?? params.temperature }),
          maxOutputTokens: params.maxOutputTokens,
          ...(platform
            ? (params.thinkingConfig ? { thinkingConfig: { ...params.thinkingConfig } } : {})
            : params.thinkingBudget === null
            ? {}
            : {
                thinkingConfig: {
                  includeThoughts: true,
                  // The CLI's Claude turns carry the level and no budget (D346).
                  ...(type === 'antigravity-cli' && params.thinkingLevel ? {} : { thinkingBudget: params.thinkingBudget }),
                  ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}),
                },
              }),
        },
      },
    };
    // A key sends the request alone: `project`, `userAgent` and `requestType`
    // are the Antigravity backend's envelope (D380).
    const body = platform ? envelope.request : envelope;
    if (platform) {
      const record = keyRecord();
      // Fast (D383): Google's priority tier, asked for on every turn while on.
      // Google may still run it at standard; the tier that ran is read below.
      if (record?.fast === true) body.serviceTier = 'priority';
      // Kept out of the project's AI Studio request logs unless the card says
      // to follow the project (D383).
      if (record?.projectLogs !== true) body.store = false;
    }
    // The name Google says to send, where its list gives one (D382).
    const url = platform
      ? `${GEMINI_API}/models/${encodeURIComponent(wireModelId(keyRecord(), model))}:streamGenerateContent?alt=sse`
      : `${c.apiBase}/v1internal:streamGenerateContent?alt=sse`;
    const headers = () => (platform
      ? { 'x-goog-api-key': token, 'content-type': 'application/json' }
      : {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': subUserAgent(type, { config, home, account }),
          ...(c.apiClient ? { 'x-goog-api-client': c.apiClient } : {}),
        });

    /*
     * One rule for every failure, the shared one in `rate-limit.js` (D279):
     * three attempts, a 429 or 529 waiting what the server asks or 15 s then
     * 30 s, anything else 0.4 s then 2 s, a dropped connection included. It
     * retried a limit and nothing else — a 503 or a dropped connection ended
     * the turn, though the error it gave said "retryable".
     *
     * Two exceptions, each a fact rather than a preference. A refusal that
     * says the quota is exhausted is a daily quota, which no wait inside a turn
     * answers. And a 401 first refreshes the token and sends again at once, as
     * the Claude and Codex subscriptions do.
     */
    let res = null;
    let refreshed = false;
    let levelFellBack = false;
    /*
     * The outer loop is the ask again after a failure inside the stream
     * (D457): an error frame — "The model is overloaded" — which was not read
     * and ended the turn as an empty reply, or a stream that broke, while
     * nothing of the reply has been shown. A 503 or 529 waits 5 s, 10 s, 15 s.
     */
    for (let streamTry = 0; ; streamTry += 1) {
      for (let attempt = 0; attempt < OVERLOAD_ATTEMPTS; attempt += 1) {
        let dropped = null;
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(body),
            signal,
          });
        } catch (err) {
          if (signal?.aborted) { yield doneEvent('aborted'); return; }
          dropped = err;
          res = null;
        }

        if (res?.ok) break;

        let detail = dropped?.message ?? '';
        if (res) {
          const raw = await res.text().catch(() => '');
          detail = raw.slice(0, 300);
          try { detail = JSON.parse(raw)?.error?.message || detail; } catch {}
        }

        // A key's refusals that trying again cannot mend (D380): the key, and
        // the billing account behind it.
        if (platform && res) {
          // A level this model does not take: the budget instead, at once, and
          // for this model and level from now on (D382).
          const sentLevel = body.generationConfig?.thinkingConfig?.thinkingLevel;
          // Once per request: a second refusal is said, not retried.
          if (res.status === 400 && sentLevel && !levelFellBack && /thinking/i.test(detail) && /level/i.test(detail)) {
            levelFellBack = true;
            refusedLevels.add(`${model}:${sentLevel}`);
            body.generationConfig.thinkingConfig = { includeThoughts: true, thinkingBudget: DYNAMIC_THINKING };
            log.info('key_thinking_level_refused', { name, model, thinkingLevel: sentLevel });
            attempt -= 1;
            continue;
          }
          // A model the key lists but may not use: "no longer available to new
          // users" (seen live on gemini-2.5-flash). Said at once, and kept on
          // the card as the model's stage (D382).
          if (res.status >= 400 && res.status < 500 && /no longer available/i.test(detail)) {
            rememberStatus(model, { modelStage: 'UNAVAILABLE', message: detail });
            yield errorEvent(new ProviderError('model_unavailable', `${who()}: ${model} is no longer available to this key — untick it on Model → Keys. (${detail})`));
            return;
          }
          const refused = res.status === 401 || res.status === 403 || (res.status === 400 && /API key|API_KEY_INVALID/i.test(detail));
          if ((res.status === 429 || res.status === 403) && googleOutOfCredit(detail)) {
            yield errorEvent(new ProviderError('credits_exhausted', `${who()}: the billing account has no credit or balance left (${detail}). Check AI Studio → Billing.`));
            return;
          }
          if (refused) {
            yield errorEvent(new ProviderError('key_refused', `${who()} was refused (HTTP ${res.status}): replace it on Model → Keys. ${detail}`));
            return;
          }
        }

        if (!platform && res?.status === 401 && !refreshed) {
          refreshed = true;
          try {
            forgetAccess({ home, account });
            const fresh = await accessToken({ home, account });
            if (fresh && fresh !== token) {
              token = fresh;
              attempt -= 1;
              continue;
            }
          } catch { /* The refresh failed: the ladder below decides. */ }
        }

        const limited = res?.status === 429 || res?.status === 529;
        const quota = /quota exhausted/i.test(detail);
        const last = attempt >= attemptsFor(res?.status) - 1;
        const wait = last || quota ? null : waitForStatus(res, attempt);
        if (wait) {
          yield res?.status === 429
            ? { type: 'rate_limited', waitMs: wait.ms, attempt: attempt + 1, stated: wait.stated }
            : { type: 'retrying', status: res?.status ?? null, attempt: attempt + 1, waitMs: wait.ms, ...(detail ? { message: detail } : {}) };
          try {
            await sleep(wait.ms, signal);
            continue;
          } catch {
            yield doneEvent('aborted');
            return;
          }
        }

        if (dropped) {
          yield errorEvent(new ProviderError('connection_failed', dropped.message, { retryable: true }));
          return;
        }
        // Still 401 after the refresh above: the sign-in itself is gone. A 403
        // is the account or project refusing, which signing in may not fix.
        const code = res.status === 401 ? 'signin_expired'
          : res.status === 403 ? 'unauthorized'
          : res.status === 429 ? 'rate_limited'
          : OVERLOAD_STATUSES.has(res.status) ? 'overloaded'
          : 'backend_error';
        yield errorEvent(new ProviderError(
          code,
          code === 'signin_expired' && !platform
            ? `Antigravity sign-in expired: sign in again on the Subs tab. (${detail || 'HTTP 401'})`
            : `${who()}: ${detail || `HTTP ${res.status}`}`,
          { retryable: res.status >= 500 },
        ));
        return;
      }

      // Every part the model produced, in arrival order and unaltered — this is
      // what goes back on the next round, and altering it is what a 400 looks
      // like. Adjacent text parts are deliberately *not* merged: a part can carry
      // a signature as well as text, and merging drops one of the two.
      const modelParts = [];
      const calls = [];
      let finishReason = null;
      let usage = {};
      /*
       * Whether any of the reasoning arrived as words.
       *
       * The bill says whether it happened — `thoughtsTokenCount` is charged
       * whether or not the thoughts are returned — so the two facts are separate
       * and the panel could not tell them apart from silence alone. This is the
       * half that has to be remembered while the stream runs.
       */
      let spokeThoughts = false;
      // What Google says about the model's stage, on any frame (D382).
      let modelStatus = null;
      // Google's own words on how the reply ended, and a prompt it blocked (D383).
      let finishMessage = null;
      let blockReason = null;
      // Whether this ask has shown anything, and what failed inside it (D457).
      let spoke = false;
      let failure = null;

      try {
        for await (const frame of parseSSE(res.body)) {
          if (!frame || frame === '[DONE]') continue;
          let data;
          try {
            data = JSON.parse(frame);
          } catch {
            // One unreadable frame is not a failed turn. The next one carries the
            // rest of the answer, and throwing here would lose what already came.
            continue;
          }

          const failed = data.error ?? data.response?.error;
          if (failed) {
            failure = { code: failed.status ?? failed.code, status: failed.code, message: failed.message ?? 'the response failed' };
            break;
          }

          const resp = data.response ?? data;
          const candidate = resp.candidates?.[0];
          if (typeof candidate?.finishMessage === 'string' && candidate.finishMessage) finishMessage = candidate.finishMessage;
          if (resp.promptFeedback?.blockReason) blockReason = resp.promptFeedback.blockReason;
          for (const part of candidate?.content?.parts ?? []) {
            modelParts.push(part);
            if (part.functionCall) {
              calls.push(part.functionCall);
              continue;
            }
            if (typeof part.text !== 'string' || part.text === '') continue;
            if (part.thought) spokeThoughts = true;
            spoke = true;
            yield part.thought ? thinkingEvent(part.text) : textEvent(part.text);
          }
          if (candidate?.finishReason) finishReason = candidate.finishReason;
          if (resp.usageMetadata) usage = resp.usageMetadata;
          if (resp.modelStatus) modelStatus = resp.modelStatus;
        }
      } catch (err) {
        if (signal?.aborted) { yield doneEvent('aborted'); return; }
        failure = { code: 'connection_failed', message: err.message, dropped: true };
      }

      if (failure) {
        const again = spoke ? null : streamRetryWait(failure, streamTry);
        if (!again) {
          yield errorEvent(new ProviderError(streamFailureCode(failure), streamFailureMessage(who(), failure, { spoke, tries: streamTry + 1 }),
            { retryable: !spoke }));
          return;
        }
        yield { type: 'retrying', status: null, kind: again.kind, attempt: streamTry + 1, waitMs: again.ms, message: failure.message };
        try {
          await sleep(again.ms, signal);
        } catch {
          yield doneEvent('aborted');
          return;
        }
        continue;
      }

      // Handed back to be executed rather than run here, which is the path the
      // Anthropic adapter takes and the one the chat loop's approval card, policy
      // ceiling and round counter are built around.
      for (const [i, call] of calls.entries()) {
        yield {
          type: 'tool_use',
          id: call.id ?? synthId(i, call.name),
          name: call.name,
          input: call.args ?? {},
        };
      }

      // Thoughts are counted as completion, because they are: Gemini bills
      // `thoughtsTokenCount` separately from `candidatesTokenCount`, and on the
      // probe that wrote this line 157 of 183 output tokens were thinking. Adding
      // only the candidates would have under-reported the turn by six times.
      const completion = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
      /*
       * Billed for reasoning and told none of it.
       *
       * Said once, at the end, because that is when the count is known — and
       * only when thoughts were asked for, so a model that was deliberately not
       * asked is not reported as withholding anything.
       */
      rememberStatus(model, modelStatus);
      // The tier Google ran, which Fast may not have got (D383): the header
      // Google documents for it, or, on this streaming call, which sends no such
      // header (seen live), `usageMetadata.serviceTier`.
      rememberTier(res.headers?.get?.('x-gemini-service-tier') || usage.serviceTier);
      if (!spokeThoughts && (params.thinkingBudget !== null || params.thinkingConfig) && (usage.thoughtsTokenCount ?? 0) > 0) {
        yield thinkingEvent('', 'Reasoned \u2014 no summary returned.');
      }
      yield {
        ...doneEvent(blockReason ? 'refusal' : stopReasonOf(finishReason), {
          prompt_tokens: usage.promptTokenCount,
          completion_tokens: completion || usage.candidatesTokenCount,
          // The part of the prompt Google served from its cache. A breakdown of
          // `promptTokenCount`, which already counts it, so the prompt's size
          // stays as it was (D276).
          ...(Number.isFinite(usage.cachedContentTokenCount)
            ? { cache_read_input_tokens: usage.cachedContentTokenCount } : {}),
        }),
        // The verbatim replay, for the next round of a tool loop.
        content: modelParts,
        // Why it ended, when that is worth a sentence; the panel shows it (D383).
        ...((stopDetail) => (stopDetail ? { stopDetail } : {}))(stopDetailOf(finishReason, finishMessage, blockReason)),
      };
      return;
    }
  }

  /**
   * Prove the credential without spending a generation.
   *
   * A refresh is the cheapest real check: it exercises the stored refresh token
   * against Google, so a revoked or expired connection is reported as exactly
   * that rather than surfacing later as a failed turn.
   */
  async function test() {
    if (platform) return connected() ? { ok: true } : { ok: false, code: 'not_connected', detail: `${who()} is gone.` };
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Antigravity.' };
    try {
      await accessToken({ home, account });
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err.code ?? 'oauth_failed', detail: err.message };
    }
  }

  function setModel(next) {
    if (typeof next !== 'string' || !next.trim()) {
      throw new ProviderError('invalid_model', 'model must be a non-empty string');
    }
    const list = offered();
    if (!list.includes(next)) {
      throw new ProviderError('model_not_offered', platform
        ? `${who()} is not showing "${next}" — tick it on Model → Keys first.`
        : `Antigravity is not showing "${next}" — tick it on the Subs tab first.`);
    }
    const changed = next !== active;
    active = next;
    return { name, model: next, changed };
  }

  const imageHeaders = (token) => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'user-agent': subUserAgent(type, { config, home, account }),
    ...(c.apiClient ? { 'x-goog-api-client': c.apiClient } : {}),
  });

  /** The image model the server names for this account, asked at most hourly. */
  let imageModelKnown = null;
  async function imageModel(token, signal) {
    if (imageModelKnown && Date.now() - imageModelKnown.at < IMAGE_MODEL_TTL_MS) return imageModelKnown.id;
    try {
      const limit = AbortSignal.timeout(20_000);
      const res = await fetch(`${c.apiBase}/v1internal:fetchAvailableModels`, {
        method: 'POST',
        headers: imageHeaders(token),
        // As the model list is asked (D406).
        body: JSON.stringify({ project: c.project }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      const named = res.ok ? (await res.json())?.imageGenerationModelIds?.[0] : null;
      if (typeof named === 'string' && named) {
        imageModelKnown = { id: named, at: Date.now() };
        return named;
      }
    } catch { /* the fallback answers */ }
    return ANTIGRAVITY_IMAGE_MODEL;
  }

  /**
   * `generationConfig.imageConfig`, when the call asked for a shape, a size
   * (D411) or, on a model that draws it itself, a transparent background
   * (D606): `background: "transparent"`, which Nano Banana 3 answers with a
   * PNG and its alpha channel. The tool asks it only of such a model.
   */
  function imageConfigOf(aspectRatio, resolution, transparent = false, task = null) {
    const config = {
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(resolution ? { imageSize: resolution } : {}),
      ...(transparent ? { background: 'transparent' } : {}),
      ...(task ? { task } : {}),
    };
    return Object.keys(config).length ? { imageConfig: config } : {};
  }

  /**
   * One picture (D378). Pictures to change go in the same message, ahead of
   * the words, as the IDE sends an attachment. Up to three tries of a minute
   * each, a 401 refreshing the token first; a spent quota is said at once.
   */
  async function generateImage(args = {}) {
    return platform ? generateKeyImage(args) : generateSubImage(args);
  }

  /**
   * One picture through a key (D380): `generateContent` on the key's chosen
   * picture model, the request as the subscription sends it without the
   * envelope. Billed to the key, so one more try only on a dropped
   * connection or a 5xx.
   *
   * For the drawboard (D622), on Nano Banana 3: `svg` asks for the picture as
   * an SVG (`task: "SVG_LAYERING"`), which comes beside its PNG as `svg`;
   * `all` gives every picture of the answer, in order, as `pictures` (a
   * picture split into layers); `thinking` its level (`minimal`, `medium` or
   * `high`: `low` is refused); `words` asks what the picture says and gives
   * `{ text, cost }`, no picture (D628). `cost` is in dollars, by the tokens Google
   * counted, where the model's price is known.
   */
  async function generateKeyImage({
    prompt, aspectRatio = null, resolution = null, transparent = false, references = [], signal, model: asked = null, count = 1,
    svg = false, all = false, thinking = null, words = false, outputFormat = null,
  } = {}) {
    const record = keyRecord();
    if (!record) throw new ProviderError('not_connected', `${who()} is gone: add it again on Model → Keys.`);
    // The model a chat's Settings chose, which the key must list, else the
    // first picture model ticked on the key (D385).
    let model = asked;
    if (model && !imageModelsOf(record).includes(model)) throw new ProviderError('no_image_model', `${who()} does not list ${model}.`);
    model ??= keyTicks().image[0] ?? null;
    if (!model) throw new ProviderError('no_image_model', `No picture model is ticked on ${who()}: tick one on Model → Keys, or choose one in this chat's Settings.`);
    const body = {
      contents: [{
        role: 'user',
        parts: [...references.map((r) => ({ inlineData: { mimeType: r.mediaType, data: r.data } })), { text: prompt }],
      }],
      generationConfig: {
        responseModalities: words ? ['TEXT'] : svg ? ['TEXT', 'IMAGE'] : ['IMAGE'],
        // Several in one request (D437): a candidate each.
        ...(count > 1 ? { candidateCount: count } : {}),
        // The shape and the size (D411), by model (D606): `imageSize` is 512,
        // 1K, 2K, 4K or 8K; and a transparent background where drawn natively.
        ...(words ? {} : imageConfigOf(aspectRatio, resolution, transparent, svg ? 'SVG_LAYERING' : null)),
        // PNG or JPEG where asked (D646), which every Gemini picture model but
        // 2.5 Flash Image follows; the agent converts what does not.
        ...(!words && !svg && (outputFormat === 'png' || outputFormat === 'jpeg')
          ? { responseFormat: { image: { mimeType: outputFormat === 'jpeg' ? 'IMAGE_JPEG' : 'IMAGE_PNG' } } }
          : {}),
        ...(thinking ? { thinkingConfig: { thinkingLevel: thinking } } : {}),
      },
      // Out of the AI Studio logs, as a turn is, unless the card says otherwise (D383).
      ...(record.projectLogs === true ? {} : { store: false }),
    };
    // A 4K or 8K picture takes "300 seconds or higher" (D606); an SVG took up to 155, a split 30 (D622).
    const waitMs = svg || all || resolution === '4K' || resolution === '8K' ? KEY_IMAGE_LARGE_TIMEOUT_MS : KEY_IMAGE_TIMEOUT_MS;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const limit = AbortSignal.timeout(waitMs);
      let res;
      try {
        res = await fetch(`${GEMINI_API}/models/${encodeURIComponent(wireModelId(record, model))}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': record.key, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
        if (attempt === 0 && !limit.aborted) continue;
        throw new ProviderError('connection_failed', limit.aborted
          ? `Google made no picture within ${waitMs / 1000} s.`
          : `Could not reach Google: ${err.message}`);
      }
      const text = await res.text();
      if (!res.ok) {
        if (res.status >= 500 && attempt === 0) continue;
        const detail = errorText(text);
        if ((res.status === 429 || res.status === 403) && googleOutOfCredit(detail)) {
          throw new ProviderError('credits_exhausted', `${who()}: the billing account has no credit or balance left. Check AI Studio → Billing.`);
        }
        if (res.status === 401 || res.status === 403 || (res.status === 400 && /API key|API_KEY_INVALID/i.test(detail))) {
          throw new ProviderError('key_refused', `${who()} was refused (HTTP ${res.status}): replace it on Model → Keys.`);
        }
        // A model that takes one candidate only (D437): said by its own code, and asked one at a time instead.
        if (count > 1 && res.status === 400 && /candidate/i.test(detail)) {
          throw new ProviderError('count_unsupported', `${model} makes one picture a request: ${detail}`);
        }
        if (res.status >= 400 && res.status < 500 && /no longer available/i.test(detail)) {
          rememberStatus(model, { modelStage: 'UNAVAILABLE', message: detail });
          throw new ProviderError('model_unavailable', `${who()}: ${model} is no longer available to this key — choose another picture model on Model → Keys.`);
        }
        throw new ProviderError(res.status === 429 ? 'rate_limited' : 'image_failed', `Google refused the picture on ${model} (HTTP ${res.status}): ${detail}`);
      }
      let data = null;
      try { data = JSON.parse(text); } catch { throw new ProviderError('image_failed', 'Google answered with something that is not JSON.'); }
      rememberStatus(model, data?.modelStatus);
      const parts = data?.candidates?.[0]?.content?.parts ?? [];
      if (words) {
        const cost = wordsCost(model, data?.usageMetadata);
        return { text: parts.filter((p) => p?.thought !== true && typeof p?.text === 'string').map((p) => p.text).join(''), ...(cost !== null ? { cost } : {}) };
      }
      // A picture from every candidate (D437), the first as before; a thinking picture is not one.
      const filesOf = (c) => (c?.content?.parts ?? []).filter((p) => typeof p?.inlineData?.data === 'string' && p.inlineData.data && p.thought !== true);
      const isSvg = (p) => /^image\/svg/.test(p.inlineData.mimeType ?? '');
      const pictureOf = (c) => filesOf(c).find((p) => !isSvg(p));
      const vector = svg ? filesOf(data?.candidates?.[0]).find(isSvg) : null;
      const pictures = (data?.candidates ?? []).map(pictureOf).filter(Boolean);
      const picture = pictures[0];
      if (!picture) {
        const said = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join(' ').trim();
        const why = said || data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason;
        throw new ProviderError('image_failed', why ? `No picture: ${String(why).slice(0, 300)}` : 'Google answered with no picture.');
      }
      if (svg && !vector) throw new ProviderError('image_failed', 'Google answered with a picture and no SVG.');
      const asPicture = (p) => ({ data: Buffer.from(p.inlineData.data, 'base64'), mediaType: p.inlineData.mimeType || 'image/png' });
      const cost = pictureCost(model, data?.usageMetadata);
      return {
        ...asPicture(picture),
        model: data?.modelVersion || model,
        ...(cost !== null ? { cost } : {}),
        ...(vector ? { svg: Buffer.from(vector.inlineData.data, 'base64') } : {}),
        ...(all ? { pictures: filesOf(data.candidates[0]).filter((p) => !isSvg(p)).map(asPicture) } : {}),
        ...(pictures.length > 1 ? { extra: pictures.slice(1).map(asPicture) } : {}),
      };
    }
    throw new ProviderError('image_failed', 'Google made no picture.');
  }

  async function generateSubImage({ prompt, aspectRatio = null, resolution = null, references = [], signal } = {}) {
    if (!connected()) throw new ProviderError('not_connected', 'Not signed in to Antigravity — connect it on the Subs tab.');
    let token = await accessToken({ home, account });
    const model = await imageModel(token, signal);
    const body = {
      project: c.project,
      model,
      userAgent: 'antigravity',
      requestType: 'agent',
      request: {
        contents: [{
          role: 'user',
          parts: [...references.map((r) => ({ inlineData: { mimeType: r.mediaType, data: r.data } })), { text: prompt }],
        }],
        generationConfig: {
          responseModalities: ['IMAGE'],
          // The shape and the size (D411): `imageSize` is 512, 1K, 2K or 4K.
        ...imageConfigOf(aspectRatio, resolution),
        },
      },
    };
    let lastProblem = 'no answer';
    for (let attempt = 0; attempt < ANTIGRAVITY_IMAGE_ATTEMPTS; attempt += 1) {
      const limit = AbortSignal.timeout(ANTIGRAVITY_IMAGE_ATTEMPT_MS);
      let res;
      try {
        res = await fetch(`${c.apiBase}/v1internal:generateContent`, {
          method: 'POST',
          headers: imageHeaders(token),
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
        lastProblem = limit.aborted ? `no answer within ${ANTIGRAVITY_IMAGE_ATTEMPT_MS / 1000} s` : err.message;
        log.info('antigravity_image_retry', { attempt: attempt + 1, waited: limit.aborted });
        continue;
      }
      if (res.status === 401 && attempt === 0) {
        token = await accessToken({ home, account, forceRefresh: true });
        continue;
      }
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { /* said below */ }
      if (!res.ok) {
        const detail = data?.error?.message ?? text.slice(0, 300);
        if (res.status === 429 || /quota/i.test(detail)) {
          throw new ProviderError('quota_exhausted', `Antigravity's picture quota is spent: ${detail}`);
        }
        lastProblem = `HTTP ${res.status}: ${detail}`;
        if (res.status >= 500) continue;
        throw new ProviderError(res.status === 401 ? 'signin_expired' : 'image_failed', `Antigravity refused the picture (${lastProblem})`);
      }
      const parts = (data?.response ?? data)?.candidates?.[0]?.content?.parts ?? [];
      const picture = parts.find((p) => typeof p?.inlineData?.data === 'string' && p.inlineData.data);
      if (!picture) {
        // A model that declines answers in words, which are the reason.
        const said = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join(' ').trim();
        throw new ProviderError('image_failed', said ? `No picture: ${said.slice(0, 300)}` : 'Antigravity answered with no picture.');
      }
      return {
        data: Buffer.from(picture.inlineData.data, 'base64'),
        mediaType: picture.inlineData.mimeType || 'image/png',
        model: (data?.response ?? data)?.modelVersion || model,
      };
    }
    throw new ProviderError('image_failed', `Antigravity made no picture after ${ANTIGRAVITY_IMAGE_ATTEMPTS} tries (${lastProblem}).`);
  }

  const self = {
    name,
    count(text) { return estimateTokens(text); },
    type: platform ? GOOGLE_KEY_TYPE : type,
    generateImage,
    // A key's ticked picture and speech models, for a chat's Settings (D385).
    ...(platform ? { pictureModels: () => keyTicks().image, speechModels: () => keyTicks().speech } : {}),
    // How many pictures one request may ask for (D437): candidates, on a key; a sign-in makes one.
    // One a request from the start for a model known to refuse more (D658).
    ...(platform ? { picturesPerRequest: (model = null) => geminiPerRequest(model ?? keyTicks().image[0] ?? null, GEMINI_CANDIDATES_MAX) } : {}),
    get model() {
      return currentModel();
    },
    /**
     * The current model's context window, and the reason skills work here.
     *
     * Named `contextTokens` rather than `contextSize` on purpose. `contextSize`
     * means "the window AIDA actually opens", which only a local provider
     * decides; this is what the model advertises, which is the same distinction
     * [D75](../../../SUMMARIZE.md#d75) draws and the reason `composeSystem`
     * reads the two in that order. Read live, like everything else here, so a
     * model switched in the picker is answered for immediately.
     */
    get contextTokens() {
      return limitsNow().contextTokens ?? null;
    },
    // One entry per ticked model, so the Chat picker offers them and switching
    // model is switching among the subscription's own list. Empty — and so
    // absent from the dropdown — until the person ticks some, or while signed
    // out ([D178](../../../SUMMARIZE.md#d178)).
    get models() {
      if (!connected()) return [];
      if (platform) {
        return offered().map((id) => ({ id, vendor: 'google', contextTokens: limitsFor(id).contextTokens ?? null }));
      }
      const stated = subLimits(account, null, storeOpts) ?? {};
      // The maker, not the reseller — see `vendorOf`. `null` where the family is
      // unknown, which the picker reads as "name the subscription instead".
      return offered().map((id) => ({
        id,
        vendor: vendorOf(id),
        // The window, per model, from the same stored limits the Subs tab draws
        // its chip from. Here as well as on `contextTokens` above because the
        // two are read by different callers: the getter answers "what can the
        // model that is about to answer hold", and this list is where the Chat
        // context bar looks up the window of whichever model is *picked*. It
        // never reads a provider-level field, so a subscription that states its
        // window only there measures every turn against nothing — no `x / y
        // tokens` line, and no autocompact, which needs the share to have a
        // denominator.
        contextTokens: stated[id]?.contextTokens ?? null,
      }));
    },
    // Gemini function calling, which is also what puts tool-requiring skills on
    // the table: `skillsFor` gates them on this flag, so one field decides both
    // whether a command can be run and whether a procedure that runs commands
    // is allowed to explain how.
    supportsTools: true,
    // Whether this subscription can answer at all. `currentModel()` falls back
    // to a hard-coded id when nothing is ticked, so a signed-out subscription
    // still reports a model and was offered as a choice that could only fail —
    // the surfaces need to be able to tell those apart.
    get connected() { return connected(); },
    // The same shape `openai-compat` publishes, so a surface draws one effort
    // control for both kinds. A subscription's rung is per subscription rather
    // than per model, which is why there is no `byModel` here.
    get options() {
      // A key offers the Chat effort control on each ticked model that takes a
      // level (D382), as an API provider does: per model, `byModel`.
      if (platform) {
        const byModel = {};
        for (const id of offered()) {
          if (limitsFor(id).supportsThinking !== false && usesThinkingLevel(id)) {
            byModel[id] = { efforts: keyThinkingEfforts(id), effort: 'high' };
          }
        }
        return { efforts: [], byModel };
      }
      return { efforts: EFFORTS, effort: subEffort(account, { ...storeOpts, fallback: DEFAULT_EFFORT, efforts: EFFORTS }) };
    },
    describe,
    setModel,
    stream,
    test,
  };
  // A key's name, read live (D380). Defined, not spread: a spread reads a getter once.
  if (platform) Object.defineProperty(self, 'label', { get: () => keyRecord()?.label ?? name, enumerable: true });
  return self;
}
