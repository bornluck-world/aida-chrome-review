/**
 * A message's content, when it is more than a string.
 *
 * Until now `content` was a string everywhere and every layer could treat it as
 * one. Images change that, and the cheap way to do it — adopt whichever vendor
 * shape came first and pass it through — is the way that hurts later: OpenAI
 * wants `{ type: 'image_url', image_url: { url } }`, Anthropic wants
 * `{ type: 'image', source: { type: 'base64', media_type, data } }`, and a
 * local model wants no such thing at all. Passing one vendor's shape through
 * makes every other adapter a translator *of that vendor* rather than of AIDA.
 *
 * So there is a house shape, the same decision tools already took
 * ([D72](../../../SUMMARIZE.md#d72)): `{ type: 'text', text }` and
 * `{ type: 'image', mediaType, data }`, with `data` base64 and no data-URI
 * prefix. Each adapter maps it on the way out.
 */

/** What the panel may send, and no more: a picture is not a video or a PDF. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/**
 * Caps, in the units the abuse actually arrives in.
 *
 * Images are resized in the panel before they are sent, so anything past these
 * is a bug or a caller that is not the panel. The bytes limit is on the decoded
 * size rather than the base64, because base64 is 4/3 of the real number and a
 * limit nobody can compute in their head gets ignored.
 */
export const MAX_IMAGES_PER_MESSAGE = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Roughly how many bytes a base64 string decodes to, without decoding it. */
export function base64Bytes(text) {
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((text.length * 3) / 4) - padding);
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Check one message's content. Returns a reason, or null when it is fine.
 *
 * Shared by `/chat` and `/sessions` so the two cannot disagree about what a
 * message is — a transcript that the chat route accepts and the store rejects
 * is a conversation you can hold but never save.
 */
export function contentProblem(content, { rounds = false, role = null } = {}) {
  if (typeof content === 'string') return content ? null : 'content must not be empty';
  if (!Array.isArray(content) || content.length === 0) return 'content must be a string or a non-empty array of parts';

  let images = 0;
  let hasText = false;
  for (const part of content) {
    if (part?.type === 'text') {
      if (typeof part.text !== 'string') return 'a text part needs a string `text`';
      if (part.text) hasText = true;
      continue;
    }
    /*
     * A reply's rounds as they were sent (D463), in the history of a turn:
     * the calls, their results and the reasoning the model wrote, sent back
     * as they are. Never in a question.
     */
    if (rounds && part?.type === 'tool_use') {
      if (typeof part.id !== 'string' || typeof part.name !== 'string') return 'a tool_use part needs an id and a name';
      hasText = true;
      continue;
    }
    if (rounds && part?.type === 'tool_result') {
      if (typeof part.tool_use_id !== 'string') return 'a tool_result part needs a tool_use_id';
      if (typeof part.content !== 'string' && !Array.isArray(part.content)) return 'a tool_result part needs content';
      hasText = true;
      continue;
    }
    if (rounds && (part?.type === 'thinking' || part?.type === 'redacted_thinking')) {
      hasText = true;
      continue;
    }
    // An adapter's own replay of a round, on the reply's side (D463): Gemini's
    // parts carry no `type`, and go back to the adapter that wrote them.
    if (rounds && role === 'assistant' && part && typeof part === 'object' && !Array.isArray(part) && part.type === undefined) {
      hasText = true;
      continue;
    }
    if (part?.type !== 'image') return 'a part must be {type:"text"} or {type:"image"}';

    images += 1;
    if (images > MAX_IMAGES_PER_MESSAGE) return `at most ${MAX_IMAGES_PER_MESSAGE} images per message`;
    if (!IMAGE_TYPES.includes(part.mediaType)) {
      return `mediaType must be one of ${IMAGE_TYPES.join(', ')}`;
    }
    if (typeof part.data !== 'string' || !part.data) return 'an image part needs base64 `data`';
    // Rejected here rather than at the vendor: a malformed payload comes back
    // from them as an opaque 400 about the whole request, minutes and one
    // billed call later.
    if (!BASE64.test(part.data)) return 'image data must be base64, without a data: prefix';
    if (base64Bytes(part.data) > MAX_IMAGE_BYTES) {
      return `each image must be at most ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB`;
    }
  }
  if (!hasText && images === 0) return 'content must say something';
  return null;
}

/** Does this message carry a picture? */
export function hasImage(content) {
  return Array.isArray(content) && content.some((part) => part?.type === 'image');
}

/**
 * The text of a message, whatever shape it arrived in.
 *
 * Used wherever something needs a transcript rather than a request: compaction,
 * a log line, a model that cannot see. An image becomes a note that one was
 * there — dropping it silently would leave a question like "what does this say"
 * with nothing it refers to, which reads as the user being incoherent rather
 * than as something having been removed.
 */
export function flatten(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part?.type === 'image' ? '[an image was attached here]' : part?.text ?? roundText(part)))
    .filter(Boolean)
    .join('\n');
}

/** How many characters a message costs a size check. Images count as their bytes. */
export function contentChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce(
    (total, part) => total + (part?.type === 'image' ? base64Bytes(part.data ?? '') : (part?.text?.length ?? roundText(part).length)),
    0,
  );
}

/** A round's block (D463) as text, for a size check: what it says, not its wrapping. */
function roundText(part) {
  if (part?.type === 'tool_use') return JSON.stringify(part.input ?? {});
  if (part?.type === 'tool_result') return typeof part.content === 'string' ? part.content : flatten(part.content);
  if (part?.type === 'thinking') return part.thinking ?? '';
  return '';
}

/**
 * A tool result with pictures the model asked to see (D418), in Anthropic's
 * shape: its text, then each picture as a base64 image block, inside the
 * `tool_result`. Without pictures, the block as it was, less the empty field.
 */
export function anthropicToolResult(block) {
  const { images, ...rest } = block ?? {};
  if (!Array.isArray(images) || !images.length) return rest;
  return {
    ...rest,
    content: [
      { type: 'text', text: String(rest.content ?? '') },
      ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })),
    ],
  };
}

/**
 * What goes before seen pictures sent as a message of their own (D418): which
 * files. Not which tool since D429, as `ready_images` sends them too.
 */
export function seenPicturesText(images) {
  return `The pictures your tool call sent you to look at, in order: ${images.map((i) => i.path).join(', ')}`;
}
