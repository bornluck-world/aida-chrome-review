import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { attachedAgents } from '../src/chat/delegate.js';

/**
 * A conversation's `agents` list: what `PATCH /sessions/:id` takes, what it
 * refuses, and the names the attached conversations are offered under.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const patch = async (agent, id, body) => {
  const res = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('a conversation takes a list of others, each with its own model or the conversation\'s own', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const provider = agent.ctx.providers.default.name;

  const ok = await patch(agent, a.id, { agents: [{ id: b.id }, { id: c.id, provider, model: 'm-1' }] });
  assert.equal(ok.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [
    { id: b.id, provider: null, model: null },
    { id: c.id, provider, model: 'm-1' },
  ]);

  const cleared = await patch(agent, a.id, { agents: null });
  assert.equal(cleared.status, 200);
  assert.equal(agent.ctx.sessions.get(a.id).agents, null);
});

test('it refuses itself, a conversation that is not there, the same one twice, an unknown provider, and too many', async (t) => {
  const agent = await startTestAgent({ agents: { maxAttached: 2 } });
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const d = agent.ctx.sessions.create({ title: 'D' });
  const refused = async (body, pattern) => {
    const res = await patch(agent, a.id, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.body.detail, pattern);
  };

  await refused({ agents: [{ id: a.id }] }, /cannot be its own agent/);
  await refused({ agents: [{ id: 'c-nothere-zzzz' }] }, /no conversation/);
  await refused({ agents: [{ id: 'not an id' }] }, /id of a conversation/);
  await refused({ agents: [{ id: b.id }, { id: b.id }] }, /only once/);
  await refused({ agents: [{ id: b.id, provider: 'no-such-provider' }] }, /no provider named/);
  await refused({ agents: [{ id: b.id, model: 'm-1' }] }, /needs its provider/);
  await refused({ agents: [{ id: b.id }, { id: c.id }, { id: d.id }] }, /at most 2/);
  await refused({ agents: 'b' }, /must be an array/);

  assert.equal(agent.ctx.sessions.get(a.id).agents ?? null, null, 'nothing refused was written');
});

test("a row's own model takes a rung and a five-minute cache; 1h and unset, the default hour (D604), are stored as nothing", async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const provider = agent.ctx.providers.default.name;

  const ok = await patch(agent, a.id, { agents: [
    { id: b.id, provider, model: 'm-1', effort: 'max', cacheTtl: '5m' },
    { id: c.id, provider, model: 'm-2', effort: null, cacheTtl: '1h' },
  ] });
  assert.equal(ok.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [
    { id: b.id, provider, model: 'm-1', effort: 'max', cacheTtl: '5m' },
    { id: c.id, provider, model: 'm-2' },
  ]);

  const refused = async (body, pattern) => {
    const res = await patch(agent, a.id, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.body.detail, pattern);
  };
  // With its own model the conversation's own rung applies, so a row has none to set.
  await refused({ agents: [{ id: b.id, effort: 'max' }] }, /effort needs its provider/);
  await refused({ agents: [{ id: b.id, provider, effort: 3 }] }, /effort must be a rung/);
  await refused({ agents: [{ id: b.id, provider, cacheTtl: '2h' }] }, /cacheTtl must be/);
});

test('the list is a setting: changing it reaches the other devices', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  const told = [];
  agent.ctx.live.announceMeta = (id, meta) => told.push({ id, meta });

  await patch(agent, a.id, { agents: [{ id: b.id }] });
  assert.equal(told.length, 1);
  assert.equal(told[0].id, a.id);
  // Saying the same thing again is not news.
  await patch(agent, a.id, { agents: [{ id: b.id }] });
  assert.equal(told.length, 1);
});

test('an attached conversation is called #aN by its row, whatever its title', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'Price Scout!' });
  const c = agent.ctx.sessions.create({ title: 'price scout' });
  const d = agent.ctx.sessions.create({ title: '找价格' });
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id }, { id: c.id }, { id: d.id }] });

  const names = () => attachedAgents(agent.ctx, agent.ctx.sessions.get(a.id)).map((x) => x.name);
  // Matching titles and a title with nothing in [a-z0-9] get a name each.
  assert.deepEqual(names(), ['#a1', '#a2', '#a3']);

  // A rename does not rename the agent: the handle is the row, not the title.
  agent.ctx.sessions.update(b.id, { title: 'Laptop Finder' });
  assert.deepEqual(names(), ['#a1', '#a2', '#a3']);

  // A conversation that is gone (hidden) leaves a gap, so the rows after it keep theirs.
  agent.ctx.sessions.hide(c.id);
  assert.deepEqual(names(), ['#a1', '#a3']);
});

test('a conversation that was deleted drops out of the list it is offered in', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  agent.ctx.sessions.update(a.id, { agents: [{ id: b.id }] });
  const res = await agent.fetch(`/sessions/${b.id}`, { method: 'DELETE', headers: auth(agent) });
  assert.ok(res.ok);
  assert.deepEqual(attachedAgents(agent.ctx, agent.ctx.sessions.get(a.id)), []);
});

test('only the agent writes "asked by": a question a caller sends with from is stored without it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  agent.ctx.providers = {
    size: 1,
    default: null,
    resolve: () => ({
      name: 'stub', type: 'stub', model: 's-1', supportsTools: false,
      async *stream() { yield { type: 'text', text: 'ok' }; yield { type: 'done', stopReason: 'end_turn' }; },
    }),
    list: () => [],
  };
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId: a.id,
      messageId: 'm-reply',
      question: { id: 'm-q', content: 'hi', from: { sessionId: b.id, title: 'B' } },
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
  await res.text();
  await agent.ctx.sessions.flushAll();
  const question = agent.ctx.sessions.get(a.id).messages.find((m) => m.id === 'm-q');
  assert.equal(question.content, 'hi');
  assert.equal(question.from, undefined);
});

test('/health says how many agents a conversation may attach, from config.json', async (t) => {
  const shipped = await startTestAgent();
  t.after(() => shipped.close());
  assert.deepEqual((await (await shipped.fetch('/health')).json()).agents, { maxAttached: 32 }, 'up to 32 (D414; was 8)');

  const raised = await startTestAgent({ agents: { maxAttached: 12 } });
  t.after(() => raised.close());
  assert.deepEqual((await (await raised.fetch('/health')).json()).agents, { maxAttached: 12 });
});

test('a row can be switched off: stored as off, absent when on, refused when not true or false, and it reaches other devices', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'A' });
  const b = agent.ctx.sessions.create({ title: 'B' });
  const c = agent.ctx.sessions.create({ title: 'C' });
  const metas = [];
  const announce = agent.ctx.live.announceMeta;
  agent.ctx.live.announceMeta = (...args) => { metas.push(args); return announce?.(...args); };

  const ok = await patch(agent, a.id, { agents: [{ id: b.id, off: true }, { id: c.id, off: false }] });
  assert.equal(ok.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(a.id).agents, [
    { id: b.id, provider: null, model: null, off: true },
    { id: c.id, provider: null, model: null },
  ]);
  assert.ok(metas.length >= 1, 'a setting change, told to the other devices');
  assert.deepEqual(attachedAgents(agent.ctx, agent.ctx.sessions.get(a.id)).map((x) => [x.name, x.off]), [['#a1', true], ['#a2', false]]);

  const refused = await patch(agent, a.id, { agents: [{ id: b.id, off: 'yes' }] });
  assert.equal(refused.status, 400);
  assert.match(refused.body.detail, /off must be true or false/);
});
