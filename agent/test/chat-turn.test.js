import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * A chat turn as a thing the agent owns.
 *
 * These drive the real app — `startTestAgent` builds the actual context and
 * mounts the real routes — against a provider stub that yields on a clock the
 * test controls. Nothing here asserts on source text: the point of the stage
 * this covers is that a *relocation* changed no behaviour, and only running it
 * can show that.
 */

/** A provider that yields slowly, so a turn is still going when we act on it. */
function slowProvider({ chunks = 40, everyMs = 15, onAbort } = {}) {
  return {
    name: 'slow',
    type: 'stub',
    model: 'slow-1',
    supportsTools: false,
    async *stream({ signal }) {
      for (let i = 0; i < chunks; i += 1) {
        if (signal?.aborted) { onAbort?.(); return; }
        yield { type: 'text', text: `${i} ` };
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

const auth = (agent) => ({ authorization: `Bearer ${agent.token}` });

/** Start a turn and return once its `start` event has arrived, without draining. */
async function beginTurn(agent, body = { messages: [{ role: 'user', content: 'go' }] }) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const match = buffer.match(/data: (\{"type":"start".*?\})\n/);
    if (match) return { res, reader, start: JSON.parse(match[1]) };
  }
  throw new Error('no start event');
}

test('a turn is registered, and names itself in the start event', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider());

  const { reader, start } = await beginTurn(agent);
  t.after(() => reader.cancel().catch(() => {}));

  // The client needs the name to stop it by route, and later to find it again.
  assert.match(start.turnId, /^n-/, 'the start event carries the turn id');

  const listed = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  assert.ok(listed.turns.some((x) => x.id === start.turnId), 'the turn is in the registry while it runs');

  const one = await (await agent.fetch(`/chat/turns/${start.turnId}`, { headers: auth(agent) })).json();
  assert.equal(one.state, 'running');
  assert.equal(one.provider, 'slow');
  assert.equal(one.model, 'slow-1');
});

test('stopping by route ends the turn and the provider stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  let aborted = false;
  withProvider(agent, slowProvider({ onAbort: () => { aborted = true; } }));

  const { reader, start } = await beginTurn(agent);
  t.after(() => reader.cancel().catch(() => {}));

  const stopped = await (await agent.fetch(`/chat/turns/${start.turnId}/stop`, {
    method: 'POST', headers: auth(agent),
  })).json();

  assert.equal(stopped.state, 'stopped');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(aborted, true, 'the provider was told to stop, not merely ignored');

  const after = await (await agent.fetch(`/chat/turns/${start.turnId}`, { headers: auth(agent) })).json();
  assert.equal(after.state, 'stopped');
  assert.ok(after.finishedAt, 'a terminal turn is stamped, which is what the sweep collects on');
});

test('stopping a turn that does not exist is a 404, not a silent success', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const res = await agent.fetch('/chat/turns/n-nope/stop', { method: 'POST', headers: auth(agent) });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'unknown_turn');
});

test('a turn keeps what it said, not only how much of it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider({ chunks: 4, everyMs: 1 }));

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
  });
  await res.text(); // drain to completion

  const { turns } = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  const done = turns.at(-1);

  assert.equal(done.state, 'done');
  // The old handler kept `textChars` — a count — so a turn that outlived its
  // client could not say what it had said. This is that gap closed.
  assert.equal(done.text, '0 1 2 3 ');
  assert.equal(done.stopReason, 'end_turn');
});

test('the turn registry is not the shell registry', async (t) => {
  // Two ids in one audit line that cannot be told apart is the failure this
  // avoids; `ctx.jobs` stays the shell registry and `ctx.turns` is its own.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  assert.ok(agent.ctx.turns, 'ctx.turns exists');
  assert.ok(agent.ctx.jobs, 'ctx.jobs still exists');
  assert.notEqual(agent.ctx.turns, agent.ctx.jobs);
});
