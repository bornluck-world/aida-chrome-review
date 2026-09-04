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
  assert.ok(codex.models.includes('sol'), 'codex includes sol alias');
  assert.ok(codex.models.includes('terra'), 'codex includes terra alias');
  assert.ok(codex.models.includes('luna'), 'codex includes luna alias');
  assert.ok(codex.models.includes('gpt-5.6-turbo'), 'codex includes gpt-5.6-turbo');
  assert.equal(codex.limits['gpt-5.6-sol'].contextTokens, 1050000);
  assert.equal(codex.limits['gpt-5.6-sol'].maxOutputTokens, 128000);

  const claude = await fetchClaudeModels('dummy-token');
  assert.ok(claude.models.includes('claude-fable-5-1'), 'claude includes claude-fable-5-1');
  assert.ok(claude.models.includes('fable'), 'claude includes fable alias');
  assert.ok(claude.models.includes('claude-5-opus'), 'claude includes claude-5-opus');
  assert.ok(claude.models.includes('opus'), 'claude includes opus alias');
  assert.ok(claude.models.includes('claude-5-sonnet'), 'claude includes claude-5-sonnet');
  assert.ok(claude.models.includes('sonnet'), 'claude includes sonnet alias');
  assert.ok(claude.models.includes('claude-4-5-haiku'), 'claude includes claude-4-5-haiku');
  assert.ok(claude.models.includes('haiku'), 'claude includes haiku alias');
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
