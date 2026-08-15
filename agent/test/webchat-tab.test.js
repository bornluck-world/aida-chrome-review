import test from 'node:test';
import assert from 'node:assert/strict';
import { poll, submit } from '../../extension/lib/webchat.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_ROOT } from '../src/paths.js';

/**
 * What the extension does with the tab, and what it does when the tab is not
 * there any more.
 *
 * Both are decided entirely by `chrome.*` calls and their return values, so a
 * stub reaches them — unlike the adapters, which are page markup and need a
 * live browser. The two behaviours here are the ones a long unattended run
 * depends on: a page that cannot be read must say so, and a run must not drag
 * the browser in front of whatever the user is doing.
 */
function chromeStub({
  tab = { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: true },
  inject = async () => [{ result: { ok: true, before: { count: 0, text: '' } } }],
  // The tab the user is actually on, when it is not the chat tab. Without a
  // second tab in the window there is nothing to hand the foreground back to.
  foreground = 99,
  // What the launcher recorded about this browser (see cdp/set-instance.mjs).
  headless = false,
} = {}) {
  const focused = [];
  const activated = [];
  const state = { ...tab };
  let front = state.active ? state.id : foreground;

  globalThis.chrome = {
    permissions: { contains: async () => true },
    storage: { local: { get: async () => ({ headless }) } },
    tabs: {
      get: async (id) => {
        if (id !== state.id) throw new Error(`No tab with id ${id}`);
        return { ...state };
      },
      query: async (q = {}) => {
        // Answer the question actually asked. "Which tab is active in this
        // window" is not "the chat tab", and conflating the two would make a
        // broken restore look like a working one.
        if (q.active && front !== state.id) {
          return [{ id: front, windowId: state.windowId, active: true }];
        }
        return [{ ...state }];
      },
      update: async (id, props) => {
        if (props.active) {
          activated.push(id);
          front = id;
          state.active = id === state.id;
        }
        return { ...state };
      },
      onUpdated: { addListener: () => {}, removeListener: () => {} },
    },
    windows: {
      update: async (id, props) => {
        if (props.focused) focused.push(id);
        return { id };
      },
    },
    scripting: { executeScript: inject },
  };

  return { focused, activated, state, get front() { return front; } };
}

test('a page that cannot be read is an error, not a quiet "no reply yet"', async () => {
  // `executeScript` resolves with one entry per frame it injected into, so an
  // empty array means it injected into none — a discarded tab, a crashed
  // renderer, an error page. This used to arrive as `undefined` and get spread
  // into the poll response, where a missing `started` reads exactly like a
  // conversation that has not answered yet. The Flow loop then polled a dead
  // tab forever, and logged nothing, because every one of those polls was
  // identical to the last.
  chromeStub({ inject: async () => [] });

  await assert.rejects(
    () => poll({ site: 'chatgpt', tabId: 7 }),
    (err) => err.code === 'page_unreachable',
  );
});

test('a page function that answers with nothing is an error too', async () => {
  chromeStub({ inject: async () => [{ result: undefined }] });

  await assert.rejects(
    () => poll({ site: 'chatgpt', tabId: 7 }),
    (err) => err.code === 'page_unreachable',
  );
});

test('a poll that works still reports the page state', async () => {
  chromeStub({
    inject: async () => [{ result: { started: true, generating: false, text: 'hello' } }],
  });

  const state = await poll({ site: 'chatgpt', tabId: 7 });
  assert.equal(state.started, true);
  assert.equal(state.text, 'hello');
  assert.equal(state.conversationId, 'abc');
});

test('a tab already on top is typed into without touching the window', async () => {
  // Chrome may be behind the user's editor while the conversation is the tab on
  // top of its own window. Raising the window there steals the operating
  // system's focus for nothing — `composer.focus()` inside the page sets
  // `document.activeElement` regardless — and on a long run it does so once per
  // call, for hours.
  const stub = chromeStub();

  await submit({ site: 'chatgpt', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.focused, [], 'the window must be left where the user put it');
  assert.deepEqual(stub.activated, [], 'and the tab was already active');
});

test('a site with no busy control is still not typed into mid-reply', async () => {
  // The guard above this one asks the page whether it is generating, and that
  // answer is only as good as the affordance the site chose to render. DeepSeek
  // has none — no stop control, no aria-busy, nothing, fingerprinted across a
  // whole streaming reply — so `generating` is permanently false there and every
  // submit sailed through. On Flow the thing being typed is a command result,
  // so the model loses the reply it was halfway through and the run carries on
  // as though it had been read.
  //
  // Growing text is the signal every site has, because it is the reply itself.
  let snapshots = 0;
  chromeStub({
    tab: { id: 7, url: 'https://chat.deepseek.com/a/chat/s/abc', windowId: 1, active: true },
    inject: async ({ func }) => {
      // Exactly what DeepSeek reports: never generating, whatever is happening.
      if (func.name === 'pageProbe') return [{ result: { ok: true, generating: false } }];
      if (func.name === 'pageSnapshot') {
        snapshots += 1;
        return [{ result: { count: 3, text: 'a reply still arriv'.slice(0, 12 + snapshots) } }];
      }
      return [{ result: { ok: true } }];
    },
  });

  await assert.rejects(
    () => submit({ site: 'deepseek', tabId: 7, prompt: 'AIDA_RESULT …' }),
    (err) => err.code === 'busy',
  );
  assert.equal(snapshots, 2, 'the decision is made by comparing two reads, not one');
});

test('a transcript that has stopped moving is typed into', async () => {
  // The other half, and the one that matters more: this check must not turn a
  // settled conversation into a permanent refusal. Identical snapshots mean
  // nothing is being written.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chat.deepseek.com/a/chat/s/abc', windowId: 1, active: true },
    inject: async ({ func }) => {
      if (func.name === 'pageProbe') return [{ result: { ok: true, generating: false } }];
      if (func.name === 'pageSnapshot') return [{ result: { count: 3, text: 'settled' } }];
      return [{ result: { ok: true, before: { count: 3, text: 'settled' } } }];
    },
  });

  const result = await submit({ site: 'deepseek', tabId: 7, prompt: 'AIDA_RESULT …' });
  assert.equal(result.site, 'deepseek', 'a quiet page accepts the message');
  assert.deepEqual(stub.focused, []);
});

test('a tab buried in its window is brought forward before typing', async () => {
  // The case the focus flag exists for: a background tab cannot take focus, so
  // the composer stays empty, the send control never renders, and the turn dies
  // on a timeout with nothing to explain it.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: false },
  });

  await submit({ site: 'chatgpt', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.activated, [7, 99], 'taken to type, then handed back');
  assert.deepEqual(stub.focused, [1]);
});

test('the tab the user was on is put back in front afterwards', async () => {
  // Focus is needed for the instant of typing and nothing else — polling for
  // the reply needs none. A run sends every few minutes for hours, and without
  // this each send permanently keeps whatever tab the user had switched to.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: false },
    foreground: 42,
  });

  await submit({ site: 'chatgpt', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.activated, [7, 42]);
  assert.equal(stub.front, 42, 'the user is left looking at what they were looking at');
});

test('a site that stalls in the background keeps the foreground', async () => {
  // The measurement this whole flag exists for. Same harness, one prompt each:
  // ChatGPT finished its reply in 18s from a background tab; Gemini sat at
  // `generating` with empty text for 120s and only finished once its tab came
  // forward. Handing the tab back on Gemini would hang every single turn —
  // strictly worse than taking the tab in the first place.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://gemini.google.com/app/abc', windowId: 1, active: false },
    foreground: 42,
  });

  await submit({ site: 'gemini', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.activated, [7], 'taken, and deliberately kept');
  assert.equal(stub.front, 7);
});

test('a headless browser has no foreground worth handing back', async () => {
  // Nobody is looking at it, so the switch would be cost with no benefit.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: false },
    foreground: 42,
    headless: true,
  });

  await submit({ site: 'chatgpt', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.activated, [7]);
  assert.equal(stub.front, 7);
});

test('a submit that fails still hands the foreground back', async () => {
  // It has already taken the tab by the time anything can go wrong, and
  // keeping it *because* the send failed is the worst version of this.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: false },
    foreground: 42,
    inject: async ({ func }) => {
      if (func.name === 'pageProbe') return [{ result: { ok: true, generating: false } }];
      if (func.name === 'pageSnapshot') return [{ result: { count: 0, text: '' } }];
      return [{ result: { ok: false, error: 'send_rejected' } }];
    },
  });

  await assert.rejects(
    () => submit({ site: 'chatgpt', tabId: 7, prompt: 'x'.repeat(50), focus: true }),
    (err) => err.code === 'send_rejected',
  );
  assert.equal(stub.front, 42);
});

test('a short refused message is not blamed on its length', async () => {
  // "most likely too long (14 characters)" was the message the first time a
  // relay turn hit a site that was not accepting input at all. Length is a
  // cause, not the cause, and a confident wrong diagnosis sends the reader
  // looking in the wrong place.
  const src = readFileSync(join(REPOSITORY_ROOT, 'extension', 'lib', 'webchat.js'), 'utf8');
  assert.match(src, /const long = prompt\.length > 2_000;/);
  assert.match(src, /did not accept the message/);
  assert.match(src, /signed out, rate limited, or on a landing page/);
});
