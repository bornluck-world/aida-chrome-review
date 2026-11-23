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

/**
 * A server too busy to answer: 503 from most, 529 from Anthropic (D457).
 *
 * Not a request that was wrong and not a window to wait out, but a load that
 * passes in seconds — longer than the 2.4 s the short ladder spends, shorter
 * than a per-minute limit. Its own ladder, and one more try than the rest.
 */
export const OVERLOAD_STATUSES = new Set([503, 529]);
export const OVERLOAD_WAITS_MS = [5_000, 10_000, 15_000];
export const OVERLOAD_ATTEMPTS = OVERLOAD_WAITS_MS.length + 1;

export function attemptsFor(status) {
  if (ONE_RETRY_STATUSES.has(status)) return 2;
  return OVERLOAD_STATUSES.has(status) ? OVERLOAD_ATTEMPTS : MAX_ATTEMPTS;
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

/** For a server that said it is overloaded: 5 s, 10 s, 15 s (D457). */
export function overloadWaitFor(res, attempt, now = Date.now()) {
  return ladderWait(res, attempt, OVERLOAD_WAITS_MS, now);
}

/**
 * The wait for a failed HTTP answer, by its status: a limit's ladder for 429,
 * the overload ladder for 503 and 529, the short one for everything else.
 * `res` may be null — a connection that never landed takes the short ladder.
 */
export function waitForStatus(res, attempt, now = Date.now()) {
  if (res?.status === 429) return waitFor(res, attempt, now);
  if (OVERLOAD_STATUSES.has(res?.status)) return overloadWaitFor(res, attempt, now);
  return retryWaitFor(res, attempt, now);
}

/*
 * Failures *inside* a stream (D457).
 *
 * A 200 opens the stream, and every ladder above has already finished by then.
 * What fails after it — Codex's `response.failed`, Claude's SSE `error` event,
 * a Gemini error frame, an OpenRouter error chunk, a connection that drops —
 * ended the turn, or was dropped unread and ended it as an empty reply. Codex
 * says "overloaded" exactly this way.
 *
 * Asked again only while the round has shown **nothing** — no text, no
 * thinking, no tool call — because a round that has spoken cannot be sent
 * again without saying the same thing twice. The adapters check that; this
 * decides what kind of failure it was and how long to wait.
 */

/** Never worth asking again: the request, the account or the content. */
const STREAM_FATAL = /context_length|context_window|too_long|insufficient_quota|quota|usage_limit|billing|credit|invalid|refus|content_filter|safety|policy|permission|unauthori[sz]ed|forbidden|not_found|authentication/i;
const STREAM_LIMITED = /rate_limit|too_many_requests/i;
const STREAM_OVERLOADED = /overload|slow_down|unavailable|server_error|api_error|internal|timeout|temporar|capacity|busy/i;
const MESSAGE_FATAL = /quota|billing|credit|context (?:length|window)|too long|maximum context/i;
const MESSAGE_OVERLOADED = /overloaded|try again later|temporarily unavailable|high demand|at capacity|server error|unavailable/i;

/**
 * What kind of failure a stream reported, or null for one not worth asking
 * again.
 *
 * `failure` is `{ code, status, message, dropped }`: the error's code as the
 * vendor spelled it, a status if the frame carried one, its words, and
 * `dropped` for a stream that broke or arrived empty rather than saying why.
 *
 * @returns {'overloaded' | 'limited' | 'dropped' | null}
 */
export function streamFailureKind(failure = {}) {
  const code = String(failure.code ?? '');
  const message = String(failure.message ?? '');
  const status = Number(failure.status);
  if (failure.dropped) return 'dropped';
  if (STREAM_FATAL.test(code) || MESSAGE_FATAL.test(message)) return null;
  if (status === 429 || STREAM_LIMITED.test(code)) return 'limited';
  if (status >= 500 || STREAM_OVERLOADED.test(code) || MESSAGE_OVERLOADED.test(message)) return 'overloaded';
  return null;
}

/** How many tries in all a stream failure of this kind gets. */
export function streamAttemptsFor(kind) {
  return kind === 'dropped' ? MAX_ATTEMPTS : OVERLOAD_ATTEMPTS;
}

/**
 * The wait before asking again after a stream failure, or null to stop.
 *
 * @param {{ code?: string, status?: number, message?: string, dropped?: boolean }} failure
 * @param {number} attempt how many asks have failed before this one (0 for the first)
 * @returns {{ ms: number, kind: string } | null}
 */
export function streamRetryWait(failure, attempt) {
  const kind = streamFailureKind(failure);
  if (!kind || attempt >= streamAttemptsFor(kind) - 1) return null;
  const ladder = kind === 'dropped' ? RETRY_WAITS_MS : OVERLOAD_WAITS_MS;
  return { ms: ladder[Math.min(attempt, ladder.length - 1)], kind };
}

/**
 * The error code a stream failure ends the turn with once the tries run out:
 * `overloaded` and `rate_limited` are what the chat's fallback (D385) moves on.
 */
export function streamFailureCode(failure) {
  const kind = streamFailureKind(failure);
  if (kind === 'overloaded') return 'overloaded';
  if (kind === 'limited') return 'rate_limited';
  return failure?.code || (kind === 'dropped' ? 'connection_failed' : 'backend_error');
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

/**
 * The words a stream failure ends the turn with (D457).
 *
 * @param {string} who the provider as the panel names it
 * @param {{ code?: string, message?: string }} failure
 * @param {{ spoke?: boolean, tries?: number }} [how] whether the round had
 *   shown anything, and how many asks were made
 */
export function streamFailureMessage(who, failure, { spoke = false, tries = 1 } = {}) {
  const kind = streamFailureKind(failure);
  const detail = String(failure?.message ?? '').slice(0, 300) || String(failure?.code ?? 'no reason given');
  if (!kind) return `${who}: ${detail}${failure?.code ? ` (${failure.code})` : ''}`;
  // A page or an empty body where the stream should be: its own words say it.
  if (kind === 'dropped' && failure.code && failure.code !== 'connection_failed') {
    return `${detail}${spoke ? '' : ` (still after ${tries} ${tries === 1 ? 'try' : 'tries'})`}`;
  }
  const state = kind === 'overloaded' ? 'is overloaded' : kind === 'limited' ? 'is rate limited' : 'dropped the connection';
  if (spoke) return `${who} ${state} and stopped mid-reply — send again. (${detail})`;
  return `${who} ${state}, still after ${tries} ${tries === 1 ? 'try' : 'tries'} — try again shortly. (${detail})`;
}
