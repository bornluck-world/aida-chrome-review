import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { compactModelFor } from '../src/routes/chat.js';

/**
 * Settings → Compact (D592): the model that writes a conversation's summary.
 * Default, the one it chats with; chosen, every compaction of it — Compact,
 * the one at 70%, one to fit a smaller model — is written by that one. Gone
 * from the providers or no longer offered, its own writes it again. And
 * Renew in Settings → Cache takes two presses.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 8_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition never held');
    await wait(5);
  }
}
const isSummary = (system) => String(system ?? '').startsWith('Summarise the conversation');

/** A stub provider that records which of its models wrote each summary. */
function stub(name, models) {
  const seen = { summaries: [], turns: 0 };
  return {
    seen,
    name,
    type: 'stub',
    model: models[0].id,
    models,
    supportsTools: true,
    async *stream({ system, model }) {
      if (isSummary(system)) {
        seen.summaries.push(model ?? null);
        yield { type: 'text', text: `summary by ${name}` };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.turns += 1;
      yield { type: 'text', text: 'answered' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function withProviders(agent, ...list) {
  const byName = new Map(list.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: list.length,
    default: list[0],
    resolve: (name) => {
      if (!name) return list[0];
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => list.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
}

function conversation(agent, { lines = 4, size = 50 } = {}) {
  const s = agent.ctx.sessions.create({ title: 'Trip notes' });
  const messages = [];
  for (let i = 0; i < lines; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i} ${'q'.repeat(size)}` });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: `answer ${i} ${'a'.repeat(size)}` });
  }
  agent.ctx.sessions.update(s.id, { provider: 'own', model: 'own-1', messages });
  return s;
}

const patch = (agent, id, body) => agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });
const compact = (agent, id, body = {}) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify(body) });

test('the choice is saved by PATCH, checked, and cleared with null (D592)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProviders(agent, stub('own', [{ id: 'own-1', contextTokens: 128_000 }]));
  const s = conversation(agent);
  const bad = await patch(agent, s.id, { compactModel: 'own-1' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).detail, /compactModel must be null or \{ provider, model \}/);
  assert.equal((await patch(agent, s.id, { compactModel: { provider: 'own', model: 'own-1' } })).status, 200);
  assert.deepEqual(agent.ctx.sessions.get(s.id).compactModel, { provider: 'own', model: 'own-1' });
  const read = await (await agent.fetch(`/sessions/${s.id}`, { headers: auth(agent) })).json();
  assert.deepEqual(read.compactModel, { provider: 'own', model: 'own-1' }, 'read back for the panel');
  assert.equal((await patch(agent, s.id, { compactModel: null })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).compactModel, null);
});

test('Compact, with a model chosen, is written by that model, not the one the panel names (D592)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = stub('own', [{ id: 'own-1', contextTokens: 128_000 }]);
  const other = stub('other', [{ id: 'other-a', contextTokens: 200_000 }, { id: 'other-big', contextTokens: 1_000_000 }]);
  withProviders(agent, own, other);
  const s = conversation(agent);
  agent.ctx.sessions.update(s.id, { compactModel: { provider: 'other', model: 'other-big' } });

  const res = await compact(agent, s.id, { id: 'c-1', provider: 'own', model: 'own-1' });
  assert.equal(res.status, 200, await res.clone().text());
  const { compaction } = await res.json();
  assert.deepEqual(own.seen.summaries, []);
  assert.deepEqual(other.seen.summaries, ['other-big']);
  assert.equal(compaction.provider, 'other');
  assert.equal(compaction.model, 'other-big');
  assert.equal(agent.ctx.sessions.get(s.id).shortMemory, 'summary by other');
});

test('Default: the model asked for writes it, as before (D592)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = stub('own', [{ id: 'own-1', contextTokens: 128_000 }]);
  const other = stub('other', [{ id: 'other-big', contextTokens: 1_000_000 }]);
  withProviders(agent, own, other);
  const s = conversation(agent);
  assert.equal((await compact(agent, s.id, { id: 'c-1', provider: 'own', model: 'own-1' })).status, 200);
  assert.deepEqual(own.seen.summaries, ['own-1']);
  assert.deepEqual(other.seen.summaries, []);
});

test('a choice gone from its provider, or a provider gone, falls back to the conversation\'s own (D592)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = stub('own', [{ id: 'own-1', contextTokens: 128_000 }]);
  const other = stub('other', [{ id: 'other-a', contextTokens: 200_000 }]);
  withProviders(agent, own, other);
  const s = conversation(agent);

  agent.ctx.sessions.update(s.id, { compactModel: { provider: 'other', model: 'other-retired' } });
  assert.equal(compactModelFor(agent.ctx, agent.ctx.sessions.get(s.id)), null, 'no longer offered');
  agent.ctx.sessions.update(s.id, { compactModel: { provider: 'gone', model: 'x' } });
  assert.equal(compactModelFor(agent.ctx, agent.ctx.sessions.get(s.id)), null, 'no such provider');

  assert.equal((await compact(agent, s.id, { id: 'c-1' })).status, 200);
  assert.deepEqual(own.seen.summaries, ['own-1'], 'the stored conversation\'s own');
  assert.deepEqual(other.seen.summaries, []);
});

test('the queue\'s compaction to fit is written by the chosen model too, in its window\'s parts (D592)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // The conversation's own: 128,000 tokens, which ~300k tokens do not fit.
  const own = stub('own', [{ id: 'own-1', contextTokens: 128_000 }]);
  const other = stub('other', [{ id: 'other-big', contextTokens: 1_000_000 }]);
  withProviders(agent, own, other);
  const s = conversation(agent, { lines: 30, size: 20_000 });
  agent.ctx.sessions.update(s.id, { compactModel: { provider: 'other', model: 'other-big' } });

  const queued = await agent.fetch(`/sessions/${s.id}/queue`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ text: 'and now?' }) });
  assert.equal(queued.status, 201);
  await waitFor(() => own.seen.turns === 1);
  assert.deepEqual(own.seen.summaries, [], 'not by the model it was fitted to');
  assert.deepEqual(other.seen.summaries, ['other-big'], 'by the chosen one, in one part: its window holds it all');
  const record = agent.ctx.sessions.get(s.id).compactions.at(-1);
  assert.equal(record.model, 'other-big');
  assert.equal(record.covers.length, 60);
});

/* ---------- The panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};

test('Settings → Compact sits after Cache\'s Renew and before Image (D592)', () => {
  const renew = panelHtml.indexOf('id="sessionRenew"');
  const cacheNote = panelHtml.indexOf('id="settingsCacheNote"');
  const compactAt = panelHtml.indexOf('id="settingsCompact"');
  assert.ok(renew > 0 && cacheNote < compactAt && compactAt < panelHtml.indexOf('id="settingsImage"'));
  assert.match(panelHtml, /<label class="memory-label" for="settingsCompact">Compact — the model that writes this conversation's summary<\/label>/);
  assert.match(source('renderChatSettings'), /^function renderChatSettings\(\) \{\n {2}renderCacheIds\(\);\n {2}syncRenew\(\);\n {2}renderCompactSetting\(\);/);
  assert.match(panelJs, /el\('settingsCompact'\)\?\.addEventListener\('change', \(e\) => chooseChatMedia\('compactModel', e\.target\.value\)\);/);
  assert.match(panelJs, /compactModel: next\.compactModel \?\? null,/, 'read back with the other settings');
});

test('Renew takes a second press within 4 s; one press alone, or another conversation, sends nothing (D592)', async () => {
  const from = panelJs.indexOf("el('sessionRenew')?.addEventListener('click', async () => {");
  const handler = panelJs.slice(from, panelJs.indexOf('\n});\n', from) + 4);
  const nodes = { sessionRenew: { textContent: 'Renew', disabled: false }, settingsCacheNote: { textContent: '', classList: { remove() {} } } };
  const sent = [];
  const timers = [];
  const scope = {
    el: (id) => nodes[id] ?? null,
    send: async (kind, payload) => { sent.push([kind, payload]); return { ok: true }; },
    MSG: { SESSION_RENEW: 'renew' },
    renewField: () => 'promptCacheKey',
    renewFields: () => ['promptCacheKey'],
    renewWords: () => 'Give this conversation a new prompt cache key: the next turn starts a new cache, so it pays full price for its input once.',
    notice: () => {},
    explainReply: () => '',
    flash: () => {},
    loadChatMedia: async () => {},
    overviewOpen: () => false,
    refreshSentBody: () => {},
    setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; },
    clearTimeout: () => {},
  };
  let click;
  const code = `
    let session = { id: 'c-1' };
    let selectedProvider = 'codex';
    let renewing = false;
    ${panelJs.match(/^const RENEW_ARM_MS = .*$/m)[0]}
    let renewArmed = null;
    let renewArmedFor = null;
    const syncRenewReal = (${source('syncRenew').replace(/^function syncRenew\(\) \{/, '() => {').replace(/const fields = renewFields\(\);[\s\S]*$/, 'syncs.n += 1;\n}')});
    const syncs = { n: 0 };
    function syncRenew() { return syncRenewReal(); }
    ${source('disarmRenew')}
    const el_ = { addEventListener: (kind, fn) => { __set(fn); } };
    ${handler.replace("el('sessionRenew')?.addEventListener", 'el_.addEventListener')}
    return { disarmRenew, setSession: (s) => { session = s; }, armed: () => renewArmed, syncRenew };
  `;
  const api = new Function('__set', ...Object.keys(scope), code)((fn) => { click = fn; }, ...Object.values(scope));

  await click();
  assert.equal(sent.length, 0, 'one press sends nothing');
  assert.equal(nodes.sessionRenew.textContent, 'Renew — press again');
  assert.match(nodes.settingsCacheNote.textContent, /^Press again within 4 seconds to renew\. Give this conversation a new prompt cache key/);
  assert.deepEqual(timers.map(([, ms]) => ms), [4_000]);
  // A redraw while it is armed keeps it so.
  api.syncRenew();
  assert.equal(nodes.sessionRenew.textContent, 'Renew — press again');
  await click();
  assert.deepEqual(sent, [['renew', { id: 'c-1', provider: 'codex' }]], 'the second press renews');
  assert.equal(nodes.sessionRenew.textContent, 'Renew');

  // Pressed once, then 4 s pass: back to Renew, and the next press arms again.
  await click();
  timers.at(-1)[0]();
  assert.equal(nodes.sessionRenew.textContent, 'Renew');
  await click();
  assert.equal(sent.length, 1, 'armed again, not sent');

  // Pressed once, then another conversation opened: undone.
  api.setSession({ id: 'c-2' });
  api.syncRenew();
  assert.equal(api.armed(), null);
  assert.equal(nodes.sessionRenew.textContent, 'Renew');
  await click();
  assert.equal(sent.length, 1);
});
