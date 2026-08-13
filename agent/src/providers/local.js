import { ProviderError, textEvent, doneEvent } from './base.js';
import { DEFAULT_MODEL, modelPath, modelStatus } from './model-store.js';
import { log } from '../logger.js';

/**
 * A model running inside this process — no network, no key, no vendor.
 *
 * `node-llama-cpp` is imported lazily, and that is deliberate rather than
 * tidy-mindedness: it is a native module that probes the machine's GPU on
 * first load, and paying that at agent startup would tax every run of Flow and
 * Relay for a feature the user may never open.
 *
 * Two properties of llama.cpp shape everything below:
 *
 *   - A context is **not re-entrant**. Two chats sharing one sequence
 *     interleave their tokens into each other's replies. Turns are therefore
 *     serialised through one promise chain rather than allowed to race.
 *   - Loading costs seconds and holds memory for as long as it is kept. So it
 *     loads on first use and is then held, and disposing is an explicit act.
 */
export function createLocalProvider({ name, config }) {
  const file = config.file ?? DEFAULT_MODEL.file;
  const path = modelPath(file);
  const label = config.model ?? DEFAULT_MODEL.label;
  const expectedBytes = config.bytes ?? (config.file ? null : DEFAULT_MODEL.bytes);

  let loading = null; // Promise<{ llama, model, context, session }>
  let loaded = null;
  // The tail of the queue. Every turn awaits the previous one, so a second
  // request waits its turn instead of corrupting both replies.
  let queue = Promise.resolve();

  /**
   * Deliberately does **not** throw when the weights are absent.
   *
   * The registry records a provider that fails to construct as broken, and a
   * broken provider stays broken until the agent restarts. Since the whole
   * point is to download the model from the UI, that would mean "download,
   * then restart the agent" — so a missing file is a *runtime* condition
   * reported by `test()` and raised on `stream()`, not a construction failure.
   */
  async function ensureLoaded() {
    if (loaded) return loaded;
    if (loading) return loading;

    loading = (async () => {
      const status = await modelStatus(file, expectedBytes);
      if (!status.present) {
        throw new ProviderError(
          'model_missing',
          `No model file at ${path}. Download it from the Chat tab.`,
        );
      }
      if (!status.complete) {
        throw new ProviderError(
          'model_incomplete',
          `The model file at ${path} is ${status.bytes} bytes, not the expected ${expectedBytes}. Delete it and download again.`,
        );
      }

      const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
      const started = Date.now();
      const llama = await getLlama();
      const model = await llama.loadModel({ modelPath: path });
      const context = await model.createContext({
        ...(config.contextSize ? { contextSize: config.contextSize } : {}),
      });
      const session = new LlamaChatSession({ contextSequence: context.getSequence() });

      log.info('local_model_loaded', {
        provider: name,
        gpu: llama.gpu || 'cpu',
        ms: Date.now() - started,
      });
      loaded = { llama, model, context, session };
      return loaded;
    })().catch((err) => {
      // Let the next attempt try again — the usual cause is a file that was
      // not there yet, and it may be there now.
      loading = null;
      throw err;
    });

    return loading;
  }

  /**
   * One turn, streamed.
   *
   * The session keeps its own history, but the caller sends the whole
   * conversation every time and is the only party that knows what it contains
   * — the panel can clear or edit it. So the session is reset per turn and the
   * history is rebuilt from the request. Slower, and correct; a session that
   * quietly diverges from the transcript on screen is the worse trade.
   */
  async function* stream({ messages, system, maxTokens, signal }) {
    const { session } = await ensureLoaded();

    const release = queue;
    let done;
    queue = new Promise((resolve) => { done = resolve; });
    await release;

    try {
      session.setChatHistory([
        ...(system ? [{ type: 'system', text: system }] : []),
        ...messages.slice(0, -1).map((m) => (m.role === 'user'
          ? { type: 'user', text: m.content }
          : { type: 'model', response: [m.content] })),
      ]);

      const chunks = [];
      let resolveChunk = null;
      let finished = false;
      let failure = null;

      const wake = () => {
        resolveChunk?.();
        resolveChunk = null;
      };

      // `prompt` is callback-based, so it is bridged into an async iterator
      // rather than buffered — the whole point here is that text reaches the
      // panel while it is being produced.
      const running = session
        .prompt(messages.at(-1).content, {
          maxTokens: maxTokens ?? config.maxTokens ?? 512,
          ...(config.temperature === undefined ? {} : { temperature: config.temperature }),
          signal,
          onTextChunk(text) {
            chunks.push(text);
            wake();
          },
        })
        .catch((err) => { failure = err; })
        .finally(() => { finished = true; wake(); });

      for (;;) {
        if (chunks.length) {
          yield textEvent(chunks.shift());
          continue;
        }
        if (finished) break;
        await new Promise((resolve) => { resolveChunk = resolve; });
      }
      await running;

      if (failure) {
        // An abort is the user pressing Stop, which is a normal end to a turn
        // and not something to report as a provider failure.
        if (failure?.name === 'AbortError' || signal?.aborted) {
          yield doneEvent('aborted', null);
          return;
        }
        throw new ProviderError('local_generation_failed', String(failure?.message ?? failure));
      }
      yield doneEvent('end_turn', null);
    } finally {
      done();
    }
  }

  async function test() {
    try {
      await ensureLoaded();
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err.code ?? 'local_unavailable', detail: err.message };
    }
  }

  async function dispose() {
    if (!loaded) return;
    const { context, model } = loaded;
    loaded = null;
    loading = null;
    await context?.dispose?.().catch(() => {});
    await model?.dispose?.().catch(() => {});
  }

  return {
    name,
    type: 'local',
    model: label,
    modelPath: path,
    modelFile: file,
    expectedBytes,
    // A 230M model handed tool definitions describes commands in prose instead
    // of calling them — the same failure the openai-compat adapter documents.
    // `toolsFor` in routes/chat.js reads this and withholds the shell tool.
    supportsTools: false,
    stream,
    test,
    dispose,
  };
}
