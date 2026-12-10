import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import { startTestAgent, EXT_ORIGIN } from './helpers.js';
import { createRooms } from '../src/chat/rooms.js';

/**
 * One conversation on two devices, told rather than polled.
 *
 * [D216](../../SUMMARIZE.md#d216) already made this work with a three-second
 * revision poll, and everything it built — the merge, the `messageId`
 * de-duplication, picking up a reply the other device is still getting — is
 * reused unchanged. What changes is only what sets it off.
 */

async function pair(agent) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 200);
}

async function open(agent) {
  const ws = new WebSocket(agent.wsUrl, [`aida.bearer.${agent.token}`], { origin: EXT_ORIGIN });
  const frames = [];
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  const until = (match, ms = 3_000) => new Promise((resolve, reject) => {
    const tick = setInterval(() => {
      const hit = frames.find(match);
      if (hit) {
        clearInterval(tick);
        resolve(hit);
      }
    }, 5);
    tick.unref?.();
    const timer = setTimeout(() => {
      clearInterval(tick);
      reject(new Error(`waited ${ms}ms; saw ${JSON.stringify(frames.map((f) => f.type))}`));
    }, ms);
    timer.unref?.();
  });
  const ready = await until((f) => f.type === 'ready');
  return {
    ws,
    frames,
    until,
    clientId: ready.clientId,
    send: (frame) => ws.send(JSON.stringify(frame)),
    changes: () => frames.filter((f) => f.type === 'session_changed'),
    close: () => ws.close(),
  };
}

/** Save a transcript the way a panel does, naming the device that saved it. */
async function save(agent, id, messages, { client = null, baseAt } = {}) {
  return agent.fetch(`/sessions/${id}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
      ...(client ? { 'x-aida-client': client } : {}),
    },
    body: JSON.stringify({ messages, ...(baseAt === undefined ? {} : { baseAt }) }),
  });
}

test('a save on one device reaches the other, and not the one that saved', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const session = agent.ctx.sessions.create({ title: 'shared' });

  const phone = await open(agent);
  const desk = await open(agent);
  t.after(() => {
    phone.close();
    desk.close();
  });
  phone.send({ type: 'watch', sessionId: session.id });
  desk.send({ type: 'watch', sessionId: session.id });
  // Both are in the room before anything is written.
  await phone.until(() => agent.ctx.live.rooms.others(session.id).length === 2);

  const res = await save(agent, session.id, [{ id: 'm-1', role: 'user', content: 'from the desk' }], {
    client: desk.clientId,
  });
  assert.equal(res.status, 200);

  const told = await phone.until((f) => f.type === 'session_changed');
  assert.equal(told.id, session.id);
  // The timecode it moved to, so a panel holding that one does nothing and one
  // behind it knows by how much (D233).
  assert.equal(told.at, agent.ctx.sessions.get(session.id).at);
  assert.match(told.at, /^\d{14}\.\d{4}$/);
  assert.deepEqual(desk.changes(), [], 'the device that wrote it already has it');
});

test('a watch is answered, so a client can tell connected from in the room', async (t) => {
  /*
   * The two states this whole round exists over. A connection whose `watch`
   * never landed goes on sending heartbeats, so a client that treats
   * "connected" as "live" silences its own fallback poll and is told about
   * nothing for the rest of its life — with nothing anywhere to disagree.
   * The ack is the only thing that separates them.
   */
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const session = agent.ctx.sessions.create({ title: 'shared' });

  const phone = await open(agent);
  t.after(() => phone.close());

  phone.send({ type: 'watch', sessionId: session.id });
  const joined = await phone.until((f) => f.type === 'watching');
  assert.equal(joined.id, session.id, 'and it names the room, not merely that one was asked for');

  // A panel with nothing open says so, and is answered the same way.
  phone.send({ type: 'watch', sessionId: null });
  const left = await phone.until((f) => f.type === 'watching' && f.id === null);
  assert.equal(left.id, null);
  assert.equal(agent.ctx.live.rooms.size, 0, 'and it really did leave');
});

test('a device that switches conversation stops hearing about the old one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const first = agent.ctx.sessions.create({ title: 'one' });
  const second = agent.ctx.sessions.create({ title: 'two' });

  const phone = await open(agent);
  const desk = await open(agent);
  t.after(() => {
    phone.close();
    desk.close();
  });

  phone.send({ type: 'watch', sessionId: first.id });
  await phone.until(() => agent.ctx.live.rooms.others(first.id).length === 1);
  // The phone moves on to another topic; the desk stays where it was.
  phone.send({ type: 'watch', sessionId: second.id });
  await phone.until(() => agent.ctx.live.rooms.others(second.id).length === 1);

  await save(agent, first.id, [{ id: 'm-1', role: 'user', content: 'still here' }], { client: desk.clientId });
  await save(agent, second.id, [{ id: 'm-2', role: 'user', content: 'over here' }], { client: desk.clientId });

  const told = await phone.until((f) => f.type === 'session_changed');
  assert.equal(told.id, second.id, 'only the conversation it has open now');
  assert.equal(phone.changes().length, 1, 'and only that one');
});

test('a rename does not wake the other device; a message does', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const session = agent.ctx.sessions.create({ title: 'shared' });

  const phone = await open(agent);
  t.after(() => phone.close());
  phone.send({ type: 'watch', sessionId: session.id });
  await phone.until(() => agent.ctx.live.rooms.others(session.id).length === 1);

  // Settings do not overwrite each other the way a transcript does, so they
  // do not move the transcript's timecode — and nothing that leaves it where
  // it was is announced to the room.
  await agent.fetch(`/sessions/${session.id}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'renamed', model: 'stub-1' }),
  });
  await save(agent, session.id, [{ id: 'm-1', role: 'user', content: 'said something' }]);

  const told = await phone.until((f) => f.type === 'session_changed');
  assert.equal(told.at, agent.ctx.sessions.get(session.id).at,
    'the rename did not count, so this is the message');
  assert.equal(phone.changes().length, 1);
});

test('a socket that goes leaves its room behind', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const session = agent.ctx.sessions.create({ title: 'shared' });

  const phone = await open(agent);
  phone.send({ type: 'watch', sessionId: session.id });
  await phone.until(() => agent.ctx.live.rooms.others(session.id).length === 1);

  phone.close();
  // Rooms are not kept for conversations nobody has open.
  const empty = await new Promise((resolve) => {
    const tick = setInterval(() => {
      if (agent.ctx.live.rooms.size === 0) {
        clearInterval(tick);
        resolve(true);
      }
    }, 5);
    tick.unref?.();
    setTimeout(() => {
      clearInterval(tick);
      resolve(false);
    }, 2_000).unref?.();
  });
  assert.equal(empty, true, 'the room went with the connection');
});

/* ---------- the bookkeeping on its own ---------- */

test('a member is in one room at a time, and leaving is idempotent', () => {
  const rooms = createRooms();
  const a = { name: 'a' };
  const b = { name: 'b' };

  rooms.watch(a, 'c-1');
  rooms.watch(b, 'c-1');
  assert.equal(rooms.others('c-1').length, 2);
  assert.equal(rooms.others('c-1', a).length, 1, 'the writer is left out');
  assert.equal(rooms.openIn(a), 'c-1');

  // Watching another conversation is how a panel leaves the first.
  rooms.watch(a, 'c-2');
  assert.deepEqual(rooms.others('c-1'), [b]);
  assert.deepEqual(rooms.others('c-2'), [a]);

  // Null is a panel with nothing open.
  rooms.watch(a, null);
  assert.equal(rooms.openIn(a), null);
  assert.deepEqual(rooms.others('c-2'), []);

  rooms.leave(b);
  rooms.leave(b);
  assert.equal(rooms.size, 0, 'empty rooms are not kept');
  assert.deepEqual(rooms.others('c-1'), []);
});

/** A settings change the way a panel sends one: a rename or a model pick. */
async function patch(agent, id, body, { client = null } = {}) {
  return agent.fetch(`/sessions/${id}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
      ...(client ? { 'x-aida-client': client } : {}),
    },
    body: JSON.stringify(body),
  });
}

test('a rename or a model pick reaches every device, in any room, but the one that made it', async (t) => {
  /*
   * A title is in every device's list of conversations, so a device looking
   * at a different conversation needs it as much as one looking at this one.
   * Settings never move the transcript timecode, so before this they reached another
   * device only when something else made it re-open the conversation.
   */
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const shared = agent.ctx.sessions.create({ title: 'shared' });
  const elsewhere = agent.ctx.sessions.create({ title: 'elsewhere' });

  const desk = await open(agent);
  const phone = await open(agent);
  const laptop = await open(agent);
  t.after(() => {
    desk.close();
    phone.close();
    laptop.close();
  });
  desk.send({ type: 'watch', sessionId: shared.id });
  phone.send({ type: 'watch', sessionId: shared.id });
  laptop.send({ type: 'watch', sessionId: elsewhere.id });
  await laptop.until((f) => f.type === 'watching' && f.id === elsewhere.id);
  await phone.until((f) => f.type === 'watching' && f.id === shared.id);
  await desk.until((f) => f.type === 'watching' && f.id === shared.id);

  const meta = (c) => c.frames.filter((f) => f.type === 'session_meta');

  assert.equal((await patch(agent, shared.id, { title: 'Renamed' }, { client: desk.clientId })).status, 200);
  const renamed = await phone.until((f) => f.type === 'session_meta');
  assert.equal(renamed.id, shared.id);
  assert.equal(renamed.title, 'Renamed');
  const heard = await laptop.until((f) => f.type === 'session_meta');
  assert.equal(heard.title, 'Renamed', 'a device on another conversation still keeps the list');

  assert.equal((await patch(agent, shared.id, {
    provider: 'codex', model: 'gpt-5.6-sol', effort: 'high',
  }, { client: desk.clientId })).status, 200);
  const picked = await phone.until((f) => f.type === 'session_meta' && f.model === 'gpt-5.6-sol');
  assert.deepEqual(
    { provider: picked.provider, model: picked.model, effort: picked.effort, title: picked.title },
    { provider: 'codex', model: 'gpt-5.6-sol', effort: 'high', title: 'Renamed' },
    'the values themselves, so nobody has to ask',
  );
  assert.deepEqual(meta(desk), [], 'the device that made the change already has it');
  assert.equal(picked.at, undefined, 'and it is not a transcript change');
  // Its own timecode, which is how a device drops a settings event that a
  // newer one overtook on the other road (D233).
  assert.equal(picked.metaAt, agent.ctx.sessions.get(shared.id).metaAt);
  assert.deepEqual(phone.changes(), [], 'so nobody is told to re-open anything');
});

test('a save that changes nothing says nothing; a setting is news (D235)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const session = agent.ctx.sessions.create({ title: 'same' });
  const phone = await open(agent);
  t.after(() => phone.close());

  // A save naming the title and model it is already on: nothing moved.
  await patch(agent, session.id, { title: 'same', model: null });
  // An instruction, which is a setting like any other. This used to be
  // silent, which meant an instruction written on the phone reached the PC
  // only if something else made it re-open the conversation.
  await patch(agent, session.id, { instruction: 'be brief' });
  await patch(agent, session.id, { title: 'moved' });
  await phone.until((f) => f.type === 'session_meta' && f.title === 'moved');

  const told = phone.frames.filter((f) => f.type === 'session_meta');
  assert.deepEqual(told.map((f) => f.title), ['same', 'moved'],
    'the no-op said nothing; the instruction and the rename each said something');
  // Every frame carries the settings timecode it happened at, and they only
  // ever go forward — which is how a device drops one that was overtaken.
  assert.ok(told.every((f) => /^\d{14}\.\d{4}$/.test(f.metaAt)));
  assert.ok(told[0].metaAt < told[1].metaAt);
});

test('the settings a signal cannot carry still move the timecode', async (t) => {
  // The frame carries the four a picker shows. These five are settings just
  // as much, and each has to move `metaAt` — that is the cue for a device to
  // go and read the ones too big to send (D235).
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const session = agent.ctx.sessions.create({ title: 'settings' });

  for (const [field, value] of [
    ['instruction', 'be exact'],
    ['skills', ['aida-machine-facts']],
    ['tools', ['shell']],
    ['shortMemory', 'we agreed on the plan'],
    ['useLongMemory', false],
  ]) {
    const before = agent.ctx.sessions.get(session.id).metaAt;
    await patch(agent, session.id, { [field]: value });
    const after = agent.ctx.sessions.get(session.id).metaAt;
    assert.ok(after > before, `${field} moved the settings timecode`);
    // And never the transcript's: a setting must not make another device's
    // save look stale.
    assert.equal(agent.ctx.sessions.get(session.id).at, session.at, `${field} left the transcript alone`);

    // The same value again is not a change.
    const again = agent.ctx.sessions.get(session.id).metaAt;
    await patch(agent, session.id, { [field]: value });
    assert.equal(agent.ctx.sessions.get(session.id).metaAt, again, `saving ${field} unchanged says nothing`);
  }
});

test('a title the store gives from the first line is told like a rename', async (t) => {
  // Nobody sent a title; the conversation named itself. It is still a new
  // name in every list.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const made = await (await agent.fetch('/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: '{}',
  })).json();
  const phone = await open(agent);
  t.after(() => phone.close());

  await save(agent, made.id, [{ id: 'm-1', role: 'user', content: 'Plan the garden beds' }]);
  const named = await phone.until((f) => f.type === 'session_meta');
  assert.equal(named.id, made.id);
  assert.match(named.title, /garden/i);
});

test('the sync answer carries the title and the model, for a panel on the poll', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const session = agent.ctx.sessions.create({ title: 'polled' });
  await patch(agent, session.id, { title: 'Polled', provider: 'codex', model: 'gpt-5.6-luna', effort: null });
  const sync = await (await agent.fetch(`/sessions/${session.id}/sync`, {
    headers: { authorization: `Bearer ${agent.token}` },
  })).json();
  assert.deepEqual(
    { title: sync.title, provider: sync.provider, model: sync.model, effort: sync.effort },
    { title: 'Polled', provider: 'codex', model: 'gpt-5.6-luna', effort: null },
  );
  // With the stamp they changed at, so a poll answer that lost a race to the
  // socket is dropped rather than applied over the newer one.
  assert.equal(sync.metaAt, agent.ctx.sessions.get(session.id).metaAt);
  assert.equal(sync.messages, undefined, 'still nothing of the transcript');
});

test('a turn starting reaches everyone watching that conversation, and nobody else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const shared = agent.ctx.sessions.create({ title: 'shared' });
  const other = agent.ctx.sessions.create({ title: 'other' });
  const phone = await open(agent);
  const laptop = await open(agent);
  t.after(() => {
    phone.close();
    laptop.close();
  });
  phone.send({ type: 'watch', sessionId: shared.id });
  laptop.send({ type: 'watch', sessionId: other.id });
  await phone.until((f) => f.type === 'watching' && f.id === shared.id);
  await laptop.until((f) => f.type === 'watching' && f.id === other.id);

  assert.equal(agent.ctx.live.announceTurn(shared.id, 'n-1'), 1);
  const heard = await phone.until((f) => f.type === 'turn_started');
  assert.deepEqual({ id: heard.id, turnId: heard.turnId }, { id: shared.id, turnId: 'n-1' });
  assert.deepEqual(laptop.frames.filter((f) => f.type === 'turn_started'), [], 'another conversation is not told');
});

test('a conversation started or deleted reaches every other device, whatever it has open (D258)', async (t) => {
  // The list is on every device, so this is news to all of them — the same
  // reach a rename has — and the device that made the change is left out.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const open1 = agent.ctx.sessions.create({ title: 'open one' });

  const desk = await open(agent);
  const phone = await open(agent);
  const laptop = await open(agent);
  t.after(() => { desk.close(); phone.close(); laptop.close(); });
  phone.send({ type: 'watch', sessionId: open1.id });
  await phone.until((f) => f.type === 'watching');

  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json', 'x-aida-client': desk.clientId };
  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();

  const heard = await phone.until((f) => f.type === 'sessions_changed');
  assert.deepEqual(heard, { type: 'sessions_changed', id: made.id, change: 'created' });
  await laptop.until((f) => f.type === 'sessions_changed' && f.id === made.id);
  // The one told can read it at once: announced after the flush.
  assert.equal((await agent.fetch(`/sessions/${made.id}`, { headers })).status, 200);

  assert.equal((await agent.fetch(`/sessions/${made.id}`, { method: 'DELETE', headers })).status, 200);
  await phone.until((f) => f.type === 'sessions_changed' && f.change === 'deleted' && f.id === made.id);
  await laptop.until((f) => f.type === 'sessions_changed' && f.change === 'deleted');

  // Deleting what is not there changes no list, so it says nothing.
  const before = phone.frames.filter((f) => f.type === 'sessions_changed').length;
  await agent.fetch('/sessions/c-aaaaaaaa-aaaa', { method: 'DELETE', headers });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(phone.frames.filter((f) => f.type === 'sessions_changed').length, before);

  assert.deepEqual(desk.frames.filter((f) => f.type === 'sessions_changed'), [], 'the device that made the change has its list already');
});

test('activity reaches every device, whatever it has open and whoever caused it (Manage)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const watched = agent.ctx.sessions.create({ title: 'watched' });
  const other = agent.ctx.sessions.create({ title: 'other' });

  const desk = await open(agent);
  const phone = await open(agent);
  t.after(() => { desk.close(); phone.close(); });
  phone.send({ type: 'watch', sessionId: watched.id });
  await phone.until((f) => f.type === 'watching');

  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json', 'x-aida-client': desk.clientId };
  const res = await agent.fetch('/scheduler', { method: 'POST', headers, body: JSON.stringify({ sessionId: other.id, text: 'x', at: Date.now() + 120_000 }) });
  assert.equal(res.status, 201);
  assert.deepEqual(await phone.until((f) => f.type === 'activity'), { type: 'activity', id: other.id, change: 'scheduler' });
  assert.deepEqual(await desk.until((f) => f.type === 'activity'), { type: 'activity', id: other.id, change: 'scheduler' }, 'the device that made it too');
});
