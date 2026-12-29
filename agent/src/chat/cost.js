import { modelPrice, PRICES_READ } from '../providers/key-prices.js';

/**
 * What a turn through an API key cost (D540): each call's prompt and reply,
 * as `spend.calls` kept them (D461), times the key's price for the model on
 * the day, at the tier that was asked for.
 *
 * A key's own turns only: a subscription is paid for by the month, and a
 * local model by nobody. OpenRouter is not priced here: it says what each
 * request cost, and that amount is the cost (`billedCost`, D634).
 *
 * Per call, the uncached part of the prompt at the input price, the part read
 * from the cache at the cached price, the part written to it at the 30-minute
 * write price where the vendor has one (else the input price), and the reply
 * at the output price. A call whose prompt is past the vendor's long-prompt
 * line is priced at the long rates; an entry that stands for several calls
 * (an adapter's own tool loop) is judged by its average prompt, and the cost
 * is then marked `approx`, as it is when calls were not all kept.
 */

const VENDOR_OF_TYPE = { 'codex-key': 'openai', 'gemini-key': 'google' };

/** The price table a provider's key is billed by, or null. */
export function keyVendorOf(provider) {
  return VENDOR_OF_TYPE[provider?.type] ?? null;
}

const PER = 1_000_000;

function callCost(call, rate) {
  if (!call || !Number.isFinite(call.in)) return null;
  const n = Number.isFinite(call.n) && call.n > 1 ? call.n : 1;
  const long = Boolean(rate.long) && call.in / n > rate.long.above;
  const r = long ? rate.long : rate;
  if (!Number.isFinite(r.in) || (call.out > 0 && !Number.isFinite(r.out))) return null;
  const read = Number.isFinite(call.read) ? call.read : 0;
  const write = Number.isFinite(call.write) ? call.write : 0;
  const fresh = Math.max(0, call.in - read - write);
  const usd = fresh * r.in
    + read * (Number.isFinite(r.cached) ? r.cached : r.in)
    + write * (Number.isFinite(r.write30) ? r.write30 : r.in)
    + (Number.isFinite(call.out) ? call.out : 0) * (Number.isFinite(r.out) ? r.out : 0);
  return { usd: usd / PER, long, n, several: n > 1 };
}

/**
 * What OpenRouter billed for a turn or a compaction (D634), from `billedOf`,
 * as a cost: no price table, so no tier and no day it was read. `approx` when
 * it said the cost of fewer calls than were made.
 */
export function billedCost(billed, { model } = {}) {
  if (!billed || !Number.isFinite(billed.usd) || billed.usd < 0) return null;
  return {
    usd: billed.usd,
    vendor: 'openrouter',
    ...(typeof model === 'string' && model ? { model } : {}),
    ...(billed.partial ? { approx: true } : {}),
  };
}

/**
 * The cost of one turn's `spend`, or null when it cannot be said: no price
 * for the model, a picture model, or nothing counted.
 */
export function turnCost(spend, { vendor, model, fast = false, now = Date.now() } = {}) {
  if (!spend || !vendor || !model) return null;
  const price = modelPrice(vendor, model, { now });
  if (!price || price.picture) return null;
  const tier = fast && price.fast ? 'fast' : 'standard';
  const rate = tier === 'fast' ? price.fast : price;
  let calls = Array.isArray(spend.calls) && spend.calls.length ? spend.calls : null;
  let approx = false;
  if (!calls) {
    // No calls kept: the totals, as one call, with no cache split to price.
    if (!Number.isFinite(spend.in)) return null;
    calls = [{ in: spend.in, ...(Number.isFinite(spend.out) ? { out: spend.out } : {}) }];
    approx = true;
  }
  let usd = 0;
  let long = false;
  let counted = 0;
  for (const call of calls) {
    const cost = callCost(call, rate);
    if (!cost) return null;
    usd += cost.usd;
    long ||= cost.long;
    counted += cost.n;
    if (cost.several) approx = true;
  }
  if (Number.isFinite(spend.rounds) && counted < spend.rounds && !(calls.length === 1 && approx)) approx = true;
  return {
    usd: Math.round(usd * 1e6) / 1e6,
    vendor,
    model: price.billedAs ?? model,
    tier,
    ...(long ? { long: true } : {}),
    ...(approx ? { approx: true } : {}),
    ...(fast && tier === 'standard' ? { noFastPrice: true } : {}),
    // Gemini 4's cache writes from 12 Jan 2027 (D659): billed, but counted in no
    // usage field Google sends, so left out; the cost is at least this.
    ...(Number.isFinite(rate.write) ? { writesLeftOut: true } : {}),
    read: PRICES_READ[vendor],
  };
}
