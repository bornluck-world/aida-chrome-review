import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWriter } from '../src/sessions/writer.js';
import { createSessionStore } from '../src/sessions/store.js';

/**
 * The write queue, which exists because the conversation store stopped
 * blocking the event loop and had to buy back what being synchronous gave it
 * for free — serialization and a file that is never half-written.
 */

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-writer-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a burst of writes collapses to far fewer, and the last state is the one on disk', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const path = join(dir, 'c-burst-0001.json');

    let produced = 0;
    const waits = [];
    for (let i = 1; i <= 200; i += 1) {
      const state = { n: i };
      waits.push(writer.write(path, () => {
        produced += 1;
        return JSON.stringify(state);
      }));
    }
    await Promise.all(waits);
    await writer.flush(path);

    assert.equal(JSON.parse(readFileSync(path, 'utf8')).n, 200,
      'the newest state supersedes the ones queued behind it, rather than being appended to them');
    // The coalescing is the point, not an optimisation: 200 whole-transcript
    // writes is the stall this replaced. One in flight plus one queued is the
    // shape, so the count is small and bounded, not proportional to the burst.
    assert.ok(produced < 20, `expected a handful of writes for 200 saves, got ${produced}`);
    assert.equal(writer.idle, true, 'nothing left queued or in flight');
  });
});

test('every caller in a coalesced burst is answered, including the ones that did not win', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const path = join(dir, 'c-waiters-001.json');
    // A waiter dropped here would hang a `flush` forever rather than fail it,
    // which is the failure mode worth a test of its own.
    const settled = [];
    const waits = [];
    for (let i = 0; i < 50; i += 1) {
      const mine = i;
      waits.push(writer.write(path, () => JSON.stringify({ i: mine })).then(() => settled.push(mine)));
    }
    await Promise.all(waits);
    assert.equal(settled.length, 50);
  });
});

test('flush resolves only once the rename has happened', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const path = join(dir, 'c-flush-0001.json');
    writer.write(path, () => JSON.stringify({ n: 7 }));
    // Deliberately not awaiting the write itself — `flush` is what the route
    // waits on, and it has to mean the same thing.
    await writer.flush(path);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).n, 7);
  });
});

test('the write is atomic: a temporary is used and never left behind', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const path = join(dir, 'c-atomic-001.json');
    await writer.write(path, () => JSON.stringify({ n: 1 }));
    await writer.flush(path);
    assert.deepEqual(readdirSync(dir), ['c-atomic-001.json'],
      'the temporary is renamed onto the target, not left beside it');
  });
});

test('a temporary left by a killed process is not read as a conversation', async () => {
  await withDir(async (dir) => {
    const sessions = join(dir, 'sessions');
    const store = createSessionStore({ home: dir });
    const kept = store.create({ title: 'real' });
    await store.flushAll();

    // What a `kill -9` between the write and the rename leaves behind.
    writeFileSync(join(sessions, `${kept.id}.json.999.1.tmp`), '{ half written', 'utf8');

    const restarted = createSessionStore({ home: dir });
    assert.equal(restarted.size, 1, 'the leftover is invisible, not an unreadable session');
    assert.equal(restarted.get(kept.id).title, 'real');
  });
});

test('a write that cannot land is raised by flush, not thrown at nobody', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    // A directory that is not there: the write fails at the temporary.
    const path = join(dir, 'missing', 'c-nodir-00001.json');

    // `write` resolves. It has to: `create`, `update` and `hide` all fire and
    // forget, and a rejecting promise nobody awaits is a process exit.
    await assert.doesNotReject(() => writer.write(path, () => '{}'));
    // The error is kept for whoever waits, which is the route that saves.
    await assert.rejects(() => writer.flush(path), /ENOENT/);
    // Raised once — a later flush is about later writes.
    await assert.doesNotReject(() => writer.flush(path));
  });
});

test('a failed write does not wedge the queue for the next one', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const path = join(dir, 'c-wedge-0001.json');

    await writer.write(path, () => { throw new Error('produce failed'); });
    await assert.rejects(() => writer.flush(path), /produce failed/);

    // The shape that actually deadlocked an earlier version of this: the
    // caller learns of the failure and writes again from the handler, while
    // the drain that failed has not yet cleared its own bookkeeping.
    await writer.write(path, () => JSON.stringify({ n: 'after' }));
    await writer.flush(path);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).n, 'after');
  });
});

test('two conversations are written independently, not behind one another', async () => {
  await withDir(async (dir) => {
    const writer = createWriter();
    const a = join(dir, 'c-aaa-0001.json');
    const b = join(dir, 'c-bbb-0001.json');
    await Promise.all([
      writer.write(a, () => JSON.stringify({ which: 'a' })),
      writer.write(b, () => JSON.stringify({ which: 'b' })),
    ]);
    await writer.flushAll();
    assert.equal(JSON.parse(readFileSync(a, 'utf8')).which, 'a');
    assert.equal(JSON.parse(readFileSync(b, 'utf8')).which, 'b');
  });
});

test('a queued write serialises the conversation as it is then, and a reload does not replace it meanwhile', async () => {
  await withDir(async (dir) => {
    const store = createSessionStore({ home: dir });
    const s = store.create({ title: 'first' });
    await store.flushAll();
    const file = join(dir, 'sessions', `${s.id}.json`);

    // Two saves back to back: the first is written straight away, the second
    // waits behind it. That second one is the interesting case — everything
    // below happens before it gets its turn.
    store.update(s.id, { shortMemory: 'one' });
    store.update(s.id, { shortMemory: 'two' });

    // Meanwhile the file is edited by hand and the conversation is opened.
    // With a write still pending, memory is newer than the file, so the
    // reload leaves it standing (D288): reading the file back here is what
    // used to lose a turn's reply. The hand edit is not read in this window.
    writeFileSync(file, JSON.stringify({ ...s, title: 'edited on disk', shortMemory: 'from disk' }), 'utf8');
    store.reload(s.id);

    await store.flushAll();

    // The invariant is still that the file mirrors the map: the queued write
    // serialises the conversation as it is when it runs, and both say what
    // was last saved here.
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk.title, 'first');
    assert.equal(onDisk.shortMemory, 'two');
    assert.equal(onDisk.title, store.get(s.id).title, 'the file and the map agree');
    assert.equal(onDisk.shortMemory, store.get(s.id).shortMemory);
  });
});

test('opening a conversation while a line is still being written does not lose the line', async () => {
  // `GET /sessions/:id` reloads the file over the in-memory conversation. A
  // line written by a turn is queued to disk in the background, so a reload
  // that lands before it read the older file back — and the queued write then
  // serialised that older copy, losing the line from memory and disk at once.
  // Measured live: a scheduled turn's reply, gone within 200ms of being
  // written, while the panel opened the conversation on `turn_started`.
  await withDir(async (home) => {
    const store = createSessionStore({ home });
    const { id } = store.create({ title: 'race' });
    store.writeMessage(id, { id: 'm-q', role: 'user', content: 'question' });
    await store.flush(id);

    store.writeMessage(id, { id: 'm-a', role: 'assistant', content: 'answer' });
    // Before the write has landed: what opening the conversation does.
    store.reload(id);
    assert.deepEqual(store.get(id).messages.map((m) => m.id), ['m-q', 'm-a'], 'kept in memory');
    await store.flush(id);
    const onDisk = JSON.parse(readFileSync(join(home, 'sessions', `${id}.json`), 'utf8'));
    assert.deepEqual(onDisk.messages.map((m) => m.id), ['m-q', 'm-a'], 'and on disk');

    // With nothing pending, a reload still reads the file: a hand edit is seen.
    onDisk.title = 'edited by hand';
    writeFileSync(join(home, 'sessions', `${id}.json`), JSON.stringify(onDisk));
    store.reload(id);
    assert.equal(store.get(id).title, 'edited by hand');
  });
});
