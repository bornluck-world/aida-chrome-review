import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulerAgent } from './scheduler-kit.js';

/** The six routes, each refusal, and the announcement (routes/scheduler.js). */

async function routes() {
  const kit = await schedulerAgent();
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const call = async (method, path, body) => {
    const res = await kit.agent.fetch(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  const told = [];
  const real = kit.ctx.live.announceScheduler.bind(kit.ctx.live);
  kit.ctx.live.announceScheduler = (id) => {
    told.push(id);
    return real(id);
  };
  return { kit, call, told };
}

test('add, list, edit, copy, send now and remove, each answered with live state', async (t) => {
  const { kit, call, told } = await routes();
  t.after(() => kit.close());
  const at = kit.clock.t + 60_500;

  const added = await call('POST', '/scheduler', { sessionId: kit.sessionId, prompt: 'hello', at });
  assert.equal(added.status, 201);
  assert.equal(added.body.text, 'hello');
  assert.equal(added.body.state, null);
  assert.equal(added.body.lastFiredAt, null);

  const listed = await call('GET', `/scheduler?sessionId=${kit.sessionId}`);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.tasks.map((x) => x.id), [added.body.id]);
  assert.deepEqual(listed.body.limits, { maxPerConversation: 20, maxTasks: 200, graceSeconds: 60 });

  const edited = await call('PATCH', `/scheduler/${added.body.id}`, { prompt: 'hello again', sessionId: 'c-ignored-0000' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.text, 'hello again');
  assert.equal(edited.body.sessionId, kit.sessionId, 'the conversation is set once and never changed');

  const copied = await call('POST', `/scheduler/${added.body.id}/copy`);
  assert.equal(copied.status, 201);
  assert.notEqual(copied.body.id, added.body.id);
  assert.equal(copied.body.sessionId, kit.sessionId);
  assert.equal(copied.body.text, 'hello again');
  assert.equal(copied.body.lastFiredAt, null, 'a copy has never fired');

  const sent = await call('POST', `/scheduler/${added.body.id}/send-now`);
  assert.equal(sent.status, 200);
  assert.ok(sent.body.lastFiredAt);
  assert.equal(sent.body.state, 'queued');
  await kit.drain();

  const removed = await call('DELETE', `/scheduler/${copied.body.id}`);
  assert.deepEqual(removed.body, { removed: true, id: copied.body.id });
  assert.equal((await call('GET', `/scheduler?sessionId=${kit.sessionId}`)).body.tasks.length, 1);

  assert.ok(told.length >= 5, 'every change announced');
  assert.ok(told.every((id) => id === kit.sessionId), 'naming the conversation');
});

test('each refusal has its own code', async (t) => {
  const { kit, call } = await routes();
  t.after(() => kit.close());
  const at = kit.clock.t + 60_500;
  const add = (body) => call('POST', '/scheduler', { sessionId: kit.sessionId, prompt: 'p', at, ...body });

  assert.deepEqual([(await add({ sessionId: 'c-nope-0000' })).status, (await add({ sessionId: 'c-nope-0000' })).body.error], [404, 'unknown_conversation']);
  assert.equal((await add({ prompt: '' })).body.error, 'empty_prompt');
  assert.equal((await add({ at: kit.clock.t - 1_000 })).status, 201, 'a past time is saved, and never fires');
  assert.equal((await add({ at: 'tomorrow' })).body.error, 'invalid_time');

  const hidden = kit.conversation('Hidden');
  kit.ctx.sessions.hide(hidden);
  assert.equal((await add({ sessionId: hidden })).body.error, 'unknown_conversation', 'a hidden conversation is refused');

  assert.equal((await call('GET', '/scheduler?sessionId=c-nope-0000')).status, 404);
  assert.equal((await call('PATCH', '/scheduler/t-nope-0000', { prompt: 'x' })).status, 404);
  assert.equal((await call('PATCH', '/scheduler/not-an-id', { prompt: 'x' })).status, 404);
  assert.equal((await call('DELETE', '/scheduler/t-nope-0000')).status, 404);

  const ok = await add({});
  assert.equal((await call('PATCH', `/scheduler/${ok.body.id}`, {})).body.error, 'nothing_to_change');
  assert.equal((await call('PATCH', `/scheduler/${ok.body.id}`, { at: kit.clock.t })).status, 200);
});

test('the routes need the token like every other', async (t) => {
  const { kit } = await routes();
  t.after(() => kit.close());
  const res = await kit.agent.fetch(`/scheduler?sessionId=${kit.sessionId}`);
  assert.equal(res.status, 401);
});

test('scheduler_changed reaches a socket in the conversation room', async () => {
  // The frame's shape, from the announcer itself, without a socket.
  const sent = [];
  const { createWsServer } = await import('../src/ws/server.js');
  const live = createWsServer({ config: {}, token: 't', allowedOrigins: () => [] });
  live.rooms.others = () => [{ readyState: 1, send: (f) => sent.push(JSON.parse(f)) }];
  assert.equal(live.announceScheduler('c-abc-0001'), 1);
  assert.deepEqual(sent, [{ type: 'scheduler_changed', id: 'c-abc-0001' }]);
  live.close();
});

test('a saved conversation keeps the scheduled mark, and refuses one that is not a task id', async (t) => {
  const { kit } = await routes();
  t.after(() => kit.close());
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const save = async (message) => (await kit.agent.fetch(`/sessions/${kit.sessionId}`, {
    method: 'PATCH', headers, body: JSON.stringify({ messages: [message] }),
  })).status;
  // A panel saves back what the agent wrote: refusing it would refuse every
  // later save of the conversation (D254).
  assert.equal(await save({ id: 'm-1', role: 'user', content: 'hi', scheduled: 't-mtb1x2y3-4k5m' }), 200);
  assert.equal(await save({ id: 'm-1', role: 'user', content: 'hi', scheduled: 'anything at all' }), 400);
});

test('a caller cannot mark its own question as scheduled', async (t) => {
  const { kit } = await routes();
  t.after(() => kit.close());
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const res = await kit.agent.fetch('/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sessionId: kit.sessionId,
      messageId: 'm-reply-1',
      provider: 'stub',
      question: { id: 'm-ask-1', content: 'typed', scheduled: 't-mtb1x2y3-4k5m' },
      messages: [{ role: 'user', content: 'typed' }],
    }),
  });
  await res.text();
  await kit.drain();
  const line = kit.asked().find((m) => m.id === 'm-ask-1');
  assert.equal(line?.content, 'typed');
  assert.equal(line.scheduled, undefined, 'only the scheduler writes it');
});

test('the routes take a command, a shell, and a cron line, and list the shells to pick from (D289)', async (t) => {
  const { kit, call } = await routes();
  t.after(() => kit.close());
  kit.ctx.shells = { found: { bash: { label: 'bash 5.2' } }, ids: ['bash'], defaultId: 'bash' };
  const added = await call('POST', '/scheduler', { sessionId: kit.sessionId, kind: 'command', text: 'make test', shell: 'bash', when: 'every', cron: '0 9 * * 1-5' });
  assert.equal(added.status, 201);
  assert.deepEqual([added.body.kind, added.body.text, added.body.shell, added.body.when, added.body.cron, added.body.at],
    ['command', 'make test', 'bash', 'every', '0 9 * * 1-5', null]);
  assert.ok(Number.isFinite(added.body.next));

  const listed = await call('GET', `/scheduler?sessionId=${kit.sessionId}`);
  assert.deepEqual(listed.body.shells, { options: [{ id: 'bash', label: 'bash 5.2' }], defaultId: 'bash' });

  const edited = await call('PATCH', `/scheduler/${added.body.id}`, { cron: '*/5 * * * *' });
  assert.equal(edited.body.cron, '*/5 * * * *');
  const bad = await call('PATCH', `/scheduler/${added.body.id}`, { cron: '* * *' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_cron');
  const shell = await call('POST', '/scheduler', { sessionId: kit.sessionId, kind: 'command', text: 'x', shell: 'zsh', when: 'at', at: kit.clock.t + 60_500 });
  assert.equal(shell.body.error, 'unknown_shell');
});

test('the routes carry a command\'s Show window, both ways, and refuse what is not true or false (D595)', async (t) => {
  const { kit, call } = await routes();
  t.after(() => kit.close());
  const plain = await call('POST', '/scheduler', { sessionId: kit.sessionId, kind: 'command', text: 'make', at: kit.clock.t + 60_500 });
  assert.equal(plain.body.showWindow, false, 'in the background unless asked');
  const added = await call('POST', '/scheduler', { sessionId: kit.sessionId, kind: 'command', text: 'make', at: kit.clock.t + 60_500, showWindow: true });
  assert.equal(added.body.showWindow, true);
  const off = await call('PATCH', `/scheduler/${added.body.id}`, { showWindow: false });
  assert.equal(off.body.showWindow, false);
  const bad = await call('PATCH', `/scheduler/${added.body.id}`, { showWindow: 'yes' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_show_window');
});

test('the routes carry enabled, both ways (D291)', async (t) => {
  const { kit, call } = await routes();
  t.after(() => kit.close());
  const added = await call('POST', '/scheduler', { sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500, enabled: false });
  assert.equal(added.body.enabled, false);
  const on = await call('PATCH', `/scheduler/${added.body.id}`, { enabled: true });
  assert.equal(on.body.enabled, true);
  const bad = await call('PATCH', `/scheduler/${added.body.id}`, { enabled: 'yes' });
  assert.equal(bad.body.error, 'invalid_enabled');
});

test('the routes carry enabled and description (D291)', async (t) => {
  const { kit, call } = await routes();
  t.after(() => kit.close());
  const added = await call('POST', '/scheduler', { sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500, enabled: false, description: 'tag' });
  assert.deepEqual([added.body.enabled, added.body.description], [false, 'tag']);
  const edited = await call('PATCH', `/scheduler/${added.body.id}`, { enabled: true, description: '' });
  assert.deepEqual([edited.body.enabled, edited.body.description], [true, '']);
  const bad = await call('PATCH', `/scheduler/${added.body.id}`, { enabled: 'yes' });
  assert.equal(bad.body.error, 'invalid_enabled');
});
