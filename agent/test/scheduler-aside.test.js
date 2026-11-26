import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { schedulerAgent, stubProvider } from './scheduler-kit.js';
import { STATE } from '../src/shell/jobs.js';
import { isClaimed } from '../src/chat/delegate.js';
import { wireMessages } from '../src/chat/wire.js';
import { chattedAt, chatCount } from '../src/sessions/store.js';
import { AUTO_COMPACT_AT, contextShare, wantsCompact } from '../src/chat/auto-compact.js';
import { compactStoredSession } from '../src/routes/chat.js';

/**
 * Only a prompt is part of the chat (D394). A ping's question and reply, and
 * a command's line, are written aside: shown, but never sent to the model,
 * summarised, counted or brought up the list. A prompt that fills the window
 * past the panel's line is compacted by the agent, panel or not.
 */

/** A provider that records what it was sent and reports `usage` on `done`. */
function measured({ name = 'own', model = 'own-1', contextTokens = 1_000, used = 100 } = {}) {
  const sent = [];
  const provider = {
    sent,
    name,
    type: 'stub',
    model,
    models: [{ id: model, contextTokens }],
    supportsTools: true,
    used,
    async *stream({ messages }) {
      sent.push(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))));
      yield { type: 'text', text: `answer ${sent.length}` };
      yield { type: 'done', stopReason: 'end_turn', usage: { input_tokens: provider.used, output_tokens: 0 } };
    },
    async test() { return { ok: true }; },
  };
  return provider;
}

function fakeJobs() {
  const jobs = {
    create(options) {
      return { id: 'job-1', state: STATE.RUNNING, shellId: 'bash', shellLabel: 'bash 5.2', buffer: [], events: new EventEmitter(), options };
    },
    start(job) { job.state = STATE.RUNNING; },
    decide() { return true; },
    awaitCommandExit: async () => ({ exitCode: 0, error: null, released: false, pid: null }),
    output: () => 'printed\n',
  };
  return jobs;
}

function compactSpy(kit) {
  const calls = [];
  const fn = (id, options) => {
    calls.push({ id, options, claimed: isClaimed(kit.ctx, id) });
    return Promise.resolve({ ok: true, replaced: 1 });
  };
  return { calls, fn };
}

async function asideKit(t, provider = measured(), withCompact = false) {
  const holder = {};
  const kit = await schedulerAgent({
    providers: [provider],
    ...(withCompact ? { compact: (id, options) => holder.fn(id, options) } : {}),
  });
  t.after(() => kit.close());
  kit.ctx.jobs = fakeJobs();
  const spy = compactSpy(kit);
  holder.fn = spy.fn;
  return { kit, provider, compacts: spy.calls };
}

const lines = (kit) => kit.ctx.sessions.get(kit.sessionId).messages;
const listed = (kit) => kit.ctx.sessions.list().find((s) => s.id === kit.sessionId);

test('a ping\'s question and reply are written aside; a prompt\'s are not', async (t) => {
  const { kit } = await asideKit(t);
  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'are you up?', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(ping.id);
  await kit.drain();
  const [asked, replied] = lines(kit);
  assert.deepEqual([asked.role, asked.content, asked.scheduled, asked.aside], ['user', 'are you up?', ping.id, 'ping']);
  assert.deepEqual([replied.role, replied.aside], ['assistant', 'ping']);

  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'the report', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  const [, , q, a] = lines(kit);
  assert.deepEqual([q.content, q.scheduled, q.aside, a.aside], ['the report', prompt.id, undefined, undefined]);
});

test('a command\'s line is written aside', async (t) => {
  const { kit } = await asideKit(t);
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'make test', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  await kit.until(() => lines(kit)[0]?.tools?.[0]?.status);
  const [line] = lines(kit);
  assert.deepEqual([line.role, line.content, line.scheduled, line.aside], ['user', '', task.id, 'command']);
});

test('the model is never sent a line written aside, not even by a later prompt', async (t) => {
  const { kit, provider } = await asideKit(t);
  kit.ctx.sessions.update(kit.sessionId, {
    messages: [
      { id: 'm-1', role: 'user', content: 'typed before' },
      { id: 'm-2', role: 'assistant', content: 'answered before' },
    ],
  });
  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'secret ping', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(ping.id);
  await kit.drain();
  const cmd = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'echo hidden', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(cmd.id);
  await kit.drain();
  await kit.until(() => lines(kit).at(-1)?.tools?.[0]?.status);

  const wire = wireMessages(kit.ctx.sessions.get(kit.sessionId)).map((m) => m.content).join('\n');
  assert.match(wire, /typed before/);
  assert.doesNotMatch(wire, /secret ping|answer 1|echo hidden|printed/);

  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'and now?', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  const last = provider.sent.at(-1).join('\n');
  assert.match(last, /typed before[\s\S]*and now\?/);
  assert.doesNotMatch(last, /secret ping|answer 1|echo hidden|printed/);
});

test('lines written aside are not counted, and do not bring the conversation up the list', async (t) => {
  const { kit } = await asideKit(t);
  const before = listed(kit);
  assert.equal(before.messageCount, 0);
  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'p', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(ping.id);
  await kit.drain();
  const after = listed(kit);
  assert.equal(after.messageCount, 0, 'two lines, neither the chat');
  assert.equal(after.chattedAt, before.chattedAt);

  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'q', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  assert.equal(listed(kit).messageCount, 2);
  assert.ok(listed(kit).chattedAt >= after.chattedAt);

  assert.equal(chatCount([{ aside: 'ping' }, { aside: 'command' }, {}]), 1);
  assert.equal(chattedAt({ createdAt: 5, messages: [{ at: 10 }, { at: 99, aside: 'ping' }] }), 10);
  assert.equal(chattedAt({ createdAt: 5, messages: [{ at: 99, aside: 'command' }] }), 5);
});

test('a caller cannot mark its own question aside, and a save checks the mark', async (t) => {
  const { kit } = await asideKit(t);
  const headers = { authorization: `Bearer ${kit.agent.token}`, 'content-type': 'application/json' };
  const res = await kit.agent.fetch('/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sessionId: kit.sessionId,
      messageId: 'm-reply-1',
      provider: 'own',
      question: { id: 'm-ask-1', content: 'typed', aside: 'ping' },
      messages: [{ role: 'user', content: 'typed' }],
    }),
  });
  await res.text();
  await kit.drain();
  const [asked, replied] = lines(kit);
  assert.equal(asked.aside, undefined, 'only the scheduler writes it');
  assert.equal(replied.aside, undefined);

  const save = async (message) => (await kit.agent.fetch(`/sessions/${kit.sessionId}`, {
    method: 'PATCH', headers, body: JSON.stringify({ messages: [message] }),
  })).status;
  assert.equal(await save({ id: 'm-1', role: 'user', content: 'hi', scheduled: 't-mtb1x2y3-4k5m', aside: 'ping' }), 200);
  assert.equal(await save({ id: 'm-2', role: 'assistant', content: 'hi', aside: 'ping' }), 200);
  assert.equal(await save({ id: 'm-3', role: 'user', content: '', scheduled: 't-mtb1x2y3-4k5m', aside: 'command', tools: [{ id: 't-1', command: 'x', status: 'Exit 0' }] }), 200);
  assert.equal(await save({ id: 'm-4', role: 'user', content: 'hi', aside: 'ping' }), 400, 'not on a typed line');
  assert.equal(await save({ id: 'm-5', role: 'assistant', content: 'hi', aside: 'prompt' }), 400, 'only the two kinds');
});

test('a scheduled turn says so, and a ping\'s says it is aside, on its done and its snapshot', async (t) => {
  const { kit } = await asideKit(t);
  const seen = [];
  const create = kit.ctx.turns.create;
  kit.ctx.turns.create = (options) => {
    const turn = create(options);
    turn.events.on('event', (e) => { if (e.type === 'done') seen.push({ done: e, snap: kit.ctx.turns.snapshot(turn) }); });
    return turn;
  };
  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'p', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(ping.id);
  await kit.drain();
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'q', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  assert.deepEqual(seen.map(({ done }) => [done.scheduled, done.aside]), [[true, 'ping'], [true, undefined]]);
  assert.deepEqual(seen.map(({ snap }) => [snap.scheduled, snap.aside]), [[true, 'ping'], [true, undefined]]);
});

test('a prompt that fills the window past the line is compacted once it lets go; under it, a ping or a command, never', async (t) => {
  const provider = measured({ contextTokens: 1_000, used: 750 });
  const { kit, compacts } = await asideKit(t, provider, true);
  const prompt = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'big', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  assert.deepEqual(compacts.map((c) => [c.id, c.options, c.claimed]), [[kit.sessionId, {}, false]],
    'with the conversation\'s own model, after the conversation is let go');

  const ping = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'ping', text: 'p', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(ping.id);
  await kit.drain();
  const cmd = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'command', text: 'x', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(cmd.id);
  await kit.drain();
  assert.equal(compacts.length, 1, 'a ping or a command never compacts');

  provider.used = 100;
  kit.scheduler.sendNow(prompt.id);
  await kit.drain();
  assert.equal(compacts.length, 1, 'under the line');
});

test('a prompt on its own model compacts with that model', async (t) => {
  const own = measured({ name: 'own', model: 'own-1', used: 10 });
  const other = measured({ name: 'other', model: 'other-1', contextTokens: 100, used: 90 });
  const holder = {};
  const kit = await schedulerAgent({ providers: [own, other], compact: (id, options) => holder.fn(id, options) });
  t.after(() => kit.close());
  const spy = compactSpy(kit);
  holder.fn = spy.fn;
  const task = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'q', provider: 'other', model: 'other-1', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  assert.deepEqual(spy.calls.map((c) => c.options), [{ provider: 'other', model: 'other-1' }]);
});

test('a failed compaction is logged and the next entry still runs', async (t) => {
  const provider = measured({ contextTokens: 100, used: 90 });
  const kit = await schedulerAgent({ providers: [provider], compact: () => Promise.reject(new Error('boom')) });
  t.after(() => kit.close());
  const a = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'one', at: kit.clock.t + 60_500 });
  const b = kit.scheduler.add({ sessionId: kit.sessionId, kind: 'prompt', text: 'two', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(a.id);
  kit.scheduler.sendNow(b.id);
  await kit.drain();
  const turns = provider.sent.filter((m) => !m.some((c) => c.startsWith('<transcript>')));
  assert.equal(turns.length, 2, 'both entries ran');
  // The second no longer fits after the first (90 of 100): compacted first,
  // under the hold its fire took (D490), which used to refuse it.
  assert.equal(provider.sent.length - turns.length, 1, 'one summary, to fit');
});

test('the share: measured over a stated window, never a guessed one', () => {
  assert.equal(AUTO_COMPACT_AT, 0.7);
  const p = { models: [{ id: 'm', contextTokens: 1_000 }] };
  assert.equal(contextShare({ input_tokens: 600, output_tokens: 100 }, p, 'm'), 0.7);
  assert.equal(contextShare({ prompt_tokens: 100, completion_tokens: 0 }, p, 'm'), 0.1);
  assert.equal(contextShare({ contextUsed: 500, contextSize: 2_000 }, p, 'm'), 0.25, 'the turn\'s own window first');
  assert.equal(contextShare({ input_tokens: 10 }, { contextTokens: 100 }, 'x'), 0.1);
  assert.equal(contextShare({ input_tokens: 10 }, { contextSize: 50 }, 'x'), 0.2);
  assert.equal(contextShare({ input_tokens: 10 }, { describe: () => ({ contextSize: 20 }) }, 'x'), 0.5);
  assert.equal(contextShare({ input_tokens: 10 }, {}, 'x'), null, 'no stated window, no share');
  assert.equal(contextShare({}, p, 'm'), null);
  assert.equal(contextShare(null, p, 'm'), null);
  assert.equal(wantsCompact({ input_tokens: 700 }, p, 'm'), true);
  assert.equal(wantsCompact({ input_tokens: 699 }, p, 'm'), false);
  assert.equal(wantsCompact({ input_tokens: 999 }, {}, 'm'), false);
});

test('the wire leaves out lines written aside', () => {
  const session = {
    messages: [
      { id: 'a', role: 'user', content: 'kept' },
      { id: 'b', role: 'user', content: 'ping', scheduled: 't-x-1', aside: 'ping' },
      { id: 'c', role: 'assistant', content: 'pong', aside: 'ping' },
      { id: 'd', role: 'user', content: '', scheduled: 't-x-1', aside: 'command', tools: [{ command: 'ls', status: 'Exit 0', output: 'f' }] },
    ],
    compactions: [],
  };
  assert.deepEqual(wireMessages(session).map((m) => m.content), ['kept']);
});

test('a compaction has nothing to summarise in lines written aside alone', async (t) => {
  const { kit } = await asideKit(t);
  kit.ctx.sessions.update(kit.sessionId, {
    messages: [
      { id: 'm-1', role: 'user', content: 'ping', scheduled: 't-mtb1x2y3-4k5m', aside: 'ping' },
      { id: 'm-2', role: 'assistant', content: 'pong', aside: 'ping' },
    ],
  });
  const done = await compactStoredSession(kit.ctx, kit.sessionId);
  assert.deepEqual([done.ok, done.error], [false, 'nothing_to_compact']);
});

test('a turn is aside only when the scheduler sends it: `aside` without `scheduled` is ignored', async (t) => {
  const { kit, provider } = await asideKit(t);
  const { runChatTurn } = await import('../src/routes/chat.js');
  const { headlessStream } = await import('../src/chat/headless-turn.js');
  await runChatTurn(kit.ctx, {
    body: { sessionId: kit.sessionId, messageId: 'm-r', question: { id: 'm-q', content: 'hi' }, messages: [{ role: 'user', content: 'hi' }], provider: 'own', model: 'own-1' },
    provider,
    stream: headlessStream(),
    headless: true,
    aside: 'ping',
  });
  await kit.drain();
  const [asked, replied] = lines(kit);
  assert.deepEqual([asked.aside, replied.aside], [undefined, undefined]);
});
