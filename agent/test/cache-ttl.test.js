import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionMeta } from '../src/sessions/meta.js';
import { readFileSync } from 'node:fs';

import { schedulerAgent } from './scheduler-kit.js';

/**
 * Claude's cache length per conversation (D306): stored as `cacheTtl`, sent
 * only to a provider that offers it and is the conversation's own, and chosen
 * from a dropdown beside the rung. The wire itself is in `cache-order.test.js`.
 */

/** A provider that offers the hour, and records what each turn was given. */
function ttlProvider({ name = 'claude', offers = true } = {}) {
  const seen = [];
  return {
    seen,
    name,
    type: 'stub',
    model: 'claude-opus-5',
    supportsTools: true,
    options: offers ? { cacheTtls: ['5m', '1h'] } : {},
    describe: (asked = {}) => ({ model: asked.model ?? 'claude-opus-5', cache: `ephemeral ${asked.cacheTtl ?? '5m'}` }),
    async *stream(args) {
      seen.push(args.cacheTtl ?? null);
      yield { type: 'text', text: 'ok' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

const patch = (kit, id, body) => kit.agent.fetch(`/sessions/${id}`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${kit.agent.token}` },
  body: JSON.stringify(body),
});

test('stored per conversation, "5m" kept as null, anything else refused, and carried in its meta', async (t) => {
  const kit = await schedulerAgent({ providers: [ttlProvider()] });
  t.after(() => kit.close());
  assert.equal(kit.ctx.sessions.get(kit.sessionId).cacheTtl, null, 'five minutes until chosen');
  assert.equal((await patch(kit, kit.sessionId, { cacheTtl: '1h' })).status, 200);
  assert.equal(kit.ctx.sessions.get(kit.sessionId).cacheTtl, '1h');
  assert.equal((await patch(kit, kit.sessionId, { cacheTtl: '5m' })).status, 200);
  assert.equal(kit.ctx.sessions.get(kit.sessionId).cacheTtl, null);
  const bad = await patch(kit, kit.sessionId, { cacheTtl: '24h' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).detail, /cacheTtl must be "5m", "1h" or null/);
  // What other devices are told (sessions/meta.js, shared since D313).
  assert.equal(sessionMeta({ cacheTtl: '1h' }).cacheTtl, '1h', 'other devices are told');
  assert.equal(sessionMeta({ cacheTtl: 'weird' }).cacheTtl, null);
});

test('a turn carries the hour only to its own provider, and only one that offers it', async (t) => {
  const claude = ttlProvider();
  const other = ttlProvider({ name: 'plain', offers: false });
  const kit = await schedulerAgent({ providers: [claude, other] });
  t.after(() => kit.close());
  const task = (id) => kit.scheduler.add({ sessionId: id, text: 'hi', at: kit.clock.t + 60_500 });

  kit.ctx.sessions.update(kit.sessionId, { cacheTtl: '1h' });
  kit.scheduler.sendNow(task(kit.sessionId).id);
  await kit.drain();
  assert.deepEqual(claude.seen, ['1h']);

  kit.ctx.sessions.update(kit.sessionId, { cacheTtl: null });
  kit.scheduler.sendNow(kit.scheduler.list(kit.sessionId)[0].id);
  await kit.drain();
  assert.deepEqual(claude.seen, ['1h', null], 'back to five minutes');

  // Chosen, but the provider has no such choice: nothing is sent.
  const plain = kit.conversation('Plain', other);
  kit.ctx.sessions.update(plain, { cacheTtl: '1h' });
  kit.scheduler.sendNow(task(plain).id);
  await kit.drain([plain]);
  assert.deepEqual(other.seen, [null]);
});

test('the panel: a 5m / 1h dropdown beside the rung, only where offered, saved with the model', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /<select id="chatModelCache"[^>]*hidden>\s*<option value="">5m<\/option>\s*<option value="1h">1h<\/option>\s*<\/select>/);
  assert.ok(html.indexOf('id="chatModelFast"') < html.indexOf('id="chatModelCache"'), 'in the same group, after the tier');
  const fn = (name) => {
    const at = js.indexOf(`function ${name}(`);
    return js.slice(at, js.indexOf('\n}\n', at) + 2);
  };
  const nodes = { chatModelCache: { hidden: true, value: '' } };
  const make = new Function('el', 'session', `let appliedCacheHour = false; ${fn('renderChatCache')} return { renderChatCache, applied: () => appliedCacheHour };`);
  const providers = [{ name: 'claude', options: { cacheTtls: ['5m', '1h'] } }, { name: 'codex', options: {} }];

  const on = make((id) => nodes[id], { cacheTtl: '1h', provider: 'claude', model: 'claude-opus-5' });
  on.renderChatCache(providers, 'claude');
  assert.deepEqual([nodes.chatModelCache.hidden, nodes.chatModelCache.value, on.applied()], [false, '1h', true]);
  on.renderChatCache(providers, 'codex');
  assert.deepEqual([nodes.chatModelCache.hidden, nodes.chatModelCache.value], [true, ''], 'not offered: hidden, 5m');

  const fresh = make((id) => nodes[id], { cacheTtl: null, provider: 'claude' });
  fresh.renderChatCache(providers, 'claude');
  assert.deepEqual([nodes.chatModelCache.hidden, nodes.chatModelCache.value, fresh.applied()], [false, '', false]);

  assert.match(js, /\|\| \(Boolean\(cache\) && !cache\.hidden && \(cache\.value === '1h'\) !== appliedCacheHour\)/, 'a change enables Apply');
  assert.match(js, /const cacheTtl = cacheSelect && !cacheSelect\.hidden && cacheSelect\.value === '1h' \? '1h' : null;/);
  assert.match(js, /cacheTtl: meta\.cacheTtl === '1h' \? '1h' : null,/, 'another device\'s choice is drawn');
});

test('the hour is bound to the conversation\'s own provider, even against one that offers it too', () => {
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  const at = chat.indexOf('function cacheTtlFor(');
  const cacheTtlFor = new Function(`${chat.slice(at, chat.indexOf('\n}\n', at) + 2)}; return cacheTtlFor;`)();
  const claude = { name: 'claude', options: { cacheTtls: ['5m', '1h'] } };
  const another = { name: 'claude-work', options: { cacheTtls: ['5m', '1h'] } };
  const session = { provider: 'claude', cacheTtl: '1h' };
  assert.equal(cacheTtlFor(session, claude), '1h');
  assert.equal(cacheTtlFor(session, another), null, 'a subagent call answered on another provider does not carry it');
  assert.equal(cacheTtlFor({ provider: 'claude', cacheTtl: null }, claude), null);
  assert.equal(cacheTtlFor(null, claude), null);
});
