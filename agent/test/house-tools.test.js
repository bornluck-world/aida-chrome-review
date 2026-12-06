import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent, fakeShells, handedOver } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { createTurns } from '../src/chat/turns.js';
import { startScribe } from '../src/chat/scribe.js';
import { createScheduler } from '../src/chat/scheduler.js';
import { parseTaskTime, localStamp, clockLine, TASKS_PER_TURN } from '../src/chat/house-tools.js';

/**
 * The model adding agents and tasks itself, behind a tick on each tab (D313).
 *
 * Driven through the real `/chat` route with a scripted model: each round is a
 * list of tool calls, and every round records the tools it was offered, the
 * system it was sent and the results it was handed.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

function withProviders(agent, providers) {
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve: (name) => {
      if (!name) return providers[0];
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => providers.map((p, i) => ({
      name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0, ...(p.models ? { models: p.models } : {}),
    })),
  };
}

const resultsOf = (messages) => {
  const last = messages.at(-1);
  return Array.isArray(last?.content)
    ? last.content.filter((p) => p.type === 'tool_result').map((p) => {
      try {
        return JSON.parse(p.content);
      } catch {
        return { raw: p.content, isError: p.is_error === true };
      }
    })
    : [];
};

/** A model that makes the calls it is given, a round at a time, then answers. */
function scripted(rounds, { name = 'p', executing = false } = {}) {
  const seen = { tools: [], defs: [], systems: [], results: [] };
  let round = 0;
  return {
    seen,
    name,
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, tools, system, executeTool, workdir }) {
      if (executing) {
        for (const calls of rounds) {
          seen.tools.push((tools ?? []).map((t) => t.name));
          const out = [];
          for (const call of calls) {
            const ran = await executeTool(call.name === 'ask_agent' ? { ...call, input: handedOver(workdir, call.input) } : call);
            out.push(JSON.parse(ran.content));
          }
          seen.results.push(out);
        }
        yield { type: 'text', text: 'ok' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.tools.push((tools ?? []).map((t) => t.name));
      seen.defs.push(structuredClone(tools ?? []));
      seen.systems.push(system);
      seen.questions = [...(seen.questions ?? []), messages.findLast((m) => m.role === 'user')?.content];
      if (round > 0) seen.results.push(resultsOf(messages));
      const calls = rounds[round];
      round += 1;
      if (!calls) {
        yield { type: 'text', text: 'done' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      for (const [i, call] of calls.entries()) {
        yield { type: 'tool_use', id: `call-${round}-${i}`, name: call.name, input: call.name === 'ask_agent' ? handedOver(workdir, call.input) : call.input };
      }
      yield { type: 'done', stopReason: 'tool_use' };
    },
    async test() { return { ok: true }; },
  };
}

async function send(agent, sessionId, text = 'go') {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      messageId: `m-${Math.random().toString(36).slice(2)}`,
      question: { id: `m-${Math.random().toString(36).slice(2)}`, content: text },
      messages: [{ role: 'user', content: text }],
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  return body.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
}

/** A conversation bound to the scripted model, with its ticks as given. */
function conversation(agent, fields = {}) {
  const s = agent.ctx.sessions.create({ title: fields.title ?? 'Planner' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1', ...fields });
  return agent.ctx.sessions.get(s.id);
}

/** Record what was announced to other devices. */
function spyLive(agent) {
  const heard = [];
  const live = agent.ctx.live ?? (agent.ctx.live = {});
  for (const method of ['announceMeta', 'announceSessions', 'announceActivity']) {
    const original = live[method];
    live[method] = (...args) => {
      heard.push([method, ...args]);
      return original?.apply(live, args);
    };
  }
  return heard;
}

const inAnHour = () => {
  const d = new Date(Date.now() + 3_600_000);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

/* ---------- the defaults ---------- */

test('agents start off and tasks on (D394); with both off the model is offered neither and cannot call either', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([[{ name: 'schedule_task', input: { text: 'x', when: 'at', at: inAnHour() } }]]);
  withProviders(agent, [model]);
  const fresh = agent.ctx.sessions.create({ title: 'New' });
  assert.equal(fresh.autoAgents, false);
  assert.equal(fresh.autoTasks, true, 'a new conversation lets its model manage tasks');
  const a = conversation(agent, { autoTasks: false });
  assert.equal(a.autoAgents, false);
  assert.equal(a.autoTasks, false);

  await send(agent, a.id);
  for (const name of ['add_agent', 'schedule_task', 'cancel_task']) assert.ok(!model.seen.tools[0].includes(name), name);
  assert.doesNotMatch(model.seen.systems[0], /Local time now/);
  assert.equal(agent.ctx.scheduler.list(a.id).length, 0, 'a tool it was not offered does nothing');
});

test('the ticks are saved by PATCH, must be booleans, and move the settings timecode', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const heard = spyLive(agent);
  const a = agent.ctx.sessions.create({ title: 'x' });
  const patch = (body) => agent.fetch(`/sessions/${a.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });

  assert.equal((await patch({ autoAgents: 'yes' })).status, 400);
  assert.equal((await patch({ autoTasks: 1 })).status, 400);
  const before = agent.ctx.sessions.get(a.id).metaAt;
  const ok = await patch({ autoAgents: true, autoTasks: true });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual([body.autoAgents, body.autoTasks], [true, true]);
  assert.notEqual(agent.ctx.sessions.get(a.id).metaAt, before, 'another device is told');
  assert.ok(heard.some(([m, id]) => m === 'announceMeta' && id === a.id));
  await patch({ autoTasks: false });
  assert.equal(agent.ctx.sessions.get(a.id).autoTasks, false);
});

/* ---------- add_agent ---------- */

test('add_agent attaches a conversation, and ask_agent can reach it in the same turn', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const heard = spyLive(agent);
  const b = agent.ctx.sessions.create({ title: 'Price Scout' });
  agent.ctx.sessions.update(b.id, { instruction: 'Find prices.' });
  const model = scripted([[{ name: 'add_agent', input: { conversation: b.id } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true });

  await send(agent, a.id);

  const offered = model.seen.defs[0].find((d) => d.name === 'add_agent');
  // Listed in the description, not held to an enum (D342).
  assert.equal(offered.input_schema.properties.conversation.enum, undefined);
  assert.deepEqual(offered.input_schema.properties.mode.enum, ['create', 'attach']);
  // Create first; attach only a conversation the user asks for (D350).
  assert.match(offered.description, /^Create a new conversation[\s\S]*Creating is the default[\s\S]*Only when the user asks for one of their existing conversations, `mode: "attach"`/);
  assert.match(offered.description, /Existing conversations, to attach only when the user asks for one:/);
  assert.match(offered.description, new RegExp(`${b.id}: "Price Scout" — Find prices\\.`));
  assert.ok(!offered.description.includes(`${a.id}:`), 'never itself');
  assert.ok(!model.seen.tools[0].includes('ask_agent'), 'nothing to ask yet');

  assert.equal(model.seen.results[0][0].status, 'added');
  assert.equal(model.seen.results[0][0].agent, '#a1');
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [{ id: b.id, provider: null, model: null }]);
  const asked = model.seen.defs[1].find((d) => d.name === 'ask_agent');
  assert.ok(asked, 'ask_agent offered in the next round of the same turn');
  assert.deepEqual(asked.input_schema.properties.agent.enum, ['#a1']);
  const again = model.seen.defs[1].find((d) => d.name === 'add_agent');
  assert.ok(!again.description.includes(`${b.id}:`), 'an attached one is not offered again');

  assert.ok(heard.some(([m, id]) => m === 'announceMeta' && id === a.id), 'other devices are told');
  assert.ok(heard.some(([m, id, change]) => m === 'announceActivity' && id === a.id && change === 'agents'));
});

test('add_agent creates a new conversation with an instruction, answering with this one\'s model', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const heard = spyLive(agent);
  const model = scripted([[{ name: 'add_agent', input: { title: 'Researcher', instruction: 'Look things up.' } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true, effort: 'high' });

  await send(agent, a.id);
  const result = model.seen.results[0][0];
  assert.equal(result.status, 'created');
  const child = agent.ctx.sessions.get(result.conversation.id);
  assert.equal(child.title, 'Researcher');
  assert.equal(child.instruction, 'Look things up.');
  assert.deepEqual([child.provider, child.model, child.effort], ['p', 'p-1', 'high']);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents.map((x) => x.id), [child.id]);
  assert.ok(heard.some(([m, id, change]) => m === 'announceSessions' && id === child.id && change === 'created'));
});

test('add_agent refuses, as an answer, what it cannot do', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const model = scripted([[
    { name: 'add_agent', input: { mode: 'attach' } },
    { name: 'add_agent', input: {} },
    { name: 'add_agent', input: { mode: 'create', conversation: b.id } },
    { name: 'add_agent', input: { conversation: 'c-nothere-0000' } },
    { name: 'add_agent', input: { conversation: b.id } },
    { name: 'add_agent', input: { conversation: b.id } },
    { name: 'add_agent', input: { conversation: c.id } },
  ]]);
  withProviders(agent, [model]);
  agent.ctx.config.agents = { maxAttached: 1 };
  const a = conversation(agent, { autoAgents: true });
  const self = scripted([[{ name: 'add_agent', input: { conversation: a.id } }]], { name: 'p' });

  await send(agent, a.id);
  assert.deepEqual(model.seen.results[0].map((r) => r.status), ['refused', 'refused', 'refused', 'missing', 'added', 'limit', 'limit']);
  // A call with nothing in it is a create without a title, not an attach (D350).
  assert.match(model.seen.results[0][1].detail, /^To create one/);

  agent.ctx.config.agents = { maxAttached: 8 };
  withProviders(agent, [self]);
  await send(agent, a.id);
  assert.equal(self.seen.results[0][0].status, 'refused');
  assert.match(self.seen.results[0][0].detail, /its own agent/);
});

test('a new agent is created even when the call also names a conversation, and one can be attached by its title', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'Price Scout' });
  const model = scripted([[
    { name: 'add_agent', input: { mode: 'create', conversation: b.id, title: 'Fresh', instruction: 'Do new things.' } },
    { name: 'add_agent', input: { conversation: b.id, title: 'Fresher' } },
    { name: 'add_agent', input: { mode: 'attach', conversation: 'price scout' } },
  ]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true });

  await send(agent, a.id);
  const [made, inferred, byTitle] = model.seen.results[0];
  assert.deepEqual([made.status, made.agent, made.conversation.title], ['created', '#a1', 'Fresh']);
  assert.deepEqual([inferred.status, inferred.conversation.title], ['created', 'Fresher'], 'a title without a mode means new');
  assert.deepEqual([byTitle.status, byTitle.conversation.id], ['added', b.id]);
  assert.equal(agent.ctx.sessions.get(b.id).title, 'Price Scout', 'never renamed');
});

/* ---------- update_agent and remove_agent ---------- */

/** A second provider with a list of models to choose from. */
const other = () => ({ name: 'q', type: 'stub', model: 'q-1', models: ['q-1', 'q-2'], supportsTools: true, async *stream() {}, async test() { return { ok: true }; } });

test('update_agent and remove_agent are offered only once there is an agent, and only with the tick', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const model = scripted([]);
  withProviders(agent, [model, other()]);
  const none = conversation(agent, { autoAgents: true });
  await send(agent, none.id);
  assert.ok(!model.seen.tools[0].includes('update_agent'));
  assert.ok(!model.seen.tools[0].includes('remove_agent'));

  const some = conversation(agent, { autoAgents: true, agents: [{ id: b.id }] });
  await send(agent, some.id);
  const defs = model.seen.defs.at(-1);
  const update = defs.find((d) => d.name === 'update_agent');
  assert.deepEqual(update.input_schema.properties.agent.enum, ['#a1']);
  assert.match(update.description, /- q: q-1, q-2/);
  assert.match(update.description, /only when the user asks/);
  assert.match(defs.find((d) => d.name === 'remove_agent').description, /only when the user asks for it/);

  const off = conversation(agent, { agents: [{ id: b.id }] });
  await send(agent, off.id);
  assert.ok(!model.seen.tools.at(-1).includes('update_agent'));
  assert.ok(!model.seen.tools.at(-1).includes('remove_agent'));
});

test('update_agent points an agent at another conversation, keeping its name and model', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const heard = spyLive(agent);
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const model = scripted([[{ name: 'update_agent', input: { agent: '#a1', conversation: c.id } }]]);
  withProviders(agent, [model, other()]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id, provider: 'q', model: 'q-2' }] });

  await send(agent, a.id);
  const result = model.seen.results[0][0];
  assert.deepEqual([result.status, result.agent, result.changed], ['updated', '#a1', ['conversation']]);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [{ id: c.id, provider: 'q', model: 'q-2' }]);
  assert.equal(agent.ctx.sessions.get(b.id).title, 'B', 'the old one is kept as it was');
  assert.ok(heard.some(([m, id, change]) => m === 'announceActivity' && id === a.id && change === 'agents'));
  const asked = model.seen.defs[1].find((d) => d.name === 'ask_agent');
  assert.match(asked.description, /"C"/, 'ask_agent is rebuilt for the next round');
});

test('update_agent changes the model an agent answers with, and back to its own', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const model = scripted([
    [{ name: 'update_agent', input: { agent: '#a1', provider: 'q', model: 'q-2' } }],
    [{ name: 'update_agent', input: { agent: '#a1', own_model: true } }],
  ]);
  withProviders(agent, [model, other()]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id, provider: 'p', model: 'p-1', effort: 'high', cacheTtl: '1h' }] });

  await send(agent, a.id);
  assert.deepEqual([model.seen.results[0][0].status, model.seen.results[0][0].model], ['updated', 'q-2 via q']);
  assert.deepEqual([model.seen.results[1][0].status, model.seen.results[1][0].model], ['updated', 'its own model']);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [{ id: b.id, provider: null, model: null }], 'the old rung and cache went with the old model');
});

test('a model changed with update_agent drops the rung and cache set for the old one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const model = scripted([[{ name: 'update_agent', input: { agent: '#a1', provider: 'q', model: 'q-2' } }]]);
  withProviders(agent, [model, other()]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id, provider: 'p', model: 'p-1', effort: 'high', cacheTtl: '1h' }] });

  await send(agent, a.id);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [{ id: b.id, provider: 'q', model: 'q-2' }]);
});

test('update_agent refuses, as an answer, what it cannot do', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const model = scripted([[
    { name: 'update_agent', input: { agent: '#a1' } },
    { name: 'update_agent', input: { agent: '#a7', own_model: true } },
    { name: 'update_agent', input: { agent: '#a1', conversation: c.id } },
    { name: 'update_agent', input: { agent: '#a1', conversation: 'c-nothere-0000' } },
    { name: 'update_agent', input: { agent: '#a1', provider: 'nope', model: 'x' } },
    { name: 'update_agent', input: { agent: '#a1', provider: 'q', model: 'q-9' } },
    { name: 'update_agent', input: { agent: '#a1', title: 'Renamed' } },
  ]]);
  withProviders(agent, [model, other()]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id }, { id: c.id }] });
  const self = scripted([[{ name: 'update_agent', input: { agent: '#a1', conversation: a.id } }]], { name: 'p' });

  await send(agent, a.id);
  assert.deepEqual(model.seen.results[0].map((r) => r.status),
    ['refused', 'missing', 'already_attached', 'missing', 'refused', 'refused', 'refused']);
  assert.deepEqual(model.seen.results[0][5].models, ['q-1', 'q-2']);
  assert.equal(agent.ctx.sessions.get(b.id).title, 'B');
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents.map((x) => x.id), [b.id, c.id], 'nothing changed');

  withProviders(agent, [self, other()]);
  await send(agent, a.id);
  assert.match(self.seen.results[0][0].detail, /its own agent/);
});

test('remove_agent takes an agent off the tab, keeps the conversation, and says the new names', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const model = scripted([
    [{ name: 'remove_agent', input: { agent: '#a1' } }],
    [{ name: 'remove_agent', input: { agent: '#a1' } }],
  ]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id }, { id: c.id }] });

  await send(agent, a.id);
  const first = model.seen.results[0][0];
  assert.equal(first.status, 'removed');
  assert.equal(first.conversation.kept, true);
  assert.deepEqual(first.agents, [{ name: '#a1', title: 'C' }], 'C moved up');
  assert.ok(agent.ctx.sessions.get(b.id), 'B is still a conversation');
  assert.deepEqual(model.seen.defs[1].find((d) => d.name === 'remove_agent').input_schema.properties.agent.enum, ['#a1']);
  assert.equal(model.seen.results[1][0].status, 'removed');
  assert.ok(agent.ctx.sessions.get(c.id));
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, []);
  assert.ok(!model.seen.tools[2].includes('remove_agent'), 'nothing left to remove');
});

test('attaching one already attached says which name it has', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const b = agent.ctx.sessions.create({ title: 'B' });
  const model = scripted([[{ name: 'add_agent', input: { conversation: b.id } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true, agents: [{ id: b.id }] });
  await send(agent, a.id);
  assert.deepEqual([model.seen.results[0][0].status, model.seen.results[0][0].agent], ['already_attached', '#a1']);
});

/* ---------- schedule_task and cancel_task ---------- */

test('schedule_task adds a prompt task that is on, marked as the model\'s, and cancel_task removes it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  let added = null;
  const model = scripted([
    [{ name: 'schedule_task', input: { text: 'check the inbox', when: 'at', at: inAnHour(), description: 'inbox' } }],
    [{ name: 'schedule_task', input: { text: 'weekly sum', when: 'every', cron: '0 9 * * 1' } }],
    [{ name: 'cancel_task', input: { id: '__first__' } }],
  ]);
  // The id of the first task is only known once it exists.
  const stream = model.stream;
  model.stream = async function* (args) {
    const tasks = agent.ctx.scheduler.list(args.sessionId ?? '') ?? [];
    if (!added && tasks.length) added = tasks[0].id;
    for await (const e of stream.call(model, args)) {
      if (e.type === 'tool_use' && e.input?.id === '__first__') yield { ...e, input: { id: added } };
      else yield e;
    }
  };
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });

  await send(agent, a.id);
  // The time rides on the question now, not in the system text, which is
  // held still between resets (D462).
  assert.doesNotMatch(model.seen.systems[0], /Local time now/);
  // Nor on the question (D465): the model asks for it when a task needs it.
  assert.doesNotMatch(String(model.seen.questions[0]), /Local time now/);
  assert.ok(model.seen.tools[0].includes('current_time'));
  assert.ok(model.seen.tools[0].includes('schedule_task'));
  assert.ok(model.seen.tools[0].includes('cancel_task'), 'offered from the start, so the first task changes no tool (D462)');

  const first = model.seen.results[0][0];
  assert.equal(first.status, 'scheduled');
  assert.equal(first.enabled, true, 'a prompt fires on its time');
  // The tools are as the turn began (D462): the new task is not written into
  // them mid-turn, and the model made it itself.
  assert.deepEqual(model.seen.defs[1], model.seen.defs[0]);

  assert.equal(model.seen.results[1][0].status, 'scheduled');
  assert.equal(model.seen.results[1][0].cron, '0 9 * * 1');
  assert.deepEqual(model.seen.results[2][0], { status: 'removed', id: first.id });

  const left = agent.ctx.scheduler.list(a.id);
  assert.equal(left.length, 1);
  assert.equal(left[0].createdBy.by, 'model');
  assert.match(left[0].createdBy.turnId, /\S/);

  // The next question is told the list as it is now, in its update (D462),
  // and the tools are still the ones the conversation began with.
  await send(agent, a.id);
  const next = model.seen.questions.at(-1);
  assert.match(next, /^\[update\] /);
  assert.match(next, new RegExp(`Now — the schedule_task tool[\\s\\S]*${left[0].id}: every \`0 9 \\* \\* 1\``));
  assert.doesNotMatch(next, new RegExp(first.id), 'the removed one is gone from it');
  assert.deepEqual(model.seen.defs.at(-1), model.seen.defs[0]);
});

test('a command task the model adds is saved off where commands are off, and the model is told why', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash']);
  const model = scripted([[{ name: 'schedule_task', input: { kind: 'command', shell: 'bash', text: 'echo hi', when: 'at', at: inAnHour() } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });

  await send(agent, a.id);
  const offered = model.seen.defs[0].find((d) => d.name === 'schedule_task');
  assert.deepEqual(offered.input_schema.properties.kind.enum, ['prompt', 'ping', 'command']);
  assert.match(offered.description, /saved switched off/);
  const result = model.seen.results[0][0];
  assert.equal(result.status, 'scheduled');
  assert.equal(result.enabled, false);
  assert.match(result.detail, /Running commands is turned off in the shell settings, so it runs only after the user turns it on/);
  const [task] = agent.ctx.scheduler.list(a.id);
  assert.deepEqual([task.kind, task.enabled, task.shell], ['command', false, 'bash']);
  assert.equal(task.next, null, 'an off task does not fire');
});

test('schedule_task refuses a past time, a time it cannot read, a bad cron line, and a sixth task in one turn', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const many = Array.from({ length: TASKS_PER_TURN + 1 }, (_, i) => ({
    name: 'schedule_task', input: { text: `p${i}`, when: 'at', at: inAnHour() },
  }));
  const model = scripted([
    [
      { name: 'schedule_task', input: { text: 'old', when: 'at', at: '2001-01-01T09:00' } },
      { name: 'schedule_task', input: { text: 'what', when: 'at', at: 'tomorrow at nine' } },
      { name: 'schedule_task', input: { text: 'bad', when: 'every', cron: '61 * * * *' } },
      { name: 'schedule_task', input: { text: 'none', when: 'later' } },
    ],
    many,
  ]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  await send(agent, a.id);
  assert.deepEqual(model.seen.results[0].map((r) => r.status), ['past_time', 'invalid_time', 'invalid_cron', 'refused']);
  const statuses = model.seen.results[1].map((r) => r.status);
  assert.deepEqual(statuses, [...Array(TASKS_PER_TURN).fill('scheduled'), 'limit']);
  assert.equal(agent.ctx.scheduler.list(a.id).length, TASKS_PER_TURN);
});

test('cancel_task touches only this conversation\'s tasks', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const other = agent.ctx.sessions.create({ title: 'other' });
  const theirs = agent.ctx.scheduler.add({ sessionId: other.id, text: 'theirs', when: 'at', at: Date.now() + 3_600_000 });
  const model = scripted([[{ name: 'cancel_task', input: { id: theirs.id } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  agent.ctx.scheduler.add({ sessionId: a.id, text: 'mine', when: 'at', at: Date.now() + 3_600_000 });

  await send(agent, a.id);
  assert.equal(model.seen.results[0][0].status, 'missing');
  assert.equal(agent.ctx.scheduler.list(other.id).length, 1);
});

test('list_tasks reads this conversation\'s tasks in full, and is offered from the start (D462)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const other = agent.ctx.sessions.create({ title: 'other' });
  agent.ctx.scheduler.add({ sessionId: other.id, text: 'theirs', when: 'at', at: Date.now() + 3_600_000 });
  const long = `remind me ${'x'.repeat(5_000)}`;
  const model = scripted([
    [{ name: 'schedule_task', input: { text: long, when: 'every', cron: '0 9 * * 1-5', description: 'daily' } }],
    [{ name: 'list_tasks', input: {} }],
  ]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });

  await send(agent, a.id);
  // Offered before there is a task (D462): the tools stay the same from one
  // reset to the next, and a first task is not a reset.
  assert.ok(model.seen.tools[0].includes('list_tasks'));
  assert.ok(model.seen.tools[0].includes('update_task'));
  assert.deepEqual(model.seen.tools[1], model.seen.tools[0], 'the same tools after the task was added');
  const read = model.seen.results[1][0];
  assert.equal(read.status, 'listed');
  assert.equal(read.count, 1, 'only this conversation\'s');
  const [task] = read.tasks;
  assert.equal(task.text.length, 4_000);
  assert.ok(task.text.endsWith('…'));
  assert.deepEqual(
    [task.kind, task.when, task.cron, task.enabled, task.description, task.addedBy, task.lastRun, task.lastError],
    ['prompt', 'every', '0 9 * * 1-5', true, 'daily', 'model', null, null],
  );
  assert.match(task.next, /^\d{4}-\d{2}-\d{2} 09:00$/);
});

test('list_tasks names the model each prompt or ping is sent with; the short list names a chosen one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([[{ name: 'list_tasks', input: {} }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  const at = Date.now() + 3_600_000;
  const own = agent.ctx.scheduler.add({ sessionId: a.id, text: 'own', when: 'at', at });
  const chosen = agent.ctx.scheduler.add({ sessionId: a.id, kind: 'ping', text: 'chosen', provider: 'p', model: 'p-9', when: 'at', at });
  const fallback = agent.ctx.scheduler.add({ sessionId: a.id, text: 'default', provider: 'p', when: 'at', at });

  await send(agent, a.id);
  const read = Object.fromEntries(model.seen.results[0][0].tasks.map((x) => [x.id, x.model]));
  assert.deepEqual(read, {
    [own.id]: 'this conversation\'s model',
    [chosen.id]: 'p-9 via p',
    [fallback.id]: 'its default model via p',
  });
  const listed = model.seen.defs[0].find((d) => d.name === 'schedule_task').description;
  assert.match(listed, new RegExp(`${chosen.id}: .*"chosen" with p-9 via p \\(on\\)`));
  assert.match(listed, new RegExp(`${own.id}: .*"own" \\(on\\)`), 'the conversation\'s own is not spelled out in the short list');
});

test('update_task changes only what it is given, and refuses what it cannot read', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([
    [
      { name: 'update_task', input: { id: '__task__', text: 'check the inbox twice', description: 'inbox' } },
      { name: 'update_task', input: { id: '__task__', when: 'every', cron: '30 8 * * *' } },
      { name: 'update_task', input: { id: '__task__', enabled: false } },
      { name: 'update_task', input: { id: '__task__' } },
      { name: 'update_task', input: { id: '__task__', at: '2001-01-01T09:00' } },
      { name: 'update_task', input: { id: '__task__', when: 'at' } },
      { name: 'update_task', input: { id: '__task__', cron: '61 * * * *' } },
    ],
  ]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  const added = agent.ctx.scheduler.add({ sessionId: a.id, text: 'check the inbox', when: 'at', at: Date.now() + 3_600_000 });
  const stream = model.stream;
  model.stream = async function* (args) {
    for await (const e of stream.call(model, args)) {
      if (e.type === 'tool_use' && e.input?.id === '__task__') yield { ...e, input: { ...e.input, id: added.id } };
      else yield e;
    }
  };

  await send(agent, a.id);
  const offered = model.seen.defs[0].find((d) => d.name === 'update_task');
  // An id from list_tasks, with no list in the schema to move (D462).
  assert.equal(offered.input_schema.properties.id.enum, undefined);
  const results = model.seen.results[0];
  assert.deepEqual(results.map((r) => r.status), ['updated', 'updated', 'updated', 'refused', 'updated', 'invalid_time', 'invalid_cron']);
  assert.match(results[5].detail, /needs `at`, a local time/, 'told what to send, not the route\'s milliseconds');
  assert.equal(results[0].text, 'check the inbox twice');
  assert.equal(results[0].when, 'at', 'the time kept');
  assert.deepEqual([results[1].when, results[1].cron, results[1].text], ['every', '30 8 * * *', 'check the inbox twice']);
  assert.equal(results[2].enabled, false);
  const [task] = agent.ctx.scheduler.list(a.id);
  assert.deepEqual([task.text, task.description, task.when, task.cron, task.enabled], ['check the inbox twice', 'inbox', 'every', '30 8 * * *', false]);
});

test('update_task saves a time that has passed, says it will not run at it, and the list marks it (D594)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const past = new Date(Date.now() - 60_000);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T${pad(past.getHours())}:${pad(past.getMinutes())}`;
  const model = scripted([
    [{ name: 'update_task', input: { id: '__task__', at: stamp, text: 'check the inbox now' } }],
  ]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  const added = agent.ctx.scheduler.add({ sessionId: a.id, text: 'check the inbox', when: 'at', at: Date.now() + 3_600_000 });
  const stream = model.stream;
  model.stream = async function* (args) {
    for await (const e of stream.call(model, args)) {
      if (e.type === 'tool_use' && e.input?.id === '__task__') yield { ...e, input: { ...e.input, id: added.id } };
      else yield e;
    }
  };

  await send(agent, a.id);
  const [result] = model.seen.results[0];
  assert.equal(result.status, 'updated');
  assert.equal(result.text, 'check the inbox now', 'the rest of the change is saved too');
  assert.equal(result.next, null);
  assert.match(result.detail, /has already passed \(it is .* now\), so the task is saved but will not run at it\. Give a later time/);
  const [task] = agent.ctx.scheduler.list(a.id);
  assert.ok(task.at <= Date.now(), 'the time is the one given');
  assert.equal(task.next, null, 'it never runs at it');

  // A conversation opened with such a task: its list says so.
  const b = conversation(agent, { autoTasks: true });
  const gone = agent.ctx.scheduler.add({ sessionId: b.id, text: 'stand-up', when: 'at', at: Date.now() - 60_000 });
  const ahead = agent.ctx.scheduler.add({ sessionId: b.id, text: 'review', when: 'at', at: Date.now() + 3_600_000 });
  await send(agent, b.id);
  const listed = model.seen.defs.at(-1).find((d) => d.name === 'schedule_task').description;
  const line = (id) => listed.split(`${id}: at `)[1].split('\n')[0];
  assert.match(line(gone.id), /^\S+ \S+ \(passed: runs only with a later time, or Send now\) — prompt "stand-up" \(on\)$/);
  assert.match(line(ahead.id), /^\S+ \S+ — prompt "review" \(on\)$/);
});

test('a command the user turned on is turned off by any change to what, where or when it runs, and the model cannot turn it on', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash', 'powershell']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash', 'powershell']);
  const a = conversation(agent, { autoTasks: true });
  const armed = () => {
    const task = agent.ctx.scheduler.add({ sessionId: a.id, kind: 'command', shell: 'bash', text: 'echo hi', when: 'every', cron: '0 9 * * *' });
    return task.id;
  };
  const ids = Array.from({ length: 6 }, armed);
  const model = scripted([
    [
      { name: 'update_task', input: { id: ids[0], description: 'greeting' } },
      { name: 'update_task', input: { id: ids[1], text: 'echo bye' } },
      { name: 'update_task', input: { id: ids[2], shell: 'powershell' } },
      { name: 'update_task', input: { id: ids[3], cron: '* * * * *' } },
      { name: 'update_task', input: { id: ids[4], text: 'echo hi' } },
      { name: 'update_task', input: { id: ids[5], enabled: false } },
    ],
    [{ name: 'update_task', input: { id: ids[5], enabled: true } }],
  ]);
  withProviders(agent, [model]);

  await send(agent, a.id);
  const results = model.seen.results[0];
  assert.deepEqual(results.map((r) => r.status), Array(6).fill('updated'));
  assert.deepEqual(results.map((r) => r.enabled), [true, false, false, false, true, false]);
  assert.match(results[1].detail, /switched off/);
  assert.equal(results[0].detail, undefined, 'a label is not what runs');
  assert.equal(results[4].detail, undefined, 'the same text is no change');
  assert.equal(results[5].detail, undefined, 'it was switched off as asked, not by a change');
  assert.equal(model.seen.results[1][0].status, 'refused');
  assert.equal(agent.ctx.scheduler.list(a.id).find((t) => t.id === ids[5]).enabled, false);
});

test('a prompt task the model moves to a command is saved off', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash']);
  const a = conversation(agent, { autoTasks: true });
  const task = agent.ctx.scheduler.add({ sessionId: a.id, text: 'echo hi', when: 'at', at: Date.now() + 3_600_000 });
  const model = scripted([[{ name: 'update_task', input: { id: task.id, kind: 'command' } }]]);
  withProviders(agent, [model]);

  await send(agent, a.id);
  const [result] = model.seen.results[0];
  assert.deepEqual([result.status, result.kind, result.enabled], ['updated', 'command', false]);
  assert.equal(agent.ctx.scheduler.list(a.id)[0].enabled, false);
});

test('update_task touches only this conversation\'s tasks', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const other = agent.ctx.sessions.create({ title: 'other' });
  const theirs = agent.ctx.scheduler.add({ sessionId: other.id, text: 'theirs', when: 'at', at: Date.now() + 3_600_000 });
  const model = scripted([[{ name: 'update_task', input: { id: theirs.id, text: 'mine now' } }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  agent.ctx.scheduler.add({ sessionId: a.id, text: 'mine', when: 'at', at: Date.now() + 3_600_000 });

  await send(agent, a.id);
  assert.equal(model.seen.results[0][0].status, 'missing');
  assert.equal(agent.ctx.scheduler.list(other.id)[0].text, 'theirs');
});

test('the adapter that runs its own calls reaches the same tools', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([[{ name: 'schedule_task', input: { text: 'x', when: 'at', at: inAnHour() } }]], { executing: true });
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  await send(agent, a.id);
  assert.equal(model.seen.results[0][0].status, 'scheduled');
  assert.equal(agent.ctx.scheduler.list(a.id).length, 1);
});

test('a turn running as another conversation\'s subagent is offered none of them', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const childSeen = [];
  const child = {
    name: 'c', type: 'stub', model: 'c-1', supportsTools: true,
    async *stream({ tools }) {
      childSeen.push((tools ?? []).map((x) => x.name));
      yield { type: 'text', text: 'hi' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  const parent = scripted([[{ name: 'ask_agent', input: { agent: '#a1', task: 'do it' } }]]);
  withProviders(agent, [parent, child]);
  const b = agent.ctx.sessions.create({ title: 'B' });
  agent.ctx.sessions.update(b.id, { provider: 'c', model: 'c-1', autoAgents: true, autoTasks: true });
  const a = conversation(agent, { autoAgents: true, autoTasks: true, agents: [{ id: b.id }] });

  await send(agent, a.id);
  assert.equal(parent.seen.results[0][0].status, 'done');
  for (const name of ['add_agent', 'schedule_task', 'cancel_task']) assert.ok(!childSeen[0].includes(name), name);
});

test('a model that cannot call tools is offered none, and no clock', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([]);
  model.supportsTools = false;
  withProviders(agent, [model]);
  const a = conversation(agent, { autoAgents: true, autoTasks: true });
  await send(agent, a.id);
  assert.deepEqual(model.seen.tools[0].filter((n) => ['add_agent', 'schedule_task'].includes(n)), []);
  assert.doesNotMatch(model.seen.systems[0] ?? '', /Local time now/);
});

/* ---------- the pieces ---------- */

test('times: local wall-clock, an explicit offset, and nothing that is not a date', () => {
  const local = parseTaskTime('2030-03-04T05:06');
  assert.equal(local, new Date(2030, 2, 4, 5, 6).getTime());
  assert.equal(parseTaskTime('2030-03-04 05:06:07'), new Date(2030, 2, 4, 5, 6, 7).getTime());
  assert.equal(parseTaskTime('2030-03-04T05:06:00Z'), Date.UTC(2030, 2, 4, 5, 6));
  assert.equal(parseTaskTime('2030-03-04T05:06+02:00'), Date.UTC(2030, 2, 4, 3, 6));
  assert.equal(parseTaskTime('2030-02-31T09:00'), null, 'a date that rolls over is not one');
  assert.equal(parseTaskTime('2030-03-04T25:00'), null);
  assert.equal(parseTaskTime('tomorrow'), null);
  assert.equal(parseTaskTime(5), null);
  assert.equal(localStamp(local), '2030-03-04 05:06');
  assert.equal(clockLine([{ name: 'run_shell' }]), null);
  assert.match(clockLine([{ name: 'schedule_task' }], local), /^Local time now: 2030-03-04 05:06 \(Monday, /);
});

test('who added a task is kept on disk, and the route cannot set it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'x' });
  const at = Date.now() + 3_600_000;
  const byModel = agent.ctx.scheduler.add({ sessionId: a.id, text: 'm', when: 'at', at, createdBy: { by: 'model', turnId: 'n-1' } });
  assert.deepEqual(byModel.createdBy, { by: 'model', turnId: 'n-1' });
  const odd = agent.ctx.scheduler.add({ sessionId: a.id, text: 'o', when: 'at', at, createdBy: { by: 'someone' } });
  assert.equal(odd.createdBy, null);

  const res = await agent.fetch('/scheduler', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId: a.id, text: 'r', when: 'at', at, createdBy: { by: 'model' } }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).createdBy, null, 'only the agent marks a task as the model\'s');

  await agent.ctx.scheduler.flush();
  const again = createScheduler(agent.ctx, { home: agent.ctx.config.home, every: null });
  assert.deepEqual(again.list(a.id).find((x) => x.id === byModel.id).createdBy, { by: 'model', turnId: 'n-1' });
  // An edit by the user keeps who added it.
  const edited = agent.ctx.scheduler.update(byModel.id, { text: 'changed' });
  assert.equal(edited.createdBy.by, 'model');
});

test('the saved transcript says what a house tool did, not "Exit 0"', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  say({ type: 'tool_started', jobId: 'h-1', command: 'add_agent {}' });
  say({ type: 'tool_finished', jobId: 'h-1', exitCode: 0, note: 'Added agent #a1 · B', output: '{"status":"added"}' });
  say({ type: 'tool_started', jobId: 'h-2', command: 'schedule_task {}' });
  say({ type: 'tool_finished', jobId: 'h-2', exitCode: 1, note: 'Not scheduled', output: '{"status":"past_time"}' });
  say({ type: 'text', text: 'ok' });
  await scribe.close();
  const [added, refused] = written.at(-1).tools;
  assert.deepEqual([added.status, added.tone, added.output], ['Added agent #a1 · B', 'ok', '{"status":"added"}']);
  assert.deepEqual([refused.status, refused.tone], ['Not scheduled', 'bad']);
});

/* ---------- the panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const liftSource = (name) => {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from >= 0, name);
  const start = panelJs.lastIndexOf('\n', from) + 1;
  return panelJs.slice(start, panelJs.indexOf('\n}\n', from) + 2);
};

test('the panel draws a house tool\'s line from its note', () => {
  const runEnding = new Function(`${liftSource('runEnding')}; return runEnding;`)();
  assert.deepEqual(runEnding({ note: 'Added agent #a2 · Notes', exitCode: 0 }), { status: 'Added agent #a2 · Notes', tone: 'ok' });
  assert.deepEqual(runEnding({ note: 'Not added', exitCode: 1 }), { status: 'Not added', tone: 'bad' });
});

test('each tab has its tick, drawn from the conversation and saved on change', async () => {
  assert.match(panelHtml, /id="chatAgentsPanel"[\s\S]*?<input type="checkbox" id="agentAuto" \/>[\s\S]*?Let the model manage agents[\s\S]*?never renames or deletes a conversation[\s\S]*?id="agentList"/);
  assert.match(panelHtml, /id="chatSchedulerPanel"[\s\S]*?<input type="checkbox" id="schedulerAuto" \/>[\s\S]*?Let the model manage tasks/);

  const boxes = { agentAuto: { checked: false, disabled: false }, schedulerAuto: { checked: true, disabled: false } };
  const sent = [];
  const make = new Function('el', 'send', 'MSG', 'notice', 'explainReply', 'overviewOpen', 'refreshSentBody', 'getSession', 'setSession', `
    let session = getSession();
    const afterTick = () => {};
    ${liftSource('autoTicks')}
    ${liftSource('autoTickOn')}
    ${liftSource('renderAutoTicks')}
    ${liftSource('ticked')}
    ${liftSource('renderHeldNotes')}
    ${liftSource('withoutHeld')}
    ${liftSource('saveAutoTick')}
    return { renderAutoTicks, saveAutoTick, session: () => session, set: (s) => { session = s; } };
  `);
  const panel = make(
    (id) => boxes[id],
    async (type, body) => { sent.push([type, body]); return { ok: true, data: {} }; },
    { SESSION_PATCH: 'patch' },
    () => {},
    () => '',
    () => false,
    () => {},
    () => ({ id: 'c-a', autoAgents: true }),
  );
  panel.renderAutoTicks();
  assert.deepEqual([boxes.agentAuto.checked, boxes.schedulerAuto.checked], [true, false], 'absent is off');
  await panel.saveAutoTick('autoTasks', true);
  assert.deepEqual(sent, [['patch', { id: 'c-a', autoTasks: true }]]);
  assert.equal(boxes.schedulerAuto.checked, true);
  panel.set(null);
  panel.renderAutoTicks();
  assert.equal(boxes.agentAuto.disabled, true, 'no conversation, no tick');
});

test('a task the model added wears a chip that says so', () => {
  const paint = liftSource('paintTaskStatus');
  assert.match(paint, /task\.createdBy\?\.by === 'model'/);
  assert.match(paint, /'Added by the model'/);
  assert.match(panelJs, /actions\.append\(by, chip, now, copy, remove\);/);
  // And the settings a device reads again on a moved timecode carry both ticks.
  assert.match(liftSource('refreshSessionSettings'), /autoAgents: next\.autoAgents === true,\s*autoTasks: next\.autoTasks === true,[\s\S]*renderAutoTicks\(\);/);
});

test('current_time gives the local time when a task needs it, offered with scheduling only (D465)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = scripted([[{ name: 'current_time', input: {} }]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });
  await send(agent, a.id);
  const [now] = model.seen.results[0];
  assert.equal(now.status, 'now');
  assert.match(now.now, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(now.weekday, /day$/);
  assert.ok(now.timeZone);
  const schedule = model.seen.defs[0].find((d) => d.name === 'schedule_task');
  assert.match(schedule.description, /call current_time for the time now/);
  const off = conversation(agent, { autoTasks: false });
  await send(agent, off.id);
  assert.ok(!model.seen.tools.at(-1).includes('current_time'), 'not offered without scheduling');
});

/** A shell policy that runs `echo …` unattended and asks for anything else, recording what it was asked. */
function echoPolicy() {
  const asked = [];
  return {
    asked,
    decide(command, origin) {
      asked.push({ command, origin });
      return command.trim().startsWith('echo')
        ? { decision: 'allow', mode: 'allowlist', reason: 'allowlist_match' }
        : { decision: 'ask', mode: 'allowlist', reason: 'no_allowlist_match' };
    },
  };
}

test('a command the model adds is saved on where the shell mode would run it unattended, and off where it would ask (D479)', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash']);
  agent.ctx.policy = echoPolicy();
  const model = scripted([[
    { name: 'schedule_task', input: { kind: 'command', shell: 'bash', text: 'echo hi', when: 'at', at: inAnHour() } },
    { name: 'schedule_task', input: { kind: 'command', shell: 'bash', text: 'rm -rf build', when: 'at', at: inAnHour() } },
  ]]);
  withProviders(agent, [model]);
  const a = conversation(agent, { autoTasks: true });

  await send(agent, a.id);
  assert.match(model.seen.defs[0].find((d) => d.name === 'schedule_task').description, /let that command run without asking/);
  const [on, off] = model.seen.results[0];
  assert.deepEqual([on.status, on.enabled], ['scheduled', true]);
  assert.match(on.detail, /Saved switched on/);
  assert.deepEqual([off.status, off.enabled], ['scheduled', false]);
  assert.match(off.detail, /asks before running this one, so it runs only after the user turns it on/);
  assert.deepEqual(agent.ctx.policy.asked, [{ command: 'echo hi', origin: 'hosted' }, { command: 'rm -rf build', origin: 'hosted' }], 'asked as the model\'s run_shell is');
  const [first, second] = agent.ctx.scheduler.list(a.id);
  assert.deepEqual(first.armedBy, { by: 'model', origin: 'hosted' });
  assert.ok(Number.isFinite(first.next), 'it fires');
  assert.equal(second.armedBy, null);
});

test('update_task switches a command on only where the shell mode lets it run, and decides a change again (D479)', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash']);
  agent.ctx.policy = echoPolicy();
  const a = conversation(agent, { autoTasks: true });
  const add = (text, enabled) => agent.ctx.scheduler.add({ sessionId: a.id, kind: 'command', shell: 'bash', text, when: 'every', cron: '0 9 * * *', enabled }).id;
  const offEcho = add('echo hi', false);
  const offOther = add('make', false);
  const userOn = add('echo hi', true);
  const userOn2 = add('echo hi', true);
  const model = scripted([[
    { name: 'update_task', input: { id: offEcho, enabled: true } },
    { name: 'update_task', input: { id: offOther, enabled: true } },
    { name: 'update_task', input: { id: userOn, description: 'greet' } },
    { name: 'update_task', input: { id: userOn2, text: 'make all' } },
  ]]);
  withProviders(agent, [model]);

  await send(agent, a.id);
  const results = model.seen.results[0];
  assert.deepEqual(results.map((r) => r.status), ['updated', 'refused', 'updated', 'updated']);
  assert.equal(results[0].switchedOnBy, 'model');
  assert.match(results[1].detail, /asks before running this one, so only the user can turn it on/);
  assert.equal(results[2].switchedOnBy, 'user', 'a label changed: still the user\'s');
  assert.equal(results[3].enabled, false);
  assert.match(results[3].detail, /The command changed and the shell mode .* asks before running this one, so it is switched off/);
  const byId = Object.fromEntries(agent.ctx.scheduler.list(a.id).map((x) => [x.id, x]));
  assert.deepEqual(byId[offEcho].armedBy, { by: 'model', origin: 'hosted' });
  assert.equal(byId[offOther].enabled, false);
  assert.equal(byId[userOn].armedBy, null);
});

test('the person switching a command on, or changing what it runs, makes it theirs (D479)', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['bash']);
  const a = conversation(agent, { autoTasks: true });
  const armed = () => agent.ctx.scheduler.add({ sessionId: a.id, kind: 'command', shell: 'bash', text: 'echo hi', when: 'every', cron: '0 9 * * *', armedBy: { by: 'model', origin: 'hosted' } });
  const patch = async (id, body) => (await agent.fetch(`/scheduler/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) })).json();
  const one = armed();
  assert.deepEqual(one.armedBy, { by: 'model', origin: 'hosted' });
  assert.deepEqual((await patch(one.id, { description: 'x' })).armedBy, { by: 'model', origin: 'hosted' }, 'a label is not a yes');
  assert.equal((await patch(one.id, { enabled: true })).armedBy, null, 'switched on by the person');
  const two = armed();
  assert.equal((await patch(two.id, { text: 'echo bye' })).armedBy, null, 'what it runs, theirs');
  const three = armed();
  assert.equal((await patch(three.id, { enabled: false })).armedBy, null, 'off: nobody has switched it on');
  // The route cannot set it.
  const res = await agent.fetch('/scheduler', { method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: a.id, kind: 'command', shell: 'bash', text: 'echo hi', when: 'every', cron: '0 9 * * *', armedBy: { by: 'model' } }) });
  assert.equal((await res.json()).armedBy, null);
});
