import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionStore } from '../src/sessions/store.js';
import { appendMoved, movedPath, readMoved } from '../src/sessions/moved.js';
import { moveOlder, moveOlderAll } from '../src/chat/move-older.js';
import { createCompactions } from '../src/chat/compactions.js';
import { liveTail, wireMessages } from '../src/chat/wire.js';
import { spentOf } from '../src/routes/manage.js';
import { shownRecord } from '../src/chat/show.js';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * D583: past 32 transcript compactions, every one but the newest 16 has its
 * messages moved to `.aida/conversation/<c-id>.jsonl`. The records stay in
 * the `.json`, marked; what a turn sends is unchanged; a save cannot bring
 * the messages back; Load reads them again.
 */

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-jsonl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/**
 * A conversation of `n` transcript compactions, each covering two lines (a
 * question and its reply, the reply with spend), then `tail` live lines.
 * `extra` adds to each compaction's record by its number.
 */
function compacted(n, { tail = 2, extra = () => ({}), aside = null, kagy = null } = {}) {
  const messages = [];
  const compactions = [];
  let at = 1_000;
  let previous = null;
  for (let i = 1; i <= n; i += 1) {
    const q = { id: `m-${i}q`, role: 'user', content: `question ${i}`, at: at += 1 };
    const r = { id: `m-${i}r`, role: 'assistant', content: `answer ${i}`, at: at += 1, spend: { in: 10, out: 5, cost: { usd: 0.01 } } };
    const covers = [q.id, r.id];
    messages.push(q, r);
    if (aside === i) {
      const a = { id: `m-${i}a`, role: 'assistant', content: `aside ${i}`, aside: true, at: at += 1 };
      messages.push(a);
      covers.push(a.id);
    }
    const id = kagy === i ? `kagy-${i}` : `k-${i}`;
    compactions.push({ id, at: at += 1, covers, previous, summary: `summary ${i}`, provider: 'sum', ...extra(i) });
    previous = id;
  }
  for (let j = 1; j <= tail; j += 1) messages.push({ id: `m-live${j}`, role: j % 2 ? 'user' : 'assistant', content: `live ${j}`, at: at += 1 });
  return { messages, compactions };
}

function storeWith(home, n, options) {
  const store = createSessionStore({ home });
  const s = store.create({ title: 'Long one' });
  store.update(s.id, compacted(n, options));
  return { store, id: s.id };
}

test('32 transcript compactions: nothing moves, no file is made', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 32);
  assert.equal(await store.moveCompacted(id), null);
  assert.equal(existsSync(movedPath(home, id)), false);
  assert.equal(store.get(id).messages.length, 66);
  await store.flushAll();
});

test('33: the oldest 17 move to the .jsonl in order, all 33 records stay and 17 are marked; what is sent is unchanged', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33, { aside: 3 });
  const before = store.get(id);
  const sentBefore = JSON.stringify(wireMessages(before));
  const tailBefore = liveTail(before).map((m) => m.id);
  const countBefore = store.list().find((s) => s.id === id).messageCount;
  const spentBefore = spentOf(before);

  const moved = await store.moveCompacted(id, { now: 5_000 });
  assert.equal(moved.records, 17);
  assert.equal(moved.lines, 35, '17 × 2 and one aside');

  const lines = readMoved(home, id);
  assert.deepEqual(lines.map((m) => m.id).slice(0, 7), ['m-1q', 'm-1r', 'm-2q', 'm-2r', 'm-3q', 'm-3r', 'm-3a']);
  assert.equal(lines.at(-1).id, 'm-17r');

  const after = store.get(id);
  assert.equal(after.compactions.length, 33);
  const marked = after.compactions.filter((g) => g.moved);
  assert.deepEqual(marked.map((g) => g.id), Array.from({ length: 17 }, (_, i) => `k-${i + 1}`));
  assert.deepEqual(after.compactions[2].moved, {
    to: 'jsonl', at: 5_000, count: 3, chat: 2, spend: { in: 10, out: 5, total: 15, replies: 1, cost: { usd: 0.01 } },
  });
  assert.equal(after.compactions[2].covers.length, 3, 'covers kept');
  assert.equal(after.compactions[2].summary, 'summary 3', 'summary kept');
  assert.equal(after.messages[0].id, 'm-18q');
  assert.equal(after.messages.length, 66 + 1 + 2 - 35);

  assert.equal(JSON.stringify(wireMessages(after)), sentBefore, 'what a turn sends is the same');
  assert.deepEqual(liveTail(after).map((m) => m.id), tailBefore);
  assert.equal(store.list().find((s) => s.id === id).messageCount, countBefore, 'the count keeps the moved chat lines');
  assert.deepEqual(spentOf(after), spentBefore, 'spend keeps counting them');

  // On the disk: the .json without them, the backup with them, once.
  await store.flushAll();
  const disk = JSON.parse(readFileSync(join(home, 'sessions', `${id}.json`), 'utf8'));
  assert.equal(disk.messages.length, 34);
  assert.equal(disk.compactions.filter((g) => g.moved).length, 17);
  const backups = readdirSync(join(home, 'sessions')).filter((n) => n.startsWith('backup-'));
  assert.equal(backups.length, 1);
  const backup = JSON.parse(readFileSync(join(home, 'sessions', backups[0], `${id}.json`), 'utf8'));
  assert.equal(backup.messages.length, 69, 'the backup has them whole');

  // A fresh store reads the folder and does not take the backup for a conversation.
  const again = createSessionStore({ home });
  assert.equal(again.size, 1);
  assert.equal(again.get(id).messages.length, 34);
});

test('a second move adds below the first; the backup is made once', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33);
  await store.moveCompacted(id);
  // Two more compactions: 35, so 19 are due and 2 are new.
  const now = store.get(id);
  const more = compacted(35);
  store.update(id, {
    messages: [...now.messages.slice(0, -2), ...more.messages.slice(66)],
    compactions: [...now.compactions, ...more.compactions.slice(33)],
  });
  const moved = await store.moveCompacted(id);
  assert.equal(moved.records, 2);
  const ids = readMoved(home, id).map((m) => m.id);
  assert.equal(ids.length, 38);
  assert.deepEqual(ids.slice(34), ['m-18q', 'm-18r', 'm-19q', 'm-19r']);
  assert.equal(new Set(ids).size, ids.length, 'none twice');
  await store.flushAll();
  const backups = readdirSync(join(home, 'sessions')).filter((n) => n.startsWith('backup-'));
  assert.equal(backups.length, 1);
});

test('a crash between the two writes: the next move writes none twice', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33);
  // As if the lines reached the .jsonl and the .json was never saved.
  const first = store.get(id).messages.slice(0, 10);
  appendMoved(home, id, first);
  const moved = await store.moveCompacted(id);
  assert.equal(moved.lines, 34);
  const ids = readMoved(home, id).map((m) => m.id);
  assert.equal(ids.length, 34);
  assert.equal(new Set(ids).size, 34);
  assert.equal(store.get(id).compactions.filter((g) => g.moved).length, 17);
  await store.flushAll();
});

test('run records are not counted or moved; agy\'s kagy- records are counted', async (t) => {
  const home = tempHome(t);
  const store = createSessionStore({ home });
  const s = store.create({});
  const base = compacted(32);
  const runs = Array.from({ length: 5 }, (_, i) => ({ id: `k-run${i}`, kind: 'run', at: 9_000 + i, summary: `run ${i}` }));
  store.update(s.id, { messages: base.messages, compactions: [...base.compactions, ...runs] });
  assert.equal(await store.moveCompacted(s.id), null, '32 transcript + 5 run records is not over 32');

  const { store: two, id } = storeWith(tempHome(t), 33, { kagy: 2 });
  const moved = await two.moveCompacted(id);
  assert.equal(moved.records, 17);
  assert.ok(two.get(id).compactions.find((g) => g.id === 'kagy-2').moved);

  // Run records are left exactly as they were.
  const withRuns = compacted(33);
  store.update(s.id, { messages: withRuns.messages, compactions: [...withRuns.compactions, ...runs] });
  await store.moveCompacted(s.id);
  for (const r of store.get(s.id).compactions.filter((g) => g.kind === 'run')) assert.equal(r.moved, undefined);
  await store.flushAll();
  await two.flushAll();
});

test('a line removed earlier: count is what moved, less than covers.length', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33);
  const s = store.get(id);
  store.update(id, { messages: s.messages.filter((m) => m.id !== 'm-2r') });
  await store.moveCompacted(id);
  const g = store.get(id).compactions.find((x) => x.id === 'k-2');
  assert.equal(g.covers.length, 2);
  assert.equal(g.moved.count, 1);
  assert.equal(g.moved.chat, 1);
  assert.equal(g.moved.spend.total, 0);
  await store.flushAll();
});

test('a deleted conversation is not checked', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 40);
  store.hide(id);
  assert.equal(await store.moveCompacted(id), null);
  assert.equal(existsSync(movedPath(home, id)), false);
  await store.flushAll();
});

test('a stale save cannot bring moved messages back or take the marks off', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33);
  const stale = JSON.parse(JSON.stringify(store.get(id)));
  await store.moveCompacted(id);
  const at = store.get(id).at;

  // The panel's whole save from before the move: every message, no marks.
  store.update(id, { messages: stale.messages, compactions: stale.compactions });
  const after = store.get(id);
  assert.equal(after.messages.length, 34, 'moved lines dropped');
  assert.equal(after.compactions.filter((g) => g.moved).length, 17, 'marks kept');
  assert.equal(after.at, at, 'nothing changed, so the timecode did not move');

  // A save that left the moved records out entirely keeps them, at the front.
  store.update(id, { compactions: after.compactions.filter((g) => !g.moved) });
  const kept = store.get(id).compactions;
  assert.equal(kept.length, 33);
  assert.deepEqual(kept.slice(0, 17).map((g) => g.id), after.compactions.slice(0, 17).map((g) => g.id));

  // A new line from that stale panel is still taken.
  store.update(id, { messages: [...stale.messages, { id: 'm-new', role: 'user', content: 'still here', at: 99_999 }] });
  assert.equal(store.get(id).messages.at(-1).id, 'm-new');
  assert.equal(store.get(id).messages.length, 35);
  await store.flushAll();
});

test('the lock: a conversation compacting is left alone; the move announces', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33);
  const told = [];
  const ctx = { sessions: store, compactions: createCompactions(), live: { announce: (sid, at, who) => told.push({ sid, at, who }) } };
  const held = ctx.compactions.start('c-x', { sessionId: id });
  assert.equal(await moveOlder(ctx, id), null);
  ctx.compactions.done(held);
  const moved = await moveOlder(ctx, id);
  assert.equal(moved.records, 17);
  assert.deepEqual(told, [{ sid: id, at: store.get(id).at, who: null }]);
  assert.equal(ctx.compactions.busy(id), false, 'the lock let go');
  assert.equal(await moveOlderAll(ctx), 0, 'nothing more to move');
  await store.flushAll();
});

test('a shown file in a moved message still opens its record', async (t) => {
  const home = tempHome(t);
  const { store, id } = storeWith(home, 33, {});
  const s = store.get(id);
  const shown = { path: 'C:/work/plan.pdf', real: 'C:/work/plan.pdf', kind: 'pdf' };
  store.update(id, { messages: s.messages.map((m) => (m.id === 'm-1r' ? { ...m, tools: [{ id: 't-1', shown: { files: [shown] } }] } : m)) });
  await store.moveCompacted(id);
  assert.deepEqual(shownRecord({ sessions: store }, id, 'C:/work/plan.pdf'), shown);
  await store.flushAll();
});

/* ---------- through the agent ---------- */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const call = async (agent, method, path, body) => {
  const res = await agent.fetch(path, { method, headers: auth(agent), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

test('Load: the route returns a moved record\'s messages in order, pictures as links that open; nothing for an unmoved one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const store = agent.ctx.sessions;
  // Untitled, so the save names it from a first line that has a picture (D590).
  const s = store.create();
  const data = compacted(33);
  data.messages[0].content = [{ type: 'image', mediaType: 'image/png', data: PNG }, { type: 'text', text: 'what is this' }];
  store.update(s.id, data);
  await moveOlder(agent.ctx, s.id);

  const loaded = await call(agent, 'GET', `/sessions/${s.id}/moved/k-1`);
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.body.messages.map((m) => m.id), ['m-1q', 'm-1r']);
  const part = loaded.body.messages[0].content[0];
  assert.equal(part.data, undefined, 'a link, not the picture');
  assert.equal(typeof part.ref, 'string');
  const picture = await call(agent, 'GET', `/sessions/${s.id}/pictures/${part.ref}`);
  assert.equal(picture.status, 200);
  assert.equal(picture.body.data, PNG, 'found in the .jsonl');

  assert.equal((await call(agent, 'GET', `/sessions/${s.id}/moved/k-20`)).status, 404, 'not moved');
  const other = store.create({});
  assert.equal((await call(agent, 'GET', `/sessions/${other.id}/moved/k-1`)).status, 404, 'another conversation');
  assert.equal((await call(agent, 'GET', `/sessions/${s.id}/moved/not-a-kid`)).status, 400);
});

test('Branch: moved records kept, the .jsonl copied', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const store = agent.ctx.sessions;
  const s = store.create({});
  store.update(s.id, compacted(33));
  await moveOlder(agent.ctx, s.id);
  const source = store.get(s.id);
  const created = await call(agent, 'POST', '/sessions', {});
  const saved = await call(agent, 'PATCH', `/sessions/${created.body.id}`, {
    messages: source.messages.slice(0, 4),
    compactions: source.compactions.filter((g) => g.moved),
    movedFrom: s.id,
    picturesFrom: s.id,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.compactions.filter((g) => g.moved).length, 17);
  assert.deepEqual(readMoved(agent.ctx.config.home, created.body.id).map((m) => m.id), readMoved(agent.ctx.config.home, s.id).map((m) => m.id));
  const loaded = await call(agent, 'GET', `/sessions/${created.body.id}/moved/k-3`);
  assert.deepEqual(loaded.body.messages.map((m) => m.id), ['m-3q', 'm-3r']);
  assert.equal((await call(agent, 'PATCH', `/sessions/${created.body.id}`, { movedFrom: '../x' })).status, 400);
});

test('Compact on a conversation of 32 makes 33, and its messages move once the whole compaction is done', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const provider = {
    name: 'sum', type: 'stub', model: 'sum-1', supportsTools: false,
    async *stream() { yield { type: 'text', text: 'summary 33' }; yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: provider,
    resolve: (name) => { if (name && name !== 'sum') throw new ProviderError('unknown_provider', 'no'); return provider; },
    list: () => [{ name: 'sum', type: 'stub', model: 'sum-1', ok: true, isDefault: true }],
  };
  const told = [];
  agent.ctx.live.announce = (id, at) => { told.push(at); return 1; };
  const store = agent.ctx.sessions;
  const s = store.create({});
  store.update(s.id, { ...compacted(32, { tail: 4 }), provider: 'sum', model: 'sum-1' });
  const res = await call(agent, 'POST', `/sessions/${s.id}/compact`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = store.get(s.id);
  assert.equal(after.compactions.length, 33);
  assert.equal(after.compactions.filter((g) => g.moved).length, 17);
  assert.equal(readMoved(agent.ctx.config.home, s.id).length, 34);
  assert.equal(told.at(-1), after.at, 'the panels are told of the move');
  assert.equal(agent.ctx.compactions.busy(s.id), false);
});

test('Manage → Files: an upload only a moved message names still says which conversation uses it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const store = agent.ctx.sessions;
  const s = store.create({ title: 'Has the file' });
  const data = compacted(33);
  data.messages[0].content = 'see uploads/u-abc123-report.pdf';
  store.update(s.id, data);
  await moveOlder(agent.ctx, s.id);
  assert.equal(JSON.stringify(store.get(s.id).messages).includes('u-abc123'), false);
  assert.equal(JSON.stringify(store.allMovedLines(s.id)).includes('u-abc123'), true);
});
