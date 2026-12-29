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
  const lastPrompt = looped ? count(usage.prompt_tokens) ?? count(usage.input_tokens) : undefined;
  const out = count(looped ? usage.turnCompletion ?? usage.completion_tokens ?? usage.output_tokens : usage.completion_tokens ?? usage.output_tokens);
  return {
    in: whole,
    ...(read !== undefined ? { read } : {}),
    ...(write !== undefined ? { write } : {}),
    ...(write1h ? { write1h } : {}),
    ...(out !== undefined ? { out } : {}),
    ...(looped && usage.turnCalls > 1 ? { n: Math.round(usage.turnCalls) } : {}),
    // The last of those calls' prompt (D529): `in` is all of theirs added up,
    // which is what was billed and not how full the window is. The adapters
    // report the last one as `prompt_tokens`.
    ...(looped && usage.turnCalls > 1 && lastPrompt !== undefined ? { last: lastPrompt } : {}),
  };
}

/** The most calls one turn keeps (D461); a longer turn keeps its first ones, and `rounds` still counts them all. */
export const MAX_CALLS = 200;

/** The fields one kept call may have, each a count. */
export const CALL_FIELDS = ['in', 'read', 'write', 'write1h', 'out', 'n', 'last'];

/**
 * How full the window was after a kept call (D529): its prompt and reply.
 * An entry standing for several calls (`n`) counts only its last prompt,
 * `last`; one kept before D529 has none, and is not a measurement of the
 * window at all (0), so the text decides.
 */
export function windowOfCall(call) {
  if (!call || !Number.isFinite(call.in)) return 0;
  if (Number.isFinite(call.n) && call.n > 1) return Number.isFinite(call.last) ? call.last : 0;
  return call.in + (Number.isFinite(call.out) ? call.out : 0);
}

/**
 * A running count of what calls spent (D173, D461), summed as a turn sums
 * its rounds: `addUsage` per call's usage, `countedOf` for what is kept.
 * A turn's and a compaction's (D620) are the same count.
 */
export function newSpend() {
  return { in: 0, out: 0, moved: 0, rounds: 0, reported: false, calls: [] };
}

/** One call's usage, as its provider reported it, into `spend`. */
export function addUsage(spend, usage) {
  if (!usage || typeof usage !== 'object') return;
  // Each call's cache, as the provider counted it, for Overview (D461).
  const call = callOf(usage);
  if (call && spend.calls.length < MAX_CALLS) spend.calls.push(call);
  // An adapter that runs its own tool loop says how many requests it
  // made; one that hands each round back is worth exactly one.
  spend.rounds += Number.isFinite(usage.turnCalls) ? usage.turnCalls : 1;
  // `turn*` first, and it has to be first: where an adapter reports its
  // own total that total already includes the last request, so reading
  // both would count that one twice.
  const prompt = usage.turnPrompt ?? usage.prompt_tokens ?? usage.input_tokens;
  const completion = usage.turnCompletion ?? usage.completion_tokens ?? usage.output_tokens;
  if (Number.isFinite(prompt)) { spend.in += prompt; spend.reported = true; }
  if (Number.isFinite(completion)) { spend.out += completion; spend.reported = true; }
  if (Number.isFinite(usage.turnTokens)) { spend.moved += usage.turnTokens; spend.reported = true; }
  // What the provider itself billed (D634), where it says: OpenRouter.
  if (Number.isFinite(usage.turnBilledUsd) && usage.turnBilledUsd >= 0) {
    spend.billed = (spend.billed ?? 0) + usage.turnBilledUsd;
    spend.billedCalls = (spend.billedCalls ?? 0) + (Number.isFinite(usage.turnBilledCalls) ? usage.turnBilledCalls : 1);
  }
}

/**
 * What the provider billed for a count's calls (D634), or null when it said
 * nothing: `partial` when it said it for fewer calls than were made, so the
 * amount is a floor.
 */
export function billedOf(spend) {
  if (!Number.isFinite(spend?.billed)) return null;
  return { usd: Math.round(spend.billed * 1e6) / 1e6, partial: (spend.billedCalls ?? 0) < (spend.rounds ?? 0) };
}

/** What is kept of a count: null when no provider reported anything. */
export function countedOf(spend) {
  if (!spend?.reported) return null;
  return { in: spend.in, out: spend.out, moved: spend.moved, rounds: spend.rounds, ...(spend.calls.length ? { calls: spend.calls } : {}) };
}

/** Tokens a kept count stands for: prompt and reply, else how far a local sequence moved. */
export function tokensOf(spend) {
  if (!spend || typeof spend !== 'object') return 0;
  const hosted = (Number.isFinite(spend.in) ? spend.in : 0) + (Number.isFinite(spend.out) ? spend.out : 0);
  return hosted || (Number.isFinite(spend.moved) ? spend.moved : 0);
}

/**
 * What a conversation's compactions spent (D620): each record's own summary
 * calls, and those of compactions that failed before a record was saved
 * (`compactSpend`), as their providers reported them. A call cut off before
 * its provider said anything (a Stop, a dropped connection) is not counted.
 */
export function compactionsSpend(session) {
  let input = 0;
  let output = 0;
  let total = 0;
  let usd = 0;
  let priced = false;
  let approx = false;
  const add = (s) => {
    if (!s || typeof s !== 'object') return;
    input += Number.isFinite(s.in) ? s.in : 0;
    output += Number.isFinite(s.out) ? s.out : 0;
    total += tokensOf(s);
    if (s.cost && Number.isFinite(s.cost.usd)) {
      usd += s.cost.usd;
      priced = true;
      approx ||= s.cost.approx === true || s.cost.writesLeftOut === true;
    }
  };
  for (const g of Array.isArray(session?.compactions) ? session.compactions : []) add(g?.spend);
  add(session?.compactSpend);
  return { in: input, out: output, total, ...(priced ? { cost: { usd: Math.round(usd * 1e6) / 1e6, ...(approx ? { approx: true } : {}) } } : {}) };
}

/** Two kept counts as one (D620): totals added, calls kept up to the cap, costs added. */
export function addCounted(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  const calls = [...(a.calls ?? []), ...(b.calls ?? [])].slice(0, MAX_CALLS);
  const ca = a.cost && Number.isFinite(a.cost.usd) ? a.cost : null;
  const cb = b.cost && Number.isFinite(b.cost.usd) ? b.cost : null;
  const cost = ca || cb
    ? { usd: Math.round(((ca?.usd ?? 0) + (cb?.usd ?? 0)) * 1e6) / 1e6, ...((ca?.approx || cb?.approx) ? { approx: true } : {}) }
    : null;
  return {
    in: (a.in ?? 0) + (b.in ?? 0),
    out: (a.out ?? 0) + (b.out ?? 0),
    moved: (a.moved ?? 0) + (b.moved ?? 0),
    rounds: (a.rounds ?? 0) + (b.rounds ?? 0),
    ...(Number.isFinite(a.times) || Number.isFinite(b.times) ? { times: (a.times ?? 0) + (b.times ?? 0) } : {}),
    ...(calls.length ? { calls } : {}),
    ...(cost ? { cost } : {}),
  };
}
