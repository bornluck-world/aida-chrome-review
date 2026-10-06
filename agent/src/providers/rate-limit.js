/**
 * When a vendor says "not so fast", how long to wait before asking again.
 *
 * A 429 is the one error where the right response is neither to give up nor to
 * retry immediately: the server has told you the request was fine and the
 * *timing* was not. Failing the turn throws away work for a condition that
 * clears on its own, usually within a minute.
 *
 * The wait is read from the response rather than guessed, because the window
 * differs by vendor, by model and by account — the report that prompted this
 * was ten requests per minute on one model, and nothing about that number is a
 * constant worth hard-coding.
 *
 * **Three formats, because there is no agreement.** `Retry-After` is the only
 * standard one and the only one that is unambiguous. `X-RateLimit-Reset` is
 * sent by nearly everyone and means something different each time: an absolute
 * Unix timestamp in milliseconds, an absolute one in seconds, a delta in
 * seconds, or a duration spelled out as `6m0s`. Guessing wrong is not a small
 * error — reading milliseconds as seconds turns a 30-second wait into a year.
 */

/**
 * Longest single wait worth sitting through. Past this, say so and stop.
 *
 * Ten minutes, which is deliberately generous: honour what the server asked
 * for rather than second-guessing it, because a limit that clears in ninety
 * seconds is not worth failing a turn over and the vendor knows its own
 * window. The bound exists for the case where waiting is not a wait at all —
 * a daily quota reports hours, and no length of pause inside one request is
 * the answer to that. Past ten minutes it is an outage, not a rate limit, and
 * the useful thing to do is say when it clears and let the user choose.
 */
export const MAX_WAIT_MS = 10 * 60_000;

/** Attempts in total, so at most two waits. */
export const MAX_ATTEMPTS = 3;

/**
 * How many tries a failed answer gets in all.
 *
 * 400, 404 and 422 are about the request itself — a body the server will not
 * read, a model or path that is not there, a value it refuses — so asking again
 * almost never changes the answer, and two more asks cost about 2.4 s each
 * time. They get **one** retry, in case a proxy or a deploy blipped, and then
 * the error (D281). Everything else that is retried keeps `MAX_ATTEMPTS`.
 */
export const ONE_RETRY_STATUSES = new Set([400, 404, 422]);

export function attemptsFor(status) {
  return ONE_RETRY_STATUSES.has(status) ? 2 : MAX_ATTEMPTS;
}

/**
 * What to wait when the server says nothing useful.
 *
 * Per-minute windows are the common case, and a reset is on average half a
 * window away — so a blind 5 seconds would just spend an attempt discovering
 * the limit is still there. Two tries at these lengths cover a minute.
 */
const BLIND_WAITS_MS = [15_000, 30_000];

/**
 * The same, for a failure that is not a rate limit.
 *
 * A 502 is a gateway that missed the origin and a 520 is Cloudflare saying it
 * does not know what happened; neither is a window that has to pass, and both
 * are usually gone by the next request. Waiting fifteen seconds for one would
 * be waiting for nothing.
 *
 * It is also what makes retrying **every** 4xx and 5xx affordable. A key that
 * will never be accepted is retried too — that is the rule, and carving out
 * 401 would mean carving out a list and arguing about its edges. With this
 * ladder the whole ceremony costs 2.4 seconds before the panel says the key
 * was rejected, which is a price worth paying to have one rule.
 */
const RETRY_WAITS_MS = [400, 2_000];

/** `6m0s`, `1h2m3s`, `500ms`, `1s` — OpenAI spells its reset as a duration. */
function durationMs(text) {
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (parts.length === 0) return null;
  const unit = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };
  // Reject anything with characters outside the units we understood, so a
  // format nobody anticipated falls through to the blind wait instead of being
  // half-read.
  if (parts.reduce((n, p) => n + p[0].length, 0) !== text.trim().length) return null;
  return parts.reduce((total, [, value, suffix]) => total + Number(value) * unit[suffix], 0);
}

/**
 * A reset field, whose units have to be inferred from its magnitude.
 *
 * The thresholds are dates, not round numbers: 1e12 ms is 2001 and 1e9 s is
 * 2001, so any *absolute* timestamp from now on is above them and no plausible
 * *delta* — a rate limit window is minutes, not decades — comes close.
 */
function resetMs(text, now) {
  const raw = text.trim();
  const spelled = durationMs(raw);
  if (spelled !== null) return spelled;

  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  if (value > 1e12) return value - now;          // Unix milliseconds
  if (value > 1e9) return value * 1_000 - now;   // Unix seconds
  return value * 1_000;                          // a delta, in seconds
}

/**
 * How long this response says to wait, or null if it does not say.
 *
 * @param {{ headers: { get(name: string): string | null } }} res
 * @param {number} [now]
 */
export function retryAfterMs(res, now = Date.now()) {
  const header = (name) => res?.headers?.get?.(name) ?? null;

  // The standard one first. It is the only header defined to mean this, and
  // the only one whose units are not a guess.
  const after = header('retry-after');
  if (after) {
    const seconds = Number(after.trim());
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
    const when = Date.parse(after);
    if (Number.isFinite(when)) return Math.max(0, when - now);
  }

  for (const name of ['x-ratelimit-reset', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
    const value = header(name);
    if (!value) continue;
    const ms = resetMs(value, now);
    // A reset already in the past is a clock disagreement, not an instruction
    // to hammer the endpoint — fall through and let the blind wait handle it.
    if (ms !== null && ms > 0) return ms;
  }
  return null;
}

/**
 * The wait for one attempt: what the server asked for, or a sensible blind one.
 *
 * Returns `null` when the wait is longer than anyone should sit through, which
 * is a real case — a daily quota resets in hours, and no amount of waiting
 * inside one turn is the answer to that.
 *
 * What the server asked for wins whichever ladder is in play. A 503 that sends
 * `Retry-After: 20` is telling you something it knows and you do not, and the
 * ladder is only for the silence.
 *
 * @returns {{ ms: number, stated: boolean } | null}
 */
function ladderWait(res, attempt, ladder, now) {
  const stated = retryAfterMs(res, now);
  if (stated === null) {
    return { ms: ladder[Math.min(attempt, ladder.length - 1)], stated: false };
  }
  if (stated > MAX_WAIT_MS) return null;
  return { ms: Math.max(0, stated), stated: true };
}

/** For a 429: the server described a window, so the blind waits are long. */
export function waitFor(res, attempt, now = Date.now()) {
  return ladderWait(res, attempt, BLIND_WAITS_MS, now);
}

/** For anything else that failed: short, because nothing said to wait. */
export function retryWaitFor(res, attempt, now = Date.now()) {
  return ladderWait(res, attempt, RETRY_WAITS_MS, now);
}

/** A wait the user can interrupt. Stop has to work while nothing is happening. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error('aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** How long a wait we refused to sit through, in words a person can act on. */
export function tooLong(res, now = Date.now()) {
  const ms = retryAfterMs(res, now);
  if (ms === null) return null;
  const minutes = Math.round(ms / 60_000);
  return minutes >= 60
    ? `about ${Math.round(minutes / 60)} hour${Math.round(minutes / 60) === 1 ? '' : 's'}`
    : `about ${Math.max(1, minutes)} minute${Math.max(1, minutes) === 1 ? '' : 's'}`;
}
