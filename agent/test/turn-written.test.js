import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * The agent writes the turn down; nobody has to be watching (D234).
 *
 * The turn has survived its reader since [D173](../../SUMMARIZE.md#d173), but
 * what it *said* lived in memory and was written to the conversation by
 * whichever panel was attached. These drive the real routes with **no reader
 * at all** — the response is read once for the turn id and then dropped — and
 * ask the conversation file what is in it.
 */

function stubProvider({ chunks = ['one ', 'two ', 'three'], everyMs = 10 } = {}) {
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    supportsTools: false,
    async *stream({ signal }) {
      for (const text of chunks) {
        if (signal?.aborted) return;
        yield { type: 'text', text };
        await new Promise((r) => setTimeout(r, everyMs));
      }
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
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

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

/** Ask, and walk away: the reader is cancelled the moment the turn has a name. */
async function askAndLeave(agent, body) {
  const res = await agent.fetch('/chat', { method: 'POST', headers: auth(agent), body: JSON.stringify(body) });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const match = buffer.match(/data: (\{"type":"start".*?\})\n/);
    if (match) {
      // The whole point: this is the only reader, and it leaves now.
      await reader.cancel().catch(() => {});
      return JSON.parse(match[1]).turnId;
    }
  }
  throw new Error('no start event');
}

const read = async (agent, id) => (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();

async function settled(agent, turnId) {
  for (let i = 0; i < 100; i += 1) {
    const turn = await (await agent.fetch(`/chat/turns/${turnId}`, { headers: auth(agent) })).json();
    if (turn.state !== 'running' && turn.state !== 'paused') return turn;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the turn never ended');
}

test('a question and its reply are written by the agent, with nobody watching', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider());
  const session = agent.ctx.sessions.create({});

  const turnId = await askAndLeave(agent, {
    sessionId: session.id,
    messageId: 'm-reply',
    question: { id: 'm-ask', content: 'say something', at: Date.now() },
    messages: [{ role: 'user', content: 'say something' }],
  });
  await settled(agent, turnId);

  const saved = await read(agent, session.id);
  assert.deepEqual(saved.messages.map((m) => [m.id, m.role]), [['m-ask', 'user'], ['m-reply', 'assistant']]);
  assert.equal(saved.messages[0].content, 'say something');
  // Every chunk, in order — a reply assembled by the agent rather than by
  // whoever happened to be reading the stream.
  assert.equal(saved.messages[1].content, 'one two three');
  // What answered it, and how long it took, which is the last write's job.
  assert.equal(saved.messages[1].provider, 'stub');
  assert.equal(saved.messages[1].model, 'stub-1');
  assert.ok(Number.isFinite(saved.messages[1].took), 'the duration is on the record');
  // The role is the agent's to set: a caller naming it could write a line as
  // the assistant.
  assert.equal(saved.messages[0].role, 'user');
});

test('the reply is on disk while it is still being written, not only at the end', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  /*
   * Held halfway by a gate rather than by a clock (D322). This was a 2.5 s
   * reply polled every 100 ms, betting that it would still be running when
   * the partial copy was found; on a loaded machine it had sometimes already
   * finished, and the test failed on a race it set up itself.
   */
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  withProvider(agent, {
    ...stubProvider(),
    async *stream({ signal }) {
      yield { type: 'text', text: 'a ' };
      yield { type: 'text', text: 'b ' };
      await gate;
      if (signal?.aborted) return;
      for (const text of ['c ', 'd ', 'e ']) yield { type: 'text', text };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  });
  t.after(() => open());
  const session = agent.ctx.sessions.create({});

  const turnId = await askAndLeave(agent, {
    sessionId: session.id,
    messageId: 'm-live',
    question: { id: 'm-q', content: 'slowly', at: Date.now() },
    messages: [{ role: 'user', content: 'slowly' }],
  });

  // The question is there at once: it is the news, and it is written before a
  // word of the answer.
  const early = await read(agent, session.id);
  assert.equal(early.messages[0]?.id, 'm-q');

  // The once-a-second write, while the reply is held: up to ten seconds of
  // waiting for it, which is generous rather than a bet.
  let partial = null;
  for (let i = 0; i < 100 && !partial; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const now = await read(agent, session.id);
    partial = now.messages.find((m) => m.id === 'm-live')?.content || null;
  }
  assert.equal(partial, 'a b ', 'part of the reply reached the file while the turn was still running');
  const turn = await (await agent.fetch(`/chat/turns/${turnId}`, { headers: auth(agent) })).json();
  assert.ok(['running', 'paused'].includes(turn.state), 'and the turn had not finished');

  open();
  await settled(agent, turnId);
  const whole = await read(agent, session.id);
  assert.equal(whole.messages.find((m) => m.id === 'm-live').content, 'a b c d e ');
});

test('a turn says it has ended only once its last record is written (D322)', async (t) => {
  /*
   * The flake in the two tests above, made certain. A reply long enough for
   * the once-a-second write to start, a disk slow enough that it is still
   * being saved when the reply ends — and a reader that comes back the moment
   * the turn says it is over. `finish` came before the last write, which
   * waited behind the one in flight, so that reader got the record from a
   * second ago: half the reply, and no duration.
   */
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider({ chunks: ['one ', 'two ', 'three'], everyMs: 600 }));
  const flush = agent.ctx.sessions.flush.bind(agent.ctx.sessions);
  // The first periodic write starts at about 1 s and is still saving at 2.5 s;
  // the reply ends at about 1.8 s.
  agent.ctx.sessions.flush = async (id) => {
    await new Promise((r) => setTimeout(r, 1_500));
    return flush(id);
  };
  const session = agent.ctx.sessions.create({});
  const turnId = await askAndLeave(agent, {
    sessionId: session.id,
    messageId: 'm-slow',
    question: { id: 'm-q', content: 'go', at: Date.now() },
    messages: [{ role: 'user', content: 'go' }],
  });
  const turn = agent.ctx.turns.get(turnId);
  const ended = await new Promise((resolve) => turn.events.once('end', resolve));
  assert.equal(ended.state, 'done');
  // Read in the same tick as the end: nothing else has had a chance to write.
  const reply = agent.ctx.sessions.get(session.id).messages.find((m) => m.id === 'm-slow');
  assert.equal(reply?.content, 'one two three', 'the whole reply, not the last periodic copy');
  assert.ok(Number.isFinite(reply.took), 'and how long it took');
});

test('a turn cut halfway keeps what it had said', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider({ chunks: ['kept ', 'also ', 'never'], everyMs: 400 }));
  const session = agent.ctx.sessions.create({});

  const turnId = await askAndLeave(agent, {
    sessionId: session.id,
    messageId: 'm-cut',
    question: { id: 'm-q2', content: 'go', at: Date.now() },
    messages: [{ role: 'user', content: 'go' }],
  });
  await new Promise((r) => setTimeout(r, 900));
  await agent.fetch(`/chat/turns/${turnId}/stop`, { method: 'POST', headers: auth(agent) });
  await settled(agent, turnId);

  // The stop route answers as soon as the turn is marked, which is before the
  // loop has unwound — and the last write is the loop's, in its `finally`.
  let reply = null;
  for (let i = 0; i < 100 && !reply?.ending; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
    reply = (await read(agent, session.id)).messages.find((m) => m.id === 'm-cut') ?? null;
  }
  assert.ok(reply, 'the cut turn was written down at all');
  assert.ok(reply.content.startsWith('kept '), `what it said is kept: ${JSON.stringify(reply.content)}`);
  // How it ended, because that changes what the duration means.
  assert.equal(reply.ending, 'stopped');
});

test('a turn with no conversation behind it writes nothing, and still runs', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider());
  const before = agent.ctx.sessions.list().length;

  // A `curl`, or the gateway: no sessionId, no messageId, no question.
  const turnId = await askAndLeave(agent, { messages: [{ role: 'user', content: 'hello' }] });
  const turn = await settled(agent, turnId);

  assert.equal(turn.state, 'done');
  assert.equal(turn.text, 'one two three', 'the turn still has what it said');
  assert.equal(agent.ctx.sessions.list().length, before, 'and nothing was invented to hold it');
});

test('a question is refused unless it is a message the agent can write', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider());
  const session = agent.ctx.sessions.create({});

  for (const question of [
    'just a string',
    { content: 'no id' },
    { id: 'm-1' },
    { id: 'm-1', content: 'ok', at: 'yesterday' },
    { id: 'm-1', content: { not: 'content' } },
  ]) {
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({
        sessionId: session.id, messageId: 'm-r', question, messages: [{ role: 'user', content: 'x' }],
      }),
    });
    assert.equal(res.status, 400, `${JSON.stringify(question)} refused`);
    await res.text();
  }
});

/* ---------- the panel's half, checked against its own source ---------- */

test('the question survives the trip: every leg forwards it', () => {
  // It was dropped on the first run of this change. `chat()` names the fields
  // it forwards one by one — deliberately, so a field cannot arrive by
  // accident — which means a new one has to be added to the list in two
  // places, and the symptom of forgetting is a reply on disk with no question
  // above it and nothing anywhere saying why.
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const chat = client.slice(client.indexOf('export async function* chat({'));
  const body = chat.slice(0, chat.indexOf('\n}\n'));
  assert.match(body, /export async function\* chat\(\{[^}]*\bquestion\b/, 'taken from the caller');
  assert.match(body, /\{ type: 'start', messages,[^}]*\bquestion\b[^}]*\}/, 'and sent on the socket');
  assert.match(body, /JSON\.stringify\(\{ messages,[^}]*\bquestion\b[^}]*\}\)/, 'and over HTTP');

  // The worker passes the panel's payload through whole, which is what makes
  // the two lists above the only places it can be lost.
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /agent\.chat\(\{ \.\.\.msg\.payload, signal \}\)/);
});
