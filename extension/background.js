import { MSG, PORT_CHAT } from './lib/messages.js';
import * as agent from './lib/agent-client.js';
import { startBridge } from './lib/bridge.js';
import { getPageContext, activeTab, assertScriptable } from './lib/page.js';

/**
 * Service worker — the only part of the extension that talks to the agent
 * (PLAN.md §7). UI surfaces message it; it holds the token.
 *
 * MV3 kills this worker when idle, so it keeps no state in module scope.
 */

// Hold the agent bridge open so MCP browser tools can reach this browser.
// MV3 will still kill the worker; the bridge reconnects on each wake.
startBridge();
chrome.runtime.onStartup?.addListener(() => startBridge());

chrome.runtime.onInstalled.addListener(() => {
  startBridge();
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('[aida] sidePanel behavior', err));
});

const handlers = {
  [MSG.HEALTH]: ({ port }) => agent.health(port),
  [MSG.PAIR]: ({ code, port }) => agent.pair({ code, port }),
  [MSG.UNPAIR]: () => agent.unpair().then(() => ({ unpaired: true })),
  [MSG.STATUS]: () => agent.status(),
  [MSG.WHOAMI]: () => agent.whoami(),
  [MSG.PROVIDERS]: () => agent.providers(),
  [MSG.TEST_PROVIDER]: ({ name }) => agent.testProvider(name),
  [MSG.EXEC_DECISION]: ({ jobId, approved }) => agent.execDecision({ jobId, approved }),
  [MSG.EXEC_KILL]: ({ jobId }) => agent.execKill({ jobId }),
  [MSG.PAGE_CONTEXT]: async () => {
    const tab = await activeTab();
    assertScriptable(tab);
    return getPageContext(tab.id);
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) {
    sendResponse({ ok: false, error: 'unknown_message_type' });
    return false;
  }

  handler(message.payload ?? {})
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.code ?? err?.message ?? 'failed' }));

  return true; // keep the channel open for the async reply
});

/**
 * Chat streaming over a long-lived port. The port disconnecting — panel
 * closed, user hit stop — aborts the fetch, which closes the socket, which
 * the agent uses to abort the provider stream. That chain is the reason this
 * isn't sendMessage.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_CHAT) return;

  const controller = new AbortController();
  let active = false;

  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'abort') return controller.abort();
    if (msg?.type !== 'start' || active) return;
    active = true;

    try {
      for await (const event of agent.chat({ ...msg.payload, signal: controller.signal })) {
        if (controller.signal.aborted) break;
        port.postMessage(event);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        port.postMessage({
          type: 'error',
          code: err?.code ?? 'failed',
          message: err?.message ?? String(err),
        });
      }
    } finally {
      // The panel may already be gone; posting into a dead port throws.
      try {
        port.postMessage({ type: 'closed' });
      } catch {
        /* port already disconnected */
      }
    }
  });
});
