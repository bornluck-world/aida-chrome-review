import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../src/providers/index.js';
import { keyEnvVar } from '../src/providers/base.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { startTestAgent } from './helpers.js';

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

test('key env var naming is stable and per-provider', () => {
  assert.equal(keyEnvVar('anthropic', 'anthropic'), 'ANTHROPIC_API_KEY');
  assert.equal(keyEnvVar('work-gateway', 'openai-compat'), 'AIDA_PROVIDER_WORK_GATEWAY_KEY');
});

test('a broken provider is reported, not thrown — one bad entry cannot stop startup', () => {
  const registry = createRegistry({
    providers: {
      broken: { type: 'openai-compat' }, // no baseUrl
      alsoBroken: { type: 'nonsense' },
    },
  });

  assert.equal(registry.size, 0);
  const listed = registry.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.find((p) => p.name === 'broken').error, 'missing_base_url');
  assert.equal(listed.find((p) => p.name === 'alsoBroken').error, 'unknown_type');
});

test('registry falls back to the first working provider when the default is broken', () => {
  process.env.AIDA_PROVIDER_GOOD_KEY = 'k';
  const registry = createRegistry({
    defaultProvider: 'missing',
    providers: { good: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1' } },
  });
  assert.equal(registry.default.name, 'good');
  delete process.env.AIDA_PROVIDER_GOOD_KEY;
});

test('GET /providers never returns key material', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  process.env.AIDA_PROVIDER_SECRETY_KEY = 'super-secret-value';
  agent.ctx.providers = createRegistry({
    providers: { secrety: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1', model: 'm' } },
  });

  const res = await agent.fetch('/providers', {
    headers: { authorization: `Bearer ${agent.token}` },
  });
  const text = await res.text();

  assert.equal(res.status, 200);
  assert.ok(text.includes('secrety'), 'the provider name should be listed');
  assert.ok(!text.includes('super-secret-value'), 'the key must never be serialized to a client');
  delete process.env.AIDA_PROVIDER_SECRETY_KEY;
});

test('openai-compat parses SSE frames split across chunk boundaries', async () => {
  // A frame arriving in pieces is the normal case on a real socket, and
  // splitting mid-frame is the classic way to silently lose tokens.
  const frames = [
    'data: {"choices":[{"delta":{"content":"Hel',
    'lo"}}]}\n\ndata: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ];

  const server = await import('node:http').then(({ createServer }) =>
    new Promise((resolve) => {
      const s = createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        (async () => {
          for (const f of frames) {
            res.write(f);
            await new Promise((r) => setTimeout(r, 5));
          }
          res.end();
        })();
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    }),
  );

  const { port } = server.address();
  const provider = createOpenAICompatProvider({
    name: 'local',
    config: { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm' },
    apiKey: 'k',
  });

  const out = [];
  for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }] })) {
    out.push(event);
  }
  server.close();

  assert.equal(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello there');
  assert.equal(out.at(-1).type, 'done');
  assert.equal(out.at(-1).stopReason, 'stop');
});

test('a subscription entry with no type still builds, because its name is its type', async () => {
  // Measured on the committed config: `antigravity`, `codex` and `claude` carry
  // only `{ "model": ... }` — which is what the panel's model picker and every
  // hand edit have written — and keyed on `type` alone all three read
  // `unknown_type`. The agent reads config once at startup, so nothing said
  // anything until a restart, at which point every subscription would have
  // disappeared at once with the panel simply not offering them.
  const { createRegistry } = await import('../src/providers/index.js');

  const registry = createRegistry({
    providers: {
      antigravity: { model: 'gemini-3.8-flash-high' },
      codex: { model: 'gpt-6-astra' },
      claude: { model: 'claude-opus-5' },
    },
  });
  const byName = Object.fromEntries(registry.list().map((p) => [p.name, p]));

  assert.equal(byName.antigravity.ok, true);
  assert.equal(byName.antigravity.type, 'antigravity');
  assert.equal(byName.codex.type, 'codex');
  assert.equal(byName.claude.type, 'claude');
});

test('a name that is not a built subscription still has to declare its type', async () => {
  // The inference is for the three ids the registry defines, not for any name
  // that happens to match a factory. A provider called `openrouter` is a label
  // its owner chose and says nothing about which wire it speaks.
  const { createRegistry } = await import('../src/providers/index.js');

  const registry = createRegistry({ providers: { openrouter: { model: 'openai/gpt-5.6-luna' } } });
  const [entry] = registry.list();
  assert.equal(entry.ok, false);
  assert.equal(entry.error, 'unknown_type');
});
