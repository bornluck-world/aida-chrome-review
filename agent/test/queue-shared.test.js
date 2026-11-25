import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { claim, unclaim } from '../src/chat/delegate.js';
import { createAgentQueue } from '../src/chat/agent-queue.js';

/**
 * One line per conversation (D475): a scheduled task's fire waits in the same
 * queue as the person's queued messages and the agents' answers, in one
 * order; and what is queued when the agent starts waits for Resume.
 */

const qid = () => `q-${randomUUID()}`;
const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const kinds = (view) => view.line.map((i) => (i.kind === 'scheduled' ? `sq:${i.text}` : `${i.kind}:${i.text ?? i.task}`));

test('the person\'s messages first, then fires in the order they came, Send now right after the messages (D475)', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const id = kit.sessionId;
  const one = kit.scheduler.add({ sessionId: id, prompt: 'one', at: kit.clock.t + 2_500 });
  kit.scheduler.add({ sessionId: id, prompt: 'two', at: kit.clock.t + 4_500 });
  const now = kit.scheduler.add({ sessionId: id, prompt: 'now', at: kit.clock.t + 3_600_000 });
  claim(kit.ctx, id);
  kit.advance(3_000);
  kit.ctx.agentQueue.queuePrompt(id, 'typed');
  kit.advance(2_000);
  kit.scheduler.sendNow(now.id);
  assert.deepEqual(kinds(kit.ctx.agentQueue.view(id)), ['prompt:typed', 'sq:now', 'sq:one', 'sq:two']);
  assert.equal(kit.scheduler.list(id).find((x) => x.id === one.id).state, 'queued', 'the Scheduler tab reads it from the line');
  assert.equal(kit.ctx.agentQueue.counts(id).scheduledQueued, 3);
  unclaim(kit.ctx, id);
  await kit.drain();
  assert.deepEqual(kit.asked().map((m) => m.content), ['typed', 'now', 'one', 'two']);
});

test('a fire\'s copy can be dropped from the line, the task kept; removing the task drops its copy (D475)', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const id = kit.sessionId;
  const kept = kit.scheduler.add({ sessionId: id, prompt: 'kept task', at: kit.clock.t + 2_500 });
  const gone = kit.scheduler.add({ sessionId: id, prompt: 'gone task', at: kit.clock.t + 2_500 });
  claim(kit.ctx, id);
  kit.advance(3_000);
  const [copy] = kit.ctx.agentQueue.view(id).line;
  assert.equal(copy.taskId, kept.id);
  const res = await kit.agent.fetch(`/sessions/${id}/queue/${copy.id}`, { method: 'DELETE', headers: auth(kit.agent) });
  assert.equal(res.status, 200);
  assert.equal(kit.scheduler.list(id).find((x) => x.id === kept.id).state, null, 'no copy waits');
  assert.ok(kit.scheduler.list(id).some((x) => x.id === kept.id), 'the task stays');
  kit.scheduler.remove(gone.id);
  assert.deepEqual(kit.ctx.agentQueue.view(id).line, []);
  unclaim(kit.ctx, id);
  await kit.drain();
  assert.equal(provider.asked.length, 0, 'nothing was sent');
});

test('after a restart every queue with anything in it is paused, kept whole, and sends nothing until Resume (D475)', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const ctx = kit.ctx;
  const parentId = kit.sessionId;
  const childId = kit.conversation('Child');
  const idle = kit.conversation('Nothing queued');
  const running = qid();
  const waiting = qid();
  // As an agent that stopped would have left it: a task running, one waiting,
  // a message and a fire in the parent's line.
  writeFileSync(join(ctx.config.home, 'agent-queue.json'), JSON.stringify({
    tasks: [
      { id: running, parentId, childId, task: 'long one', state: 'running', queuedAt: 1 },
      { id: waiting, parentId, childId, task: 'next one', state: 'waiting', queuedAt: 2 },
    ],
    inbox: {
      [parentId]: [
        { id: qid(), kind: 'prompt', text: 'typed before', at: 3 },
        { id: qid(), kind: 'scheduled', entry: { taskId: 't-x', sessionId: parentId, kind: 'prompt', text: 'daily', how: 'scheduled', firedAt: 4 }, at: 4 },
      ],
    },
  }));
  const ran = [];
  const started = [];
  const again = createAgentQueue({
    ...ctx,
    scheduler: { runEntry: async (entry) => { ran.push(entry.text); }, list: () => [] },
  }, { runTurn: async () => { started.push('turn'); }, validate: () => null, every: null });
  const view = again.view(parentId);
  assert.deepEqual(view.paused?.reason, 'restart');
  assert.deepEqual(view.line.map((i) => i.text), ['typed before', 'daily'], 'nothing lost');
  assert.deepEqual(view.tasks.map((r) => [r.task, r.state, r.stopped ?? false]), [['long one', 'waiting', true], ['next one', 'waiting', false]]);
  assert.equal(again.view(idle).paused, null, 'a conversation with nothing queued is not paused');
  assert.equal(again.queueTask({ parentId, childId, task: 'while paused' }).paused, true, 'a task queued now is told it waits');
  again.pump();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ran, [], 'nothing sent while paused');
  assert.equal(again.view(parentId).tasks[0].state, 'waiting', 'and no task started');

  // Kept across another restart.
  await again.flush();
  const third = createAgentQueue({ ...ctx, scheduler: { runEntry: async (e) => { ran.push(e.text); }, list: () => [] } }, { runTurn: async () => {}, validate: () => null, every: null });
  assert.equal(third.view(parentId).paused?.reason, 'restart');
  assert.equal(third.view(parentId).paused.since, view.paused.since, 'paused since the first restart, not this one');
  third.cancel(parentId);
  await third.flush();

  // Resume: the line goes in order, the stopped task first in its child.
  assert.equal(again.resume(parentId), true);
  assert.equal(again.resume(parentId), false, 'once');
  again.pump();
  // Started (unattached here, so it answers at once that it is missing),
  // ahead of the one that was waiting behind it.
  const [first, second] = again.view(parentId).tasks;
  assert.deepEqual([first.task, first.state === 'waiting'], ['long one', false], 'the task the restart stopped goes first');
  assert.deepEqual([second.task, second.state], ['next one', 'waiting']);
  again.cancel(parentId);
  await again.flush();
});

test('Resume is a route, and a paused queue says so to whoever reads it (D475)', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const id = kit.sessionId;
  claim(kit.ctx, id);
  kit.ctx.agentQueue.queuePrompt(id, 'held');
  await kit.ctx.agentQueue.flush();
  // The live queue replaced by one built from the file, as at a start.
  kit.ctx.agentQueue = createAgentQueue(kit.ctx, { runTurn: async () => {}, validate: () => null, every: null });
  unclaim(kit.ctx, id);
  const read = await (await kit.agent.fetch(`/sessions/${id}/queue`, { headers: auth(kit.agent) })).json();
  assert.equal(read.paused.reason, 'restart');
  assert.ok(Array.isArray(read.scheduledTasks));
  const res = await kit.agent.fetch(`/sessions/${id}/queue/resume`, { method: 'POST', headers: auth(kit.agent), body: '{}' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.resumed, true);
  assert.equal(body.queue.paused, null);
  const missing = await kit.agent.fetch('/sessions/c-nothing-here/queue/resume', { method: 'POST', headers: auth(kit.agent), body: '{}' });
  assert.ok([400, 404].includes(missing.status));
  await kit.ctx.agentQueue.flush();
});
