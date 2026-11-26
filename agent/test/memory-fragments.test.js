import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { createSessionStore } from '../src/sessions/store.js';
import { readLong, listText, parseLabel, memoryLabel, SHORT_LINE_MAX, CORE_ID, SUMMARY_ID } from '../src/sessions/memory.js';
import { houseTools, createHouseCalls } from '../src/chat/house-tools.js';
import {
  LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL, TOGGLE_MEMORY_TOOL, MEMORY_ADDS_PER_TURN,
} from '../src/chat/memory-tools.js';

/**
 * Memory as lists of fragments (D399): long-term shared by every chat, each
 * line but the first ticked per chat; short-term per chat, its first line the
 * summary Compact writes; and four tools for the model to keep it.
 */

async function withHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-memory-'));
  // Retried: the store saves in the background, and on Windows a save still
  // holding a file makes the removal EPERM for a moment.
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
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
      { id: 'f-cccccccccccc', text: 'x'.repeat(20_000), by: 'someone' },
    ],
  });
  assert.deepEqual(read.map((f) => f.id), [CORE_ID, 'f-aaaaaaaaaaaa', 'f-cccccccccccc'], 'bad ids, bad text and repeats dropped');
  assert.deepEqual(read[1], { id: 'f-aaaaaaaaaaaa', n: 2, text: 'one', at: 7, by: 'model', from: 'c-x' }, 'a line from before D403 is numbered in order');
  assert.equal(read[2].text.length, 20_000, 'kept whole, not cut (D488)');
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
  const big = store.addLong({ text: 'x'.repeat(50_000) }).fragment;
  assert.equal(big.text.length, 50_000, 'no length limit (D488)');
  store.removeLong(big.id);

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
  // Past the old cap of 1,000 (D401) is what is being shown; 1,200 does that
  // without pushing this file past the suite's 15 s per-file timeout.
  for (let i = 0; i < 1_200; i += 1) {
    assert.ok(store.addLong({ text: `long ${i}` }).fragment, `long ${i}`);
    assert.ok(store.addShort(chat.id, { text: `short ${i}` }).fragment, `short ${i}`);
  }
  store.update(chat.id, { longOff: store.longList().slice(1, 1_101).map((f) => f.id) });
  assert.equal(store.get(chat.id).longOff.length, 1_100, 'ticks as many as there are');
  await store.flushAll();
  const again = createSessionStore({ home });
  assert.equal(again.longList().length, 1_201, 'the first line and every other, after a restart');
  assert.equal(again.memoryLists(chat.id).short.length, 1_201);
  assert.equal(again.memoryLists(chat.id).long.filter((f) => f.on).length, 101);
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
  assert.deepEqual(store.memoryFor(chat.id).short, 'we looked at C:\n- #smf2 use metric\n- #smf3 answer briefly');

  assert.equal(store.updateShort(chat.id, a.id, { on: false }).fragment.on, false);
  assert.deepEqual(store.memoryFor(chat.id).short, 'we looked at C:\n- #smf3 answer briefly', 'an unticked line is not sent');
  assert.equal(store.updateShort(chat.id, b.id, { text: 'answer in full' }).fragment.text, 'answer in full');
  assert.equal(store.updateShort(chat.id, b.id, {}).code, 'invalid');
  assert.equal(store.updateShort(chat.id, b.id, { on: 'yes' }).code, 'invalid');
  assert.equal(store.updateShort(chat.id, 'f-000000000000', { on: true }).code, 'missing');

  assert.equal(store.updateShort(chat.id, SUMMARY_ID, { on: false }).code, 'first_line');
  assert.equal(store.updateShort(chat.id, SUMMARY_ID, { text: 'edited summary' }).fragment.text, 'edited summary');
  assert.equal(store.updateShort(chat.id, SUMMARY_ID, { text: 's'.repeat(300_000) }).fragment.text.length, 300_000, 'the summary has no length limit (D488)');
  store.updateShort(chat.id, SUMMARY_ID, { text: 'edited summary' });
  assert.equal(store.get(chat.id).shortMemory, 'edited summary', 'the summary is the session\'s shortMemory');
  assert.equal(store.removeShort(chat.id, SUMMARY_ID).code, 'first_line');
  assert.equal(store.removeShort(chat.id, a.id).fragment.id, a.id);
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => f.id), [SUMMARY_ID, b.id]);

  // Compact rewrites the first line and leaves the others.
  store.update(chat.id, { shortMemory: 'a new summary' });
  assert.deepEqual(store.memoryFor(chat.id).short, 'a new summary\n- #smf3 answer in full');
});

test('a short-term line made long-term moves to the shared list, on everywhere, naming its chat; the summary is copied', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const other = store.create();
  const line = store.addShort(chat.id, { text: 'the user is in Lisbon', by: 'model' }).fragment;
  assert.deepEqual([store.shortToLong(chat.id, SUMMARY_ID).code, store.shortToLong(chat.id, SUMMARY_ID).error], ['invalid', 'The summary is empty; Compact writes it.'], 'no summary yet');
  // A summary longer than a model's line, as compaction summaries are (D400).
  const summary = `We planned the trip. ${'Details. '.repeat(2_500)}`.trim();
  assert.ok(summary.length > 20_000, 'past any short-term line: long-term takes it whole (D488)');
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
  assert.match(store.memoryFor(other.id).long, /- #lmf\d+ the user is in Lisbon/, 'and sent to every chat');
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
  assert.equal(store.memoryFor(b.id).long, 'always\n- #lmf2 tea');
  store.addLong({ text: 'later' });
  assert.equal(store.memoryFor(a.id).long, 'always\n- #lmf3 later', 'a new line is on until unticked');
  assert.deepEqual(store.longOffCounts(), new Map([[tea.id, 1]]));
  assert.deepEqual(store.memoryLists(a.id).long.map((f) => [f.first, f.on]), [[true, true], [false, false], [false, true]]);
  // A file edited by hand to tick the first line off still sends it.
  store.get(a.id).longOff = [CORE_ID, tea.id];
  assert.equal(store.memoryFor(a.id).long, 'always\n- #lmf3 later');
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
  assert.equal(again.memoryFor(old.id).long, 'from before\n- #lmf2 new shared line');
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
  assert.equal(store.memoryFor(chat.id).short, 'sum\n- #smf3 y\n- #smf2 x', 'sent in the new order, each keeping its number');
  assert.equal(store.memoryFor(chat.id).long, 'first\n- #lmf4 c\n- #lmf2 a\n- #lmf3 b');
  assert.equal(store.reorderShort(chat.id, [x.id]).code, 'stale');
  assert.equal(store.reorderShort('c-nothere-0000', []).code, 'missing');
});

test('numbers (D403): #lmfN and #smfN, first lines 1, kept through edits and reordering, never given twice', async (t) => {
  assert.deepEqual([parseLabel('#lmf12'), parseLabel(' SMF3 '), parseLabel('#smf0'), parseLabel('#lmf'), parseLabel('f-aaaaaaaaaaaa')],
    [{ scope: 'long', n: 12 }, { scope: 'short', n: 3 }, null, null, null]);
  assert.equal(memoryLabel('short', 4), '#smf4');

  const home = await withHome(t);
  const store = createSessionStore({ home });
  const chat = store.create();
  const [a, b, c] = ['a', 'b', 'c'].map((text) => store.addShort(chat.id, { text }).fragment);
  const labels = () => store.memoryLists(chat.id).short.map((f) => f.label);
  assert.deepEqual(labels(), ['#smf1', '#smf2', '#smf3', '#smf4']);
  store.removeShort(chat.id, c.id);
  store.updateShort(chat.id, a.id, { text: 'a, changed', on: false });
  store.reorderShort(chat.id, [b.id, a.id]);
  assert.deepEqual(labels(), ['#smf1', '#smf3', '#smf2'], 'each keeps its number');
  assert.equal(store.addShort(chat.id, { text: 'd' }).fragment.n, 5, 'the newest removed: its number is not given again');
  const x = store.addLong({ text: 'x' }).fragment;
  store.removeLong(x.id);
  assert.equal(store.addLong({ text: 'y' }).fragment.n, 3);
  const madeLong = store.shortToLong(chat.id, b.id).fragment;
  assert.equal(madeLong.n, 4, 'made long-term: the next long-term number');
  assert.equal(store.memoryLists(store.create().id).short[0].label, '#smf1', 'each chat numbers its own');
  // The newest of each removed before a restart: the numbers to give next are written down.
  store.removeLong(madeLong.id);
  const e = store.addShort(chat.id, { text: 'e' }).fragment;
  store.removeShort(chat.id, e.id);

  await store.flushAll();
  await store.flushMemory();
  const again = createSessionStore({ home });
  assert.deepEqual(again.memoryLists(chat.id).short.map((f) => f.label), ['#smf1', '#smf2', '#smf5']);
  assert.deepEqual(again.longList().map((f) => f.n), [1, 3]);
  assert.equal(again.addLong({ text: 'z' }).fragment.n, 5, 'the next long-term number is kept in memory.json');
  assert.equal(again.addShort(chat.id, { text: 'f' }).fragment.n, 7, 'and the next short-term one in the session');

  // Lines from before D403, and a number written twice by hand.
  const raw = again.get(chat.id);
  raw.shortFragments = [{ id: 'f-aaaaaaaaaaaa', text: 'p' }, { id: 'f-bbbbbbbbbbbb', n: 7, text: 'q' }, { id: 'f-cccccccccccc', n: 7, text: 'r' }];
  delete raw.shortNext;
  assert.deepEqual(again.memoryLists(chat.id).short.map((f) => f.label), ['#smf1', '#smf8', '#smf7', '#smf9']);
  assert.equal(again.addShort(chat.id, { text: 's' }).fragment.n, 10);
  assert.deepEqual(again.memoryLists(chat.id).short.map((f) => f.n), [1, 8, 7, 9, 10], 'and written down as they were read');
});

test('length (D488): a short-term line after the summary is at most 10,000, whoever writes it; long-term has no limit', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  assert.equal(SHORT_LINE_MAX, 10_000);
  const mine = store.addShort(chat.id, { text: 'x'.repeat(10_000) }).fragment;
  assert.equal(mine.text.length, 10_000);
  const over = store.addShort(chat.id, { text: 'x'.repeat(10_001) });
  assert.deepEqual([over.code, over.error], ['invalid', 'A short-term memory line is at most 10,000 characters; this is 10,001.']);
  assert.equal(store.updateShort(chat.id, mine.id, { text: 'w'.repeat(10_001) }).code, 'invalid', 'nor changed past it');
  assert.equal(store.updateShort(chat.id, mine.id, { text: 'w'.repeat(10_000) }).fragment.text.length, 10_000);
  const long = store.addLong({ text: 'x'.repeat(50_000) }).fragment;
  assert.equal(store.updateLong(long.id, { text: 'v'.repeat(60_000) }).fragment.text.length, 60_000);
  assert.equal(store.updateLong(CORE_ID, { text: 'c'.repeat(50_000) }).fragment.text.length, 50_000, '#lmf1 too');

  const { ctx, run } = toolKit(t, store, chat);
  const told = houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true } });
  const add = told.find((x) => x.name === ADD_MEMORY_TOOL);
  assert.match(add.description, /from the next one on, so keep lines to what is needed\.$/);
  assert.equal(add.input_schema.properties.text.description, 'What to remember. A short-term line is at most 10000 characters; a long-term one has no limit.');
  assert.equal(told.find((x) => x.name === UPDATE_MEMORY_TOOL).input_schema.properties.text.description,
    'Its new text. A short-term line after #smf1 is at most 10000 characters; the rest have no limit.');
  assert.match((await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(10_001) })).detail, /at most 10,000 characters; this is 10,001/);
  const line = await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(10_000) });
  assert.equal(line.status, 'added', 'the model writes as long a line as the person');
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: line.id, text: 'z'.repeat(10_001) })).detail, /at most 10,000/);
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: line.id, text: 'z'.repeat(10_000) })).status, 'updated');
  const shared = await run(ADD_MEMORY_TOOL, { text: 'y'.repeat(50_000), scope: 'long' });
  assert.equal(shared.status, 'added', 'long-term from the model: no limit');
  assert.equal(store.longList().at(-1).text.length, 50_000, 'kept whole');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: shared.id, text: 'u'.repeat(60_000) })).status, 'updated');
  assert.equal(store.longList().at(-1).text.length, 60_000);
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
  // #smf1 is Compact's and Refine's (D488): not edited here; the other lines are.
  assert.equal((await call(`/sessions/${chat.id}/memory/${SUMMARY_ID}`, { method: 'PATCH', body: { on: false } })).body.detail, 'The first line of short-term memory is always sent.', 'its tick: the store\'s own reason');
  const edit = await call(`/sessions/${chat.id}/memory/${SUMMARY_ID}`, { method: 'PATCH', body: { text: 'by hand' } });
  assert.deepEqual([edit.status, edit.body.error, edit.body.detail], [409, 'first_line', '#smf1 is the summary Compact writes; ask the model to rewrite it with Refine.']);
  assert.equal(agent.ctx.sessions.get(chat.id).shortMemory, 'planned Lisbon');
  assert.equal((await call(`/sessions/${chat.id}/memory/${line.id}`, { method: 'PATCH', body: { text: 'flight on Friday' } })).body.fragment.text, 'flight on Friday');
  // Compact's save: any length.
  assert.equal((await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { shortMemory: 'p'.repeat(300_000) } })).status, 200);
  assert.equal(agent.ctx.sessions.get(chat.id).shortMemory.length, 300_000);
  agent.ctx.sessions.update(chat.id, { shortMemory: 'planned Lisbon' });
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
  assert.deepEqual(lists.long.map((f) => [f.id, f.label, f.first, f.on]), [[CORE_ID, '#lmf1', true, true], [shared.id, '#lmf2', false, false]]);
  assert.deepEqual(lists.short.map((f) => [f.id, f.label, f.text, f.on]), [[SUMMARY_ID, '#smf1', 'planned Lisbon', true], [line.id, '#smf2', 'flight on Friday', false]]);

  const all = (await call('/memory')).body;
  assert.equal(all.long.find((f) => f.id === shared.id).offIn, 1);
  assert.deepEqual(all.long.map((f) => f.label), ['#lmf1', '#lmf2'], 'Manage names each line too (D403)');
  assert.deepEqual(all.chats.map((c) => [c.id, c.title, c.short.map((f) => f.label)]), [[chat.id, 'Trip', ['#smf1', '#smf2']]]);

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

function toolKit(t, store, session, { provider = { supportsTools: true }, asked } = {}) {
  const ctx = { sessions: store, config: {}, live: { announceActivity: () => 1 } };
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls(ctx, { turn, sessionId: session.id, provider, ...(asked ? { asked } : {}) });
  const run = async (name, input = {}) => JSON.parse((await house.run(name, input)).content);
  const names = () => houseTools(ctx, store.get(session.id), { provider }).map((tool) => tool.name);
  return { ctx, run, names, events };
}

test('the tools: all offered by default, before there is a line to change (D462); none when the tick is off or delegated', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const { ctx, names } = toolKit(t, store, chat);
  const memory = (list) => list.filter((n) => n.endsWith('_memory'));
  const all = [LIST_MEMORY_TOOL, ADD_MEMORY_TOOL, UPDATE_MEMORY_TOOL, REMOVE_MEMORY_TOOL, TOGGLE_MEMORY_TOOL];
  // Every one from the start (D462): a first line added changes no tool, so
  // the conversation's cached head stays as it was.
  assert.deepEqual(memory(names()), all, 'on in a new chat');
  store.addShort(chat.id, { text: 'something' });
  assert.deepEqual(memory(names()), all);
  const update = houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true } }).find((x) => x.name === UPDATE_MEMORY_TOOL);
  assert.equal(update.input_schema.properties.id.enum, undefined, 'an id as text, with no list in the schema to move');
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
  assert.deepEqual([short.status, short.scope, short.id], ['added', 'short', '#smf2']);
  assert.equal(store.memoryLists(chat.id).short.at(-1).by, 'model');
  assert.doesNotMatch(store.memoryFor(other.id).short, /bullet/, 'only this chat');
  assert.match(events.find((e) => e.type === 'tool_finished').note, /^Remembered #smf2 in this chat · prefers bullet points/);

  const long = await run(ADD_MEMORY_TOOL, { text: 'the user is a nurse', scope: 'long' });
  assert.deepEqual([long.scope, long.id], ['long', '#lmf2']);
  assert.match(store.memoryFor(other.id).long, /- #lmf2 the user is a nurse/, 'every chat');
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

test('list, update and remove: either list, by its #lmfN or #smfN; the first lines are read, never changed', async (t) => {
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
    { id: '#lmf1', text: 'the person wrote this', first: true, on: true, by: 'you' },
    { id: '#lmf2', text: 'shared', on: false, by: 'you' },
  ]);
  assert.deepEqual(listed.short.map((f) => [f.id, f.text, f.first ?? false]), [['#smf1', 'the summary', true], ['#smf2', 'mine', false]]);

  const changed = await run(UPDATE_MEMORY_TOOL, { id: '#lmf2', text: 'shared, changed' });
  assert.deepEqual([changed.scope, changed.id], ['long', '#lmf2']);
  assert.equal(store.longList()[1].text, 'shared, changed');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: ' SMF2 ', text: 'mine, changed' })).scope, 'short', 'without the # and in any case');
  assert.equal(store.memoryLists(chat.id).short[1].text, 'mine, changed');
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: '#lmf1', text: 'x' })).detail, /^#lmf1, the first line/);
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: 'x' })).detail, /^#smf1 is the summary Compact writes; it is rewritten only when the user asks/, 'not asked (D484)');
  for (const id of ['#lmf1', '#smf1']) assert.equal((await run(REMOVE_MEMORY_TOOL, { id })).status, 'refused', id);
  assert.equal(store.longMemory, 'the person wrote this');
  assert.equal(store.get(chat.id).shortMemory, 'the summary');
  for (const id of ['#smf9', '#lmf3', short.id, CORE_ID, SUMMARY_ID, '#xmf2']) {
    assert.equal((await run(UPDATE_MEMORY_TOOL, { id, text: 'x' })).status, 'missing', `${id}: lines are named by number only`);
  }
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf2', text: '' })).status, 'refused');

  assert.equal((await run(REMOVE_MEMORY_TOOL, { id: '#smf2' })).status, 'removed');
  assert.equal((await run(REMOVE_MEMORY_TOOL, { id: '#lmf2' })).status, 'removed');
  assert.deepEqual(store.longList().map((f) => f.id), [CORE_ID]);
  assert.deepEqual(store.memoryLists(chat.id).short.map((f) => f.id), [SUMMARY_ID]);
});

test('update_memory on #smf1 (D484): only when this turn names it; the whole summary, any length (D488); #lmf1 never', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  store.setLongMemory('the person wrote this');
  store.update(chat.id, { shortMemory: 'the summary' });
  let said = 'refine #smf1 and #lmf1, please';
  let announced = 0;
  const { ctx, run, events } = toolKit(t, store, chat, { asked: () => said });
  ctx.live.announceActivity = (id, what) => { if (id === chat.id && what === 'memory') announced += 1; };

  const done = await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: '  a shorter summary\n' });
  assert.deepEqual([done.status, done.id, done.scope], ['updated', '#smf1', 'short']);
  assert.equal(store.get(chat.id).shortMemory, 'a shorter summary', 'trimmed');
  assert.equal(announced, 1, 'the Memory tab is told');
  assert.match(events.filter((e) => e.type === 'tool_finished').at(-1).note, /^Refined #smf1 · a shorter summary/);
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: '#lmf1', text: 'x' })).detail, /^#lmf1, the first line/, 'named, still the person\'s');
  assert.equal(store.longMemory, 'the person wrote this');
  assert.equal((await run(REMOVE_MEMORY_TOOL, { id: '#smf1' })).status, 'refused', 'never removed');
  assert.equal((await run(TOGGLE_MEMORY_TOOL, { id: '#smf1', on: false })).status, 'refused', 'never ticked off');
  assert.match((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: '   ' })).detail, /cannot be empty/);
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf1' })).status, 'refused', 'no text');

  // Any length (D488): past a short-term line's 10,000, and longer than it was.
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: 'x'.repeat(SHORT_LINE_MAX + 1) })).status, 'updated');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: 'z'.repeat(9_000) })).status, 'updated');
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: 'z'.repeat(300_000) })).status, 'updated');
  assert.equal(store.get(chat.id).shortMemory.length, 300_000);
  store.update(chat.id, { shortMemory: 'z'.repeat(9_000) });

  said = 'make it shorter';
  assert.equal((await run(UPDATE_MEMORY_TOOL, { id: '#smf1', text: 'not asked' })).status, 'refused');
  assert.equal(store.get(chat.id).shortMemory, 'z'.repeat(9_000));

  const update = houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true } }).find((x) => x.name === UPDATE_MEMORY_TOOL);
  assert.match(update.description, /#lmf1, the first long-term line, cannot be changed\. #smf1 is the summary Compact writes: rewrite it only when the user's message names it/);
});

test('toggle_memory (D448): a short-term line ticked off and on, this chat only; long-term and the summary refused', async (t) => {
  const store = createSessionStore({ home: await withHome(t) });
  const chat = store.create();
  const other = store.create();
  const { ctx, run, names, events } = toolKit(t, store, chat);
  const memory = (list) => list.filter((n) => n.endsWith('_memory'));
  store.update(chat.id, { shortMemory: 'the summary' });
  store.addLong({ text: 'shared' });
  assert.ok(names().includes(TOGGLE_MEMORY_TOOL), 'offered from the start (D462)');
  store.addShort(chat.id, { text: 'call Ann at five' });
  store.addShort(other.id, { text: 'the other chat' });
  const offered = houseTools(ctx, store.get(chat.id), { provider: { supportsTools: true } }).find((x) => x.name === TOGGLE_MEMORY_TOOL);
  assert.equal(offered.input_schema.properties.id.enum, undefined, 'no list in the schema; the call refuses what it cannot tick');
  assert.deepEqual(offered.input_schema.required, ['id', 'on']);
  assert.match(offered.description, /Short-term lines only/);

  const off = await run(TOGGLE_MEMORY_TOOL, { id: '#smf2', on: false });
  assert.deepEqual([off.status, off.id], ['off', '#smf2']);
  assert.equal(store.memoryLists(chat.id).short[1].on, false);
  assert.doesNotMatch(store.memoryFor(chat.id).short, /Ann/, 'no longer sent');
  assert.equal(store.memoryLists(chat.id).short[1].text, 'call Ann at five', 'kept');
  assert.match(store.memoryFor(other.id).short, /the other chat/, 'another chat as it was');
  assert.equal((await run(LIST_MEMORY_TOOL)).short[1].on, false, 'list_memory shows the tick');
  assert.match(events.filter((e) => e.type === 'tool_finished').at(-2).note, /^Ticked #smf2 off · call Ann at five/);

  const on = await run(TOGGLE_MEMORY_TOOL, { id: 'smf2', on: true });
  assert.equal(on.status, 'on');
  assert.match(store.memoryFor(chat.id).short, /- #smf2 call Ann at five/);

  assert.match((await run(TOGGLE_MEMORY_TOOL, { id: '#lmf2', on: false })).detail, /long-term; only short-term lines/);
  assert.equal(store.memoryLists(chat.id).long[1].on, true, 'a long-term tick is not the model\'s');
  assert.match((await run(TOGGLE_MEMORY_TOOL, { id: '#smf1', on: false })).detail, /the summary, is always sent/);
  assert.equal((await run(TOGGLE_MEMORY_TOOL, { id: '#smf9', on: false })).status, 'missing');
  assert.match((await run(TOGGLE_MEMORY_TOOL, { id: '#smf2', on: 'no' })).detail, /true or false/);
  assert.equal((await run(TOGGLE_MEMORY_TOOL, { id: '#smf2' })).status, 'refused', 'no `on`');
  assert.equal(store.memoryLists(chat.id).short[1].on, true, 'nothing refused changed the tick');

  store.update(chat.id, { autoMemory: false });
  assert.deepEqual(memory(names()), []);
  assert.match((await run(TOGGLE_MEMORY_TOOL, { id: '#smf2', on: false })).detail, /switched off/);
  assert.equal(store.memoryLists(chat.id).short[1].on, true);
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
  assert.match(system, /## What AIDA remembers\n\nthe user is Sam\n- #lmf3 likes tea\n\n## Conversation so far\n\nwe planned a trip\n- #smf2 flight on Friday/);
  assert.doesNotMatch(system, /not here/);
});
