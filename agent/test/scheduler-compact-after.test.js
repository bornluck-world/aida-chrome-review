import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { createHouseCalls } from '../src/chat/house-tools.js';
import { isClaimed } from '../src/chat/delegate.js';

/**
 * D619: Compact after. A prompt task ticked to compact has its conversation
 * compacted once its run is over, however full the window, and only then does
 * its chain go on: run, compact, then `then`. Not after a failed run; a
 * compaction that fails still lets the chain go on, and says so on the task.
 */

const HOUR = 3_600_000;

/** A compaction that waits for the test: `open()` ends the one under way. */
function heldCompact() {
  const calls = [];
  let open = null;
  return {
    calls,
    open(result = { ok: true, replaced: 2 }) {
      const go = open;
      open = null;
      go?.(result);
    },
    fn: (kit) => (id, options) => {
      calls.push({ id, options, claimed: isClaimed(kit.ctx, id) });
      return new Promise((resolve) => { open = resolve; });
    },
  };
}

async function compactKit(t, { providers } = {}) {
  const held = heldCompact();
  const holder = {};
  const kit = await schedulerAgent({ ...(providers ? { providers } : {}), compact: (id, options) => holder.fn(id, options) });
  t.after(() => kit.close());
  holder.fn = held.fn(kit);
  return { kit, held };
}

const byId = (kit, id) => kit.scheduler.list(kit.sessionId).find((x) => x.id === id);

test('Compact after is a prompt\'s alone, true or false, kept on copy and changed by update', async (t) => {
  const { kit } = await compactKit(t);
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'q', compactAfter: true, at: kit.clock.t + HOUR });
  assert.equal(prompt.compactAfter, true);
  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'p', compactAfter: true, at: kit.clock.t + HOUR });
  assert.equal(ping.compactAfter, false, 'a ping is aside: nothing of it is compacted');
  const plain = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'q', at: kit.clock.t + HOUR });
  assert.equal(plain.compactAfter, false, 'off unless ticked');
  assert.throws(() => kit.scheduler.add({ sessionId: kit.sessionId, text: 'q', compactAfter: 'yes', at: kit.clock.t + HOUR }), /compactAfter must be true or false/);

  assert.equal(kit.scheduler.update(plain.id, { compactAfter: true }).compactAfter, true);
  assert.equal(kit.scheduler.update(plain.id, { kind: 'ping' }).compactAfter, false, 'a prompt made a ping loses it');
  assert.equal(kit.scheduler.copy(prompt.id).compactAfter, true);

  // Through the route, as the Scheduler tab saves it.
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const res = await kit.agent.fetch(`/scheduler/${prompt.id}`, { method: 'PATCH', headers, body: JSON.stringify({ compactAfter: false }) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).compactAfter, false);
  const made = await kit.agent.fetch('/scheduler', { method: 'POST', headers, body: JSON.stringify({ sessionId: kit.sessionId, text: 'r', compactAfter: true, at: kit.clock.t + HOUR }) });
  assert.equal((await made.json()).compactAfter, true);
});

test('a ticked prompt compacts after a short run, once the conversation is let go; an unticked one does not', async (t) => {
  const { kit, held } = await compactKit(t);
  const plain = kit.scheduler.add({ sessionId: kit.sessionId, text: 'plain', at: kit.clock.t + HOUR });
  kit.scheduler.sendNow(plain.id);
  await kit.drain();
  assert.equal(held.calls.length, 0, 'under the window\'s line, unticked: nothing');

  const ticked = kit.scheduler.add({ sessionId: kit.sessionId, text: 'ticked', compactAfter: true, at: kit.clock.t + HOUR });
  kit.scheduler.sendNow(ticked.id);
  await kit.drain();
  await kit.until(() => held.calls.length === 1);
  assert.deepEqual(held.calls.map((c) => [c.id, c.options, c.claimed]), [[kit.sessionId, {}, false]],
    'with the conversation\'s own model, after the conversation is let go');
  held.open();
});

test('run, then compact, then the next task: the chain waits for the summary', async (t) => {
  const provider = stubProvider();
  const { kit, held } = await compactKit(t, { providers: [provider] });
  const first = kit.scheduler.add({ sessionId: kit.sessionId, text: 'first', compactAfter: true, at: kit.clock.t + HOUR });
  const second = kit.scheduler.add({ sessionId: kit.sessionId, text: 'second', when: 'next', after: first.id });
  kit.scheduler.sendNow(first.id);
  await kit.until(() => held.calls.length === 1);
  // The summary is being written: the next task has not fired.
  for (let i = 0; i < 10; i += 1) {
    kit.scheduler.tick();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(provider.asked, ['first']);
  assert.equal(byId(kit, second.id).lastFiredAt, null);

  held.open();
  await kit.until(() => provider.asked.length === 2);
  await kit.drain();
  assert.deepEqual(provider.asked, ['first', 'second']);
});

test('a compaction that fails, or finds nothing, still lets the chain go on; a failure is said on the task', async (t) => {
  const provider = stubProvider();
  const { kit, held } = await compactKit(t, { providers: [provider] });
  const first = kit.scheduler.add({ sessionId: kit.sessionId, text: 'first', compactAfter: true, at: kit.clock.t + HOUR });
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'second', when: 'next', after: first.id });
  kit.scheduler.sendNow(first.id);
  await kit.until(() => held.calls.length === 1);
  held.open({ ok: false, error: 'no_model', detail: 'It has no model to write the summary with.' });
  await kit.until(() => provider.asked.length === 2);
  await kit.drain();
  assert.match(byId(kit, first.id).lastError, /It ran, but compacting after it failed: It has no model to write the summary with\./);

  kit.scheduler.sendNow(first.id);
  await kit.until(() => held.calls.length === 2);
  held.open({ ok: false, error: 'nothing_to_compact' });
  await kit.until(() => provider.asked.length === 4);
  await kit.drain();
  assert.equal(byId(kit, first.id).lastError, null, 'nothing to compact is not a failure');
});

test('a failed run compacts nothing, and its next task still fires', async (t) => {
  const broken = stubProvider({ name: 'broken', fail: 'down' });
  const good = stubProvider({ name: 'good' });
  const { kit, held } = await compactKit(t, { providers: [good, broken] });
  const first = kit.scheduler.add({ sessionId: kit.sessionId, text: 'first', provider: 'broken', compactAfter: true, at: kit.clock.t + HOUR });
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'second', when: 'next', after: first.id });
  kit.scheduler.sendNow(first.id);
  await kit.until(() => good.asked.length === 1);
  await kit.drain();
  assert.equal(held.calls.length, 0);
});

test('a prompt on its own model compacts after with that model', async (t) => {
  const own = stubProvider({ name: 'own', model: 'own-1' });
  const other = stubProvider({ name: 'other', model: 'other-1' });
  const { kit, held } = await compactKit(t, { providers: [own, other] });
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'q', provider: 'other', model: 'other-1', compactAfter: true, at: kit.clock.t + HOUR });
  kit.scheduler.sendNow(task.id);
  await kit.until(() => held.calls.length === 1);
  assert.deepEqual(held.calls[0].options, { provider: 'other', model: 'other-1' });
  held.open();
});

test('the model sets Compact after with schedule_task and update_task, and reads it in list_tasks', async (t) => {
  const { kit } = await compactKit(t);
  kit.ctx.sessions.update(kit.sessionId, { autoTasks: true });
  const calls = createHouseCalls(kit.ctx, { turn: { id: 'turn-1', emit() {} }, sessionId: kit.sessionId });
  const use = async (name, input) => JSON.parse((await calls.run(name, input)).content);

  const added = await use('schedule_task', { text: 'daily digest', when: 'every', cron: '0 9 * * *', compactAfter: true });
  assert.equal(added.status, 'scheduled', JSON.stringify(added));
  assert.equal(byId(kit, added.id).compactAfter, true);
  const ping = await use('schedule_task', { kind: 'ping', text: 'hi', when: 'every', cron: '0 9 * * *', compactAfter: true });
  assert.equal(byId(kit, ping.id).compactAfter, false);

  assert.equal((await use('update_task', { id: added.id, compactAfter: false })).status, 'updated');
  assert.equal(byId(kit, added.id).compactAfter, false);
  assert.equal((await use('update_task', { id: added.id, compactAfter: 'on' })).status, 'refused');
  const listed = await use('list_tasks', {});
  const read = listed.tasks.find((x) => x.id === added.id);
  assert.equal(read.compactAfter, false);
  assert.equal(listed.tasks.find((x) => x.id === ping.id).compactAfter, undefined, 'a ping says nothing of it');
});

test('the panel: Compact after sits before Then, on prompt rows only, and is saved at once', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(js, /then\.append\(compactBox, thenLabel, thenNote\);/);
  assert.match(js, /compactWord\.textContent = 'Compact after';/);
  assert.match(js, /row\.querySelector\('\.task-compact'\)\.hidden = kind !== 'prompt';/);
  assert.match(js, /compactTick\.addEventListener\('change', chosen\);/);
  assert.match(js, /if \(kind === 'prompt' && compactAfter !== \(task\.compactAfter === true\)\) fields\.compactAfter = compactAfter;/);
  assert.match(js, /\.\.\.\(kind === 'prompt' && compactAfter \? \{ compactAfter \} : \{\}\),/);
  assert.match(js, /row\.querySelector\('\.task-compact-tick'\)\.checked = task\.compactAfter === true;/);
  assert.match(js, / · compacts after/);
  assert.match(css, /\.task-compact\[hidden\] \{ display: none; \}/);
});
