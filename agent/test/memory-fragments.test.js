import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { createSessionStore } from '../src/sessions/store.js';
import { readLong, listText, FRAGMENT_MAX, CORE_ID, SUMMARY_ID } from '../src/sessions/memory.js';
import { houseTools, createHouseCalls } from '../src/chat/house-tools.js';
import {
  LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL, MEMORY_ADDS_PER_TURN,
} from '../src/chat/memory-tools.js';

/**
 * Memory as lists of fragments (D399): long-term shared by every chat, each
 * line but the first ticked per chat; short-term per chat, its first line the
 * summary Compact writes; and four tools for the model to keep it.
 */

async function withHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-memory-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/* ---------- the lists ---------- */

test('memory.json: the text from before becomes the first line; version 2 is read as it is', () => {
  assert.deepEqual(readLong({ long: 'prefers tea' }).map((f) => [f.id, f.text]), [[CORE_ID, 'prefers tea']]);
  assert.deepEqual(readLong(null).map((f) => [f.id, f.text]), [[CORE_ID, '']], 'nothing yet: an empty first line');
  const read = readLong({
    version: 2,
    long: [
      { id: CORE_ID, text: 'core text', at: 5 },
      { id: 'f-aaaaaaaaaaaa', text: 'one', at: 7, by: 'model', from: 'c-x' },
      { id: 'f-aaaaaaaaaaaa', text: 'twice' },
      { id: '../evil', text: 'bad id' },
      { id: 'f-bbbbbbbbbbbb', text: 42 },
      { id: 'f-cccccccccccc', text: 'x'.repeat(FRAGMENT_MAX + 50), by: 'someone' },
    ],
  });
  assert.deepEqual(read.map((f) => f.id), [CORE_ID, 'f-aaaaaaaaaaaa', 'f-cccccccccccc'], 'bad ids, bad text and repeats dropped');
  assert.deepEqual(read[1], { id: 'f-aaaaaaaaaaaa', text: 'one', at: 7, by: 'model', from: 'c-x' });
  assert.equal(read[2].text.length, FRAGMENT_MAX);
  assert.equal(read[2].by, 'you');
});

test('a list as the prompt carries it: the first line as it is, ticked lines as bullets, nothing empty', () => {
  assert.equal(listText([
    { id: 'a', text: 'first\nline', first: true, on: true },
    { id: 'b', text: 'on one', on: true },
    { id: 'c', text: 'off one', on: false },
    { id: 'd', text: '  spread\n\nover lines ', on: true },
  ]), 'first\nline\n- on one\n- spread over lines');
  assert.equal(listText([{ id: 'a', text: '  ', first: true, on: true }, { id: 'b', text: 'only', on: true }]), '- only');
  assert.equal(listText([{ id: 'a', text: '', first: true, on: true }]), '');
});

test('long-term: add, change and remove, never the first line; saved as version 2; a removed line leaves every chat\'s ticks', async (t) => {
  const home = await withHome(t);
  const store = createSessionStore({ home });
  const chat = store.create();
  const tea = store.addLong({ text: '  likes tea  ' }).fragment;
  assert.match(tea.id, /^f-[0-9a-f]{12}$/);
  assert.equal(tea.text, 'likes tea');
  assert.equal(tea.by, 'you');
  assert.equal(store.addLong({ text: '   ' }).code, 'invalid');
  assert.equal(store.addLong({ text: 'x'.repeat(FRAGMENT_MAX + 1) }).code, 'invalid');

  assert.equal(store.updateLong(tea.id, { text: 'likes green tea' }).fragment.text, 'likes green tea');
  assert.equal(store.updateLong('f-000000000000', { text: 'x' }).code, 'missing');
  assert.equal(store.updateLong(CORE_ID, { text: 'the core' }).fragment.text, 'the core', 'the person may write the first line');
  assert.equal(store.updateLong(CORE_ID, { text: '' }).fragment.text, '', 'and empty it');
  assert.equal(store.removeLong(CORE_ID).code, 'first_line');

  store.update(chat.id, { longOff: [tea.id, CORE_ID] });
  assert.deepEqual(store.get(chat.id).longOff, [tea.id], 'the first line can never be ticked off');
  assert.equal(store.removeLong(tea.id).fragment.id, tea.id);
  assert.deepEqual(store.get(chat.id).longOff, [], 'its tick goes with it');
  assert.equal(store.removeLong(tea.id).code, 'missing');

  store.addLong({ text: 'kept' });
  await store.flushAll();
  const file = JSON.parse(readFileSync(join(home, 'memory.json'), 'utf8'));
  assert.equal(file.version, 2);
  assert.deepEqual(file.long.map((f) => f.text), ['', 'kept']);
  assert.deepEqual(createSessionStore({ home }).longList().map((f) => f.text), ['', 'kept'], 'read back after a restart');
});

test('a list holds as many lines as are added: no cap, and every one is read back (D402)', async (t) => {
  const home = await withHome(t);
  const store = createSessionStore({ home });
  const chat = store.create();
  for (let i = 0; i < 2_500; i += 1) {
    assert.ok(store.addLong({ text: `long ${i}` }).fragment, `long ${i}`);
    assert.ok(store.addShort(chat.id, { text: `short ${i}` }).fragment, `short ${i}`);
  }
  store.update(chat.id, { longOff: store.longList().slice(1, 2_001).map((f) => f.id) });
  assert.equal(store.get(chat.id).longOff.length, 2_000, 'ticks as many as there are');
  await store.flushAll();
  const again = createSessionStore({ home });
  assert.equal(again.longList().length, 2_501, 'the first line and every other, after a restart');
  assert.equal(again.memoryLists(chat.id).short.length, 2_501);
  assert.equal(again.memoryLists(chat.id).long.filter((f) => f.on).length, 501);
});

test('short-term: lines added ticked on, ticked off, changed and removed; the summary is its first line and stays', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  store.update(chat.id, { shortMemory: 'we looked at C:' });
  const a = store.addShort(chat.id, { text: 'use metric' }).fragment;
  const b = store.addShort(chat.id, { text: 'answer briefly', by: 'model' }).fragment;
  assert.equal(store.addShort('c-nothere-0000', { text: 'x' }).code, 'missing');
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => [f.id, f.first, f.on, f.by]), [
    [SUMMARY_ID, true, true, 'you'], [a.id, false, true, 'you'], [b.id, false, true, 'model'],
  ]);
  assert.deepEqual(store.memoryFor(chat.id).short, 'we looked at C:\n- use metric\n- answer briefly');

  assert.equal(store.updateShort(chat.id, a.id, { on: false }).fragment.on, false);
  assert.deepEqual(store.memoryFor(chat.id).short, 'we looked at C:\n- answer briefly', 'an unticked line is not sent');
  assert.equal(store.updateShort(chat.id, b.id, { text: 'answer in full' }).fragment.text, 'answer in full');
  assert.equal(store.updateShort(chat.id, b.id, {}).code, 'invalid');
  assert.equal(store.updateShort(chat.id, b.id, { on: 'yes' }).code, 'invalid');
  assert.equal(store.updateShort(chat.id, 'f-000000000000', { on: true }).code, 'missing');

  assert.equal(store.updateShort(chat.id, SUMMARY_ID, { on: false }).code, 'first_line');
  assert.equal(store.updateShort(chat.id, SUMMARY_ID, { text: 'edited summary' }).fragment.text, 'edited summary');
  assert.equal(store.get(chat.id).shortMemory, 'edited summary', 'the summary is the session\'s shortMemory');
  assert.equal(store.removeShort(chat.id, SUMMARY_ID).code, 'first_line');
  assert.equal(store.removeShort(chat.id, a.id).fragment.id, a.id);
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => f.id), [SUMMARY_ID, b.id]);

  // Compact rewrites the first line and leaves the others.
  store.update(chat.id, { shortMemory: 'a new summary' });
  assert.deepEqual(store.memoryFor(chat.id).short, 'a new summary\n- answer in full');
});

test('a short-term line made long-term moves to the shared list, on everywhere, naming its chat; the summary is copied', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const other = store.create();
  const line = store.addShort(chat.id, { text: 'the user is in Lisbon', by: 'model' }).fragment;
  assert.deepEqual([store.shortToLong(chat.id, SUMMARY_ID).code, store.shortToLong(chat.id, SUMMARY_ID).error], ['invalid', 'The summary is empty; Compact writes it.'], 'no summary yet');
  // A summary longer than a model's line, as compaction summaries are (D400).
  const summary = `We planned the trip. ${'Details. '.repeat(400)}`.trim();
  store.update(chat.id, { shortMemory: summary });
  const copied = store.shortToLong(chat.id, SUMMARY_ID).fragment;
  assert.deepEqual([copied.text, copied.by, copied.from], [summary, 'you', chat.id]);
  assert.equal(store.get(chat.id).shortMemory, summary, 'the summary stays its chat\'s first line');
  store.removeLong(copied.id);
  const moved = store.shortToLong(chat.id, line.id).fragment;
  assert.equal(moved.text, 'the user is in Lisbon');
  assert.equal(moved.by, 'model');
  assert.equal(moved.from, chat.id);
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => f.id), [SUMMARY_ID], 'gone from the chat');
  assert.match(store.memoryFor(other.id).long, /- the user is in Lisbon/, 'and sent to every chat');
  assert.equal(store.shortToLong(chat.id, line.id).code, 'missing');
});

test('ticks per chat: a long-term line unticked in one chat is still sent in another; one made after is on', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const a = store.create();
  const b = store.create();
  store.setLongMemory('always');
  const tea = store.addLong({ text: 'tea' }).fragment;
  store.update(a.id, { longOff: [tea.id] });
  assert.equal(store.memoryFor(a.id).long, 'always');
  assert.equal(store.memoryFor(b.id).long, 'always\n- tea');
  store.addLong({ text: 'later' });
  assert.equal(store.memoryFor(a.id).long, 'always\n- later', 'a new line is on until unticked');
  assert.deepEqual(store.longOffCounts(), new Map([[tea.id, 1]]));
  assert.deepEqual(store.memoryLists(a.id).long.map((f) => [f.first, f.on]), [[true, true], [false, false], [false, true]]);
  // A file edited by hand to tick the first line off still sends it.
  store.get(a.id).longOff = [CORE_ID, tea.id];
  assert.equal(store.memoryFor(a.id).long, 'always\n- later');
  assert.equal(store.memoryLists(a.id).long[0].on, true);
});

test('a session written before D399: no ticks, and long-term switched off, keeps only the first line until ticked', async (t) => {
  const home = await withHome(t);
  const store = createSessionStore({ home });
  const old = store.create();
  await store.flushAll();
  // As written before: a switch and no ticks or lines.
  const file = join(home, 'sessions', `${old.id}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  delete raw.longOff;
  delete raw.shortFragments;
  delete raw.autoMemory;
  raw.useLongMemory = false;
  writeFileSync(file, JSON.stringify(raw));
  writeFileSync(join(home, 'memory.json'), JSON.stringify({ long: 'from before' }));

  const again = createSessionStore({ home });
  again.addLong({ text: 'new shared line' });
  assert.equal(again.memoryFor(old.id).long, 'from before');
  assert.deepEqual(again.memoryLists(old.id).short.map((f) => f.id), [SUMMARY_ID]);
  assert.equal(again.get(old.id).autoMemory, undefined);
  assert.ok(houseTools({ sessions: again }, again.get(old.id), { provider: { supportsTools: true } })
    .some((tool) => tool.name === ADD_MEMORY_TOOL), 'absent is on');
  // Ticking one on writes the ticks out in full, and from then on they are what counts.
  again.update(old.id, { longOff: [] });
  assert.equal(again.memoryFor(old.id).long, 'from before\n- new shared line');
});

test('reorder: every line after the first, each once; a list that changed since is stale (D400)', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const [a, b, c] = ['a', 'b', 'c'].map((text) => store.addLong({ text }).fragment);
  assert.deepEqual(store.reorderLong([c.id, a.id, b.id]).ids, [c.id, a.id, b.id]);
  assert.deepEqual(store.longList().map((f) => f.text), ['', 'c', 'a', 'b'], 'the first line stays first');
  assert.equal(store.reorderLong([c.id, a.id]).code, 'stale', 'one left out');
  assert.equal(store.reorderLong([c.id, a.id, b.id, CORE_ID]).code, 'stale', 'the first line is not one to move');
  assert.equal(store.reorderLong([c.id, c.id, a.id]).code, 'stale');
  assert.equal(store.reorderLong('c,a,b').code, 'invalid');

  store.setLongMemory('first');
  store.update(chat.id, { shortMemory: 'sum' });
  const [x, y] = ['x', 'y'].map((text) => store.addShort(chat.id, { text }).fragment);
  assert.deepEqual(store.reorderShort(chat.id, [y.id, x.id]).ids, [y.id, x.id]);
  assert.equal(store.memoryFor(chat.id).short, 'sum\n- y\n- x', 'sent in the new order');
  assert.equal(store.memoryFor(chat.id).long, 'first\n- c\n- a\n- b');
  assert.equal(store.reorderShort(chat.id, [x.id]).code, 'stale');
  assert.equal(store.reorderShort('c-nothere-0000', []).code, 'missing');
});

test('a line the person writes may be 8,000 characters; one the model writes, 2,000 (D400)', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  assert.ok(store.addLong({ text: 'x'.repeat(8_000) }).fragment);
  assert.equal(store.addLong({ text: 'x'.repeat(8_001) }).code, 'invalid');
  const { run } = toolKit(t, store, chat);
  assert.match((await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(2_001) })).detail, /at most 2,000 characters/);
  assert.match((await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(2_001), scope: 'long' })).detail, /at most 2,000 characters/, 'long-term too');
  const line = await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(2_000) });
  assert.equal(line.status, 'added');
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: line.id, text: 'z'.repeat(2_001) })).detail, /at most 2,000/);
});

/* ---------- the routes ---------- */

async function withAgent(t) {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  const activity = [];
  agent.ctx.live = { ...(agent.ctx.live ?? {}), announceActivity: (id, change) => { activity.push([id, change]); return 1; } };
  const call = async (path, { method = 'GET', body, auth = true } = {}) => {
    const res = await agent.fetch(path, {
      method,
      headers: { ...(auth ? { authorization: `Bearer ${agent.token}` } : {}), 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { agent, call, activity };
}

test('routes: long-term lines added, changed and removed; the first line refused; each change told as memory', async (t) => {
  const { call, activity } = await withAgent(t);
  const added = await call('/memory/long', { method: 'POST', body: { text: 'likes tea' } });
  assert.equal(added.status, 201);
  const id = added.body.fragment.id;
  assert.deepEqual(activity.at(-1), ['memory', 'memory']);
  assert.equal((await call(`/memory/long/${id}`, { method: 'PATCH', body: { text: 'likes coffee' } })).body.fragment.text, 'likes coffee');
  assert.equal((await call('/memory/long', { method: 'POST', body: { text: '' } })).status, 400);
  assert.deepEqual((await call(`/memory/long/${CORE_ID}`, { method: 'DELETE' })).body.error, 'first_line');
  assert.equal((await call(`/memory/long/${CORE_ID}`, { method: 'DELETE' })).status, 409);
  assert.equal((await call('/memory/long/f-000000000000', { method: 'DELETE' })).status, 404);
  assert.equal((await call('/memory/long/..%2Fx', { method: 'DELETE' })).status, 404);
  const second = (await call('/memory/long', { method: 'POST', body: { text: 'second' } })).body.fragment.id;
  const third = (await call('/memory/long', { method: 'POST', body: { text: 'third' } })).body.fragment.id;
  activity.length = 0;
  assert.deepEqual((await call('/memory/long/order', { method: 'PUT', body: { ids: [third, second, id] } })).body.ids, [third, second, id]);
  assert.deepEqual(activity, [['memory', 'memory']]);
  assert.equal((await call('/memory/long/order', { method: 'PUT', body: { ids: [third] } })).status, 409, 'stale');
  assert.equal((await call(`/memory/long/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call('/memory/long', { method: 'POST', body: { text: 'x' }, auth: false })).status, 401);
});

test('routes: a chat\'s lists, its short-term lines, its long-term ticks, and Make long-term; Manage reads them all', async (t) => {
  const { agent, call, activity } = await withAgent(t);
  const chat = agent.ctx.sessions.create({ title: 'Trip' });
  agent.ctx.sessions.update(chat.id, { shortMemory: 'planned Lisbon' });
  const shared = agent.ctx.sessions.addLong({ text: 'metric units' }).fragment;

  const line = (await call(`/sessions/${chat.id}/memory`, { method: 'POST', body: { text: 'flight on Friday' } })).body.fragment;
  assert.deepEqual(activity.at(-1), [chat.id, 'memory']);
  assert.equal((await call(`/sessions/${chat.id}/memory/${line.id}`, { method: 'PATCH', body: { on: false } })).body.fragment.on, false);
  assert.equal((await call(`/sessions/${chat.id}/memory/${SUMMARY_ID}`, { method: 'PATCH', body: { on: false } })).status, 409);
  assert.equal((await call(`/sessions/${chat.id}/memory/${SUMMARY_ID}`, { method: 'DELETE' })).status, 409);
  assert.equal((await call('/sessions/c-nothere-0000/memory')).status, 404);

  // The long-term tick, through the session's own PATCH.
  assert.equal((await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { longOff: 'all' } })).status, 400);
  activity.length = 0;
  assert.equal((await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { longOff: [shared.id] } })).status, 200);
  assert.deepEqual(activity, [[chat.id, 'memory']], 'a tick changed: the Memory views redraw');
  activity.length = 0;
  await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { title: 'Trip to Lisbon' } });
  assert.deepEqual(activity, [], 'a rename is not a memory change');
  await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { title: 'Trip' } });
  const lists = (await call(`/sessions/${chat.id}/memory`)).body;
  assert.deepEqual(lists.long.map((f) => [f.id, f.first, f.on]), [[CORE_ID, true, true], [shared.id, false, false]]);
  assert.deepEqual(lists.short.map((f) => [f.id, f.text, f.on]), [[SUMMARY_ID, 'planned Lisbon', true], [line.id, 'flight on Friday', false]]);

  const all = (await call('/memory')).body;
  assert.equal(all.long.find((f) => f.id === shared.id).offIn, 1);
  assert.deepEqual(all.chats.map((c) => [c.id, c.title, c.short.length]), [[chat.id, 'Trip', 2]]);

  const later = (await call(`/sessions/${chat.id}/memory`, { method: 'POST', body: { text: 'hotel booked' } })).body.fragment;
  assert.deepEqual((await call(`/sessions/${chat.id}/memory/order`, { method: 'PUT', body: { ids: [later.id, line.id] } })).body.ids, [later.id, line.id]);
  assert.equal((await call(`/sessions/${chat.id}/memory/order`, { method: 'PUT', body: { ids: [line.id] } })).status, 409);
  await call(`/sessions/${chat.id}/memory/${later.id}`, { method: 'DELETE' });
  const moved = await call(`/sessions/${chat.id}/memory/${line.id}/to-long`, { method: 'POST' });
  assert.equal(moved.status, 200);
  const after = (await call('/memory')).body;
  const longLine = after.long.find((f) => f.id === moved.body.fragment.id);
  assert.deepEqual([longLine.text, longLine.from, longLine.fromTitle], ['flight on Friday', chat.id, 'Trip']);
  assert.equal(after.chats[0].short.length, 1, 'gone from the chat');
  const copied = await call(`/sessions/${chat.id}/memory/${SUMMARY_ID}/to-long`, { method: 'POST' });
  assert.deepEqual([copied.status, copied.body.fragment.text], [200, 'planned Lisbon'], 'the summary is copied (D400)');
  assert.equal(agent.ctx.sessions.get(chat.id).shortMemory, 'planned Lisbon');
});

/* ---------- the tools ---------- */

function toolKit(t, store, session, { provider = { supportsTools: true } } = {}) {
  const ctx = { sessions: store, config: {}, live: { announceActivity: () => 1 } };
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls(ctx, { turn, sessionId: session.id, provider });
  const run = async (name, input = {}) => JSON.parse((await house.run(name, input)).content);
  const names = () => houseTools(ctx, store.get(session.id), { provider }).map((tool) => tool.name);
  return { ctx, run, names, events };
}

test('the tools: offered by default, change and remove only once there is a line to; none when the tick is off or delegated', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const { ctx, names } = toolKit(t, store, chat);
  const memory = (list) => list.filter((n) => n.endsWith('_memory'));
  assert.deepEqual(memory(names()), [LIST_MEMORY_TOOL, ADD_MEMORY_TOOL], 'on in a new chat');
  store.addShort(chat.id, { text: 'something' });
  assert.deepEqual(memory(names()), [LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL]);
  const update = houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true } }).find((x) => x.name === UPDATE_MEMORY_TOOL);
  assert.ok(!update.input_schema.properties.id.enum.includes(SUMMARY_ID) && !update.input_schema.properties.id.enum.includes(CORE_ID),
    'a first line is never offered to change');
  assert.deepEqual(memory(houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true }, delegated: true }).map((x) => x.name)), []);
  store.update(chat.id, { autoMemory: false });
  assert.deepEqual(memory(names()), []);
  const add = houseTools(ctx, { ...store.get(chat.id), autoMemory: true }, { provider: { supportsTools: true } }).find((x) => x.name === ADD_MEMORY_TOOL);
  assert.match(add.description, /Short-term \(the default\)[\s\S]*only when the user says the memory is for all chats/);
  assert.deepEqual(add.input_schema.properties.scope.enum, ['short', 'long']);
});

test('add_memory: short-term unless asked for long; long-term names its chat; refusals are answers', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const other = store.create();
  const { run, events } = toolKit(t, store, chat);

  const short = await run(ADD_MEMORY_TOOL, { text: 'prefers bullet points' });
  assert.deepEqual([short.status, short.scope], ['added', 'short']);
  assert.equal(store.memoryLists(chat.id).short.at(-1).by, 'model');
  assert.doesNotMatch(store.memoryFor(other.id).short, /bullet/, 'only this chat');
  assert.match(events.find((e) => e.type === 'tool_finished').note, /^Remembered in this chat · prefers bullet points/);

  const long = await run(ADD_MEMORY_TOOL, { text: 'the user is a nurse', scope: 'long' });
  assert.equal(long.scope, 'long');
  assert.match(store.memoryFor(other.id).long, /- the user is a nurse/, 'every chat');
  assert.equal(store.longList().at(-1).from, chat.id);

  assert.equal((await run(ADD_MEMORY_TOOL, { text: 'x', scope: 'everywhere' })).status, 'refused');
  assert.equal((await run(ADD_MEMORY_TOOL, { text: '  ' })).status, 'refused');
  store.update(chat.id, { autoMemory: false });
  assert.match((await run(ADD_MEMORY_TOOL, { text: 'x' })).detail, /switched off/);
});

test('add_memory: at most 1,000 lines a turn, across both lists (D401)', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const { run } = toolKit(t, store, chat);
  assert.equal(MEMORY_ADDS_PER_TURN, 1_000);
  for (let i = 0; i < MEMORY_ADDS_PER_TURN; i += 1) {
    assert.equal((await run(ADD_MEMORY_TOOL, { text: `line ${i}`, scope: i % 2 ? 'long' : 'short' })).status, 'added', `line ${i}`);
  }
  assert.match((await run(ADD_MEMORY_TOOL, { text: 'one more' })).detail, /At most 1000 memory lines in one turn/);
});

test('list, update and remove: either list, by id; the first lines are read, never changed', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  store.setLongMemory('the person wrote this');
  store.update(chat.id, { shortMemory: 'the summary' });
  const long = store.addLong({ text: 'shared' }).fragment;
  const short = store.addShort(chat.id, { text: 'mine' }).fragment;
  store.update(chat.id, { longOff: [long.id] });
  const { run } = toolKit(t, store, chat);

  const listed = await run(LIST_MEMORY_TOOL);
  assert.equal(listed.status, 'listed');
  assert.deepEqual(listed.long, [
    { id: CORE_ID, text: 'the person wrote this', first: true, on: true, by: 'you' },
    { id: long.id, text: 'shared', on: false, by: 'you' },
  ]);
  assert.deepEqual(listed.short.map((f) => [f.id, f.text, f.first ?? false]), [[SUMMARY_ID, 'the summary', true], [short.id, 'mine', false]]);

  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: long.id, text: 'shared, changed' })).scope, 'long');
  assert.equal(store.longList()[1].text, 'shared, changed');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: short.id, text: 'mine, changed' })).scope, 'short');
  for (const id of [CORE_ID, SUMMARY_ID]) {
    assert.equal((await run(UPDATE_MEMORY_TOOL, { id, text: 'x' })).status, 'refused', id);
    assert.equal((await run(REMOVE_MEMORY_TOOL, { id })).status, 'refused', id);
  }
  assert.equal(store.longMemory, 'the person wrote this');
  assert.equal(store.get(chat.id).shortMemory, 'the summary');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: 'f-000000000000', text: 'x' })).status, 'missing');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: short.id, text: '' })).status, 'refused');

  assert.equal((await run(REMOVE_MEMORY_TOOL, { id: short.id })).status, 'removed');
  assert.equal((await run(REMOVE_MEMORY_TOOL, { id: long.id })).status, 'removed');
  assert.deepEqual(store.longList().map((f) => f.id), [CORE_ID]);
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => f.id), [SUMMARY_ID]);
});

test('the prompt: long-term first line and ticked lines, then the summary and ticked short-term lines; what the tools are told', async (t) => {
  const { agent } = await withAgent(t);
  const provider = { name: 'stub', type: 'stub', model: 'stub-1', supportsTools: true, async *stream() { yield { type: 'done' }; } };
  agent.ctx.providers = { size: 1, default: provider, resolve: () => provider, list: () => [{ name: 'stub', type: 'stub', model: 'stub-1', ok: true, isDefault: true }] };
  const chat = agent.ctx.sessions.create();
  agent.ctx.sessions.setLongMemory('the user is Sam');
  const off = agent.ctx.sessions.addLong({ text: 'not here' }).fragment;
  agent.ctx.sessions.addLong({ text: 'likes tea' });
  agent.ctx.sessions.update(chat.id, { shortMemory: 'we planned a trip', longOff: [off.id] });
  agent.ctx.sessions.addShort(chat.id, { text: 'flight on Friday' });
  const res = await agent.fetch('/chat/preview', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', sessionId: chat.id, system: 'Mine.' }),
  });
  assert.equal(res.status, 200);
  const { system } = await res.json();
  assert.match(system, /## What AIDA remembers\n\nthe user is Sam\n- likes tea\n\n## Conversation so far\n\nwe planned a trip\n- flight on Friday/);
  assert.doesNotMatch(system, /not here/);
});
