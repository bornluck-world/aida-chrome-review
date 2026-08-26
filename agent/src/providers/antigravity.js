import { ProviderError, textEvent, thinkingEvent, doneEvent, errorEvent } from './base.js';
import { antigravityConfig, userAgent } from '../subs/antigravity/constants.js';
import { accessToken } from '../subs/antigravity/auth.js';
import { readSub, subSelection } from '../subs/store.js';
import { flatten } from './content.js';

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
 * Text only, for now. The backend speaks Gemini's `generateContent`, whose tool
 * shape is its own dialect; `supportsTools` is false until that is written, so
 * the chat route offers it none and a model describes a command rather than
 * being handed one it cannot call.
 */

const SUB_ID = 'antigravity';

/** Gemini finish reasons → the house `stopReason`. */
function stopReasonOf(reason) {
  switch (reason) {
    case 'MAX_TOKENS': return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT': return 'refusal';
    default: return 'end_turn';
  }
}

/** The house message shape → Gemini `contents`. Assistant is `model`; images flattened. */
function toContents(messages) {
  return messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: flatten(m.content) }],
  }));
}

export function createAntigravityProvider({ name = SUB_ID, config = {} } = {}) {
  // `home` is seeded onto the provider entry so the store reads the same
  // `.aida` the rest of the agent does — it matters under an `AIDA_HOME`
  // override and in tests, where `aidaHome()` and the agent's home diverge.
  const home = config.home;
  const storeOpts = home ? { home } : {};
  const c = antigravityConfig({ subs: { antigravity: config.antigravity ?? {} } });
  const maxOutputTokens = config.maxTokens ?? 8_192;
  const temperature = config.temperature ?? 0.7;

  // The chosen active model, if any. Set by the Chat picker through `setModel`;
  // reset below whenever it is no longer among the ticked models.
  let active = typeof config.model === 'string' ? config.model : null;

  const connected = () => Boolean(readSub(SUB_ID, storeOpts));
  const offered = () => subSelection(SUB_ID, storeOpts);

  /** The model a turn would go to: the active choice if still ticked, else the first ticked. */
  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? null;
  }

  /**
   * The parameters a turn carries, resolved by the code that sends them.
   *
   * The same seam every other adapter exposes for Overview ([D76](../../../SUMMARIZE.md#d76)).
   * `stream` reads it below, so the pane cannot drift from the request.
   */
  function describe({ maxTokens = null } = {}) {
    return {
      model: currentModel(),
      maxOutputTokens: maxTokens ?? maxOutputTokens,
      stream: false,
      effort: null,
      thinking: null,
      temperature,
      contextSize: null,
    };
  }

  async function* stream({ messages, system, maxTokens, signal } = {}) {
    if (!connected()) {
      // A turn to a signed-out subscription is a stated failure the panel can
      // read, not a throw that ends the turn without a reason.
      yield errorEvent(new ProviderError('not_connected', 'Not signed in to Antigravity — connect it on the Subs tab.'));
      return;
    }
    const model = currentModel();
    if (!model) {
      yield errorEvent(new ProviderError('no_model_selected', 'No Antigravity model is selected — tick one on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = await accessToken({ home });
    } catch (err) {
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message, { retryable: false }));
      return;
    }

    const params = describe({ maxTokens });
    const body = {
      project: c.project,
      model,
      request: {
        contents: toContents(messages),
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        generationConfig: { temperature, maxOutputTokens: params.maxOutputTokens },
      },
    };

    let res;
    try {
      res = await fetch(`${c.apiBase}/v1internal:generateContent`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': userAgent(),
          'x-goog-api-client': c.apiClient,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      // An abort is the user's Stop, not a failure to report.
      if (signal?.aborted) { yield doneEvent('aborted'); return; }
      yield errorEvent(new ProviderError('connection_failed', err.message, { retryable: true }));
      return;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = data?.error?.message || `HTTP ${res.status}`;
      const code = res.status === 401 || res.status === 403 ? 'unauthorized' : 'backend_error';
      yield errorEvent(new ProviderError(code, `Antigravity: ${detail}`, { retryable: res.status >= 500 }));
      return;
    }

    const resp = data.response ?? data;
    const candidate = resp.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (typeof part.text !== 'string') continue;
      yield part.thought ? thinkingEvent(part.text) : textEvent(part.text);
    }

    const u = resp.usageMetadata ?? {};
    yield doneEvent(stopReasonOf(candidate?.finishReason), {
      prompt_tokens: u.promptTokenCount,
      completion_tokens: u.candidatesTokenCount,
    });
  }

  /**
   * Prove the credential without spending a generation.
   *
   * A refresh is the cheapest real check: it exercises the stored refresh token
   * against Google, so a revoked or expired connection is reported as exactly
   * that rather than surfacing later as a failed turn.
   */
  async function test() {
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Antigravity.' };
    try {
      await accessToken({ home });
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
      throw new ProviderError('model_not_offered', `Antigravity is not showing "${next}" — tick it on the Subs tab first.`);
    }
    const changed = next !== active;
    active = next;
    return { name, model: next, changed };
  }

  return {
    name,
    type: 'antigravity',
    get model() {
      return currentModel();
    },
    // One entry per ticked model, so the Chat picker offers them and switching
    // model is switching among the subscription's own list. Empty — and so
    // absent from the dropdown — until the person ticks some, or while signed
    // out ([D178](../../../SUMMARIZE.md#d178)).
    get models() {
      if (!connected()) return [];
      return offered().map((id) => ({ id, vendor: 'antigravity' }));
    },
    // No key material and no tool dialect yet.
    supportsTools: false,
    describe,
    setModel,
    stream,
    test,
  };
}
