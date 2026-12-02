import { HEADER_KEYS } from '../sessions/keys.js';

/**
 * A custom header that carries the conversation's ids (D527): a value with
 * `{{ conversation.<key> }}` in it, the key one of `HEADER_KEYS`, filled in
 * per request from the conversation it is for.
 *
 *   { "X-Session-Id": "{{ conversation.routerSessionId }}" }
 *
 * A request for no conversation (Test, a gateway call that names none) sends
 * none of these headers: no empty value, and never the braces themselves.
 */

/** Every `{{ … }}` in a value, whatever is inside. */
const ANY = /\{\{\s*([^{}]*?)\s*\}\}/g;
const KEYED = /^conversation\.([A-Za-z]+)$/;

/** The `<key>` of each placeholder in `value`, or a refusal for one that is not. */
export function placeholdersIn(value) {
  const keys = [];
  for (const [, inner] of String(value ?? '').matchAll(ANY)) {
    const key = KEYED.exec(inner)?.[1];
    if (!key || !HEADER_KEYS.includes(key)) return { bad: inner };
    keys.push(key);
  }
  return { keys };
}

/** The keys a set of headers sends, once each, in `HEADER_KEYS`' order. */
export function headerKeysOf(headers) {
  const used = new Set();
  for (const value of Object.values(headers ?? {})) for (const key of placeholdersIn(value).keys ?? []) used.add(key);
  return HEADER_KEYS.filter((k) => used.has(k));
}

/**
 * `headers` as sent for this request: each placeholder filled in from `ids`
 * (`conversationIdsOf`). A header whose placeholder has no value here — no
 * conversation, or one with no such id — is left out.
 */
export function headersFor(headers, ids = null) {
  const out = {};
  for (const [name, raw] of Object.entries(headers ?? {})) {
    const value = String(raw);
    let missing = false;
    const filled = value.replace(ANY, (whole, inner) => {
      const key = KEYED.exec(inner)?.[1];
      const id = key && HEADER_KEYS.includes(key) ? ids?.[key] : null;
      if (typeof id !== 'string' || !id || !/^[\x20-\x7E]*$/.test(id)) {
        missing = true;
        return '';
      }
      return id;
    });
    if (!missing) out[name] = filled;
  }
  return out;
}
