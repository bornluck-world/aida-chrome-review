import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isAbsolute, join, basename } from 'node:path';
import { REPOSITORY_ROOT } from '../paths.js';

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

/**
 * The models AIDA knows how to fetch and what they are good for.
 *
 * Every number here was read from the source rather than remembered:
 * `bytes` from a HEAD against the download URL, `released` from the Hugging
 * Face API's repo creation date, `contextTokens` from the model card or the
 * GGUF header itself. That matters because all three are the kind of fact that
 * is easy to state confidently and wrong — an invented `bytes` turns the
 * truncation check into a permanent false failure.
 *
 * `released` is when the **GGUF repository** was published, not when the
 * weights were first announced. It is the date that can be verified, and the
 * UI labels it as such rather than implying more than it knows.
 *
 * `strengths` are the model's own claims from its card, not benchmarks run
 * here. They are a hint for choosing, and are labelled "claimed" in the panel.
 */
export const MODEL_CATALOG = {
  'lfm2.5-230m': {
    id: 'lfm2.5-230m',
    file: 'LFM2.5-230M-Q6_K.gguf',
    url: 'https://huggingface.co/LiquidAI/LFM2.5-230M-GGUF/resolve/main/LFM2.5-230M-Q6_K.gguf',
    label: 'LFM2.5-230M',
    repo: 'LiquidAI/LFM2.5-230M-GGUF',
    bytes: 190_983_008,
    params: '230M',
    quant: 'Q6_K',
    // Read from the GGUF header (`lfm2.context_length`), not the card.
    contextTokens: 128_000,
    released: '2026-06-11',
    strengths: ['smallest', 'fastest to load'],
    // Measured here: coherent on simple prompts, confidently wrong on facts.
    note: 'Tiny. Good for proving the path and for trivial prompts.',
  },
  'minicpm5-1b': {
    id: 'minicpm5-1b',
    file: 'MiniCPM5-1B-Q4_K_M.gguf',
    url: 'https://huggingface.co/openbmb/MiniCPM5-1B-GGUF/resolve/main/MiniCPM5-1B-Q4_K_M.gguf',
    label: 'MiniCPM5-1B',
    repo: 'openbmb/MiniCPM5-1B-GGUF',
    bytes: 688_065_920,
    params: '1.08B',
    quant: 'Q4_K_M',
    contextTokens: 131_072,
    released: '2026-05-24',
    strengths: ['tool use', 'code', 'reasoning'],
    note: 'Largest of the three. Its card claims 1B-class SOTA on tool use and code.',
  },
  'qwen3.5-0.8b': {
    id: 'qwen3.5-0.8b',
    file: 'Qwen3.5-0.8B-Q6_K.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q6_K.gguf',
    label: 'Qwen3.5-0.8B',
    repo: 'unsloth/Qwen3.5-0.8B-GGUF',
    bytes: 639_029_504,
    params: '0.8B',
    quant: 'Q6_K',
    contextTokens: 262_144,
    released: '2026-03-01',
    strengths: ['thinks first', 'long context', 'multilingual'],
    /**
     * It reasons before answering, and that is not a detail.
     *
     * Measured: asked to say one word, it produced 302 chunks — every one of
     * them inside a thought segment — before any visible text. At the 512-token
     * default it never got as far as answering, so the reply was empty. The
     * thinking is streamed to the panel as `thinking` events; this just gives
     * it room to finish and say something.
     */
    maxTokens: 4_096,
    note: 'Reasons at length before answering — measured here still thinking after 2,000 tokens on a one-word question, so it may spend the whole budget and reply with nothing. The most demanding of the three, and the least predictable.',
  },
};

export const DEFAULT_MODEL_ID = 'lfm2.5-230m';

/** The catalog entry a provider config points at, by `catalog` id or `file`. */
export function catalogEntry(config = {}) {
  if (config.catalog) return MODEL_CATALOG[config.catalog] ?? null;
  if (config.file) {
    return Object.values(MODEL_CATALOG).find((m) => m.file === config.file) ?? null;
  }
  return MODEL_CATALOG[DEFAULT_MODEL_ID];
}

/** Kept for callers that just want the default model's file and URL. */
export const DEFAULT_MODEL = MODEL_CATALOG[DEFAULT_MODEL_ID];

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
