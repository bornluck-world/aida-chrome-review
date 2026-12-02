/**
 * How much an OpenAI model takes and gives (D387): its context window and
 * maximum output, from OpenAI's own model pages, written down here by hand
 * with the day they were read.
 *
 * OpenAI's `/v1/models` says neither — only an id and a date — while Google's
 * list states both for every model, so a Google key needs no table. This one
 * is kept as narrow as the price table (D384): a model is described only under
 * the id its page prints, or an OpenAI dated snapshot of one, never by a name
 * that looks close.
 *
 * Shown on a key's card only. A turn through an OpenAI key still budgets as it
 * did (128K): handing it a 1,050,000-token window would move compaction from
 * about 100K tokens to about 840K, and above 272K OpenAI bills input double.
 *
 *   context   the context window, in tokens
 *   output    the most a reply may be
 *   input     the most a request may be, where the page states one below the window
 */

/** Read again on 2 Dec 2026 (D534): each page states a 922K input limit on GPT-5.6 and GPT-6. */
export const WINDOWS_READ = '2026-12-02';
export const WINDOWS_PAGE = 'https://developers.openai.com/api/docs/models';

const w = (context, output, input = null) => ({ context, output, ...(input ? { input } : {}) });

const OPENAI_WINDOWS = {
  'gpt-6.2-astra': w(1_050_000, 128_000, 922_000),
  'gpt-6.2-sol': w(1_050_000, 128_000, 922_000),
  'gpt-6-astra': w(1_050_000, 128_000, 922_000),
  'gpt-6.1-sol': w(1_050_000, 128_000, 922_000),
  'gpt-6.1-terra': w(1_050_000, 128_000, 922_000),
  'gpt-6-sol': w(1_050_000, 128_000, 922_000),
  'gpt-6-luna': w(1_050_000, 128_000, 922_000),
  'gpt-5.6-sol': w(1_050_000, 128_000, 922_000),
  'gpt-5.6-terra': w(1_050_000, 128_000, 922_000),
  'gpt-5.6-luna': w(1_050_000, 128_000, 922_000),
  'gpt-5.5': w(1_050_000, 128_000),
  'gpt-5.5-pro': w(1_050_000, 128_000),
  'chat-latest': w(400_000, 128_000, 272_000),
  'gpt-5.4': w(1_050_000, 128_000),
  'gpt-5.4-pro': w(1_050_000, 128_000),
  'gpt-5.4-mini': w(400_000, 128_000, 272_000),
  'gpt-5.4-nano': w(400_000, 128_000, 272_000),
  'gpt-5.3-codex': w(400_000, 128_000, 272_000),
  'gpt-5.2': w(400_000, 128_000),
  'gpt-5.2-pro': w(400_000, 128_000),
  'gpt-5.1': w(400_000, 128_000),
  'gpt-5': w(400_000, 128_000, 272_000),
  'gpt-5-pro': w(400_000, 272_000),
  'gpt-5-mini': w(400_000, 128_000, 272_000),
  'gpt-5-nano': w(400_000, 128_000, 272_000),
  'gpt-4.1': w(1_047_576, 32_768),
  'gpt-4.1-mini': w(1_047_576, 32_768),
  'gpt-4o': w(128_000, 16_384),
  'gpt-4o-mini': w(128_000, 16_384),
  'o3': w(200_000, 100_000),
  'gpt-realtime-2': w(128_000, 32_000),
  'gpt-realtime-2.1': w(128_000, 32_000),
  'gpt-realtime-2.1-mini': w(128_000, 32_000),
  'gpt-realtime': w(32_000, 4_096),
  'gpt-realtime-mini': w(32_000, 4_096),
  'gpt-audio': w(128_000, 16_384),
  'gpt-audio-mini': w(128_000, 16_384),
  'gpt-audio-1.5': w(128_000, 16_384),
};

export const WINDOW_TABLE = OPENAI_WINDOWS;

const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

/** An OpenAI model's window as its page states it, or null. A dated snapshot takes the model it pins. */
export function openaiWindow(id) {
  if (typeof id !== 'string') return null;
  if (Object.hasOwn(OPENAI_WINDOWS, id)) return OPENAI_WINDOWS[id];
  const base = id.replace(SNAPSHOT, '');
  return base !== id && Object.hasOwn(OPENAI_WINDOWS, base) ? OPENAI_WINDOWS[base] : null;
}
