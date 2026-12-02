import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Handovers: text too long, or too important, to ride in one message, kept
 * as a `.md` file in a conversation's folder and read back in parts with
 * `read_handover` (D524, D525).
 *
 * - D524: a message to `agy` over 150,000 characters. `agy` keeps the first
 *   ~192,000 characters of one message and drops the rest without an error
 *   (measured 2026-12-02), and the end is where the question is.
 * - D525: every `ask_agent` hand-off, written by the parent first and read by
 *   the child.
 *
 * Read in parts so that no one result comes near a limit of its own: a part
 * is at most `PART_CHARS`, cut at a line end where one is near.
 */

export const HANDOVER_DIR = 'handover';
export const READ_HANDOVER = 'read_handover';
export const PART_CHARS = 100_000;
/** How far back from a part's end a line end is looked for. */
const LINE_SLACK = 2_000;
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export const readHandoverTool = {
  name: READ_HANDOVER,
  description: 'Read a handover: text given to you as a file because it was too long, or too important, '
    + 'to send in a message. Read part 1, then each next part, until the result says it is the last part.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The handover\'s id, as you were given it.' },
      part: { type: 'integer', description: 'Which part, from 1. Leave out for part 1.' },
    },
    required: ['id'],
  },
};

/** The folder a conversation's handovers are kept in. */
export const handoverDir = (workdir) => join(workdir, HANDOVER_DIR);

/** Whether `id` names a handover file, and nothing outside the folder. */
export const isHandoverId = (id) => typeof id === 'string' && ID_SHAPE.test(id) && !id.includes('..');

/** The parts `text` is read in: at most `size` each, cut at a line end near the end. */
export function partsOf(text, size = PART_CHARS) {
  const whole = String(text ?? '');
  const parts = [];
  let at = 0;
  while (at < whole.length) {
    let end = Math.min(at + size, whole.length);
    if (end < whole.length) {
      const nl = whole.lastIndexOf('\n', end - 1);
      if (nl >= end - LINE_SLACK && nl > at) end = nl + 1;
    }
    parts.push(whole.slice(at, end));
    at = end;
  }
  return parts.length ? parts : [''];
}

/** A stable id for `text` under `stem`: the same text is the same file. */
export const contentId = (stem, text) => `${stem}-${createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 12)}`;

/**
 * Keep `text` as handover `id` in `workdir`: `{ id, path, chars, parts }`.
 * Written only when it differs, so a turn asked again leaves it as it was.
 */
export function saveHandover(workdir, { id, text, partChars = PART_CHARS }) {
  if (!isHandoverId(id)) throw new Error(`not a handover id: ${id}`);
  const dir = handoverDir(workdir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.md`);
  const body = String(text ?? '');
  let same = false;
  try { same = readFileSync(path, 'utf8') === body; } catch { same = false; }
  if (!same) writeFileSync(path, body);
  return { id, path, chars: body.length, parts: partsOf(body, partChars).length };
}

/** The text of handover `id`, or null when there is none. */
export function handoverText(workdir, id) {
  if (!isHandoverId(id)) return null;
  const path = join(handoverDir(workdir), `${id}.md`);
  if (!existsSync(path)) return null;
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}

/**
 * `read_handover`: one part, framed with where it is and what to read next.
 * Answers `{ content, isError }`, as a tool's result.
 */
export function readHandover(workdir, input = {}, { partChars = PART_CHARS } = {}) {
  const id = String(input?.id ?? '').trim().replace(/\.md$/i, '');
  const text = handoverText(workdir, id);
  if (text === null) return { content: `No handover "${id}" in this conversation. Use the id exactly as you were given it.`, isError: true };
  const parts = partsOf(text, partChars);
  const asked = input?.part === undefined || input?.part === null || input?.part === '' ? 1 : Number(input.part);
  if (!Number.isInteger(asked) || asked < 1 || asked > parts.length) {
    return { content: `Handover ${id} has ${parts.length} part${parts.length === 1 ? '' : 's'}: ask for part 1 to ${parts.length}.`, isError: true };
  }
  const from = parts.slice(0, asked - 1).reduce((n, p) => n + p.length, 0);
  const to = from + parts[asked - 1].length;
  const where = `[handover ${id} · part ${asked} of ${parts.length} · characters ${(from + 1).toLocaleString('en-US')}–${to.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')}]`;
  const next = asked < parts.length
    ? `[end of part ${asked} of ${parts.length}: call ${READ_HANDOVER} with part ${asked + 1} for the rest]`
    : `[end of handover ${id}: this was the last part]`;
  return { content: `${where}\n${parts[asked - 1]}\n${next}`, isError: false };
}
