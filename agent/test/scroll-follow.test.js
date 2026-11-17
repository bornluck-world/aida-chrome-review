import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Following a command that is still printing.
 *
 * The panel has two automatic scrolls and they ask different questions.
 * `scroll()` asks about *position* — is the view already within 120px of the
 * bottom — and `catchUp()` asks about the *clock*: has the reader touched
 * anything in the last ten seconds. Tool output was on the first one, and the
 * position test cannot answer it, because every caller appends the content
 * before asking and the content's own height then counts against the slack.
 * One chunk of build log is past 120px on its first line, and `scroll()` holds
 * no state, so nothing ever re-arms it: the rest of the run plays out off
 * screen.
 *
 * The contrast at the top of this file is the whole finding, run rather than
 * described. The panel cannot be imported — it touches the DOM at module scope
 * — so the functions are lifted out and driven against a scroller that clamps
 * `scrollTop` the way a real one does ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/** A scroller with the three properties these functions read, and the clamp. */
function scroller(clientHeight) {
  let top = 0;
  return {
    clientHeight,
    scrollHeight: clientHeight,
    /** How many of the moves were animated, so instant and smooth stay apart. */
    smooth: 0,
    get scrollTop() { return top; },
    set scrollTop(v) { top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
    scrollTo({ top: to, behavior }) {
      if (behavior === 'smooth') this.smooth += 1;
      this.scrollTop = to;
    },
    /** A paint, or a chunk of output: content appears, then we ask. */
    grow(px) { this.scrollHeight += px; },
    behind() { return this.scrollHeight - top - this.clientHeight; },
    /** Nodes are strings here: anything named 'in-log…' is inside the transcript. */
    contains: (n) => typeof n === 'string' && n.startsWith('in-log'),
  };
}

/**
 * The panel's scroll functions, with its own clock and its own constant.
 *
 * `performance.now()` is a parameter here rather than real time — a test that
 * waited ten seconds to watch a ten-second grace expire would not be written,
 * and the number under test is the one thing that must not be restated, so it
 * is scraped.
 */
function harness() {
  const grace = panelJs.match(/^const READER_GRACE_MS = ([\d_]+);$/m)[1];
  const lifted = ['selectingInLog', 'readerIsAway', 'follow', 'catchUp', 'scroll', 'isReaderMotion'].map((name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  });

  const log = scroller(600);
  // What is highlighted, if anything: null, or { anchor, focus, collapsed }.
  let selected = null;
  const document = {
    getSelection: () => (selected
      ? { isCollapsed: selected.collapsed ?? false, rangeCount: 1, anchorNode: selected.anchor, focusNode: selected.focus ?? selected.anchor }
      : { isCollapsed: true, rangeCount: 0 }),
  };
  const made = new Function('log', 'document', `
    const READER_GRACE_MS = ${grace};
    let lastReaderMove = -Infinity;
    let readingEarlier = false;
    let clock = 0;
    const performance = { now: () => clock };
    ${lifted.join('\n')}
    return {
      readerIsAway, follow, catchUp, scroll, isReaderMotion,
      at: (t) => { clock = t; },
      touched: () => { lastReaderMove = clock; },
      reading: (v) => { readingEarlier = v; },
      grace: ${grace},
    };
  `)(log, document);
  return { log, ...made, select: (s) => { selected = s; } };
}

test('a chunk of output is followed where the position test gives up', () => {
  // Far enough past any reader move that the clock is not the variable.
  const followed = harness();
  followed.at(60_000);
  followed.log.grow(4_000);
  followed.follow();
  assert.equal(followed.log.behind(), 0, 'the end of the run is on screen');

  // The same scroller, the same chunk, through the function tool output used
  // to call. This is the measurement, not a restatement of it.
  const positional = harness();
  positional.at(60_000);
  positional.log.grow(4_000);
  positional.scroll();
  assert.equal(
    positional.log.behind(), 4_000,
    'a position test asked after the append cannot follow what it was just given',
  );
});

test('the slack is a cliff, and 120px is where it is', () => {
  for (const [px, expected] of [[119, 0], [120, 1_200]]) {
    const h = harness();
    for (let i = 0; i < 10; i += 1) {
      h.log.grow(px);
      h.scroll();
    }
    assert.equal(
      h.log.behind(), expected,
      `${px}px per write: ten writes end ${expected}px below the fold`,
    );
  }

  // And the clock does not have a cliff: the same ten writes, followed.
  const h = harness();
  h.at(60_000);
  for (let i = 0; i < 10; i += 1) {
    h.log.grow(300);
    h.follow();
  }
  assert.equal(h.log.behind(), 0);
});

test('a scroll of your own buys ten seconds, and output waits them out', () => {
  const h = harness();
  assert.equal(h.grace, 10_000, 'ten seconds is the documented behaviour, not an accident');

  h.at(1_000);
  h.touched();
  h.log.scrollTop = 0;

  h.at(1_000 + h.grace - 1);
  h.log.grow(5_000);
  h.follow();
  assert.equal(h.log.scrollTop, 0, 'inside the grace, arriving output does not move the view');

  h.at(1_000 + h.grace);
  h.follow();
  assert.equal(h.log.behind(), 0, 'and at ten seconds the view goes back to the end');
});

test('the panel following itself does not restart the clock', () => {
  // The trap `catchUp` was written around: keying the grace to `scroll` events
  // would have every automatic move reset the very clock that permits it, and
  // the catch-up would never once fire. `follow` runs per chunk, so it is the
  // one most exposed to it.
  const h = harness();
  h.at(60_000);
  for (let i = 0; i < 50; i += 1) {
    h.log.grow(200);
    h.follow();
  }
  assert.ok(h.readerIsAway(), 'fifty chunks later the reader is still away');
  assert.equal(h.log.behind(), 0);
});

test('a stream is not animated; a boundary is', () => {
  const h = harness();
  h.at(60_000);
  h.log.grow(1_000);
  h.follow();
  assert.equal(h.log.smooth, 0, 'the next chunk invalidates a smooth target before it lands');

  h.log.grow(1_000);
  h.catchUp();
  assert.equal(h.log.smooth, 1, 'one jump at the end of a round keeps its animation');
});

test('the events of a running command are wired to the clock', () => {
  // Scoped to one `case` body each, because a file-wide search for `follow()`
  // would pass on any occurrence anywhere — which is how a source assertion
  // quietly stops asserting.
  for (const name of ['tool_output', 'tool_started']) {
    const from = panelJs.indexOf(`case '${name}': {`);
    assert.ok(from > 0, `no ${name} case in panel.js`);
    const body = panelJs.slice(from, panelJs.indexOf('\n      }\n', from));
    assert.ok(body.includes('follow();'), `${name} follows the end of the run`);
    assert.ok(!body.includes('scroll();'), `${name} no longer asks the position test`);
  }
});

/* ---------- D260: a hand on the mouse, and a highlight ---------- */

test('nothing moves the transcript while text in it is highlighted, however long ago the last input', () => {
  const h = harness();
  h.at(60_000);
  h.log.grow(2_000);
  h.select({ anchor: 'in-log:p3', focus: 'in-log:p4' });
  h.follow();
  h.catchUp();
  assert.equal(h.log.behind(), 2_000, 'the selection is somebody about to copy it');
  assert.equal(h.readerIsAway(), false);

  // A caret with nothing selected is not a highlight.
  h.select({ anchor: 'in-log:p3', collapsed: true });
  assert.equal(h.readerIsAway(), true);
  // Nor is a selection elsewhere in the panel — the composer, a pane.
  h.select({ anchor: 'composer', focus: 'composer' });
  assert.equal(h.readerIsAway(), true);
  // One that only ends in the transcript still counts.
  h.select({ anchor: 'composer', focus: 'in-log:p1' });
  assert.equal(h.readerIsAway(), false);

  h.select(null);
  h.follow();
  assert.equal(h.log.behind(), 0, 'let go of, and following resumes');
});

test('a mouse that moved counts as a reader; the one Chrome invents after a scroll does not', () => {
  const { isReaderMotion } = harness();
  assert.equal(isReaderMotion({ type: 'pointermove', movementX: 3, movementY: 0 }), true);
  assert.equal(isReaderMotion({ type: 'pointermove', movementX: 0, movementY: -1 }), true);
  // Sent when the page scrolls under a pointer standing still. Counting it
  // would let the panel's own scrolling restart the clock it waits on.
  assert.equal(isReaderMotion({ type: 'pointermove', movementX: 0, movementY: 0 }), false);
  assert.equal(isReaderMotion({ type: 'pointermove' }), false);
  assert.equal(isReaderMotion({ type: 'pointermove', movementX: 5, isTrusted: false }), false, 'a script is not a reader');
  assert.equal(isReaderMotion({ type: 'touchmove' }), true, 'a finger dragging is always a person');
});

test('movement is heard across the whole panel, before anything acts on it', () => {
  const list = panelJs.match(/const READER_MOTION = \[([^\]]*)\]/)?.[1] ?? '';
  for (const type of ['pointermove', 'touchmove']) assert.ok(list.includes(`'${type}'`), type);
  assert.ok(!list.includes("'scroll'"));
  const hook = panelJs.slice(panelJs.indexOf('for (const type of READER_MOTION)')).slice(0, 300);
  assert.match(hook, /document\.addEventListener\(/);
  assert.match(hook, /if \(isReaderMotion\(event\)\) lastReaderMove = performance\.now\(\);/);
  assert.match(hook, /passive: true, capture: true/);
});

test('up in turns the reader loaded, nothing carries them back down (D419)', () => {
  const h = harness();
  h.at(60_000);
  h.log.grow(4_000);
  h.reading(true);
  assert.equal(h.readerIsAway(), false, 'long idle, but reading history');
  h.follow();
  h.catchUp();
  assert.equal(h.log.behind(), 4_000, 'neither a stream nor a boundary moved them');

  h.reading(false);
  h.catchUp();
  assert.equal(h.log.behind(), 0, 'and once that is over the catch-up is back');
});
