import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulerAgent } from './scheduler-kit.js';

/**
 * A prompt task's own model (D363), and a ping (D366, Prompt only before it):
 * what a task may choose about how it is sent, and what reaches the provider
 * when it does.
 */

/** A provider that records the whole request: messages, system, tools, model. */
function recorder(name, { model = `${name}-1`, models = null } = {}) {
  const calls = [];
  return {
    calls,
    name,
    type: 'stub',
    model,
    ...(models ? { models } : {}),
    supportsTools: true,
    async *stream({ messages, system, tools, model: asked, effort }) {
      calls.push({ messages, system, tools: (tools ?? []).map((t) => t.name), model: asked, effort });
      yield { type: 'text', text: `${name} answered` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** A conversation with something in it to leave out: history, instruction, memory. */
function furnished(kit) {
  kit.ctx.sessions.update(kit.sessionId, {
    instruction: 'You are the release bot.',
    effort: 'high',
    shortMemory: 'We shipped 1.2 yesterday.',
    messages: [
      { id: 'm-1', role: 'user', content: 'earlier question' },
      { id: 'm-2', role: 'assistant', content: 'earlier answer' },
    ],
  });
}

test('a task with its own model is sent with it; the conversation keeps its own', async (t) => {
  const own = recorder('own');
  const other = recorder('other');
  const kit = await schedulerAgent({ providers: [own, other] });
  t.after(() => kit.close());
  furnished(kit);

  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'status?', provider: 'other', model: 'other-9', at: kit.clock.t + 60_500 });
  assert.deepEqual([task.kind, task.provider, task.model], ['prompt', 'other', 'other-9']);
  kit.scheduler.sendNow(task.id);
  await kit.drain();

  assert.equal(own.calls.length, 0);
  assert.equal(other.calls.length, 1);
  assert.equal(other.calls[0].model, 'other-9');
  assert.equal(other.calls[0].effort ?? null, null, "the conversation's rung stays with the conversation's model");
  const session = kit.ctx.sessions.get(kit.sessionId);
  assert.deepEqual([session.provider, session.model], ['own', 'own-1'], 'its binding untouched');
  const reply = kit.replies().at(-1);
  assert.equal(reply.content, 'other answered');
  assert.deepEqual([reply.provider, reply.model], ['other', 'other-9'], 'the reply says who answered');

  // Back to the conversation's own: provider null.
  kit.scheduler.update(task.id, { provider: null });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(own.calls.length, 1);
  assert.equal(own.calls[0].model, 'own-1');
});

test('a task model that is gone, or no longer offered, fails the send and falls back to nothing', async (t) => {
  const own = recorder('own');
  const other = recorder('other', { models: ['other-1'] });
  const kit = await schedulerAgent({ providers: [own, other] });
  t.after(() => kit.close());

  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', provider: 'other', model: 'other-old', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError, /no longer offers other-old/);
  assert.equal(own.calls.length + other.calls.length, 0, 'not sent to another');
});

test('a ping sends its text alone: no history, instruction, memory, tools or clock', async (t) => {
  const own = recorder('own');
  const kit = await schedulerAgent({ providers: [own] });
  t.after(() => kit.close());
  furnished(kit);

  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'just this', at: kit.clock.t + 60_500 });
  assert.equal(task.kind, 'ping');
  kit.scheduler.sendNow(task.id);
  await kit.drain();

  assert.equal(own.calls.length, 1);
  const [call] = own.calls;
  assert.deepEqual(call.messages, [{ role: 'user', content: 'just this' }]);
  assert.ok(!call.system, `no system prompt at all, got: ${JSON.stringify(call.system)}`);
  assert.deepEqual(call.tools, []);
  // Still written into the conversation, so the result can be read there.
  assert.equal(kit.asked().at(-1).content, 'just this');
  assert.equal(kit.replies().at(-1).content, 'own answered');

  // A prompt again: the full context.
  kit.scheduler.update(task.id, { kind: 'prompt' });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  const full = own.calls[1];
  assert.ok(full.messages.length > 1, 'the history');
  assert.match(full.system, /release bot/);
  assert.match(full.system, /shipped 1\.2/);
});

test('what is refused, what a command keeps, and what a duplicate keeps', async (t) => {
  const kit = await schedulerAgent({ providers: [recorder('own'), recorder('other')] });
  t.after(() => kit.close());
  const at = kit.clock.t + 60_500;
  const add = (over) => kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at, ...over });

  assert.throws(() => add({ provider: 'nobody' }), { code: 'unknown_provider' });
  assert.throws(() => add({ model: 'm-1' }), { code: 'invalid_model' });
  assert.throws(() => add({ kind: 'pong' }), { code: 'invalid_kind' });
  // An empty ping sends "ping"; an empty prompt is still refused.
  assert.equal(add({ kind: 'ping', prompt: '  ' }).text, 'ping');
  assert.throws(() => add({ prompt: '  ' }), { code: 'empty_prompt' });

  // A command runs no model: none is kept.
  const command = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', provider: 'other', at });
  assert.deepEqual([command.provider, command.model], [null, null]);
  // Not even checked for one: a command naming a provider that is gone is still a command.
  assert.doesNotThrow(() => kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hi', provider: 'nobody', at }));

  // Another provider without a model is that provider's default.
  const task = add({ kind: 'ping', provider: 'other', model: 'other-9' });
  assert.deepEqual([kit.scheduler.update(task.id, { provider: 'own' }).model], [null]);

  const copy = kit.scheduler.copy(task.id);
  assert.deepEqual([copy.kind, copy.provider, copy.model], ['ping', 'own', null]);
});

test('the routes take a ping and a model; the model\'s schedule_task adds a ping but cannot choose its model', async (t) => {
  const kit = await schedulerAgent({ providers: [recorder('own'), recorder('other')] });
  t.after(() => kit.close());
  const auth = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const post = await kit.agent.fetch('/scheduler', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ sessionId: kit.sessionId, kind: 'ping', text: 'p', provider: 'other', model: 'other-9', at: kit.clock.t + 60_500 }),
  }).then((r) => r.json());
  assert.deepEqual([post.kind, post.provider, post.model], ['ping', 'other', 'other-9']);
  const patched = await kit.agent.fetch(`/scheduler/${post.id}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ provider: null, kind: 'prompt' }),
  }).then((r) => r.json());
  assert.deepEqual([patched.kind, patched.provider, patched.model], ['prompt', null, null]);

  // schedule_task names its fields; anything else in the model's input is dropped.
  const { createHouseCalls } = await import('../src/chat/house-tools.js');
  kit.ctx.sessions.update(kit.sessionId, { autoTasks: true });
  const turn = { id: 'n-test', emit: () => {} };
  const house = createHouseCalls(kit.ctx, { turn, sessionId: kit.sessionId, refresh: () => {} });
  const soon = new Date(Date.now() + 3_600_000);
  const local = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}T${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}`;
  const said = await house.run('schedule_task', { text: 'from the model', when: 'at', at: local, provider: 'other', model: 'other-9' });
  assert.equal(said.isError, false, said.content);
  const made = kit.scheduler.list(kit.sessionId).find((x) => x.text === 'from the model');
  assert.ok(made, 'the model added it');
  assert.deepEqual([made.kind, made.provider, made.model], ['prompt', null, null], "the conversation's model, full context");

  // A ping it may add, switched on; an empty one sends "ping".
  const pinged = await house.run('schedule_task', { kind: 'ping', text: '', when: 'at', at: local, provider: 'other' });
  assert.equal(pinged.isError, false, pinged.content);
  const ping = kit.scheduler.list(kit.sessionId).find((x) => x.kind === 'ping');
  assert.deepEqual([ping.text, ping.enabled, ping.provider], ['ping', true, null]);
  // And turn a prompt into one.
  const changed = await house.run('update_task', { id: made.id, kind: 'ping' });
  assert.equal(changed.isError, false, changed.content);
  assert.equal(kit.scheduler.list(kit.sessionId).find((x) => x.id === made.id).kind, 'ping');
});

/* ---------- a chosen model's rung and cache length (D375) ---------- */

/** A recorder that also offers the hour-long cache, and records what was asked of it. */
function hourly(name) {
  const base = recorder(name);
  const calls = [];
  return {
    ...base,
    calls,
    options: { efforts: ['low', 'medium', 'high'], effort: 'high', cacheTtls: ['5m', '1h'] },
    async *stream({ model: asked, effort, cacheTtl }) {
      calls.push({ model: asked, effort, cacheTtl });
      yield { type: 'text', text: `${name} answered` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
}

test('a task on its own model is sent with its own rung and cache length; on the conversation\'s, with the conversation\'s', async (t) => {
  const own = hourly('own');
  const other = hourly('other');
  const kit = await schedulerAgent({ providers: [own, other] });
  t.after(() => kit.close());
  kit.ctx.sessions.update(kit.sessionId, { effort: 'medium', cacheTtl: '5m' });

  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', provider: 'other', model: 'other-9', effort: 'low', cacheTtl: '5m', at: kit.clock.t + 60_500 });
  assert.deepEqual([task.effort, task.cacheTtl], ['low', '5m']);
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.deepEqual(other.calls.at(-1), { model: 'other-9', effort: 'low', cacheTtl: null });

  // Its own model at the hour, the default (D604): not the conversation's
  // five minutes, though that is set.
  kit.scheduler.update(task.id, { cacheTtl: null });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.equal(other.calls.at(-1).cacheTtl, '1h');
  assert.equal(other.calls.at(-1).effort, 'low', 'the rung kept');

  // The conversation's model: the conversation's rung and five minutes, and the task keeps neither.
  const back = kit.scheduler.update(task.id, { provider: null });
  assert.deepEqual([back.effort, back.cacheTtl], [null, null]);
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.deepEqual(own.calls.at(-1), { model: 'own-1', effort: 'medium', cacheTtl: null });
});

test('another model starts the rung and cache length over, unless they come with it; what is refused', async (t) => {
  const kit = await schedulerAgent({ providers: [hourly('own'), hourly('other')] });
  t.after(() => kit.close());
  const at = kit.clock.t + 60_500;
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', provider: 'other', model: 'a', effort: 'low', cacheTtl: '5m', at });

  // The same model: only what is sent changes.
  assert.deepEqual(['effort', 'cacheTtl'].map((k) => kit.scheduler.update(task.id, { text: 'q' })[k]), ['low', '5m']);
  assert.equal(kit.scheduler.update(task.id, { effort: 'medium' }).cacheTtl, '5m');
  // Another model: both start over.
  const moved = kit.scheduler.update(task.id, { model: 'b' });
  assert.deepEqual([moved.effort, moved.cacheTtl], [null, null]);
  // Another model with its own.
  const set = kit.scheduler.update(task.id, { model: 'c', effort: 'high', cacheTtl: '5m' });
  assert.deepEqual([set.effort, set.cacheTtl], ['high', '5m']);
  // A duplicate keeps both.
  const copy = kit.scheduler.copy(task.id);
  assert.deepEqual([copy.effort, copy.cacheTtl], ['high', '5m']);

  const add = (over) => kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at, ...over });
  assert.throws(() => add({ effort: 'low' }), { code: 'invalid_effort' }, 'a rung needs a chosen model');
  assert.throws(() => add({ provider: 'other', effort: 7 }), { code: 'invalid_effort' });
  assert.throws(() => add({ provider: 'other', cacheTtl: '2h' }), { code: 'invalid_cache' });
  // With the conversation's model five minutes is no choice: not kept.
  assert.equal(add({ cacheTtl: '5m' }).cacheTtl, null);
  // A command runs no model.
  const command = kit.scheduler.update(task.id, { kind: 'command' });
  assert.deepEqual([command.provider, command.effort, command.cacheTtl], [null, null, null]);
});

test('the routes take a task\'s rung and cache length', async (t) => {
  const kit = await schedulerAgent({ providers: [hourly('own'), hourly('other')] });
  t.after(() => kit.close());
  const auth = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const added = await kit.agent.fetch('/scheduler', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ sessionId: kit.sessionId, kind: 'prompt', text: 'p', provider: 'other', model: 'a', effort: 'low', cacheTtl: '5m', when: 'at', at: kit.clock.t + 60_500 }),
  });
  assert.equal(added.status, 201);
  const task = await added.json();
  assert.deepEqual([task.effort, task.cacheTtl], ['low', '5m']);
  const patched = await kit.agent.fetch(`/scheduler/${task.id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ effort: 'high' }) });
  assert.equal((await patched.json()).effort, 'high');
});
