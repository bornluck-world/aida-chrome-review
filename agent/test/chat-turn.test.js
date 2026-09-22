import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, fakeShells } from './helpers.js';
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

test('a detached turn can be picked up again, snapshot first', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider({ chunks: 30, everyMs: 20 }));

  // Start one and walk away.
  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  await reader.read();
  await new Promise((r) => setTimeout(r, 120));
  controller.abort();

  const { turns } = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  const id = turns[0].id;

  // Come back to it. The first frame carries what was said while we were gone,
  // rather than a replay of every event that produced it.
  const attach = await agent.fetch(`/chat/turns/${id}/stream`, {
    headers: { ...auth(agent), accept: 'text/event-stream' },
  });
  const dec = new TextDecoder();
  const r2 = attach.body.getReader();
  let buf = '';
  let first = null;
  while (!first) {
    const { done, value } = await r2.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const m = buf.match(/data: (\{.*?\})\n\n/);
    if (m) first = JSON.parse(m[1]);
  }
  await r2.cancel().catch(() => {});

  assert.equal(first.type, 'snapshot');
  assert.equal(first.turn.id, id);
  assert.equal(first.turn.state, 'running');
  assert.ok(first.turn.text.length > 0, 'the snapshot carries what was said while nobody read it');
});

test('attaching to a turn that has ended still gets its content', async (t) => {
  // Reopening a conversation whose turn finished while the panel was gone is
  // the ordinary case, not an error — the snapshot is sent, then it closes.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider({ chunks: 3, everyMs: 1 }));

  await (await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
  })).text();

  const { turns } = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  const body = await (await agent.fetch(`/chat/turns/${turns[0].id}/stream`, {
    headers: { ...auth(agent), accept: 'text/event-stream' },
  })).text();

  const frame = JSON.parse(body.match(/data: (\{.*?\})\n\n/)[1]);
  assert.equal(frame.type, 'snapshot');
  assert.equal(frame.turn.state, 'done');
  assert.equal(frame.turn.text, '0 1 2 ');
});

test('attaching to a turn that is gone is a 404', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const res = await agent.fetch('/chat/turns/n-gone/stream', {
    headers: { ...auth(agent), accept: 'text/event-stream' },
  });
  assert.equal(res.status, 404);
});

/** A provider that asks for one command and then waits to be told the result. */
function askingProvider() {
  let round = 0;
  return {
    name: 'asker',
    type: 'stub',
    model: 'asker-1',
    supportsTools: true,
    async *stream({ signal }) {
      round += 1;
      await new Promise((r) => setTimeout(r, 10));
      if (signal?.aborted) return;
      if (round > 1) {
        yield { type: 'text', text: 'done' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      yield { type: 'tool_use', id: 'call-1', name: 'run_shell', input: { command: 'echo hi' } };
      yield { type: 'done', stopReason: 'tool_use' };
    },
    async test() { return { ok: true }; },
  };
}

test('a command awaiting approval parks the turn when its reader leaves', async (t) => {
  /*
   * The one carve-out from "a detached turn keeps running". A turn may work
   * unattended for as long as it likes; it may never run a command that needed
   * a human while nobody is there to be that human.
   *
   * Parking rather than denying, because denying reaches the model as "the user
   * declined" about a command no user ever saw — and it then rewrites a command
   * that was never refused.
   */
  const agent = await startTestAgent({ shells: fakeShells() });
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'approve';
  agent.ctx.config.hostedShellMode = 'approve';
  withProvider(agent, askingProvider());

  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  // Read until the approval is asked for.
  const dec = new TextDecoder();
  let buf = '';
  while (!buf.includes('approval_required')) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
  }
  assert.match(buf, /approval_required/, 'the command was proposed');

  controller.abort(); // the reader leaves
  await new Promise((r) => setTimeout(r, 120));

  const { turns } = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  assert.equal(turns[0].state, 'paused', 'the turn parked rather than running on');

  // Nothing is armed: `jobs.create` decides and `jobs.start` spawns, so a job
  // awaiting approval has never been started.
  const pending = [...agent.ctx.jobs.list()].find((j) => j.state === 'awaiting_approval');
  assert.ok(pending, 'the command is still waiting, not denied');
  assert.equal(agent.ctx.jobs.get(pending.id).approvalPaused, true, 'and its deadline is frozen');
});

test('coming back to a parked turn asks again', async (t) => {
  const agent = await startTestAgent({ shells: fakeShells() });
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'approve';
  agent.ctx.config.hostedShellMode = 'approve';
  withProvider(agent, askingProvider());

  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (!buf.includes('approval_required')) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
  }
  controller.abort();
  await new Promise((r) => setTimeout(r, 120));

  const { turns } = await (await agent.fetch('/chat/turns', { headers: auth(agent) })).json();
  const id = turns[0].id;

  // Attach again. The question is put a second time, because the person coming
  // back is not the one who left.
  const attach = await agent.fetch(`/chat/turns/${id}/stream`, {
    headers: { ...auth(agent), accept: 'text/event-stream' },
  });
  const r2 = attach.body.getReader();
  let back = '';
  const deadline = Date.now() + 3000;
  while (!back.includes('approval_required') && Date.now() < deadline) {
    const { done, value } = await r2.read();
    if (done) break;
    back += dec.decode(value, { stream: true });
  }
  assert.match(back, /approval_required/, 'the command is proposed again on return');
  // Read while still attached, and *then* let go. Cancelling first is a
  // detach, and a detached turn parks itself again - so this asserted "no
  // longer parked" against a turn it had just parked, and lost the race about
  // half the time. Measured at 3 failures in 5 runs before, 0 in 8 after.
  const now = await (await agent.fetch(`/chat/turns/${id}`, { headers: auth(agent) })).json();
  await r2.cancel().catch(() => {});
  assert.equal(now.state, 'running', 'and the turn is no longer parked');
});

/* ---------- the model a turn answers on ---------- */

/**
 * A provider whose model is live, the way every real one is.
 *
 * `provider.model` is a getter over a mutable choice and `stream` resolves
 * `reqModel || currentModel()` — that is antigravity, claude and codex alike.
 * The stub reproduces it so the route is tested against the shape it actually
 * talks to rather than a frozen string.
 */
function switchableProvider({ afterFirstRound = null } = {}) {
  let active = 'model-a';
  const asked = [];
  let round = 0;
  return {
    provider: {
      name: 'switchable',
      type: 'stub',
      get model() { return active; },
      supportsTools: true,
      setModel(next) { active = next; return { name: 'switchable', model: next, changed: true }; },
      async *stream({ signal, model: reqModel }) {
        round += 1;
        asked.push(reqModel || active);
        await new Promise((r) => setTimeout(r, 10));
        if (signal?.aborted) return;
        if (round > 1) {
          yield { type: 'text', text: 'done' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        yield { type: 'tool_use', id: 'call-1', name: 'run_shell', input: { command: 'echo hi' } };
        yield { type: 'done', stopReason: 'tool_use' };
        // Exactly between the rounds, which is the window the picker fires in.
        // Driving it from a marker in the event stream made the switch race the
        // second round and quietly never happen — an assertion that passed
        // because nothing had moved.
        afterFirstRound?.((next) => { active = next; });
      },
      async test() { return { ok: true }; },
    },
    asked,
    switchTo(next) { active = next; },
  };
}

/** Run a turn to completion and hand back every event it produced. */
async function runTurn(agent, body) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { ...auth(agent), 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }], ...body }),
  });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
  }
  return buf;
}

test('a turn holds its model across every round, even when the picker moves', async (t) => {
  const agent = await startTestAgent({ shells: fakeShells() });
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'auto';
  agent.ctx.config.hostedShellMode = 'auto';
  let moved = false;
  const p = switchableProvider({
    afterFirstRound: (setActive) => { setActive('model-b'); moved = true; },
  });
  withProvider(agent, p.provider);

  await runTurn(agent, {});

  assert.equal(moved, true, 'the picker really did move between the rounds');
  assert.equal(p.asked.length, 2, 'the run took two rounds');
  // Before the fix these were `model-a` then `model-b` — measured, not
  // theorised. The second round replays the first model's own output, which on
  // Gemini carries a `thoughtSignature` the second model did not write.
  assert.deepEqual(p.asked, ['model-a', 'model-a'], 'both rounds went to the model the turn started on');
  // And the picker did move: the turn held its own, it did not merely fail to
  // switch because nothing changed.
  assert.equal(p.provider.model, 'model-b');
});

test('the conversation names the model, and two of them can differ at once', async (t) => {
  const agent = await startTestAgent({ shells: fakeShells() });
  t.after(() => agent.close());
  const p = switchableProvider();
  withProvider(agent, p.provider);

  // A session binds its own model, so what the body names is what answers —
  // not whatever the shared provider was last pointed at.
  await runTurn(agent, { model: 'bound-to-this-session', messages: [{ role: 'user', content: 'go' }] });
  assert.equal(p.asked.at(-1), 'bound-to-this-session');
  assert.equal(p.provider.model, 'model-a', 'and naming it did not repoint the shared provider');

  // A caller that names nothing — the gateway, a `curl` — still gets the
  // provider's own current choice, exactly as before.
  const p2 = switchableProvider();
  withProvider(agent, p2.provider);
  await runTurn(agent, {});
  assert.equal(p2.asked[0], 'model-a');
});

test('the start event names the model the turn is bound to, and the rung', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider());

  // `provider.model` is the shared, mutable selection. The start event sent it
  // until 2026-09-10, and the panel writes what the start event says into the
  // transcript — so a conversation bound to a second model was captioned with
  // the first, and switching the picker in *another* conversation renamed this
  // one's reply ([D189](../../SUMMARIZE.md#d189)).
  const { reader, start } = await beginTurn(agent, {
    messages: [{ role: 'user', content: 'go' }],
    model: 'bound-model',
    effort: 'high',
  });
  t.after(() => reader.cancel().catch(() => {}));

  assert.equal(start.provider, 'slow');
  assert.equal(start.model, 'bound-model', 'the turn names its own model, not the provider it ran through');
  assert.notEqual(start.model, 'slow-1', 'and the provider really did have a different one selected');
  assert.equal(start.effort, 'high', 'and the rung it reasons at, which the model id does not say');

  // The same three on the record, so a panel that reattaches labels the reply
  // the same way the panel that started it did.
  const one = await (await agent.fetch(`/chat/turns/${start.turnId}`, { headers: auth(agent) })).json();
  assert.equal(one.model, 'bound-model');
  assert.equal(one.effort, 'high');
});

test('a model with no rungs records no rung, rather than recording "none"', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider());

  // `none` is what the panel's effort control reports for a model with nothing
  // to set — an absent setting, not a level. Written down it would put a
  // reasoning budget against a model that has none, and the transcript would
  // then claim a fact about every local model it ever ran.
  const { reader, start } = await beginTurn(agent, {
    messages: [{ role: 'user', content: 'go' }],
    effort: 'none',
  });
  t.after(() => reader.cancel().catch(() => {}));

  assert.equal(start.effort, null);
  const one = await (await agent.fetch(`/chat/turns/${start.turnId}`, { headers: auth(agent) })).json();
  assert.equal(one.effort, null);
});

test('a turn that belongs to a conversation tells its room it has begun', async (t) => {
  // Send is the signal: the question is saved first, and the turn starting is
  // what lets another device pick the reply up while it is being written.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, slowProvider());
  const session = agent.ctx.sessions.create({ title: 'shared' });
  const told = [];
  const real = agent.ctx.live.announceTurn;
  agent.ctx.live.announceTurn = (id, turnId) => {
    told.push({ id, turnId });
    return real.call(agent.ctx.live, id, turnId);
  };

  const { reader, start } = await beginTurn(agent, {
    messages: [{ role: 'user', content: 'go' }],
    sessionId: session.id,
  });
  t.after(() => reader.cancel().catch(() => {}));
  assert.deepEqual(told, [{ id: session.id, turnId: start.turnId }]);

  // A turn with no conversation — the gateway, a curl — has no room to tell.
  const second = await beginTurn(agent);
  t.after(() => second.reader.cancel().catch(() => {}));
  assert.equal(told.length, 1);
});
