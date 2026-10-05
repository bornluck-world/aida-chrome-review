import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub } from '../src/subs/store.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { createClaudeSubProvider, CLAUDE_BILLING_HEADER } from '../src/providers/claude.js';
import { emailFingerprint } from '../src/subs/claude/auth.js';
import { startTestAgent } from './helpers.js';

/**
 * Overview against the wire, field by field (D270).
 *
 * Overview reads `describe()`; the request is built by `stream()`. For Codex
 * and Claude those were two resolutions, and they had drifted: Overview read
 * `gpt-6-astra · medium · 128,000 · 0.7` for a body carrying `gpt-6-luna`,
 * `max`, no cap and no temperature. Each case here records the body a turn
 * actually sends and holds `describe()`, asked the same question, to it.
 */

/**
 * A throwaway `.aida` and a throwaway user home. `readSub` also reads
 * `~/.codex/auth.json` and `~/.claude/.credentials.json` whatever home it is
 * given, so without the second half these tests would read — and on a failed
 * assertion print — the developer's live credential.
 */
function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-overview-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-overview-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  });
  return home;
}

/** The body of the first model call a turn makes. Nothing leaves the process. */
async function sentBody(provider, request) {
  const original = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent ??= { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ error: { message: 'recorded' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], ...request })) {
      if (sent || event.type === 'done' || event.type === 'error') break;
    }
  } finally {
    globalThis.fetch = original;
  }
  assert.ok(sent, 'the turn reached the model endpoint');
  return sent;
}

const LIMITS = {
  'gpt-6-astra': { contextTokens: 400_000, maxOutputTokens: 128_000 },
  'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 64_000 },
};

function codexSignedIn(t, record = {}) {
  const home = isolated(t);
  // A session token is a JWT; the dots are what tell it from an API key.
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-astra', 'gpt-6-luna'],
    limits: LIMITS,
    ...record,
  }, { home });
  return createCodexProvider({ config: { home } });
}

test('Codex: Overview names the model and rung the body carries, not the provider\'s', async (t) => {
  const codex = codexSignedIn(t);
  assert.equal(codex.model, 'gpt-6-astra', 'pointed at the first ticked model');

  const asked = { model: 'gpt-6-luna', effort: 'max' };
  const shown = codex.describe(asked);
  const { url, body } = await sentBody(codex, asked);

  assert.match(url, /backend-api\/codex\/responses$/);
  assert.equal(shown.model, 'gpt-6-luna', 'the model asked about, not gpt-6-astra');
  assert.equal(body.model, shown.model);
  assert.equal(shown.effort, 'max');
  assert.deepEqual(body.reasoning, { effort: 'max', summary: 'auto' });
  assert.equal(shown.thinking, 'summary auto');
});

test('Codex: no output cap and no temperature are claimed, because none are sent', async (t) => {
  const codex = codexSignedIn(t);
  const shown = codex.describe({ model: 'gpt-6-luna' });
  const { body } = await sentBody(codex, { model: 'gpt-6-luna' });

  assert.equal(shown.maxOutputTokens, null);
  assert.equal(shown.temperature, null);
  assert.equal(body.max_output_tokens, undefined, 'the subscription backend refuses one');
  assert.equal(body.temperature, undefined);

  // The ceiling is still known — it rides on `models`, which is where the
  // route's `outputCeilingFor` reads it first.
  assert.equal(codex.models.find((m) => m.id === 'gpt-6-luna').maxOutputTokens, 64_000);

  // A temperature a caller does name is forwarded on this path, and said.
  const warm = codex.describe({ model: 'gpt-6-luna', temperature: 0.3 });
  assert.equal(warm.temperature, 0.3);
  assert.equal((await sentBody(codex, { model: 'gpt-6-luna', temperature: 0.3 })).body.temperature, 0.3);
});

test('Codex: the none rung is no reasoning block, in Overview and on the wire', async (t) => {
  const codex = codexSignedIn(t);
  const shown = codex.describe({ model: 'gpt-6-luna', effort: 'none' });
  const { body } = await sentBody(codex, { model: 'gpt-6-luna', effort: 'none' });
  assert.equal(shown.effort, null);
  assert.equal(shown.thinking, null);
  assert.equal(body.reasoning, undefined);
});

test('Codex: with nothing ticked, Overview names the stand-in the body actually sends', async (t) => {
  // `currentModel` falls back to `gpt-5.6-turbo`, which the subscription
  // backend does not have; the body swaps it, and Overview has to say so.
  const codex = codexSignedIn(t, { models: [] });
  const shown = codex.describe();
  const { body } = await sentBody(codex, {});
  assert.notEqual(shown.model, 'gpt-5.6-turbo');
  assert.equal(body.model, shown.model);
});

test('Codex: on an API key the Chat Completions body is described, temperature and all', async (t) => {
  const codex = codexSignedIn(t, { accessToken: undefined, apiKey: 'sk-fixture' });
  const asked = { model: 'gpt-6-luna', effort: 'high', temperature: 0.3 };
  const shown = codex.describe(asked);
  const { url, body } = await sentBody(codex, asked);

  assert.match(url, /api\.openai\.com\/v1\/chat\/completions$/);
  assert.equal(body.model, shown.model);
  assert.equal(body.reasoning_effort, shown.effort);
  assert.equal(shown.thinking, null, 'no summary is asked for on this branch');
  assert.equal(body.temperature, undefined, 'this branch never forwards one');
  assert.equal(shown.temperature, null);
});

function claudeSignedIn(t, record = {}) {
  const home = isolated(t);
  saveSub('claude', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    expiresAt: Date.now() + 3_600_000,
    email: 'fixture@example.test',
    // Fresh, so `accessToken` does not fire a profile fetch.
    emailFrom: emailFingerprint('r-fixture'),
    models: ['claude-opus-5', 'claude-sonnet-4-6'],
    limits: {
      'claude-opus-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000 },
      'claude-sonnet-4-6': { contextTokens: 200_000, maxOutputTokens: 64_000 },
    },
    ...record,
  }, { home });
  return createClaudeSubProvider({ config: { home } });
}

/** Every field Overview reports that has a place in the body. */
function assertSameRequest(shown, body, label) {
  assert.equal(body.model, shown.model, `${label}: model`);
  assert.equal(body.max_tokens, shown.maxOutputTokens, `${label}: output cap`);
  assert.deepEqual(body.thinking, shown.thinkingFields.thinking, `${label}: thinking`);
  assert.equal(body.output_config?.effort ?? null, shown.effort, `${label}: effort`);
  assert.equal(body.temperature ?? null, shown.temperature, `${label}: temperature`);
}

test('Claude: what Overview reports is what the body carries, rung by rung', async (t) => {
  const claude = claudeSignedIn(t);
  const cases = [
    ['adaptive at max', { effort: 'max' }],
    // `none` on an adaptive model still sends `low`: it cannot be told not to
    // reason. Overview said "adaptive · summarized" and no effort here.
    ['adaptive at none', { effort: 'none' }],
    // A budget model whose cap is below its budget: the body lifts it.
    ['budget lifted', { model: 'claude-sonnet-4-6', effort: 'high', maxTokens: 1_000 }],
    // The named model's own ceiling, not the current model's 128,000.
    ['named ceiling', { model: 'claude-sonnet-4-6', effort: 'none' }],
    ['temperature named', { model: 'claude-sonnet-4-6', effort: 'none', temperature: 0.3 }],
    ['temperature beside thinking', { effort: 'high', temperature: 0.3 }],
  ];
  for (const [label, asked] of cases) {
    const shown = claude.describe(asked);
    const { body } = await sentBody(claude, asked);
    assertSameRequest(shown, body, label);
  }

  const none = claude.describe({ effort: 'none' });
  assert.equal(none.effort, 'low');
  assert.equal(none.thinking, 'adaptive · quiet');

  const lifted = claude.describe({ model: 'claude-sonnet-4-6', effort: 'high', maxTokens: 1_000 });
  assert.equal(lifted.thinkingBudget, 4_096);
  assert.equal(lifted.maxOutputTokens, 4_096 + 2_048);
  assert.equal(lifted.thinking, 'budget 4096 · summarized');

  assert.equal(claude.describe({ model: 'claude-sonnet-4-6', effort: 'none' }).maxOutputTokens, 64_000);
  assert.equal(claude.describe({ model: 'claude-sonnet-4-6', effort: 'none' }).temperature, null, 'none passed, none sent');
  assert.equal(claude.describe({ effort: 'high', temperature: 0.3 }).temperature, null, 'never beside thinking');
});

test('Claude: the system text Overview shows is the one sent, billing line included', async (t) => {
  const claude = claudeSignedIn(t);
  const system = 'You are AIDA.';
  const { body } = await sentBody(claude, { system });
  // Two blocks: the billing line, then the text. The backend drops a block
  // that carries the billing line, so text folded into it was never read —
  // measured live, a 33,600-character prompt counted as 16 tokens.
  assert.deepEqual(body.system, [
    { type: 'text', text: CLAUDE_BILLING_HEADER },
    { type: 'text', text: system },
  ]);
  // Overview shows those blocks as text, in order.
  assert.equal(claude.wireSystem(system), body.system.map((b) => b.text).join('\n'));
  // A turn with no system text of its own still carries the line, alone.
  assert.equal(claude.wireSystem(''), CLAUDE_BILLING_HEADER);
});

test('Claude: an API key carries no billing line, and Overview adds none', async (t) => {
  const claude = claudeSignedIn(t, { accessToken: 'sk-ant-api03-fixture' });
  const system = 'You are AIDA.';
  const { body } = await sentBody(claude, { system });
  assert.equal(body.system, system);
  assert.equal(claude.wireSystem(system), system);
});

test('the preview describes the conversation\'s rung and shows the system text as sent', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  const provider = {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    supportsTools: true,
    describe: (args) => {
      asked = args ?? null;
      return { model: args?.model ?? 'stub-1', maxOutputTokens: null, stream: true, effort: args?.effort ?? null, thinking: null };
    },
    wireSystem: (system) => `BILLING\n${system}`,
    async *stream() {},
  };
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: () => provider,
    list: () => [{ name: 'stub', type: 'stub', model: 'stub-1', ok: true, isDefault: true }],
  };
  const preview = async (body) => {
    const res = await agent.fetch('/chat/preview', {
      method: 'POST',
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stub', ...body }),
    });
    return { status: res.status, body: await res.json() };
  };

  // Named: what the panel sends, its applied rung.
  const named = await preview({ effort: 'max', system: 'Be brief.' });
  assert.equal(named.body.parameters.effort, 'max');
  assert.equal(asked.effort, 'max');
  assert.equal(named.body.effort, 'max');
  assert.ok(named.body.system.startsWith('BILLING\n'), 'as it goes out, not as it was composed');
  assert.equal(named.body.ownSystem, 'Be brief.', 'and the caller\'s own part is still told apart');

  // Unnamed: the conversation's own rung, when it is on this provider.
  const session = agent.ctx.sessions.create();
  agent.ctx.sessions.update(session.id, { provider: 'stub', model: 'stub-1', effort: 'high' });
  assert.equal((await preview({ sessionId: session.id })).body.parameters.effort, 'high');

  // On another provider its rung is not this provider's to borrow.
  const elsewhere = agent.ctx.sessions.create();
  agent.ctx.sessions.update(elsewhere.id, { provider: 'other', model: 'x', effort: 'high' });
  await preview({ sessionId: elsewhere.id });
  assert.equal(asked?.effort, undefined, 'unset stays unset — the fallback the turn takes');

  assert.equal((await preview({ effort: 3 })).status, 400);
});
