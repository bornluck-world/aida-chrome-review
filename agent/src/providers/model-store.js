import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isAbsolute, join, basename } from 'node:path';
import { REPOSITORY_ROOT } from '../config.js';

/**
 * Where local model weights live, and how they get there.
 *
 * Separate from the provider adapter because the two have different lifetimes:
 * a download is a one-off that must be able to run *while* the provider exists
 * but is not yet usable. Folding it into the adapter would mean a provider that
 * cannot be constructed until its own weights arrive.
 *
 * `models/` is gitignored. Weights are hundreds of megabytes, reproducible from
 * the URL, and authored by nobody here — the opposite of what belongs in git.
 * They deliberately do not live in `.aida/`, which is for the token and pairing
 * state and is small enough to inspect by hand.
 */

/** The model this was built for. Small enough to prove the path end to end. */
export const DEFAULT_MODEL = {
  file: 'LFM2.5-230M-Q6_K.gguf',
  url: 'https://huggingface.co/LiquidAI/LFM2.5-230M-GGUF/resolve/main/LFM2.5-230M-Q6_K.gguf',
  label: 'LFM2.5-230M (Q6_K)',
  /** Measured, and only ever used to report progress and catch a truncated file. */
  bytes: 190_983_008,
};

export function modelsDirectory() {
  return process.env.AIDA_MODELS_DIR || join(REPOSITORY_ROOT, 'models');
}

/**
 * Absolute path for a configured model.
 *
 * A bare filename is resolved inside `models/`; an absolute path is taken as
 * given, so a model already on disk elsewhere does not have to be copied.
 * `basename` guards the relative case: a config saying `../../etc/passwd`
 * resolves to a filename, not an escape.
 */
export function modelPath(file = DEFAULT_MODEL.file) {
  return isAbsolute(file) ? file : join(modelsDirectory(), basename(file));
}

/** `{ present, bytes, complete }` — complete means it also has the expected size. */
export async function modelStatus(file = DEFAULT_MODEL.file, expectedBytes = null) {
  const path = modelPath(file);
  try {
    const info = await stat(path);
    return {
      path,
      present: true,
      bytes: info.size,
      complete: expectedBytes ? info.size === expectedBytes : info.size > 0,
    };
  } catch {
    return { path, present: false, bytes: 0, complete: false };
  }
}

/**
 * Fetch the weights, reporting progress.
 *
 * Downloads to `<name>.part` and renames only on success. A half-written file
 * under the real name is the failure worth designing against: it looks present,
 * loads as a corrupt GGUF, and the error surfaces far from the cause.
 *
 * @param {(p: {received: number, total: number}) => void} [onProgress]
 */
export async function downloadModel({
  file = DEFAULT_MODEL.file,
  url = DEFAULT_MODEL.url,
  expectedBytes = DEFAULT_MODEL.bytes,
  signal,
  onProgress,
} = {}) {
  const target = modelPath(file);
  const partial = `${target}.part`;

  await mkdir(modelsDirectory(), { recursive: true });

  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw Object.assign(new Error(`Download failed: HTTP ${res.status}`), {
      code: `http_${res.status}`,
    });
  }

  const total = Number(res.headers.get('content-length')) || expectedBytes || 0;
  let received = 0;

  const source = Readable.fromWeb(res.body);
  source.on('data', (chunk) => {
    received += chunk.length;
    onProgress?.({ received, total });
  });

  try {
    await pipeline(source, createWriteStream(partial));
  } catch (err) {
    // Never leave a partial behind under any name: the next attempt would
    // append to it or, worse, a later size check would pass on a resumed file
    // that was never verified.
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }

  if (expectedBytes && received !== expectedBytes) {
    await rm(partial, { force: true }).catch(() => {});
    throw Object.assign(
      new Error(`Download truncated: got ${received} bytes, expected ${expectedBytes}.`),
      { code: 'download_truncated' },
    );
  }

  await rename(partial, target);
  return { path: target, bytes: received };
}
