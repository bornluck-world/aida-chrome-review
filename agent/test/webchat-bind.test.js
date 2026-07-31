import test from 'node:test';
import assert from 'node:assert/strict';
import { bind } from '../../extension/lib/webchat.js';

/**
 * Resume's auto-return, exercised through a fake `chrome`.
 *
 * These are the paths that decide whether a paused Flow comes back or strands
 * the user on "reopen the conversation yourself", and they are all navigation
 * and matching logic — no page markup involved, so unlike the adapters they can
 * be tested without a live browser.
 */
function chromeStub({ tabs = [], activeTab = null, land = (url) => url } = {}) {
  const listeners = new Set();
  const navigations = [];
  const activated = [];
  const state = new Map(tabs.map((tab) => [tab.id, { ...tab }]));

  globalThis.chrome = {
    permissions: { contains: async () => true },
    tabs: {
      get: async (id) => {
        const tab = state.get(id);
        if (!tab) throw new Error(`No tab with id ${id}`);
        return { ...tab };
      },
      query: async () => (activeTab ? [{ ...activeTab }] : []),
      update: async (id, props) => {
        const tab = state.get(id) ?? { id };
        if (props.url !== undefined) {
          navigations.push({ id, url: props.url });
          tab.url = land(props.url);
          state.set(id, tab);
          // Fires on a macrotask so the listener waitForComplete registers
          // immediately after this promise resolves is already in place.
          setTimeout(() => {
            for (const listener of [...listeners]) listener(id, { status: 'complete' });
          }, 0);
        }
        if (props.active) activated.push(id);
        return { ...tab };
      },
      onUpdated: {
        addListener: (listener) => listeners.add(listener),
        removeListener: (listener) => listeners.delete(listener),
      },
    },
    scripting: {
      executeScript: async () => [{ result: { ok: true, count: 3, text: 'hi' } }],
    },
  };

  return { navigations, activated };
}

const BOUND = '6a6c57df-2c28-83ec-97d1-b3b7b205b5dd';
const OTHER = '11111111-2222-3333-4444-555555555555';

test('resume steers the bound tab back to its own conversation', async () => {
  const stub = chromeStub({
    tabs: [{ id: 7, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 }],
    activeTab: { id: 99, url: 'https://example.com/', windowId: 1 },
  });

  const bound = await bind({
    site: 'chatgpt',
    requireConversation: true,
    tabId: 7,
    conversationId: BOUND,
  });

  assert.equal(bound.tabId, 7, 'the run keeps its own tab rather than adopting the active one');
  assert.equal(bound.conversationId, BOUND);
  assert.deepEqual(stub.navigations, [{ id: 7, url: `https://chatgpt.com/c/${BOUND}` }]);
  assert.deepEqual(stub.activated, [7], 'the tab is brought to the front for the next submit');
});

test('a tab that wandered off the site entirely is brought back too', async () => {
  const stub = chromeStub({
    tabs: [{ id: 7, url: 'https://news.example.com/article', windowId: 1 }],
    activeTab: null,
  });

  const bound = await bind({
    site: 'chatgpt',
    requireConversation: true,
    tabId: 7,
    conversationId: BOUND,
  });

  assert.equal(bound.conversationId, BOUND);
  assert.equal(stub.navigations.length, 1);
});

test('the conversation id is the identity, not the URL string', async () => {
  // ChatGPT answers /c/<id> for a conversation that lives in a project by
  // rewriting the URL to include the project. Comparing links verbatim would
  // reject the page it had just successfully navigated to.
  const stub = chromeStub({
    tabs: [{ id: 7, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 }],
    land: (url) => url.replace('/c/', '/g/g-p-6a4215e40a488191886b1a7dc276a523-zte-pr-auditor/c/'),
  });

  const bound = await bind({
    site: 'chatgpt',
    requireConversation: true,
    tabId: 7,
    conversationId: BOUND,
  });

  assert.equal(bound.conversationId, BOUND);
  assert.equal(stub.navigations.length, 1);
});

test('a near-miss id is not a match', async () => {
  // Nothing here is a prefix or partial comparison. A conversation whose id
  // merely starts with the bound one must fail the same way any other would.
  chromeStub({
    tabs: [{ id: 7, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 }],
    land: () => `https://chatgpt.com/c/${BOUND}-9`,
    activeTab: { id: 99, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 },
  });

  const bound = await bind({
    site: 'chatgpt',
    requireConversation: true,
    tabId: 7,
    conversationId: BOUND,
  });

  // Steering failed, so it fell back to the active tab — and reports that
  // tab's id, which is what lets flow.resume refuse with conversation_changed
  // rather than resuming against the wrong chat.
  assert.equal(bound.tabId, 99);
  assert.equal(bound.conversationId, OTHER);
});

test('a signed-out redirect to the home page is not treated as success', async () => {
  chromeStub({
    tabs: [{ id: 7, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 }],
    land: () => 'https://chatgpt.com/',
    activeTab: null,
  });

  await assert.rejects(
    () => bind({ site: 'chatgpt', requireConversation: true, tabId: 7, conversationId: BOUND }),
    (err) => err.code === 'not_chatgpt_tab',
    'with no active tab to fall back to, this must fail rather than bind the home page',
  );
});

test('a closed bound tab falls back to the active tab without navigating', async () => {
  const stub = chromeStub({
    tabs: [],
    activeTab: { id: 99, url: `https://chatgpt.com/c/${BOUND}`, windowId: 1 },
  });

  const bound = await bind({
    site: 'chatgpt',
    requireConversation: true,
    tabId: 7,
    conversationId: BOUND,
  });

  assert.equal(bound.tabId, 99, 'the run rebinds to whatever tab now shows the conversation');
  assert.equal(bound.conversationId, BOUND);
  assert.deepEqual(stub.navigations, [], 'there is no tab left to steer');
});

test('Start still binds the active tab, with nothing to steer toward', async () => {
  const stub = chromeStub({
    tabs: [{ id: 7, url: `https://chatgpt.com/c/${OTHER}`, windowId: 1 }],
    activeTab: { id: 99, url: `https://chatgpt.com/c/${BOUND}`, windowId: 1 },
  });

  const bound = await bind({ site: 'chatgpt', requireConversation: true });

  assert.equal(bound.tabId, 99);
  assert.deepEqual(stub.navigations, [], 'no run is bound yet, so nothing is steered');
});
