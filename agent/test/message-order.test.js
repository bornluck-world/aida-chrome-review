import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionStore, inTimeOrder } from '../src/sessions/store.js';

/**
 * A transcript reads in the order it was said (D242).
 *
 * Two devices in one conversation do not reach the file in the order they
 * spoke, and the record was the arrival order. Measured on 32 real
 * conversations, nine pairs were out of order — one by three seconds, and six
 * by a few hundred milliseconds because the *question* carried the panel's
 * clock and the *reply* carried the agent's. So two things are asserted here
 * and they only work together: one clock stamps every line, and the list is
 * kept sorted by it.
 */

function newStore() {
  const home = mkdtempSync(join(tmpdir(), 'aida-order-'));
  const store = createSessionStore({ home });
  return { store, file: (id) => join(home, 'sessions', `${id}.json`) };
}

test('a line that arrived late goes back where it was said', () => {
  const said = [
    { id: 'a', at: 100 },
    { id: 'c', at: 300 },
    { id: 'b', at: 200 },
  ];
  assert.deepEqual(inTimeOrder(said).map((m) => m.id), ['a', 'b', 'c']);
});

test('an ordered list is handed back untouched, not copied', () => {
  // Every write runs this. A new array would make every line look different
  // to the panel's own comparison and throw the screen away for nothing.
  const fine = [{ id: 'a', at: 1 }, { id: 'b', at: 2 }];
  assert.equal(inTimeOrder(fine), fine);
  // Nothing to sort is also nothing to copy.
  const empty = [];
  const one = [{ id: 'a' }];
  assert.equal(inTimeOrder(empty), empty);
  assert.equal(inTimeOrder(one), one);
});

test('a line with no time holds its place', () => {
  // A conversation from before messages were timed has to read exactly as it
  // did. A missing time is "the same moment as the line above", never zero.
  const old = [
    { id: 'a' },
    { id: 'b' },
    { id: 'c' },
  ];
  assert.equal(inTimeOrder(old), old);

  // And a half-timed one: the untimed lines stay glued under the line they
  // follow, and only the genuinely late line moves.
  const mixed = [
    { id: 'a', at: 100 },
    { id: 'a-note' },
    { id: 'c', at: 300 },
    { id: 'b', at: 200 },
  ];
  assert.deepEqual(inTimeOrder(mixed).map((m) => m.id), ['a', 'a-note', 'b', 'c']);
});

test('two lines at the same instant keep the order they came in', () => {
  // A question and the reply it drew can land in one millisecond. Stability
  // is what stops the sort answering before it was asked.
  const same = [
    { id: 'question', at: 500 },
    { id: 'reply', at: 500 },
    { id: 'earlier', at: 499 },
  ];
  assert.deepEqual(inTimeOrder(same).map((m) => m.id), ['earlier', 'question', 'reply']);
});

test('the agent stamps a message, whatever time the caller sent', () => {
  const { store } = newStore();
  const id = store.create({}).id;
  const before = Date.now();
  // A panel's clock, an hour out. It is not the one that is recorded.
  store.writeMessage(id, { id: 'm-1', role: 'user', content: 'hi', at: 1 });
  const line = store.get(id).messages[0];
  assert.notEqual(line.at, 1);
  assert.ok(line.at >= before && line.at <= Date.now(), `${line.at} is now`);
});

test('the stamp holds still while the reply is being written', () => {
  // The scribe rewrites the same line about once a second. A time that moved
  // with it would make the reply drift down the transcript as it arrived.
  const { store } = newStore();
  const id = store.create({}).id;
  store.writeMessage(id, { id: 'm-1', role: 'assistant', content: 'one' });
  const first = store.get(id).messages[0].at;
  assert.ok(Number.isFinite(first));
  store.writeMessage(id, { id: 'm-1', role: 'assistant', content: 'one two' });
  store.writeMessage(id, { id: 'm-1', role: 'assistant', content: 'one two three', at: 999 });
  const after = store.get(id).messages[0];
  assert.equal(after.at, first);
  assert.equal(after.content, 'one two three');
});

test('a stored line that never had a time is not given one now', () => {
  // Stamping it would date it today and throw it to the end of a conversation
  // it was part of months ago.
  const { store } = newStore();
  const id = store.create({}).id;
  store.update(id, { messages: [{ id: 'm-old', role: 'user', content: 'from before' }] });
  store.writeMessage(id, { id: 'm-old', role: 'user', content: 'from before, edited' });
  const line = store.get(id).messages[0];
  assert.equal(Object.hasOwn(line, 'at'), false);
  assert.equal(line.content, 'from before, edited');
});

test('a transcript stored out of order is put right by the next write', () => {
  // One clock stamping at write time means the *live* path can no longer go
  // out of order: arrival order is stamp order. What the sort is for is
  // everything already on disk — files written when two clocks were in play,
  // and anything hand-edited. The next write repairs the whole list.
  const { store } = newStore();
  const id = store.create({}).id;
  const session = store.get(id);
  // As read from a file written before this rule.
  session.messages = [
    { id: 'm-reply', role: 'assistant', content: 'the answer', at: 2_000 },
    { id: 'm-question', role: 'user', content: 'the question', at: 1_000 },
  ];
  store.writeMessage(id, { id: 'm-next', role: 'user', content: 'and another' });
  assert.deepEqual(store.get(id).messages.map((m) => m.id), ['m-question', 'm-reply', 'm-next']);
});

test('a whole-transcript save repairs a stored order, and that is news', () => {
  // Sorted before the comparison that decides whether the timecode moves, so
  // a save that puts two lines back in the order they were said counts as a
  // change and the other devices are told. A save that was already in order
  // still counts as nothing, which is the case that rule exists for.
  const { store } = newStore();
  const id = store.create({}).id;
  const session = store.get(id);
  session.messages = [
    { id: 'm-2', role: 'assistant', content: 'a', at: 300 },
    { id: 'm-1', role: 'user', content: 'q', at: 100 },
  ];
  const stale = session.at;
  store.update(id, { messages: [...session.messages] });
  const after = store.get(id);
  assert.deepEqual(after.messages.map((m) => m.id), ['m-1', 'm-2']);
  assert.ok(after.at > stale, `${after.at} is newer than ${stale}`);

  // And saving the repaired list back changes nothing, so nobody is woken up.
  const settled = after.at;
  store.update(id, { messages: [...after.messages] });
  assert.equal(store.get(id).at, settled);
});

test('what is on disk is what was said, in order', async () => {
  // The file is the record every other reader works from, so the order has to
  // survive the write and not only the in-memory list.
  const { store, file } = newStore();
  const id = store.create({}).id;
  const session = store.get(id);
  session.messages = [
    { id: 'm-b', role: 'assistant', content: 'second', at: 2_000 },
    { id: 'm-a', role: 'user', content: 'first', at: 1_000 },
  ];
  store.writeMessage(id, { id: 'm-c', role: 'user', content: 'third' });
  await store.flushAll();
  const saved = JSON.parse(readFileSync(file(id), 'utf8'));
  assert.deepEqual(saved.messages.map((m) => m.content), ['first', 'second', 'third']);
});
