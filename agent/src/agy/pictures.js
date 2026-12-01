import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';

import { saveDownload } from '../downloads.js';
import { imageDimensions } from '../chat/image-dims.js';
import { log } from '../logger.js';

/**
 * Pictures and an `agy` turn (D516).
 *
 * **In.** `agy` takes text only on stdin (`text` is the only block type), but
 * the model sees a picture an MCP tool returns (measured). So a picture in a
 * message is saved into the conversation's folder — one of the places
 * `ready_images` reads from — and the message names it there, for the model
 * to look at with `ready_images`. Saved by its content's hash, so the same
 * picture is the same file and the same words every turn, and what AIDA sent
 * `agy` stays comparable from turn to turn.
 *
 * **Out.** With the Image setting on Default the chat's own model draws (Q10),
 * and here that is `agy`: its `generate_image` tool, the `aida` agent's one
 * tool of its own then (measured: it draws directly, into
 * `~/.gemini/antigravity-cli/brain/<conversation>/<name>_<ms>.jpg`). After
 * the turn the pictures new in that folder are saved as AIDA's own downloads
 * (D396) and shown in the chat, as one `generate_image` made would be.
 */

export const PICTURES_IN = 'pictures-in';
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

/** A message's inline pictures as files in `dir`, each named in its place. */
export function picturesToFiles(messages, dir) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    if (!Array.isArray(m?.content) || !m.content.some((p) => p?.type === 'image')) return m;
    const content = m.content.map((part) => {
      if (part?.type !== 'image') return part;
      if (typeof part.data === 'string' && part.data) {
        const bytes = Buffer.from(part.data, 'base64');
        const ext = EXT[String(part.mediaType ?? '').toLowerCase()] ?? '.png';
        const path = join(dir, `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}${ext}`);
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(path, bytes, { flag: 'wx' });
        } catch (err) {
          if (err?.code !== 'EEXIST') log.warn('agy_picture_not_saved', { message: err?.message });
        }
        return { type: 'text', text: `[A picture is attached: ${path}. Look at it with ready_images.]` };
      }
      if (typeof part.url === 'string') return { type: 'text', text: `[A picture is attached: ${part.url}]` };
      return { type: 'text', text: '[a picture]' };
    });
    return { ...m, content };
  });
}

/** Where `agy` keeps a conversation's own files. */
export function brainDir(conversationId, { userHome = homedir() } = {}) {
  return join(userHome, '.gemini', 'antigravity-cli', 'brain', conversationId);
}

/**
 * The pictures `agy` drew in `conversationId` since `since`, saved as
 * downloads of this conversation: `[{ stored, folder, path, name, mediaType,
 * bytes, width?, height?, model }]`.
 */
export async function pickUpDrawn(conversationId, since, { home, sessionId = null, model = null, userHome } = {}) {
  const dir = brainDir(conversationId, userHome ? { userHome } : {});
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  const fresh = names.filter((name) => {
    if (!TYPES[extname(name).toLowerCase()]) return false;
    try {
      const st = statSync(join(dir, name));
      return st.isFile() && st.mtimeMs >= since - 1000;
    } catch {
      return false;
    }
  }).sort();
  const made = [];
  for (const name of fresh) {
    try {
      const data = readFileSync(join(dir, name));
      const mediaType = TYPES[extname(name).toLowerCase()];
      const dims = imageDimensions(data);
      const saved = await saveDownload({
        ...(home ? { home } : {}),
        name,
        data,
        record: { kind: 'image', sessionId, mediaType, model, ...(dims ? { width: dims.width, height: dims.height } : {}) },
      });
      made.push({
        stored: saved.stored, folder: 'downloads', path: saved.path, name: saved.name, mediaType, bytes: saved.bytes,
        ...(dims ? { width: dims.width, height: dims.height } : {}), model,
      });
    } catch (err) {
      log.warn('agy_picture_not_picked_up', { name, message: err?.message });
    }
  }
  return made;
}

/** The events that show pictures `agy` drew, as a `generate_image` call's would. */
export function drawnEvents(made) {
  if (!made.length) return [];
  const jobId = `agy-${randomUUID()}`;
  const output = JSON.stringify({ status: 'created', pictures: made.map((p) => p.name) }, null, 2);
  return [
    { type: 'tool_started', jobId, command: 'generate_image (drawn by agy)' },
    { type: 'tool_output', jobId, stream: 'stdout', text: output },
    {
      type: 'tool_finished', jobId, exitCode: 0, note: made.length === 1 ? 'Drawn by agy' : `${made.length} pictures drawn by agy`, output,
      image: made[0], ...(made.length > 1 ? { madeImages: made } : {}),
    },
  ];
}
