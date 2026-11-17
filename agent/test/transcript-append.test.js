import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A conversation that moved elsewhere is drawn onto the screen, not over it.
 *
 * `renderTranscript` empties the log and builds it again, which is right when
 * you switch conversations and wrong every other time. Another device saying
 * something went through it: the scroll position went, "Show earlier"
 * collapsed, and forty messages were rebuilt to add one. That was survivable
 * while the sync was a three-second poll that mostly found nothing. It stops
 * being survivable the moment the socket starts telling this panel the instant
 * a transcript moves — which is the point of the socket.
 *
 * `panel.js` cannot be imported, so the pieces are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)). `redrawTranscript`'s collaborators are
 * stubbed: what is under test is which of them it reaches for, and with what.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

const LIFTED = ['lineKey', 'firstDifference', 'redrawTranscript'].map(source).join('\n');

/** A node the log can hold: it knows which message it stands in front of. */
function node(from, tag = 'turn') {
  return { tag, dataset: { from: String(from) }, removed: false };
}

/**
 * The panel's world, reduced to what this function touches.
 *
 * Every collaborator is recorded rather than run, because each one is somebody
 * else's test: `drawTurns` has its own, and `renderTranscript` is the thing
 * this exists to avoid calling.
 */
function panel({ messages, compactions = [], renderedFrom = 0, children = [] }) {
  const calls = [];
  const log = {
    children,
    scrollTop: 0,
    scrollHeight: 1_000,
    clientHeight: 400,
  };
  for (const child of children) child.remove = () => { child.removed = true; };

  const stubs = {
    renderTranscript: () => calls.push(['renderTranscript']),
    rebuildInPlace: (previous) => calls.push(['rebuildInPlace', previous.length]),
    drawTurns: (list, from, opts) => calls.push(['drawTurns', list.length, from, opts]),
    renderEarlierControl: () => calls.push(['renderEarlierControl']),
    renderRails: () => calls.push(['renderRails']),
    catchUpSoon: () => calls.push(['catchUpSoon']),
  };

  const redraw = new Function(
    'messages', 'compactions', 'renderedFrom', 'log', 'stubs',
    `const { renderTranscript, rebuildInPlace, drawTurns, renderEarlierControl, renderRails, catchUpSoon } = stubs;
     ${LIFTED}
     return redrawTranscript;`,
  )(messages, compactions, renderedFrom, log, stubs);

  return { redraw, calls, log, children };
}

const said = (id, content, extra = {}) => ({ id, role: 'assistant', content, ...extra });
const did = (calls, name) => calls.filter((c) => c[0] === name);

test('a line said on another device is appended, and the log is not cleared', () => {
  const before = [said('m-1', 'hello'), said('m-2', 'hi')];
  const after = [...before, said('m-3', 'and one more')];
  const children = [node(0), node(1)];
  const { redraw, calls } = panel({ messages: after, children });

  redraw(before, []);

  assert.equal(did(calls, 'renderTranscript').length, 0, 'the transcript was not thrown away');
  assert.deepEqual(did(calls, 'drawTurns'), [['drawTurns', 1, 2, { trailing: true }]],
    'only the new line was drawn, at its own index');
  assert.deepEqual(children.map((c) => c.removed), [false, false], 'and nothing on screen was touched');
});

test('the last line being rewritten redraws from that line, and no further back', () => {
  // What a reply still streaming on the other device looks like from here.
  const before = [said('m-1', 'hello'), said('m-2', 'hi')];
  const after = [said('m-1', 'hello'), said('m-2', 'hi there, this is longer')];
  const children = [node(0), node(1)];
  const { redraw, calls } = panel({ messages: after, children });

  redraw(before, []);

  assert.equal(did(calls, 'renderTranscript').length, 0);
  assert.deepEqual(did(calls, 'drawTurns'), [['drawTurns', 1, 1, { trailing: true }]]);
  assert.deepEqual(children.map((c) => c.removed), [false, true],
    'the line that changed came off; the one above it stayed');
});

test('a save that changed nothing visible redraws nothing at all', () => {
  // The common case, and the one where a redraw is pure cost: a panel saves
  // the whole transcript for reasons that change none of it.
  const lines = [said('m-1', 'hello'), said('m-2', 'hi')];
  const children = [node(0), node(1)];
  const { redraw, calls } = panel({ messages: [...lines], children });

  redraw(lines.map((m) => ({ ...m })), []);

  assert.deepEqual(did(calls, 'drawTurns'), []);
  assert.deepEqual(did(calls, 'renderTranscript'), []);
  assert.deepEqual(did(calls, 'renderRails'), [['renderRails']], 'the rails still answer to the session');
  assert.deepEqual(children.map((c) => c.removed), [false, false]);
});

test('the same line built in a different order is the same line', () => {
  /*
   * `lineKey` is a tuple and not `JSON.stringify(m)` for this reason alone: a
   * message built by a live turn and the same message rebuilt from the store
   * carry their fields in different orders, and a key that depended on that
   * would call every line different and rebuild the screen every time —
   * exactly the cost this whole function exists to avoid.
   */
  const live = { id: 'm-1', role: 'assistant', content: 'hi', model: 'x', rounds: 2 };
  const stored = { rounds: 2, content: 'hi', model: 'x', role: 'assistant', id: 'm-1' };
  const { redraw, calls } = panel({ messages: [stored], children: [node(0)] });

  redraw([live], []);

  assert.deepEqual(did(calls, 'drawTurns'), [], 'nothing was redrawn');
  assert.deepEqual(did(calls, 'renderTranscript'), []);
});

test('a change above the drawn window falls back to the rebuild', () => {
  // Correctness first. The window starts at 20, so the panel has no nodes for
  // line 3 to take off the screen and nothing clever to do about it.
  const before = [...Array(40)].map((_, i) => said(`m-${i}`, `line ${i}`));
  const after = before.map((m, i) => (i === 3 ? said('m-3', 'rewritten') : m));
  const { redraw, calls } = panel({ messages: after, renderedFrom: 20, children: [node(20)] });

  redraw(before, []);

  // Rebuilt where the reader is, not reopened at the end (D419).
  assert.deepEqual(did(calls, 'rebuildInPlace'), [['rebuildInPlace', 40]]);
  assert.deepEqual(did(calls, 'renderTranscript'), []);
  assert.deepEqual(did(calls, 'drawTurns'), []);
});

test('a compaction that moved rebuilds, because it moves every summary', () => {
  const lines = [said('m-1', 'hello')];
  const { redraw, calls } = panel({
    messages: lines,
    compactions: [{ id: 'g-1', through: 'm-1' }],
    children: [node(0)],
  });

  redraw(lines, []);

  assert.deepEqual(did(calls, 'rebuildInPlace'), [['rebuildInPlace', 1]]);
  assert.deepEqual(did(calls, 'renderTranscript'), []);
  assert.deepEqual(did(calls, 'drawTurns'), []);
});

test('the redraw goes to the latest, on the reader clock', () => {
  // A line arriving from another device is the latest thing in the
  // conversation, so the view goes there, smoothly, once the reader has left
  // the panel alone for ten seconds. It used to follow only from the bottom,
  // which left the message below the fold whenever you had scrolled at all.
  const before = [said('m-1', 'hello')];
  const after = [...before, said('m-2', 'and more')];
  const { redraw, calls } = panel({ messages: after, children: [node(0)] });

  redraw(before, []);

  assert.deepEqual(did(calls, 'catchUpSoon'), [['catchUpSoon']]);
  assert.equal(calls.at(-1)[0], 'catchUpSoon', 'after the drawing, not before it');
});

test('a save refused as stale redraws in place, not from scratch', () => {
  // The other device wrote first and this one merged: a sync by another road.
  // `renderTranscript` rebuilt the log and jumped to the bottom whatever the
  // reader was doing, measured live 8.6s after a scroll.
  const merge = source('mergeFromAgent');
  assert.match(merge, /redrawTranscript\(shown, shownGroups\)/);
  assert.doesNotMatch(merge, /renderTranscript\(/);
  assert.ok(merge.indexOf('const shown = [...target.messages]') < merge.indexOf('target.messages.splice('),
    'what was on screen is copied before the merge rewrites it');
});

test('the deferred catch-up waits out the grace and asks again', () => {
  // A sync is usually *caused* by input on this panel, so asking only at the
  // draw would say "not idle" for the very sync you prompted, and never ask
  // again.
  const body = source('catchUpSoon');
  const grace = Number(panelJs.match(/^const READER_GRACE_MS = ([\d_]+);$/m)[1].replace(/_/g, ''));
  let clock = 0;
  const timers = [];
  const kept = [];
  const run = new Function('performance', 'setTimeout', 'clearTimeout', 'keepUp', 'state', 'selectingInLog', `
    const READER_GRACE_MS = ${grace};
    let catchUpTimer = null;
    let lastReaderMove;
    Object.defineProperty(state, 'move', { set(v) { lastReaderMove = v; } });
    ${body}
    return catchUpSoon;`);
  const state = {};
  const catchUpSoon = run(
    { now: () => clock },
    (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length; },
    () => {},
    () => kept.push(clock),
    state,
    () => false,
  );
  state.move = 0;
  clock = 3_000;
  catchUpSoon();
  assert.deepEqual(kept, [], 'three seconds after a scroll is too soon');
  assert.equal(timers.length, 1);
  assert.ok(timers[0].at >= grace && timers[0].at < grace + 1_000, 'it asks again when the grace is up');
  // Moved again before then: it waits again rather than giving up.
  state.move = 8_000;
  clock = timers[0].at;
  timers.shift().fn();
  assert.deepEqual(kept, []);
  clock = timers[0].at;
  timers.shift().fn();
  assert.deepEqual(kept, [clock], 'and goes to the end once you have been idle');
});

test('a catch-up that comes due over a highlight waits for it, and is not dropped (D260)', () => {
  const body = source('catchUpSoon');
  const grace = Number(panelJs.match(/^const READER_GRACE_MS = ([\d_]+);$/m)[1].replace(/_/g, ''));
  let clock = 0;
  let selecting = true;
  const timers = [];
  const kept = [];
  const catchUpSoon = new Function('performance', 'setTimeout', 'clearTimeout', 'keepUp', 'selectingInLog', `
    const READER_GRACE_MS = ${grace};
    let catchUpTimer = null;
    let lastReaderMove = -Infinity;
    ${body}
    return catchUpSoon;`)(
    { now: () => clock },
    (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length; },
    () => {},
    () => kept.push(clock),
    () => selecting,
  );
  clock = 60_000;
  catchUpSoon();
  assert.deepEqual(kept, [], 'not while text is highlighted');
  assert.equal(timers.length, 1, 'asked again, since nothing else would bring it back');
  clock = timers[0].at;
  selecting = false;
  timers.shift().fn();
  assert.deepEqual(kept, [clock], 'and made once the highlight is gone');
});

test('a line removed elsewhere takes its node with it', () => {
  const before = [said('m-1', 'a'), said('m-2', 'b'), said('m-3', 'c')];
  const after = before.slice(0, 2);
  const children = [node(0), node(1), node(2)];
  const { redraw, calls } = panel({ messages: after, children });

  redraw(before, []);

  assert.deepEqual(children.map((c) => c.removed), [false, false, true]);
  assert.deepEqual(did(calls, 'drawTurns'), [['drawTurns', 0, 2, { trailing: true }]]);
});

test('no previous screen means the rebuild, which is what switching is', () => {
  const { redraw, calls } = panel({ messages: [said('m-1', 'a')] });
  redraw(null, null);
  assert.deepEqual(did(calls, 'renderTranscript'), [['renderTranscript']]);
});

test('and the sync is what reaches it — nothing else may rebuild behind it', () => {
  /*
   * Asserted at the call site, because a correct `redrawTranscript` that
   * nothing calls is a state this suite has been in before: every case above
   * passed while the panel went on clearing the log.
   */
  const from = panelJs.indexOf('async function openSession(id, {');
  assert.ok(from > 0, 'openSession moved');
  const body = panelJs.slice(from, panelJs.indexOf('\nfunction ', from));

  assert.match(body, /const shown = inPlace \? messages : null;/);
  assert.match(body, /redrawTranscript\(shown, shownGroups\);/);
  assert.ok(!/\brenderTranscript\(\)/.test(body),
    'openSession must not clear the log itself — that decision belongs to the redraw');

  // And the sync asks for the in-place draw rather than the switch.
  const sync = panelJs.slice(panelJs.indexOf('async function syncOpenSession({'));
  assert.match(sync.slice(0, sync.indexOf('\n}\n')), /await openSession\(id, \{ inPlace: true \}\);/);
});
