import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCron, matches, nextAfter, CronError } from '../src/chat/cron.js';

/**
 * Standard five-field cron in local time (D289): what each field takes, the
 * day-of-month / day-of-week rule, the shortcuts, and the refusals in words.
 */

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const next = (line, from) => {
  const n = nextAfter(parseCron(line), from);
  return n === null ? null : new Date(n);
};
const same = (date, y, mo, d, h, mi) => assert.deepEqual(
  [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()],
  [y, mo, d, h, mi, 0],
);

// Wednesday 7 October 2026, 08:59:30.
const WED = new Date(2026, 9, 7, 8, 59, 30).getTime();

test('every field form: numbers, ranges, steps, lists, names', () => {
  same(next('*/15 9-18 * * 1-5', WED), 2026, 10, 7, 9, 0);
  same(next('5/20 * * * *', WED), 2026, 10, 7, 9, 5);
  same(next('10-50/20 9 * * *', WED), 2026, 10, 7, 9, 10);
  same(next('0,30 12 * * *', WED), 2026, 10, 7, 12, 0);
  same(next('30 8 * jan-mar sun', WED), 2027, 1, 3, 8, 30);
  same(next('0 9 * * Fri', WED), 2026, 10, 9, 9, 0);
});

test('next is strictly after, at second 0, even from inside a matching minute', () => {
  const inside = new Date(2026, 9, 7, 9, 0, 20).getTime();
  same(next('* * * * *', inside), 2026, 10, 7, 9, 1);
  same(next('0 9 * * *', inside), 2026, 10, 8, 9, 0);
});

test('Sunday is 0 and 7', () => {
  same(next('0 0 * * 0', WED), 2026, 10, 11, 0, 0);
  same(next('0 0 * * 7', WED), 2026, 10, 11, 0, 0);
});

test('day-of-month and day-of-week: either, when both are set; the other alone, when one is *', () => {
  // The first of the month, or any Monday — Monday the 12th comes first.
  same(next('0 9 1 * MON', WED), 2026, 10, 12, 9, 0);
  // Only the 1st: Sunday 1 November.
  same(next('0 9 1 * *', WED), 2026, 11, 1, 9, 0);
  // Only Mondays.
  same(next('0 9 * * 1', WED), 2026, 10, 12, 9, 0);
  assert.equal(matches(parseCron('0 9 1 * MON'), at(2026, 11, 1, 9, 0)), true, 'the 1st, a Sunday');
  assert.equal(matches(parseCron('0 9 1 * MON'), at(2026, 10, 13, 9, 0)), false, 'neither');
});

test('the shortcuts', () => {
  same(next('@hourly', WED), 2026, 10, 7, 9, 0);
  same(next('@daily', WED), 2026, 10, 8, 0, 0);
  same(next('@midnight', WED), 2026, 10, 8, 0, 0);
  same(next('@weekly', WED), 2026, 10, 11, 0, 0);
  same(next('@monthly', WED), 2026, 11, 1, 0, 0);
  same(next('@yearly', WED), 2027, 1, 1, 0, 0);
  same(next('@ANNUALLY', WED), 2027, 1, 1, 0, 0);
});

test('a date that never comes has no next', () => {
  assert.equal(next('0 0 30 2 *', WED), null);
});

test('matches reads local time, to the minute', () => {
  const spec = parseCron('*/15 9-18 * * 1-5');
  assert.equal(matches(spec, at(2026, 10, 7, 9, 15)), true);
  assert.equal(matches(spec, at(2026, 10, 7, 9, 16)), false);
  assert.equal(matches(spec, at(2026, 10, 7, 19, 0)), false);
  assert.equal(matches(spec, at(2026, 10, 10, 9, 0)), false, 'a Saturday');
});

test('a bad line is refused in words', () => {
  const says = (line, pattern) => assert.throws(() => parseCron(line), (err) => err instanceof CronError && pattern.test(err.message), line);
  says('', /empty/);
  says('* * *', /five fields.*this has 3/);
  says('* * * * * *', /this has 6/);
  says('60 * * * *', /minute 60 is out of range \(0-59\)/);
  says('* 24 * * *', /hour 24 is out of range/);
  says('* * 0 * *', /day of month 0 is out of range/);
  says('* * * 13 *', /month 13 is out of range/);
  says('* * * * 8', /day of week 8 is out of range/);
  says('5-1 * * * *', /runs backwards/);
  says('*/0 * * * *', /not a step/);
  says('1/2/3 * * * *', /more than one step/);
  says('1,,2 * * * *', /empty item/);
  says('x * * * *', /"x" is not a minute/);
  says('* * * * FUNDAY', /not a day of week/);
  says('@sometimes', /not a cron shortcut/);
});
