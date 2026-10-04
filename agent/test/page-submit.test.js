import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { pageSubmit, SITES } from '../../extension/lib/sites/index.js';

/**
 * `pageSubmit` run against a fake page, rather than read as text.
 *
 * The rest of the site tests assert on the source string, which is the right
 * tool for "does this adapter declare a send selector" and the wrong one for
 * "does this branch do anything". A textual assertion is satisfied by the code
 * that was written to satisfy it - it cannot tell whether the branch is
 * reachable, and every silent failure this function has shipped was an
 * unreachable branch.
 *
 * So the function is compiled and called for real, in a `vm` context holding
 * the smallest DOM it actually touches. That also exercises it the way both
 * transports run it - as a string, with no module around it - which is the
 * property that broke three commits in a row.
 */

/**
 * A clock the test drives, so waiting costs nothing.
 *
 * These paths wait tens of seconds by design: five for the send control, six
 * for a refusal turn, and up to two minutes for a large upload. Waiting for
 * real would put every one of them past the suite's 15s per-test cap, and
 * would make this file slower than everything else put together.
 */
function fakeClock() {
  let now = 1_000_000;
  let next = 1;
  const timers = new Map();

  const api = {
    Date: { now: () => now },
    setTimeout(fn, ms = 0) {
      const id = next;
      next += 1;
      timers.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    elapsed: () => now - 1_000_000,
  };

  /** Run a promise to settlement, jumping the clock to each timer in turn. */
  api.run = async (promise) => {
    let settled = false;
    let value;
    let failure;
    promise.then((v) => { value = v; settled = true; }, (e) => { failure = e; settled = true; });

    for (let guard = 0; guard < 200_000 && !settled; guard += 1) {
      // Let every already-resolved continuation run before moving time on.
      await new Promise((resolve) => setImmediate(resolve));
      if (settled || timers.size === 0) break;
      const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      timers.delete(id);
      now = Math.max(now, timer.at);
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
    if (failure) throw failure;
    assert.ok(settled, 'the page function settled');
    return value;
  };
  return api;
}

function fakePage({
  sendStaysDisabled = false,
  pasteMakesTile = false,
  uploadMs = 0,
  clearAfterMs = 0,
  hiddenComposerFirst = false,
} = {}) {
  const clock = fakeClock();
  const seen = { events: [], typed: 0, tiles: 0, staged: 0, uploadedAt: 0, pasted: null, deliberate: false, sent: 0, focused: null };

  // Rendered, so it has a layout box. Typing goes where focus is, as it does
  // in a browser: that is what makes a composer picked wrongly observable.
  const node = (extra) => ({
    dispatchEvent(event) { seen.events.push(event.type); return true; },
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    getClientRects: () => [{ x: 0, y: 0, width: 10, height: 10 }],
    focus() { seen.focused = this; },
    ...extra,
  });

  const composer = node({
    tagName: 'DIV',
    innerText: '',
    textContent: '',
    replaceChildren(...kids) { this.innerText = kids.map((k) => k.textContent).join(''); },
  });

  const send = node({
    tagName: 'BUTTON',
    disabled: false,
    attrs: { 'aria-disabled': 'true' },
    getAttribute(name) { return this.attrs[name] ?? null; },
    click() { seen.sent += 1; },
    dispatchEvent(event) {
      seen.events.push(event.type);
      // A disabled button does nothing when pressed - which is one of the
      // failures being reproduced, so the fake has to ignore it too.
      const live = this.attrs['aria-disabled'] !== 'true' && !this.disabled;
      if (event.type !== 'click' || !live) return true;
      // The site holds the text until the server accepts the message, so a
      // large one sits in the composer for as long as its upload takes.
      if (clearAfterMs) clock.setTimeout(() => { composer.innerText = ''; }, clearAfterMs);
      else composer.innerText = '';
      // A staged card moves into the transcript rather than vanishing: it is
      // still a tile, just no longer a removable one.
      seen.tiles += seen.staged;
      seen.staged = 0;
      return true;
    },
  });

  const refreshSend = () => {
    const full = composer.innerText.length > 0;
    send.attrs['aria-disabled'] = sendStaysDisabled || !full ? 'true' : 'false';
    // A staged card enables send - but only once its bytes are up. The tile
    // renders first, which is the trap this reproduces.
    if (seen.staged > 0) send.attrs['aria-disabled'] = seen.uploadedAt > clock.Date.now() ? 'true' : 'false';
  };

  // ChatGPT's new-chat composer, kept mounted inside a conversation under a
  // `display: none` parent and ahead of the visible one in the document.
  const hidden = node({
    tagName: 'DIV',
    innerText: '',
    textContent: '',
    getClientRects: () => [],
    replaceChildren(...kids) { this.innerText = kids.map((k) => k.textContent).join(''); },
  });

  const sel = SITES.chatgpt.selectors;
  const match = (query) => {
    if (query === sel.composer) return hiddenComposerFirst ? [hidden, composer] : [composer];
    if (query === sel.send) { refreshSend(); return [send]; }
    // Sent cards stay in the transcript, so the tile count never falls back to
    // zero; only a staged card can be removed.
    if (query === sel.attach.tile) return Array.from({ length: seen.tiles + seen.staged }, () => node({}));
    if (query === sel.attach.remove) return Array.from({ length: seen.staged }, () => node({}));
    if (query.includes('data-message-author-role="user"')) {
      // Virtualized, like ChatGPT's: sending unmounts the oldest turn as it
      // mounts the new one, so the count does not move.
      return Array.from({ length: 3 }, () => node({ innerText: '' }));
    }
    return [];
  };

  const document = {
    documentElement: {
      setAttribute(name) { if (name === 'data-aida-paste') seen.deliberate = true; },
      removeAttribute() {},
      hasAttribute: () => false,
    },
    querySelector: (q) => match(q)[0] ?? null,
    querySelectorAll: (q) => match(q),
    createRange: () => ({ selectNodeContents() {} }),
    createElement: () => ({ textContent: '' }),
    execCommand(command, _show, text) {
      const target = seen.focused ?? composer;
      if (command === 'insertText') { seen.typed += 1; target.innerText = text; }
      if (command === 'delete') target.innerText = '';
      return true;
    },
  };

  const evt = (type, init) => ({ type, ...init });
  const getSelection = () => ({ removeAllRanges() {}, addRange() {} });
  const context = {
    document,
    getSelection,
    window: { getSelection, HTMLTextAreaElement: { prototype: {} }, HTMLInputElement: { prototype: {} } },
    Date: clock.Date,
    TextEncoder,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Promise,
    InputEvent: function (type, init) { return evt(type, init); },
    PointerEvent: function (type, init) { return evt(type, init); },
    MouseEvent: function (type, init) { return evt(type, init); },
    KeyboardEvent: function (type, init) { return evt(type, init); },
    ClipboardEvent: function (type, init) {
      seen.pasted = init.clipboardData.text;
      if (pasteMakesTile) { seen.staged = 1; seen.uploadedAt = clock.Date.now() + uploadMs; }
      return evt(type, init);
    },
    DataTransfer: function () {
      return { text: '', setData(_type, value) { this.text = value; } };
    },
  };

  /** Compile the shipped function from its source, the way both transports do. */
  const submit = (prompt) => clock.run(runInNewContext(`(${pageSubmit.toString()})`, context)(sel, prompt));
  return { submit, seen, clock, sel, composer, hidden };
}

const LONG = 'a result\nwith several lines\n'.repeat(40);

test('a send control that stays disabled is a refusal, and the text goes as a file', async () => {
  // ChatGPT refuses an over-long message in the browser, before any request:
  // the button renders aria-disabled="true" and stays there for as long as the
  // text is in the composer. Measured with a 286,914-character result - the
  // text was all there, the button was there, aria-disabled never moved off
  // true. The old loop could not tell that from a button that had not mounted,
  // so it fell through to the untrusted-Enter fallback, which Lexical ignores,
  // and returned ok:true with a warning nobody reads.
  const page = fakePage({ sendStaysDisabled: true, pasteMakesTile: true });
  const result = await page.submit(LONG);

  assert.equal(result.ok, true);
  assert.equal(result.viaPaste, true, 'it went as a file, not as a message');
  assert.equal(result.viaEnter, undefined, 'and never reached the Enter fallback');
  assert.equal(page.seen.pasted, LONG, 'the whole result was offered to the paste');
  assert.ok(page.seen.deliberate, "AIDA's own content script was told to stand aside");
  assert.equal(page.seen.staged, 0, 'the card went with the message rather than staying staged');
});

test('the paste is sent with a real press, not with .click()', async () => {
  // Measured on chatgpt.com: after `send.click()` the file card was still
  // staged, the button was enabled, and nothing had been sent. The handler is
  // bound to pointer events, which .click() never emits.
  const page = fakePage({ sendStaysDisabled: true, pasteMakesTile: true });
  await page.submit(LONG);

  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    assert.ok(page.seen.events.includes(type), `the press includes ${type}`);
  }
  assert.equal(page.seen.sent, 0, 'and not through the element .click() method');
});

test('the card is not sent while its bytes are still going up', async () => {
  // The tile renders as soon as the paste is accepted, not when the upload
  // finishes, and the site keeps send disabled in between. Measured live: the
  // press went out against a disabled button, the function reported ok, and
  // the card sat staged in the composer with nothing sent - the same silent
  // hang the whole paste path exists to avoid, one step further along.
  const page = fakePage({ sendStaysDisabled: true, pasteMakesTile: true, uploadMs: 4_000 });
  const result = await page.submit(LONG);

  assert.equal(result.ok, true);
  assert.equal(result.viaPaste, true);
  assert.equal(page.seen.staged, 0, 'the card went rather than staying staged');
});

test('an ordinary message still goes as a message', async () => {
  // The guards above must not turn every send into a file upload.
  const page = fakePage();
  const result = await page.submit('hello');

  assert.equal(result.ok, true);
  assert.equal(result.viaPaste, undefined, 'no paste was needed');
  assert.equal(page.seen.pasted, null);
  assert.ok(page.seen.events.includes('pointerdown'), 'send was pressed');
});

test('the prompt goes into the composer on screen, not a hidden one ahead of it', async () => {
  // ChatGPT keeps its new-chat composer mounted inside a conversation, hidden
  // and first in the page. Taking the first match typed every Flow prompt into
  // it: nothing visible changed, no Send rendered, and the run never started.
  const page = fakePage({ hiddenComposerFirst: true });
  const result = await page.submit('hello');

  assert.equal(result.ok, true);
  assert.equal(page.seen.focused, page.composer, 'the visible composer was the one focused');
  assert.equal(page.hidden.innerText, '', 'nothing was typed into the hidden one');
  assert.ok(page.seen.events.includes('pointerdown'), 'send was pressed');
});

test('the wait for a message to land scales with the message', async () => {
  // The site holds the text in the composer until the server accepts it, so
  // the wait is an upload and one number is right for exactly one size.
  // Measured on chatgpt.com: a 204,800-character result kept every character
  // for 25.9 seconds after the press - the old fifteen-second window reported
  // that as send_rejected, twice, for a message that had gone through and been
  // answered. And the failure path wipes the composer on the way out, which
  // means clearing a message the site is still uploading.
  const page = fakePage({ clearAfterMs: 25_900 });
  const result = await page.submit('x'.repeat(200 * 1024));

  assert.equal(result.ok, true, 'a slow upload is not a refusal');
  assert.equal(result.error, undefined);
});

test('a small message is still given up on quickly', async () => {
  // The scaling must not turn a real refusal into a two-minute wait.
  const page = fakePage({ clearAfterMs: 300_000 });
  const result = await page.submit('hello');

  assert.equal(result.ok, false);
  assert.equal(result.error, 'send_rejected');
  assert.ok(page.clock.elapsed() < 40_000, `gave up after ${page.clock.elapsed()}ms of page time`);
});

test('past the ceiling a site declares, the composer is never touched', async () => {
  // Everything else here can recover from a refusal, and does - but it costs a
  // full round trip to find out: type a quarter of a megabyte, wait five
  // seconds for a send control that is never going to enable, and only then
  // paste. A size known to be refused is known before any of that.
  const page = fakePage({ sendStaysDisabled: true, pasteMakesTile: true });
  const result = await page.submit('x'.repeat(300 * 1024));

  assert.equal(result.ok, true);
  assert.equal(result.viaPaste, true);
  assert.equal(page.seen.typed, 0, 'nothing was typed into the composer');
});

test('the ceiling is bytes, so multi-byte text is not underweighed', async () => {
  // A result is not always ASCII: a stack trace with box-drawing, a path with
  // CJK in it, a log with emoji. Counting characters lets a message a third
  // over the line read as comfortably under it.
  const threeBytesEach = '中'.repeat(100 * 1024);   // 100k chars, 300 KB
  assert.equal(new TextEncoder().encode(threeBytesEach).length, 300 * 1024);

  const page = fakePage({ sendStaysDisabled: true, pasteMakesTile: true });
  const result = await page.submit(threeBytesEach);

  assert.equal(result.viaPaste, true, 'counted by weight, not by length');
  assert.equal(page.seen.typed, 0);
});
