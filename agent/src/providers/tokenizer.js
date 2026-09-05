/**
 * Fast, offline BPE token estimator.
 *
 * Used by `/chat/count` and the composer meter.
 *
 * Implements the standard BPE regex boundary matching used by Anthropic
 * Claude, OpenAI cl100k, and o200k tokenizers. Tokenization is synchronous,
 * fast (<1ms for typical prompts), and operates entirely offline without
 * burning API quota or freezing the event loop.
 */

// BPE pre-tokenization regex matching contractions, unicode letter sequences,
// 1-3 digit numbers, punctuation, and whitespace groups.
const BPE_PATTERN = /(?:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;

export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;

  const matches = text.match(BPE_PATTERN);
  if (!matches) {
    return Math.ceil(text.length / 4);
  }

  let count = 0;
  for (let i = 0; i < matches.length; i++) {
    const chunk = matches[i];
    if (chunk.length > 16) {
      count += Math.ceil(chunk.length / 4);
    } else {
      count += 1;
    }
  }

  return count;
}
