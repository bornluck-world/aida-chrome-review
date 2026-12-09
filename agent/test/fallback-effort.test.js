import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent } from './helpers.js';
import { fallbackEffortFor } from '../src/routes/chat.js';

/**
 * Settings → Fallback's Effort (D602): the rung a turn that moved to the
 * fallback is sent at. Default (null) is the fallback model's own, as every
 * fallback ran before; a rung it does not offer is not sent.
 */

async function collect(agent, body) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.ok, true, `chat answered ${res.status}`);
  const text = await res.text();
  return text.split('\n\n').flatMap((frame) => frame.split('\n'))
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5).trim()));
}

/** A provider answering each call from `calls[n]`; it records what it was asked. */
function scripted(name, model, calls, options = undefined) {
  const asked = [];
  return {
    asked,
    name,
    type: 'stub',
    model,
    models: [{ id: model }],
    options,
    supportsTools: true,
    async *stream(request) {
      asked.push(request);
      yield* calls[Math.min(asked.length - 1, calls.length - 1)];
    },
  };
}

const said = (text) => [{ type: 'text', text }, { type: 'done', stopReason: 'end_turn', content: [{ type: 'text', text }] }];
const waiting = { type: 'rate_limited', waitMs: 60_000, attempt: 1 };

async function agentWith(t, ...providers) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve(name) {
      const found = providers.find((p) => p.name === (name ?? providers[0].name));
      if (!found) throw Object.assign(new Error(`No provider named "${name}".`), { code: 'unknown_provider' });
      return found;
    },
    list: () => providers.map((p) => ({ name: p.name, type: p.type, model: p.model, ok: true })),
    all: () => providers,
  };
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const conversation = async (patch) => {
    const { body: session } = await call('POST', '/sessions', {});
    if (patch) assert.equal((await call('PATCH', `/sessions/${session.id}`, patch)).status, 200);
    return session.id;
  };
  return { agent, call, conversation };
}

const ask = (sessionId) => ({ sessionId, messageId: 'm-reply', provider: 'main', model: 'main-1', effort: 'max', messages: [{ role: 'user', content: 'hi' }] });
const RUNGS = { efforts: ['low', 'medium', 'high'], effort: 'medium' };

test('the rung chosen for the fallback is what it is sent at, and the turn says so', async (t) => {
  const main = scripted('main', 'main-1', [[waiting]]);
  const spare = scripted('spare', 'spare-1', [said('ok')], RUNGS);
  const { agent, conversation } = await agentWith(t, main, spare);
  const id = await conversation({ fallback: { provider: 'spare', model: 'spare-1' }, fallbackEffort: 'high' });

  const events = await collect(agent, ask(id));
  assert.equal(main.asked[0].effort, 'max', 'the chat\'s own model keeps the chat\'s rung');
  assert.equal(spare.asked[0].effort, 'high', 'not the chat\'s max, and not the fallback\'s own medium');
  assert.equal(events.find((e) => e.type === 'fallback').effort, 'high');
  const snap = agent.ctx.turns.list().find((x) => x.sessionId === id);
  assert.equal(snap.effort, 'high', 'a panel that comes back to the turn draws the rung it ran at');
});

test('Default, or a rung the fallback model does not offer, sends none: its own default', async (t) => {
  for (const [patch, why] of [
    [{}, 'Default'],
    [{ fallbackEffort: 'max' }, 'a rung it does not offer'],
  ]) {
    const main = scripted('main', 'main-1', [[waiting]]);
    const spare = scripted('spare', 'spare-1', [said('ok')], RUNGS);
    const { agent, conversation } = await agentWith(t, main, spare);
    const id = await conversation({ fallback: { provider: 'spare', model: 'spare-1' }, ...patch });
    const events = await collect(agent, ask(id));
    assert.equal(spare.asked[0].effort, undefined, why);
    assert.equal(events.find((e) => e.type === 'fallback').effort, null, why);
  }
});

test('a model\'s own rungs win over its provider\'s, and a model with none is sent none', () => {
  const provider = { options: { efforts: ['low'], byModel: { big: { efforts: ['medium', 'xhigh'] } } } };
  assert.equal(fallbackEffortFor({ fallbackEffort: 'xhigh' }, provider, 'big'), 'xhigh');
  assert.equal(fallbackEffortFor({ fallbackEffort: 'low' }, provider, 'big'), undefined, 'the provider\'s rung, not this model\'s');
  assert.equal(fallbackEffortFor({ fallbackEffort: 'low' }, provider, 'small'), 'low');
  assert.equal(fallbackEffortFor({ fallbackEffort: 'low' }, {}, 'x'), undefined, 'no rungs at all');
  assert.equal(fallbackEffortFor({ fallbackEffort: null }, provider, 'small'), undefined);
  assert.equal(fallbackEffortFor(null, provider, 'small'), undefined);
});

test('saved on the conversation: a rung or null, checked, and started over by another fallback model', async (t) => {
  const { call, conversation } = await agentWith(t, scripted('main', 'main-1', [said('a')]));
  const id = await conversation();
  const get = async () => (await call('GET', `/sessions/${id}`)).body;

  assert.equal((await get()).fallbackEffort, null, 'Default to start');
  for (const bad of [{ fallbackEffort: 3 }, { fallbackEffort: 'High' }, { fallbackEffort: '' }, { fallbackEffort: 'x'.repeat(17) }]) {
    assert.equal((await call('PATCH', `/sessions/${id}`, bad)).status, 400, JSON.stringify(bad));
  }

  await call('PATCH', `/sessions/${id}`, { fallback: { provider: 'spare', model: 'spare-1' }, fallbackEffort: 'high' });
  assert.equal((await get()).fallbackEffort, 'high', 'sent with its model, kept');
  await call('PATCH', `/sessions/${id}`, { title: 'renamed' });
  assert.equal((await get()).fallbackEffort, 'high', 'another setting leaves it');
  await call('PATCH', `/sessions/${id}`, { fallback: { provider: 'spare', model: 'spare-2' } });
  assert.equal((await get()).fallbackEffort, null, 'another fallback model starts it over');
  await call('PATCH', `/sessions/${id}`, { fallbackEffort: 'low' });
  await call('PATCH', `/sessions/${id}`, { fallbackEffort: null });
  assert.equal((await get()).fallbackEffort, null, 'null is Default');
});
