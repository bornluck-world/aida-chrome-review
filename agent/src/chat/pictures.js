import { createHash } from 'node:crypto';

/**
 * A conversation's pictures by link (D483).
 *
 * Pictures are kept in the conversation as base64, and in a long one they are
 * nearly all of it: 24.7 of 27.5 MB, which gzip barely touches. A panel that
 * opens one was sent every picture whether it drew it or not, and on a slow
 * link that was the wait.
 *
 * So what a panel is sent has each picture as a link — `{ type: 'image',
 * mediaType, ref, bytes }`, `ref` a hash of its data — fetched by itself from
 * `/sessions/:id/pictures/:ref` when it comes into view. Nothing on disk
 * changes. Whatever a panel sends back — a save of the transcript, a turn's
 * history, a compaction — has its links filled from the stored conversation
 * before anything reads it, so a model sees exactly what it saw before, and a
 * save can never write a link where a picture was.
 *
 * Any picture part anywhere in a line is linked and filled, not only in
 * `content`: a reply's rounds as sent (D463) carry what the tools returned.
 */

/** `ref`: the first 32 hex of the data's SHA-256. */
export const REF_PATTERN = /^[0-9a-f]{32}$/;

/**
 * Hashing a big picture costs, and the same string is asked about on every
 * read. Kept by size, not count: the keys are the pictures themselves, so a
 * conversation deleted or rewritten would otherwise stay held here.
 */
const refs = new Map();
const REFS_KEPT_CHARS = 64 * 1024 * 1024;
let refsChars = 0;

export function pictureRef(data) {
  let ref = refs.get(data);
  if (ref) return ref;
  ref = createHash('sha256').update(data).digest('hex').slice(0, 32);
  if (refsChars + data.length > REFS_KEPT_CHARS) {
    refs.clear();
    refsChars = 0;
  }
  refs.set(data, ref);
  refsChars += data.length;
  return ref;
}

/** Decoded size of base64, for the panel's placeholder. */
function decodedBytes(data) {
  const pad = data.endsWith('==') ? 2 : (data.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
}

const isPicture = (v) => v && typeof v === 'object' && !Array.isArray(v) && v.type === 'image';

/** A copy of `value` with every picture's data swapped for its link. Untouched parts are shared. */
function linked(value) {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const next = linked(v);
      if (next !== v) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (!value || typeof value !== 'object') return value;
  if (isPicture(value) && typeof value.data === 'string' && value.data) {
    const { data, ...rest } = value;
    return { ...rest, ref: pictureRef(data), bytes: decodedBytes(data) };
  }
  let changed = false;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const next = linked(v);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

/** A conversation's lines as a panel is sent them. */
export function linkPictures(messages) {
  return Array.isArray(messages) ? linked(messages) : messages;
}

/** Every picture in these lines, by ref: `ref → { data, mediaType, part }`, `part` the stored part itself. */
export function pictureIndex(...lists) {
  const index = new Map();
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (isPicture(value) && typeof value.data === 'string' && value.data) {
      const ref = pictureRef(value.data);
      if (!index.has(ref)) index.set(ref, { data: value.data, mediaType: value.mediaType, part: value });
      return;
    }
    for (const v of Object.values(value)) walk(v);
  };
  for (const list of lists) walk(list);
  return index;
}

/**
 * `value` with every link filled from `index`: `{ value, missing }`, missing
 * the refs it does not hold. A part filled is the part as stored, the same
 * object: a save that only carried links back compares equal to what is
 * stored, field order and all, so it moves nothing.
 */
export function fillPictures(value, index) {
  const missing = new Set();
  const fill = (v) => {
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((x) => {
        const next = fill(x);
        if (next !== x) changed = true;
        return next;
      });
      return changed ? out : v;
    }
    if (!v || typeof v !== 'object') return v;
    if (isPicture(v) && typeof v.ref === 'string' && !(typeof v.data === 'string' && v.data)) {
      const found = index.get(v.ref);
      if (!found) {
        missing.add(v.ref);
        return v;
      }
      return found.part;
    }
    let changed = false;
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const next = fill(x);
      if (next !== x) changed = true;
      out[k] = next;
    }
    return changed ? out : v;
  };
  return { value: fill(value), missing: [...missing] };
}

/** Whether anything in `value` is a link, so a body with none costs no index. */
export function hasLinks(value) {
  if (Array.isArray(value)) return value.some(hasLinks);
  if (!value || typeof value !== 'object') return false;
  if (isPicture(value) && typeof value.ref === 'string' && !(typeof value.data === 'string' && value.data)) return true;
  return Object.values(value).some(hasLinks);
}

/**
 * Fill the links in a request's `field` from the conversations named, or say
 * which are missing. Returns null when it is filled (or had none), else the
 * words for a 400.
 */
export function fillBody(body, field, sessions) {
  if (!body || !hasLinks(body[field])) return null;
  const index = pictureIndex(...sessions.filter(Boolean).map((s) => s.messages ?? []));
  const { value, missing } = fillPictures(body[field], index);
  if (missing.length) {
    return `${missing.length === 1 ? 'a picture' : `${missing.length} pictures`} linked here ${missing.length === 1 ? 'is' : 'are'} not in this conversation`;
  }
  body[field] = value;
  return null;
}
