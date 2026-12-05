import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { RENEWED_BY_TYPE, freshKey, isUuid, renewableFor, renewableKey, routerSessionIdFor } from '../src/sessions/keys.js';

/**
 * Renew (D500): a new trajectory id for an Antigravity chat, a new prompt
 * cache key for a Codex or OpenAI-key chat, by the type of the provider the
 * chat is on; nothing for a provider that sends neither.
 */

test('a fresh id is the shape the derived one is, and new each time', () => {
  const t1 = freshKey('trajectoryId');
  assert.ok(isUuid(t1, 4));
  assert.notEqual(t1, freshKey('trajectoryId'));
  const at = Date.UTC(2026, 10, 27);
  const k = freshKey('promptCacheKey', at);
  assert.ok(isUuid(k, 7));
  assert.equal(parseInt(k.replace(/-/g, '').slice(0, 12), 16), at, 'a UUIDv7 stamped now');
  assert.notEqual(k, freshKey('promptCacheKey', at));
  assert.equal(freshKey('title'), null);

  assert.equal(renewableKey('antigravity'), 'trajectoryId');
  assert.equal(renewableKey('antigravity-cli'), 'trajectoryId');
  assert.equal(renewableKey('codex'), 'promptCacheKey');
  assert.equal(renewableKey('codex-key'), 'promptCacheKey');
  assert.equal(renewableKey('openrouter-key'), 'routerSessionId', 'D501');
  assert.ok(isUuid(freshKey('routerSessionId'), 4));
  for (const type of ['gemini-key', 'claude', 'anthropic', 'openai-compat', 'local', 'toString', undefined]) {
    assert.equal(renewableKey(type), null, String(type));
  }
  // An API endpoint goes by whether it is OpenRouter (D501).
  assert.equal(renewableFor({ type: 'openai-compat', isOpenRouter: true }), 'routerSessionId');
  assert.equal(renewableFor({ type: 'openai-compat', isOpenRouter: false }), null);
  assert.equal(renewableFor({ type: 'codex' }), 'promptCacheKey');
  assert.equal(renewableFor(null), null);
});

test('the route renews the id the chat\'s provider sends, keeps the other, and refuses one that sends neither', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const types = { 'antigravity-cli-2': 'antigravity-cli', codex: 'codex', 'my-endpoint': 'openai-compat', 'or-endpoint': 'openai-compat', 'my-openrouter': 'openrouter-key' };
  agent.ctx.providers = {
    size: 5,
    resolve: (name) => {
      if (!types[name]) throw new ProviderError('unknown_provider', 'no');
      return { name, type: types[name], ...(name === 'or-endpoint' ? { isOpenRouter: true } : {}) };
    },
    list: () => [],
  };
  const s = agent.ctx.sessions.create({ title: 'x' });
  const before = { ...agent.ctx.sessions.get(s.id) };
  const renew = (provider, id = s.id) => agent.fetch(`/sessions/${id}/renew`, { method: 'POST', headers: auth, body: JSON.stringify({ provider }) });

  const a = await renew('antigravity-cli-2');
  assert.equal(a.status, 200);
  const got = await a.json();
  assert.equal(got.renewed, 'trajectoryId');
  let now = agent.ctx.sessions.get(s.id);
  assert.equal(now.trajectoryId, got.value);
  assert.notEqual(now.trajectoryId, before.trajectoryId);
  assert.ok(isUuid(now.trajectoryId, 4));
  assert.equal(now.promptCacheKey, before.promptCacheKey, 'the other id is kept');
  assert.equal(now.metaAt, before.metaAt, 'not a setting');
  assert.equal(now.at, before.at, 'not a line');
  const onDisk = JSON.parse(readFileSync(`${agent.ctx.config.home}/sessions/${s.id}.json`, 'utf8'));
  assert.equal(onDisk.trajectoryId, got.value, 'written');

  // ensureKeys, at the next turn, keeps it.
  assert.equal(agent.ctx.sessions.ensureKeys(s.id).trajectoryId, got.value);

  const c = await (await renew('codex')).json();
  assert.equal(c.renewed, 'promptCacheKey');
  now = agent.ctx.sessions.get(s.id);
  assert.ok(isUuid(now.promptCacheKey, 7));
  assert.notEqual(now.promptCacheKey, before.promptCacheKey);
  assert.equal(now.trajectoryId, got.value);

  // OpenRouter (D501): by its key, and an endpoint at its address.
  // Made with one from D527, the same one every time; Renew draws another.
  assert.equal(now.routerSessionId, routerSessionIdFor(s.id), 'a new conversation is made with its OpenRouter session id (D527)');
  const or1 = await (await renew('my-openrouter')).json();
  assert.equal(or1.renewed, 'routerSessionId');
  assert.equal(agent.ctx.sessions.get(s.id).routerSessionId, or1.value);
  const or2 = await (await renew('or-endpoint')).json();
  assert.equal(or2.renewed, 'routerSessionId');
  assert.notEqual(or2.value, or1.value);
  assert.equal(agent.ctx.sessions.get(s.id).promptCacheKey, now.promptCacheKey, 'the others kept');

  const api = await renew('my-endpoint');
  assert.equal(api.status, 409);
  assert.match((await api.json()).detail, /sends no conversation id/);
  assert.equal((await renew('nobody')).status, 400);
  assert.equal((await renew('')).status, 400);
  assert.equal((await renew('codex', 'bad id')).status, 400);
  assert.equal((await renew('codex', 'c-zzzzzzzz-0000')).status, 404);
  assert.equal((await agent.fetch(`/sessions/${s.id}/renew`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 401);
});

test('the panel: Renew in Settings → Cache (D585; was between the name and the arrow), its map the agent\'s, wired to the agent', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  const pick = html.slice(html.indexOf('<div class="session-pick">'), html.indexOf('id="chatSession"'));
  assert.doesNotMatch(pick, /sessionRenew/, 'no longer beside the name');
  const cache = html.indexOf('id="settingsCache"');
  const renew = html.indexOf('id="sessionRenew"');
  assert.ok(html.indexOf('id="chatSettingsPanel"') < cache && cache < renew && renew < html.indexOf('id="settingsImage"'), 'first in Settings, in its Cache block');

  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('const RENEWED_BY_TYPE = {');
  const map = new Function(`return ${panelJs.slice(at + 'const RENEWED_BY_TYPE = '.length, panelJs.indexOf('};', at) + 1)};`)();
  assert.deepEqual(map, { ...RENEWED_BY_TYPE });
  assert.match(panelJs, /else if \(item\?\.openRouter === true\) fields\.add\('routerSessionId'\);/, 'an OpenRouter endpoint too (D501)');
  assert.match(panelJs, /send\(MSG\.SESSION_RENEW, \{ id: session\.id, provider: selectedProvider \}\)/);
  assert.match(panelJs, /syncRenew\(\);\n\n {2}const del = el\('sessionDelete'\);/, 'kept in step with the picker');

  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  assert.match(messages, /SESSION_RENEW: 'aida\/sessionRenew',/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.SESSION_RENEW\]: \(\{ id, provider \}\) => agent\.renewSessionKey\(id, provider\),/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /request\(`\/sessions\/\$\{encodeURIComponent\(id\)\}\/renew`, \{ method: 'POST', body: \{ provider \} \}\)/);
});

test('a turn sends the renewed OpenRouter session id; the list says which providers are OpenRouter (D501)', () => {
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /routerSessionId: session\?\.routerSessionId \?\? null,/);
  const index = readFileSync(new URL('../src/providers/index.js', import.meta.url), 'utf8');
  assert.match(index, /\.\.\.\(p\.isOpenRouter === true \? \{ openRouter: true \} : \{\}\),/);
  const key = readFileSync(new URL('../src/providers/openrouter-key.js', import.meta.url), 'utf8');
  assert.match(key, /isOpenRouter: true,/);
});
