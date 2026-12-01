import { agyError, runAgy, saysSignedOut } from './cli.js';

/**
 * `agy`'s quota, for the card's bars (D513).
 *
 * `agy -p /usage --output-format json` answers without a model call — 0
 * tokens, `num_turns: 0`, measured 2026-12-02 — with the report as data:
 *
 *   { "status": "SUCCESS", "response": "<tab-separated text>",
 *     "command": { "name": "usage", "data": { "groups": [
 *       { "name": "Gemini Models", "description": "Models within this group: …",
 *         "buckets": [ { "id": "gemini-weekly", "name": "Weekly Limit Remaining",
 *                        "window": "weekly", "remaining_fraction": 0.98,
 *                        "reset_time": "2026-12-08T09:32:25Z" }, … ] } ] } } }
 *
 * Turned into the shape every subscription's quota takes
 * (`normaliseQuota` in subs/antigravity/api.js): `{ windows, models }`, a
 * window per bucket. `agy` states no per-model fractions, so `models` is
 * empty. A bucket never used reports `1970-01-01T00:00:00Z` for its reset,
 * which is no reset time at all.
 */

const EPOCH = /^1970-01-01T00:00:00(?:\.0+)?Z$/;

function fraction(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

/** `{ windows, models }` from `/usage`'s JSON answer. */
export function quotaFromUsage(answer) {
  const groups = answer?.command?.data?.groups;
  const windows = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      const reset = typeof bucket?.reset_time === 'string' && !EPOCH.test(bucket.reset_time) ? bucket.reset_time : null;
      windows.push({
        group: typeof group?.name === 'string' ? group.name : null,
        name: bucket?.name ?? bucket?.window ?? 'Limit',
        remainingFraction: fraction(bucket?.remaining_fraction),
        resetTime: reset,
      });
    }
  }
  return { windows, models: [] };
}

/**
 * Ask `agy` for the quota. `not_connected` signed out; `agy_failed` when the
 * answer is not a usage report, with what `agy` said.
 */
export async function fetchAgyUsage({ config = {}, run = runAgy } = {}) {
  const res = await run(['-p', '/usage', '--output-format', 'json'], { config, timeoutMs: 60_000 });
  if (saysSignedOut(`${res.stdout}\n${res.stderr}`)) throw agyError('not_connected', 'agy is not signed in.');
  let answer = null;
  try { answer = JSON.parse(res.stdout); } catch { /* said below */ }
  if (!answer || answer.status !== 'SUCCESS' || answer.command?.name !== 'usage') {
    const why = answer?.error ?? (res.stderr.trim().split(/\r?\n/).pop() || `exit ${res.code}`);
    throw agyError('agy_failed', `agy /usage failed: ${why}`);
  }
  return quotaFromUsage(answer);
}
