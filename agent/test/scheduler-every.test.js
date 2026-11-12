import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { claim, unclaim } from '../src/chat/delegate.js';

/**
 * `when: "every"` (D289): a cron line, fired at second 0 of each minute it
 * names, under the same window, grace, queue and missed rule as `at`.
 */

const MINUTE = 60_000;
/** The next minute boundary after the kit's clock. */
const nextMinute = (kit) => Math.ceil(kit.clock.t / MINUTE) * MINUTE;
/** Move the clock to half a second past `ms` and tick. */
const reach = (kit, ms) => kit.advance(ms + 500 - kit.clock.t);
/** The cron line naming exactly the local minute `ms` is in. */
const lineFor = (ms) => {
  const d = new Date(ms);
  return `${d.getMinutes()} ${d.getHours()} ${d.getDate()} ${d.getMonth() + 1} *`;
};

test('an every task fires on each minute its line names, once a minute', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *' });
  assert.equal(task.when, 'every');
  assert.equal(task.at, null);
  const m = nextMinute(kit);
  assert.equal(task.next, m, 'the next minute, at second 0');

  reach(kit, m);
  await kit.drain();
  kit.advance(1_000);
  kit.advance(20_000);
  await kit.drain();
  assert.equal(provider.asked.length, 1, 'once in its minute, however many ticks');

  reach(kit, m + MINUTE);
  await kit.drain();
  assert.equal(provider.asked.length, 2, 'and again the next minute');
  assert.equal(kit.scheduler.list(kit.sessionId)[0].firedFor, m + MINUTE);
});

test('a minute the line does not name does not fire', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const m = nextMinute(kit);
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'only then', when: 'every', cron: lineFor(m + MINUTE) });
  reach(kit, m);
  await kit.drain();
  assert.equal(provider.asked.length, 0);
  reach(kit, m + MINUTE);
  await kit.drain();
  assert.deepEqual(provider.asked.map((p) => p.includes('only then')), [true]);
});

test('an occurrence that passed while the agent was off is missed; the next one fires', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *' });
  await kit.scheduler.flush();
  const m = nextMinute(kit);
  kit.clock.t = m + 30_000;
  kit.restart();
  kit.scheduler.tick();
  await kit.drain();
  assert.equal(provider.asked.length, 0, 'the minute began before the agent did');
  reach(kit, m + MINUTE);
  await kit.drain();
  assert.equal(provider.asked.length, 1);
});

test('after a sleep only the minute it wakes in can fire; the ones slept through are missed', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *' });
  // One tick three minutes and ten seconds on, as after a sleep.
  kit.advance(nextMinute(kit) + 3 * MINUTE + 10_000 - kit.clock.t);
  await kit.drain();
  assert.equal(provider.asked.length, 1, 'one, for the minute it woke in; not four');
});

test('a minute reached later than the grace is missed', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider], config: { scheduler: { graceSeconds: 5 } } });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *' });
  kit.advance(nextMinute(kit) + 10_000 - kit.clock.t);
  await kit.drain();
  assert.equal(provider.asked.length, 0, 'ten seconds late, five allowed');
});

test('an occurrence that comes while the last one still waits is skipped, not queued behind it', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *' });
  claim(kit.ctx, kit.sessionId);
  const m = nextMinute(kit);
  reach(kit, m);
  const firstFire = kit.scheduler.list(kit.sessionId)[0].lastFiredAt;
  reach(kit, m + MINUTE);
  assert.equal(kit.scheduler.list(kit.sessionId)[0].state, 'queued');
  assert.equal(kit.scheduler.list(kit.sessionId)[0].lastFiredAt, firstFire, 'the skipped one is not a fire');
  unclaim(kit.ctx, kit.sessionId);
  await kit.drain();
  assert.equal(provider.asked.length, 1, 'one send, not two');
});

test('a bad cron line is refused with the reason, and switching between at and every works both ways', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', when: 'every', cron: '* 25 * * *' }),
    (err) => err.code === 'invalid_cron' && /hour 25 is out of range/.test(err.message));
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', when: 'sometimes' }), (err) => err.code === 'invalid_when');

  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500 });
  const every = kit.scheduler.update(task.id, { when: 'every', cron: '@hourly' });
  assert.deepEqual([every.when, every.at, every.cron], ['every', null, '@hourly']);
  assert.ok(Number.isFinite(every.next));
  assert.throws(() => kit.scheduler.update(task.id, { cron: 'nope' }), (err) => err.code === 'invalid_cron');
  const back = kit.scheduler.update(task.id, { when: 'at', at: kit.clock.t + 120_500 });
  assert.deepEqual([back.when, back.cron], ['at', null]);
  assert.equal(back.at, Math.floor((kit.clock.t + 120_500) / 1_000) * 1_000);
});

test('a task saved before D289 — prompt and at — still loads, as a prompt at a time', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const at = Math.floor((kit.clock.t + 60_500) / 1_000) * 1_000;
  writeFileSync(join(kit.ctx.config.home, 'scheduler.json'), JSON.stringify({
    tasks: [{ id: 't-old-0001', sessionId: kit.sessionId, prompt: 'from before', at, createdAt: 1, updatedAt: 1, firedFor: null, lastFiredAt: null, lastError: null }],
  }));
  kit.restart();
  const [task] = kit.scheduler.list(kit.sessionId);
  assert.deepEqual([task.kind, task.text, task.when, task.at, task.cron, task.shell], ['prompt', 'from before', 'at', at, null, null]);
  kit.scheduler.update(task.id, { text: 'from before, edited' });
  await kit.scheduler.flush();
  const onDisk = JSON.parse(readFileSync(join(kit.ctx.config.home, 'scheduler.json'), 'utf8')).tasks[0];
  assert.equal(onDisk.text, 'from before, edited');
  assert.equal(onDisk.prompt, undefined, 'written back in the new shape');
});

/* ---------- on and off (D291) ---------- */

test('an off task does not fire on its time; Send now still sends it; back on, it fires from then on', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const every = kit.scheduler.add({ sessionId: kit.sessionId, text: 'tick', when: 'every', cron: '* * * * *', enabled: false });
  const once = kit.scheduler.add({ sessionId: kit.sessionId, text: 'once', at: kit.clock.t + 2_500 });
  assert.equal(every.enabled, false);
  assert.equal(every.next, null, 'no next time while off');
  kit.scheduler.update(once.id, { enabled: false });
  // At least 5 s ahead (D395): with the clock under 2.5 s before a minute,
  // the once task's time fell after it, inside the next window, and fired
  // once back on — the intermittent failure on the watch list since D361.
  const m = nextMinute(kit) - kit.clock.t < 5_000 ? nextMinute(kit) + MINUTE : nextMinute(kit);
  reach(kit, m);
  await kit.drain();
  assert.equal(provider.asked.length, 0, 'neither fired');

  kit.scheduler.sendNow(every.id);
  await kit.drain();
  assert.equal(provider.asked.length, 1, 'Send now does not care');

  const back = kit.scheduler.update(every.id, { enabled: true });
  assert.equal(back.next, m + MINUTE);
  kit.scheduler.update(once.id, { enabled: true });
  reach(kit, m + MINUTE);
  await kit.drain();
  assert.deepEqual(provider.asked.map((p) => p.includes('tick') ? 'tick' : 'once'), ['tick', 'tick'],
    'the every task fires again; the once task, whose time passed while off, stays missed');
});

test('enabled is true or false, an older task reads as on, and a duplicate is always off', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500, enabled: 'no' }), (err) => err.code === 'invalid_enabled');
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500 });
  assert.equal(task.enabled, true, 'on unless said');
  assert.throws(() => kit.scheduler.update(task.id, { enabled: 1 }), (err) => err.code === 'invalid_enabled');
  assert.equal(kit.scheduler.copy(task.id).enabled, false, 'a duplicate of an on task is off, as an added one is in the panel');
  kit.scheduler.update(task.id, { enabled: false });
  assert.equal(kit.scheduler.copy(task.id).enabled, false);
  const at = Math.floor((kit.clock.t + 60_500) / 1_000) * 1_000;
  writeFileSync(join(kit.ctx.config.home, 'scheduler.json'), JSON.stringify({
    tasks: [{ id: 't-old-0002', sessionId: kit.sessionId, prompt: 'older', at, createdAt: 1, updatedAt: 1 }],
  }));
  kit.restart();
  assert.equal(kit.scheduler.list(kit.sessionId)[0].enabled, true);
});

test('a description is text up to 200 characters, empty by default, and a copy keeps it (D291)', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500 });
  assert.equal(task.description, '');
  assert.equal(kit.scheduler.update(task.id, { description: 'nightly' }).description, 'nightly');
  assert.equal(kit.scheduler.copy(task.id).description, 'nightly');
  assert.throws(() => kit.scheduler.update(task.id, { description: 'x'.repeat(201) }), (err) => err.code === 'description_too_long');
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, text: 'x', at: kit.clock.t + 60_500, description: 5 }), (err) => err.code === 'invalid_description');
  assert.equal(kit.scheduler.update(task.id, { description: '' }).description, '');
});
