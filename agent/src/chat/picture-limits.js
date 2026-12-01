/**
 * How large a picture this chat's model takes, per backend (D429): what
 * `ready_images` and `show_files`' `see` hold a picture to. Nothing is made
 * smaller or converted, so a picture past a limit is not sent, and the model
 * is told the limit and the picture's size.
 *
 * - **Claude** (subscription, Anthropic key): 5 MB per picture counted once
 *   base64-encoded, so about 3.75 MB of file; 8000 px a side, 2000 px when
 *   more than 20 go in one request; 32 MB a request in all, so 20 MB of
 *   pictures leaves room for the conversation.
 * - **OpenAI** (Codex, OpenAI key): 20 MB a picture, 50 MB a request (the
 *   documented figures before the larger current ones; the Codex backend
 *   documents none).
 * - **Gemini** (Antigravity IDE and CLI, Google key): 20 MB for the whole
 *   request, text and every picture once encoded, so about 14 MB of pictures
 *   in all.
 * - **Anything else** (an endpoint, an OpenRouter model): whoever serves the
 *   model sets it, so the strictest of the above.
 */

const MB = 1024 * 1024;
/** 5 MB once base64 grows it by a third. */
const CLAUDE_FILE = Math.floor((5 * MB * 3) / 4);

const CLAUDE = { family: 'claude', perPicture: CLAUDE_FILE, total: 20 * MB, maxSide: 8000, manySide: 2000, manyOver: 20 };
const OPENAI = { family: 'openai', perPicture: 20 * MB, total: 50 * MB };
const GEMINI = { family: 'gemini', perPicture: 14 * MB, total: 14 * MB };
const STRICTEST = { family: 'other', perPicture: CLAUDE_FILE, total: 14 * MB, maxSide: 8000, manySide: 2000, manyOver: 20 };

const BY_TYPE = {
  claude: CLAUDE,
  anthropic: CLAUDE,
  codex: OPENAI,
  'codex-key': OPENAI,
  antigravity: GEMINI,
  'antigravity-cli': GEMINI,
  'gemini-key': GEMINI,
  // Google's `agy` (D516): Antigravity's backend, so its limits.
  agy: GEMINI,
};

export function pictureLimits(provider) {
  return BY_TYPE[provider?.type] ?? STRICTEST;
}

/** "3.75 MB", "20 MB", "512 KB". */
export function sizeWords(bytes) {
  if (bytes >= MB) return `${Math.round((bytes / MB) * 100) / 100} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Why one picture can't go, or null: past the size a picture may be, or a
 * side longer than the model takes (`count`, how many go in this request).
 */
export function pictureTooLarge(limits, { bytes, width = null, height = null }, { count = 1 } = {}) {
  if (bytes > limits.perPicture) {
    return `${sizeWords(bytes)}, over the ${sizeWords(limits.perPicture)} a picture may be for this chat's model; it is sent as it is, never made smaller`;
  }
  if (limits.maxSide && Number.isInteger(width) && Number.isInteger(height)) {
    const side = count > limits.manyOver ? limits.manySide : limits.maxSide;
    if (Math.max(width, height) > side) {
      return `${width}×${height}, over the ${side} px a side this chat's model takes${count > limits.manyOver ? ` when more than ${limits.manyOver} pictures go at once` : ''}`;
    }
  }
  return null;
}
