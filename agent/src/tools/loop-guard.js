/**
 * When a tool loop has stopped being a tool loop.
 *
 * There is no number of rounds that is "too many". Eight was a guess, and it
 * was wrong in both directions: it killed real work — a model working through
 * a directory a file at a time is not malfunctioning at the ninth file — while
 * doing nothing at all about a model that gets stuck in three.
 *
 * A count cannot tell those apart because the number was never the signal.
 * Repetition is. A model that asks for the same thing, with the same arguments,
 * three times running has not learned anything from the first two answers and
 * will not learn anything from the fourth. That is a deadlock, and it is the
 * only thing here that ends a turn on its own.
 *
 * Everything else runs until the model stops or the user does — `Stop`
 * disconnects the stream, which aborts the request in flight.
 *
 * **The trade this makes.** A genuine poll — "check the build, it may have
 * finished" — is identical calls with different answers, and it is stopped at
 * the third try. That is the cost of comparing calls rather than results, and
 * it is the right way round: a wrongly-stopped poll costs a turn the user can
 * see and retry, where a missed deadlock costs an API bill and a browser tab
 * running commands nobody asked for.
 */

/** Identical calls this many times running, and the model is not progressing. */
export const REPEAT_LIMIT = 3;

/**
 * Arguments compared by value, not by spelling.
 *
 * The two dialects hand them over differently — Anthropic parses them into an
 * object, OpenAI leaves them as a JSON string — and a model can re-emit the
 * same call with the keys in a different order or the whitespace changed. None
 * of that makes it a different request, so the key is built from sorted keys
 * and no whitespace. A string that will not parse is compared as itself, which
 * is the honest answer for something that is not JSON.
 */
function stableKey(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableKey(value[k])}`).join(',')}}`;
}

function argumentKey(args) {
  if (typeof args !== 'string') return stableKey(args);
  try {
    return stableKey(JSON.parse(args));
  } catch {
    return JSON.stringify(args);
  }
}

/**
 * A round's fingerprint: every call in it, by name and arguments.
 *
 * Sorted, because two calls issued together are one round's worth of intent
 * whichever order the model happened to list them in.
 *
 * @param {Array<{ name: string, input?: unknown, arguments?: unknown }>} calls
 */
export function roundKey(calls) {
  return calls
    .map((call) => `${call.name}(${argumentKey(call.input ?? call.arguments)})`)
    .sort()
    .join('|');
}

/**
 * Watch a tool loop for the one thing that means it will not end.
 *
 * @param {number} [limit] identical rounds that count as stuck
 */
export function createLoopGuard(limit = REPEAT_LIMIT) {
  let previous = null;
  let repeats = 0;
  let rounds = 0;

  return {
    /**
     * Record a round and say whether the loop has deadlocked.
     *
     * @param {Array<{ name: string, input?: unknown, arguments?: unknown }>} calls
     * @returns {{ round: number, repeats: number, stuck: boolean }}
     */
    saw(calls) {
      rounds += 1;
      const key = roundKey(calls);
      if (key === previous) repeats += 1;
      else { previous = key; repeats = 1; }
      return { round: rounds, repeats, stuck: repeats >= limit };
    },
    get rounds() { return rounds; },
  };
}

/** What to tell the user when it stops. Names the call, because that is the bug. */
export function stuckMessage(calls, limit = REPEAT_LIMIT) {
  const names = [...new Set(calls.map((c) => c.name))].join(', ');
  return `Stopped: ${names} was called ${limit} times running with the same arguments, `
    + 'so the reply is not making progress. Ask again with more to go on, or run the command yourself.';
}
