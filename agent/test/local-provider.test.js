import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../src/providers/index.js';
import { createLocalProvider } from '../src/providers/local.js';
import { modelPath, modelStatus, DEFAULT_MODEL, MODEL_CATALOG } from '../src/providers/model-store.js';

/**
 * The local provider, tested without loading a model.
 *
 * Everything here is the contract around llama.cpp rather than llama.cpp
 * itself: what happens before the weights exist, what the registry does with a
 * provider that is configured but not yet usable, and that the chat route can
 * still tell it must not hand this model any tools. Actually generating tokens
 * needs a 182MB file and a GPU probe, which belongs in a live check, not in a
 * suite that has to stay fast.
 */

/**
 * `async` and awaited, which is the whole point.
 *
 * The first version returned `fn(dir)` from a sync function, so `finally`
 * deleted the directory before the body had run — and the tests that assert a
 * *missing* model passed for the wrong reason. A helper that makes failures
 * look like passes is worse than no helper.
 */
async function withModelsDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-models-'));
  const previous = process.env.AIDA_MODELS_DIR;
  process.env.AIDA_MODELS_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.AIDA_MODELS_DIR;
    else process.env.AIDA_MODELS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a local provider is configured long before it is usable', async () => {
  // The registry records a provider that fails to *construct* as broken, and a
  // broken provider stays broken until the agent restarts. Since the model is
  // downloaded from the Chat tab, throwing here would mean "download, then
  // restart the agent" — so a missing file is a runtime state, not a
  // construction failure.
  await withModelsDir(async () => {
    const registry = createRegistry({ providers: { local: { type: 'local' } } });

    assert.equal(registry.size, 1, 'it constructs with no weights on disk');
    const listed = registry.list();
    assert.equal(listed[0].ok, true);
    assert.equal(listed[0].type, 'local');
    // The route needs these to report whether the weights are there.
    assert.equal(listed[0].modelFile, DEFAULT_MODEL.file);
    assert.equal(listed[0].expectedBytes, DEFAULT_MODEL.bytes);

    const provider = registry.resolve('local');
    const result = await provider.test();
    assert.equal(result.ok, false, 'but it reports itself unusable');
    assert.equal(result.code, 'model_missing');
  });
});

test('tool support is per model, and measured', async () => {
  // This asserted a blanket false, on the assumption that models this small
  // cannot call anything. Measured, they differ: given one function, LFM2.5
  // called it with the right argument and used the result; MiniCPM5 wrote its
  // call as prose no wrapper parses, despite its card leading with tool use.
  // So it comes from the catalog, and anything unproven stays false.
  await withModelsDir(async () => {
    const lfm = createLocalProvider({ name: 'lfm', config: { catalog: 'lfm2.5-230m' } });
    assert.equal(lfm.supportsTools, true);

    const minicpm = createLocalProvider({ name: 'mini', config: { catalog: 'minicpm5-1b' } });
    assert.equal(minicpm.supportsTools, false);

    // A hand-configured file is not in the catalog, so nothing is claimed for it.
    const unknown = createLocalProvider({ name: 'x', config: { file: 'mine.gguf' } });
    assert.equal(unknown.supportsTools, false);
  });
});

test('a half-downloaded model is refused rather than loaded', async () => {
  // The failure worth designing against: a truncated file is present, looks
  // ready, and fails deep inside the GGUF parser far from the cause.
  await withModelsDir(async (dir) => {
    writeFileSync(join(dir, DEFAULT_MODEL.file), 'not a real gguf');
    const provider = createLocalProvider({ name: 'local', config: {} });

    const result = await provider.test();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'model_incomplete');
    assert.match(result.detail, /download again/i);
  });
});

test('streaming without weights fails with the reason, not a crash', async () => {
  await withModelsDir(async () => {
    const provider = createLocalProvider({ name: 'local', config: {} });
    await assert.rejects(
      async () => {
        // eslint-disable-next-line no-unused-vars
        for await (const _ of provider.stream({ messages: [{ role: 'user', content: 'hi' }] })) {
          break;
        }
      },
      (err) => err.code === 'model_missing',
    );
  });
});

test('a model file is resolved inside models/, and cannot escape it', async () => {
  await withModelsDir(async (dir) => {
    assert.equal(modelPath('a.gguf'), join(dir, 'a.gguf'));
    // A relative path in config is a filename, not a way out of the directory.
    assert.equal(modelPath('../../secrets.gguf'), join(dir, 'secrets.gguf'));
    // An absolute path is honoured, so a model already on disk elsewhere does
    // not have to be copied.
    const elsewhere = join(dir, 'nested', 'b.gguf');
    assert.equal(modelPath(elsewhere), elsewhere);
  });
});

test('model status separates absent from incomplete', async () => {
  await withModelsDir(async (dir) => {
    assert.deepEqual(
      { ...(await modelStatus('missing.gguf', 100)), path: null },
      { path: null, present: false, bytes: 0, complete: false },
    );

    writeFileSync(join(dir, 'short.gguf'), 'xy');
    const short = await modelStatus('short.gguf', 100);
    assert.equal(short.present, true);
    assert.equal(short.complete, false, '2 bytes is present but not the expected 100');

    const exact = await modelStatus('short.gguf', 2);
    assert.equal(exact.complete, true);
  });
});

test('with no key and no config, Chat offers every catalogued model', async () => {
  // The alternative is a Chat tab that can only say "no provider configured",
  // which is a worse first run than one offering models it can fetch. All of
  // them are listed rather than one, because a choice hidden behind a config
  // edit is not a choice.
  const { loadConfig } = await import('../src/config.js');
  const previousKey = process.env.ANTHROPIC_API_KEY;
  const previousConfig = process.env.AIDA_CONFIG;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AIDA_CONFIG = join(tmpdir(), 'aida-no-such-config.json');
  try {
    const config = loadConfig();
    assert.deepEqual(Object.keys(config.providers), Object.keys(MODEL_CATALOG));
    for (const [id, entry] of Object.entries(config.providers)) {
      assert.deepEqual(entry, { type: 'local', catalog: id });
    }
    assert.equal(config.defaultProvider, 'lfm2.5-230m', 'the smallest leads');
  } finally {
    if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    if (previousConfig === undefined) delete process.env.AIDA_CONFIG;
    else process.env.AIDA_CONFIG = previousConfig;
  }
});

test('every catalogued model carries the metadata the picker shows', () => {
  // Each of these is a fact that was looked up rather than recalled, and each
  // is one an absent value would quietly turn into "undefined" on screen.
  for (const [id, model] of Object.entries(MODEL_CATALOG)) {
    assert.equal(model.id, id, `${id}: id matches its key`);
    assert.match(model.url, /^https:\/\/huggingface\.co\/.+\.gguf$/, `${id}: real download URL`);
    assert.ok(model.file.endsWith('.gguf'), `${id}: names a .gguf`);
    assert.ok(Number.isInteger(model.bytes) && model.bytes > 1_000_000, `${id}: measured size`);
    assert.ok(Number.isInteger(model.contextTokens) && model.contextTokens > 0, `${id}: context`);
    assert.match(model.released, /^\d{4}-\d{2}-\d{2}$/, `${id}: ISO release date`);
    assert.ok(Array.isArray(model.strengths) && model.strengths.length, `${id}: strength tags`);
    assert.ok(model.params && model.quant, `${id}: params and quant`);
  }
});

test('a catalogued provider reports its metadata to the panel', async () => {
  await withModelsDir(async () => {
    const registry = createRegistry({
      providers: { 'qwen3.5-0.8b': { type: 'local', catalog: 'qwen3.5-0.8b' } },
    });
    const [entry] = registry.list();
    assert.equal(entry.model, 'Qwen3.5-0.8B');
    assert.equal(entry.meta.contextTokens, 262_144);
    assert.equal(entry.meta.released, '2026-03-01');
    assert.deepEqual(entry.meta.strengths, ['thinks first', 'long context', 'multilingual']);
    assert.equal(entry.expectedBytes, 639_029_504);
  });
});

test('the NPU detector does not match the word "Input"', async () => {
  // It did. `\/NPU\/i` matches "I-npu-t", so every machine with a USB input
  // device reported an NPU — three of them, on the box this was written on.
  const { NPU_PATTERN } = await import('../src/providers/accelerators.js');

  for (const name of ['USB Input Device', 'HID-compliant mouse', 'Input Controller']) {
    assert.equal(NPU_PATTERN.test(name), false, `${name} is not an NPU`);
  }
  for (const name of ['Intel(R) AI Boost', 'Qualcomm Hexagon NPU', 'Apple Neural Engine', 'NPU Device']) {
    assert.equal(NPU_PATTERN.test(name), true, `${name} is an NPU`);
  }
});

test('an NPU is reported as present but never as usable', async () => {
  // llama.cpp's own type is `metal | cuda | vulkan | false` — there is no NPU
  // backend to select. Reporting one as usable would promise acceleration no
  // code path here can deliver.
  const { acceleratorsNow, accelerators } = await import('../src/providers/accelerators.js');
  const info = await accelerators();
  assert.equal(info.npu.usable, false);
  if (info.npu.present) assert.match(info.npu.why, /no NPU backend/i);
  assert.equal(acceleratorsNow(), info, 'the probe is cached, not repeated');
});

test('persisting one model\'s device does not delete the others', async () => {
  // It did. With no `providers` block, loadConfig invents one entry per
  // catalogued model; writing a single entry ended that, and the next start
  // offered only the model whose device had been changed. Switching LFM to CPU
  // made MiniCPM and Qwen vanish from the picker.
  const { persistProviderDevice, loadConfig } = await import('../src/config.js');
  const dir = mkdtempSync(join(tmpdir(), 'aida-cfg-'));
  const configFile = join(dir, 'config.json');
  const previousKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;

  try {
    writeFileSync(configFile, JSON.stringify({ shellMode: 'off' }), 'utf8');
    persistProviderDevice({ provider: 'lfm2.5-230m', device: 'cpu', configFile });

    const config = loadConfig({ home: dir, configFile });
    assert.deepEqual(
      Object.keys(config.providers).sort(),
      Object.keys(MODEL_CATALOG).sort(),
      'every catalogued model survives',
    );
    assert.equal(config.providers['lfm2.5-230m'].device, 'cpu', 'and the choice is kept');
    assert.equal(config.providers['minicpm5-1b'].device, undefined, 'others keep the default');
  } finally {
    if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('metadata is never invented for a provider that did not state it', async () => {
  // An API provider has no catalog. Filling in a context window or a release
  // date on its behalf would put a made-up number in the UI, which is worse
  // than an empty row.
  const registry = createRegistry({
    providers: { gw: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1' } },
  });
  assert.equal(registry.list()[0].meta, undefined);

  // …but config may state it, and then it is shown.
  const described = createRegistry({
    providers: {
      gw: {
        type: 'openai-compat',
        baseUrl: 'http://127.0.0.1:1/v1',
        meta: { contextTokens: 32_000, strengths: ['self-hosted'] },
      },
    },
  });
  assert.equal(described.list()[0].meta.contextTokens, 32_000);
});
