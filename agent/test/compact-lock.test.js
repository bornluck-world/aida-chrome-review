import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { createCompactions, COMPACT_LOCK_MS } from '../src/chat/compactions.js';

/**
 * A conversation being compacted is locked, on every device (D236).
 *
 * A compaction replaces the live transcript with a summary of itself. A turn
 * started against the old one answers lines that are about to stop existing,
 * and the two saves then race over which version survives. One device could
 * never do it — the button that starts a compaction is the one that would
 * have to be free to send — but a second device could, and nothing said so.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/** A summariser that does not answer until the test lets it. */
function heldProvider() {
  let release;
  const held = new Promise((r) => { release = r; });
  return {
    release,
    provider: {
      name: 'held',
      type: 'stub',
      model: 'held-1',
      supportsTools: false,
      async *stream({ signal }) {
        await Promise.race([held, new Promise((r) => signal?.addEventListener('abort', r, { once: true }))]);
        if (signal?.aborted) return;
        yield { type: 'text', text: 'a summary' };
        yield { type: 'done', stopReason: 'end_turn' };
      },
      async test() { return { ok: true }; },
    },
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

test('the lock is held for the whole compaction and let go however it ends', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, release } = heldProvider();
  withProvider(agent, provider);
  const session = agent.ctx.sessions.create({ title: 'locked' });

  // What the room is told, without needing a second socket.
  const said = [];
  agent.ctx.live.announceCompacting = (id, compacting) => { said.push({ id, compacting }); return 1; };
  // And every device, for the Chat List's dot (D352).
  const activity = [];
  agent.ctx.live.announceActivity = (id, change) => { activity.push([id, change]); return 1; };

  const sync = () => agent.fetch(`/sessions/${session.id}/sync`, { headers: auth(agent) }).then((r) => r.json());
  assert.equal((await sync()).compacting, false, 'nothing is compacting to begin with');

  const compaction = agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      id: 'c-1', sessionId: session.id, messages: [{ role: 'user', content: 'a long conversation' }],
    }),
  });

  // While it runs: locked, and everyone on the conversation has been told —
  // including the device that started it, because the lock is not news, it is
  // a state the whole room is in.
  for (let i = 0; i < 100 && !(await sync()).compacting; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await sync()).compacting, true, 'the conversation reports itself locked');
  assert.deepEqual(said, [{ id: session.id, compacting: true }]);
  assert.deepEqual(activity, [[session.id, 'compact']]);

  release();
  const res = await compaction;
  assert.equal(res.status, 200);
  await res.json();

  assert.equal((await sync()).compacting, false, 'and it is let go when the summary lands');
  assert.deepEqual(said.at(-1), { id: session.id, compacting: false });
  assert.deepEqual(activity, [[session.id, 'compact'], [session.id, 'compact']], 'told again when it ends');
});

test('a compaction that is stopped, or that fails, does not leave the conversation locked', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider } = heldProvider();
  withProvider(agent, provider);
  const session = agent.ctx.sessions.create({ title: 'stopped' });
  const sync = () => agent.fetch(`/sessions/${session.id}/sync`, { headers: auth(agent) }).then((r) => r.json());

  const compaction = agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ id: 'c-2', sessionId: session.id, messages: [{ role: 'user', content: 'hello' }] }),
  });
  for (let i = 0; i < 100 && !(await sync()).compacting; i += 1) await new Promise((r) => setTimeout(r, 20));

  const stopped = await (await agent.fetch('/chat/compact/stop', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ id: 'c-2' }),
  })).json();
  assert.equal(stopped.stopped, true);
  await (await compaction).json().catch(() => {});

  for (let i = 0; i < 100 && (await sync()).compacting; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await sync()).compacting, false, 'a stop releases it, or the conversation is dead to every device');
});

test('the lock names a conversation, and refuses anything that is not one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, release } = heldProvider();
  withProvider(agent, provider);
  release();

  const res = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ sessionId: '../keys', messages: [{ role: 'user', content: 'x' }] }),
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'invalid_session_id');

  // And a caller with no conversation at all still compacts: the gateway and
  // a `curl` have nothing to lock.
  const free = await agent.fetch('/chat/compact', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }),
  });
  assert.equal(free.status, 200);
  await free.json();
});

test('a lock whose process died does not outlive the day', () => {
  // The route's `finally` covers an answer, a refusal, a stop and a throw.
  // The one case it cannot cover is the agent being killed mid-compaction —
  // and for that a restart clears it, because none of this is on disk. The
  // expiry is what remains: a conversation nobody can send to, because of a
  // compaction nobody is running, is the outcome worth this much care.
  const registry = createCompactions();
  const key = registry.start('c-old', { sessionId: 'c-aaaa0000-bbbb' });
  assert.equal(registry.busy('c-aaaa0000-bbbb'), true);

  // Old enough to have been abandoned.
  const real = Date.now;
  try {
    Date.now = () => real() + COMPACT_LOCK_MS + 1;
    assert.equal(registry.busy('c-aaaa0000-bbbb'), false, 'an expired lock is not a lock');
    assert.equal(registry.size(), 0, 'and it is swept rather than merely ignored');
  } finally {
    Date.now = real;
  }
  assert.equal(registry.done(key), false, 'already gone');

  // An unnamed compaction locks all the same: the name is only how a stop
  // finds it, and a conversation being compacted by a caller that cannot stop
  // it is no less being compacted.
  const anon = createCompactions();
  anon.start(null, { sessionId: 'c-bbbb1111-cccc' });
  assert.equal(anon.busy('c-bbbb1111-cccc'), true);
  assert.equal(anon.busy('c-cccc2222-dddd'), false, 'one conversation, not all of them');
});

test('the panel takes the lock from the agent and queues under it instead of sending (D528)', () => {
  // It never decides for itself that a conversation is locked — it is told,
  // by the frame on the socket and by the sync answer for a panel that
  // arrived after the compaction started.
  assert.match(panelJs, /if \(event\?\.type === 'session_compacting'\) \{[\s\S]{0,300}?noteCompacting\(event\.id, event\.compacting, event\)/);
  assert.match(panelJs, /noteCompacting\(id, res\.data\?\.compacting === true\)/);

  const refusal = panelJs.slice(panelJs.indexOf('function sendRefusal('));
  const body = refusal.slice(0, refusal.indexOf('\n}\n'));
  assert.match(body, /if \(ownCompaction\(\) \|\| conversationLocked\(\)\) \{/, 'here or elsewhere — this conversation\'s, not the panel\'s (D256)');
  // Not under it (D528): Send queues the message, sent when it is done; the
  // line under the row says so, here or on another device.
  assert.match(body, /queues: true,/);
  assert.match(body, /Being compacted \$\{ownCompaction\(\) \? 'here' : 'on another device'\} — what you send now is queued and goes when it is done\./);
  assert.match(panelJs, /if \(ownCompaction\(\) \|\| conversationLocked\(\)\) \{\n\s+if \(input\.readOnly\) return;\n\s+queueMessage\(text\);\n\s+return;\n\s+\}/, 'Send queues');
  assert.match(panelJs, /sendBtn\.disabled = Boolean\(refusal\) && !refusal\.queues;/);
  assert.ok(
    body.indexOf('conversationLocked()') < body.indexOf('selectedProvider'),
    'the most temporary refusal is the one reported first',
  );

  // And the panel sends the conversation with the compaction, or the agent
  // has nothing to lock.
  assert.match(panelJs, /askCompaction\(\{ sessionId, id, provider,/);
  assert.match(panelJs, /send\(MSG\.SESSION_COMPACT, \{ id: sessionId, compactId: id, provider,/, 'the stored conversation, compacted and saved on the agent (D489)');
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /export async function compactSession\(id, compactId, \{ provider, model \} = \{\}\)/);
  assert.match(client, /body: \{ id: compactId, \.\.\.\(provider \? \{ provider \} : \{\}\), \.\.\.\(provider && model \? \{ model \} : \{\}\) \}/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.SESSION_COMPACT\]: \(\{ id, compactId, provider, model \}\) => agent\.compactSession\(id, compactId, \{ provider, model \}\)/);
  assert.match(client, /export async function compactChat\(\{[^}]*\bsessionId\b/);
  assert.match(client, /body: \{ provider, model, messages, summary, id, sessionId, \.\.\.\(keepParts === true \? \{ keepParts: true \} : \{\}\) \}/);
});

test('a compaction can be stopped from any device, by the conversation it holds (D237)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider } = heldProvider();
  withProvider(agent, provider);
  const session = agent.ctx.sessions.create({ title: 'stoppable' });
  const sync = () => agent.fetch(`/sessions/${session.id}/sync`, { headers: auth(agent) }).then((r) => r.json());

  const compaction = agent.fetch('/chat/compact', {
    method: 'POST',
    headers: auth(agent),
    // Named, as the device that starts one always does — the point is that
    // the stop below does not need that name.
    body: JSON.stringify({ id: 'c-known-only-here', sessionId: session.id, messages: [{ role: 'user', content: 'x' }] }),
  });
  for (let i = 0; i < 100 && !(await sync()).compacting; i += 1) await new Promise((r) => setTimeout(r, 20));

  // Another device: it knows which conversation it is looking at and nothing
  // else. That used to be the end of it — the only control over a run going
  // nowhere sat on the screen that started it, which may be shut.
  const stopped = await (await agent.fetch('/chat/compact/stop', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: session.id }),
  })).json();
  assert.equal(stopped.stopped, true);
  await (await compaction).json().catch(() => {});

  for (let i = 0; i < 100 && (await sync()).compacting; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await sync()).compacting, false, 'and the lock goes with it');

  // Asking again is not a failure: a button that arrived late is answered
  // honestly rather than with an invented error.
  const again = await (await agent.fetch('/chat/compact/stop', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: session.id }),
  })).json();
  assert.equal(again.stopped, false);

  // And a stop that names neither is refused.
  const neither = await agent.fetch('/chat/compact/stop', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: 'not-an-id' }),
  });
  assert.equal(neither.status, 400);
  await neither.json();
});

test('the panel offers that stop, and the client carries the conversation (D237)', () => {
  // The button is the conversation's, not the device's: it says Stop wherever
  // the compaction is running from, and pressing it names the conversation.
  const bar = panelJs.slice(panelJs.indexOf('function syncChatBar('));
  const body = bar.slice(0, bar.indexOf('\n}\n'));
  assert.match(body, /compact\.textContent = locked \? 'Stop' : 'Compact';/);
  // Stop is never off; Compact is, while a turn runs, with nothing to compact,
  // or with a model on a switched-off account (D549).
  assert.match(body, /compact\.disabled = mine \|\| locked \? false : \(turnInFlight \|\| empty \|\| Boolean\(refused\)\)/);

  const stop = panelJs.slice(panelJs.indexOf('async function stopCompacting('));
  const how = stop.slice(0, stop.indexOf('\n}\n'));
  assert.match(how, /send\(MSG\.CHAT_COMPACT_STOP, id \? \{ id \} : \{ sessionId \}\)/,
    'by name where this panel started it, by conversation where another did');

  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /export async function stopCompact\(\{ id, sessionId \}\)/);
  assert.match(client, /body: \{ id, sessionId \}/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /CHAT_COMPACT_STOP\]: \(\{ id, sessionId \}\) => agent\.stopCompact\(\{ id, sessionId \}\)/);
});
