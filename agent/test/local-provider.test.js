import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../src/providers/index.js';
import { createLocalProvider } from '../src/providers/local.js';
import { modelPath, modelStatus, DEFAULT_MODEL, MODEL_CATALOG } from '../src/providers/model-store.js';
import { API_CATALOG } from '../src/providers/api-catalog.js';

/*
 * A throwaway AIDA home for this file. `createRegistry` and the key lookups it
 * makes fall back to `aidaHome()`, which is the checkout's own `.aida`: these
 * tests used to read the real keys and subscription records there, and failed
 * once a second account was signed in (D349). Each test file is its own
 * process, so this stops at the file.
 */
const REGISTRY_HOME = mkdtempSync(join(tmpdir(), 'aida-registry-'));
const previousAidaHome = process.env.AIDA_HOME;
process.env.AIDA_HOME = REGISTRY_HOME;
after(() => {
  if (previousAidaHome === undefined) delete process.env.AIDA_HOME;
  else process.env.AIDA_HOME = previousAidaHome;
  rmSync(REGISTRY_HOME, { recursive: true, force: true });
});

/** Everything the zero-config path invents: local weights, then hosted presets. */
const INVENTED = [...Object.keys(MODEL_CATALOG), ...Object.keys(API_CATALOG)];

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

test('every local model is offered tools unless something switches them off', async () => {
  // First a blanket false, then per model with false for anything unproven.
  // Now on by default (D263), the rule API models have had since D253: a model
  // never offered tools can only describe a command in prose.
  await withModelsDir(async () => {
    const lfm = createLocalProvider({ name: 'lfm', config: { catalog: 'lfm2.5-230m' } });
    assert.equal(lfm.supportsTools, true);

    const qwen = createLocalProvider({ name: 'qwen', config: { catalog: 'qwen3.5-0.8b' } });
    assert.equal(qwen.supportsTools, true);

    // On by decision, against a measurement that still stands: its calls
    // arrive as text and do not run. The catalog says so where it is picked.
    const minicpm = createLocalProvider({ name: 'mini', config: { catalog: 'minicpm5-1b' } });
    assert.equal(minicpm.supportsTools, true);

    // A hand-configured file the catalog has never seen now gets the default.
    const unknown = createLocalProvider({ name: 'x', config: { file: 'mine.gguf' } });
    assert.equal(unknown.supportsTools, true);

    // And the way off still works, from the provider's own config, winning over
    // the catalog in both directions.
    const off = createLocalProvider({ name: 'off', config: { catalog: 'lfm2.5-230m', tools: false } });
    assert.equal(off.supportsTools, false);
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
  // A home of its own as well: `loadConfig` adds the endpoints stored in the
  // home (D251), so the default one made this test fail on any machine where
  // somebody had added an endpoint.
  const home = mkdtempSync(join(tmpdir(), 'aida-zero-config-'));
  try {
    const config = loadConfig({ home });
    assert.deepEqual(Object.keys(config.providers), INVENTED);
    for (const [id, entry] of Object.entries(config.providers)) {
      // A hosted preset is listed the same way, by name only. It reports
      // itself unusable until its key is in the environment, which is the
      // state that tells the user what to do rather than hiding the option.
      const type = MODEL_CATALOG[id] ? 'local' : API_CATALOG[id].type;
      assert.deepEqual(entry, { type, catalog: id });
    }
    assert.equal(config.defaultProvider, 'lfm2.5-230m', 'the smallest leads');
  } finally {
    if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    if (previousConfig === undefined) delete process.env.AIDA_CONFIG;
    else process.env.AIDA_CONFIG = previousConfig;
    rmSync(home, { recursive: true, force: true });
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

// Its own timeout: this one probes real hardware — node-llama-cpp loads a
// native module and asks the GPU what it is — and under a full parallel suite
// that has crossed the 15s default often enough to fail a run that was fine.
// A flaky red is worse than a slow green, because it teaches you to re-run
// instead of to read.
test('an NPU is reported as present but never as usable', { timeout: 60_000 }, async () => {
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
      [...INVENTED].sort(),
      'every catalogued model and hosted preset survives',
    );
    assert.equal(config.providers['lfm2.5-230m'].device, 'cpu', 'and the choice is kept');
    assert.equal(config.providers['minicpm5-1b'].device, undefined, 'others keep the default');
  } finally {
    if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hosted preset needs only its name in config', () => {
  // OpenRouter and Agnes both speak the OpenAI /chat/completions dialect, so
  // neither gets an adapter — the preset supplies the base URL and a default
  // model, and the config entry is one line naming it.
  const key = 'AIDA_PROVIDER_OPENROUTER_KEY';
  const previous = process.env[key];
  process.env[key] = 'test-key';
  try {
    const registry = createRegistry({
      providers: { openrouter: { type: 'openai-compat', catalog: 'openrouter' } },
    });
    const listed = registry.list().find((p) => p.name === 'openrouter');
    assert.equal(listed.ok, true, 'constructed from the preset alone');
    assert.equal(listed.model, API_CATALOG.openrouter.model);
    assert.equal(listed.meta, undefined, 'and claims no context window it cannot measure');
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

test('a key can live in .aida/keys instead of the environment', async () => {
  const { saveProviderKey, providerKey } = await import('../src/providers/keys.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-keys-'));
  const envName = 'AIDA_PROVIDER_AGNES_KEY';
  const previous = process.env[envName];
  delete process.env[envName];
  try {
    saveProviderKey('agnes', 'sk-from-file', { home });
    assert.equal(providerKey('agnes', 'openai-compat', { home }), 'sk-from-file');
  } finally {
    if (previous !== undefined) process.env[envName] = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('the environment beats a key file', async () => {
  // The more deliberate of the two wins: exporting a variable for one run
  // means it for that run, and a file written months ago should not override.
  const { saveProviderKey, providerKey } = await import('../src/providers/keys.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-keys-'));
  const envName = 'AIDA_PROVIDER_AGNES_KEY';
  const previous = process.env[envName];
  process.env[envName] = 'sk-from-env';
  try {
    saveProviderKey('agnes', 'sk-from-file', { home });
    assert.equal(providerKey('agnes', 'openai-compat', { home }), 'sk-from-env');
  } finally {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('a key file keeps its own directory, away from the bearer token', async () => {
  // `.aida/` holds `token`, `paired.json` and `audit.log`. A provider named
  // `token` writing straight into `.aida/` would overwrite the bearer token
  // and lock the extension out of its own agent.
  const { keyFile } = await import('../src/providers/keys.js');
  const home = join(tmpdir(), 'aida-home');
  assert.equal(keyFile('token', home), join(home, 'keys', 'token'));
  assert.notEqual(keyFile('token', home), join(home, 'token'));
});

test('a trailing newline in a key file is not part of the key', async () => {
  // Every editor adds one. A key that fails authentication because of an
  // invisible character is a bad afternoon.
  const { providerKey } = await import('../src/providers/keys.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-keys-'));
  const envName = 'AIDA_PROVIDER_AGNES_KEY';
  const previous = process.env[envName];
  delete process.env[envName];
  try {
    mkdirSync(join(home, 'keys'), { recursive: true });
    writeFileSync(join(home, 'keys', 'agnes'), 'sk-padded\n\n', 'utf8');
    assert.equal(providerKey('agnes', 'openai-compat', { home }), 'sk-padded');
  } finally {
    if (previous !== undefined) process.env[envName] = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('a config with providers but no default still falls back to the local model', async () => {
  // It fell through to "whichever the registry built first" — an order
  // dependency — and reported `undefined` to the panel, which then had no
  // fallback of its own to reach for.
  const { loadConfig } = await import('../src/config.js');
  const dir = mkdtempSync(join(tmpdir(), 'aida-cfg-'));
  const configFile = join(dir, 'config.json');
  try {
    writeFileSync(
      configFile,
      JSON.stringify({
        providers: {
          openrouter: { type: 'openai-compat', catalog: 'openrouter' },
          'lfm2.5-230m': { type: 'local', catalog: 'lfm2.5-230m' },
        },
      }),
      'utf8',
    );
    const config = loadConfig({ home: dir, configFile });
    assert.equal(config.defaultProvider, 'lfm2.5-230m');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each model opens its own window, measured against its own cache cost', () => {
  // All three sat at 4,096 — one number for three models whose KV caches
  // differ by a factor of two per token. A skill's instructions then took
  // 1,228 of LFM's 4,096 before the user had typed anything.
  const sizes = Object.fromEntries(
    Object.entries(MODEL_CATALOG).map(([id, m]) => [id, m.contextSize]),
  );
  assert.deepEqual(sizes, {
    'lfm2.5-230m': 32_768,
    'minicpm5-1b': 16_384,
    'qwen3.5-0.8b': 32_768,
  });

  for (const [id, model] of Object.entries(MODEL_CATALOG)) {
    assert.ok(
      model.contextSize <= model.contextTokens,
      `${id} must not open a window wider than the weights were trained for`,
    );
  }
});

test('the fallbacks are the small local model and DeepSeek V4.1 Flash 1214 (D641)', async () => {
  // Two defaults, stated once each. Chat falls back to the local model because
  // it costs nothing and needs no key; the hosted fallback is OpenRouter's
  // DeepSeek V4.1 Flash 1214 (D641), which took over from 1017 (D608).
  const { DEFAULT_MODEL_ID } = await import('../src/providers/model-store.js');
  const { DEFAULT_API_ID, DEFAULT_API_MODEL } = await import('../src/providers/api-catalog.js');
  assert.equal(DEFAULT_MODEL_ID, 'lfm2.5-230m');
  assert.equal(DEFAULT_API_ID, 'openrouter');
  assert.equal(DEFAULT_API_MODEL, 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(API_CATALOG[DEFAULT_API_ID].model, DEFAULT_API_MODEL, 'the preset uses it too');
  assert.equal(API_CATALOG.agnes.model, 'agnes-2.5-flash');
});

test('switching model takes effect without a restart', () => {
  // The provider held its model in a closure taken at startup, so the panel
  // could only ever say "restart to use it". Nothing is resident for a hosted
  // endpoint — the same URL serves every model it offers — so the switch is
  // one field on the next request rather than a rebuild.
  const key = 'AIDA_PROVIDER_OPENROUTER_KEY';
  const previous = process.env[key];
  process.env[key] = 'test-key';
  try {
    const registry = createRegistry({
      providers: { openrouter: { type: 'openai-compat', catalog: 'openrouter' } },
    });
    const provider = registry.resolve('openrouter');
    assert.equal(provider.model, 'deepseek/deepseek-v4.1-flash-1214');

    const result = provider.setModel('amazon/ergo-1.0');
    assert.deepEqual(result, { name: 'openrouter', model: 'amazon/ergo-1.0', changed: true });
    assert.equal(provider.model, 'amazon/ergo-1.0', 'the live object reports the new model');
    assert.equal(
      registry.list().find((p) => p.name === 'openrouter').model,
      'amazon/ergo-1.0',
      'and so does /providers — a snapshot property would have frozen the old one',
    );

    assert.throws(() => provider.setModel('anthropic/claude-opus-5'), /does not offer/);
    assert.equal(provider.model, 'amazon/ergo-1.0', 'a refused switch changes nothing');
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

test('a provider with no shortlist accepts any model name', () => {
  // A self-hosted gateway publishes no list, and what it serves is the
  // caller's business rather than this adapter's.
  const registry = createRegistry({
    providers: { localgw: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1234/v1' } },
  });
  const provider = registry.resolve('localgw');
  assert.equal(provider.setModel('whatever-i-am-serving').model, 'whatever-i-am-serving');
});

test('only a model the provider offers can be chosen', () => {
  // The shortlist is the contract. A free-text model name arriving from the
  // panel would be a request the panel had no business making.
  const offered = API_CATALOG.openrouter.models.map((m) => m.id);
  assert.deepEqual(offered, [
    'deepseek/deepseek-v4.1-flash-1214',
    'deepseek/deepseek-v4.1-flash-1017',
    'deepseek/deepseek-v4-pro-0813',
    'amazon/ergo-1.0',
    'amazon/ergo-1.0:tee',
    'qwen/qwen4-35b-a3b',
    'qwen/qwen4-35b-a3b:tee',
    'qwen/qwen4-max',
  ]);
  assert.ok(offered.includes(API_CATALOG.openrouter.model), 'the default is one of them');
});

test('a hosted preset with no key says which variable to set', () => {
  // Rather than constructing happily and failing with a 401 on the first
  // message. The reason reaches the panel, where it is the whole instruction.
  const key = 'AIDA_PROVIDER_AGNES_KEY';
  const previous = process.env[key];
  const previousHome = process.env.AIDA_HOME;
  delete process.env[key];
  // An empty state directory too, or a key file on this machine satisfies the
  // provider and there is no missing key left to report — which is precisely
  // what happened the first time this ran after `.aida/keys/agnes` existed.
  process.env.AIDA_HOME = mkdtempSync(join(tmpdir(), 'aida-empty-'));
  try {
    const registry = createRegistry({
      providers: { agnes: { type: 'openai-compat', catalog: 'agnes' } },
    });
    const listed = registry.list().find((p) => p.name === 'agnes');
    assert.equal(listed.ok, false);
    assert.equal(listed.error, 'missing_api_key');
    assert.match(listed.detail, /AIDA_PROVIDER_AGNES_KEY/);
  } finally {
    rmSync(process.env.AIDA_HOME, { recursive: true, force: true });
    if (previous !== undefined) process.env[key] = previous;
    if (previousHome === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previousHome;
  }
});

test('a keyless self-hosted endpoint is still allowed', () => {
  // The adapter exists for gateways on the loopback interface that have no
  // key at all. Only a *known* hosted endpoint demands one.
  const registry = createRegistry({
    providers: { localgw: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1234/v1' } },
  });
  assert.equal(registry.list().find((p) => p.name === 'localgw').ok, true);
});

test('an explicit setting beats the preset it came from', () => {
  const key = 'AIDA_PROVIDER_OPENROUTER_KEY';
  const previous = process.env[key];
  process.env[key] = 'test-key';
  try {
    const registry = createRegistry({
      providers: {
        openrouter: { type: 'openai-compat', catalog: 'openrouter', model: 'anthropic/claude-opus-5' },
      },
    });
    assert.equal(registry.list().find((p) => p.name === 'openrouter').model, 'anthropic/claude-opus-5');
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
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

test('weights are not deleted out from under a loaded model', async (t) => {
  // The button is disabled while a model is resident, but a disabled button is
  // a suggestion. Unlinking a file llama.cpp has mapped is not something to
  // leave to the panel being correct.
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  agent.ctx.providers = {
    size: 1,
    default: null,
    resolve: () => ({ name: 'lfm', type: 'local', modelFile: 'x.gguf', state: 'ready' }),
    list: () => [],
    all: () => [],
  };

  const res = await agent.fetch('/providers/lfm/weights', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${agent.token}` },
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'model_loaded');
});

test('deleting weights removes the part file too', async () => {
  // A leftover `.part` is the worst of both outcomes: the disk space is gone
  // and the panel reports the model as not downloaded.
  const { deleteModel, modelPath } = await import('../src/providers/model-store.js');
  const dir = mkdtempSync(join(tmpdir(), 'aida-models-'));
  const previous = process.env.AIDA_MODELS_DIR;
  process.env.AIDA_MODELS_DIR = dir;
  try {
    const target = modelPath('ghost.gguf');
    writeFileSync(target, 'x'.repeat(100), 'utf8');
    writeFileSync(`${target}.part`, 'y'.repeat(50), 'utf8');

    const { freed } = await deleteModel('ghost.gguf');
    assert.equal(freed, 150, 'both files counted');
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(`${target}.part`), false);

    // Deleting again is not an error — absent is the desired state either way.
    assert.deepEqual((await deleteModel('ghost.gguf')).freed, 0);
  } finally {
    if (previous === undefined) delete process.env.AIDA_MODELS_DIR;
    else process.env.AIDA_MODELS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a key saved through the route makes a broken provider work, with no restart', async (t) => {
  // The failure this prevents: Save appears to succeed and the provider stays
  // `missing_api_key`, because the failure was recorded at construction.
  const { startTestAgent } = await import('./helpers.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-keyhome-'));
  const previousHome = process.env.AIDA_HOME;
  const envName = 'AIDA_PROVIDER_AGNES_KEY';
  const previousKey = process.env[envName];
  delete process.env[envName];
  process.env.AIDA_HOME = home;

  const agent = await startTestAgent({
    providers: { agnes: { type: 'openai-compat', catalog: 'agnes' } },
  });
  t.after(() => {
    agent.close();
    if (previousKey !== undefined) process.env[envName] = previousKey;
    if (previousHome === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  const listed = () => agent.ctx.providers.list().find((p) => p.name === 'agnes');
  assert.equal(listed().ok, false, 'broken to begin with — no key anywhere');
  assert.deepEqual(listed().key, { present: false, source: null });

  const put = await agent.fetch('/providers/agnes/key', {
    method: 'PUT',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'sk-test-value' }),
  });
  assert.equal(put.status, 200);
  assert.deepEqual(await put.json(), { name: 'agnes', usable: true, present: true, source: 'file' });
  assert.equal(listed().ok, true, 'usable immediately, without restarting the agent');

  // And the value never comes back out.
  const body = JSON.stringify(agent.ctx.providers.list());
  assert.ok(!body.includes('sk-test-value'), '/providers must never carry key material');

  const del = await agent.fetch('/providers/agnes/key', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${agent.token}` },
  });
  assert.equal((await del.json()).removed, true);
  assert.equal(listed().ok, false, 'and removing it puts the provider back');
});

test('a key written straight into the file needs no restart either', async (t) => {
  // The dialog's path already worked. This is the other one, and it is the one
  // the empty key files invite: the slot exists, so the obvious move is to
  // open it in an editor and paste — which no route hears about.
  const { startTestAgent } = await import('./helpers.js');
  const { keyFile } = await import('../src/providers/keys.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-keyfile-'));
  const previousHome = process.env.AIDA_HOME;
  const envName = 'AIDA_PROVIDER_AGNES_KEY';
  const previousKey = process.env[envName];
  delete process.env[envName];
  process.env.AIDA_HOME = home;

  const agent = await startTestAgent({
    providers: { agnes: { type: 'openai-compat', catalog: 'agnes' } },
  });
  t.after(() => {
    agent.close();
    if (previousKey !== undefined) process.env[envName] = previousKey;
    if (previousHome === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  const slot = keyFile('agnes', home);
  assert.equal(existsSync(slot), true, 'an empty slot is created at startup');
  assert.equal(readFileSync(slot, 'utf8'), '', 'empty, because an empty file is not a key');

  const listed = () => agent.ctx.providers.list().find((p) => p.name === 'agnes');
  assert.equal(listed().ok, false, 'and the provider is still broken for want of one');

  writeFileSync(slot, 'sk-pasted-by-hand\n', 'utf8');
  assert.equal(listed().ok, true, 'picked up on the next listing, no restart');
  assert.deepEqual(listed().key, { present: true, source: 'file' });
});

test('reloading one provider does not rebuild the others', async () => {
  // Rebuilding every provider would construct a fresh local adapter while the
  // old one still holds a llama context — the memory stays allocated and
  // nothing references it.
  const { createRegistry } = await import('../src/providers/index.js');
  await withModelsDir(async () => {
    const registry = createRegistry({
      providers: {
        lfm: { type: 'local', catalog: 'lfm2.5-230m' },
        other: { type: 'local', catalog: 'minicpm5-1b' },
      },
    });
    const before = registry.resolve('other');
    registry.reload('lfm');
    assert.equal(registry.resolve('other'), before, 'the untouched provider is the same object');
    assert.notEqual(registry.resolve('lfm'), undefined, 'and the named one was rebuilt');
  });
});
