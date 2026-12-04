import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { STATE } from '../src/shell/jobs.js';
import { createHouseCalls } from '../src/chat/house-tools.js';

/**
 * D567: chains. A task names one task to run after it (`then`); that task is
 * set to `when: "next"`, has no time of its own, and fires when a run of the
 * one before it ends, done or failed. Never after a Stop, and a chain never
 * holds the same task twice.
 */

const HOUR = 3_600_000;

/** Three tasks: an `at` one and two next ones, in the kit's conversation. */
function three(kit, sessionId = kit.sessionId) {
  const first = kit.scheduler.add({ sessionId, prompt: 'first', at: kit.clock.t + HOUR, description: 'first' });
  const second = kit.scheduler.add({ sessionId, prompt: 'second', when: 'next', description: 'second' });
  const third = kit.scheduler.add({ sessionId, prompt: 'third', when: 'next', description: 'third' });
  return { first, second, third };
}

const byId = (kit, id, sessionId = kit.sessionId) => kit.scheduler.list(sessionId).find((t) => t.id === id);
const refused = (fn, code) => assert.throws(fn, (err) => err.code === code, `refused ${code}`);

test('a next task has no time; a task names one to run after it, and the next one says which it runs after', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const { first, second, third } = three(kit);
  assert.deepEqual([second.when, second.at, second.cron, second.next, second.after, second.then], ['next', null, null, null, null, null]);
  kit.scheduler.update(first.id, { then: second.id });
  kit.scheduler.update(second.id, { then: third.id });
  assert.equal(byId(kit, first.id).then, second.id);
  assert.equal(byId(kit, second.id).after, first.id);
  assert.equal(byId(kit, third.id).after, second.id);
  assert.equal(byId(kit, first.id).after, null);
  // None, again.
  kit.scheduler.update(second.id, { then: '' });
  assert.equal(byId(kit, second.id).then, null);
  assert.equal(byId(kit, third.id).after, null);
  // Its time passing fires nothing of its own.
  kit.advance(2 * HOUR);
  assert.equal(byId(kit, second.id).lastFiredAt, null);
});

test('a chain never holds a task twice: itself, a loop of two or three, a second task before it, or a task with a time', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const a = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'a', when: 'next' });
  const b = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'b', when: 'next' });
  const c = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'c', when: 'next' });
  const timed = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'timed', at: kit.clock.t + HOUR });

  refused(() => kit.scheduler.update(a.id, { then: a.id }), 'then_loop');
  kit.scheduler.update(a.id, { then: b.id });
  refused(() => kit.scheduler.update(b.id, { then: a.id }), 'then_loop');
  kit.scheduler.update(b.id, { then: c.id });
  refused(() => kit.scheduler.update(c.id, { then: a.id }), 'then_loop');
  refused(() => kit.scheduler.update(c.id, { then: b.id }), 'then_taken');
  refused(() => kit.scheduler.update(timed.id, { then: b.id }), 'then_taken');
  refused(() => kit.scheduler.update(c.id, { then: timed.id }), 'then_not_next');
  // Another conversation's, or one that is not there.
  const elsewhere = kit.conversation('Other');
  const theirs = kit.scheduler.add({ sessionId: elsewhere, prompt: 'theirs', when: 'next' });
  refused(() => kit.scheduler.update(c.id, { then: theirs.id }), 'then_not_found');
  refused(() => kit.scheduler.update(c.id, { then: 't-zzzz-0000' }), 'then_not_found');
  // Nothing changed by a refusal.
  assert.deepEqual(kit.scheduler.list(kit.sessionId).map((x) => [x.id, x.then]), [[a.id, b.id], [b.id, c.id], [c.id, null], [timed.id, null]]);
  // The one before it may name it again, as it stands.
  kit.scheduler.update(a.id, { then: b.id, description: 'same' });
  assert.equal(byId(kit, a.id).then, b.id);
});

test('added after a task, in one step; that task may have only one next', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', at: kit.clock.t + HOUR });
  const second = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'second', when: 'next', after: first.id });
  assert.equal(second.after, first.id);
  assert.equal(byId(kit, first.id).then, second.id);
  refused(() => kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'again', when: 'next', after: first.id }), 'after_taken');
  refused(() => kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'timed', at: kit.clock.t + HOUR, after: second.id }), 'then_not_next');
  refused(() => kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'x', when: 'next', after: 't-zzzz-0000' }), 'after_not_found');
  assert.equal(kit.scheduler.list(kit.sessionId).length, 2, 'nothing added by a refusal');
});

test('removing either end lets go of the link; a duplicate carries none; a next task given a time leaves its chain', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const { first, second, third } = three(kit);
  kit.scheduler.update(first.id, { then: second.id });
  kit.scheduler.update(second.id, { then: third.id });

  const copy = kit.scheduler.copy(first.id);
  assert.equal(copy.then, null, 'a duplicate does not take the next');
  assert.equal(byId(kit, second.id).after, first.id);

  kit.scheduler.remove(third.id);
  assert.equal(byId(kit, second.id).then, null, 'its next removed');
  kit.scheduler.remove(first.id);
  assert.equal(byId(kit, second.id).after, null, 'what it ran after removed');

  const head = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'head', at: kit.clock.t + HOUR });
  kit.scheduler.update(head.id, { then: second.id });
  kit.scheduler.update(second.id, { when: 'at', at: kit.clock.t + HOUR });
  assert.equal(byId(kit, head.id).then, null, 'no longer a next task: let go');
});

test('a chain read from disk is held to the same rules', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const { first, second, third } = three(kit);
  kit.scheduler.update(first.id, { then: second.id });
  kit.scheduler.update(second.id, { then: third.id });
  await kit.scheduler.flush();
  const file = join(kit.ctx.config.home, 'scheduler.json');
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  // Edited by hand: a loop back to the second, and the first pointing at a task with a time.
  const find = (id) => onDisk.tasks.find((x) => x.id === id);
  find(third.id).then = second.id;
  const timed = { ...find(first.id), id: 't-aaaa-0001', then: first.id };
  onDisk.tasks.push(timed);
  writeFileSync(file, JSON.stringify(onDisk));
  kit.restart();
  const after = Object.fromEntries(kit.scheduler.list(kit.sessionId).map((x) => [x.id, x.then]));
  assert.equal(after[first.id], second.id, 'kept');
  assert.equal(after[second.id], third.id, 'kept');
  assert.equal(after[third.id], null, 'the loop dropped');
  assert.equal(after['t-aaaa-0001'], null, 'a link to a task with a time dropped');
});

test('a loop read from disk where each task has one before it is cut', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const a = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'a', when: 'next' });
  const b = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'b', when: 'next' });
  kit.scheduler.update(a.id, { then: b.id });
  await kit.scheduler.flush();
  const file = join(kit.ctx.config.home, 'scheduler.json');
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  // b → a by hand: a → b → a, each with exactly one before it.
  onDisk.tasks.find((x) => x.id === b.id).then = a.id;
  writeFileSync(file, JSON.stringify(onDisk));
  kit.restart();
  const links = kit.scheduler.list(kit.sessionId).map((x) => x.then).filter(Boolean);
  assert.equal(links.length, 1, `one link left of the loop: ${JSON.stringify(links)}`);
});

test('a run that ends fires the next, and the next the one after it, in order', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const { first, second, third } = three(kit);
  kit.scheduler.update(first.id, { then: second.id });
  kit.scheduler.update(second.id, { then: third.id });
  kit.advance(HOUR);
  await kit.until(() => kit.asked().length === 3);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['first', 'second', 'third']);
  assert.ok(byId(kit, third.id).lastFiredAt, 'the last one fired');
  // Send now on the first runs the chain too.
  kit.scheduler.sendNow(first.id);
  await kit.until(() => kit.asked().length === 6);
  await kit.drain();
  assert.deepEqual(kit.asked().slice(3).map((m) => m.content), ['first', 'second', 'third']);
});

test('a failed run fires its next too', async (t) => {
  const broken = stubProvider({ name: 'broken', fail: 'down' });
  const good = stubProvider();
  const kit = await schedulerAgent({ providers: [good, broken] });
  t.after(() => kit.close());
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', provider: 'broken', at: kit.clock.t + HOUR });
  const second = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'second', when: 'next', after: first.id });
  kit.scheduler.sendNow(first.id);
  await kit.until(() => byId(kit, second.id).lastFiredAt);
  await kit.drain();
  assert.match(byId(kit, first.id).lastError ?? '', /down/);
  assert.equal(good.asked.at(-1), 'second', 'the next one was sent');
});

test('not after a Stop, and not to a next task switched off', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', at: kit.clock.t + HOUR });
  const second = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'second', when: 'next', after: first.id });

  provider.hold();
  kit.scheduler.sendNow(first.id);
  await kit.until(() => kit.ctx.turns.list().some((x) => x.state === 'running'));
  const turn = kit.ctx.turns.list().find((x) => x.state === 'running');
  kit.ctx.turns.stop(turn.id, { by: 'test' });
  provider.release();
  await kit.drain();
  assert.equal(byId(kit, second.id).lastFiredAt, null, 'stopped: the chain ends there');

  kit.scheduler.update(second.id, { enabled: false });
  kit.scheduler.sendNow(first.id);
  await kit.drain();
  assert.equal(byId(kit, second.id).lastFiredAt, null, 'off: not fired');
  assert.deepEqual(provider.asked, ['first', 'first']);
});

/** Jobs that exit as told, so no window opens. */
function exitingJobs(snapshot) {
  return {
    create() { return { id: 'job-1', state: STATE.RUNNING, buffer: [], events: new EventEmitter() }; },
    start(job) { job.state = STATE.RUNNING; },
    decide() { return true; },
    awaitCommandExit: async () => snapshot,
    output: () => '',
  };
}

for (const [name, snapshot, fires] of [
  ['exits, 0 or not', { exitCode: 3, killed: false, timedOut: false }, true],
  ['times out', { exitCode: null, killed: true, timedOut: true }, true],
  ['is stopped', { exitCode: null, killed: true, timedOut: false }, false],
]) {
  test(`a command that ${name} ${fires ? 'fires' : 'does not fire'} its next`, async (t) => {
    const kit = await schedulerAgent();
    t.after(() => kit.close());
    kit.ctx.jobs = exitingJobs(snapshot);
    const first = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'make', at: kit.clock.t + HOUR });
    const second = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'after the build', when: 'next', after: first.id });
    kit.scheduler.sendNow(first.id);
    if (fires) await kit.until(() => byId(kit, second.id).lastFiredAt);
    else await new Promise((r) => setTimeout(r, 200));
    await kit.drain();
    assert.equal(Boolean(byId(kit, second.id).lastFiredAt), fires);
  });
}

/* ---------- the model's tools ---------- */

async function tools(kit) {
  kit.ctx.sessions.update(kit.sessionId, { autoTasks: true });
  const calls = createHouseCalls(kit.ctx, { turn: { id: 'turn-1', emit() {} }, sessionId: kit.sessionId });
  return async (name, input) => JSON.parse((await calls.run(name, input)).content);
}

test('the model adds a next task after another, links and unlinks one, and is refused a loop', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const use = await tools(kit);
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', at: kit.clock.t + HOUR });

  const added = await use('schedule_task', { text: 'second', when: 'next', after: first.id });
  assert.equal(added.status, 'scheduled', JSON.stringify(added));
  assert.equal(added.after, first.id);
  assert.equal(byId(kit, first.id).then, added.id);

  const lonely = await use('schedule_task', { text: 'third', when: 'next' });
  assert.equal(lonely.status, 'refused', 'a next task needs after');

  const third = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'third', when: 'next' });
  const linked = await use('update_task', { id: added.id, then: third.id });
  assert.equal(linked.status, 'updated', JSON.stringify(linked));
  assert.equal(linked.then, third.id);
  const loop = await use('update_task', { id: third.id, then: added.id });
  assert.equal(loop.status, 'then_taken');
  const self = await use('update_task', { id: third.id, then: third.id });
  assert.equal(self.status, 'then_loop');

  const listed = await use('list_tasks', {});
  const read = Object.fromEntries(listed.tasks.map((x) => [x.id, x]));
  assert.equal(read[added.id].after, first.id);
  assert.equal(read[added.id].then, third.id);

  const cleared = await use('update_task', { id: added.id, then: '' });
  assert.equal(cleared.then, null);
});
