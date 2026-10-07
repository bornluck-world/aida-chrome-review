/**
 * Standard five-field cron, in the machine's local time (D289).
 *
 *     minute  hour  day-of-month  month  day-of-week
 *     0-59    0-23  1-31          1-12   0-7 (0 and 7 are Sunday)
 *
 * Each field takes `*`, a number, a range `a-b`, a step `*\/n`, `a-b/n` or
 * `a/n` (from `a` to the end), and lists of those joined by commas. Months and
 * days take their three-letter names too (`JAN`, `MON`), in any case. The
 * shortcuts `@yearly` (`@annually`), `@monthly`, `@weekly`, `@daily`
 * (`@midnight`) and `@hourly` stand for their usual lines.
 *
 * Day-of-month and day-of-week follow cron's own rule: when both are
 * restricted a day matches if **either** does, and when one is `*` only the
 * other counts. `0 9 1 * MON` is the first of the month *and* every Monday.
 *
 * No seconds field and no year field, because neither is standard. Written
 * here rather than taken as a dependency: the agent has none for this, and
 * the whole of it is the parser below.
 */

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'], base: 1 },
  { name: 'day of week', min: 0, max: 7, names: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'], base: 0 },
];

const MACROS = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

/** A line that is not cron, with the reason in words. */
export class CronError extends Error {
  constructor(message) {
    super(message);
    this.code = 'invalid_cron';
  }
}

function value(text, field) {
  if (/^\d+$/.test(text)) return Number(text);
  const at = field.names?.indexOf(text.toUpperCase()) ?? -1;
  if (at >= 0) return at + field.base;
  throw new CronError(`"${text}" is not a ${field.name}.`);
}

function inRange(n, field) {
  if (n < field.min || n > field.max) {
    throw new CronError(`${field.name} ${n} is out of range (${field.min}-${field.max}).`);
  }
  return n;
}

/** One field to the set of values it allows, and whether it was `*`. */
function parseField(text, field) {
  const allowed = new Set();
  const any = text === '*';
  for (const part of text.split(',')) {
    if (!part) throw new CronError(`The ${field.name} field has an empty item.`);
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined) throw new CronError(`"${part}" has more than one step.`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) throw new CronError(`"${stepText}" is not a step.`);
      step = Number(stepText);
    }
    let from;
    let to;
    if (range === '*') {
      from = field.min;
      to = field.max;
    } else if (range.includes('-')) {
      const [a, b, more] = range.split('-');
      if (more !== undefined || !a || !b) throw new CronError(`"${range}" is not a range.`);
      from = inRange(value(a, field), field);
      to = inRange(value(b, field), field);
      if (from > to) throw new CronError(`${field.name} range ${range} runs backwards.`);
    } else {
      from = inRange(value(range, field), field);
      // `a/n` runs from `a` to the end of the field, as Vixie cron reads it.
      to = stepText !== undefined ? field.max : from;
    }
    for (let n = from; n <= to; n += step) allowed.add(n);
  }
  return { allowed, any };
}

/**
 * Parse a cron line, or throw `CronError` saying what is wrong with it.
 * Returns the spec `matches` and `nextAfter` read.
 */
export function parseCron(line) {
  if (typeof line !== 'string' || !line.trim()) throw new CronError('The cron line is empty.');
  const trimmed = line.trim();
  const expanded = trimmed.startsWith('@') ? MACROS[trimmed.toLowerCase()] : trimmed;
  if (!expanded) throw new CronError(`"${trimmed}" is not a cron shortcut.`);
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) {
    throw new CronError(`A cron line has five fields (minute hour day-of-month month day-of-week); this has ${parts.length}.`);
  }
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]));
  // Sunday is both 0 and 7.
  if (dow.allowed.has(7)) dow.allowed.add(0);
  return { minute, hour, dom, month, dow, line: trimmed };
}

function dayMatches(spec, d) {
  const domOk = spec.dom.allowed.has(d.getDate());
  const dowOk = spec.dow.allowed.has(d.getDay());
  if (spec.dom.any && spec.dow.any) return true;
  if (spec.dom.any) return dowOk;
  if (spec.dow.any) return domOk;
  return domOk || dowOk;
}

/** Whether the minute holding `ms` (local time) is one the line names. */
export function matches(spec, ms) {
  const d = new Date(ms);
  return spec.minute.allowed.has(d.getMinutes())
    && spec.hour.allowed.has(d.getHours())
    && spec.month.allowed.has(d.getMonth() + 1)
    && dayMatches(spec, d);
}

/**
 * The first minute strictly after `ms` that the line names, as epoch
 * milliseconds at second 0, or null when there is none within five years
 * (`0 0 30 2 *`, the 30th of February, never comes).
 *
 * Walks forward a day at a time past days that cannot match and an hour at a
 * time past hours that cannot, so even a yearly line is a few hundred steps.
 */
export function nextAfter(spec, ms) {
  const d = new Date(ms);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = ms + 5 * 366 * 24 * 60 * 60 * 1_000;
  while (d.getTime() <= limit) {
    if (!spec.month.allowed.has(d.getMonth() + 1) || !dayMatches(spec, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!spec.hour.allowed.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!spec.minute.allowed.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d.getTime();
  }
  return null;
}
