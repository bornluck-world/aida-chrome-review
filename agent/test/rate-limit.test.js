import test from 'node:test';
import assert from 'node:assert/strict';
import {
  retryAfterMs, waitFor, retryWaitFor, sleep, tooLong, MAX_WAIT_MS,
} from '../src/providers/rate-limit.js';

/** A response carrying only headers, which is all any of this reads. */
const res = (headers) => ({
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
});
const NOW = Date.UTC(2026, 7, 19, 12, 0, 0);

test('Retry-After wins, in seconds or as a date', () => {
  // The only header defined to mean this, and the only one whose units are not
  // a guess — so it is read before anything else.
  assert.equal(retryAfterMs(res({ 'retry-after': '30' }), NOW), 30_000);
  assert.equal(retryAfterMs(res({ 'retry-after': ' 5 ' }), NOW), 5_000);
  assert.equal(
    retryAfterMs(res({ 'retry-after': new Date(NOW + 45_000).toUTCString() }), NOW),
    45_000,
  );
  // And it beats a reset header that disagrees.
  assert.equal(
    retryAfterMs(res({ 'retry-after': '10', 'x-ratelimit-reset': String(NOW + 90_000) }), NOW),
    10_000,
  );
});

test('a reset field is read by magnitude, not by hope', () => {
  // The failure this prevents is not a rounding error: reading milliseconds as
  // seconds turns a 30-second wait into a year.
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset': String(NOW + 24_000) }), NOW), 24_000);
  assert.equal(
    retryAfterMs(res({ 'x-ratelimit-reset': String(Math.floor((NOW + 60_000) / 1000)) }), NOW),
    60_000,
  );
  // Small numbers cannot be timestamps — 40 as a Unix time is 1970 — so they
  // are the third convention: a delta in seconds.
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset': '40' }), NOW), 40_000);
});

test('a reset spelled as a duration is read as one', () => {
  // OpenAI writes `6m0s`, and `Number('6m0s')` is NaN — which without this
  // would fall through to a blind wait and ignore what the server said.
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset-requests': '6m0s' }), NOW), 360_000);
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset-requests': '1s' }), NOW), 1_000);
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset-tokens': '500ms' }), NOW), 500);
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset': '1h2m3s' }), NOW), 3_723_000);
  // A shape nobody anticipated is not half-read.
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset': '6m0s later' }), NOW), null);
});

test('a reset in the past is a clock disagreement, not a green light', () => {
  // Two machines differing by a second must not turn into a hot retry loop.
  assert.equal(retryAfterMs(res({ 'x-ratelimit-reset': String(NOW - 5_000) }), NOW), null);
});

test('a server that says nothing gets a wait sized for a per-minute window', () => {
  // Five seconds would just spend an attempt discovering the limit is still
  // there; a reset is on average half a window away.
  const blind = waitFor(res({}), 0, NOW);
  assert.equal(blind.stated, false);
  assert.ok(blind.ms >= 10_000, 'long enough to be worth trying again after');
  assert.ok(waitFor(res({}), 1, NOW).ms > blind.ms, 'the second wait is longer than the first');
});

test('a stated wait is honoured rather than second-guessed', () => {
  // Ninety seconds is not worth failing a turn over, and the vendor knows its
  // own window better than a constant here does.
  const wait = waitFor(res({ 'retry-after': '90' }), 0, NOW);
  assert.deepEqual(wait, { ms: 90_000, stated: true });
});

test('a quota measured in hours is not a wait', () => {
  // Past the bound it is an outage rather than a rate limit, and the useful
  // thing is to say when it clears and let the user decide.
  const hours = res({ 'retry-after': String(5 * 3600) });
  assert.equal(waitFor(hours, 0, NOW), null);
  assert.equal(tooLong(hours, NOW), 'about 5 hours');
  assert.equal(tooLong(res({ 'retry-after': '600' }), NOW), 'about 10 minutes');
  // Just inside the bound is still waited out.
  assert.ok(waitFor(res({ 'retry-after': String(MAX_WAIT_MS / 1000 - 1) }), 0, NOW));
});

test('a wait can be interrupted', async () => {
  // Stop has to work while nothing is happening, which is most of a long wait.
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 40);
  await assert.rejects(sleep(30_000, controller.signal));
  assert.ok(Date.now() - started < 2_000, 'it stopped when asked, not when the timer ran out');
  // Already aborted is refused immediately rather than waited out first.
  await assert.rejects(sleep(30_000, AbortSignal.abort()));
});

test('a failure that is not a limit waits a fraction as long', () => {
  // A 429 is a window the server described and is worth fifteen seconds. A 502
  // is a gateway that missed the origin — there is no window, and waiting
  // fifteen seconds for one is waiting for nothing.
  assert.equal(retryWaitFor(res({}), 0).ms, 400);
  assert.equal(retryWaitFor(res({}), 1).ms, 2_000);
  assert.equal(retryWaitFor(res({}), 0).stated, false);
  // Two orders of magnitude apart, which is the whole reason retrying every
  // 4xx is affordable: a key that will never work costs 2.4s, not 45s.
  assert.ok(retryWaitFor(res({}), 0).ms * 10 < waitFor(res({}), 0).ms);
});

test('a stated wait beats either ladder', () => {
  // A 503 that sends `Retry-After` knows something we do not.
  assert.deepEqual(retryWaitFor(res({ 'retry-after': '4' }), 0), { ms: 4_000, stated: true });
  // And a wait nobody should sit through is still refused, whichever ladder
  // asked — an outage reported in hours is not a pause.
  assert.equal(retryWaitFor(res({ 'retry-after': String(MAX_WAIT_MS / 1_000 + 60) }), 0), null);
});

test('a response that never existed falls through to the ladder', () => {
  // A connection that never landed has no headers to read, and it is retried
  // like anything else.
  assert.equal(retryWaitFor(null, 0).ms, 400);
  assert.equal(retryWaitFor(undefined, 1).ms, 2_000);
});
