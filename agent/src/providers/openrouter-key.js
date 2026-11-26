import { aidaHome } from '../config.js';
import { ProviderError } from './base.js';
import { createOpenAICompatProvider } from './openai-compat.js';
import { selectedModels } from './selection.js';
import {
  OPENROUTER_API, OPENROUTER_HEADERS, OPENROUTER_KEY_TYPE, errorText, imageParamsOfModel, readKey, tickedByUse,
} from './api-keys.js';
import { openrouterSpec } from '../chat/image-params.js';

/**
 * An OpenRouter key from Model → Keys (D416).
 *
 * One key, two ways of being used:
 * - **Chat.** A ticked model whose only output is text is offered in the Chat
 *   picker and answers through the OpenAI-compatible adapter pointed at
 *   OpenRouter, with the key. That adapter already speaks OpenRouter's two
 *   extras (D274): the conversation as `session_id`, and a cache breakpoint.
 * - **Pictures.** A ticked picture model is a chat's Settings → Image choice,
 *   and draws through `POST /api/v1/images` — OpenRouter's own Images API,
 *   one body for every picture model, each taking the parameters
 *   `/images/models` lists for it.
 *
 * The key, its name and its list are read from `.aida/keys/<name>.json` on
 * every use, and the ticks from `.aida/models.json`, so an edit is live. The
 * chat adapter is rebuilt only when the key or the ticked chat models change.
 */

/** How long a picture may take: OpenRouter routes to providers of very different speeds. */
const IMAGE_TIMEOUT_MS = 180_000;

/** The file type a picture came back as, from what OpenRouter says it is. */
function mediaTypeOf(said, format) {
  if (typeof said === 'string' && said.startsWith('image/')) return said;
  const f = format === 'jpg' ? 'jpeg' : format;
  return f ? (f === 'svg' ? 'image/svg+xml' : `image/${f}`) : 'image/png';
}

export function createOpenRouterKeyProvider({ name, config = {} } = {}) {
  const home = config.home ?? aidaHome();
  const record = () => readKey(name, { home });
  const ticks = () => tickedByUse(record(), selectedModels(name, { home }));

  let chatAdapter = null;
  let chatSignature = null;
  let chosen = null;

  /** The OpenAI-compatible adapter for the ticked chat models, built again only when they or the key change. */
  function chat() {
    const rec = record();
    const ids = ticks().chat;
    const signature = JSON.stringify([rec?.key ?? null, ids]);
    if (chatAdapter && signature === chatSignature) return chatAdapter;
    const listed = new Map((rec?.models ?? []).map((m) => [m.id, m]));
    const models = ids.map((id) => {
      const m = listed.get(id) ?? {};
      return {
        id,
        vendor: 'openrouter',
        ...(Number.isFinite(m.contextLength) && m.contextLength > 0 ? { contextTokens: m.contextLength } : {}),
        // What its listing says it takes: pictures in, and tools.
        images: Array.isArray(m.input) && m.input.includes('image'),
        ...(Array.isArray(m.params) && m.params.length ? { tools: m.params.includes('tools') } : {}),
      };
    });
    const keep = chatAdapter?.model;
    chatAdapter = createOpenAICompatProvider({
      name,
      apiKey: rec?.key ?? null,
      config: {
        baseUrl: OPENROUTER_API,
        vendor: 'openrouter',
        headers: OPENROUTER_HEADERS,
        models,
        model: [chosen, keep].find((id) => id && ids.includes(id)) ?? ids[0] ?? 'openrouter/auto',
      },
    });
    chatSignature = signature;
    return chatAdapter;
  }

  /** What a ticked picture model takes, as OpenRouter listed it, or null. */
  function imageParamsOf(model) {
    return imageParamsOfModel(record(), model);
  }

  /**
   * One picture through `POST /api/v1/images`. Only the parameters asked for
   * are sent; `generate_image` has already checked each against the model's
   * own list. References go as `input_references`, data URLs.
   */
  async function generateImage({
    prompt, aspectRatio = null, resolution = null, transparent = false, quality = null, outputFormat = null, compression = null,
    references = [], model = null, signal, count = 1,
  } = {}) {
    const rec = record();
    if (!rec) throw new ProviderError('not_connected', `The OpenRouter key "${name}" is gone.`);
    const drawing = model ?? ticks().image[0] ?? null;
    if (!drawing) throw new ProviderError('no_model', `Tick an image model on the OpenRouter key "${rec.label ?? name}".`);
    const body = {
      model: drawing,
      prompt,
      // Several in one request where the model lists `n` (D437); the agent never asks past its limit.
      n: count,
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      ...(resolution ? { resolution } : {}),
      ...(quality ? { quality } : {}),
      ...(outputFormat ? { output_format: outputFormat } : {}),
      ...(compression !== null && compression !== undefined ? { output_compression: compression } : {}),
      ...(transparent ? { background: 'transparent' } : {}),
      ...(references.length
        ? { input_references: references.map((r) => ({ type: 'image_url', image_url: { url: `data:${r.mediaType};base64,${r.data}` } })) }
        : {}),
    };
    const limit = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
    let res;
    try {
      res = await globalThis.fetch(`${OPENROUTER_API}/images`, {
        method: 'POST',
        headers: { authorization: `Bearer ${rec.key}`, 'content-type': 'application/json', ...OPENROUTER_HEADERS },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch (err) {
      if (signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
      throw new ProviderError('connection_failed', limit.aborted
        ? `OpenRouter made no picture within ${IMAGE_TIMEOUT_MS / 1000} s.`
        : `Could not reach OpenRouter: ${err.message}`);
    }
    const text = await res.text();
    if (!res.ok) {
      const said = errorText(text);
      if (res.status === 401 || res.status === 403) throw new ProviderError('key_refused', `OpenRouter refused the key (HTTP ${res.status}): ${said}`);
      if (res.status === 402) throw new ProviderError('out_of_credit', `OpenRouter says the key is out of credit (HTTP 402): ${said}`);
      throw new ProviderError('image_failed', `OpenRouter refused the picture (HTTP ${res.status}): ${said}`);
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new ProviderError('image_failed', 'OpenRouter answered with something that is not JSON.'); }
    // Every picture it sent (D437), the first as before.
    const all = (Array.isArray(data?.data) ? data.data : []).filter((d) => typeof d?.b64_json === 'string' && d.b64_json);
    const first = all[0];
    if (!first) throw new ProviderError('image_failed', 'OpenRouter answered with no picture.');
    const cost = Number(data?.usage?.cost);
    const asPicture = (d) => ({ data: Buffer.from(d.b64_json, 'base64'), mediaType: mediaTypeOf(d.media_type, outputFormat) });
    return {
      ...asPicture(first),
      model: drawing,
      size: null,
      // The request's cost, once, for all of its pictures.
      ...(Number.isFinite(cost) && cost >= 0 ? { cost } : {}),
      ...(all.length > 1 ? { extra: all.slice(1).map(asPicture) } : {}),
    };
  }

  const self = {
    name,
    type: OPENROUTER_KEY_TYPE,
    // Its chat is OpenRouter, which sends `session_id` (D274, D501).
    isOpenRouter: true,
    generateImage,
    imageParamsOf,
    // How many pictures one request may ask for (D437): the model's own `n`, else one.
    picturesPerRequest: (model) => openrouterSpec(imageParamsOf(model ?? ticks().image[0])).maxCount,
    // A key's ticked picture models, for a chat's Settings (D385); OpenRouter
    // offers no speech model that can be ticked here.
    pictureModels: () => ticks().image,
    speechModels: () => [],
    count: (text) => chat().count(text),
    get model() { return chat().model; },
    get models() { return chat().models ?? []; },
    get supportsTools() { return chat().supportsTools; },
    get contextTokens() { return chat().contextTokens; },
    get takesImages() { return chat().takesImages; },
    get options() { return chat().options; },
    get chosenEfforts() { return chat().chosenEfforts; },
    get connected() { return Boolean(record()); },
    setOptions: (fields) => chat().setOptions(fields),
    setModel(next) {
      const result = chat().setModel(next);
      chosen = result.model;
      return result;
    },
    describe: (...args) => chat().describe(...args),
    stream: (...args) => chat().stream(...args),
    test: (...args) => chat().test(...args),
  };
  // What the key is called on Model → Keys, read live so a rename shows.
  Object.defineProperty(self, 'label', { get: () => record()?.label ?? name, enumerable: true });
  return self;
}
