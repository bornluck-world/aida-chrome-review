import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { writeKey, readKey } from '../src/providers/api-keys.js';
import { setSelectedModels } from '../src/providers/selection.js';
import { accountSwitchedOff, switchedOffText, SWITCHED_OFF, KEY_SWITCHED_OFF } from '../src/subs/index.js';
import { setPassword } from '../src/web/password.js';

/**
 * D589: a key on Model → Keys has an Enabled box, as a subscription account
 * has (D496). Off, it is not offered in the pickers or a chat's Settings, and
 * answers nothing (D550): Send in Chat, a scheduled task and the external API
 * are refused with `account_disabled`, in words that name a key. Its ticks
 * and Fast are kept, and ticking it again brings everything back.
 */

const SECRET = ['sk', 'proj', 'testkey', '0'.repeat(24), 'abcd'].join('-');
const MODELS = [{ id: 'gpt-5.5', created: 300 }, { id: 'gpt-image-2', created: 200 }];
const PASSWORD = 'correct horse battery';

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-key-enabled-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function keyed(home, extra = {}) {
  writeKey({ id: 'openai-personal', label: 'Personal', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', fast: true, models: MODELS, ...extra }, { home });
}

async function agentIn(t) {
  const previous = process.env.AIDA_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'aida-key-enabled-agent-'));
  process.env.AIDA_HOME = dir;
  keyed(dir);
  setSelectedModels('openai-personal', ['gpt-5.5', 'gpt-image-2'], { home: dir });
  const agent = await startTestAgent({ home: dir });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { home: dir, call };
}

test('a key is switched off when its record says so; an account, an endpoint or agy by their own rules', (t) => {
  const home = tempHome(t);
  assert.equal(accountSwitchedOff('openai-personal', { home }), false, 'no record: nothing to refuse');
  keyed(home);
  assert.equal(accountSwitchedOff('openai-personal', { home }), false, 'no flag reads enabled');
  keyed(home, { disabled: true });
  assert.equal(accountSwitchedOff('openai-personal', { home }), true);
  assert.equal(accountSwitchedOff('my-endpoint', { home }), false);
  assert.equal(accountSwitchedOff('agy', { home }), false);
  assert.equal(switchedOffText('openai-personal'), KEY_SWITCHED_OFF);
  assert.match(KEY_SWITCHED_OFF, /key of its model is switched off on its card in Model → Keys/);
  assert.equal(switchedOffText('codex-2'), SWITCHED_OFF);
});

test('PUT /keys/:id switches a key off and on; /keys and /providers say so, its ticks and Fast kept', async (t) => {
  const { home, call } = await agentIn(t);
  const listed = async () => (await call('GET', '/providers')).body.providers.find((p) => p.name === 'openai-personal');
  assert.equal((await call('GET', '/keys')).body.keys[0].enabled, true);
  assert.equal((await listed()).enabled, true);

  const off = await call('PUT', '/keys/openai-personal', { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.key.enabled, false);
  assert.equal(off.body.key.fast, true, 'Fast kept');
  assert.deepEqual(off.body.key.selected, ['gpt-5.5', 'gpt-image-2'], 'ticks kept');
  assert.equal(readKey('openai-personal', { home }).disabled, true, 'kept in its own record');
  assert.equal((await listed()).enabled, false);
  assert.equal(JSON.stringify(off.body).includes('testkey'), false, 'never the key');

  const on = await call('PUT', '/keys/openai-personal', { enabled: true });
  assert.equal(on.body.key.enabled, true);
  assert.equal('disabled' in JSON.parse(readFileSync(join(home, 'keys', 'openai-personal.json'), 'utf8')), false, 'the flag goes');
  assert.equal((await listed()).enabled, true);

  const bad = await call('PUT', '/keys/openai-personal', { enabled: 'no' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.detail, /enabled is true or false/);
});

test('a chat\'s Settings offer nothing from a key switched off, and a choice already made says why', async (t) => {
  const { call } = await agentIn(t);
  const { body: session } = await call('POST', '/sessions', {});
  await call('PATCH', `/sessions/${session.id}`, {
    provider: 'openai-personal',
    model: 'gpt-5.5',
    imageModel: { provider: 'openai-personal', model: 'gpt-image-2' },
    ttsModel: { provider: 'openai-personal', model: 'gpt-4o-mini-tts' },
  });
  const before = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(before.choices.image.length, 1);
  assert.equal(before.tts.switchedOff, undefined);

  await call('PUT', '/keys/openai-personal', { enabled: false });
  const after = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.deepEqual(after.choices, { image: [], speech: [] });
  assert.equal(after.image.offered, false);
  assert.equal(after.image.reason, 'switched_off');
  assert.equal(after.tts.switchedOff, true);

  await call('PUT', '/keys/openai-personal', { enabled: true });
  const back = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(back.image.offered, true);
  assert.equal(back.choices.image.length, 1);
});

async function offKit(t) {
  const provider = stubProvider({ name: 'openai-personal' });
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const home = kit.ctx.config.home;
  keyed(home, { disabled: true });
  return { kit, provider, home };
}

const user = (content) => ({ role: 'user', content });

test('Send in Chat on a key switched off is refused with the key\'s words, and goes once it is on', async (t) => {
  const { kit, provider, home } = await offKit(t);
  const chat = () => kit.agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: kit.sessionId, provider: 'openai-personal', model: 's-1', messageId: 'm-r1', question: { id: 'm-q1', content: 'hello' }, messages: [user('hello')] }),
  });
  const off = await chat();
  assert.equal(off.status, 409);
  const body = await off.json();
  assert.equal(body.error, 'account_disabled');
  assert.equal(body.detail, KEY_SWITCHED_OFF);
  assert.equal(provider.asked.length, 0);

  keyed(home);
  const on = await chat();
  assert.equal(on.status, 200);
  await on.text();
  assert.deepEqual(provider.asked, ['hello']);
});

test('a scheduled task and the external API on a key switched off are refused, and nothing is asked', async (t) => {
  const { kit, provider } = await offKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'scheduled', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.drain();
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError ?? '', /Nothing was sent\. The key of its model is switched off/);

  setPassword(kit.ctx.config.home, PASSWORD);
  const res = await kit.agent.fetch(`/api/${kit.sessionId}/conversation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aida-password': PASSWORD },
    body: JSON.stringify({ message: 'hi' }),
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'account_disabled');
  assert.equal(provider.asked.length, 0);
});
