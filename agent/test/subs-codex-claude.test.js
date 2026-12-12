
function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: () => provider,
    all: () => [provider],
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { createSubs } from '../src/subs/index.js';
import { readSub, subStatus, subSelection } from '../src/subs/store.js';
import { fetchModels as fetchCodexModels } from '../src/subs/codex/api.js';
import { fetchModels as fetchClaudeModels } from '../src/subs/claude/api.js';
import { startTestAgent } from './helpers.js';

/**
 * A home of its own for the *machine*, not only for the AIDA store.
 *
 * `readSub` syncs every claude record against `~/.claude/.credentials.json`,
 * and it reads that from the real home whatever AIDA home it was handed — so a
 * fixture written into a temp directory came back holding the developer's own
 * tokens, and the tests measured this machine rather than themselves. It is
 * not a theoretical hazard: it surfaced as a failure that printed a live
 * `sk-ant-ort01-…` refresh token into the test output, where the expected
 * value was `r-tok` ([D189](../../SUMMARIZE.md#d189), and the same shape as
 * [D184](../../SUMMARIZE.md#d184)).
 *
 * File-wide rather than per test, because every fixture here is exposed to it
 * and the one that was not isolated is the one that leaked. `node --test` runs
 * each file in its own process, so this reaches nothing else. `os.homedir()`
 * reads these variables on each call, which is what makes an empty directory
 * enough to turn the sync into a no-op.
 */
const machineHome = mkdtempSync(join(tmpdir(), 'aida-no-real-home-'));
process.env.HOME = machineHome;
process.env.USERPROFILE = machineHome;

test('createSubs lists antigravity, codex, and claude as built subscriptions', () => {
  const subs = createSubs();
  const list = subs.list();
  const byId = Object.fromEntries(list.map((s) => [s.id, s]));

  assert.ok(byId.antigravity, 'antigravity is present');
  assert.equal(byId.antigravity.built, true, 'antigravity is built');

  assert.ok(byId.codex, 'codex is present');
  assert.equal(byId.codex.built, true, 'codex is built');
  assert.equal(byId.codex.label, 'OpenAI Codex');

  assert.ok(byId.claude, 'claude is present');
  assert.equal(byId.claude.built, true, 'claude is built');
  assert.equal(byId.claude.label, 'Anthropic Claude');
});

test('codex and claude api fetchModels return models with limits', async () => {
  const codex = await fetchCodexModels('dummy-token');
  assert.equal(codex.fallback, true, 'a dummy token gets the hand-kept list, marked');
  assert.deepEqual(codex.models.slice(0, 4), ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'], 'the current catalog, first');
  assert.ok(codex.models.includes('gpt-5.6-sol'), 'codex includes gpt-5.6-sol');
  assert.ok(!codex.models.includes('sol'), 'codex does not include sol alias');
  assert.ok(!codex.models.includes('terra'), 'codex does not include terra alias');
  assert.ok(!codex.models.includes('luna'), 'codex does not include luna alias');
  assert.ok(!codex.models.includes('gpt-5.6-turbo'), 'the backend has no turbo');
  assert.equal(codex.limits['gpt-6.1-sol'].contextTokens, 272000);
  assert.equal(codex.limits['gpt-6.1-sol'].maxOutputTokens, 128000);

  const claude = await fetchClaudeModels('dummy-token');
  assert.ok(claude.models.includes('claude-fable-5-1'), 'claude includes claude-fable-5-1');
  assert.ok(!claude.models.includes('fable'), 'claude does not include fable alias');
  assert.ok(claude.models.includes('claude-5-opus'), 'claude includes claude-5-opus');
  assert.ok(!claude.models.includes('opus'), 'claude does not include opus alias');
  assert.ok(claude.models.includes('claude-5-sonnet'), 'claude includes claude-5-sonnet');
  assert.ok(!claude.models.includes('sonnet'), 'claude does not include sonnet alias');
  assert.ok(claude.models.includes('claude-4-5-haiku'), 'claude includes claude-4-5-haiku');
  assert.ok(!claude.models.includes('haiku'), 'claude does not include haiku alias');
  assert.equal(claude.limits['claude-fable-5-1'].contextTokens, 1000000);
  assert.equal(claude.limits['claude-fable-5-1'].maxOutputTokens, 128000);
});

test('gateway endpoints /v1/messages and /v1/responses are exposed and stream replies', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const stubProvider = {
    name: 'stub',
    type: 'stub',
    model: 'stub-model',
    async *stream() {
      yield { type: 'text', text: 'Hello from gateway' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  withProvider(agent, stubProvider);

  // Test /v1/messages (Claude Code wire)
  const msgRes = await agent.fetch('/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-high',
      stream: true,
      messages: [{ role: 'user', content: 'Say hello' }],
    }),
  });
  assert.equal(msgRes.status, 200);
  const msgText = await msgRes.text();
  assert.ok(msgText.includes('message_start'), 'contains message_start');
  assert.ok(msgText.includes('message_stop'), 'contains message_stop');

  // Test /v1/responses (Codex wire)
  const respRes = await agent.fetch('/v1/responses', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-high',
      stream: true,
      input: [{ role: 'user', content: 'Say hello' }],
    }),
  });
  assert.equal(respRes.status, 200);
  const respText = await respRes.text();
  assert.ok(respText.includes('response.created'), 'contains response.created');
  assert.ok(respText.includes('response.output_text.delta'), 'contains response.output_text.delta');
  // `data: [DONE]` belongs to Chat Completions. This stream ends where the
  // Responses wire says it ends, at the terminal lifecycle event.
  assert.ok(!respText.includes('[DONE]'), 'no Chat Completions sentinel');
  assert.ok(respText.includes('response.completed'), 'it ends at response.completed');
});

test('sub effort can be set, read, and configured via PUT /subs/:id/effort', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // A subscription of its own to set a rung on. `setSubEffort` has nothing to
  // write when there is no record and hands back the default instead, so
  // without this the test needed the machine to be signed in to Codex — it was
  // reading the developer's own `~/.codex/auth.json` and passing because of
  // it. Now the home is empty (see `machineHome`) and the fixture is the
  // fixture ([D189](../../SUMMARIZE.md#d189)).
  saveSub('codex', { refreshToken: 'r-fixture' }, { home: agent.ctx.config.home });

  const authHeaders = {
    authorization: `Bearer ${agent.token}`,
    'content-type': 'application/json',
  };

  // Check /subs includes effort
  const subsRes = await agent.fetch('/subs', { headers: authHeaders });
  assert.equal(subsRes.status, 200);
  const { subs } = await subsRes.json();
  const codexSub = subs.find((s) => s.id === 'codex');
  assert.ok(codexSub, 'codex sub found');
  assert.ok(codexSub.effort, 'codex sub has effort property');

  // Change effort via PUT /subs/codex/effort
  const putRes = await agent.fetch('/subs/codex/effort', {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({ effort: 'high' }),
  });
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.effort, 'high');

  // Re-fetch /subs to ensure persistence
  const subsRes2 = await agent.fetch('/subs', { headers: authHeaders });
  const { subs: subs2 } = await subsRes2.json();
  const codexSub2 = subs2.find((s) => s.id === 'codex');
  assert.equal(codexSub2.effort, 'high');

  // Validate rejection of invalid effort value
  const badRes = await agent.fetch('/subs/codex/effort', {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({ effort: 'super-high' }),
  });
  assert.equal(badRes.status, 400);
});

test('codex fetchQuota parses real rate limit windows correctly', async () => {
  const { fetchQuota } = await import('../src/subs/codex/api.js');

  // A home of its own, because fetchQuota writes what it reads back to the
  // store: without this the fixture's email and quota land in the real
  // ~/.aida/subs/codex.json and overwrite a signed-in account's own.
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const testHome = mkdtempSync(join(tmpdir(), 'aida-codex-live-'));

  const mockDeps = {
    fetchImpl: async (url) => {
      if (url.includes('wham/usage')) {
        return {
          ok: true,
          json: async () => ({
            user_id: 'user-123',
            account_id: 'fed6f26e',
            email: 'test@example.com',
            plan_type: 'prolite',
            rate_limit: {
              allowed: true,
              limit_reached: false,
              primary_window: {
                used_percent: 11,
                limit_window_seconds: 604800,
                reset_after_seconds: 328126,
                reset_at: 1788887208,
              },
            },
            additional_rate_limits: [
              {
                limit_name: 'GPT-5.3-Codex-Spark',
                rate_limit: {
                  primary_window: {
                    used_percent: 0,
                    limit_window_seconds: 18000,
                    reset_at: 1788577082,
                  },
                },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404 };
    },
  };

  const quota = await fetchQuota('fake-token', { deps: mockDeps, home: testHome });
  assert.ok(Array.isArray(quota.windows), 'windows is an array');
  assert.equal(quota.windows.length, 2, 'has two windows');

  const session = quota.windows.find((w) => w.name.includes('5-Hour'));
  assert.ok(session, 'session 5-hour window is present');
  assert.equal(session.remainingFraction, 1);
  assert.ok(session.resetTime.includes('2026-'), 'resetTime is ISO formatted');

  const weekly = quota.windows.find((w) => w.name.includes('7-Day'));
  assert.ok(weekly, 'weekly 7-day window is present');
  assert.equal(weekly.remainingFraction, 0.89);
  assert.ok(weekly.resetTime.includes('2026-'), 'resetTime is ISO formatted');

  assert.ok(Array.isArray(quota.buckets), 'buckets is an array');
  assert.equal(quota.buckets.length, 3, 'has 3 quota buckets');
  const sessionBucket = quota.buckets.find((b) => b.bucket === '5-Hour Session');
  assert.equal(sessionBucket.utilization, '0%');
  assert.equal(sessionBucket.remaining, '100%');
  assert.equal(sessionBucket.status, 'allowed');
  const weeklyBucket = quota.buckets.find((b) => b.bucket === '7-Day Weekly');
  assert.equal(weeklyBucket.utilization, '11%');
  assert.equal(weeklyBucket.remaining, '89%');
  assert.equal(weeklyBucket.status, 'allowed');

  rmSync(testHome, { recursive: true, force: true });
});

test('claude fetchQuota parses real rate limit windows and 4 quota buckets correctly', async () => {
  const { fetchQuota } = await import('../src/subs/claude/api.js');

  const mockDeps = {
    fetchImpl: async (url) => {
      if (url.includes('oauth/usage')) {
        return {
          ok: true,
          json: async () => ({
            five_hour: {
              utilization: 0,
              resets_at: '2026-09-05T20:50:00Z',
              locked_reason: null,
            },
            seven_day: {
              utilization: 13,
              resets_at: '2026-09-09T14:00:00Z',
              locked_reason: null,
            },
            extra_usage: {
              is_enabled: true,
              monthly_limit: 2900,
              used_credits: 0,
              currency: 'USD',
              decimal_places: 2,
              spend_limit_reached: false,
            },
          }),
        };
      }
      return { ok: false, status: 404 };
    },
  };

  const quota = await fetchQuota('fake-token', { deps: mockDeps });
  assert.ok(Array.isArray(quota.windows), 'windows is an array');
  assert.equal(quota.windows.length, 2, 'windows only contains 2 rolling window gauges');
  assert.ok(Array.isArray(quota.buckets), 'buckets is an array');
  assert.equal(quota.buckets.length, 4, 'has 4 quota buckets');

  const sessionBucket = quota.buckets.find((b) => b.bucket === '5-Hour Session');
  assert.ok(sessionBucket, '5-Hour Session bucket is present');
  assert.equal(sessionBucket.utilization, '0%');
  assert.equal(sessionBucket.remaining, '100%');
  assert.equal(sessionBucket.status, 'allowed');
  assert.equal(sessionBucket.resetsAt, '2026-09-05T20:50:00Z');

  const weeklyBucket = quota.buckets.find((b) => b.bucket === '7-Day Weekly');
  assert.ok(weeklyBucket, '7-Day Weekly bucket is present');
  assert.equal(weeklyBucket.utilization, '13%');
  assert.equal(weeklyBucket.remaining, '87%');
  assert.equal(weeklyBucket.status, 'allowed');
  assert.equal(weeklyBucket.resetsAt, '2026-09-09T14:00:00Z');

  const extraBucket = quota.buckets.find((b) => b.bucket === 'Extra Usage');
  assert.ok(extraBucket, 'Extra Usage bucket is present');
  assert.equal(extraBucket.utilization, '$0.00 / $29.00');
  assert.equal(extraBucket.remaining, '$29.00');
  assert.equal(extraBucket.status, 'allowed');
  assert.equal(extraBucket.resetsAt, 'Monthly');

  const lockBucket = quota.buckets.find((b) => b.bucket === 'Account Lock');
  assert.ok(lockBucket, 'Account Lock bucket is present');
  assert.equal(lockBucket.utilization, 'None (locked_reason: null)');
  assert.equal(lockBucket.remaining, '—');
  assert.equal(lockBucket.status, 'Normal');
  assert.equal(lockBucket.resetsAt, '—');
});

test('claude fetchQuota falls back to canonical rolling windows and 4 buckets when endpoint unavailable', async () => {
  const { fetchQuota } = await import('../src/subs/claude/api.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const testHome = mkdtempSync(join(tmpdir(), 'aida-claude-fb-'));
  try {
    const mockDeps = {
      fetchImpl: async () => ({ ok: false, status: 429 }),
    };
    const quota = await fetchQuota('fake-token', { deps: mockDeps, home: testHome });
    assert.ok(Array.isArray(quota.windows));
    assert.equal(quota.windows.length, 2, 'has two canonical rolling windows');
    assert.equal(quota.windows[0].name, 'Session (5-Hour)');
    assert.equal(quota.windows[1].name, 'Weekly (7-Day)');
    assert.equal(quota.windows[0].group, 'Anthropic Claude');
    assert.equal(quota.windows[0].remainingFraction, 1);
    assert.ok(Array.isArray(quota.buckets));
    assert.equal(quota.buckets.length, 4, 'has four quota buckets');
    assert.equal(quota.buckets[0].bucket, '5-Hour Session');
    assert.equal(quota.buckets[1].bucket, '7-Day Weekly');
    assert.equal(quota.buckets[2].bucket, 'Extra Usage');
    assert.equal(quota.buckets[3].bucket, 'Account Lock');
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});

test('claude fetchQuota returns cached rolling windows and buckets when rate-limited', async () => {
  const { fetchQuota } = await import('../src/subs/claude/api.js');
  const { saveSub } = await import('../src/subs/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const testHome = mkdtempSync(join(tmpdir(), 'aida-claude-quota-cache-'));
  try {
    saveSub('claude', { refreshToken: 'test-refresh-token', email: 'user@example.com' }, { home: testHome });
    const mockDepsSuccess = {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 25, resets_at: '2026-09-09T18:00:00Z', locked_reason: null },
          seven_day: { utilization: 40, resets_at: '2026-09-15T12:00:00Z', locked_reason: null },
          extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1000, decimal_places: 2 },
        }),
      }),
    };
    const q1 = await fetchQuota('token-1', { deps: mockDepsSuccess, home: testHome });
    assert.equal(q1.windows[0].utilization, '25%');

    const mockDeps429 = {
      fetchImpl: async () => ({ ok: false, status: 429 }),
    };
    const q2 = await fetchQuota('token-1', { deps: mockDeps429, home: testHome });
    assert.equal(q2.cached, true);
    assert.equal(q2.windows[0].utilization, '25%');
    assert.equal(q2.windows[1].utilization, '40%');
    assert.equal(q2.buckets[0].utilization, '25%');
    assert.equal(q2.buckets[1].utilization, '40%');
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});

test('codex fetchQuota falls back to canonical rolling windows and buckets when endpoint unavailable', async () => {
  const { fetchQuota } = await import('../src/subs/codex/api.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const testHome = mkdtempSync(join(tmpdir(), 'aida-codex-fb-'));
  try {
    const mockDeps = {
      fetchImpl: async () => ({ ok: false, status: 500 }),
    };
    const quota = await fetchQuota('fake-token', { deps: mockDeps, home: testHome });
    assert.ok(Array.isArray(quota.windows));
    assert.equal(quota.windows.length, 2, 'has two canonical rolling windows');
    assert.equal(quota.windows[0].name, 'Session (5-Hour)');
    assert.equal(quota.windows[1].name, 'Weekly (7-Day)');
    assert.equal(quota.windows[0].group, 'OpenAI Codex');
    assert.equal(quota.windows[0].remainingFraction, 1);
    assert.ok(Array.isArray(quota.buckets));
    assert.equal(quota.buckets.length, 4, 'has four quota buckets');
    assert.equal(quota.buckets[0].bucket, '5-Hour Session');
    assert.equal(quota.buckets[1].bucket, '7-Day Weekly');
    assert.equal(quota.buckets[2].bucket, 'Credits Balance');
    assert.equal(quota.buckets[3].bucket, 'Account Status');
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});


/**
 * A signed-in Claude, in a throwaway `.aida` of its own.
 *
 * These used to build the provider with no config at all, which resolves to the
 * *real* `.aida` beside this checkout. They passed or failed according to
 * whether the developer happened to be signed in — and the token path does not
 * only read: `accessToken` rewrites the record when it refreshes, so a test run
 * was writing to a live credential file. Measured here: with `AIDA_HOME` set to
 * an empty directory, six of them failed.
 *
 * `expiresAt` is far out so nothing reaches for the network to renew it; the
 * tests below stub `fetch` for the API call they are actually about.
 */
function signedInClaude(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-claude-'));
  t?.after?.(() => rmSync(home, { recursive: true, force: true }));
  saveSub('claude', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    expiresAt: Date.now() + 3_600_000,
    email: 'fixture@example.test',
    // Read from the credential this fixture holds, which is what a signed-in
    // account looks like. Without it the record is stale, and `accessToken`
    // fires a fire-and-forget profile fetch that lands on whatever stub the
    // test installed — swallowing the first scripted response, so the 429 the
    // retry test scripts was answered to nobody and the turn saw the success
    // ([D189](../../SUMMARIZE.md#d189)).
    emailFrom: emailFingerprint('r-fixture'),
    models: ['claude-opus-5', 'claude-sonnet-4-6'],
  }, { home });
  return { config: { home } };
}

/**
 * A signed-in Codex, in a throwaway `.aida` of its own, for the reason
 * `signedInClaude` gives: built with no config, the provider read the real
 * `.aida` beside this checkout, so these tests passed or failed with the
 * developer's own sign-in. Measured on 2026-10-16: with the real Codex token
 * expired, the adapter's first call was a refresh to `auth.openai.com`, which
 * took the stub's first scripted response, and the tool round never came. The
 * access token is not a JWT, so it has no expiry and nothing is refreshed.
 */
function signedInCodex(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-codex-'));
  t?.after?.(() => rmSync(home, { recursive: true, force: true }));
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    accountId: 'acct-fixture',
    email: 'fixture@example.test',
  }, { home });
  return { config: { home } };
}

test('claude and codex providers implement count(text) and supportsTools: true', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const claude = createClaudeSubProvider(signedInClaude(t));
  assert.equal(claude.supportsTools, true, 'claude provider declares supportsTools: true');
  assert.equal(typeof claude.count, 'function', 'claude provider implements count function');
  assert.equal(claude.count(''), 0);
  assert.equal(claude.count('hello world'), 2);
  assert.equal(claude.count('function test() { const a = 1; return a; }'), 14);

  const codex = createCodexProvider(signedInCodex(t));
  assert.equal(codex.supportsTools, true, 'codex provider declares supportsTools: true');
  assert.equal(typeof codex.count, 'function', 'codex provider implements count function');
  assert.equal(codex.count(''), 0);
  assert.equal(codex.count('hello world'), 2);
  assert.equal(codex.count('function test() { const a = 1; return a; }'), 14);
});

test('/chat/count route returns token counts for claude and codex', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const authHeaders = {
    authorization: `Bearer ${agent.token}`,
    'content-type': 'application/json',
  };

  const claudeRes = await agent.fetch('/chat/count', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      provider: 'claude',
      text: 'Hello world, counting tokens for Claude!',
    }),
  });
  assert.equal(claudeRes.status, 200);
  const claudeData = await claudeRes.json();
  assert.equal(claudeData.provider, 'claude');
  assert.equal(typeof claudeData.tokens, 'number');
  assert.ok(claudeData.tokens > 0);
  assert.equal(claudeData.why, null);

  const codexRes = await agent.fetch('/chat/count', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      provider: 'codex',
      text: 'Hello world, counting tokens for Codex!',
    }),
  });
  assert.equal(codexRes.status, 200);
  const codexData = await codexRes.json();
  assert.equal(codexData.provider, 'codex');
  assert.equal(typeof codexData.tokens, 'number');
  assert.ok(codexData.tokens > 0);
  assert.equal(codexData.why, null);
});

test('skills requiring tools qualify for claude and codex providers', async (t) => {
  const { meetsRequirements } = await import('../src/skills/index.js');
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const claude = createClaudeSubProvider(signedInClaude(t));
  const codex = createCodexProvider(signedInCodex(t));

  const toolRequirement = { requiresTools: true };
  const claudeCapability = {
    contextTokens: claude.contextTokens,
    supportsTools: Boolean(claude.supportsTools),
  };
  const codexCapability = {
    contextTokens: codex.contextTokens,
    supportsTools: Boolean(codex.supportsTools),
  };

  assert.equal(meetsRequirements(toolRequirement, claudeCapability), true, 'claude passes requiresTools check');
  assert.equal(meetsRequirements(toolRequirement, codexCapability), true, 'codex passes requiresTools check');
});

test('Claude subscription sends the captured billing prefix and permits a config override', async (t) => {
  const { CLAUDE_BILLING_HEADER, createClaudeSubProvider } = await import('../src/providers/claude.js');
  assert.equal(
    CLAUDE_BILLING_HEADER,
    'x-anthropic-billing-header: cc_version=2.1.346.329; cc_entrypoint=claude-vscode;',
  );

  const originalFetch = globalThis.fetch;
  const sent = [];
  try {
    globalThis.fetch = async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response([
        'data: {"type":"message_start","message":{"id":"msg_fixture","role":"assistant"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const defaults = signedInClaude(t);
    const provider = createClaudeSubProvider(defaults);
    for await (const _ of provider.stream({ messages: [{ role: 'user', content: 'hi' }] })) {}
    assert.equal(sent[0].system, CLAUDE_BILLING_HEADER);

    const overridden = signedInClaude(t);
    overridden.config.subs = { claude: { billingHeader: 'x-anthropic-billing-header: fixture;' } };
    const configured = createClaudeSubProvider(overridden);
    for await (const _ of configured.stream({ messages: [{ role: 'user', content: 'hi' }] })) {}
    assert.equal(sent[1].system, 'x-anthropic-billing-header: fixture;');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('claude stream handles tool_use events and preserves assistant content blocks', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      const ssePayload = [
        'data: {"type":"message_start","message":{"id":"msg_1","role":"assistant"}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking directory:"}}',
        'data: {"type":"content_block_stop","index":0}',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_999","name":"run_shell","input":{}}}',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":\\"dir\\"}"}}',
        'data: {"type":"content_block_stop","index":1}',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n\n');

      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const claude = createClaudeSubProvider(signedInClaude(t));
    const events = [];
    for await (const ev of claude.stream({
      messages: [{ role: 'user', content: 'list files' }],
      tools: [{ name: 'run_shell', description: 'Run shell', input_schema: {} }],
    })) {
      events.push(ev);
    }

    const toolEvent = events.find((e) => e.type === 'tool_use');
    assert.ok(toolEvent, 'yields tool_use event');
    assert.equal(toolEvent.name, 'run_shell');
    assert.deepEqual(toolEvent.input, { command: 'dir' });

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent, 'yields done event');
    assert.equal(doneEvent.stopReason, 'tool_use');
    assert.ok(Array.isArray(doneEvent.content), 'doneEvent carries content array');
    assert.equal(doneEvent.content.length, 2);
    assert.equal(doneEvent.content[1].type, 'tool_use');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('codex stream executes tools via executeTool and continues loop to completion', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  try {
    globalThis.fetch = async () => {
      requestCount++;
      if (requestCount === 1) {
        const ssePayload = [
          'data: {"type":"response.output_item.added","output_item":{"type":"function_call","call_id":"call_888","name":"run_shell","arguments":"{\\"command\\":\\"dir\\"}"}}',
          'data: {"type":"response.output_item.done","output_item":{"type":"function_call","call_id":"call_888","name":"run_shell","arguments":"{\\"command\\":\\"dir\\"}"}}',
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(ssePayload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      } else {
        const ssePayload = [
          'data: {"type":"response.output_text.delta","delta":"Here are the files: index.js"}',
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(ssePayload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
    };

    const codex = createCodexProvider(signedInCodex(t));
    const executedTools = [];
    const events = [];
    for await (const ev of codex.stream({
      messages: [{ role: 'user', content: 'list files' }],
      tools: [{ name: 'run_shell', description: 'Run shell', input_schema: {} }],
      executeTool: async ({ name, input }) => {
        executedTools.push({ name, input });
        return { content: 'index.js\npackage.json' };
      },
    })) {
      events.push(ev);
    }

    assert.equal(executedTools.length, 1, 'executeTool was called');
    assert.equal(executedTools[0].name, 'run_shell');
    assert.deepEqual(executedTools[0].input, { command: 'dir' });

    const textEvent = events.find((e) => e.type === 'text');
    assert.ok(textEvent, 'yields text after tool execution');
    assert.equal(textEvent.text, 'Here are the files: index.js');

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent, 'yields done event');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('claude stream yields thinking events and preserves signature in content blocks', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      const ssePayload = [
        'data: {"type":"message_start","message":{"id":"msg_1","role":"assistant"}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Considering tool options."}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"SIG_TEST_999"}}',
        'data: {"type":"content_block_stop","index":0}',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_abc","name":"run_shell","input":{}}}',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":\\"echo hi\\"}"}}',
        'data: {"type":"content_block_stop","index":1}',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n\n');

      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const claude = createClaudeSubProvider(signedInClaude(t));
    const events = [];
    for await (const ev of claude.stream({
      messages: [{ role: 'user', content: 'run echo hi' }],
      tools: [{ name: 'run_shell', description: 'Run shell', input_schema: {} }],
      effort: 'medium',
    })) {
      events.push(ev);
    }

    const thinkingEv = events.find((e) => e.type === 'thinking');
    assert.ok(thinkingEv, 'yields thinking event');
    assert.equal(thinkingEv.text, 'Considering tool options.');

    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv, 'yields done event');
    const thinkingBlock = doneEv.content?.find((b) => b.type === 'thinking');
    assert.ok(thinkingBlock, 'doneEvent content contains thinking block');
    assert.equal(thinkingBlock.signature, 'SIG_TEST_999', 'thinking block signature is preserved');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('codex stream yields thinking events from response.reasoning_summary_text.delta', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      const ssePayload = [
        'data: {"type":"response.reasoning_summary_text.delta","delta":"Comparing 9.11 and 9.9."}',
        'data: {"type":"response.output_text.delta","delta":"9.9 is larger."}',
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(ssePayload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const codex = createCodexProvider(signedInCodex(t));
    const events = [];
    for await (const ev of codex.stream({
      messages: [{ role: 'user', content: 'Which is bigger?' }],
      effort: 'high',
    })) {
      events.push(ev);
    }

    const thinkingEv = events.find((e) => e.type === 'thinking');
    assert.ok(thinkingEv, 'yields thinking event for reasoning summary delta');
    assert.equal(thinkingEv.text, 'Comparing 9.11 and 9.9.');

    const textEv = events.find((e) => e.type === 'text');
    assert.ok(textEv, 'yields text event');
    assert.equal(textEv.text, '9.9 is larger.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('compactResponsesTools condenses older function_call_output items and keeps the last 5 verbatim', async () => {
  const { compactResponsesTools } = await import('../src/chat/compact-tools.js');

  const items = [];
  for (let i = 1; i <= 8; i++) {
    items.push({ type: 'function_call', id: `fc_${i}`, call_id: `call_${i}`, name: 'run_shell', arguments: '{"command":"ls"}' });
    items.push({ type: 'function_call_output', call_id: `call_${i}`, output: `Output of round ${i}: ` + 'x'.repeat(2000) });
  }

  const res = compactResponsesTools(items, { keep: 5, budget: 800 });
  assert.equal(res.compacted, 3, 'compacts exactly 3 older outputs');

  // Verify first 3 outputs are condensed
  for (let i = 1; i <= 3; i++) {
    const item = items.find((it) => it.type === 'function_call_output' && it.call_id === `call_${i}`);
    assert.ok(item.output.length <= 800, `item ${i} is within 800 chars`);
    assert.ok(item.output.includes('not kept'), `item ${i} contains condensation notice`);
  }

  // Verify last 5 outputs remain verbatim
  for (let i = 4; i <= 8; i++) {
    const item = items.find((it) => it.type === 'function_call_output' && it.call_id === `call_${i}`);
    assert.ok(item.output.length > 2000, `item ${i} remains full length`);
  }
});

test('codex stream continues beyond 10 rounds without premature exit', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const originalFetch = globalThis.fetch;
  try {
    let callCount = 0;
    globalThis.fetch = async (url, opts) => {
      callCount += 1;
      if (callCount <= 12) {
        // Return a tool call with distinct argument each round
        const sse = [
          `data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_${callCount}","call_id":"call_${callCount}","name":"run_shell","arguments":"{\\\"cmd\\\":\\\"step_${callCount}\\\"}"}}`,
          'data: {"type":"response.output_item.done","item":{"type":"function_call"}}',
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      // Round 13: finish with final text
      const sse = [
        'data: {"type":"response.output_text.delta","delta":"Completed all 12 steps."}',
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const codex = createCodexProvider(signedInCodex(t));
    const executedRounds = [];
    const events = [];

    for await (const ev of codex.stream({
      messages: [{ role: 'user', content: 'run 12 commands' }],
      tools: [{ name: 'run_shell', description: 'Run shell', input_schema: {} }],
      executeTool: async ({ name, input }) => {
        executedRounds.push(input.cmd);
        return { content: `done: ${input.cmd}` };
      },
    })) {
      events.push(ev);
    }

    assert.equal(executedRounds.length, 12, 'successfully executed 12 tool rounds without 10-round cutoff');
    assert.equal(executedRounds[0], 'step_1');
    assert.equal(executedRounds[11], 'step_12');

    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv, 'ends with done event');

    const toolRoundEvs = events.filter((e) => e.type === 'tool_round');
    assert.ok(toolRoundEvs.length >= 4, 'emitted tool_round events for rounds >= 8');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('codex stream halts with tool_loop_stuck on 3 identical tool calls', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');

  const originalFetch = globalThis.fetch;
  try {
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount += 1;
      const sse = [
        'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_same","call_id":"call_same","name":"run_shell","arguments":"{\\"cmd\\":\\"check_status\\"}"}}',
        'data: {"type":"response.output_item.done","item":{"type":"function_call"}}',
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const codex = createCodexProvider(signedInCodex(t));
    const executed = [];
    const events = [];

    for await (const ev of codex.stream({
      messages: [{ role: 'user', content: 'check status' }],
      tools: [{ name: 'run_shell', description: 'Run shell', input_schema: {} }],
      executeTool: async ({ name, input }) => {
        executed.push(input.cmd);
        return { content: 'still running' };
      },
    })) {
      events.push(ev);
    }

    // Should stop after 3 identical repetitions
    const errEv = events.find((e) => e.type === 'error');
    assert.ok(errEv, 'emits error event when stuck');
    assert.equal(errEv.code, 'tool_loop_stuck', 'error code is tool_loop_stuck');
    assert.ok(errEv.message.includes('run_shell was called 3 times running with the same arguments'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('claude stream handles 429 with backoff retry and emits rate_limited', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');

  const originalFetch = globalThis.fetch;
  try {
    let callCount = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('oauth/token')) {
        return new Response(JSON.stringify({
          access_token: 'sk-ant-mock-fresh-token',
          expires_in: 3600,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      callCount += 1;
      if (callCount === 1) {
        // Return 429 with Retry-After: 0.1s
        return new Response('Rate limited', {
          status: 429,
          headers: { 'retry-after': '0.05' },
        });
      }
      // Attempt 2 succeeds
      const sse = [
        'data: {"type":"message_start","message":{"id":"msg_1"}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Success after retry."}}',
        'data: {"type":"content_block_stop","index":0}',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const claude = createClaudeSubProvider(signedInClaude(t));
    const events = [];

    for await (const ev of claude.stream({
      messages: [{ role: 'user', content: 'hello' }],
    })) {
      events.push(ev);
    }

    assert.equal(callCount, 2, 'called fetch twice (initial + retry)');

    const rateLimitedEv = events.find((e) => e.type === 'rate_limited');
    assert.ok(rateLimitedEv, 'emitted rate_limited event');
    assert.equal(rateLimitedEv.attempt, 1, 'attempt is 1');

    const textEv = events.find((e) => e.type === 'text');
    assert.ok(textEv, 'emitted text event after successful retry');
    assert.ok(textEv.text.includes('Success after retry'), 'contains expected text');

    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv, 'ended with done event');
  } finally {
    globalThis.fetch = originalFetch;
  }
});



import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, setSubModels } from '../src/subs/store.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { createClaudeSubProvider } from '../src/providers/claude.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { accessToken as codexAccessToken } from '../src/subs/codex/auth.js';
import { accessToken as claudeAccessToken, emailFingerprint } from '../src/subs/claude/auth.js';
import { accessToken as agAccessToken, forgetAccess as forgetAgAccess } from '../src/subs/antigravity/auth.js';
import { deleteSub } from '../src/subs/store.js';

/**
 * A throwaway `.aida` **and** a throwaway user home.
 *
 * The second half is not tidiness. `readSub` reads `~/.claude/.credentials.json`
 * and `~/.codex/auth.json` on every call, whatever `home` it was given — that is
 * how a subscription the CLI signed in is picked up — so a test that passes a
 * temp home is still reading the developer's live credential, and an assertion
 * that fails **prints it**. `the exchange sends the verifier for the challenge
 * that went out` compared its own `r-tok` against a real `sk-ant-…` refresh
 * token and put it on stdout, which is where this was noticed.
 *
 * `os.homedir()` reads `USERPROFILE` on Windows and `HOME` elsewhere, so both
 * are swapped and both are put back. Restored in `finally`, and the values are
 * captured rather than assumed present: deleting a variable that was never set
 * is not the same as restoring it.
 */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-subs-test-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-user-home-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  try {
    return await fn(home);
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

test('antigravity stream handles 429 with backoff retry and emits rate_limited', async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  try {
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'test_token', expires_in: 3600 }), { status: 200 });
      }

      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: { message: 'Resource exhausted, please wait' } }), {
          status: 429,
          headers: { 'retry-after': '0' },
        });
      }

      const sse = [
        'data: {"candidates":[{"content":{"parts":[{"text":"Success after AG retry."}]},"finishReason":"STOP"}]}',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    await withHome(async (home) => {
      saveSub('antigravity', { refreshToken: 'dummy_refresh' }, { home });
      setSubModels('antigravity', ['gemini-3.8-flash-high'], { home });
      const ag = createAntigravityProvider({ config: { home } });
      const events = [];

      for await (const ev of ag.stream({
        messages: [{ role: 'user', content: 'hello' }],
      })) {
        events.push(ev);
      }

      assert.equal(callCount, 2, 'called fetch twice (initial 429 + retry)');
      const rateLimitedEv = events.find((e) => e.type === 'rate_limited');
      assert.ok(rateLimitedEv, 'emitted rate_limited event');
      assert.equal(rateLimitedEv.attempt, 1, 'attempt is 1');

      const textEv = events.find((e) => e.type === 'text');
      assert.ok(textEv, 'emitted text event after retry');
      assert.ok(textEv.text.includes('Success after AG retry'), 'received expected reply text');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('all subs support multimodal vision image content (claude, codex, antigravity)', async () => {
  const originalFetch = globalThis.fetch;
  const capturedRequests = {};

  try {
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), { status: 200 });
      }
      if (u.includes('anthropic.com')) {
        capturedRequests['claude'] = JSON.parse(opts.body);
        return new Response('data: {"type":"message_stop"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (u.includes('openai.com') || u.includes('/responses')) {
        capturedRequests['codex'] = JSON.parse(opts.body);
        return new Response('data: {"type":"response.done","response":{"status":"completed"}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (u.includes('streamGenerateContent')) {
        capturedRequests['antigravity'] = JSON.parse(opts.body);
        return new Response('data: {"candidates":[{"finishReason":"STOP"}]}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response('{}', { status: 200 });
    };

    await withHome(async (home) => {
      const imageMessage = [
        { role: 'user', content: [
          { type: 'text', text: 'Analyze this image' },
          { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' },
        ]},
      ];

      // 1. Claude
      // An access token as well as a refresh one, and one that has not expired:
      // otherwise `accessToken()` spends the refresh grant on the real
      // `platform.claude.com` and never reaches the stub. This passed before
      // only on a machine where `readSub` could pull a live credential out of
      // `~/.claude` — which is to say it tested the developer's laptop
      // ([D160](../../SUMMARIZE.md#d160)), with a real token.
      saveSub('claude', {
        refreshToken: 'r',
        accessToken: 'a-fixture',
        expiresAt: Date.now() + 3_600_000,
        sessionKey: 'sk-ant-test',
      }, { home });
      const claude = createClaudeSubProvider({ config: { home } });
      for await (const _ of claude.stream({ messages: imageMessage })) {}
      const claudeContent = capturedRequests['claude']?.messages?.[0]?.content;
      assert.ok(Array.isArray(claudeContent), 'claude content is array');
      const claudeImagePart = claudeContent.find((p) => p.type === 'image');
      assert.equal(claudeImagePart?.source?.type, 'base64');
      assert.equal(claudeImagePart?.source?.media_type, 'image/png');

      // 2. Antigravity
      saveSub('antigravity', { refreshToken: 'r' }, { home });
      setSubModels('antigravity', ['gemini-3.8-flash-high'], { home });
      const ag = createAntigravityProvider({ config: { home } });
      for await (const _ of ag.stream({ messages: imageMessage })) {}
      const agParts = capturedRequests['antigravity']?.request?.contents?.[0]?.parts;
      assert.ok(Array.isArray(agParts), 'antigravity parts is array');
      const agImagePart = agParts.find((p) => p.inlineData);
      assert.equal(agImagePart?.inlineData?.mimeType, 'image/png');

      // 3. Codex
      // An access token too: a refresh token alone is never sent as a bearer,
      // and the refresh grant would meet the stub below instead of a token.
      saveSub('codex', { refreshToken: 'r', accessToken: 'a-fixture', sessionKey: 'sess-test' }, { home });
      const codex = createCodexProvider({ config: { home } });
      for await (const _ of codex.stream({ messages: imageMessage })) {}
      const codexItems = capturedRequests['codex']?.input;
      assert.ok(Array.isArray(codexItems), 'codex input is array');
      const codexUserItem = codexItems.find((i) => i.role === 'user');
      const codexImagePart = codexUserItem?.content?.find((c) => c.type === 'input_image');
      assert.ok(codexImagePart?.image_url?.startsWith('data:image/png;base64,'), 'codex formatted input_image url');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('openai-compat streams reasoning from <think> tags and reasoning_content', async () => {
  const originalFetch = globalThis.fetch;

  try {
    const sse = [
      'data: {"choices":[{"delta":{"content":"<think>pondering the problem</think>the answer is 42"}}]}',
      'data: [DONE]',
      '',
    ].join('\n\n');

    globalThis.fetch = async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });

    const p = createOpenAICompatProvider({
      name: 'openrouter',
      config: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openrouter/luna',
      },
      apiKey: 'test-key',
    });

    const events = [];
    for await (const ev of p.stream({ messages: [{ role: 'user', content: 'test' }] })) {
      events.push(ev);
    }

    const thinkingEvents = events.filter((e) => e.type === 'thinking');
    assert.ok(thinkingEvents.length > 0, 'received thinking event from <think> tag');
    assert.equal(thinkingEvents[0].text, 'pondering the problem');

    const textEvents = events.filter((e) => e.type === 'text');
    assert.ok(textEvents.length > 0, 'received text event');
    assert.equal(textEvents[0].text, 'the answer is 42');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('single mode tool auto-compaction at 1/2 context halves older tools in total tokens', async () => {
  const { isHalfContext, compactHouseTools } = await import('../src/chat/compact-tools.js');
  const { estimateTokens } = await import('../src/providers/tokenizer.js');

  const contextLimit = 1000; // 50% threshold is 500 tokens

  // 1. Below 1/2 context limit: no compaction should occur
  const smallConversation = [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'A'.repeat(800) }] },
  ];
  assert.equal(isHalfContext(smallConversation, contextLimit), false);
  const uncompacted = compactHouseTools(JSON.parse(JSON.stringify(smallConversation)), { contextLimit });
  assert.equal(uncompacted.compacted, 0, 'tools remain completely uncompacted under 1/2 context');

  // 2. Reaching or exceeding 1/2 context limit: auto-compact triggers
  const largeConversation = [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'const a = 1;\n'.repeat(150) }] }, // ~300 tokens
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_2', name: 'read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_2', content: 'console.log(2);\n'.repeat(150) }] }, // ~300 tokens
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_3', name: 'read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_3', content: 'console.log(3);\n'.repeat(150) }] }, // ~300 tokens
  ];
  assert.equal(isHalfContext(largeConversation, contextLimit), true);

  const initialOldTokens = estimateTokens(largeConversation[2].content[0].content);
  assert.ok(initialOldTokens > 200, 'initial older tool output has substantial tokens');

  const cloned = JSON.parse(JSON.stringify(largeConversation));
  const compacted = compactHouseTools(cloned, { contextLimit });
  assert.equal(compacted.compacted, 1, 'compacted older tool result past newest 2');

  const compactedOldTokens = estimateTokens(cloned[2].content[0].content);
  // Tool output tokens should be halved (~50% reduction)
  assert.ok(compactedOldTokens <= Math.ceil(initialOldTokens * 0.6), 'compacted tool output tokens reduced by approx 1/2');
  assert.ok(compactedOldTokens >= Math.floor(initialOldTokens * 0.4), 'retained half context fidelity');
});


test('claude stream reports both input_tokens and output_tokens in done usage', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => {
      const sse = [
        'data: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":150,"output_tokens":1}}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello world."}}',
        'data: {"type":"content_block_stop","index":0}',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":25}}',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const claude = createClaudeSubProvider(signedInClaude(t));
    const events = [];
    for await (const ev of claude.stream({ messages: [{ role: 'user', content: 'hello' }] })) {
      events.push(ev);
    }

    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv, 'received done event');
    assert.ok(doneEv.usage, 'done event has usage object');
    assert.equal(doneEv.usage.prompt_tokens, 150, 'captured input_tokens as prompt_tokens');
    assert.equal(doneEv.usage.completion_tokens, 25, 'captured output_tokens as completion_tokens');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('codex stream reports prompt_tokens and completion_tokens from response.done usage', async (t) => {
  const { createCodexProvider } = await import('../src/providers/codex.js');
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => {
      const sse = [
        'data: {"type":"response.output_text.delta","delta":"Codex reply."}',
        'data: {"type":"response.done","response":{"status":"completed","usage":{"input_tokens":320,"output_tokens":45,"total_tokens":365}}}',
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const codex = createCodexProvider(signedInCodex(t));
    const events = [];
    for await (const ev of codex.stream({ messages: [{ role: 'user', content: 'test' }] })) {
      events.push(ev);
    }

    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv, 'received done event');
    assert.ok(doneEv.usage, 'done event has usage object');
    assert.equal(doneEv.usage.prompt_tokens, 320, 'captured input_tokens as prompt_tokens');
    assert.equal(doneEv.usage.completion_tokens, 45, 'captured output_tokens as completion_tokens');
    assert.equal(doneEv.usage.turnPrompt, 320, 'turnPrompt matches total prompt');
    assert.equal(doneEv.usage.turnCompletion, 45, 'turnCompletion matches total completion');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('gateway endpoints reject unauthenticated requests with 401', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // /v1/messages without token
  const msgRes = await agent.fetch('/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(msgRes.status, 401);
  const msgBody = await msgRes.json();
  assert.equal(msgBody.error, 'missing_bearer_token');

  // /v1/responses without token
  const respRes = await agent.fetch('/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(respRes.status, 401);
  const respBody = await respRes.json();
  assert.equal(respBody.error, 'missing_bearer_token');
});

test('gateway endpoints propagate provider error events without emitting completion events', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${agent.token}`,
  };

  const errProvider = {
    name: 'err-stub',
    type: 'stub',
    model: 'err-model',
    async *stream() {
      yield { type: 'error', code: 'insufficient_quota', message: 'Quota exceeded for account' };
    },
    async test() { return { ok: true }; },
  };
  withProvider(agent, errProvider);

  // /v1/messages should emit event: error and NOT emit message_stop
  const msgRes = await agent.fetch('/v1/messages', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(msgRes.status, 200);
  const msgText = await msgRes.text();
  assert.ok(msgText.includes('event: error'), 'contains event: error');
  assert.ok(msgText.includes('Quota exceeded for account'), 'contains error message');
  assert.ok(!msgText.includes('event: message_stop'), 'does not contain message_stop');

  // /v1/responses should emit event: response.failed and NOT emit [DONE]
  const respRes = await agent.fetch('/v1/responses', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ stream: true, input: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(respRes.status, 200);
  const respText = await respRes.text();
  assert.ok(respText.includes('event: response.failed'), 'contains event: response.failed');
  assert.ok(respText.includes('Quota exceeded for account'), 'contains error message');
  assert.ok(!respText.includes('[DONE]'), 'does not contain [DONE]');
});

test('gateway /v1/responses passes instructions and handles developer role', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let capturedReq = null;
  const captureProvider = {
    name: 'capture-stub',
    type: 'stub',
    model: 'capture-model',
    async *stream(req) {
      capturedReq = req;
      yield { type: 'text', text: 'ok' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  withProvider(agent, captureProvider);

  const res = await agent.fetch('/v1/responses', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-high',
      stream: true,
      instructions: 'You are an expert coder.',
      input: [
        { role: 'developer', content: 'System instruction' },
        { role: 'user', content: 'Write code' },
      ],
    }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('response.output_text.delta'), 'contains output_text delta');

  assert.ok(capturedReq, 'stream received request');
  assert.equal(capturedReq.system, 'You are an expert coder.', 'passed instructions as system');
  assert.equal(capturedReq.messages[0].role, 'developer', 'preserved developer role');
  assert.equal(capturedReq.messages[1].role, 'user', 'preserved user role');
});

test('token caching is strictly isolated across different home directories', async (t) => {
  const homeA = mkdtempSync(join(tmpdir(), 'aida-test-homeA-'));
  const homeB = mkdtempSync(join(tmpdir(), 'aida-test-homeB-'));
  t.after(() => {
    try { rmSync(homeA, { recursive: true, force: true }); } catch {}
    try { rmSync(homeB, { recursive: true, force: true }); } catch {}
  });

  // 1. Antigravity multi-home cache isolation
  saveSub('antigravity', { refreshToken: 'r-A' }, { home: homeA });
  saveSub('antigravity', { refreshToken: 'r-B' }, { home: homeB });

  const fetchA = async () => new Response(JSON.stringify({ access_token: 'ag-token-A', expires_in: 3600 }), { status: 200 });
  const fetchB = async () => new Response(JSON.stringify({ access_token: 'ag-token-B', expires_in: 3600 }), { status: 200 });

  const agTokenA = await agAccessToken({ home: homeA, deps: { fetchImpl: fetchA } });
  assert.equal(agTokenA, 'ag-token-A');

  const agTokenB = await agAccessToken({ home: homeB, deps: { fetchImpl: fetchB } });
  assert.equal(agTokenB, 'ag-token-B');

  // Both are cached per home, not overwriting each other
  assert.equal(await agAccessToken({ home: homeA }), 'ag-token-A');
  assert.equal(await agAccessToken({ home: homeB }), 'ag-token-B');

  // 2. Codex & Claude multi-home cache isolation
  // When homeA is connected, accessing homeA caches its token.
  // When homeB is disconnected, accessing homeB must NOT return homeA's cached token!
  deleteSub('codex', { home: homeB });
  deleteSub('claude', { home: homeB });

  // Signed in explicitly, rather than by whatever this machine happens to have
  // in `~/.codex` and `~/.claude`. Both sides of the isolation have to be
  // *stated* for the assertion to mean anything — reached through
  // auto-discovery, this passed on the developer's laptop and failed everywhere
  // else, and the token path rewrites the record it reads.
  saveSub('codex', { refreshToken: 'r-A', accessToken: 'a-A', expiresAt: Date.now() + 3_600_000 }, { home: homeA });
  saveSub('claude', { refreshToken: 'r-A', accessToken: 'a-A', expiresAt: Date.now() + 3_600_000 }, { home: homeA });

  // Accessing homeA caches tokens for homeA
  const codexTokenA = await codexAccessToken({ home: homeA });
  assert.ok(codexTokenA, 'homeA codex token obtained and cached');

  const claudeTokenA = await claudeAccessToken({ home: homeA });
  assert.ok(claudeTokenA, 'homeA claude token obtained and cached');

  // If token cache crossed storage homes, calling accessToken({ home: homeB })
  // would immediately return homeA's cached token before reading homeB.
  // With per-home isolation, homeB is read from disk, found disconnected, and rejects.
  await assert.rejects(() => codexAccessToken({ home: homeB }), { code: 'not_connected' });
  await assert.rejects(() => claudeAccessToken({ home: homeB }), { code: 'not_connected' });
});
// ---------------------------------------------------------------------------
// Gateway: the Anthropic wire's return leg. `tools` has been forwarded into the
// provider for a while; these cover what comes back out, which is the half a
// coding client actually depends on.

/** Parse an SSE body into its decoded `data:` payloads, in order. */
function sseEvents(text) {
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice(6))
    .filter((payload) => payload && payload !== '[DONE]')
    .map((payload) => JSON.parse(payload));
}

function gatewayPost(agent, body) {
  return agent.fetch('/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    // Streaming is opt-in on this wire, as it is on Anthropic's own; these
    // tests read SSE frames, so they ask for them.
    body: JSON.stringify({ stream: true, ...body }),
  });
}

test('a tool_use event is relayed as a tool_use block, with its arguments', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'text', text: 'Reading it now.' };
      yield { type: 'tool_use', id: 'toolu_01', name: 'read_file', input: { path: 'a.js', limit: 20 } };
      yield { type: 'done', stopReason: 'tool_use' };
    },
    async test() { return { ok: true }; },
  });

  const res = await gatewayPost(agent, {
    model: 'claude-fable-5',
    messages: [{ role: 'user', content: 'read a.js' }],
    tools: [{ name: 'read_file', input_schema: { type: 'object' } }],
  });
  const events = sseEvents(await res.text());

  const starts = events.filter((e) => e.type === 'content_block_start');
  const toolStart = starts.find((e) => e.content_block?.type === 'tool_use');
  assert.ok(toolStart, 'a tool_use block is opened');
  assert.equal(toolStart.content_block.id, 'toolu_01');
  assert.equal(toolStart.content_block.name, 'read_file');

  // The arguments ride in the delta, never on the start frame — a reader that
  // trusted `content_block_start.input` would call every tool with nothing.
  const argDelta = events.find((e) => e.delta?.type === 'input_json_delta');
  assert.ok(argDelta, 'the arguments are streamed as input_json_delta');
  assert.deepEqual(JSON.parse(argDelta.delta.partial_json), { path: 'a.js', limit: 20 });
  assert.equal(argDelta.index, toolStart.index, 'the delta belongs to the tool block');

  // Text and the call are separate blocks, and the text one is closed first.
  const textStart = starts.find((e) => e.content_block?.type === 'text');
  assert.ok(textStart, 'the prose is its own block');
  assert.notEqual(textStart.index, toolStart.index);

  const stops = events.filter((e) => e.type === 'content_block_stop').map((e) => e.index);
  assert.ok(stops.includes(textStart.index) && stops.includes(toolStart.index),
    'every opened block is closed');

  const messageDelta = events.find((e) => e.type === 'message_delta');
  assert.equal(messageDelta.delta.stop_reason, 'tool_use',
    'the turn ends as tool_use so the client knows to run it and come back');
});

test('a relayed tool call sets stop_reason even when the provider reported end_turn', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // A provider that runs its own tool loop finishes as `end_turn` — true of
  // itself, wrong for the client, which is being handed a call to execute.
  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'tool_use', id: 'toolu_02', name: 'ls', input: {} };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const res = await gatewayPost(agent, { model: 'claude-fable-5', messages: [] });
  const events = sseEvents(await res.text());

  assert.equal(events.find((e) => e.type === 'message_delta').delta.stop_reason, 'tool_use');

  // And nothing opened a text block it never wrote to.
  const starts = events.filter((e) => e.type === 'content_block_start');
  assert.equal(starts.length, 1, 'only the tool block is opened');
  assert.equal(starts[0].index, 0, 'it is the first block, not the second');
});

test('usage and stop_reason come from the done event rather than an estimate', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'text', text: 'x'.repeat(400) };   // 100 tokens by the old length/4 guess
      yield {
        type: 'done',
        stopReason: 'max_tokens',
        usage: { input_tokens: 1234, output_tokens: 7, cache_read_input_tokens: 88 },
      };
    },
    async test() { return { ok: true }; },
  });

  const res = await gatewayPost(agent, { model: 'claude-fable-5', messages: [] });
  const messageDelta = sseEvents(await res.text()).find((e) => e.type === 'message_delta');

  assert.equal(messageDelta.delta.stop_reason, 'max_tokens', 'the real stop reason survives');
  assert.equal(messageDelta.usage.input_tokens, 1234, 'input tokens are reported at all');
  assert.equal(messageDelta.usage.output_tokens, 7, 'and are the measured count, not length/4');
  assert.equal(messageDelta.usage.cache_read_input_tokens, 88);
});

test('usage in the OpenAI dialect is read too', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'text', text: 'hi' };
      yield { type: 'done', stopReason: 'end_turn', usage: { prompt_tokens: 11, completion_tokens: 2 } };
    },
    async test() { return { ok: true }; },
  });

  const res = await gatewayPost(agent, { model: 'gemini-3.8-flash-high', messages: [] });
  const usage = sseEvents(await res.text()).find((e) => e.type === 'message_delta').usage;
  assert.equal(usage.input_tokens, 11);
  assert.equal(usage.output_tokens, 2);
});

test('a cached OpenAI-dialect turn is not counted twice on either wire', async (t) => {
  // OpenRouter's `prompt_tokens` is the whole prompt, with the cache a
  // breakdown inside it; Anthropic's `input_tokens` is the uncached part, and a
  // client adds the cache to it. Copied across as it was, 800 cached tokens
  // reached Claude Code as 1,000 + 800 + 150.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'text', text: 'hi' };
      yield {
        type: 'done',
        stopReason: 'end_turn',
        usage: { prompt_tokens: 1000, completion_tokens: 2, cache_read_input_tokens: 800, cache_creation_input_tokens: 150 },
      };
    },
    async test() { return { ok: true }; },
  });

  const anthropic = sseEvents(await (await gatewayPost(agent, { model: 'gemini-3.8-flash-high', messages: [] })).text())
    .find((e) => e.type === 'message_delta').usage;
  assert.equal(anthropic.input_tokens, 50, 'the uncached part only');
  assert.equal(anthropic.cache_read_input_tokens, 800);
  assert.equal(anthropic.cache_creation_input_tokens, 150);
  assert.equal(anthropic.input_tokens + anthropic.cache_read_input_tokens + anthropic.cache_creation_input_tokens, 1000,
    'what a client adds up is the prompt that was sent');

  const responses = (await (await post(agent, '/v1/responses', { model: 'gemini-3.8-flash-high', input: 'hi' })).json()).usage;
  assert.equal(responses.input_tokens, 1000, 'the Responses wire counts the whole prompt, as OpenAI does');
  assert.deepEqual(responses.input_tokens_details, { cached_tokens: 800 });
  assert.equal(responses.total_tokens, 1002);
});

test('thinking is relayed when the request asked for it, and dropped when it did not', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() {
      yield { type: 'thinking', text: 'weighing it up' };
      yield { type: 'text', text: 'the answer' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const asked = sseEvents(await (await gatewayPost(agent, {
    model: 'claude-fable-5', messages: [], thinking: { type: 'enabled', budget_tokens: 1024 },
  })).text());

  const thinkingDelta = asked.find((e) => e.delta?.type === 'thinking_delta');
  assert.ok(thinkingDelta, 'thinking reaches a client that enabled it');
  assert.equal(thinkingDelta.delta.thinking, 'weighing it up');
  const thinkingStart = asked.find((e) => e.content_block?.type === 'thinking');
  assert.equal(thinkingStart.index, 0, 'it leads, in the order the provider emitted it');
  assert.equal(asked.find((e) => e.content_block?.type === 'text').index, 1);

  // Without `thinking`, the wire has no such block type and a client has no
  // reason to expect one — several providers here reason regardless.
  const unasked = sseEvents(await (await gatewayPost(agent, {
    model: 'claude-fable-5', messages: [],
  })).text());
  assert.ok(!unasked.some((e) => e.delta?.type === 'thinking_delta'), 'otherwise it is dropped');
  assert.ok(!unasked.some((e) => e.content_block?.type === 'thinking'));
  assert.equal(unasked.find((e) => e.delta?.type === 'text_delta').delta.text, 'the answer',
    'and the answer is untouched');
});

test('a turn that produced nothing still ships one block', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-model',
    async *stream() { yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  });

  const events = sseEvents(await (await gatewayPost(agent, {
    model: 'claude-fable-5', messages: [],
  })).text());

  const starts = events.filter((e) => e.type === 'content_block_start');
  assert.equal(starts.length, 1, 'readers index into content[0]; no blocks reads as malformed');
  assert.equal(starts[0].content_block.type, 'text');
  assert.equal(events.filter((e) => e.type === 'content_block_stop').length, 1);
  assert.equal(events.at(-1).type, 'message_stop');
});

// ---------------------------------------------------------------------------
// Sub defaults, and the two surfaces that read them.

test('a first sign-in ticks agy\'s, codex\'s and claude\'s defaults, at their rungs (D533)', async () => {
  const { CODEX_MODELS } = await import('../src/subs/codex/constants.js');
  const { CLAUDE_MODELS } = await import('../src/subs/claude/constants.js');
  const subs = createSubs();
  const byId = Object.fromEntries(subs.list().map((s) => [s.id, s]));

  assert.deepEqual(subs.get('agy').defaultModels, ['gemini-4-hydrogen-xhigh', 'gemini-4-neon-xhigh', 'gemini-4-carbon-high']);
  assert.deepEqual(subs.get('codex').defaultModels, ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-luna']);
  assert.equal(subs.get('codex').defaultEffort, 'max');
  assert.deepEqual(subs.get('claude').defaultModels, ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  assert.equal(subs.get('claude').defaultEffort, 'high');

  // Ids the hand-kept lists have, or a fresh sign-in against them ticks
  // nothing and falls back to the whole list. gpt-6.2-astra and the 5.5s are
  // newer than those lists, so only what the backend serves is ticked.
  assert.ok(CODEX_MODELS.some((m) => m.id === 'gpt-6.1-sol') && CODEX_MODELS.some((m) => m.id === 'gpt-6-luna'));
  assert.ok(CLAUDE_MODELS.length > 0);

  // The rungs each subscription publishes, which is what a surface draws.
  assert.deepEqual(byId.antigravity.efforts, ['none'], 'antigravity has no effort field to set');
  assert.equal(byId.antigravity.effort, 'none');
  assert.ok(byId.codex.efforts.includes('max'));
  assert.ok(byId.claude.efforts.includes('high'));
});

test('an unset effort falls back to the subscription default, not a shared medium', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { subEffort } = await import('../src/subs/store.js');
  const home = mkdtempSync(join(tmpdir(), 'aida-effort-'));
  try {
    // Nothing stored for any of them: what comes back is the descriptor's own
    // default, because the right unset value is a property of the subscription.
    assert.equal(subEffort('claude', { home, fallback: 'high' }), 'high');
    assert.equal(subEffort('codex', { home, fallback: 'max' }), 'max');
    assert.equal(subEffort('antigravity', { home, fallback: 'none' }), 'none');
    // And with no fallback given there is no rung: the store no longer invents
    // a shared `medium` for a caller that forgot to say (D270).
    assert.equal(subEffort('claude', { home }), null);

    // Nor does saving one. A record saved without a rung has none, so the
    // descriptor's default answers — `medium` written here used to outrank
    // Codex's `max` and Claude's `high` on every read.
    const { saveSub, readSub } = await import('../src/subs/store.js');
    saveSub('codex', { refreshToken: 'r-fixture' }, { home });
    assert.equal('effort' in readSub('codex', { home }), false);
    assert.equal(subEffort('codex', { home, fallback: 'max' }), 'max');
    // A rung somebody chose survives a later save that does not mention one.
    saveSub('codex', { refreshToken: 'r-fixture', effort: 'low' }, { home });
    saveSub('codex', { refreshToken: 'r-next' }, { home });
    assert.equal(subEffort('codex', { home, fallback: 'max' }), 'low');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('an effort rung a subscription does not offer is refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const headers = {
    authorization: `Bearer ${agent.token}`,
    'content-type': 'application/json',
  };

  // Antigravity's request body carries no effort field, so `high` is not a
  // level it would send quietly — it is a value with nowhere to go.
  const refused = await agent.fetch('/subs/antigravity/effort', {
    method: 'PUT', headers, body: JSON.stringify({ effort: 'high' }),
  });
  assert.equal(refused.status, 400);
  const body = await refused.json();
  assert.equal(body.error, 'invalid_request');
  assert.match(body.detail, /none/, 'and it says which rungs it does have');

  // The same rung on a subscription that has it is accepted.
  const ok = await agent.fetch('/subs/codex/effort', {
    method: 'PUT', headers, body: JSON.stringify({ effort: 'high' }),
  });
  assert.equal(ok.status, 200);
});

// ---------------------------------------------------------------------------
// Gateway, second pass: the shapes both wires specify and this one was not
// producing — a single JSON document, relayed tool calls on the Responses side,
// and the request parameters that were being dropped or flattened on the way in.

/** A provider that records the ChatRequest it was handed. */
function captureProvider(events = [{ type: 'done', stopReason: 'end_turn' }]) {
  const seen = {};
  return {
    seen,
    provider: {
      name: 'stub', type: 'stub', model: 'stub-model',
      async *stream(req) {
        Object.assign(seen, req);
        for (const event of events) yield event;
      },
      async test() { return { ok: true }; },
    },
  };
}

function post(agent, path, body) {
  return agent.fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${agent.token}`,
    },
    body: JSON.stringify(body),
  });
}

test('a request that did not ask to stream gets one JSON message, not SSE', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'text', text: 'the answer' },
    { type: 'tool_use', id: 'toolu_1', name: 'ls', input: { path: '.' } },
    { type: 'done', stopReason: 'end_turn', usage: { input_tokens: 12, output_tokens: 3 } },
  ]).provider);

  const res = await post(agent, '/v1/messages', {
    model: 'claude-fable-5',
    messages: [{ role: 'user', content: 'hi' }],
  });

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/, 'a document, not an event stream');

  const message = await res.json();
  assert.equal(message.type, 'message');
  assert.equal(message.role, 'assistant');
  // The same blocks the streaming path builds, in the same order.
  assert.equal(message.content[0].type, 'text');
  assert.equal(message.content[0].text, 'the answer');
  assert.equal(message.content[1].type, 'tool_use');
  assert.deepEqual(message.content[1].input, { path: '.' }, 'and the arguments are on the block, not only in a delta');
  assert.equal(message.stop_reason, 'tool_use');
  assert.equal(message.usage.input_tokens, 12);
  assert.equal(message.usage.output_tokens, 3);
});

test('a non-streaming Responses turn is one response object', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'text', text: 'hello' },
    { type: 'done', stopReason: 'end_turn', usage: { prompt_tokens: 7, completion_tokens: 2 } },
  ]).provider);

  const res = await post(agent, '/v1/responses', { model: 'gpt-5.6-luna', input: 'say hello' });
  assert.equal(res.status, 200);
  const response = await res.json();

  assert.equal(response.object, 'response');
  assert.equal(response.status, 'completed');
  const message = response.output.find((item) => item.type === 'message');
  assert.equal(message.content[0].type, 'output_text', 'the part type the deltas already claim');
  assert.deepEqual(message.content[0].annotations, []);
  assert.equal(message.content[0].text, 'hello');
  assert.equal(response.usage.total_tokens, 9);
});

test('a string input is the single user message it is shorthand for', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { seen, provider } = captureProvider();
  withProvider(agent, provider);

  // The quickstart shape. It used to throw `input.map is not a function` after
  // three frames had already been written.
  const res = await post(agent, '/v1/responses', { model: 'gpt-5.6-luna', input: 'write a haiku' });
  assert.equal(res.status, 200);
  assert.deepEqual(seen.messages, [{ role: 'user', content: 'write a haiku' }]);
});

test('every content part survives, and tool traffic arrives as tool traffic', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { seen, provider } = captureProvider();
  withProvider(agent, provider);

  await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna',
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'first' },
          { type: 'input_text', text: 'second' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
        ],
      },
      // What a client sends back after running a call we relayed. These have no
      // role at all; as messages they became empty `user` turns.
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'ls', arguments: '{"path":"."}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'a.js\nb.js' },
    ],
  });

  const [first] = seen.messages;
  assert.equal(first.role, 'user');
  assert.equal(first.content.length, 3, 'all three parts, not just the first');
  assert.deepEqual(first.content[1], { type: 'text', text: 'second' });
  assert.equal(first.content[2].type, 'image');
  assert.equal(first.content[2].mediaType, 'image/png');
  assert.equal(first.content[2].data, 'AAAA', 'the data url is split, not passed through as a url');

  // The call and its result ride with the message rather than becoming turns.
  assert.equal(seen.messages.length, 1, 'no empty user message was invented for the tool items');
  assert.equal(first.items.length, 2);
  assert.deepEqual(first.items[0], {
    type: 'function_call', id: 'fc_1', callId: 'call_1', name: 'ls', arguments: '{"path":"."}',
  });
  assert.equal(first.items[1].type, 'function_call_output');
  assert.equal(first.items[1].callId, 'call_1', 'the id tying the result to its call survives');
  assert.equal(first.items[1].output, 'a.js\nb.js');
});

test('a tool call on the Responses wire is relayed as a function_call item', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'text', text: 'looking' },
    { type: 'tool_use', id: 'fc_9', callId: 'call_9', name: 'read_file', input: { path: 'a.js' }, arguments: '{"path":"a.js"}' },
    { type: 'done', stopReason: 'tool_use' },
  ]).provider);

  const res = await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna',
    stream: true,
    input: 'read a.js',
    tools: [{ type: 'function', name: 'read_file' }],
  });
  const text = await res.text();

  assert.ok(text.includes('response.function_call_arguments.delta'), 'the arguments are streamed');
  assert.ok(text.includes('response.function_call_arguments.done'));
  assert.ok(text.includes('"call_id":"call_9"'), 'with the id the client must send back');
  // A response carrying tool calls is *completed*. `requires_action` is the
  // Assistants API's word for a run waiting on its caller, and this wire has no
  // such status — the client runs the calls and opens a new request with them.
  assert.ok(text.includes('response.completed'), 'the response finishes normally');
  assert.ok(!text.includes('requires_action'), 'not a status this wire has');

  const frames = text.split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line) => JSON.parse(line.slice(6)));
  const done = frames.at(-1).response;
  const call = done.output.find((item) => item.type === 'function_call');
  assert.equal(call.name, 'read_file');
  assert.equal(call.arguments, '{"path":"a.js"}');
  assert.ok(done.output.some((item) => item.type === 'message'), 'the prose is still its own item');
});

test('tool_choice reaches the provider in the contract spelling, from either wire', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { seen, provider } = captureProvider();
  withProvider(agent, provider);

  const tools = [{ name: 'ls' }];
  // Anthropic says it with an object and a type.
  await post(agent, '/v1/messages', {
    model: 'claude-fable-5', messages: [], tools, tool_choice: { type: 'any' },
  });
  assert.equal(seen.toolChoice, 'any');

  await post(agent, '/v1/messages', {
    model: 'claude-fable-5', messages: [], tools, tool_choice: { type: 'tool', name: 'ls' },
  });
  assert.deepEqual(seen.toolChoice, { name: 'ls' });

  // OpenAI says the same things with a bare string, and calls `any` `required`.
  await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna', input: 'x', tools, tool_choice: 'required',
  });
  assert.equal(seen.toolChoice, 'any');

  await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna', input: 'x', tools, tool_choice: { type: 'function', function: { name: 'ls' } },
  });
  assert.deepEqual(seen.toolChoice, { name: 'ls' });

  // And a body that said nothing sends nothing, rather than defaulting to auto
  // on the model's behalf.
  await post(agent, '/v1/messages', { model: 'claude-fable-5', messages: [], tools });
  assert.equal(seen.toolChoice, undefined);
});

test('a thinking budget is carried as the number the client asked for', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { seen, provider } = captureProvider();
  withProvider(agent, provider);

  // 32,000 used to arrive as the string `medium`, which claude.js then turned
  // back into 2,048 — a sixteenth of the request, with nothing reporting it.
  await post(agent, '/v1/messages', {
    model: 'claude-fable-5',
    messages: [],
    thinking: { type: 'enabled', budget_tokens: 32000 },
  });
  assert.equal(seen.thinkingBudget, 32000);
  assert.notEqual(seen.effort, 'medium', 'the rung is no longer invented from the budget');
});

test('a failed Responses turn is a failed response object', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'error', code: 'quota_exhausted', message: 'Quota exceeded for account' },
  ]).provider);

  const res = await post(agent, '/v1/responses', { model: 'gpt-5.6-luna', stream: true, input: 'x' });
  const text = await res.text();
  const failed = text.split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line) => JSON.parse(line.slice(6)))
    .find((frame) => frame.type === 'response.failed');

  // The error rides inside the response the stream opened, so a client tracking
  // that id can close it out rather than receiving a terminal event it cannot
  // attach to anything.
  assert.ok(failed.response, 'the failure carries the response object');
  assert.equal(failed.response.status, 'failed');
  assert.equal(failed.response.object, 'response');
  assert.equal(failed.response.error.message, 'Quota exceeded for account');
  assert.equal(failed.response.error.code, 'quota_exhausted');
  assert.match(failed.response.id, /^resp_/, 'and it is the id the stream opened with');
});

test('a non-streaming failure is an HTTP error rather than a 200 with an error in it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'error', code: 'quota_exhausted', message: 'Quota exceeded for account' },
  ]).provider);

  // Nothing has been written yet on this path, so the status line is still
  // available to say what happened — which SSE gives up by construction.
  const res = await post(agent, '/v1/messages', { model: 'claude-fable-5', messages: [] });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error.message, 'Quota exceeded for account');
});

// ---------------------------------------------------------------------------
// Gateway, third pass: the output array as a list of items in the order they
// were produced, and the statuses the wire actually defines.

test('prose either side of a tool call is two message items, each addressed correctly', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'text', text: 'let me look. ' },
    { type: 'tool_use', id: 'fc_1', callId: 'call_1', name: 'ls', input: {}, arguments: '{}' },
    { type: 'text', text: 'there are two files.' },
    { type: 'done', stopReason: 'end_turn' },
  ]).provider);

  const res = await post(agent, '/v1/responses', { model: 'gpt-5.6-luna', stream: true, input: 'x' });
  const text = await res.text();
  const frames = text.split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));

  const items = frames.at(-1).response.output;
  assert.equal(items.length, 3, 'message, call, message — in the order they happened');
  assert.equal(items[0].type, 'message');
  assert.equal(items[1].type, 'function_call');
  assert.equal(items[2].type, 'message');

  // The second run of prose is its own item rather than being folded into the
  // first, which would put text after the call inside an item written before it.
  assert.equal(items[0].content[0].text, 'let me look. ');
  assert.equal(items[2].content[0].text, 'there are two files.');
  assert.notEqual(items[0].id, items[2].id, 'two items cannot share one identity');

  // And every delta addresses its own item. `output.length - 1` was right only
  // while the message happened to be last, so the trailing text used to be
  // reported against the function call.
  const deltas = frames.filter((f) => f.type === 'response.output_text.delta');
  assert.equal(deltas.length, 2);
  assert.equal(deltas[0].output_index, 0);
  assert.equal(deltas[0].item_id, items[0].id);
  assert.equal(deltas[1].output_index, 2, 'not 1, which is the call');
  assert.equal(deltas[1].item_id, items[2].id);
});

test('a reply cut at the token cap is incomplete, and says why', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, captureProvider([
    { type: 'text', text: 'half a sen' },
    { type: 'done', stopReason: 'max_tokens' },
  ]).provider);

  // Reported as `completed`, a truncated reply looks exactly like one that had
  // said everything it meant to.
  const res = await post(agent, '/v1/responses', { model: 'gpt-5.6-luna', input: 'x' });
  const response = await res.json();
  assert.equal(response.status, 'incomplete');
  assert.deepEqual(response.incomplete_details, { reason: 'max_output_tokens' });
});

test('an image given as a url is passed on as one, not dropped', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { seen, provider } = captureProvider();
  withProvider(agent, provider);

  await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna',
    input: [{
      role: 'user',
      content: [
        { type: 'input_text', text: 'what is this' },
        { type: 'input_image', image_url: 'https://example.com/cat.png' },
      ],
    }],
  });

  const [part] = seen.messages[0].content.filter((p) => p.type === 'image');
  assert.ok(part, 'the image survives rather than being silently discarded');
  assert.equal(part.url, 'https://example.com/cat.png');
  assert.equal(part.data, undefined, 'and nothing here fetched it to inline the bytes');

  // The object form of the same field, which is what a chat-completions-shaped
  // client sends.
  await post(agent, '/v1/responses', {
    model: 'gpt-5.6-luna',
    input: [{ role: 'user', content: [{ type: 'input_image', image_url: { url: 'https://example.com/dog.png' } }] }],
  });
  assert.equal(seen.messages[0].content[0].url, 'https://example.com/dog.png');
});

test('an image url reaches each wire in that wire own shape', async () => {
  // Lifted from the adapters rather than asserted through them: each one is a
  // pure mapping, and the point is that no adapter quietly drops the part.
  const { readFileSync } = await import('node:fs');
  const claudeSrc = readFileSync(new URL('../src/providers/claude.js', import.meta.url), 'utf8');
  const codexSrc = readFileSync(new URL('../src/providers/codex.js', import.meta.url), 'utf8');
  const antigravitySrc = readFileSync(new URL('../src/providers/antigravity.js', import.meta.url), 'utf8');
  const compatSrc = readFileSync(new URL('../src/providers/openai-compat.js', import.meta.url), 'utf8');

  assert.match(claudeSrc, /source: \{ type: 'url', url: part\.url \}/, 'anthropic takes a url source');
  assert.match(codexSrc, /type: 'input_image', image_url: part\.url/, 'the responses wire takes it in the same field');
  assert.match(compatSrc, /image_url: \{ url: part\.url \?\?/, 'chat completions likewise');
  assert.match(antigravitySrc, /fileUri: part\.url/, 'gemini has only fileData for a uri');
});

/**
 * The plans and the windows each one is billed on, as the backend states them.
 *
 * Free and Go are one thirty-day window and nothing else; Plus is a five-hour
 * session window plus a weekly one; Pro x5 and Pro x20 are weekly alone. The
 * old reader had no name for 2592000 and fell through to "Weekly (7-Day)", so
 * a Free account read a weekly bar that reset a month out.
 */
const PLAN_WINDOWS = [
  {
    plan: 'free',
    usage: {
      plan_type: 'free',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: {
          used_percent: 23,
          limit_window_seconds: 2592000,
          reset_after_seconds: 2592000,
          reset_at: 1791502580,
        },
        secondary_window: null,
      },
    },
    expect: [{ name: 'Monthly (30-Day)', bucket: '30-Day Monthly', utilization: '23%', remaining: '77%' }],
  },
  {
    plan: 'go',
    usage: {
      plan_type: 'go',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 0, limit_window_seconds: 2592000, reset_at: 1791502580 },
        secondary_window: null,
      },
    },
    expect: [{ name: 'Monthly (30-Day)', bucket: '30-Day Monthly', utilization: '0%', remaining: '100%' }],
  },
  {
    plan: 'plus',
    usage: {
      plan_type: 'plus',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 40, limit_window_seconds: 18000, reset_at: 1788577082 },
        secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: 1788887208 },
      },
    },
    expect: [
      { name: 'Session (5-Hour)', bucket: '5-Hour Session', utilization: '40%', remaining: '60%' },
      { name: 'Weekly (7-Day)', bucket: '7-Day Weekly', utilization: '12%', remaining: '88%' },
    ],
  },
  {
    plan: 'pro',
    usage: {
      plan_type: 'pro',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 5, limit_window_seconds: 604800, reset_at: 1788887208 },
        secondary_window: null,
      },
    },
    expect: [{ name: 'Weekly (7-Day)', bucket: '7-Day Weekly', utilization: '5%', remaining: '95%' }],
  },
];

for (const { plan, usage, expect } of PLAN_WINDOWS) {
  test(`codex on the ${plan} plan shows the windows that plan actually has`, async () => {
    const { fetchQuota } = await import('../src/subs/codex/api.js');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');

    const testHome = mkdtempSync(join(tmpdir(), `aida-codex-${plan}-`));
    try {
      const quota = await fetchQuota('fake-token', {
        home: testHome,
        deps: {
          fetchImpl: async (url) => (url.includes('wham/usage')
            ? { ok: true, json: async () => usage }
            : { ok: false, status: 404 }),
        },
      });

      assert.deepEqual(
        quota.windows.map((w) => w.name),
        expect.map((e) => e.name),
        `${plan} gets exactly its own windows, in order`,
      );

      for (const want of expect) {
        const win = quota.windows.find((w) => w.name === want.name);
        assert.equal(win.group, 'OpenAI Codex');
        assert.equal(win.utilization, want.utilization);
        assert.equal(win.remaining, want.remaining);
        assert.ok(win.resetTime.startsWith('20'), 'the reset is an ISO timestamp');

        const bucket = quota.buckets.find((b) => b.bucket === want.bucket);
        assert.ok(bucket, `${want.bucket} bucket is present`);
        assert.equal(bucket.utilization, want.utilization);
        assert.equal(bucket.remaining, want.remaining);
      }
    } finally {
      rmSync(testHome, { recursive: true, force: true });
    }
  });
}

test('a thirty-day window is never called weekly, whichever slot it arrives in', async () => {
  const { fetchQuota } = await import('../src/subs/codex/api.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const testHome = mkdtempSync(join(tmpdir(), 'aida-codex-monthly-'));
  try {
    // The same month-long window, this time in the secondary slot — the old
    // reader labelled that one weekly too, by position rather than by length.
    const quota = await fetchQuota('fake-token', {
      home: testHome,
      deps: {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            plan_type: 'free',
            rate_limit: {
              allowed: true,
              primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_at: 1788577082 },
              secondary_window: { used_percent: 8, limit_window_seconds: 2592000, reset_at: 1791502580 },
            },
          }),
        }),
      },
    });

    assert.deepEqual(quota.windows.map((w) => w.name), ['Session (5-Hour)', 'Monthly (30-Day)']);
    assert.ok(
      !quota.windows.some((w) => w.name.includes('7-Day')),
      'nothing here is a seven-day window, so nothing here says so',
    );
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});

test('a window of an unheard-of length is described, not renamed to a familiar one', async () => {
  const { fetchQuota } = await import('../src/subs/codex/api.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const testHome = mkdtempSync(join(tmpdir(), 'aida-codex-odd-'));
  try {
    const quota = await fetchQuota('fake-token', {
      home: testHome,
      deps: {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            plan_type: 'plus',
            rate_limit: {
              allowed: true,
              primary_window: { used_percent: 0, limit_window_seconds: 1209600, reset_at: 1791502580 },
            },
          }),
        }),
      },
    });

    assert.deepEqual(quota.windows.map((w) => w.name), ['Rolling (14-Day)']);
    assert.equal(quota.buckets[0].bucket, '14-Day Rolling');
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});

test('with the endpoint down, a Free account is offered one monthly gauge, not two it lacks', async () => {
  const { fetchQuota } = await import('../src/subs/codex/api.js');
  const { saveSub } = await import('../src/subs/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const testHome = mkdtempSync(join(tmpdir(), 'aida-codex-free-fb-'));
  try {
    // A plan we learned once and no windows to fall back on: the placeholder
    // has to come from the plan, or it invents a session and a weekly limit.
    saveSub('codex', { refreshToken: 't', lastQuota: { planType: 'free', windows: [], buckets: [] } }, { home: testHome });

    const quota = await fetchQuota('fake-token', {
      home: testHome,
      deps: { fetchImpl: async () => ({ ok: false, status: 500 }) },
    });

    assert.deepEqual(quota.windows.map((w) => w.name), ['Monthly (30-Day)']);
    assert.deepEqual(
      quota.buckets.map((b) => b.bucket),
      ['30-Day Monthly', 'Credits Balance', 'Account Status'],
    );
    assert.equal(quota.buckets[2].utilization, 'Plan: FREE');
  } finally {
    rmSync(testHome, { recursive: true, force: true });
  }
});

test('a connected subscription reports a real address or none, never an invented one', () => {
  // Rewritten. This test used to require every connected subscription to state
  // an email containing `@`, which is exactly the assumption that produced the
  // bug: the Claude CLI's credential file carries no email, so the only way to
  // satisfy the assertion without a network call was a hardcoded literal — and
  // a literal satisfies it forever, on every account. Unknown is now allowed;
  // invented is not ([D184](../../SUMMARIZE.md#d184)).
  const subs = createSubs();
  const byId = Object.fromEntries(subs.list().map((s) => [s.id, s]));

  for (const id of ['antigravity', 'codex', 'claude']) {
    const sub = byId[id];
    if (!sub?.connected) continue;
    if (sub.email === null || sub.email === undefined) continue; // not resolved yet
    assert.ok(sub.email.includes('@'), `${id} email should contain @, got ${sub.email}`);
    assert.ok(!sub.email.startsWith('ChatGPT'), `${id} email must not be placeholder ChatGPT (...)`);
    assert.ok(!sub.email.startsWith('Claude ('), `${id} email must not be placeholder Claude (...)`);
  }
});

test('nothing in the agent hardcodes a personal email address', () => {
  // The literal that caused this was one line, and it read like a harmless
  // default. It was not a default: the value it stood in for is never present,
  // so it was the only address the Claude subscription ever reported — the
  // same one on every machine and after every account switch. A real address
  // in source outlives the account it was copied from.
  const root = new URL('../src/', import.meta.url);
  const files = readdirSync(root, { recursive: true })
    .map((f) => String(f).replace(/\\/g, '/'))
    .filter((f) => f.endsWith('.js'));

  const offenders = [];
  for (const rel of files) {
    const text = readFileSync(new URL(rel, root), 'utf8');
    for (const m of text.matchAll(/['"`]([A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[a-z]{2,})['"`]/gi)) {
      if (/@example\.(com|org)$/i.test(m[1])) continue; // documentation and fixtures
      offenders.push(`${rel}: ${m[1]}`);
    }
  }
  assert.deepEqual(offenders, [], 'an address in source is a default that cannot be signed out of');
});

test('an email is stale when it was read from a credential we no longer hold', async () => {
  const { emailIsStale, emailFingerprint } = await import('../src/subs/claude/auth.js');

  // The fingerprint is not the token and cannot be turned back into it: a
  // subscription record is the file that must never carry replayable material.
  const mark = emailFingerprint('token-A');
  assert.equal(typeof mark, 'string');
  assert.equal(mark.length, 16);
  assert.ok(!'token-A'.includes(mark) && !mark.includes('token-A'), 'the mark reveals nothing of the token');
  assert.equal(emailFingerprint('token-A'), mark, 'same credential, same mark');
  assert.notEqual(emailFingerprint('token-B'), mark, 'different credential, different mark');
  assert.equal(emailFingerprint(null), null);
  assert.equal(emailFingerprint(''), null);

  // Fetched with the credential in hand: current.
  assert.equal(emailIsStale({ refreshToken: 'token-A', email: 'a@b.co', emailFrom: mark }), false);

  // The account was switched, so the credential changed. This is the case the
  // old `includes('@')` check could not see, because the wrong address looks
  // exactly as valid as the right one.
  assert.equal(emailIsStale({ refreshToken: 'token-B', email: 'a@b.co', emailFrom: mark }), true);

  // A record written before this field existed re-reads once, then settles.
  assert.equal(emailIsStale({ refreshToken: 'token-A', email: 'a@b.co' }), true);

  // Missing or malformed is still stale, as before.
  assert.equal(emailIsStale({ refreshToken: 'token-A', email: null, emailFrom: mark }), true);
  assert.equal(emailIsStale({ refreshToken: 'token-A', email: 'not-an-email', emailFrom: mark }), true);
  assert.equal(emailIsStale({}), true);
  assert.equal(emailIsStale(null), true);

  // With no credential at all there is nothing to compare against, so the
  // answer is stale rather than a confident yes.
  assert.equal(emailIsStale({ email: 'a@b.co', emailFrom: mark }), true);

  // The access token stands in when there is no refresh token, because that is
  // what the store falls back to when it seeds a record.
  assert.equal(
    emailIsStale({ accessToken: 'token-A', email: 'a@b.co', emailFrom: emailFingerprint('token-A') }),
    false,
  );
});

test('switching accounts re-reads the address instead of relabelling the new one', async () => {
  const { fetchQuota } = await import('../src/subs/claude/api.js');
  const { emailFingerprint } = await import('../src/subs/claude/auth.js');
  const { saveSub, readSub } = await import('../src/subs/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const home = mkdtempSync(join(tmpdir(), 'aida-claude-email-'));
  // The machine's home is already pointed at an empty directory for the whole
  // file — see `machineHome` above. This test is what found that hazard; every
  // fixture here needed it.
  try {
    // Signed in as the first account, address resolved from its credential.
    saveSub('claude', {
      refreshToken: 'token-first',
      email: 'first@account.test',
      emailFrom: emailFingerprint('token-first'),
    }, { home });

    let profileCalls = 0;
    const deps = {
      fetchImpl: async (url) => {
        if (String(url).includes('oauth/profile')) {
          profileCalls += 1;
          return { ok: true, json: async () => ({ account: { email: 'second@account.test' } }) };
        }
        return { ok: true, json: async () => ({ five_hour: { utilization: 1 } }) };
      },
    };

    // Nothing changed yet, so nothing is re-read: the label is not refetched on
    // every call, only when the credential it came from is gone.
    await fetchQuota('access-first', { deps, home });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(profileCalls, 0, 'a current address is not re-fetched');
    assert.equal(readSub('claude', { home }).email, 'first@account.test');

    // Now the person signs in as somebody else. The CLI writes a new token; no
    // part of that file states who it belongs to.
    const rec = readSub('claude', { home });
    saveSub('claude', { ...rec, refreshToken: 'token-second' }, { home });

    await fetchQuota('access-second', { deps, home });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(profileCalls, 1, 'a changed credential is re-read exactly once');
    const after = readSub('claude', { home });
    assert.equal(after.email, 'second@account.test', 'the panel names the account actually signed in');
    assert.equal(after.emailFrom, emailFingerprint('token-second'), 'and remembers which credential said so');

    // And it settles: the next call does not ask again.
    await fetchQuota('access-second', { deps, home });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(profileCalls, 1, 'no re-read once the address matches the credential');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/* ---------- the Claude consent URL, and the code that comes back ---------- */

/**
 * The sign-in leg, which had never been run: the authorize request carried no
 * `state` at all, and Anthropic refuses one that does not — *"Invalid OAuth
 * Request — Missing state parameter"*, before the consent page is drawn.
 */

test('the Claude consent URL carries a state and a PKCE challenge, fresh each time', async () => {
  const { authUrl } = await import('../src/subs/claude/auth.js');
  const redirectUri = 'http://127.0.0.1:8765/subs/claude/callback';

  const first = new URL(authUrl({ redirectUri }));
  const q = first.searchParams;

  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('redirect_uri'), redirectUri);
  // The parameter whose absence is the reported failure.
  assert.ok(q.get('state'), 'a state is sent');
  assert.ok(q.get('state').length >= 40, 'and it is a secret, not a marker');
  // PKCE: the challenge travels, the verifier does not.
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.ok(q.get('code_challenge'), 'a challenge is sent');
  assert.equal(q.has('code_verifier'), false, 'and never the verifier itself');

  // A second Connect is a second sign-in. Reusing a state would mean one
  // callback could answer for a different attempt.
  const second = new URL(authUrl({ redirectUri }));
  assert.notEqual(second.searchParams.get('state'), q.get('state'));
  assert.notEqual(second.searchParams.get('code_challenge'), q.get('code_challenge'));
});

test('a code that comes back with the wrong state is refused before the network', async () => {
  const { authUrl, exchangeCode } = await import('../src/subs/claude/auth.js');
  await withHome(async (home) => {
    const redirectUri = 'http://127.0.0.1:8765/subs/claude/callback';
    const state = new URL(authUrl({ redirectUri })).searchParams.get('state');

    // The callback route is a plain GET on loopback, so a page the user happens
    // to visit can drive one. Without the check it would be redeemed.
    let called = false;
    const deps = { fetchImpl: async () => { called = true; return new Response('{}', { status: 200 }); } };

    await assert.rejects(
      () => exchangeCode({ code: 'c', state: 'not-the-one', redirectUri, home, deps }),
      (err) => err.code === 'oauth_state' && /did not come back with the state/.test(err.message),
    );
    await assert.rejects(
      () => exchangeCode({ code: 'c', redirectUri, home, deps }),
      (err) => err.code === 'oauth_state',
      'and a callback with no state at all is the same refusal',
    );
    assert.equal(called, false, 'no token request was made for either');

    // The real state was consumed by the first attempt, so a replay of the
    // genuine callback is refused too — single use, not merely checked.
    await assert.rejects(
      () => exchangeCode({ code: 'c', state, redirectUri, home, deps }),
      (err) => err.code === 'oauth_state' && /no longer in progress/.test(err.message),
    );
    assert.equal(called, false);
  });
});

test('the exchange sends the verifier for the challenge that went out', async () => {
  const { createHash } = await import('node:crypto');
  const { authUrl, exchangeCode, forgetAccess } = await import('../src/subs/claude/auth.js');
  await withHome(async (home) => {
    const redirectUri = 'http://127.0.0.1:8765/subs/claude/callback';
    const url = new URL(authUrl({ redirectUri }));
    const state = url.searchParams.get('state');
    const challenge = url.searchParams.get('code_challenge');

    let body = null;
    const deps = {
      fetchImpl: async (target, init) => {
        // The profile fetch rides the same stub; only the token call is asserted.
        if (String(target).includes('/oauth/profile')) {
          return new Response(JSON.stringify({ account: { email: 'me@example.com' } }), { status: 200 });
        }
        body = JSON.parse(init.body);
        return new Response(JSON.stringify({ access_token: 'a-tok', refresh_token: 'r-tok', expires_in: 3600 }), { status: 200 });
      },
    };

    const out = await exchangeCode({ code: 'the-code', state, redirectUri, home, deps });
    forgetAccess({ home });

    assert.equal(body.grant_type, 'authorization_code');
    assert.equal(body.code, 'the-code');
    assert.equal(body.state, state, 'the state is echoed to the token endpoint too');
    // The proof the two halves are one pair: the verifier that was kept hashes
    // to the challenge that was sent. A mismatch here is a flow that authorizes
    // and then fails to redeem, which is the harder failure to read.
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);

    assert.equal(out.email, 'me@example.com');
    assert.equal(readSub('claude', { home }).refreshToken, 'r-tok');
  });
});

test('the callback page states a rejected state, and escapes the id it echoes', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // Nothing in flight: the page says so, rather than reporting a token exchange
  // that was never attempted.
  const cold = await agent.fetch('/subs/claude/callback?code=c&state=forged');
  assert.equal(cold.status, 400);
  assert.match(await cold.text(), /no longer in progress/);

  // And with a sign-in genuinely under way, a code arriving under a state this
  // agent did not mint is named as that — "try again" is not the fix for it.
  const { authUrl } = await import('../src/subs/claude/auth.js');
  authUrl({ redirectUri: 'http://127.0.0.1:8765/subs/claude/callback' });
  const forged = await agent.fetch('/subs/claude/callback?code=c&state=forged');
  assert.equal(forged.status, 400);
  assert.match(await forged.text(), /state it was started with/);

  // The id is a path segment off a URL anyone can hand the browser, and it is
  // echoed into the page. Escaped, so a link cannot choose the script that runs
  // on the agent's own origin.
  const xss = await agent.fetch(`/subs/${encodeURIComponent('<script>x</script>')}/callback?code=c`);
  const page = await xss.text();
  assert.equal(page.includes('<script>x</script>'), false, 'not as markup');
  assert.match(page, /&lt;script&gt;/, 'as text');
});

test('Claude redirects to the loopback shape its own client uses, and the agent serves it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { authUrl, REDIRECT } = await import('../src/subs/claude/auth.js');

  // `localhost` and a bare `/callback`, not `127.0.0.1/subs/claude/callback`.
  // A registration that pins a loopback shape rejects anything else, and it
  // rejects it at the consent page — after the click, before the account.
  assert.deepEqual(REDIRECT, { host: 'localhost', path: '/callback' });

  // The route the provider will come back to exists, and it is Claude's: only
  // Claude checks state, so a forged one reaching that check is the proof.
  authUrl({ redirectUri: `http://${REDIRECT.host}:8765${REDIRECT.path}` });
  const back = await agent.fetch(`${REDIRECT.path}?code=c&state=forged`);
  assert.equal(back.status, 400);
  assert.match(await back.text(), /state it was started with/);

  // It is public, like the other callback: the provider's redirect carries no
  // bearer token, and the agent's own token is not in that browser.
  assert.notEqual(back.status, 401);

  // And nothing else moved: a subscription that states no shape still gets the
  // per-id path under `127.0.0.1`.
  const listed = await (await agent.fetch('/subs', { headers: { authorization: `Bearer ${agent.token}` } })).json();
  assert.match(listed.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/subs\/antigravity\/callback$/);
});

test('the Claude consent URL is the one the installed client would send', async () => {
  const { authUrl } = await import('../src/subs/claude/auth.js');
  const { claudeConfig } = await import('../src/subs/claude/constants.js');
  const c = claudeConfig();
  const url = new URL(authUrl({ redirectUri: 'http://localhost:8765/callback' }));

  // Every one of these was wrong when it was a copy kept in this repo: a client
  // id whose second half did not match, `claude.ai/oauth/authorize` for an
  // endpoint that moved to `claude.com/cai/`, and the OIDC scope trio for a
  // flow that speaks `user:*`.
  assert.equal(`${url.origin}${url.pathname}`, c.authUrl);
  assert.equal(url.searchParams.get('client_id'), c.clientId);
  assert.equal(url.searchParams.get('scope'), c.scopes.join(' '));
  assert.match(url.searchParams.get('scope'), /\buser:inference\b/);
  assert.doesNotMatch(url.searchParams.get('scope'), /\bopenid\b/);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('state'));
});

/* ---------- the address a fresh sign-in leaves on the card ---------- */

/**
 * One sign-in, driven through the real `exchangeCode`.
 *
 * `profile` is what `https://api.anthropic.com/api/oauth/profile` answers: an
 * address, or `null` for a call that does not come back — which is the case the
 * card was going blank on.
 */
async function connectClaude({ home, profile, expiresIn = 3600, refreshToken = 'r-tok' }) {
  const { authUrl, exchangeCode } = await import('../src/subs/claude/auth.js');
  const redirectUri = 'http://127.0.0.1:8765/subs/claude/callback';
  const state = new URL(authUrl({ redirectUri })).searchParams.get('state');
  const deps = {
    fetchImpl: async (target) => {
      if (String(target).includes('/oauth/profile')) {
        return profile
          ? new Response(JSON.stringify({ account: { email: profile } }), { status: 200 })
          : new Response('nope', { status: 500 });
      }
      return new Response(JSON.stringify({
        access_token: `a-${refreshToken}`,
        refresh_token: refreshToken,
        expires_in: expiresIn,
      }), { status: 200 });
    },
  };
  return exchangeCode({ code: 'the-code', state, redirectUri, home, deps });
}

test('a sign-in whose profile call fails keeps the address, and says it is unchecked', async () => {
  const { emailIsStale, forgetAccess } = await import('../src/subs/claude/auth.js');
  await withHome(async (home) => {
    // The card was already naming an account, from a sign-in that did answer.
    await connectClaude({ home, profile: 'me@example.com', refreshToken: 'first' });
    assert.equal(readSub('claude', { home }).email, 'me@example.com');
    forgetAccess({ home });

    // Sign in again, and this time the profile endpoint does not answer. The
    // address used to be replaced with `null` here — `saveSub` reads a stated
    // null as a decision — and the card went back to saying only "Connected".
    const out = await connectClaude({ home, profile: null, refreshToken: 'second' });
    const stored = readSub('claude', { home });
    assert.equal(stored.email, 'me@example.com', 'the address survives an unanswered profile call');
    assert.equal(out.email, 'me@example.com', 'and the callback route is told the same thing');

    // Kept, but not vouched for: nothing claims this address was read with the
    // credential now in hand, which is the whole of what makes it repairable.
    assert.equal(stored.emailFrom, null, 'the address is not fingerprinted against a credential it was not read with');
    assert.equal(emailIsStale(stored), true, 'so the next use of this credential re-reads it');
  });
});

test('an unchecked address is replaced the next time the credential is used', async () => {
  const { accessToken, emailIsStale, forgetAccess, emailFingerprint } = await import('../src/subs/claude/auth.js');
  await withHome(async (home) => {
    await connectClaude({ home, profile: 'me@example.com', refreshToken: 'first' });
    forgetAccess({ home });
    await connectClaude({ home, profile: null, refreshToken: 'second' });

    // Somebody else signed in, and the profile endpoint is answering again.
    // D184's guarantee is that the card cannot go on naming the wrong account —
    // this is that guarantee arriving one token use later instead of never.
    const deps = {
      fetchImpl: async (target) => (String(target).includes('/oauth/profile')
        ? new Response(JSON.stringify({ account: { email: 'someone-else@example.com' } }), { status: 200 })
        : new Response(JSON.stringify({ access_token: 'a-third', expires_in: 3600 }), { status: 200 })),
    };
    await accessToken({ home, deps, forceRefresh: true });

    const stored = readSub('claude', { home });
    assert.equal(stored.email, 'someone-else@example.com', 'the account that is actually signed in');
    assert.equal(stored.emailFrom, emailFingerprint(stored.refreshToken || stored.accessToken));
    assert.equal(emailIsStale(stored), false, 'and it settles rather than re-reading forever');
  });
});

test('an unchecked address leaves the token cache empty, which is what makes the repair happen', async () => {
  const { accessToken, forgetAccess } = await import('../src/subs/claude/auth.js');
  const { saveSub } = await import('../src/subs/store.js');

  // A cache hit returns before `accessToken` reaches the staleness check, and
  // this cache lasts an hour — so caching an unconfirmed sign-in is an hour of
  // a card that cannot fix itself. Observed by changing the record underneath:
  // a cached token ignores the file, an uncached one reads it.
  await withHome(async (home) => {
    await connectClaude({ home, profile: 'me@example.com', refreshToken: 'first' });
    saveSub('claude', { refreshToken: 'first', accessToken: 'moved-on' }, { home });
    assert.equal(await accessToken({ home }), 'a-first', 'a confirmed sign-in is cached');
  });

  await withHome(async (home) => {
    forgetAccess({ home });
    await connectClaude({ home, profile: null, refreshToken: 'first' });
    saveSub('claude', { refreshToken: 'first', accessToken: 'moved-on' }, { home });
    assert.equal(await accessToken({ home }), 'moved-on', 'an unconfirmed one goes back to the record');
  });
});

test('a fresh grant carries its own expiry, not the last sign-in own', async () => {
  await withHome(async (home) => {
    // `saveSub` keeps a prior record's fields, and `exchangeCode` did not state
    // an expiry — so a new token inherited the previous sign-in's deadline and
    // read as expired or as good for an hour depending only on when that one
    // was minted.
    await connectClaude({ home, profile: 'me@example.com', refreshToken: 'first', expiresIn: 1 });
    const stale = readSub('claude', { home }).expiresAt;

    await connectClaude({ home, profile: 'me@example.com', refreshToken: 'second', expiresIn: 3600 });
    const fresh = readSub('claude', { home }).expiresAt;

    assert.ok(fresh > stale, 'the new deadline is the new grant own');
    assert.ok(fresh > Date.now() + 3_000_000, 'and it is roughly an hour out, not one second');
  });
});

test('claude asks for prompt caching, leaves a full set of breakpoints alone, and reports cache usage', async (t) => {
  const { createClaudeSubProvider } = await import('../src/providers/claude.js');
  const originalFetch = globalThis.fetch;
  const sent = [];
  try {
    globalThis.fetch = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      const sse = [
        { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 900 } } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3, cache_creation_input_tokens: 40 } },
        { type: 'message_stop' },
      ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    {
      const claude = createClaudeSubProvider(signedInClaude(t));

      let done;
      for await (const ev of claude.stream({ messages: [{ role: 'user', content: 'hi' }] })) {
        if (ev.type === 'done') done = ev;
      }
      assert.deepEqual(sent[0].cache_control, { type: 'ephemeral' });
      assert.equal(done.usage.cache_read_input_tokens, 900);
      assert.equal(done.usage.cache_creation_input_tokens, 40);
      // The prompt's size is all of it: the context meter and auto-compaction
      // read `prompt_tokens`, and the uncached 10 alone would read as empty.
      assert.equal(done.usage.prompt_tokens, 10 + 40 + 900);
      // Anthropic's own field keeps Anthropic's meaning, for the gateway.
      assert.equal(done.usage.input_tokens, 10);

      // A caller that placed its own breakpoints keeps them, and one that used
      // all four is not given a fifth.
      const mark = { type: 'ephemeral' };
      const system = [1, 2, 3].map((i) => ({ type: 'text', text: `s${i}`, cache_control: mark }));
      const messages = [{ role: 'user', content: [{ type: 'text', text: 'hi', cache_control: mark }] }];
      for await (const _ of claude.stream({ system, messages })) {}
      assert.equal(sent[1].cache_control, undefined);
      assert.deepEqual(sent[1].messages[0].content[0].cache_control, mark);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a model\'s own rung (D533): ahead of the account\'s, behind the conversation\'s and a configured one, said per ticked model', async (t) => {
  const { setSubEffort } = await import('../src/subs/store.js');
  const codexCfg = signedInCodex(t);
  const home = codexCfg.config.home;
  setSubModels('codex', ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-luna'], { home });
  setSubEffort('codex', 'low', { home, fallback: 'max' });
  const codex = createCodexProvider(codexCfg);
  assert.equal(codex.describe({ model: 'gpt-6.1-sol' }).effort, 'high', 'sol at its own');
  assert.equal(codex.describe({ model: 'gpt-6-luna' }).effort, 'max', 'luna at its own');
  assert.equal(codex.describe({ model: 'gpt-6.2-astra' }).effort, 'low', 'astra at the account\'s');
  assert.equal(codex.describe({ model: 'gpt-6.1-sol', effort: 'medium' }).effort, 'medium', 'the conversation\'s wins');
  assert.deepEqual(codex.options.byModel, {
    'gpt-6.1-sol': { efforts: codex.options.efforts, effort: 'high' },
    'gpt-6-luna': { efforts: codex.options.efforts, effort: 'max' },
  });
  assert.equal(codex.options.effort, 'low');
  const pinned = createCodexProvider({ config: { home, effort: 'medium' } });
  assert.equal(pinned.describe({ model: 'gpt-6-luna' }).effort, 'medium', 'a configured rung is the provider\'s choice');
  assert.equal(pinned.options.byModel['gpt-6-luna'].effort, 'medium', 'and the control says what a turn sends');

  const claudeCfg = signedInClaude(t);
  setSubModels('claude', ['claude-opus-5-5', 'claude-sonnet-5-5'], { home: claudeCfg.config.home });
  setSubEffort('claude', 'medium', { home: claudeCfg.config.home, fallback: 'high' });
  const claude = createClaudeSubProvider(claudeCfg);
  assert.equal(claude.describe({ model: 'claude-opus-5-5' }).effort, 'high');
  assert.equal(claude.describe({ model: 'claude-sonnet-5-5' }).effort, 'medium');
  assert.deepEqual(Object.keys(claude.options.byModel), ['claude-opus-5-5']);
  assert.equal(claude.options.byModel['claude-opus-5-5'].effort, 'high');
});
