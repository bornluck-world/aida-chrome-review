import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { cutAtLine } from '../src/routes/chat.js';
import { HINT_CHARS } from '../src/chat/delegate.js';

/**
 * `POST /chat/draft-instruction`: an instruction for a conversation, written
 * from what it has done, for the Agents tab's ↻.
 *
 * A parent's model picks between attached conversations by title and the first
 * line of each one's instruction. One with no instruction of its own inherits
 * the default's first line — the same for all of them — so this writes one
 * whose first line says what that conversation is for.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

function writer({ reply = 'You find the cheapest price for a product.\nQuote the shop and the link.', name = 'writer' } = {}) {
  const asked = [];
  return {
    asked,
    name,
    type: 'stub',
    model: 'w-1',
    supportsTools: true,
    async *stream(params) {
      asked.push(params);
      yield { type: 'text', text: reply };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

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
    list: () => providers.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
}

async function draft(agent, body) {
  const res = await agent.fetch('/chat/draft-instruction', { method: 'POST', headers: auth(agent), body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

test('a conversation\'s instruction is drafted from its title and what it has done, and nothing is saved', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const w = writer();
  withProviders(agent, [w]);
  const c = agent.ctx.sessions.create({ title: 'Price Scout' });
  agent.ctx.sessions.update(c.id, {
    messages: [
      { id: 'm1', role: 'user', content: 'cheapest rtx 5090 in malaysia?' },
      { id: 'm2', role: 'assistant', content: 'Shopee has it at RM 9,899.' },
    ],
  });

  const { status, body } = await draft(agent, { sessionId: c.id });
  assert.equal(status, 200);
  assert.equal(body.instruction, 'You find the cheapest price for a product.\nQuote the shop and the link.');

  const [asked] = w.asked;
  const text = asked.messages[0].content;
  assert.match(text, /Title: Price Scout/);
  assert.match(text, /Current instruction: none of its own\./);
  assert.match(text, /User: cheapest rtx 5090 in malaysia\?/);
  assert.match(text, /Assistant: Shopee has it at RM 9,899\./);
  // The first line is the part the parent's model reads, so it is the part the
  // writer is told to get right.
  assert.match(asked.system, /only the first line/);
  assert.deepEqual(asked.tools, [], 'a writing call, with no tools to reach for');

  assert.equal(agent.ctx.sessions.get(c.id).instruction, null, 'drafted, not saved: the panel saves it');
});

test('the model the panel names writes it, and its own instruction is shown to it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const first = writer({ name: 'first' });
  const chosen = writer({ name: 'chosen' });
  withProviders(agent, [first, chosen]);
  const c = agent.ctx.sessions.create({ title: 'Coder' });
  agent.ctx.sessions.update(c.id, { instruction: 'Write small patches.', messages: [{ id: 'm1', role: 'user', content: 'fix it' }] });

  const { status, body } = await draft(agent, { sessionId: c.id, provider: 'chosen', model: 'big-9' });
  assert.equal(status, 200);
  assert.equal(first.asked.length, 0);
  assert.equal(chosen.asked[0].model, 'big-9');
  assert.match(chosen.asked[0].messages[0].content, /Current instruction:\nWrite small patches\./);
  assert.equal(body.provider, 'chosen');
  assert.equal(body.model, 'big-9');
});

test('a fence or a label around the instruction is taken off, and it is capped', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProviders(agent, [writer({ reply: '```\nInstruction: You keep notes.\n```' })]);
  const c = agent.ctx.sessions.create({ title: 'Notes' });
  assert.equal((await draft(agent, { sessionId: c.id })).body.instruction, 'You keep notes.');

  withProviders(agent, [writer({ reply: `You ${'x'.repeat(5_000)}` })]);
  assert.equal((await draft(agent, { sessionId: c.id })).body.instruction.length, 2_000);
});

test('a long conversation is read by its start and its end', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const w = writer();
  withProviders(agent, [w]);
  const c = agent.ctx.sessions.create({ title: 'Long' });
  const messages = Array.from({ length: 60 }, (_, i) => ({
    id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `${i === 0 ? 'OPENED FOR THIS' : i === 59 ? 'BECAME THIS' : 'middle'} ${'y'.repeat(500)}`,
  }));
  agent.ctx.sessions.update(c.id, { messages });

  await draft(agent, { sessionId: c.id });
  const text = w.asked[0].messages[0].content;
  assert.match(text, /OPENED FOR THIS/, 'what it was opened for');
  assert.match(text, /BECAME THIS/, 'and what it has become');
  assert.match(text, /characters left out/);
  assert.ok(text.length < 13_500, `${text.length} characters sent`);
});

test('nothing to go on, no such conversation, and no id are each refused by name', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const w = writer();
  withProviders(agent, [w]);

  const empty = agent.ctx.sessions.create({});
  const nothing = await draft(agent, { sessionId: empty.id });
  assert.equal(nothing.status, 409);
  assert.equal(nothing.body.error, 'nothing_to_describe');

  // A title alone is something: a person who named it "Price Scout" said
  // what it is for.
  const titled = agent.ctx.sessions.create({ title: 'Price Scout' });
  assert.equal((await draft(agent, { sessionId: titled.id })).status, 200);

  assert.equal((await draft(agent, { sessionId: 's-nope' })).status, 404);
  assert.equal((await draft(agent, {})).status, 400);
  assert.equal(w.asked.length, 1, 'only the titled one reached a model');
});

test('a long draft is cut at its last whole line, never mid-word', async (t) => {
  // It was a plain `.slice(0, 2000)`, so a long draft was saved ending halfway
  // through a sentence with nothing to say it had been cut.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const lines = Array.from({ length: 40 }, (_, i) => `You do step ${i + 1} of the job carefully and report it.`);
  withProviders(agent, [writer({ reply: lines.join('\n') })]);
  const c = agent.ctx.sessions.create({ title: 'Long' });

  const { body } = await draft(agent, { sessionId: c.id });
  assert.ok(body.instruction.length <= 2_000);
  const kept = body.instruction.split('\n');
  assert.ok(kept.length < lines.length, 'it was cut');
  assert.deepEqual(kept, lines.slice(0, kept.length), 'and every line kept is whole');
});

test('the cut prefers a line, then a word, and cuts hard only when there is neither', () => {
  assert.equal(cutAtLine('first line\nsecond line\nthird', 20), 'first line');
  assert.equal(cutAtLine('one two three four', 12), 'one two');
  assert.equal(cutAtLine('abcdefghij', 4), 'abcd');
  assert.equal(cutAtLine('a x'.padEnd(30, 'y'), 10), 'a xyyyyyyy', 'a space near the start is not worth losing the line for');
  assert.equal(cutAtLine('fits', 10), 'fits');
});

test('the writer is asked for a first line that fits where the parent reads it', async (t) => {
  // The parent's model sees the first line cut at HINT_CHARS with an ellipsis,
  // so the request names the same number rather than a copy of it.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const w = writer();
  withProviders(agent, [w]);
  const c = agent.ctx.sessions.create({ title: 'Price Scout' });
  await draft(agent, { sessionId: c.id });
  assert.equal(HINT_CHARS, 160);
  assert.match(w.asked[0].system, new RegExp(`one sentence of at most ${HINT_CHARS} characters`));
  assert.match(w.asked[0].system, /anything longer is cut off where they read it/);
});
