import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../src/providers/index.js';
import { createLocalProvider } from '../src/providers/local.js';
import { modelPath, modelStatus, DEFAULT_MODEL } from '../src/providers/model-store.js';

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

test('the local model is never offered tools', async () => {
  // A 230M model handed tool definitions describes commands in prose instead
  // of calling them. `toolsFor` in routes/chat.js reads this flag, so getting
  // it wrong means the model is invited to run PowerShell it cannot request.
  await withModelsDir(async () => {
    const provider = createLocalProvider({ name: 'local', config: {} });
    assert.equal(provider.supportsTools, false);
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

test('with no key and no config, Chat still has a provider to offer', async () => {
  // The alternative is a Chat tab that can only say "no provider configured",
  // which is a worse first run than one offering a model it can fetch.
  const { loadConfig } = await import('../src/config.js');
  const previousKey = process.env.ANTHROPIC_API_KEY;
  const previousConfig = process.env.AIDA_CONFIG;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AIDA_CONFIG = join(tmpdir(), 'aida-no-such-config.json');
  try {
    const config = loadConfig();
    assert.deepEqual(config.providers, { local: { type: 'local' } });
    assert.equal(config.defaultProvider, 'local');
  } finally {
    if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    if (previousConfig === undefined) delete process.env.AIDA_CONFIG;
    else process.env.AIDA_CONFIG = previousConfig;
  }
});
