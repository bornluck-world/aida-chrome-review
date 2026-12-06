import { createHash, randomBytes } from 'node:crypto';

/**
 * The ids a conversation is known by upstream, made from its own AIDA id
 * (D283, D284).
 *
 * Stored on the record (`promptCacheKey`, `trajectoryId`) so the file says what was sent, and
 * derived rather than drawn so they never need syncing: the same conversation
 * gives the same ids on every device, and a branch — which is a new
 * conversation with an id of its own — gives new ones. Each purpose hashes the
 * id with its own label, so no two of a conversation's ids are alike.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-([47])[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function bytesFor(id, purpose) {
  return Buffer.from(createHash('sha256').update(`${purpose}\0${id}`).digest().subarray(0, 16));
}

function format(bytes) {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stamp(bytes, version) {
  bytes[6] = (bytes[6] & 0x0f) | (version << 4);
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return format(bytes);
}

/** When a `c-<base36 ms>-…` id was made, or null for an id that does not say. */
function madeAt(id) {
  const ms = /^c-([a-z0-9]{1,12})-/.exec(id ?? '')?.[1];
  const n = ms ? parseInt(ms, 36) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Codex's `prompt_cache_key`: a UUIDv7, as the official client sends. Its
 * time is the one in the id (`c-<base36 ms>-…`), when the conversation was
 * made, and the rest comes from the id — so the id alone decides it.
 * `createdAt` stands in only for an id that carries no time; it is not read
 * otherwise, because it is taken a moment after the id and can differ by a
 * millisecond.
 */
export function promptCacheKeyFor(id, createdAt = null) {
  if (typeof id !== 'string' || !id) return null;
  const at = madeAt(id) ?? (Number.isFinite(createdAt) && createdAt >= 0 ? createdAt : 0);
  const bytes = bytesFor(id, 'prompt-cache-key');
  let ms = BigInt(Math.floor(at)) & 0xffffffffffffn;
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  return stamp(bytes, 7);
}

/**
 * Antigravity's `labels.trajectory_id`: a UUIDv4 from the id. The IDE keeps one
 * trajectory for a cascade's life — through hours and model switches — and a
 * cascade is a conversation, so this is fixed per conversation too (D284).
 */
export function trajectoryIdFor(id) {
  if (typeof id !== 'string' || !id) return null;
  return stamp(bytesFor(id, 'trajectory'), 4);
}

/**
 * OpenRouter's `session_id` (D501), made from the id like the two above, for
 * a conversation made from D527 on: sent from its first turn, and the same
 * value a custom header's `{{ conversation.routerSessionId }}` sends. One made
 * before has none until Renew, and sends its id.
 */
export function routerSessionIdFor(id) {
  if (typeof id !== 'string' || !id) return null;
  return stamp(bytesFor(id, 'router-session'), 4);
}

/** Whether a stored value is a UUID of this version. */
export function isUuid(value, version) {
  return typeof value === 'string' && UUID.exec(value)?.[1] === String(version);
}

/**
 * Renew (D500): which of a conversation's ids a provider of this type sends,
 * so which one Renew draws again. Antigravity's subscriptions send
 * `labels.trajectory_id`; Codex and an OpenAI key send `prompt_cache_key`;
 * OpenRouter sends `session_id` (D501), the conversation's id until Renew
 * gives it one of its own (`routerSessionId`). A Google key, Claude, a local
 * model and any other API endpoint send none, so there is nothing to renew.
 */
export const RENEWED_BY_TYPE = Object.freeze({
  antigravity: 'trajectoryId',
  'antigravity-cli': 'trajectoryId',
  // `agy`'s own conversation id, kept as the trajectory (D514): a new one
  // matches no conversation `agy` holds, so the next turn starts one.
  agy: 'trajectoryId',
  codex: 'promptCacheKey',
  'codex-key': 'promptCacheKey',
  'openrouter-key': 'routerSessionId',
});

export function renewableKey(type) {
  return Object.hasOwn(RENEWED_BY_TYPE, type) ? RENEWED_BY_TYPE[type] : null;
}

/**
 * The id Renew draws for this provider: by its type, and for an API endpoint
 * that is OpenRouter (its address, D274), OpenRouter's `session_id` (D501).
 */
export function renewableFor(provider) {
  return renewableKey(provider?.type) ?? (provider?.isOpenRouter === true ? 'routerSessionId' : null);
}

/**
 * Every id Renew draws for this provider (D527): the one its type sends, as
 * `renewableFor`, and each a custom header of its names with
 * `{{ conversation.<key> }}`. Never `id`, which is the conversation itself.
 */
export function renewableAllFor(provider) {
  const all = new Set();
  const own = renewableFor(provider);
  if (own) all.add(own);
  for (const key of provider?.headerKeys ?? []) if (RENEWABLE_HEADER_KEYS.has(key)) all.add(key);
  return [...all];
}

/** How each id is named where it is sent (D585). */
const SENT_AS = Object.freeze({ promptCacheKey: 'prompt_cache_key', trajectoryId: 'trajectory_id', routerSessionId: 'session_id' });

/**
 * The value a turn sends for `field` (D585): the stored one, else what the
 * adapter derives when none is stored, as `codex.js`, `antigravity.js` and
 * `openai-compat.js` do. agy's trajectory is its own conversation id, and the
 * derived one means it has none yet: null.
 */
function sentValue(session, provider, field) {
  const text = (v) => (typeof v === 'string' && v ? v : null);
  if (field === 'promptCacheKey') return text(session.promptCacheKey) ?? promptCacheKeyFor(session.id, session.createdAt);
  if (field === 'routerSessionId') return text(session.routerSessionId) ?? session.id;
  if (field === 'trajectoryId') {
    const derived = trajectoryIdFor(session.id);
    if (provider?.type === 'agy') return text(session.trajectoryId) && session.trajectoryId !== derived ? session.trajectoryId : null;
    return text(session.trajectoryId) ?? derived;
  }
  return null;
}

/**
 * The ids this conversation's requests are cached or grouped under on this
 * provider (D585), as they go out: the ones Renew draws again
 * (`renewableAllFor`), each `{ field, label, value }`. `label` is how the
 * request names it; one only a custom header sends says so. Empty for a
 * provider that sends none.
 */
export function cacheIdsOf(session, provider) {
  if (!session || typeof session.id !== 'string' || !session.id || !provider) return [];
  const own = renewableFor(provider);
  return renewableAllFor(provider).map((field) => ({
    field,
    label: field !== own ? `${field} (header)` : (provider.type === 'agy' ? 'agy conversation' : SENT_AS[field]),
    value: sentValue(session, provider, field),
  }));
}

/**
 * What to say for a provider that sends no such id (D585): Claude caches by
 * the prompt's prefix; so does Google for a Gemini key, implicitly (D593).
 */
export function cacheIdNote(provider) {
  if (!provider) return null;
  if (/^(claude|anthropic)/.test(provider.type ?? '')) return 'none sent — Claude caches by prefix';
  return provider.type === 'gemini-key' ? 'none sent — Google caches by prefix (implicit)' : 'none sent';
}

/**
 * The conversation's ids a custom header can send (D527), as
 * `{{ conversation.<key> }}`. Only these: the record also holds the title,
 * the instruction and what was said, none of which belongs in a header.
 */
export const HEADER_KEYS = Object.freeze(['id', 'routerSessionId', 'trajectoryId', 'promptCacheKey']);
const RENEWABLE_HEADER_KEYS = new Set(['routerSessionId', 'trajectoryId', 'promptCacheKey']);

/**
 * What each `{{ conversation.<key> }}` is for this conversation, or null with
 * none. `routerSessionId` is the one OpenRouter sends: its own, else the id.
 */
export function conversationIdsOf(session) {
  if (!session || typeof session.id !== 'string' || !session.id) return null;
  const text = (v) => (typeof v === 'string' && v ? v : null);
  return {
    id: session.id,
    routerSessionId: text(session.routerSessionId) ?? session.id,
    trajectoryId: text(session.trajectoryId),
    promptCacheKey: text(session.promptCacheKey),
  };
}

/**
 * A new id for `field`, drawn rather than derived (D500): what Renew stores.
 * The same shape as the derived one — a UUIDv4 trajectory, a UUIDv7 cache
 * key stamped now — so `ensureKeys` keeps it.
 */
export function freshKey(field, now = Date.now()) {
  const bytes = randomBytes(16);
  if (field === 'trajectoryId' || field === 'routerSessionId') return stamp(bytes, 4);
  if (field !== 'promptCacheKey') return null;
  let ms = BigInt(Math.floor(now)) & 0xffffffffffffn;
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  return stamp(bytes, 7);
}

/** What a record carries, for a conversation with this id. */
export function conversationKeys(id, createdAt = null) {
  return { promptCacheKey: promptCacheKeyFor(id, createdAt), trajectoryId: trajectoryIdFor(id) };
}

/**
 * What a new conversation is made with (D527): the two above and its
 * `routerSessionId`. Not `ensureKeys`'s: one made before keeps sending its id
 * to OpenRouter, the `session_id` OpenRouter has always had for it.
 */
export function newConversationKeys(id, createdAt = null) {
  return { ...conversationKeys(id, createdAt), routerSessionId: routerSessionIdFor(id) };
}
