import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The live mark's balloon is a log of what the connection has been doing.
 *
 * The mark says where things stand; the log says how they got there, which is
 * what tells "nothing was said" apart from "it was said and not acted on".
 * `panel.js` cannot be imported, so the pieces are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

function bodyOf(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

test('the log keeps the last twenty lines, oldest first, each with a time', () => {
  const run = new Function('renderLiveMark', `
    ${panelJs.match(/const LIVE_LOG_MAX = \d+;/)[0]}
    const liveLog = [];
    ${bodyOf('liveNote')}
    return { liveNote, liveLog };
  `);
  let redraws = 0;
  const { liveNote, liveLog } = run(() => { redraws += 1; });
  for (let i = 1; i <= 25; i += 1) liveNote(`step ${i}`);
  assert.equal(liveLog.length, 20);
  assert.match(liveLog[0], /^\d{2}:\d{2}:\d{2} {2}step 6$/);
  assert.match(liveLog.at(-1), /step 25$/);
  // Every line redraws the balloon, so one that is open moves as it happens.
  assert.equal(redraws, 25);
});

test('the log is the balloon, not a title', () => {
  const render = bodyOf('renderLiveMark');
  assert.match(render, /liveLog\.join\('\\n'\)/);
  assert.match(render, /setAttribute\('data-balloon-pos', 'down-right'\)/);
  // A native tooltip is drawn once and never changes while it is showing.
  assert.doesNotMatch(render, /mark\.title =/);
  const rule = panelCss.match(/\.live-mark\[data-balloon-pos\]::after \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /white-space: pre-line/, 'one line per step');
  assert.match(rule, /var\(--live-log-room/, 'no wider than the room left of the mark');
});

test('each step of the connection, and each update, writes a line', () => {
  const live = panelJs.slice(panelJs.indexOf('function startLive('));
  const body = live.slice(0, live.indexOf('\nstartLive();'));
  for (const said of [
    "liveNote('Connecting')",
    "'Socket open — joining this conversation'",
    '`Watching ${liveWhich(liveRoom)}`',
    '`Another device started a turn in ${liveWhich(event.id)}`',
    '`Title or model changed in ${liveWhich(event.id)}${liveAt(event.metaAt)}`',
    '`Update to ${liveWhich(event.id)}${liveAt(event.at)}`',
    "'Line to the worker dropped — polling'",
  ]) assert.ok(body.includes(said), `missing: ${said}`);
  assert.ok(bodyOf('scheduleLiveRetry').includes('liveNote(`Retrying in ${wait / 1000}s`)'));
  // Heartbeats are not lines: one every 15 seconds would push everything else
  // off the end in five minutes.
  assert.doesNotMatch(body, /liveNote\([^)]*(ping|heartbeat)/i);
});
