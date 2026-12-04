import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A conversation opens on its last ten turns, loads ten more each time the
 * reader reaches the top, and nothing takes the reader back to the end while
 * they are up there (D419).
 *
 * `panel.js` cannot be imported, so the pieces are lifted and run against a
 * log reduced to what they read ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function source(name) {
  const from = panelJs.indexOf(`\nfunction ${name}(`);
  assert.ok(from >= 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

const ask = (id) => ({ id, role: 'user', content: id });
const answer = (id) => ({ id, role: 'assistant', content: id });

/** Turn k is q-k then a-k, with turn 3 three replies long. */
function conversation(turns) {
  const list = [];
  for (let k = 0; k < turns; k += 1) {
    list.push(ask(`q-${k}`), answer(`a-${k}`));
    if (k === 3) list.push(answer(`a-${k}b`), answer(`a-${k}c`));
  }
  return list;
}

const LINES_MAX = `const RENDER_LINES_MAX = ${panelJs.match(/^const RENDER_LINES_MAX = (\d+);$/m)[1]};`;
const counting = new Function(`const RENDER_TURNS = ${panelJs.match(/^const RENDER_TURNS = (\d+);$/m)[1]};
  ${LINES_MAX}
  ${source('turnsFrom')}${source('turnsBefore')}
  return { turnsFrom, turnsBefore, RENDER_TURNS, RENDER_LINES_MAX };`)();

test('the window is the last ten turns, however long each one is', () => {
  const { turnsFrom, turnsBefore, RENDER_TURNS } = counting;
  assert.equal(RENDER_TURNS, 10);
  const list = conversation(25);
  const from = turnsFrom(list, list.length);
  assert.equal(list[from].id, 'q-15', 'opens on a question, ten from the end');
  assert.equal(turnsBefore(list, from), 15);

  // Ten more each time, each starting on a question.
  const next = turnsFrom(list, from);
  assert.equal(list[next].id, 'q-5');
  // The last load takes what is left: turns 0 to 4, turn 3's extra replies included.
  assert.equal(turnsFrom(list, next), 0);
  assert.equal(turnsBefore(list, 0), 0);

  // Fewer than ten turns: all of it.
  assert.equal(turnsFrom(conversation(4), 10), 0);
  // A reply with no question before it belongs to the turn after nothing.
  const lead = [answer('x'), ...conversation(10)];
  assert.equal(turnsFrom(lead, lead.length), 1);
});

/** A scheduled ping: its question and reply, both marked aside (D394). A command's line is a user line marked the same. */
const ping = (id) => [{ id: `p-${id}`, role: 'user', content: 'ping?', scheduled: 't1', aside: 'ping' }, { id: `pr-${id}`, role: 'assistant', content: 'pong', aside: 'ping' }];
const command = (id) => ({ id: `c-${id}`, role: 'user', content: '', scheduled: 't2', aside: 'command', run: {} });

test('D424: scheduled pings and commands are drawn in the window but not counted as turns', () => {
  const { turnsFrom, turnsBefore, RENDER_LINES_MAX } = counting;
  // Twelve chat turns, then a night of hourly pings and commands.
  const night = [];
  for (let h = 0; h < 24; h += 1) night.push(...ping(h), command(h));
  const list = [...conversation(12), ...night];
  const from = turnsFrom(list, list.length);
  assert.equal(list[from].id, 'q-2', 'still ten chat turns, the pings after them drawn too');
  assert.equal(turnsBefore(list, from), 2, '"Show earlier · 2 more turns": pings are not turns');
  assert.equal(turnsBefore(list, list.length), 12);

  // Pings among the turns don't shorten the window either.
  const mixed = [];
  for (let k = 0; k < 15; k += 1) mixed.push(ask(`q-${k}`), answer(`a-${k}`), ...ping(k));
  assert.equal(mixed[turnsFrom(mixed, mixed.length)].id, 'q-5');

  // Months of pings and no chat: a bounded page, not all of them.
  assert.equal(RENDER_LINES_MAX, 100);
  const months = [...conversation(3)];
  for (let h = 0; h < 500; h += 1) months.push(...ping(h));
  const page = turnsFrom(months, months.length);
  assert.equal(months.slice(page).filter((m) => m.role === 'user').length, 100);
  assert.equal(months[page].id, 'p-400');
  assert.equal(turnsBefore(months, page), 3, 'the chat is behind Show earlier, counted');
});

/**
 * A log of nodes stacked from the top, each 100px, with a scroller that clamps
 * like a real one. `messages` is whatever the panel holds at the time, and
 * `renderTranscript` draws `messages.slice(from)` the way the real one does.
 */
function world({ previous, next, drawnFrom, scrollTop, blockAt = null }) {
  const ROW = 100;
  const state = { messages: next, renderedFrom: drawnFrom, readingEarlier: true, rails: 0, calls: [] };
  const log = {
    children: [],
    clientHeight: 400,
    _top: 0,
    get scrollHeight() { return this.children.length * ROW; },
    get scrollTop() { return this._top; },
    set scrollTop(v) { this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
    getBoundingClientRect: () => ({ top: 0 }),
  };
  const draw = (list, from) => {
    const box = function getBoundingClientRect() {
      const at = log.children.indexOf(this) * ROW - log._top;
      return { top: at, bottom: at + ROW };
    };
    log.children = list.slice(from).flatMap((m, i) => [
      // A compaction's turn (D569) stands in front of the line at `blockAt`, with its index.
      ...(blockAt === from + i ? [{ dataset: { from: String(from + i) }, classList: { contains: (c) => c === 'compact-turn' }, getBoundingClientRect: box }] : []),
      { dataset: { from: String(from + i) }, classList: { contains: () => false }, getBoundingClientRect: box },
    ]);
  };
  draw(previous, drawnFrom);
  log.scrollTop = scrollTop;
  const AT_BOTTOM_PX = 4;
  const run = new Function('log', 'state', 'AT_BOTTOM_PX', 'draw', `
    let messages = state.messages;
    let renderedFrom = state.renderedFrom;
    let readingEarlier = state.readingEarlier;
    const RENDER_TURNS = 10;
    ${LINES_MAX}
    const renderRails = () => { state.rails += 1; };
    ${source('turnsFrom')}
    ${source('atLogEnd')}
    function renderTranscript({ from = null, keep = false } = {}) {
      if (!keep) readingEarlier = false;
      renderedFrom = Number.isInteger(from) ? from : turnsFrom(messages, messages.length);
      state.calls.push({ from, keep });
      // Emptying the log takes the scroll position with it, as in a browser.
      log.children = [];
      log.scrollTop = 0;
      draw(messages, renderedFrom);
      if (!keep) log.scrollTop = log.scrollHeight;
    }
    ${source('rebuildInPlace')}
    return (previous) => {
      rebuildInPlace(previous);
      return { renderedFrom, readingEarlier };
    };
  `)(log, state, AT_BOTTOM_PX, draw);
  return { log, state, rebuild: run };
}

test('a rebuild keeps the history the reader loaded and the line they were on', () => {
  const previous = conversation(30);
  // A sync rewrote turn 0 — above what is drawn — and added a line at the end.
  const next = [ask('q-0'), answer('a-0-rewritten'), ...previous.slice(2), answer('a-late')];
  const { log, state, rebuild } = world({ previous, next, drawnFrom: 20, scrollTop: 750 });
  // 750px down, the line at the top of the view is node 7 (index 27), 50px above the fold.

  const after = rebuild(previous);

  assert.deepEqual(state.calls, [{ from: 20, keep: true }], 'drawn from where the screen was');
  assert.equal(after.renderedFrom, 20);
  assert.equal(log.scrollTop, 750, 'the same line, at the same height');
  assert.equal(after.readingEarlier, true, 'still reading history');
  assert.ok(log.scrollTop + log.clientHeight < log.scrollHeight, 'not at the end');
});

test('a line above the view that went away moves the window to the next one it can find', () => {
  const previous = conversation(30);
  // One line above the window gone, and the one the window began on.
  assert.equal(previous[20].id, 'q-9');
  const next = previous.filter((m, i) => i !== 5 && i !== 20);
  const { state, rebuild } = world({ previous, next, drawnFrom: 20, scrollTop: 300 });
  rebuild(previous);
  assert.deepEqual(state.calls, [{ from: 19, keep: true }], 'a-9, the next line still there, where it now is');
});

test('a reader at the end stays at the end through a rebuild', () => {
  const previous = conversation(30);
  const next = [...previous, answer('a-late')];
  const { log, state, rebuild } = world({ previous, next, drawnFrom: 40, scrollTop: 10_000 });
  rebuild(previous);
  assert.deepEqual(state.calls, [{ from: null, keep: false }], 'the ordinary open');
  assert.equal(log.scrollTop + log.clientHeight, log.scrollHeight);
});

test('loading earlier marks the reader as up there only when they are', () => {
  const fn = source('loadEarlier');
  assert.match(fn, /const from = turnsFrom\(messages, renderedFrom\);/, 'ten turns at a time');
  assert.match(fn, /readingEarlier = !atLogEnd\(\);/,
    'a short transcript loading more at the end is not reading history');

  // Every way back down ends it.
  const listener = panelJs.slice(panelJs.indexOf("log.addEventListener('scroll', () => {\n  if (readingEarlier"));
  assert.match(listener.slice(0, listener.indexOf('});')), /if \(readingEarlier && atLogEnd\(\)\) readingEarlier = false;/);
  assert.match(source('readerSent'), /readingEarlier = false;/);
  const end = source('endDot');
  assert.ok(end.includes('readingEarlier = false;'), 'the end dot');
  assert.ok(end.indexOf('readingEarlier = false;') < end.indexOf('log.scrollTo('), 'before it scrolls');
  assert.match(source('readerIsAway'), /if \(readingEarlier\) return false;/);

  // A sync that has to rebuild rebuilds in place; only a switch reopens at the end.
  const redraw = source('redrawTranscript');
  assert.match(redraw, /if \(!previous\) return renderTranscript\(\);/);
  assert.equal((redraw.match(/return rebuildInPlace\(previous\);/g) ?? []).length, 2);
});

/**
 * Loading earlier with the reader near the top (D564). A log of nodes of
 * their own heights, with a scroller that clamps; `anchoring` does what
 * Chrome does when lines are added or taken away above the view while it is
 * not at the very top: moves the view by as much, so what is on screen stays.
 */
function earlierWorld({ anchoring, scrollTop, drawnFrom = 20 }) {
  const messages = conversation(30);
  const node = (name, height) => ({ name, height, classList: { contains: (c) => name === 'button' && c === 'load-earlier' } });
  const log = {
    children: [],
    clientHeight: 400,
    _top: 0,
    get scrollHeight() { return this.children.reduce((sum, n) => sum + n.height, 0); },
    get scrollTop() { return this._top; },
    set scrollTop(v) { this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
    topOf(n) { let at = 0; for (const c of this.children) { if (c === n) return at - this._top; at += c.height; } return null; },
    // What the browser does on its own, at the next layout.
    moved(delta) { if (anchoring && this._top > 0) this.scrollTop = this._top + delta; },
    insertBefore(n, before) { this.children.splice(this.children.indexOf(before), 0, n); this.moved(n.height); },
    prepend(n) { this.children.unshift(n); this.moved(n.height); },
    querySelector(sel) {
      const n = this.children.find((c) => c.classList.contains(sel.slice(1)));
      return n ? { remove: () => { this.children.splice(this.children.indexOf(n), 1); this.moved(-n.height); } } : null;
    },
  };
  const withBox = (n) => Object.assign(n, { getBoundingClientRect: () => ({ top: log.topOf(n) }) });
  log.children = [withBox(node('button', 30)), ...messages.slice(drawnFrom).map((m) => withBox(node(m.id, 100)))];
  log.scrollTop = scrollTop;
  const state = { rails: 0 };
  const run = new Function('log', 'messages', 'state', 'node', `
    let renderedFrom = ${drawnFrom};
    let loadingEarlier = false;
    let readingEarlier = false;
    const AT_BOTTOM_PX = 4;
    const RENDER_TURNS = 10;
    ${LINES_MAX}
    ${source('turnsFrom')}
    ${source('atLogEnd')}
    const renderRails = () => { state.rails += 1; };
    // As the real ones do: each line put above \`before\`, in order; the button at the top.
    const drawTurns = (list, from, { before }) => { for (const m of list) log.insertBefore(node(m.id, 160), before); };
    const renderEarlierControl = () => { if (renderedFrom > 0) log.prepend(node('button', 30)); };
    ${source('loadEarlier')}
    loadEarlier();
    return { renderedFrom, readingEarlier };
  `);
  return { log, after: () => run(log, messages, state, (name, height) => withBox(node(name, height))) };
}

for (const anchoring of [true, false]) {
  for (const scrollTop of [0, 1, 100, 239]) {
    test(`loading earlier keeps the line being read where it was (D564): ${anchoring ? 'Chrome keeping the view itself' : 'no scroll anchoring'}, ${scrollTop}px down`, () => {
      const { log, after } = earlierWorld({ anchoring, scrollTop });
      const reading = log.children.find((n) => log.topOf(n) + n.height > 0 && n.name !== 'button');
      const at = log.topOf(reading);
      const { renderedFrom, readingEarlier } = after();
      assert.equal(renderedFrom, 0, 'the earlier turns were drawn');
      assert.equal(log.topOf(reading), at, `"${reading.name}" stays at ${at}px, not moved on by the lines added`);
      assert.equal(readingEarlier, true, 'up in history, not at the end');
      assert.ok(log.scrollTop + log.clientHeight < log.scrollHeight - 4, 'not at the end');
    });
  }
}

test('a reader whose top line is a compaction\'s turn stays on it through a rebuild (D569)', () => {
  const previous = conversation(30);
  const next = [...previous.slice(0, -1), answer('a-29-rewritten')];
  // The turn stands before line 24, the 5th row drawn from 20 (400px down); the line itself is the 6th.
  const { log, state, rebuild } = world({ previous, next, drawnFrom: 20, scrollTop: 420, blockAt: 24 });
  rebuild(previous);
  assert.deepEqual(state.calls, [{ from: 20, keep: true }]);
  assert.equal(log.scrollTop, 420, 'the same row — the compaction, not the line after it — at the same height');
});
