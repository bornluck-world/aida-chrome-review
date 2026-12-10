import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { schedulerAgent, wait } from './scheduler-kit.js';
import { ownWords, handedOver } from './helpers.js';

/**
 * D584: a next task waits for the first task's work to be done. When the
 * first task's turn queued agent tasks (`ask_agent` with `queue: true`), its
 * next task fires once each of them has answered, failed or been cancelled
 * and those answers have been taken in — what an answer turn queues
 * included. And a run the agent's restart cut counts as failed: its next task
 * is queued, held with everything else until Resume.
 */

const HOUR = 3_600_000;
const gate = () => {
  let open;
  const shut = new Promise((r) => { open = r; });
  return { shut, open };
};
const isSummary = (system) => String(system).startsWith('Summarise the conversation');
const lastUser = (messages) => {
  const m = messages.findLast((x) => x.role === 'user');
  const text = typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((p) => p.text ?? '').join('');
  return ownWords(text.replace(/^\[record\][\s\S]*?\[\/record\]\s*/, ''));
};
const toolResultLast = (messages) => Array.isArray(messages.at(-1)?.content) && messages.at(-1).content.some((p) => p.type === 'tool_result');

/** An agent's model: each of its tasks can be held (`gates`, in order), or fail (`fails`). */
function child(name) {
  const seen = { tasks: [], gates: [], fails: new Set() };
  return {
    seen,
    name,
    type: 'stub',
    model: `${name}-1`,
    supportsTools: true,
    async *stream({ messages, system, signal }) {
      if (isSummary(system)) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      const index = seen.tasks.length;
      seen.tasks.push(lastUser(messages).split('\n')[0]);
      if (seen.gates[index]) await Promise.race([seen.gates[index].shut, new Promise((r) => signal?.addEventListener('abort', r))]);
      if (signal?.aborted) return;
      if (seen.fails.has(index)) throw new Error(`${name} broke`);
      yield { type: 'text', text: `${name} result ${index + 1}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/**
 * The conversation's model. `first` queues `plan`; an answer can queue more
 * (`onAnswer`); everything it is asked is in `said`, in order.
 */
function planner({ plan = [], onAnswer = null } = {}) {
  const seen = { said: [] };
  const queue = (workdir, list) => list.map(([agent, task]) => ({ type: 'tool_use', id: `c-${randomUUID()}`, name: 'ask_agent', input: handedOver(workdir, { agent, task, queue: true }) }));
  return {
    seen,
    name: 'planner',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system, workdir }) {
      if (isSummary(system)) {
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      if (toolResultLast(messages)) {
        if (this.afterQueue) await this.afterQueue.shut;
        yield { type: 'text', text: 'queued them' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      const said = lastUser(messages);
      const answered = /^#a\d \("([^"]+)"\) answered the task you queued/.exec(said);
      seen.said.push(answered ? `answer ${answered[1]}` : said);
      const more = answered ? (onAnswer?.(answered[1]) ?? []) : (said === 'first' ? plan : []);
      if (more.length) {
        for (const call of queue(workdir, more)) yield call;
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', text: `re: ${said}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

/** A conversation on the planner with A and B attached as #a1 and #a2, and the chain first → second. */
async function setup(t, { plan = [], onAnswer = null, compact = null, compactAfter = false } = {}) {
  const p = planner({ plan, onAnswer });
  const kids = { A: child('A'), B: child('B') };
  const kit = await schedulerAgent({ providers: [p, kids.A, kids.B], ...(compact ? { compact } : {}) });
  t.after(() => kit.close());
  const ids = {};
  for (const name of ['A', 'B']) ids[name] = kit.conversation(name, kids[name]);
  kit.ctx.sessions.update(kit.sessionId, { agents: [{ id: ids.A }, { id: ids.B }] });
  const first = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'first', at: kit.clock.t + HOUR, description: 'first', compactAfter });
  const second = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'second', when: 'next', after: first.id, description: 'second' });
  const byId = (id) => kit.scheduler.list(kit.sessionId).find((x) => x.id === id);
  const queued = () => kit.ctx.agentQueue.view(kit.sessionId).tasks ?? [];
  return { kit, p, kids, ids, first, second, byId, queued };
}

test('the next task waits for the agents the first one queued, and goes in after their answers', async (t) => {
  const { kit, p, kids, first, second, byId } = await setup(t, { plan: [['#a1', 'long'], ['#a2', 'short']] });
  kids.A.seen.gates[0] = gate();
  kids.B.seen.gates[0] = gate();
  kit.scheduler.sendNow(first.id);

  await kit.until(() => p.seen.said.includes('first') && byId(second.id).afterAgents === 2);
  await wait(50);
  assert.equal(byId(second.id).lastFiredAt, null, 'the first turn is over, its agents are not: nothing next yet');
  assert.equal(byId(second.id).state, null);

  kids.B.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('answer B') && byId(second.id).afterAgents === 1);
  assert.equal(byId(second.id).lastFiredAt, null, 'one agent still works');

  kids.A.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(p.seen.said, ['first', 'answer B', 'answer A', 'second'], 'each answer taken in, then the next task');
  assert.equal(byId(second.id).afterAgents, null);
  assert.deepEqual(byId(first.id).runs, [], 'the run is over for its chain');
});

test('Compact after waits for the agents\' answers, and the next task waits for the compaction (D619)', async (t) => {
  const compacted = [];
  let said = null;
  let open = null;
  const { kit, p, kids, first, second, byId } = await setup(t, {
    plan: [['#a1', 'long']],
    compactAfter: true,
    compact: (id, options) => {
      compacted.push({ id, options });
      said = [...p.seen.said];
      return new Promise((r) => { open = r; });
    },
  });
  kids.A.seen.gates[0] = gate();
  kit.scheduler.sendNow(first.id);
  await kit.until(() => p.seen.said.includes('first') && byId(second.id).afterAgents === 1);
  await wait(50);
  assert.equal(compacted.length, 0, 'not while its agent works');
  assert.ok(byId(first.id).runs[0].compact, 'the compaction it owes is noted on the run');

  kids.A.seen.gates[0].open();
  await kit.until(() => compacted.length === 1);
  assert.deepEqual(said, ['first', 'answer A'], 'after the answer is taken in');
  await wait(50);
  assert.ok(!p.seen.said.includes('second'), 'the next task waits for the summary');

  open({ ok: true, replaced: 3 });
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(compacted.map((c) => [c.id, c.options]), [[kit.sessionId, {}]]);
});

test('an agent that fails and one cancelled are over too', async (t) => {
  const { kit, p, kids, first, second, byId, queued } = await setup(t, { plan: [['#a1', 'breaks'], ['#a2', 'never']] });
  kids.A.seen.gates[0] = gate();
  kids.A.seen.fails.add(0);
  kids.B.seen.gates[0] = gate();
  kit.scheduler.sendNow(first.id);
  await kit.until(() => byId(second.id).afterAgents === 2);

  kids.A.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('answer A') && byId(second.id).afterAgents === 1);
  const never = queued().find((r) => r.task === 'never' || r.title === 'B');
  assert.ok(never, 'B\'s task is on the card');
  kit.ctx.agentQueue.cancel(kit.sessionId, never.id);
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(p.seen.said, ['first', 'answer A', 'second']);
});

test('what an answer turn queues is the first task\'s work too', async (t) => {
  const { kit, p, kids, first, second, byId } = await setup(t, {
    plan: [['#a1', 'look']],
    onAnswer: (who) => (who === 'A' ? [['#a2', 'follow up']] : []),
  });
  kids.B.seen.gates[0] = gate();
  kit.scheduler.sendNow(first.id);
  await kit.until(() => p.seen.said.includes('answer A') && kids.B.seen.tasks.length === 1);
  await wait(50);
  assert.equal(byId(second.id).lastFiredAt, null, 'the follow-up holds it');
  assert.equal(byId(second.id).afterAgents, 1);
  kids.B.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(p.seen.said, ['first', 'answer A', 'answer B', 'second']);
});

test('agent tasks that are not the first task\'s do not hold its next', async (t) => {
  const { kit, p, kids, ids, first, second, byId } = await setup(t);
  kids.A.seen.gates[0] = gate();
  // The person's own, queued before the task ran.
  kit.ctx.agentQueue.queueTask({ parentId: kit.sessionId, childId: ids.A, task: 'mine' });
  kit.scheduler.sendNow(first.id);
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(p.seen.said, ['first', 'second']);
  assert.equal(byId(second.id).afterAgents, null);
  kids.A.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('answer A'));
});

test('a Stop while it runs still ends the chain, its agents queued or not', async (t) => {
  const { kit, p, kids, first, second, byId } = await setup(t, { plan: [['#a1', 'look']] });
  kids.A.seen.gates[0] = gate();
  p.afterQueue = gate();
  kit.scheduler.sendNow(first.id);
  await kit.until(() => kids.A.seen.tasks.length === 1 && kit.ctx.turns.list().some((x) => x.state === 'running' && x.sessionId === kit.sessionId));
  const turn = kit.ctx.turns.list().find((x) => x.state === 'running' && x.sessionId === kit.sessionId);
  kit.ctx.turns.stop(turn.id, { by: 'test' });
  p.afterQueue.open();
  await kit.until(() => byId(first.id).runs.length === 0);
  // The Stop paused the line (D570); resumed, A answers and nothing follows.
  kit.ctx.agentQueue.resume(kit.sessionId);
  kids.A.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('answer A'));
  await wait(100);
  assert.equal(byId(second.id).lastFiredAt, null, 'stopped: the chain ends there');
});

test('a run the restart cut counts as failed: its next is queued and waits for Resume', async (t) => {
  const { kit, p, first, second, byId } = await setup(t);
  await kit.scheduler.flush();
  const path = join(kit.ctx.config.home, 'scheduler.json');
  const file = JSON.parse(readFileSync(path, 'utf8'));
  file.tasks.find((x) => x.id === first.id).runs = [{ id: `r-${randomUUID()}`, waiting: false }];
  writeFileSync(path, JSON.stringify(file));

  kit.restart();
  assert.equal(byId(first.id).runs.length, 1, 'read back');
  kit.advance(1_000);
  await kit.until(() => byId(second.id).lastFiredAt);
  assert.equal(byId(second.id).state, 'queued');
  assert.equal(kit.ctx.agentQueue.view(kit.sessionId).paused?.reason, 'restart');
  await wait(50);
  assert.deepEqual(p.seen.said, [], 'held for Resume');
  assert.deepEqual(byId(first.id).runs, []);

  kit.ctx.agentQueue.resume(kit.sessionId);
  await kit.until(() => p.seen.said.includes('second'));

  // Once only: a later start finds nothing to recover.
  await kit.scheduler.flush();
  kit.restart();
  kit.advance(1_000);
  await wait(50);
  assert.deepEqual(p.seen.said, ['second']);
});

test('a run left waiting for agents still queued goes on waiting across a restart', async (t) => {
  const { kit, p, kids, ids, first, second, byId } = await setup(t);
  const run = `r-${randomUUID()}`;
  kids.A.seen.gates[0] = gate();
  kit.ctx.agentQueue.queueTask({ parentId: kit.sessionId, childId: ids.A, task: 'still going', chain: run });
  await kit.scheduler.flush();
  const path = join(kit.ctx.config.home, 'scheduler.json');
  const file = JSON.parse(readFileSync(path, 'utf8'));
  file.tasks.find((x) => x.id === first.id).runs = [{ id: run, waiting: true }];
  writeFileSync(path, JSON.stringify(file));

  kit.restart();
  kit.advance(1_000);
  await wait(50);
  assert.equal(byId(second.id).lastFiredAt, null, 'still waiting');
  assert.equal(byId(second.id).afterAgents, 1);

  kids.A.seen.gates[0].open();
  await kit.until(() => p.seen.said.includes('second'));
  assert.deepEqual(p.seen.said, ['answer A', 'second']);
});

test('the panel says what the next task waits for', async () => {
  const src = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(src, /done or failed, after its agents answer/);
  assert.match(src, /waiting for \$\{task\.afterAgents === 1 \? '1 agent' : `\$\{task\.afterAgents\} agents`\}/);
});
