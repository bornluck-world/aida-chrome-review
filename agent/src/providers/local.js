import { ProviderError, textEvent, thinkingEvent, doneEvent } from './base.js';
import { flatten } from './content.js';
import { DEFAULT_MODEL, catalogEntry, modelPath, modelStatus } from './model-store.js';
import { log } from '../logger.js';
import { queueInTurn } from '../chat/tool-round.js';

/**
 * The one local model currently in memory, across every local provider.
 *
 * Three catalogued models is ~1.5GB of weights if they all stay resident, and
 * switching between them in the picker is exactly the thing someone will do
 * while deciding which to keep. So loading one evicts the last: a person can
 * only chat with one at a time, and holding the others costs memory for a
 * conversation nobody is having.
 */
let resident = null; // { dispose: () => Promise<void>, name: string }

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
  const entry = catalogEntry(config);
  const file = config.file ?? entry?.file ?? DEFAULT_MODEL.file;
  const path = modelPath(file);
  const label = config.model ?? entry?.label ?? DEFAULT_MODEL.label;
  // Only trust a size we actually measured. A hand-configured file has none,
  // and inventing one would turn the truncation check into a false failure on
  // a perfectly good model.
  const expectedBytes = config.bytes ?? entry?.bytes ?? null;
  const url = config.url ?? entry?.url ?? null;

  /**
   * What this model is and what it is for, for the picker.
   *
   * `released` is the GGUF repository's publication date — the one that can be
   * verified — and `strengths` are the model card's own claims rather than
   * anything measured here. Both are labelled as such in the panel; a strength
   * tag that reads as a benchmark result would be a small lie.
   */
  const meta = entry
    ? {
      catalog: entry.id,
      // Who published the weights, taken from the repository path rather than
      // stated twice. The Chat picker names a model "local · liquidai · …".
      vendor: entry.repo?.split('/')[0]?.toLowerCase() ?? null,
      params: entry.params,
      quant: entry.quant,
      contextTokens: entry.contextTokens,
      released: entry.released,
      // Measured, and the panel labels it as such — separately from
      // `strengths`, which are the card's claims.
      tools: entry.tools,
      strengths: entry.strengths,
      repo: entry.repo,
      note: entry.note,
      ...(config.meta ?? {}),
    }
    : (config.meta ?? null);

  let loading = null; // Promise<{ llama, model, context, session, sequence }>
  let loaded = null;
  // The tail of the queue. Every turn awaits the previous one, so a second
  // request waits its turn instead of corrupting both replies.
  let queue = Promise.resolve();

  /** `idle | loading | ready | error`, so the panel can show a reload happening. */
  let state = 'idle';
  let lastError = null;

  /**
   * Which device to load on.
   *
   * GPU by default, and switchable because it has had to be: Vulkan threw
   * `ErrorDeviceLost` three times on the development machine under
   * grammar-constrained decoding, and CPU has never crashed. `false` is
   * node-llama-cpp's own way of saying "no GPU".
   */
  let device = config.device === 'cpu' ? 'cpu' : 'gpu';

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

    state = 'loading';
    lastError = null;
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

      // Evict whatever else is loaded first. Switching models in the picker
      // must not stack 1.5GB of weights nobody is talking to.
      if (resident && resident.name !== name) {
        log.info('local_model_evicted', { provider: resident.name, forName: name });
        await resident.dispose().catch(() => {});
        resident = null;
      }

      const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
      const started = Date.now();
      // `gpu: false` is node-llama-cpp's "CPU only"; 'auto' lets it choose.
      const llama = await getLlama(device === 'cpu' ? { gpu: false } : {});
      const model = await llama.loadModel({ modelPath: path });
      // An explicit window, so "used / limit" in the panel means something and
      // the KV cache is a size we chose. Left to the runtime it is derived from
      // free memory, which varies run to run.
      const contextSize = config.contextSize ?? entry?.contextSize ?? 4_096;
      const context = await model.createContext({ contextSize });
      const sequence = context.getSequence();
      const session = new LlamaChatSession({ contextSequence: sequence });

      log.info('local_model_loaded', {
        provider: name,
        model: label,
        device,
        gpu: llama.gpu || 'cpu',
        contextSize,
        ms: Date.now() - started,
      });
      loaded = { llama, model, context, session, sequence };
      resident = { name, dispose };
      state = 'ready';
      return loaded;
    })().catch((err) => {
      // Let the next attempt try again — the usual cause is a file that was
      // not there yet, and it may be there now.
      loading = null;
      state = 'error';
      lastError = err?.message ?? String(err);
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
  /**
   * Turn AIDA's tool definitions into node-llama-cpp functions.
   *
   * The shapes differ: a tool is `{ name, description, input_schema }` in
   * Anthropic's form, and a function is `{ description, params, handler }`
   * with `params` compiled to a GBNF grammar. `input_schema` maps onto `params`
   * unchanged, which is the whole reason this is a translation and not a
   * rewrite.
   *
   * The grammar is the interesting part: the sampler is *constrained* to emit
   * valid arguments, so a 230M model cannot produce a malformed call the way
   * the `aida_call` text protocol can.
   *
   * Execution goes back out through `executeTool`, so a local model's call
   * lands in exactly the same `runShellTool` — same approval card, same
   * `shellMode` ceiling — as an Anthropic one.
   */
  async function buildFunctions(tools, executeTool) {
    if (!tools?.length || typeof executeTool !== 'function') return undefined;
    const { defineChatSessionFunction } = await import('node-llama-cpp');

    // node-llama-cpp starts every handler the moment its call is parsed, so
    // commands are queued here and agent calls are not (`queueInTurn`).
    const run = queueInTurn(executeTool);

    const functions = {};
    for (const tool of tools) {
      functions[tool.name] = defineChatSessionFunction({
        description: tool.description,
        params: tool.input_schema,
        async handler(input) {
          const result = await run({ name: tool.name, input });
          // The model reads this. A denial has to come back as readable text
          // rather than a thrown error, or the turn ends instead of adapting.
          return typeof result?.content === 'string' ? result.content : String(result ?? '');
        },
      });
    }
    return functions;
  }

  /**
   * The parameters a turn would be sent with, resolved without sending one.
   *
   * **It must not load the model.** `stream` starts with `ensureLoaded`, and a
   * pane that opened a 700MB model onto the GPU because somebody looked at
   * Overview would be a preview with a side effect — the one thing a preview
   * cannot have. So this reads the same config and catalogue values the load
   * would, and touches nothing.
   *
   * `contextSize` is the window AIDA *opens*, not the number on the model card
   * ([D75](../../../SUMMARIZE.md#d75)) — the card's figure is on `meta`, and
   * they are far apart: Qwen3.5 says 262,144 against an allocated 32,768.
   */
  function describe({ maxTokens = null } = {}) {
    return {
      model: label,
      // The catalog's value before the generic default: a reasoning model that
      // runs out mid-thought answers with nothing at all.
      maxOutputTokens: maxTokens ?? config.maxTokens ?? entry?.maxTokens ?? 512,
      stream: true,
      effort: null,
      thinking: null,
      temperature: config.temperature ?? null,
      contextSize: config.contextSize ?? entry?.contextSize ?? 4_096,
    };
  }

  async function* stream({ messages, system, maxTokens, signal, tools, executeTool }) {
    const params = describe({ maxTokens });
    const { session, sequence, context } = await ensureLoaded();

    const release = queue;
    let done;
    queue = new Promise((resolve) => { done = resolve; });
    await release;

    /**
     * Where the sequence stood before this turn added anything to it.
     *
     * Read after the queue lock rather than before it, or a turn waiting
     * its go would measure from a position another turn then moved.
     *
     * The difference at the end is exactly what the turn cost. A hosted
     * vendor reports a prompt count and a completion count; this runtime
     * reports neither, and does not need to - the session is persistent, so
     * nothing already in the sequence is processed a second time and there
     * is no re-sent history to subtract back out.
     */
    const positionBefore = sequence?.nextTokenIndex ?? null;

    try {
      // Flattened, unconditionally: none of these weights can see, and
      // `setChatHistory` wants a string. A message carrying a picture keeps its
      // words and gains a note where the picture was — the panel will not let
      // you attach one to a local model, but switching *to* one afterwards
      // leaves images already in the transcript, and a `[object Object]` in
      // the history is worse than an honest gap.
      session.setChatHistory([
        ...(system ? [{ type: 'system', text: system }] : []),
        ...messages.slice(0, -1).map((m) => (m.role === 'user'
          ? { type: 'user', text: flatten(m.content) }
          : { type: 'model', response: [flatten(m.content)] })),
      ]);

      const chunks = [];
      let resolveChunk = null;
      let finished = false;
      let failure = null;

      const wake = () => {
        resolveChunk?.();
        resolveChunk = null;
      };

      // `onResponseChunk`, not `onTextChunk`, and that distinction is the
      // whole reason a reasoning model works here at all.
      //
      // node-llama-cpp splits a reply into segments, and `onTextChunk` is
      // given only the plain ones. Qwen3.5 thinks before it answers, so every
      // chunk it produced was a `thought` segment and the callback fired zero
      // times: the model streamed 302 chunks and AIDA reported an empty reply.
      // Measured, not guessed.
      //
      // Thoughts go out as `thinking` events, which the contract already
      // defines and the panel already renders in a collapsible block.
      const functions = await buildFunctions(tools, executeTool);

      const running = session
        .prompt(flatten(messages.at(-1).content), {
          // The catalog's value before the generic default: a reasoning model
          // that runs out mid-thought answers with nothing at all.
          maxTokens: params.maxOutputTokens,
          ...(params.temperature === null ? {} : { temperature: params.temperature }),
          ...(functions ? { functions } : {}),
          signal,
          onResponseChunk(chunk) {
            const text = chunk?.text;
            if (!text) return;
            chunks.push(
              chunk.type === 'segment' && chunk.segmentType === 'thought'
                ? thinkingEvent(text)
                : textEvent(text),
            );
            wake();
          },
        })
        .catch((err) => { failure = err; })
        .finally(() => { finished = true; wake(); });

      // Already-shaped events now, so the queue carries thinking and text
      // without having to remember which was which.
      for (;;) {
        if (chunks.length) {
          yield chunks.shift();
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

        // Drop the model so the next turn reloads it.
        //
        // Observed: a Vulkan device loss killed the GPU context, and every
        // later turn then failed instantly with "Eval has failed" — the
        // process stayed poisoned until the agent was restarted. Holding a
        // model that has already failed to evaluate buys nothing; reloading
        // costs a few seconds and usually works.
        log.warn('local_generation_failed', {
          provider: name,
          message: String(failure?.message ?? failure),
        });
        await dispose().catch(() => {});
        throw new ProviderError('local_generation_failed', String(failure?.message ?? failure));
      }
      // How much of the window this conversation has eaten. Local models have
      // a fraction of an API model's context, so this is the difference
      // between "it forgot" and "it ran out" — and the panel can only show it
      // because the runtime tracks it exactly.
      const positionAfter = sequence?.nextTokenIndex ?? null;
      yield doneEvent('end_turn', {
        contextUsed: positionAfter,
        contextSize: context?.contextSize ?? null,
        // What this turn *cost*, which is a different question from what it
        // occupies: occupancy is where the sequence now stands, and the cost
        // is how far it moved. The two are the same number only for the
        // first turn of a conversation.
        turnTokens: Number.isFinite(positionBefore) && Number.isFinite(positionAfter)
          ? Math.max(0, positionAfter - positionBefore)
          : null,
      });
    } finally {
      done();
    }
  }

  /**
   * How many tokens a text is, in this model's own vocabulary.
   *
   * Exact rather than estimated, because it is the tokenizer the turn
   * itself will use - not a second opinion about one.
   *
   * **It must not load the model**, for `describe`'s reason: a number on the
   * line above the composer is not worth 700MB onto a GPU, and a count with
   * a side effect is the one thing a count cannot have. A model that is not
   * resident answers `null`, which the panel already draws as a dash.
   */
  function count(text) {
    if (state !== 'ready' || !loaded?.model) return null;
    try {
      return loaded.model.tokenize(String(text ?? '')).length;
    } catch {
      // A tokenizer with no answer is a dash, never a zero: zero is a
      // measurement, and nobody took it.
      return null;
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
    if (resident?.name === name) resident = null;
    state = 'idle';
    if (!loaded) return;
    const { context, model } = loaded;
    loaded = null;
    loading = null;
    await context?.dispose?.().catch(() => {});
    await model?.dispose?.().catch(() => {});
  }

  /** Bring the weights into memory without sending anything through them. */
  async function load() {
    await ensureLoaded();
    return { state, device };
  }

  /**
   * Drop the model and load it again.
   *
   * No longer a button — the panel offers Load and Unload, which are the two
   * states someone actually wants to be in. It stays because switching device
   * needs exactly this: dispose, then come back on the other one.
   */
  async function reload() {
    await dispose();
    await ensureLoaded();
    return { state, device };
  }

  /**
   * Switch between GPU and CPU.
   *
   * Takes effect on the next load, so it reloads: a device change that only
   * applied after the next agent restart would look like it had not worked.
   */
  async function setDevice(next) {
    if (next !== 'gpu' && next !== 'cpu') {
      throw new ProviderError('invalid_device', 'device must be "gpu" or "cpu"');
    }
    if (next === device) return { device, state, changed: false };
    device = next;
    await dispose();
    return { device, state, changed: true };
  }

  return {
    name,
    type: 'local',
    model: label,
    meta,
    modelPath: path,
    modelFile: file,
    modelUrl: url,
    expectedBytes,
    /**
     * **On unless something says otherwise**, the same default API models
     * have had since D253.
     *
     * It was a flat `false` when the only evidence was "these models are
     * small", then per model and false for anything unproven. That kept a
     * model the catalog had never seen from ever being offered a tool — and a
     * model offered no tools can only describe a command in prose, which is
     * the worse failure of the two: a model handed tools it uses badly is
     * visible in the transcript, one never handed them just guesses. So the
     * default is on, and `tools: false` on a catalog entry or in the
     * provider's config is how one is switched off.
     */
    supportsTools: Boolean(config.tools ?? entry?.tools ?? true),
    get device() { return device; },
    get state() { return state; },
    get lastError() { return lastError; },
    contextSize: config.contextSize ?? entry?.contextSize ?? 4_096,
    describe,
    stream,
    count,
    test,
    load,
    dispose,
    reload,
    setDevice,
  };
}
