import { READ_HANDOVER, contentId, saveHandover } from '../chat/handover.js';
import { MCP_SERVER } from './workspace.js';

/**
 * A message too long for `agy`, sent as a handover (D524).
 *
 * `agy` keeps the first ~192,000 characters of one message and drops the
 * rest without an error (measured 2026-12-02: whole at 190,000, cut from
 * 200,000), and the end of AIDA's message is the question. So a message over
 * `MESSAGE_CHARS` is kept as a `.md` file in the conversation's folder and
 * `agy` is told to read it with `read_handover`, part by part.
 *
 * An opening message whose recap is what makes it long keeps its new lines on
 * stdin and sends only the recap to the file, so the question is where `agy`
 * reads it first. A message long on its own goes to the file whole.
 *
 * The id is the text's hash: the same message is the same file and the same
 * words on stdin, so a turn asked again is the same turn.
 */

export const MESSAGE_CHARS = 150_000;
/**
 * The part `read_handover` gives `agy` at once. `agy` shows its model an MCP
 * result only up to about 10,000 characters; a longer one it saves to a file
 * in its own folder and points the model there (measured 2026-12-02: 9,900
 * shown, 10,600 and up saved), and the `aida` agent has no tool to open it.
 * 9,000 leaves room for the part's framing.
 */
export const AGY_PART_CHARS = 9_000;

const how = (id) => `AIDA's ${READ_HANDOVER} tool (call_mcp_tool with ServerName "${MCP_SERVER}", ToolName "${READ_HANDOVER}", `
  + `Arguments {"id": "${id}", "part": 1}), then part 2 and on until the result says it is the last part`;

/**
 * `{ message, handover }`: the message as it goes on stdin, and the handover
 * it points to (`{ id, path, chars, parts }`), or null when it fits.
 */
export function fitMessage(message, { workdir, now = null, limit = MESSAGE_CHARS, partChars = AGY_PART_CHARS } = {}) {
  const text = String(message ?? '');
  if (text.length <= limit || !workdir) return { message: text, handover: null };
  const tail = typeof now === 'string' && now && text.endsWith(now) ? now : null;
  if (tail && tail.length <= limit / 2) {
    const recap = text.slice(0, text.length - tail.length).trimEnd();
    const handover = saveHandover(workdir, { id: contentId('agy-recap', recap), text: recap, partChars });
    return {
      handover,
      message: `The conversation so far is too long to send in one message (${recap.length.toLocaleString('en-US')} characters), `
        + `so it is in a file. Before you answer, read all of it with ${how(handover.id)}. Then answer my message below.\n\n${tail}`,
    };
  }
  const handover = saveHandover(workdir, { id: contentId('agy-message', text), text, partChars });
  return {
    handover,
    message: `My message is too long to send directly (${text.length.toLocaleString('en-US')} characters), so it is in a file. `
      + `Read all of it with ${how(handover.id)}. Then answer it as if I had sent it to you directly.`,
  };
}
