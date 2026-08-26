/**
 * Server-sent events, as much of them as a provider stream needs.
 *
 * Lifted out of `openai-compat.js` when Antigravity became the second adapter
 * reading them, rather than copied: the buffering is the whole substance of the
 * thing, and a second copy is a second place for a token to go missing.
 *
 * Deliberately not a full SSE implementation. `event:`, `id:` and `retry:` are
 * ignored because neither backend sends them, and a parser that handles fields
 * nobody emits is untested code standing between a model and its output.
 */

/**
 * Yield each `data:` payload, buffering across chunk boundaries.
 *
 * A frame is not guaranteed to arrive whole — splitting mid-frame is the classic
 * way to lose tokens — so lines are cut from a buffer that survives the chunk,
 * and whatever is left at the end is offered once more. That tail matters: a
 * stream that ends without a trailing newline otherwise drops its last frame,
 * which on a short reply is the entire reply.
 */
export async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trim();
}
