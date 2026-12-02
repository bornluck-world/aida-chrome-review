import test from 'node:test';
import assert from 'node:assert/strict';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { saveSub, setSubEnabled } from '../src/subs/store.js';
import { setPassword } from '../src/web/password.js';

/**
 * D550: a model on an account switched off on its card (D496) answers
 * nothing, a conversation already on it included: Send in Chat, a scheduled
 * task and the external API are refused, and say why. Enabled again, each
 * goes as before.
 */

const PASSWORD = 'correct horse battery';

async function offKit(t) {
  const provider = stubProvider({ name: 'codex-2' });
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const home = kit.ctx.config.home;
  saveSub('codex-2', { refreshToken: 'r', accessToken: 'a', expiresAt: Date.now() + 3_600_000 }, { home });
  setSubEnabled('codex-2', false, { home });
  return { kit, provider, home };
}

const user = (content) => ({ role: 'user', content });

test('Send in Chat is refused with the reason, and goes once the account is enabled', async (t) => {
  const { kit, provider, home } = await offKit(t);
  const chat = () => kit.agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: kit.sessionId, provider: 'codex-2', model: 's-1', messageId: 'm-r1', question: { id: 'm-q1', content: 'hello' }, messages: [user('hello')] }),
  });
  const off = await chat();
  assert.equal(off.status, 409);
  const body = await off.json();
  assert.equal(body.error, 'account_disabled');
  assert.match(body.detail, /switched off on its card/);
  assert.equal(provider.asked.length, 0);

  setSubEnabled('codex-2', true, { home });
  const on = await chat();
  assert.equal(on.status, 200);
  await on.text();
  assert.deepEqual(provider.asked, ['hello']);
});

test('a scheduled task on it fails as a send, saying why, and nothing is asked', async (t) => {
  const { kit, provider } = await offKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'scheduled', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  kit.scheduler.tick();
  await kit.drain();
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError ?? '', /Nothing was sent\. .*switched off on its card/);
  assert.equal(provider.asked.length, 0);
});

test('the external API is refused the same way', async (t) => {
  const { kit, provider } = await offKit(t);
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
