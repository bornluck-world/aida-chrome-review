import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulerAgent, stubProvider } from './scheduler-kit.js';

/** Manage's one read (routes/manage.js) and the `activity` it is redrawn on. */

async function manage({ providers } = {}) {
  const kit = await schedulerAgent(providers ? { providers } : {});
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const call = async (method, path, body) => {
    const res = await kit.agent.fetch(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  const told = [];
  const real = kit.ctx.live.announceActivity.bind(kit.ctx.live);
  kit.ctx.live.announceActivity = (id, change) => {
    told.push([id, change]);
    return real(id, change);
  };
  return { kit, call, told };
}

test('every conversation with its model, counts and running state, and every task with its conversation', async (t) => {
  const provider = stubProvider();
  const { kit, call } = await manage({ providers: [provider] });
  t.after(() => kit.close());
  const other = kit.conversation('Other');
  const at = kit.clock.t + 60_500;
  const a = kit.scheduler.add({ sessionId: kit.sessionId, text: 'one', at });
  kit.scheduler.add({ sessionId: kit.sessionId, text: 'two', at, enabled: false });
  kit.scheduler.add({ sessionId: other, text: 'three', at });
  await call('PATCH', `/sessions/${kit.sessionId}`, { agents: [{ id: other, provider: null, model: null }] });

  const first = await call('GET', '/manage');
  assert.equal(first.status, 200);
  const row = first.body.sessions.find((s) => s.id === kit.sessionId);
  assert.deepEqual(
    { title: row.title, provider: row.provider, model: row.model, running: row.running, agents: row.agents, tasks: row.tasks, tasksOn: row.tasksOn },
    { title: 'Scheduled', provider: 'stub', model: 's-1', running: false, agents: 1, tasks: 2, tasksOn: 1 },
  );
  assert.ok(Number.isFinite(row.updatedAt));
  // The rest of the model row, and whether a summary is being written (D351).
  assert.deepEqual({ effort: row.effort, fast: row.fast, cacheTtl: row.cacheTtl, compacting: row.compacting }, { effort: null, fast: false, cacheTtl: null, compacting: false });
  await call('PATCH', `/sessions/${kit.sessionId}`, { effort: 'high', fast: true, cacheTtl: '1h' });
  const release = kit.ctx.compactions.start('c-test', { sessionId: kit.sessionId });
  const tuned = (await call('GET', '/manage')).body.sessions.find((s) => s.id === kit.sessionId);
  assert.deepEqual({ effort: tuned.effort, fast: tuned.fast, cacheTtl: tuned.cacheTtl, compacting: tuned.compacting }, { effort: 'high', fast: true, cacheTtl: '1h', compacting: true });
  kit.ctx.compactions.done(release ?? 'c-test');
  assert.equal(row.messages, undefined, 'no transcript on a row');
  assert.equal(row.instruction, undefined);
  assert.deepEqual(first.body.tasks.map((x) => [x.text, x.sessionTitle]), [['one', 'Scheduled'], ['two', 'Scheduled'], ['three', 'Other']]);
  assert.ok(Number.isFinite(first.body.tasks[0].next), 'with when it fires next');
  assert.equal(first.body.tasks[1].next, null, 'and none while it is off');

  // A turn under way shows as running, and stops showing when it ends.
  provider.hold();
  kit.scheduler.sendNow(a.id);
  kit.scheduler.tick();
  await kit.until(() => kit.ctx.turns.list().some((x) => x.sessionId === kit.sessionId && x.state === 'running'));
  assert.equal((await call('GET', '/manage')).body.sessions.find((s) => s.id === kit.sessionId).running, true);
  provider.release();
  await kit.drain();
  assert.equal((await call('GET', '/manage')).body.sessions.find((s) => s.id === kit.sessionId).running, false);

  // A deleted conversation goes, and its tasks with it.
  await call('DELETE', `/sessions/${other}`);
  const after = (await call('GET', '/manage')).body;
  assert.equal(after.sessions.some((s) => s.id === other), false);
  assert.equal(after.tasks.some((x) => x.sessionId === other), false);
});

test('activity is told to every device for a task change, a turn starting and ending, and agents changing', async (t) => {
  const provider = stubProvider();
  const { kit, call, told } = await manage({ providers: [provider] });
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, text: 'one', at: kit.clock.t + 60_500 });
  assert.deepEqual(told.at(-1), [kit.sessionId, 'scheduler']);

  told.length = 0;
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  const turns = told.filter(([, change]) => change === 'turn');
  assert.equal(turns.length, 2, 'once when it starts, once when it ends');
  assert.ok(turns.every(([id]) => id === kit.sessionId));

  told.length = 0;
  await call('PATCH', `/sessions/${kit.sessionId}`, { title: 'Renamed' });
  assert.equal(told.some(([, change]) => change === 'agents'), false, 'a rename is session_meta, not this');
  await call('PATCH', `/sessions/${kit.sessionId}`, { agents: [] });
  assert.deepEqual(told.at(-1), [kit.sessionId, 'agents']);
});
