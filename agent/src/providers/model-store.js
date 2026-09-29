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
 *
 * `tools` is the exception that proves the rule: it is **measured**, and the
 * measurement disagrees with the marketing in both directions. Given one
 * function and a question only that function could answer:
 *
 *   - **LFM2.5** called it and used the result, at 230M parameters.
 *   - **Qwen3.5** called it too — recorded false here as "untested" until it
 *     was tested, and the guess was wrong. It thinks first, so the call
 *     arrives late and a short token budget hides it.
 *   - **MiniCPM5**, whose card leads with "agentic tool use", produces no call
 *     under any wrapper tried.
 *
 * Tool support is a property of the weights *and* the chat wrapper that
 * resolves for them, and there is no honest way to infer it from a card — or
 * from a model's size.
 *
 * `contextSize` is the window AIDA actually opens, deliberately separate from
 * `contextTokens`, which is what the model advertises. Qwen3.5 claims 262k; a
 * KV cache that size would dwarf the weights. "Used / limit" in the panel is
 * only meaningful once the limit is one we chose.
 *
 * It is **per model**, and the values below are measured rather than picked.
 * All three sat at 4,096 — one number standing in for three very different
 * models — until a skill's instructions took 1,228 of LFM's 4,096 tokens
 * before the user had typed anything. Resident RSS on this machine, one model
 * at a time:
 *
 *   model            4k        16k       32k       cost per 1k
 *   LFM2.5-230M      723 MB    880 MB    1,090 MB  ~12.8 MB
 *   MiniCPM5-1B    1,673 MB  1,974 MB    2,375 MB  ~24.5 MB
 *   Qwen3.5-0.8B   2,013 MB  2,170 MB    2,401 MB  ~13.5 MB
 *
 * So the KV cache is not the whole story: Qwen already costs 2 GB at 4k, and
 * MiniCPM's cache is twice as expensive per token as either of the others.
 * Each model's window is chosen against its own curve, and `contextSize` on a
 * provider entry in `config.json` overrides it.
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
    // 1,090 MB resident. The cheapest cache of the three and the model that
    // carries skill instructions, so it gets the most room it can afford.
    contextSize: 32_768,
    // Measured: called a declared function with the right argument and used
    // the result, on CPU and on Vulkan. The only one of the three that did.
    tools: true,
    strengths: ['smallest', 'fastest to load'],
    // Measured here: coherent on simple prompts, confidently wrong on facts.
    note: 'Tiny. Weak on facts, but it calls tools reliably — the model skills are built against.',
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
    // 1,974 MB resident. Half of what the others get, because its cache costs
    // ~24.5 MB per 1k against their ~13 — 32k would put it past 2.3 GB.
    contextSize: 16_384,
    /**
     * **On by decision, against the measurement below** — which still stands.
     *
     * Local models default to tools on, and this one was switched on with the
     * rest rather than kept as the exception. Expect its calls to arrive as
     * text in the reply and not run; the `note` says so where a person picks
     * the model, and `tools: false` here is the one-line way back.
     *
     * Measured false, against its own card — and measured again, more
     * precisely, when the "likely fixable with a wrapper" note was tested.
     *
     * It loads under `JinjaTemplateChatWrapper`, using the template inside its
     * own GGUF, which declares a `<tools></tools>` XML call format. Handed one
     * function it produces no `functionCall` segment at all; the raw stream
     * ends `name="get_secret_code"> name="room">vault` — the *tail* of an XML
     * call whose opening tags have been consumed. That is a partial match the
     * wrapper began and abandoned, not a model writing prose.
     *
     * `QwenChatWrapper` and `ChatMLChatWrapper` were both tried against it and
     * neither produced a call either. Fixing this means reverse-engineering
     * MiniCPM's exact syntax into a bespoke wrapper and maintaining it, for
     * the weakest tool caller of the three; scraping the call back out of the
     * text is the fragile shape [D74](../../../SUMMARIZE.md#d74) argues
     * against.
     */
    tools: true,
    strengths: ['code', 'reasoning'],
    note: 'Best reasoning of the three. Its card claims tool use, but its calls arrive as text here and do not run.',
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
    // Advertises 262k; AIDA opens 32k, at 2,401 MB resident. The difference is
    // the KV cache, which at the advertised size would dwarf the weights.
    // Measured still thinking after 2,000 tokens on a one-word question, so a
    // small window truncates its reasoning rather than its answer — the worse
    // half to lose.
    contextSize: 32_768,
    /**
     * Measured true, which replaces a guess.
     *
     * This said "untested — a reasoning model's tool behaviour deserves its
     * own measurement rather than a guess", and the guess was wrong. Given one
     * function and a question only that function could answer, it called
     * `get_secret_code` with `{"room":"vault"}` and answered from the result,
     * under the `QwenChatWrapper` node-llama-cpp selects for it.
     *
     * It thinks first, so the call arrives after a run of thought segments —
     * which is why the earlier probe at a 400-token budget saw nothing and
     * this one, at 2,000, saw the call.
     */
    tools: true,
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

/**
 * Delete a model's weights, and any half-finished download beside them.
 *
 * The `.part` file goes too. Leaving it would keep hundreds of megabytes on
 * disk under a name nothing lists, which is the worst of both outcomes: the
 * space is gone and the panel says the model is not downloaded.
 *
 * Returns what was freed, so the caller can say so rather than claiming
 * success over a file that was already absent.
 */
export async function deleteModel(file = DEFAULT_MODEL.file) {
  const target = modelPath(file);
  const partial = `${target}.part`;

  let freed = 0;
  for (const path of [target, partial]) {
    try {
      freed += (await stat(path)).size;
    } catch {
      continue; // not there is not a failure
    }
    await rm(path, { force: true });
  }
  return { path: target, freed };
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
