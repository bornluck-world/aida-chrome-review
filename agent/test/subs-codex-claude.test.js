import test from 'node:test';
import assert from 'node:assert/strict';

import { createSubs } from '../src/subs/index.js';
import { readSub, subStatus, subSelection } from '../src/subs/store.js';
import { fetchModels as fetchCodexModels } from '../src/subs/codex/api.js';
import { fetchModels as fetchClaudeModels } from '../src/subs/claude/api.js';
import { startTestAgent } from './helpers.js';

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

test('connected subscriptions report user emails rather than placeholder strings', () => {
  const subs = createSubs();
  const list = subs.list();
  const byId = Object.fromEntries(list.map((s) => [s.id, s]));

  for (const id of ['antigravity', 'codex', 'claude']) {
    const sub = byId[id];
    if (sub && sub.connected) {
      assert.ok(sub.email && sub.email.includes('@'), `${id} email should contain @, got ${sub.email}`);
      assert.ok(!sub.email.startsWith('ChatGPT'), `${id} email must not be placeholder ChatGPT (...)`);
      assert.ok(!sub.email.startsWith('Claude ('), `${id} email must not be placeholder Claude (...)`);
    }
  }
});

test('codex and claude api fetchModels return models with limits', async () => {
  const codex = await fetchCodexModels('dummy-token');
  assert.ok(codex.models.includes('gpt-5.6-sol'), 'codex includes gpt-5.6-sol');
  assert.ok(codex.models.includes('gpt-5.6-terra'), 'codex includes gpt-5.6-terra');
  assert.ok(codex.models.includes('gpt-5.6-luna'), 'codex includes gpt-5.6-luna');
  assert.ok(!codex.models.includes('sol'), 'codex does not include sol alias');
  assert.ok(!codex.models.includes('terra'), 'codex does not include terra alias');
  assert.ok(!codex.models.includes('luna'), 'codex does not include luna alias');
  assert.ok(codex.models.includes('gpt-5.6-turbo'), 'codex includes gpt-5.6-turbo');
  assert.equal(codex.limits['gpt-5.6-sol'].contextTokens, 1050000);
  assert.equal(codex.limits['gpt-5.6-sol'].maxOutputTokens, 128000);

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

  // Test /v1/messages (Claude Code wire)
  const msgRes = await agent.fetch('/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-high',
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-high',
      input: [{ role: 'user', content: 'Say hello' }],
    }),
  });
  assert.equal(respRes.status, 200);
  const respText = await respRes.text();
  assert.ok(respText.includes('response.created'), 'contains response.created');
  assert.ok(respText.includes('[DONE]'), 'contains [DONE]');
});

test('sub effort can be set, read, and configured via PUT /subs/:id/effort', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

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

  const quota = await fetchQuota('fake-token', { deps: mockDeps });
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

