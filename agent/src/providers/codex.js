import { ProviderError, textEvent, doneEvent, errorEvent } from './base.js';
import { accessToken } from '../subs/codex/auth.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';

const SUB_ID = 'codex';

const CODEX_ALIASES = {
  sol: 'gpt-5.6-sol',
  terra: 'gpt-5.6-terra',
  luna: 'gpt-5.6-luna',
};

function toWireModel(id) {
  return CODEX_ALIASES[id] || id;
}

export function createCodexProvider({ name = SUB_ID, config = {} } = {}) {
  const home = config.home;
  const storeOpts = home ? { home } : {};
  let active = typeof config.model === 'string' ? config.model : null;

  const connected = () => Boolean(readSub(SUB_ID, storeOpts));
  const offered = () => subSelection(SUB_ID, storeOpts);

  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? 'gpt-5.6-turbo';
  }

  function currentEffort() {
    return config.effort ?? subEffort(SUB_ID, storeOpts);
  }

  const limitsNow = () => subLimits(SUB_ID, currentModel(), storeOpts) ?? {};

  function describe({ maxTokens = null } = {}) {
    const stated = limitsNow();
    const effort = currentEffort();
    return {
      model: currentModel(),
      maxOutputTokens: maxTokens ?? config.maxTokens ?? stated.maxOutputTokens ?? 4096,
      stream: true,
      effort: effort && effort !== 'none' ? effort : null,
      thinking: null,
      temperature: config.temperature ?? 0.7,
      contextSize: null,
    };
  }

  async function* stream({ messages = [], signal } = {}) {
    if (!connected()) {
      yield errorEvent(new ProviderError('not_connected', 'Not signed in to Codex — connect it on the Subs tab.'));
      return;
    }

    let token;
    try {
      token = await accessToken({ home });
    } catch (err) {
      yield errorEvent(new ProviderError(err.code ?? 'oauth_failed', err.message));
      return;
    }

    const model = toWireModel(currentModel());
    const formatted = messages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
    }));

    const effort = currentEffort();
    const reqBody = {
      model,
      messages: formatted,
      stream: true,
    };
    if (effort && effort !== 'none') {
      reqBody.reasoning_effort = effort;
    }

    let res;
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
      yield errorEvent(new ProviderError('connection_failed', err.message));
      return;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      yield errorEvent(new ProviderError('backend_error', `OpenAI: HTTP ${res.status} ${text.slice(0, 200)}`));
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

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
          const payload = trimmed.slice(6);
          if (payload === '[DONE]') break;
          try {
            const data = JSON.parse(payload);
            const delta = data.choices?.[0]?.delta?.content;
            if (delta) yield textEvent(delta);
          } catch {}
        }
      }
      yield doneEvent('end_turn');
    } catch (err) {
      if (signal?.aborted) { yield doneEvent('aborted'); return; }
      yield errorEvent(new ProviderError('connection_failed', err.message));
    } finally {
      reader.releaseLock();
    }
  }

  async function test() {
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Codex.' };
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
    type: 'codex',
    get model() { return currentModel(); },
    get contextTokens() { return limitsNow().contextTokens ?? 128000; },
    get models() {
      return offered().map((id) => ({ id, vendor: 'openai', contextTokens: subLimits(SUB_ID, id, storeOpts)?.contextTokens }));
    },
    describe,
    stream,
    test,
    setModel,
  };
}
