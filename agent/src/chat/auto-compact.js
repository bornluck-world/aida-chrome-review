/**
 * When a conversation is compacted on its own (D394): the panel's rule
 * (`AUTO_COMPACT_AT`, `usageOf` in panel.js), for a turn no panel drove.
 *
 * A scheduled prompt is a turn of the conversation like a typed one, so it
 * fills the window like one; and it may run with every panel closed, where
 * the panel's own check never runs. The scheduler asks this after each
 * prompt it sends, and compacts at the same line the panel does.
 *
 * **Measured, never guessed.** The share is the turn's reported usage over a
 * window someone stated — the turn's own, the model's listed one, the
 * provider's, or what a local runtime opened. No stated window is no share,
 * and no compaction: the panel shows no meter then either, and a flat
 * default would compact a large model far too early.
 */

/** The share of the window at which a conversation is compacted: the panel's line. */
export const AUTO_COMPACT_AT = 0.7;

const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);

/**
 * `used / size` for a turn's `usage` on `provider` and `model`, or null when
 * either is not known.
 */
export function contextShare(usage, provider, model) {
  if (!usage || typeof usage !== 'object') return null;
  const direct = usage.contextUsed;
  const used = Number.isFinite(direct)
    ? direct
    : [usage.prompt_tokens ?? usage.input_tokens, usage.completion_tokens ?? usage.output_tokens]
      .filter((n) => Number.isFinite(n))
      .reduce((a, b) => a + b, 0);
  if (!(used > 0)) return null;
  const listed = (provider?.models ?? []).find((m) => (m?.id ?? m) === model);
  const described = typeof provider?.describe === 'function' ? provider.describe({ model }) : null;
  const size = positive(usage.contextSize)
    ?? positive(listed?.contextTokens)
    ?? positive(provider?.contextTokens)
    ?? positive(provider?.contextSize)
    ?? positive(described?.contextSize);
  return size ? used / size : null;
}

/** Whether a turn that reported `usage` has filled enough of the window to compact. */
export function wantsCompact(usage, provider, model) {
  const share = contextShare(usage, provider, model);
  return share !== null && share >= AUTO_COMPACT_AT;
}
