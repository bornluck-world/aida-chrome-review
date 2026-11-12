/**
 * What a token endpoint said when it refused a sign-in or a refresh (D395).
 *
 * The three subscriptions' token requests each built their message from
 * `error_description || error`. That is the OAuth shape (RFC 6749 §5.2:
 * `error` a code string, `error_description` words), which Google and
 * Anthropic answer in. OpenAI's endpoint answers in its API's shape instead —
 * `error` an object, `{ message, type, code, param }` — and the object was put
 * in the sentence as it was: "Codex token request failed: [object Object]",
 * seen on 2026-11-11 for a refresh token another client had already spent.
 *
 * Both shapes are read here, and a stray top-level `message`/`code` too.
 * Always a string, never longer than a card can carry, and never the body
 * itself: a token endpoint's reply is no place to copy whole into a log.
 */

const MAX = 300;

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * `HTTP 401: Your refresh token has already been used (refresh_token_reused)`,
 * `HTTP 400: invalid_grant`, `HTTP 502`, or — a 200 with no token in it —
 * `no token in the reply`.
 */
export function tokenErrorDetail(data, status) {
  const body = data ?? {};
  const error = body.error;
  const nested = error && typeof error === 'object' ? error : null;
  const code = nested ? (text(nested.code) ?? text(nested.type)) : (text(error) ?? text(body.code));
  const said = text(body.error_description) ?? text(nested?.message) ?? text(body.message);
  const words = said && code && !said.includes(code) ? `${said} (${code})` : (said ?? code);
  const head = Number.isInteger(status) && status >= 400 ? `HTTP ${status}` : 'no token in the reply';
  const whole = words ? `${head}: ${words}` : head;
  return whole.length > MAX ? `${whole.slice(0, MAX - 1)}…` : whole;
}
