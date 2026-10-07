import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { claim, unclaim } from '../src/chat/delegate.js';

/**
 * When a task fires, and when it does not (chat/scheduler.js).
 *
 * The clock is the test's: each `advance` moves it and ticks once, so a
 * window, a restart and a sleep are each exercised exactly.
 */

test('a task fires in its window, once, as an ordinary user message', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  // Half a second past a whole one, so this is the whole second 6s ahead.
  const at = kit.clock.t + 5_500;
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'what changed today?', at });
  assert.equal(task.at, kit.clock.t + 5_500);

  kit.advance(5_000);
  assert.equal(kit.scheduler.list(kit.sessionId)[0].lastFiredAt, null, 'not yet');

  kit.advance(1_000);
  const fired = kit.scheduler.list(kit.sessionId)[0];
  assert.equal(fired.lastFiredAt, kit.clock.t, 'fired on the tick its time came');
  assert.equal(fired.firedFor, task.at);
  await kit.drain();

  const asked = kit.asked();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].content, 'what changed today?');
  // Kept on the record so the message can be traced to its task — and only
  // that: no `from`, nothing the panel would draw differently.
  assert.equal(asked[0].scheduled, task.id);
  assert.equal(asked[0].from, undefined);
  assert.equal(kit.replies()[0].content, 're: what changed today?');

  // The same time never fires twice.
  kit.advance(1_000);
  kit.advance(60_000);
  await kit.drain();
  assert.equal(kit.asked().length, 1);
});

test('a time that passed while the agent was off is missed, and the task is unchanged', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at: kit.clock.t + 5_500 });
  await kit.scheduler.flush();

  // The agent is off from here; it starts again twenty seconds on.
  kit.clock.t += 20_000;
  kit.restart();
  kit.advance(1_000);
  await kit.drain();

  const [task] = kit.scheduler.list(kit.sessionId);
  assert.equal(task.lastFiredAt, null);
  assert.equal(task.firedFor, null);
  assert.equal(kit.asked().length, 0, 'never sent late');
});

test('across a sleep: inside the grace it fires, past it it is missed', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const soon = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'inside', at: kit.clock.t + 5_500 });
  kit.advance(1_000);
  // Asleep, then one tick 30s after its time: within the default 60.
  kit.advance(4_500 + 30_000);
  assert.equal(kit.scheduler.list(kit.sessionId).find((x) => x.id === soon.id).firedFor, soon.at);
  await kit.drain();

  const late = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'past', at: kit.clock.t + 2_500 });
  kit.advance(1_000);
  // Asleep, then one tick 61s after its time.
  kit.advance(1_500 + 61_000);
  await kit.drain();
  const after = kit.scheduler.list(kit.sessionId).find((x) => x.id === late.id);
  assert.equal(after.lastFiredAt, null, 'past graceSeconds: missed');
  assert.deepEqual(kit.asked().map((m) => m.content), ['inside']);
});

test('the grace is graceSeconds from config', async (t) => {
  const kit = await schedulerAgent({ config: { scheduler: { graceSeconds: 5 } } });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at: kit.clock.t + 2_500 });
  kit.advance(1_000);
  kit.advance(1_500 + 6_000);
  await kit.drain();
  assert.equal(kit.asked().length, 0, '6s late against a 5s grace');
});

test('a time moved later arms the task again, including one that fired', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'again', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.drain();
  assert.equal(kit.asked().length, 1);

  kit.scheduler.update(task.id, { at: kit.clock.t + 10_000 });
  kit.advance(10_000);
  await kit.drain();
  assert.equal(kit.asked().length, 2, 'the new time fired');
});

test('Send now sends at once, leaves the time alone, and the time still fires', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const at = kit.clock.t + 30_500;
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'now and later', at });

  const sent = kit.scheduler.sendNow(task.id);
  assert.equal(sent.at, at, 'the scheduled time is left as it is');
  assert.equal(sent.lastFiredAt, kit.clock.t);
  assert.equal(sent.firedFor, null, 'Send now is not the scheduled fire');
  await kit.drain();
  assert.equal(kit.asked().length, 1);

  kit.advance(31_000);
  await kit.drain();
  assert.equal(kit.asked().length, 2, 'and the scheduled time fired afterwards');
});

test('lastFiredAt is the moment of firing, not of sending', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'waits', at: kit.clock.t + 2_500 });
  // Held, as a subagent call would hold it.
  claim(kit.ctx, kit.sessionId);
  kit.advance(3_000);
  const firedAt = kit.clock.t;
  assert.equal(kit.scheduler.list(kit.sessionId)[0].state, 'queued');

  kit.advance(10_000);
  assert.equal(kit.asked().length, 0, 'still waiting');
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(kit.asked().length, 1);
  assert.equal(kit.scheduler.list(kit.sessionId)[0].lastFiredAt, firedAt);
});

test('a conversation with no model is not answered on a guess', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const bare = kit.conversation('No model', null);
  kit.scheduler.add({ sessionId: bare, prompt: 'p', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.drain([bare]);
  const [task] = kit.scheduler.list(bare);
  assert.match(task.lastError, /no model/i);
  assert.equal(kit.asked(bare).length, 0, 'nothing was sent');
  assert.ok(task.lastFiredAt, 'it did fire');
});

test('a provider failure is handled as for a typed message, and written on the task', async (t) => {
  const failing = stubProvider({ name: 'down', fail: 'the vendor is down' });
  const kit = await schedulerAgent({ providers: [failing] });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.drain();
  assert.equal(kit.asked().length, 1, 'the question is written');
  // A turn that failed before it said anything leaves no reply on disk — the
  // scribe writes a reply once it has words, runs or reasoning — which is
  // what a typed message that fails this way leaves too. The reason is on
  // the task, where the chip shows it.
  assert.equal(kit.replies().length, 0);
  assert.match(kit.scheduler.list(kit.sessionId)[0].lastError, /vendor is down/);
});

test('a time already past is saved, never fires, and a later time arms it again', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.advance(1_000);
  const past = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'p', at: kit.clock.t - 30_000 });
  assert.equal(past.at % 1_000, 0, 'kept to the whole second');
  assert.equal(past.next, null, 'nothing ahead');
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'q', at: kit.clock.t + 5_500 });
  const edited = kit.scheduler.update(task.id, { at: kit.clock.t - 10_000, text: 'q, edited' });
  assert.equal(edited.text, 'q, edited', 'the prompt is saved although its time has passed');
  for (let i = 0; i < 5; i += 1) kit.advance(1_000);
  await kit.drain();
  assert.equal(kit.asked().length, 0, 'neither fired');
  kit.scheduler.update(task.id, { at: kit.clock.t + 2_000 });
  kit.advance(3_000);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['q, edited']);
});

test('a clock set back does not fire the same time twice', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'once', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.drain();
  assert.equal(kit.asked().length, 1);
  // The system clock is corrected backwards, and the window crosses the
  // same time again on the way forward.
  kit.advance(-10_000);
  kit.advance(15_000);
  await kit.drain();
  assert.equal(kit.asked().length, 1, 'firedFor holds it');
});

test('a scheduled turn has no reader of its own, so an approval would park it', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  provider.hold();
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'held', at: kit.clock.t + 2_500 });
  kit.advance(3_000);
  await kit.until(() => provider.asked.length === 1);
  const live = kit.ctx.turns.list().find((x) => x.sessionId === kit.sessionId);
  assert.equal(live.subscribers, 0);
  provider.release();
  await kit.drain();
});
