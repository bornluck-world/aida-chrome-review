import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub } from '../src/subs/store.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { fetchModels } from '../src/subs/codex/api.js';
import { startTestAgent } from './helpers.js';

/**
 * Codex's Fast mode (D277): `service_tier: "priority"`, per conversation.
 *
 * Settled live before any of it was built: `"fast"` — the name the extension
 * shows — is refused with HTTP 400 `Unsupported service_tier: fast`; the models
 * list names the tier `priority` and marks which models have it with
 * `additional_speed_tiers: ["fast"]`; and `priority` answered faster in four
 * pairs of four.
 */

function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-fast-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-fast-user-'));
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

function codexSignedIn(t, record = {}) {
  const home = isolated(t);
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-luna', 'gpt-old'],
    limits: {
      'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 64_000, fast: true },
      'gpt-old': { contextTokens: 128_000, maxOutputTokens: 16_000 },
    },
    ...record,
  }, { home });
  return createCodexProvider({ config: { home } });
}

async function sentBody(provider, request) {
  const original = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent ??= JSON.parse(init.body);
    return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
  };
  try {
    for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], ...request })) {
      if (sent || event.type === 'done' || event.type === 'error') break;
    }
  } finally {
    globalThis.fetch = original;
  }
  return sent;
}

test('Fast is `service_tier: "priority"` on the wire, and nothing when off', async (t) => {
  const codex = codexSignedIn(t);
  const on = await sentBody(codex, { model: 'gpt-6-luna', serviceTier: 'priority' });
  assert.equal(on.service_tier, 'priority');
  const off = await sentBody(codex, { model: 'gpt-6-luna' });
  assert.equal('service_tier' in off, false, 'left out, as the extension does when Fast is off');

  assert.equal(codex.describe({ model: 'gpt-6-luna', serviceTier: 'priority' }).serviceTier, 'priority');
  assert.equal(codex.describe({ model: 'gpt-6-luna' }).serviceTier, null);
});

test('an API key is not the subscription backend, and is not sent a tier', async (t) => {
  const codex = codexSignedIn(t, { accessToken: undefined, apiKey: 'sk-fixture' });
  const body = await sentBody(codex, { serviceTier: 'priority' });
  assert.equal('service_tier' in body, false);
  assert.equal(codex.describe({ serviceTier: 'priority' }).serviceTier, null);
});

test('the models list says which models have the faster tier, and the switch is offered on those', async (t) => {
  const home = isolated(t);
  const fetchImpl = async () => new Response(JSON.stringify({
    models: [
      { slug: 'gpt-6-luna', context_window: 272_000, max_output_tokens: 64_000, additional_speed_tiers: ['fast'] },
      { slug: 'gpt-old', context_window: 128_000, max_output_tokens: 16_000 },
    ],
  }), { status: 200 });
  const { limits } = await fetchModels('tok', { home, deps: { fetchImpl } });
  assert.equal(limits['gpt-6-luna'].fast, true);
  assert.equal('fast' in limits['gpt-old'], false);

  const codex = codexSignedIn(t);
  assert.deepEqual(codex.options.fastModels, ['gpt-6-luna']);
});

test('a conversation keeps its own Fast, and a turn on Codex asks for it', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  let asked = null;
  let shown = null;
  const provider = {
    name: 'codex', type: 'codex', model: 'gpt-6-luna', supportsTools: true,
    options: { fastModels: ['gpt-6-luna', 'gpt-6-sol'] },
    describe: (args) => { shown = args ?? null; return { model: 'gpt-6-luna', stream: true, effort: null, thinking: null, serviceTier: args?.serviceTier ?? null }; },
    async *stream(request) {
      asked = request;
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
  agent.ctx.providers = { size: 1, default: provider, resolve: () => provider, list: () => [] };
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, text: await res.text() };
  };

  const s = agent.ctx.sessions.create();
  assert.equal((await call('PATCH', `/sessions/${s.id}`, { fast: 'yes' })).status, 400, 'a boolean, nothing else');
  assert.equal((await call('PATCH', `/sessions/${s.id}`, { provider: 'codex', model: 'gpt-6-luna', fast: true })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).fast, true);

  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, 'priority');
  await call('POST', '/chat/preview', { provider: 'codex', sessionId: s.id });
  assert.equal(shown.serviceTier, 'priority', 'and Overview describes the same request');

  // On another model it is not either, though that model has the tier: the
  // switch is bound to the model, as the dropdown is (D282). A subagent call
  // that names another model is this case.
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-sol', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null, 'another model named for the turn');
  await call('POST', '/chat/preview', { provider: 'codex', model: 'gpt-6-sol', sessionId: s.id });
  assert.equal(shown.serviceTier ?? null, null, 'and Overview agrees');
  agent.ctx.sessions.update(s.id, { model: 'gpt-6-sol' });
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null, 'the record moved to another model, Fast left on');
  agent.ctx.sessions.update(s.id, { model: 'gpt-6-luna' });

  // Nor where the provider no longer offers it: a model without the tier
  // answers 400 `Unsupported service_tier`.
  provider.options = { fastModels: ['gpt-6-sol'] };
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null, 'no longer offered for this model');
  provider.options = {};
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null, 'a provider that offers no tier at all');
  provider.options = { fastModels: ['gpt-6-luna', 'gpt-6-sol'] };

  // On another provider it is not this conversation's to ask for.
  agent.ctx.sessions.update(s.id, { provider: 'claude' });
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null);

  // Off is off.
  agent.ctx.sessions.update(s.id, { provider: 'codex', fast: false });
  await call('POST', '/chat', { provider: 'codex', model: 'gpt-6-luna', sessionId: s.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(asked.serviceTier, null);
});

test('the panel offers the tier dropdown only where the tier is offered, and Overview names it', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  // A dropdown beside the rung, not a tick (D281): x1.0 sends nothing, x1.5 sends priority.
  assert.match(html, /<select id="chatModelFast"[^>]*hidden>\s*<option value="">x1\.0<\/option>\s*<option value="priority">x1\.5<\/option>\s*<\/select>/);
  assert.ok(html.indexOf('id="chatModelEffort"') < html.indexOf('id="chatModelFast"'), 'beside the rung, after it');
  assert.doesNotMatch(html, /chatModelFastWrap|type="checkbox" id="chatModelFast"/);
  const fn = (name) => {
    const at = js.indexOf(`function ${name}(`);
    return js.slice(at, js.indexOf('\n}\n', at) + 2);
  };

  const parameterLines = new Function(`${fn('parameterLines')}; return parameterLines;`)();
  assert.match(parameterLines({ model: 'm', serviceTier: 'priority' }), /^service tier: priority \(x1\.5\)$/m);
  assert.doesNotMatch(parameterLines({ model: 'm' }), /service tier/);

  const nodes = { chatModelFast: { hidden: true, value: '' } };
  const make = new Function('el', 'session', `let appliedFast = false; ${fn('renderChatFast')} return { renderChatFast, applied: () => appliedFast };`);
  const providers = [{ name: 'codex', options: { fastModels: ['gpt-6-luna'] } }];

  const on = make((id) => nodes[id], { fast: true, provider: 'codex', model: 'gpt-6-luna' });
  on.renderChatFast(providers, 'codex', 'gpt-6-luna');
  assert.equal(nodes.chatModelFast.hidden, false);
  assert.equal(nodes.chatModelFast.value, 'priority', 'reads x1.5');
  assert.equal(on.applied(), true);

  on.renderChatFast(providers, 'codex', 'gpt-old');
  assert.equal(nodes.chatModelFast.hidden, true, 'no tier, no dropdown');
  assert.equal(nodes.chatModelFast.value, '', 'reads x1.0');

  // A model picked but not yet applied is a new decision, as it is for the rung.
  const other = make((id) => nodes[id], { fast: true, provider: 'codex', model: 'gpt-old' });
  other.renderChatFast(providers, 'codex', 'gpt-6-luna');
  assert.equal(nodes.chatModelFast.value, '');

  // And Apply carries it to the conversation record.
  assert.match(js, /send\(MSG\.SESSION_PATCH, \{ id: session\.id, provider, model, effort, fast, cacheTtl \}\)/);
  // Another device's switch is followed from the sync frame, like the rung.
  assert.match(js, /fast: meta\.fast === true,/);
  assert.match(js, /\|\| next\.fast !== \(session\.fast === true\)\n/);
});
