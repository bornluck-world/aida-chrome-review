/**
 * The provider contract (PLAN.md §3).
 *
 * Adapters normalize *to* this event shape. Nothing above this layer — routes,
 * the extension, later the broker — knows which vendor answered. That is the
 * whole point of the abstraction; if a vendor name leaks upward, it has stopped
 * paying for itself.
 *
 * @typedef {{role: 'user'|'assistant', content: string}} ChatMessage
 *
 * @typedef {Object} ChatRequest
 * @property {ChatMessage[]} messages
 * @property {string} [system]
 * @property {number} [maxTokens]
 * @property {'low'|'medium'|'high'|'xhigh'|'max'} [effort]
 * @property {AbortSignal} [signal]
 *
 * StreamEvent — the normalized wire format:
 *   { type: 'text',     text }
 *   { type: 'thinking', text }
 *   { type: 'tool_use', id, name, input }      // Phase 5+
 *   { type: 'done',     stopReason, usage }
 *   { type: 'error',    message, code, retryable }
 *
 * @typedef {Object} Provider
 * @property {string} name
 * @property {string} type
 * @property {string} model
 * @property {(req: ChatRequest) => AsyncIterable<object>} stream
 * @property {() => Promise<{ok: boolean, detail?: string}>} test
 */

/** Raised when a provider is configured but unusable (missing key, bad URL). */
export class ProviderError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message ?? code);
    this.code = code;
    this.retryable = retryable;
  }
}

export const textEvent = (text) => ({ type: 'text', text });
export const thinkingEvent = (text) => ({ type: 'thinking', text });
export const doneEvent = (stopReason, usage) => ({ type: 'done', stopReason, usage: usage ?? null });
export const errorEvent = (err) => ({
  type: 'error',
  code: err?.code ?? 'provider_error',
  message: err?.message ?? String(err),
  retryable: Boolean(err?.retryable),
});

/**
 * Map an HTTP status to whether retrying could plausibly help. Used by both
 * adapters so "retryable" means the same thing regardless of vendor.
 */
export function retryableStatus(status) {
  return status === 408 || status === 409 || status === 429 || (status >= 500 && status < 600);
}

/** Environment variable holding the key for a named provider. */
export function keyEnvVar(name, type) {
  if (type === 'anthropic') return 'ANTHROPIC_API_KEY';
  return `AIDA_PROVIDER_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`;
}
