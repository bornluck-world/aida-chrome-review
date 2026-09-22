import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isStamp, nextStamp, observeStamp, stampAt } from '../src/sessions/stamp.js';
import { createSessionStore } from '../src/sessions/store.js';

/**
 * One clock for every device (D233).
 *
 * The marker a conversation is synced by is a timecode from the agent, not a
 * counter and not any panel's own clock. What that has to guarantee is
 * narrow: it reads as a time, it sorts as a string, and it never goes
 * sideways — because a marker that repeats or goes back turns "somebody else
 * wrote this" into "nothing happened".
 */

test('a timecode is yyyyMMddHHmmss.ssss, in UTC, to a ten-thousandth', () => {
  // A moment with a known UTC face, chosen away from midnight so a machine on
  // any timezone would render a different date if it used a local clock.
  const at = stampAt(Date.UTC(2026, 8, 23, 22, 45, 6) + 789.4);
  assert.equal(at, '20260923224506.7894');
  assert.ok(isStamp(at));

  // Zero-padded in every field, or the width — and with it the ordering —
  // goes with the first single-digit month.
  assert.equal(stampAt(Date.UTC(2026, 0, 2, 3, 4, 5) + 6), '20260102030405.0060');
  assert.equal(stampAt(Date.UTC(2026, 0, 1)), '20260101000000.0000');
});

test('sorting the strings sorts the times, which is the whole point', () => {
  const early = stampAt(Date.UTC(2026, 8, 23, 9, 59, 59) + 999.9);
  const late = stampAt(Date.UTC(2026, 8, 23, 10, 0, 0));
  assert.ok(early < late, `${early} < ${late}`);
  // No parsing at any reader, so no reader can get the timezone wrong.
  assert.ok('20260923224506.7894' < '20260923224506.7895');
  assert.ok('20261231235959.9999' < '20270101000000.0000');
});

test('nothing is stamped twice, and a clock put back does not go back', () => {
  // Two writes inside one tenth of a millisecond: the second must still be
  // after the first, or a save built on it would be refused as stale forever.
  const now = Date.UTC(2026, 8, 23, 12, 0, 0);
  const a = nextStamp(now);
  const b = nextStamp(now);
  const c = nextStamp(now);
  assert.ok(a < b && b < c, [a, b, c].join(' '));

  // NTP, a laptop waking, somebody fixing the date: the clock goes back an
  // hour and the next write must not look older than the one it replaces.
  const afterStep = nextStamp(now - 3_600_000);
  assert.ok(afterStep > c, `${afterStep} is still after ${c}`);

  // And a real advance is followed rather than trickled.
  const later = nextStamp(now + 5_000);
  assert.equal(later.slice(0, 14), stampAt(now + 5_000).slice(0, 14));
});

test('a stamp already on disk raises the floor, so the next write is above it', () => {
  // Written by an earlier run, possibly on a clock this one is behind.
  const fromFuture = '20991231235959.9999';
  assert.equal(observeStamp(fromFuture), true);
  assert.ok(nextStamp(Date.now()) > fromFuture);
  // Anything that is not a timecode is not allowed to move the clock.
  for (const junk of [null, undefined, 7, '2026', '20260923235959.999', 'now']) {
    assert.equal(observeStamp(junk), false, `${JSON.stringify(junk)} is not a timecode`);
    assert.equal(isStamp(junk), false);
  }
});

test('a conversation written before timecodes existed takes its file\'s own', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-stamp-'));
  mkdirSync(join(home, 'sessions'), { recursive: true });
  const file = join(home, 'sessions', 'c-old00000-aaaa.json');
  // Exactly what an older agent wrote: no `at`, no `metaAt`, and a counter.
  writeFileSync(file, JSON.stringify({
    id: 'c-old00000-aaaa', title: 'From before', rev: 4, messages: [], compactions: [],
  }));
  const when = Date.UTC(2026, 5, 1, 8, 30, 0);
  utimesSync(file, new Date(when), new Date(when));

  const store = createSessionStore({ home });
  const old = store.get('c-old00000-aaaa');
  // The honest answer for a file nobody stamped is when it was last written,
  // so the conversation can be ordered against a new one from the first tick
  // rather than after somebody says something in it.
  assert.equal(old.at, stampAt(when));
  assert.equal(old.metaAt, stampAt(when));

  // And a write to it is stamped now, above what the file carried. Read
  // first: the store hands back the very object it mutates.
  const wasAt = old.at;
  const wasMetaAt = old.metaAt;
  const after = store.update(old.id, { messages: [{ id: 'm-1', role: 'user', content: 'hello' }] });
  assert.ok(after.at > wasAt, `${after.at} is after ${wasAt}`);
  // Its settings did not move, because this one already had a name: a write
  // that says something is not a write that changes what the pickers show.
  assert.equal(after.metaAt, wasMetaAt);
});
