/**
 * What a key's models cost (D384): the vendors' own pricing pages, written
 * down here by hand, with the day they were read.
 *
 * Neither API says a price — OpenAI's `/v1/models` and Gemini's `models.list`
 * carry none — so the table is a transcription. It is kept narrow on purpose:
 * a model is priced only under the id its page prints (or an OpenAI dated
 * snapshot of one), never by a guess from a name that looks close. A model the
 * page does not list shows no price rather than a wrong one.
 *
 * Every figure is US dollars per 1M tokens on the standard paid tier, except
 * `perImage` (dollars a picture, by size) and `storage` (a Gemini context
 * cache's dollars per 1M tokens per hour).
 *
 *   in, cached, out       input, cached input, output (output includes thinking)
 *   write30, write12h     OpenAI cache writes, kept 30 minutes or 12 hours
 *   write                 Gemini 4's implicit cache writes from 12 Jan 2027 (D659), which Google counts in no usage field
 *   audioIn, audioCached  Gemini audio input, where it differs from text
 *   imageIn, imageCached  an OpenAI picture model's image input
 *   textOut               a picture model's text output; its `out` is pictures
 *   long                  above the vendor's long-prompt line (LONG_ABOVE)
 *   fast                  OpenAI's Fast tier, Google's Priority: what Fast on a key asks for
 *   changes               prices that take over on a date, as the page announces them
 *   reroute               from a date the vendor sends the id to another model, billed as it
 */

/**
 * The day each page was read: both again on 15 Dec (D642), for GPT-6.3 Astra,
 * the models OpenAI shut down on 11 Dec, and Gemini 4 Argon sent to Carbon.
 */
export const PRICES_READ = { openai: '2026-12-15', google: '2026-12-15' };

export const PRICE_PAGES = {
  openai: 'https://developers.openai.com/api/docs/pricing',
  google: 'https://aistudio.google.com/docs/pricing',
};

/** Where each page's long-prompt prices start: input tokens above this. */
export const LONG_ABOVE = { openai: 272_000, google: 200_000 };

/** A rate: input, cached input, output, and OpenAI's two cache writes when it has them. */
const r = (input, cached, out, write30 = null, write12h = null) => ({
  in: input,
  ...(cached != null ? { cached } : {}),
  ...(out != null ? { out } : {}),
  ...(write30 != null ? { write30, write12h } : {}),
});

const GPT_IMAGE_2 = {
  in: 5, cached: 1.25, imageIn: 8, imageCached: 2, out: 30, picture: true,
  note: 'Cached input rates apply only to pictures made through the Responses API.',
};

// What the page says of a model OpenAI has deprecated, as its deprecations page dates it (D534).
// GPT-5, GPT-5 Pro, Mini and Nano, o3 and o3 Pro shut down on 11 Dec and are
// off the page since (D642), so they show no price rather than an old one.
const SHUTS = {
  jan14: 'Deprecated: shuts down January 14, 2027.',
  apr1: 'Deprecated: shuts down April 1, 2027.',
};

const OPENAI = {
  // New on the page on 15 Dec (D642), at GPT-6.2 Astra's prices.
  'gpt-6.3-astra': { ...r(8, 0.4, 40, 10, 20), long: r(16, 0.8, 60, 20, 40), fast: { ...r(16, 0.8, 80, 20, 40), long: r(32, 1.6, 120, 40, 80) } },
  'gpt-6.2-astra': { ...r(8, 0.4, 40, 10, 20), long: r(16, 0.8, 60, 20, 40), fast: { ...r(16, 0.8, 80, 20, 40), long: r(32, 1.6, 120, 40, 80) } },
  'gpt-6.2-sol': { ...r(2, 0.1, 10, 2.5, 5), long: r(4, 0.2, 15, 5, 10), fast: { ...r(4, 0.2, 20, 5, 10), long: r(8, 0.4, 30, 10, 20) } },
  'gpt-6-astra': { ...r(10, 1, 50, 12.5, 25), long: r(20, 2, 75, 25, 50), fast: { ...r(20, 2, 100, 25, 50), long: r(40, 4, 150, 50, 100) } },
  'gpt-6.1-sol': { ...r(2, 0.1, 10, 2.5, 5), long: r(4, 0.2, 15, 5, 10), fast: { ...r(4, 0.2, 20, 5, 10), long: r(8, 0.4, 30, 10, 20) } },
  'gpt-6.1-terra': { ...r(1, 0.05, 5, 1.25, 2.5), long: r(2, 0.1, 7.5, 2.5, 5), fast: { ...r(2, 0.1, 10, 2.5, 5), long: r(4, 0.2, 15, 5, 10) } },
  'gpt-6-sol': { ...r(2, 0.2, 10, 2.5, 5), long: r(4, 0.4, 15, 5, 10), fast: { ...r(4, 0.4, 20, 5, 10), long: r(8, 0.8, 30, 10, 20) } },
  'gpt-6-luna': { ...r(0.1, 0.01, 0.5, 0.125, 0.25), long: r(0.2, 0.02, 0.75, 0.25, 0.5), fast: { ...r(0.2, 0.02, 1, 0.25, 0.5), long: r(0.4, 0.04, 1.5, 0.5, 1) } },
  // The Healthcare configurations (D665), once a key listed them (2026-12-29):
  // "Specialized models" on the page, at their base models' rates. The page
  // prints no cache write for 6.1 Sol's and 6 Astra's, and none on Fast.
  'gpt-6.3-astra-healthcare': { ...r(8, 0.4, 40, 10, 20), long: r(16, 0.8, 60, 20, 40), fast: { ...r(16, 0.8, 80), long: r(32, 1.6, 120) } },
  'gpt-6.2-astra-healthcare': { ...r(8, 0.4, 40, 10, 20), long: r(16, 0.8, 60, 20, 40), fast: { ...r(16, 0.8, 80), long: r(32, 1.6, 120) } },
  'gpt-6.2-sol-healthcare': { ...r(2, 0.1, 10, 2.5, 5), long: r(4, 0.2, 15, 5, 10), fast: { ...r(4, 0.2, 20), long: r(8, 0.4, 30) } },
  'gpt-6.1-sol-healthcare': { ...r(2, 0.1, 10), long: r(4, 0.2, 15), fast: { ...r(4, 0.2, 20), long: r(8, 0.4, 30) } },
  'gpt-6.1-terra-healthcare': { ...r(1, 0.05, 5, 1.25, 2.5), long: r(2, 0.1, 7.5, 2.5, 5), fast: { ...r(2, 0.1, 10), long: r(4, 0.2, 15) } },
  'gpt-6-astra-healthcare': { ...r(10, 1, 50), long: r(20, 2, 75), fast: { ...r(20, 2, 100), long: r(40, 4, 150) } },
  'gpt-6-luna-healthcare': { ...r(0.1, 0.01, 0.5, 0.125, 0.25), long: r(0.2, 0.02, 0.75, 0.25, 0.5), fast: { ...r(0.2, 0.02, 1), long: r(0.4, 0.04, 1.5) } },
  // The promotion ended on 30 Nov 2026; this is the price the page lists after it (D534).
  'gpt-5.6-sol': { ...r(5, 0.5, 30, 6.25, 12.5), long: r(10, 1, 45, 12.5, 25), fast: { ...r(10, 1, 60, 12.5, 25), long: r(20, 2, 90, 25, 50) } },
  'gpt-5.6-terra': { ...r(2, 0.2, 12, 2.5, 5), long: r(4, 0.4, 18, 5, 10), fast: { ...r(4, 0.4, 24, 5, 10), long: r(8, 0.8, 36, 10, 20) } },
  'gpt-5.6-luna': { ...r(0.2, 0.02, 1.2, 0.25, 0.5), long: r(0.4, 0.04, 1.8, 0.5, 1), fast: { ...r(0.4, 0.04, 2.4, 0.5, 1), long: r(0.8, 0.08, 3.6, 1, 2) } },
  'gpt-5.5': { ...r(5, 0.5, 30), long: r(10, 1, 45), fast: r(12.5, 1.25, 75) },
  'gpt-5.5-pro': { ...r(30, null, 180), long: r(60, null, 270) },
  'chat-latest': r(5, 0.5, 30),
  'gpt-5.4': { ...r(2.5, 0.25, 15), long: r(5, 0.5, 22.5), fast: r(5, 0.5, 30) },
  'gpt-5.4-pro': { ...r(30, null, 180), long: r(60, null, 270) },
  'gpt-5.4-mini': { ...r(0.75, 0.075, 4.5), fast: r(1.5, 0.15, 9) },
  'gpt-5.4-nano': { ...r(0.2, 0.02, 1.25), note: SHUTS.apr1 },
  'gpt-5.3-codex': { ...r(1.75, 0.175, 14), fast: r(3.5, 0.35, 28), note: SHUTS.apr1 },
  'gpt-5.2': { ...r(1.75, 0.175, 14), fast: r(3.5, 0.35, 28) },
  'gpt-5.2-pro': r(21, null, 168),
  'gpt-5.1': { ...r(1.25, 0.125, 10), fast: r(2.5, 0.25, 20), note: SHUTS.apr1 },
  'gpt-5-search-api': r(1.25, 0.125, 10),
  'gpt-4.1': { ...r(2, 0.5, 8), fast: r(3.5, 0.875, 14), note: SHUTS.jan14 },
  'gpt-4.1-mini': { ...r(0.4, 0.1, 1.6), fast: r(0.7, 0.175, 2.8), note: SHUTS.jan14 },
  'gpt-4o': { ...r(2.5, 1.25, 10), fast: r(4.25, 2.125, 17), note: SHUTS.jan14 },
  'gpt-4o-mini': { ...r(0.15, 0.075, 0.6), fast: r(0.25, 0.125, 1), note: SHUTS.jan14 },
  'gpt-image-2.6-sunburst': GPT_IMAGE_2,
  'gpt-image-2.6-flare': GPT_IMAGE_2,
  'gpt-image-2.5-sunburst': GPT_IMAGE_2,
  'gpt-image-2.5-flare': GPT_IMAGE_2,
  'gpt-image-2': GPT_IMAGE_2,
  // gpt-image-1.5, chatgpt-image-latest and gpt-image-1-mini are off the page
  // since D534, so they show no price rather than an old one.
};

// Carbon and Argon at the price that took over on 1 Dec 2026; Neon and
// Hydrogen as the page first listed them (D532). Hydrogen alone has a free tier.
// "Starting January 12, 2027, cache writes on all Gemini 4 models cost 1.25x
// your service tier's base input rate" (the page, read 2026-12-29, D659).
const WRITES_FROM = '2027-01-12';
const WRITES_NOTE = 'Implicit caching only. Cache writes cost 1.25× input from 12 Jan 2027.';
const gemini4 = (input, cached, out, fastIn, fastCached, fastOut, free) => ({
  ...r(input, cached, out), fast: r(fastIn, fastCached, fastOut), free,
  note: 'Implicit caching only.',
  changes: [{ from: WRITES_FROM, ...r(input, cached, out), write: input * 1.25, fast: { ...r(fastIn, fastCached, fastOut), write: fastIn * 1.25 }, note: WRITES_NOTE }],
});
const GEMINI_4 = gemini4(4, 0.2, 20, 7.2, 0.36, 36, false);
// Argon is deprecated: from 15 Dec its requests go to Carbon, billed as Carbon (D642).
const GEMINI_4_ARGON = { ...GEMINI_4, reroute: { from: '2026-12-15', to: 'gemini-4-carbon' } };
const GEMINI_4_NEON = gemini4(3, 0.15, 15, 5.4, 0.27, 27, false);
const GEMINI_4_HYDROGEN = gemini4(1.5, 0.075, 7.5, 2.7, 0.135, 13.5, true);
const GEMINI_FLASH_38 = {
  ...r(0.75, 0.075, 3.75), storage: 0.5, fast: r(1.35, 0.135, 6.75), free: true,
  changes: [{ from: '2027-01-01', ...r(1.5, 0.15, 7.5), storage: 1, fast: r(2.7, 0.27, 13.5) }],
};
const GEMINI_31_PRO = {
  ...r(2, 0.2, 12), storage: 4.5, long: r(4, 0.4, 18),
  fast: { ...r(3.6, 0.36, 21.6), long: r(7.2, 0.72, 32.4) }, free: false,
};

const GOOGLE = {
  'gemini-4-argon': GEMINI_4_ARGON,
  'gemini-4-carbon': GEMINI_4,
  'gemini-4-neon': GEMINI_4_NEON,
  'gemini-4-hydrogen': GEMINI_4_HYDROGEN,
  'gemini-3.8-flash': GEMINI_FLASH_38,
  'gemini-3.6-flash': GEMINI_FLASH_38,
  'gemini-3.5-flash-lite': { ...r(0.3, 0.03, 2.5), storage: 1, fast: r(0.54, 0.05, 4.5), free: true },
  'gemini-3.1-pro-preview': GEMINI_31_PRO,
  'gemini-3.1-pro-preview-customtools': GEMINI_31_PRO,
  'gemini-3.1-flash-lite': { ...r(0.25, 0.025, 1.5), audioIn: 0.5, audioCached: 0.05, storage: 1, fast: { ...r(0.45, 0.045, 2.7), audioIn: 0.9 }, free: true },
  'gemini-3-flash-preview': { ...r(0.5, 0.05, 3), audioIn: 1, audioCached: 0.1, storage: 1, fast: { ...r(0.9, 0.09, 5.4), audioIn: 1.8 }, free: true },
  'gemini-2.5-pro': {
    ...r(1.25, 0.125, 10), storage: 4.5, long: r(2.5, 0.25, 15),
    fast: { ...r(2.25, 0.225, 18), long: r(4.5, 0.45, 27) }, free: true,
    reroute: { from: '2026-12-01', to: 'gemini-3.8-flash' },
  },
  // Gemini 2.5 Flash-Lite is off the page since 15 Dec (D642): no price.
  'gemini-2.5-flash': {
    ...r(0.3, 0.03, 2.5), audioIn: 1, audioCached: 0.1, storage: 1, fast: { ...r(0.54, 0.054, 4.5), audioIn: 1.8 }, free: true,
    reroute: { from: '2026-12-01', to: 'gemini-3.5-flash-lite' },
  },
  'gemini-robotics-er-2-preview': {
    ...r(1, 0.1, 5), storage: 0.5, free: true,
    changes: [{ from: '2027-01-01', ...r(2, 0.2, 10), storage: 1 }],
  },
  'gemini-robotics-er-2-streaming-preview': {
    ...r(1, null, 5), free: true,
    changes: [{ from: '2027-01-01', ...r(2, null, 10) }],
  },
  // Answers with no output tokens, so input is all it costs.
  'gemini-decision-1': { in: 0.1, free: true },
  'gemini-embedding-2': { in: 0.2, free: true },
  'gemini-embedding-001': { in: 0.15, free: true },
  'gemini-3.1-flash-image': { in: 0.5, textOut: 3, out: 60, picture: true, perImage: { '0.5K': 0.045, '1K': 0.067, '2K': 0.101, '4K': 0.151 }, free: false },
  // Nano Banana 3 (D606): the pricing page's, 8K its own.
  'gemini-nano-banana-3': { in: 1.5, textOut: 7.5, out: 30, picture: true, perImage: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113, '8K': 0.3402 }, free: false },
  'gemini-nano-banana-2.1': { in: 1.5, textOut: 7.5, out: 30, picture: true, perImage: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 }, free: false },
  'gemini-3.1-flash-lite-image': { in: 0.25, textOut: 1.5, out: 30, picture: true, perImage: { '1K': 0.0336 }, free: false },
  'gemini-3-pro-image': { in: 2, textOut: 12, out: 120, picture: true, perImage: { '1K': 0.134, '2K': 0.134, '4K': 0.24 }, free: false },
  'gemini-2.5-flash-image': {
    in: 0.3, out: 30, picture: true, perImage: { '1K': 0.039 }, fast: { in: 0.54, perImage: { '1K': 0.0702 } }, free: false,
    note: 'Shuts down March 15, 2027.',
  },
};

export const PRICE_TABLES = { openai: OPENAI, google: GOOGLE };

/** An OpenAI dated snapshot, `gpt-5.4-2026-03-05`, is priced as the model it pins. */
const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

const today = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * A model's price on a day, or null when its vendor's page does not list it.
 *
 * Applies whatever change the page announced for a day already reached, and
 * says the next one still ahead as `next`. A rerouted id answers with the
 * price of the model it now runs on, naming it in `billedAs`.
 */
export function modelPrice(vendor, id, { now = Date.now() } = {}) {
  const table = PRICE_TABLES[vendor];
  if (!table || typeof id !== 'string') return null;
  let base = id;
  let row = Object.hasOwn(table, id) ? table[id] : null;
  if (!row && vendor === 'openai' && SNAPSHOT.test(id)) {
    base = id.replace(SNAPSHOT, '');
    row = Object.hasOwn(table, base) ? table[base] : null;
  }
  if (!row) return null;
  const day = today(now);
  if (row.reroute && row.reroute.from <= day) {
    const target = modelPrice(vendor, row.reroute.to, { now });
    return target && { ...target, billedAs: row.reroute.to, ...(base !== id ? { snapshotOf: base } : {}) };
  }
  const { changes = [], reroute, ...price } = row;
  const reached = changes.filter((c) => c.from <= day).sort((a, b) => a.from.localeCompare(b.from));
  const ahead = changes.filter((c) => c.from > day).sort((a, b) => a.from.localeCompare(b.from));
  for (const { from, ...change } of reached) Object.assign(price, change);
  if (price.long) price.long = { above: LONG_ABOVE[vendor], ...price.long };
  if (price.fast?.long) price.fast = { ...price.fast, long: { above: LONG_ABOVE[vendor], ...price.fast.long } };
  return {
    ...price,
    ...(ahead.length ? { next: ahead[0] } : {}),
    ...(reroute ? { reroute } : {}),
    ...(base !== id ? { snapshotOf: base } : {}),
  };
}

/** Where a vendor's prices came from, and when, for the card to say. */
export function priceSource(vendor) {
  return PRICE_PAGES[vendor] ? { page: PRICE_PAGES[vendor], read: PRICES_READ[vendor] } : null;
}

/**
 * What a picture answer cost (D622), in dollars, from the tokens Google says
 * it used (`usageMetadata`): the prompt, the pictures, and the words and
 * thinking beside them. Null for a model with no price, or no usage said.
 */
export function pictureCost(id, usage, { now = Date.now() } = {}) {
  const price = modelPrice('google', id, { now });
  if (!price?.picture || !usage) return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const made = n(usage.candidatesTokenCount);
  const listed = (usage.candidatesTokensDetails ?? []).filter((d) => d?.modality === 'IMAGE').reduce((sum, d) => sum + n(d.tokenCount), 0);
  // A model that lists no share for its pictures draws nothing else worth the name.
  const image = listed || made;
  const words = Math.max(0, made - image) + n(usage.thoughtsTokenCount);
  if (!made && !words) return null;
  return (n(usage.promptTokenCount) * price.in + words * (price.textOut ?? 0) + image * price.out) / 1e6;
}

/**
 * The same of an OpenAI picture (D653), from the `usage` its Images API
 * answers with: the prompt's words, the pictures sent, and the one drawn.
 */
export function openaiPictureCost(id, usage, { now = Date.now() } = {}) {
  const price = modelPrice('openai', id, { now });
  if (!price?.picture || !usage) return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const sent = n(usage.input_tokens_details?.image_tokens);
  const words = Math.max(0, n(usage.input_tokens) - sent);
  if (!n(usage.output_tokens)) return null;
  return (words * price.in + sent * price.imageIn + n(usage.output_tokens) * price.out) / 1e6;
}

/** The same of one that was asked for words and no picture (D628). */
export function wordsCost(id, usage, { now = Date.now() } = {}) {
  const price = modelPrice('google', id, { now });
  if (!price?.picture || !usage) return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return (n(usage.promptTokenCount) * price.in + (n(usage.candidatesTokenCount) + n(usage.thoughtsTokenCount)) * (price.textOut ?? 0)) / 1e6;
}
