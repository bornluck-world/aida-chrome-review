/**
 * The provider contract (PLAN.md §3).
 *
 * Adapters normalize *to* this event shape. Nothing above this layer — routes,
 * the extension, later the broker — knows which vendor answered. That is the
 * whole point of the abstraction; if a vendor name leaks upward, it has stopped
 * paying for itself.
 *
 * A message is a role and its content, and `content` is a string or a list of
 * parts — text and images, which every adapter here already handles. An image
 * part is either inline (`mediaType` + base64 `data`) or a `url`, and the two
 * are not interchangeable: the bytes are what a screenshot produces, and a url
 * is what a caller sends when the picture is already hosted. Nothing here
 * fetches a url to turn it into the other — every wire takes one natively, and
 * downloading on a caller's say-so is a request-forgery surface on a service
 * that also runs shell commands.
 *
 * `items` is the exception, and it exists for one case: a client that owns its
 * own tools. It ran the call we relayed and comes back carrying that call and
 * its result, neither of which is a message and neither of which has a role.
 * Flattening them into prose loses the id tying a result to its call, so they
 * travel as themselves and each adapter puts them back on its own wire.
 *
 * @typedef {{type: 'function_call', id?: string, callId: string, name: string, arguments: string}} ToolCallItem
 * @typedef {{type: 'function_call_output', callId: string, output: string}} ToolResultItem
 * @typedef {{role: 'user'|'assistant'|'system'|'developer', content: string|object[], items?: (ToolCallItem|ToolResultItem)[]}} ChatMessage
 *
 * @typedef {Object} ChatRequest
 * @property {ChatMessage[]} messages
 * @property {string} [system]
 * @property {number} [maxTokens]
 * @property {'low'|'medium'|'high'|'xhigh'|'max'} [effort]
 * @property {number} [thinkingBudget] a thinking budget in tokens, where the
 *   caller stated one. Preferred over `effort` by an adapter whose wire takes a
 *   number: the rung is this layer's approximation of a budget, and mapping
 *   back out of six values cannot recover the number that was asked for.
 * @property {'auto'|'any'|'none'|{name: string}} [toolChoice] whether the model
 *   may call a tool, must call one, must not, or must call a named one.
 * @property {({name, input}) => Promise<object>} [executeTool] who runs a tool
 *   call. Its **absence is meaningful**: given tools and no executor, an adapter
 *   yields the call and ends the turn, leaving the caller to run it and come
 *   back with the result. That is how a gateway client keeps its own tools on
 *   its own machine, under its own approval flow.
 * @property {AbortSignal} [signal]
 *
 * StreamEvent — the normalized wire format:
 *   { type: 'text',     text }
 *   { type: 'thinking', text, stated? }  // `stated`: reasoned, nothing to show
 *   { type: 'tool_use', id, name, input }      // Phase 5+
 *   { type: 'done',     stopReason, usage }
 *   { type: 'error',    message, code, retryable }
 *   { type: 'rate_limited', waitMs, attempt, stated }      // a 429 being waited out
 *   { type: 'retrying', status, attempt, waitMs, message } // anything else, likewise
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
/**
 * A piece of the model's reasoning — or, with `stated`, the fact that there
 * was none to show.
 *
 * `stated` carries a short line written *here* rather than by the model, for
 * the one case that is otherwise indistinguishable from a model that did not
 * reason at all: a thinking block that arrives signed and empty. It is not
 * appended to the turn's reasoning and is not saved with the message — it is a
 * remark about the request, and a record that kept it would be quoting the
 * panel back as if the model had said it.
 */
export const thinkingEvent = (text, stated = null) => (
  stated ? { type: 'thinking', text, stated } : { type: 'thinking', text }
);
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
 *
 * Every 4xx and 5xx, and that is a decision rather than an oversight. The
 * narrow version — gateway and transport errors only — needs a list of the
 * statuses that "cannot change", and that list is wrong at both ends: a 403 is
 * permanent from a vendor and a passing challenge from Cloudflare, a 404 is
 * permanent for a bad model id and a routing blip on a gateway mid-deploy.
 * One rule instead, and a short ladder so the rule is cheap when it is wrong
 * — see `RETRY_WAITS_MS`.
 *
 * This used to be read by nobody. It was set on every error, forwarded by the
 * route and delivered to the panel, and not one layer branched on it; only a
 * 429 was ever tried again. A flag four layers carry and none of them read is
 * not a design, it is a comment with a type.
 */
export function retryableStatus(status) {
  return status >= 400 && status < 600;
}

/** How much of a provider's error body is worth putting in front of a person. */
const DETAIL_MAX = 300;

/**
 * One readable line out of whatever a failing endpoint returned.
 *
 * Providers answer errors in JSON; the things standing *in front of* providers
 * answer in HTML, and a Cloudflare 522 page cut to its first 300 characters is
 * `<!DOCTYPE html><html lang="en-US"><head><title>` and nothing else. That is
 * what the transcript showed — a slab of markup where the reason should be.
 *
 * The `<title>` is the fix, and it is not a heuristic: Cloudflare puts the
 * whole answer there, spelled `example.com | 522: Connection timed out`, and
 * so does every other reverse proxy worth the name. Tag-stripping is the
 * fallback for a page without one. The status is prefixed either way, because
 * a message that does not say which error it was leaves the reader guessing at
 * the one fact the response definitely carried.
 */
export function describeHttpError(status, body, contentType = '') {
  const said = describeBody(body, contentType);
  const head = `HTTP ${status}`;
  if (!said) return head;
  // Not said twice when the body already carries it. A Cloudflare title reads
  // `api.example.com | 522: Connection timed out`, so the number is in the
  // middle rather than at the front — and "HTTP 522: … | 522: …" reads as a
  // bug in the panel rather than as an error from the provider.
  if (said.includes(String(status))) return said.slice(0, DETAIL_MAX);
  return `${head}: ${said}`.slice(0, DETAIL_MAX);
}

/**
 * The same reading, without a status in front of it.
 *
 * For the one failure that is not an HTTP error: a **200** carrying a page
 * instead of a stream. Saying "HTTP 200" there would be true and useless —
 * the status is the part that was fine.
 */
export function describeBody(body, contentType = '') {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return '';
  const type = String(contentType ?? '').toLowerCase();

  // Sniffed as well as declared: a gateway that returns JSON under
  // `text/plain` is common enough, and the parse either works or it does not.
  if (type.includes('json') || text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      const said = parsed?.error?.message ?? parsed?.message
        ?? (typeof parsed?.error === 'string' ? parsed.error : null);
      if (said) return collapse(String(said));
    } catch {
      // Not JSON after all — fall through and read it as prose.
    }
  }

  const title = TITLE.exec(text)?.[1];
  if (title?.trim()) return collapse(unescapeHtml(title));

  // Whatever is left, with the markup taken out. `<script>` and `<style>` go
  // whole rather than being reduced to their contents, or the "message" is a
  // page's stylesheet.
  return collapse(unescapeHtml(text.replace(HIDDEN, ' ').replace(TAG, ' ')));
}

const TITLE = /<title[^>]*>([^]*?)<\/title>/i;
const HIDDEN = /<(script|style)[^>]*>[^]*?<\/\1>/gi;
const TAG = /<[^>]*>/g;

/** Newlines and runs of spaces become one space: this is going on one line. */
const collapse = (text) => text.replace(/\s+/g, ' ').trim();

/** Only the five that matter, and only because a <title> really does use them. */
function unescapeHtml(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => named[name]);
}

/** Environment variable holding the key for a named provider. */
export function keyEnvVar(name, type) {
  if (type === 'anthropic') return 'ANTHROPIC_API_KEY';
  return `AIDA_PROVIDER_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`;
}
