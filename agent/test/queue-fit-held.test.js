import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { fitForModel } from '../src/routes/chat.js';

/**
 * A compaction to fit that is stopped or fails partway no longer sends the
 * queued message anyway (D591): it goes back to the front of the queue, held,
 * the card says why, and it goes once the conversation fits — after a Compact
 * that finishes, or on a model with a bigger window. Measured with the
 * smallest window a model has now, 128,000 tokens.
 */

const WINDOW = 128_000;
const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 8_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition never held');
    await wait(5);
  }
}
const isSummary = (system) => String(system ?? '').startsWith('Summarise the conversation');
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''));

/**
 * A model of 128,000 tokens and one of 1,000,000. `holdAt(n)` holds the n-th
 * summary request until it is stopped; `failAt(n)` has it answer an error.
 */
function model() {
  const seen = { summaries: 0, turns: [] };
  let holdAt = 0;
  let failAt = 0;
  const provider = {
    seen,
    name: 'own',
    type: 'stub',
    model: 'own-1',
    models: [{ id: 'own-1', contextTokens: WINDOW }, { id: 'own-big', contextTokens: 1_000_000 }],
    supportsTools: true,
    holdAt: (n) => { holdAt = n; },
    failAt: (n) => { failAt = n; },
    async *stream({ messages, system, signal }) {
      if (isSummary(system)) {
        seen.summaries += 1;
        const n = seen.summaries;
        if (n === holdAt) {
          provider.waiting = true;
          await new Promise((r) => { if (signal?.aborted) r(); else signal?.addEventListener('abort', r); });
          provider.waiting = false;
        }
        if (n === failAt) {
          yield { type: 'error', code: 'rate_limited', message: 'try again in 30s' };
          yield { type: 'done', stopReason: 'error' };
          return;
        }
        yield { type: 'text', text: `summary ${n}` };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      seen.turns.push(messages.map(textOf));
      yield { type: 'text', text: 'answered' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  return provider;
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

/** Some 300,000 tokens: well past 70% of 128,000, and compacted in several parts. */
function conversation(agent) {
  const s = agent.ctx.sessions.create({ title: 'Trip notes' });
  const messages = [];
  for (let i = 0; i < 30; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i} ${'q'.repeat(20_000)}` });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: `answer ${i} ${'a'.repeat(20_000)}` });
  }
  agent.ctx.sessions.update(s.id, { provider: 'own', model: 'own-1', messages });
  return s;
}

const queue = (agent, id, text) => agent.fetch(`/sessions/${id}/queue`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ text }) });
const stop = (agent, id) => agent.fetch('/chat/compact/stop', { method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: id }) });
const view = (agent, id) => agent.ctx.agentQueue.view(id);

/** Queued, its compaction to fit stopped on its second part: held. */
async function heldAfterStop(agent, own, s) {
  own.holdAt(2);
  assert.equal((await queue(agent, s.id, 'what did we decide about the hotel?')).status, 201);
  await waitFor(() => own.waiting);
  // While it is fitted, the card's row and the line under the box know why (D591).
  assert.deepEqual(view(agent, s.id).sending?.fitting, { model: 'own-1', window: WINDOW });
  assert.equal((await (await stop(agent, s.id)).json()).stopped, true);
  await waitFor(() => view(agent, s.id).line[0]?.held && !view(agent, s.id).sending);
}

test('stopped partway, the queued message is held, not sent, and the card says why (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = conversation(agent);
  await heldAfterStop(agent, own, s);

  const v = view(agent, s.id);
  assert.equal(own.seen.turns.length, 0, 'nothing went to the model');
  assert.equal(v.line.length, 1);
  assert.equal(v.line[0].text, 'what did we decide about the hotel?');
  assert.deepEqual(v.line[0].held, { model: 'own-1', window: WINDOW });
  assert.match(v.blocked, /^Not sent: compacting to fit own-1's 128,000-token window was stopped \(1 of \d+ parts kept\)\. Press Compact to carry on, or choose a model with a bigger window, and it goes\.$/);
  assert.equal(v.fitted.outcome, 'stopped');
  assert.equal(v.fitted.parts, 1);
  // The part done was kept (D468).
  const stored = agent.ctx.sessions.get(s.id);
  assert.equal(stored.compactions.length, 1);
  assert.equal(stored.compactions[0].parts, 1);

  // Not compacted again from the queue, and not sent, however often it pumps.
  const asked = own.seen.summaries;
  await wait(2_500);
  assert.equal(own.seen.summaries, asked, 'no compaction started on its own');
  assert.equal(own.seen.turns.length, 0);
  assert.equal(view(agent, s.id).line.length, 1);
});

test('held, then a Compact that finishes sends it on the summary (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = conversation(agent);
  await heldAfterStop(agent, own, s);

  const compacted = await agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify({ id: 'c-1' }) });
  assert.equal(compacted.status, 200, await compacted.clone().text());
  await waitFor(() => own.seen.turns.length === 1);
  const sent = own.seen.turns[0];
  assert.ok(!sent.some((line) => line.includes('question 0')), 'sent on the summary, not the whole conversation');
  assert.match(sent.at(-1), /what did we decide about the hotel\?/);
  await waitFor(() => !view(agent, s.id).sending && view(agent, s.id).line.length === 0);
  assert.equal(view(agent, s.id).blocked, null);
});

test('held, then a model with a bigger window sends it at once, with no compaction (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = conversation(agent);
  await heldAfterStop(agent, own, s);
  const asked = own.seen.summaries;

  // Chosen as the panel chooses it: the save wakes the queue, no pump needed.
  const chosen = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ model: 'own-big' }) });
  assert.equal(chosen.status, 200, await chosen.clone().text());
  await waitFor(() => own.seen.turns.length === 1);
  assert.equal(own.seen.summaries, asked, 'nothing compacted for it');
  assert.match(own.seen.turns[0].at(-1), /what did we decide about the hotel\?/);
});

test('held, the model switched to another it still does not fit: still held, and the card names that model (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  own.models.push({ id: 'own-mid', contextTokens: 200_000 });
  withProvider(agent, own);
  const s = conversation(agent);
  await heldAfterStop(agent, own, s);
  const asked = own.seen.summaries;

  agent.ctx.sessions.update(s.id, { model: 'own-mid' });
  agent.ctx.agentQueue.wake();
  await waitFor(() => /own-mid/.test(view(agent, s.id).blocked ?? ''));
  assert.match(view(agent, s.id).blocked, /^Not sent: the conversation is still too big for own-mid's 200,000-token window \(the last compaction kept 1 of \d+ parts\)\. Press Compact/);
  assert.deepEqual(view(agent, s.id).line[0].held, { model: 'own-mid', window: 200_000 });
  assert.equal(own.seen.summaries, asked);
  assert.equal(own.seen.turns.length, 0);
});

test('a compaction to fit that fails partway holds it too, with the model\'s reason (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  own.failAt(2);
  withProvider(agent, own);
  const s = conversation(agent);
  assert.equal((await queue(agent, s.id, 'and now?')).status, 201);
  await waitFor(() => view(agent, s.id).line[0]?.held && !view(agent, s.id).sending);
  const v = view(agent, s.id);
  assert.equal(own.seen.turns.length, 0);
  assert.match(v.blocked, /^Not sent: compacting to fit own-1's 128,000-token window could not finish — Part 2 of \d+: own-1: try again in 30s \(1 of \d+ parts kept\)\. Press Compact/);
  assert.equal(v.fitted.outcome, 'failed');
});

test('one that finishes is sent as before, and the last fit says so for the note (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = conversation(agent);
  assert.equal((await queue(agent, s.id, 'and now?')).status, 201);
  await waitFor(() => own.seen.turns.length === 1);
  await waitFor(() => !view(agent, s.id).sending);
  const { fitted } = view(agent, s.id);
  assert.equal(fitted.outcome, 'done');
  assert.equal(fitted.model, 'own-1');
  assert.equal(fitted.window, WINDOW);
  assert.ok(fitted.parts > 1, 'in parts');
  assert.equal(fitted.covers, 60);
  assert.equal(view(agent, s.id).line.length, 0);
});

test('fitForModel with report: a conversation that fits is answered as fitting, nothing compacted (D591)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const own = model();
  withProvider(agent, own);
  const s = agent.ctx.sessions.create({ title: 'Short' });
  agent.ctx.sessions.update(s.id, { provider: 'own', model: 'own-1', messages: [{ id: 'm-1', role: 'user', content: 'hi' }] });
  const session = agent.ctx.sessions.get(s.id);
  const got = await fitForModel(agent.ctx, session, own, 'own-1', { report: true });
  assert.equal(got.fits, true);
  assert.equal(got.compacted, false);
  assert.equal(got.session, session);
  assert.equal(own.seen.summaries, 0);
  // Without `report`, the conversation alone, as every other caller has it.
  assert.equal(await fitForModel(agent.ctx, session, own, 'own-1'), session);
});
