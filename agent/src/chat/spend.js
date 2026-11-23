/**
 * One provider call's prompt, as its cache counted it (D461).
 *
 * Every adapter reports usage under the Anthropic names the gateway reads
 * (`cache_read_input_tokens`, `cache_creation_input_tokens`) beside a whole
 * prompt count (`prompt_tokens`, cached parts included). From those:
 *
 * - `in`: the whole prompt;
 * - `read`: the part read back from the cache;
 * - `write`: the part written to it, `write1h` of that for an hour (Claude's
 *   `cache_creation.ephemeral_1h_input_tokens`);
 * - `out`: the reply.
 *
 * `read` and `write` only where the provider said them; a provider that says
 * nothing about its cache is not one that read none. An adapter that runs its
 * own tool loop reports the whole loop (`turn*`), and says how many calls it
 * made: that entry stands for `n` calls.
 *
 * Null when there is no prompt count at all.
 */
export function callOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const count = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined);
  const looped = Number.isFinite(usage.turnCalls);
  const read = count(looped ? usage.turnCached ?? usage.cache_read_input_tokens : usage.cache_read_input_tokens);
  const write = count(looped ? usage.turnCacheWrite ?? usage.cache_creation_input_tokens : usage.cache_creation_input_tokens);
  const write1h = looped ? undefined : count(usage.cache_creation?.ephemeral_1h_input_tokens);
  const whole = count(looped ? usage.turnPrompt : undefined)
    ?? count(usage.prompt_tokens)
    ?? (Number.isFinite(usage.input_tokens) ? count(usage.input_tokens + (read ?? 0) + (write ?? 0)) : undefined);
  if (whole === undefined) return null;
  const out = count(looped ? usage.turnCompletion ?? usage.completion_tokens ?? usage.output_tokens : usage.completion_tokens ?? usage.output_tokens);
  return {
    in: whole,
    ...(read !== undefined ? { read } : {}),
    ...(write !== undefined ? { write } : {}),
    ...(write1h ? { write1h } : {}),
    ...(out !== undefined ? { out } : {}),
    ...(looped && usage.turnCalls > 1 ? { n: Math.round(usage.turnCalls) } : {}),
  };
}

/** The most calls one turn keeps (D461); a longer turn keeps its first ones, and `rounds` still counts them all. */
export const MAX_CALLS = 200;

/** The fields one kept call may have, each a count. */
export const CALL_FIELDS = ['in', 'read', 'write', 'write1h', 'out', 'n'];
