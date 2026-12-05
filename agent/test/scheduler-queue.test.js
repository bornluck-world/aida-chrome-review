import test from 'node:test';
import assert from 'node:assert/strict';
import { handedOver } from './helpers.js';
import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { claim, unclaim, isClaimed } from '../src/chat/delegate.js';
import { headlessBody, headlessStream } from '../src/chat/headless-turn.js';
import { runChatTurn } from '../src/routes/chat.js';

/**
 * The queue: one entry at a time per conversation, in fire order, and only
 * when the conversation is free (chat/scheduler.js).
 */

const running = (kit, id = kit.sessionId) => kit.scheduler.list(id).filter((x) => x.state === 'running');
const queued = (kit, id = kit.sessionId) => kit.scheduler.list(id).filter((x) => x.state === 'queued');

test('tasks at the same second run one after the other, by time then by when they were added', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const second = kit.clock.t + 3_500;
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'A', at: second });
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'B', at: second });
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'early', at: second - 1_000 });

  provider.hold();
  kit.advance(4_000);
  await kit.until(() => provider.asked.length === 1);
  assert.equal(running(kit).length, 1, 'one at a time');
  assert.equal(queued(kit).length, 2);
  // More ticks while the first is held start nothing.
  for (let i = 0; i < 5; i += 1) {
    kit.advance(1_000);
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(provider.asked.length, 1, 'the next waits for the first to finish');

  provider.release();
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['early', 'A', 'B']);
});

test('a turn running in the conversation holds the entry until it ends', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  // A turn nobody scheduled, as a panel would start one.
  provider.hold();
  const session = kit.ctx.sessions.get(kit.sessionId);
  const typed = runChatTurn(kit.ctx, {
    body: headlessBody(session, { provider, model: provider.model, ask: 'typed' }),
    provider,
    stream: headlessStream(),
    headless: true,
  });
  await kit.until(() => provider.asked.length === 1);

  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'scheduled', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  kit.advance(1_000);
  assert.equal(queued(kit).length, 1, 'Queued while the turn runs');
  assert.equal(provider.asked.length, 1);

  provider.release();
  await typed;
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['typed', 'scheduled']);
});

test('a compaction holds the entry, and so does a subagent call', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.ctx.compactions.start('k-1', { sessionId: kit.sessionId });
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'after compacting', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  kit.advance(1_000);
  assert.equal(queued(kit).length, 1, 'held by the compaction');
  kit.ctx.compactions.done('k-1');
  await kit.drain();
  assert.equal(kit.asked().length, 1);

  claim(kit.ctx, kit.sessionId);
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'after the call', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  kit.advance(1_000);
  assert.equal(queued(kit).length, 1, 'held by the subagent call');
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(kit.asked().length, 2);
});

test('Send now goes to the front, and a second press adds nothing', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  claim(kit.ctx, kit.sessionId);
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'scheduled first', at: kit.clock.t + 2_500 });
  const later = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'sent now', at: kit.clock.t + 600_500 });
  kit.advance(3_000);

  assert.equal(kit.scheduler.sendNow(later.id).state, 'queued');
  const firstPress = kit.scheduler.list(kit.sessionId).find((x) => x.id === later.id).lastFiredAt;
  kit.clock.t += 1_000;
  const again = kit.scheduler.sendNow(later.id);
  assert.equal(again.state, 'queued', 'the button reads Queued');
  assert.equal(again.lastFiredAt, firstPress, 'a second press is not a second fire');
  assert.equal(queued(kit).length, 2);

  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['sent now', 'scheduled first']);
});

test('what a queued entry sends is the prompt as it was when it fired', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'one', at: kit.clock.t + 2_500 });
  claim(kit.ctx, kit.sessionId);
  kit.advance(3_000);
  kit.scheduler.update(task.id, { prompt: 'two' });
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['one']);

  // The next fire sends the edit.
  kit.scheduler.update(task.id, { at: kit.clock.t + 5_000 });
  kit.advance(5_000);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['one', 'two']);
});

test('removing a task drops its waiting entry, so nothing is sent', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'never', at: kit.clock.t + 2_500 });
  claim(kit.ctx, kit.sessionId);
  kit.advance(3_000);
  kit.scheduler.remove(task.id);
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(kit.asked().length, 0);
});

test('a hidden conversation stops firing, and its waiting entry is dropped', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'waiting', at: kit.clock.t + 2_500 });
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'due later', at: kit.clock.t + 10_500 });
  claim(kit.ctx, kit.sessionId);
  kit.advance(3_000);
  assert.equal(queued(kit).length, 1);

  kit.ctx.sessions.hide(kit.sessionId);
  unclaim(kit.ctx, kit.sessionId);
  kit.advance(1_000);
  kit.advance(8_000);
  await kit.drain();
  assert.equal(provider.asked.length, 0, 'nothing was sent');
  assert.equal(queued(kit).length, 0, 'the waiting entry is gone');
  const due = kit.scheduler.list(kit.sessionId).find((x) => x.text === 'due later');
  assert.equal(due.lastFiredAt, null, 'a task in a hidden conversation does not fire');
});

test('conversations run side by side', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const other = kit.conversation('Other');
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'here', at: kit.clock.t + 2_500 });
  kit.scheduler.add({ sessionId: other, prompt: 'there', at: kit.clock.t + 2_500 });
  provider.hold();
  kit.advance(3_000);
  await kit.until(() => provider.asked.length === 2);
  assert.equal(running(kit).length + running(kit, other).length, 2, 'both at once');
  provider.release();
  await kit.drain([kit.sessionId, other]);
});

test('a scheduled turn makes ask_agent into its conversation wait in its line, then ask it (D577; was busy)', async (t) => {
  const child = stubProvider({ name: 'child' });
  let result = null;
  // The parent asks #a1 in round one and reads the answer in round two.
  const parent = {
    name: 'parent',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, workdir }) {
      const last = messages.at(-1);
      const part = Array.isArray(last?.content) ? last.content.find((p) => p.type === 'tool_result') : null;
      if (!part) {
        yield { type: 'tool_use', id: 'call-1', name: 'ask_agent', input: handedOver(workdir, { agent: '#a1', task: 'do it' }) };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      result = JSON.parse(part.content);
      yield { type: 'text', text: 'heard' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  const kit = await schedulerAgent({ providers: [child, parent] });
  t.after(() => kit.close());
  const asker = kit.conversation('Asker', parent);
  kit.ctx.sessions.update(asker, { agents: [{ id: kit.sessionId, provider: null, model: null }] });

  child.hold();
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'scheduled work', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.until(() => child.asked.length === 1);

  const session = kit.ctx.sessions.get(asker);
  const asking = runChatTurn(kit.ctx, {
    body: headlessBody(session, { provider: parent, model: parent.model, ask: 'ask a1' }),
    provider: parent,
    stream: headlessStream(),
    headless: true,
  });
  await kit.until(() => kit.ctx.agentQueue.view(asker).tasks.some((r) => r.call && r.state === 'waiting'));
  assert.equal(result, null, 'not answered busy: it waits');
  assert.equal(child.asked.length, 1, 'the child is not asked while its scheduled turn runs');
  child.release();
  await asking;
  assert.equal(result?.status, 'done', 'asked once the scheduled turn is over');
  assert.equal(child.asked.length, 2);
  assert.deepEqual(kit.ctx.agentQueue.view(asker).tasks, [], 'answered, the row is gone');
  await kit.drain();
});

test('a task already waiting from Send now is not queued again when its time comes', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'once only', at: kit.clock.t + 5_500 });
  claim(kit.ctx, kit.sessionId);
  kit.scheduler.sendNow(task.id);
  kit.advance(6_000);
  assert.equal(kit.scheduler.list(kit.sessionId)[0].firedFor, task.at, 'the time is still marked as fired');
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(kit.asked().length, 1, 'one waiting entry per task');
});

test('a scheduled turn holds its conversation while it runs, as a subagent call does', async (t) => {
  const { isClaimed } = await import('../src/chat/delegate.js');
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  provider.hold();
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'held', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.until(() => provider.asked.length === 1);
  assert.equal(isClaimed(kit.ctx, kit.sessionId), true);
  provider.release();
  await kit.drain();
  assert.equal(isClaimed(kit.ctx, kit.sessionId), false, 'and lets go when it ends');
});

test('Stop on a scheduled turn lets go of the conversation at once, not when the model next speaks', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => { provider.release(); kit.close(); });
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', at: kit.clock.t + 2_500 });
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'second', at: kit.clock.t + 2_500 });

  // Held inside the model, which ignores the abort until it next yields — as
  // a real model awaiting its next chunk, or a running command, does.
  provider.hold();
  kit.advance(3_000);
  await kit.until(() => provider.asked.length === 1);
  const turn = kit.ctx.turns.list().find((x) => x.sessionId === kit.sessionId && x.state === 'running');
  assert.ok(turn, 'the scheduled turn is running');
  assert.equal(running(kit)[0]?.id, first.id);

  kit.ctx.turns.stop(turn.id, { by: 'test' });
  await new Promise((r) => setTimeout(r, 10));
  assert.notEqual(running(kit)[0]?.id, first.id, 'the stopped task no longer reads as running');

  // So the next waiting task starts, still without the model letting go: at
  // once, as the conversation's line moves on by itself (D475).
  await kit.until(() => provider.asked.length === 2);
  provider.release();
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['first', 'second']);
});
