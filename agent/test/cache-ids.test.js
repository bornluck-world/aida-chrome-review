import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { cacheIdsOf, cacheIdNote, promptCacheKeyFor, trajectoryIdFor } from '../src/sessions/keys.js';

/**
 * D585: the ids a conversation's requests go out under, as sent — shown in
 * Settings → Cache beside Renew (moved there from the name row), and first
 * among Overview's parameters with the conversation's own id.
 */

const ID = 'c-mxb0aaaa-test';

test('each provider\'s ids as its requests send them: stored, else derived; none for one that sends none', () => {
  const bare = { id: ID };
  // Codex, an OpenAI key: the stored key, else the one the adapter derives.
  assert.deepEqual(cacheIdsOf(bare, { type: 'codex' }), [{ field: 'promptCacheKey', label: 'prompt_cache_key', value: promptCacheKeyFor(ID) }]);
  assert.equal(cacheIdsOf({ id: ID, promptCacheKey: 'k-own' }, { type: 'codex-key' })[0].value, 'k-own');
  // Antigravity: the trajectory id, stored or derived.
  assert.deepEqual(cacheIdsOf(bare, { type: 'antigravity' }), [{ field: 'trajectoryId', label: 'trajectory_id', value: trajectoryIdFor(ID) }]);
  assert.equal(cacheIdsOf({ id: ID, trajectoryId: 't-own' }, { type: 'antigravity-cli' })[0].value, 't-own');
  // agy: its own conversation id; the derived one means none yet.
  assert.deepEqual(cacheIdsOf({ id: ID, trajectoryId: trajectoryIdFor(ID) }, { type: 'agy' }), [{ field: 'trajectoryId', label: 'agy conversation', value: null }]);
  assert.equal(cacheIdsOf({ id: ID, trajectoryId: 'agy-conv-1' }, { type: 'agy' })[0].value, 'agy-conv-1');
  // OpenRouter, by key or address: its session id, else the conversation's id.
  assert.deepEqual(cacheIdsOf(bare, { type: 'openrouter-key' }), [{ field: 'routerSessionId', label: 'session_id', value: ID }]);
  assert.equal(cacheIdsOf({ id: ID, routerSessionId: 'r-own' }, { type: 'openai-compat', isOpenRouter: true })[0].value, 'r-own');
  // An endpoint whose custom headers send one (D527): named as a header.
  assert.deepEqual(cacheIdsOf({ id: ID, promptCacheKey: 'k-own' }, { type: 'openai-compat', headerKeys: ['promptCacheKey', 'id'] }),
    [{ field: 'promptCacheKey', label: 'promptCacheKey (header)', value: 'k-own' }]);
  // None: and what is said instead.
  for (const type of ['claude', 'anthropic', 'gemini-key', 'openai-compat', 'local']) assert.deepEqual(cacheIdsOf(bare, { type }), [], type);
  assert.equal(cacheIdNote({ type: 'claude' }), 'none sent — Claude caches by prefix');
  assert.equal(cacheIdNote({ type: 'gemini-key' }), 'none sent — Google caches by prefix (implicit)');
  assert.equal(cacheIdNote({ type: 'antigravity' }), 'none sent', 'the subscription is not told so');
  assert.equal(cacheIdNote(null), null);
  assert.deepEqual(cacheIdsOf(null, { type: 'codex' }), []);
  assert.deepEqual(cacheIdsOf(bare, null), []);
});

function providers(agent) {
  const make = (name, type) => ({
    name, type, model: `${name}-1`, models: [`${name}-1`], supportsTools: true,
    describe: (asked) => ({ model: asked?.model ?? `${name}-1`, effort: null, cache: 'none', stream: true }),
    async *stream() { yield { type: 'text', text: 'ok' }; yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  });
  const list = [make('codex', 'codex'), make('claude', 'claude')];
  agent.ctx.providers = {
    size: list.length,
    default: list[0],
    resolve: (name) => {
      const found = list.find((p) => p.name === (name ?? 'codex'));
      if (!found) throw new ProviderError('unknown_provider', 'no');
      return found;
    },
    all: () => list,
    list: () => list.map((p) => ({ name: p.name, type: p.type, model: p.model, ok: true })),
  };
}

test('Settings reads them with its media, and reads the new one after Renew; Overview lists them first', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  providers(agent);
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const s = agent.ctx.sessions.create({ title: 'x' });
  agent.ctx.sessions.update(s.id, { provider: 'codex', model: 'codex-1' });
  const media = async () => (await (await agent.fetch(`/sessions/${s.id}/media`, { headers: auth })).json()).cache;

  const before = await media();
  assert.deepEqual(before, { ids: [{ field: 'promptCacheKey', label: 'prompt_cache_key', value: agent.ctx.sessions.get(s.id).promptCacheKey }], note: 'none sent' });
  const renewed = await (await agent.fetch(`/sessions/${s.id}/renew`, { method: 'POST', headers: auth, body: JSON.stringify({ provider: 'codex' }) })).json();
  const after = await media();
  assert.equal(after.ids[0].value, renewed.value);
  assert.notEqual(after.ids[0].value, before.ids[0].value);

  const preview = async (provider) => (await (await agent.fetch('/chat/preview', { method: 'POST', headers: auth, body: JSON.stringify({ provider, sessionId: s.id }) })).json()).parameters;
  const p = await preview('codex');
  assert.deepEqual(Object.keys(p).slice(0, 3), ['conversation', 'cacheIds', 'cacheIdNote'], 'first among the parameters');
  assert.equal(p.conversation, s.id);
  assert.deepEqual(p.cacheIds, after.ids);
  const c = await preview('claude');
  assert.deepEqual(c.cacheIds, []);
  assert.equal(c.cacheIdNote, 'none sent — Claude caches by prefix');

  agent.ctx.sessions.update(s.id, { provider: 'claude', model: 'claude-1' });
  assert.deepEqual(await media(), { ids: [], note: 'none sent — Claude caches by prefix' });
});

test('the panel lays them out: Overview\'s first lines, Settings → Cache with Renew', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const fn = (name) => {
    const at = js.indexOf(`function ${name}(`);
    return js.slice(at, js.indexOf('\n}\n', at) + 2);
  };
  const parameterLines = new Function(`${fn('parameterLines')}; return parameterLines;`)();
  const lines = (p) => parameterLines({ model: 'm', ...p }).split('\n').slice(0, 3);
  assert.deepEqual(lines({ conversation: ID, cacheIds: [{ label: 'prompt_cache_key', value: 'k-1' }] }), [`conversation: ${ID}`, 'cache id: prompt_cache_key k-1', 'model: m']);
  assert.deepEqual(lines({ conversation: ID, cacheIds: [], cacheIdNote: 'none sent — Claude caches by prefix' }), [`conversation: ${ID}`, 'cache id: none sent — Claude caches by prefix', 'model: m']);
  assert.deepEqual(lines({ conversation: ID, cacheIds: [{ label: 'agy conversation', value: null }] }).slice(1, 2), ['cache id: agy conversation none yet — the next turn starts one']);
  assert.equal(parameterLines({ model: 'm' }).split('\n')[0], 'model: m', 'no conversation: as before');

  const render = fn('renderCacheIds');
  assert.match(render, /chatMedia\?\.id === session\?\.id \? chatMedia\?\.cache : null/, 'only this conversation\'s');
  assert.match(fn('renderChatSettings'), /^function renderChatSettings\(\) \{\n {2}renderCacheIds\(\);\n {2}syncRenew\(\);/);
  // Renew reads the new id back, and Overview's too.
  assert.match(js, /flash\(button, 'Renewed'\);\n {2}\/\/ The new id, read back as it will be sent \(D585\)\.\n {2}await loadChatMedia\(\);\n {2}if \(overviewOpen\(\)\) refreshSentBody\(\);/);
  // What Renew does is said under it, not only on hover.
  assert.match(fn('syncRenew'), /note\.textContent = button\.title;/);
});
