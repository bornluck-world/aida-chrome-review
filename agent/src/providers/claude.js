import { ProviderError, textEvent, doneEvent, errorEvent } from './base.js';
import { accessToken } from '../subs/claude/auth.js';
import { readSub, subSelection, subLimits, subEffort } from '../subs/store.js';

const SUB_ID = 'claude';

const CLAUDE_ALIASES = {
  fable: 'claude-fable-5-1',
  'claude-fable': 'claude-fable-5-1',
  opus: 'claude-5-opus',
  'claude-opus': 'claude-5-opus',
  sonnet: 'claude-5-sonnet',
  'claude-sonnet': 'claude-5-sonnet',
  haiku: 'claude-4-5-haiku',
  'claude-haiku': 'claude-4-5-haiku',
};

function toWireModel(id) {
  return CLAUDE_ALIASES[id] || id;
}

export function createClaudeSubProvider({ name = SUB_ID, config = {} } = {}) {
  const home = config.home;
  const storeOpts = home ? { home } : {};
  let active = typeof config.model === 'string' ? config.model : null;

  const connected = () => Boolean(readSub(SUB_ID, storeOpts));
  const offered = () => subSelection(SUB_ID, storeOpts);

  function currentModel() {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? 'claude-3-7-sonnet-20250219';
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
      maxOutputTokens: maxTokens ?? config.maxTokens ?? stated.maxOutputTokens ?? 8192,
      stream: true,
      effort: effort && effort !== 'none' ? effort : null,
      thinking: 'adaptive',
      temperature: config.temperature ?? 0.7,
      contextSize: null,
    };
  }

  async function* stream({ messages = [], system, signal } = {}) {
    if (!connected()) {
      yield errorEvent(new ProviderError('not_connected', 'Not signed in to Claude — connect it on the Subs tab.'));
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
      max_tokens: describe().maxOutputTokens,
      stream: true,
      ...(system ? { system } : {}),
    };
    if (effort && effort !== 'none') {
      reqBody.output_config = { effort };
    }

    let res;
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': token,
          'anthropic-version': '2023-06-01',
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
      yield errorEvent(new ProviderError('backend_error', `Anthropic: HTTP ${res.status} ${text.slice(0, 200)}`));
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
          try {
            const data = JSON.parse(trimmed.slice(6));
            if (data.type === 'content_block_delta' && data.delta?.text) {
              yield textEvent(data.delta.text);
            }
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
    if (!connected()) return { ok: false, code: 'not_connected', detail: 'Not signed in to Claude.' };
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
    type: 'claude',
    get model() { return currentModel(); },
    get contextTokens() { return limitsNow().contextTokens ?? 200000; },
    get models() {
      return offered().map((id) => ({ id, vendor: 'anthropic', contextTokens: subLimits(SUB_ID, id, storeOpts)?.contextTokens }));
    },
    describe,
    stream,
    test,
    setModel,
  };
}
