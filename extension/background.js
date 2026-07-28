import { MSG } from './lib/messages.js';
import * as agent from './lib/agent-client.js';

/**
 * Service worker — the only part of the extension that talks to the agent
 * (PLAN.md §7). UI surfaces message it; it holds the token.
 *
 * MV3 kills this worker when idle, so it keeps no state in module scope.
 */

chrome.runtime.onInstalled.addListener(() => {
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

  // Keep the message channel open for the async reply.
  return true;
});
