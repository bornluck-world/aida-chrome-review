import test from 'node:test';
import assert from 'node:assert/strict';
import { poll, submit } from '../../extension/lib/webchat.js';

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
} = {}) {
  const focused = [];
  const activated = [];
  const state = { ...tab };

  globalThis.chrome = {
    permissions: { contains: async () => true },
    tabs: {
      get: async (id) => {
        if (id !== state.id) throw new Error(`No tab with id ${id}`);
        return { ...state };
      },
      query: async () => [{ ...state }],
      update: async (id, props) => {
        if (props.active) {
          activated.push(id);
          state.active = true;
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

  return { focused, activated, state };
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

test('a tab buried in its window is brought forward before typing', async () => {
  // The case the focus flag exists for: a background tab cannot take focus, so
  // the composer stays empty, the send control never renders, and the turn dies
  // on a timeout with nothing to explain it.
  const stub = chromeStub({
    tab: { id: 7, url: 'https://chatgpt.com/c/abc', windowId: 1, active: false },
  });

  await submit({ site: 'chatgpt', tabId: 7, prompt: 'hi', focus: true });

  assert.deepEqual(stub.activated, [7]);
  assert.deepEqual(stub.focused, [1]);
});
