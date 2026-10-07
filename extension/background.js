import { MSG, PORT_AWAKE, PORT_CHAT, PORT_TURN } from './lib/messages.js';
import { createHandlers, dispatch, servePort } from './lib/worker-handlers.js';
import * as agent from './lib/agent-client.js';
import { startBridge, stopBridge } from './lib/bridge.js';
import { keepAwake, panelAwake, restoreKeepAwake } from './lib/power.js';
// `page.js` still serves the bridge — Flow and the relay drive a page through
// the extension, where a host permission is exactly what makes that possible.
// What left is the panel's own Page and Tabs buttons, which now go through the
// agent over CDP.
import { activeTab } from './lib/page.js';

/**
 * Service worker — the only part of the extension that talks to the agent
 * (PLAN.md §7). UI surfaces message it; it holds the token.
 *
 * MV3 kills this worker when idle, so it keeps no state in module scope.
 */

/**
 * Hold the agent bridge open so browser tools can reach this browser.
 *
 * The reconnect loop inside `startBridge` only survives as long as the worker
 * does — and MV3 kills idle workers, taking the loop with it. Nothing inside
 * the worker can then wake it, so if the agent restarts while the worker is
 * dead the bridge stays down permanently. Verified: that is exactly what
 * happens without the alarm below.
 *
 * An alarm is the only thing that reliably revives a dead MV3 worker. Every
 * wake re-runs this top-level code, which re-establishes the bridge.
 */
const KEEPALIVE_ALARM = 'aida-bridge-keepalive';

function ensureBridge() {
  startBridge();
  // Same pair of triggers as the bridge, for the same reason: a worker that
  // came back from the dead holds no keep-awake request, and the only record
  // that one was wanted is in storage. This also drops a hold nobody has
  // refreshed, which is what releases the machine when the agent is killed.
  restoreKeepAwake().catch((err) => console.warn('[aida] keepAwake restore', err));
  // Chrome enforces a 30s floor on alarm periods.
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
}

/**
 * Clicking the toolbar icon opens the side panel.
 *
 * This was `false`, and there is no `action.onClicked` listener either, so the
 * icon did nothing at all — the only way in was the *Dock* button inside the
 * panel, which you cannot reach until the panel is already open.
 *
 * Set on every worker start, not just `onInstalled`. The preference is
 * persistent, so an install that already recorded `false` would keep it
 * forever otherwise, and an MV3 worker is restarted constantly — this is the
 * one hook guaranteed to run again.
 *
 * With this enabled Chrome opens the panel itself and `action.onClicked` never
 * fires, which is why there is no listener to add alongside it.
 */
function ensurePanelOpensOnIconClick() {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('[aida] sidePanel behavior', err));
}

ensureBridge();
ensurePanelOpensOnIconClick();
chrome.runtime.onStartup?.addListener(ensureBridge);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM) return;
  startBridge();
  restoreKeepAwake().catch((err) => console.warn('[aida] keepAwake restore', err));
});

chrome.runtime.onInstalled.addListener(() => {
  ensureBridge();
  ensurePanelOpensOnIconClick();
});

/**
 * Hold this worker open while a call waits on a person.
 *
 * MV3 kills the worker after ~30s with no extension-API activity, and **a
 * pending `fetch` is not activity** — the same fact `agent-client.js` keeps
 * the chat stream alive against. A file dialog is the worst case for it:
 * browsing to a folder takes longer than 30s often enough, and the worker
 * going down takes the socket with it, so the dialog is answered into nothing
 * and the panel is told the agent is unreachable.
 *
 * `getPlatformInfo` is an extension API call and therefore resets the idle
 * timer. 15s against the 30s limit is the same two-fold margin the agent's
 * keepalive comment settles on.
 */
async function whileWaiting(work) {
  const tick = setInterval(() => { chrome.runtime.getPlatformInfo?.(() => {}); }, 15_000);
  try {
    return await work();
  } finally {
    clearInterval(tick);
  }
}

const handlers = createHandlers({
  // Held open by `whileWaiting`, above: a file dialog is the call most likely
  // to outlast the worker's idle timer.
  [MSG.FILE_PICK]: () => whileWaiting(() => agent.pickFiles()),
  // One model call, which can outlast the idle timer just as a dialog can.
  [MSG.CHAT_DRAFT_INSTRUCTION]: (body) => whileWaiting(() => agent.draftInstruction(body)),
  [MSG.RESTART_BRIDGE]: async () => {
    // The instance name is sent when the stream opens, so a rename only takes
    // effect on a fresh connection. startBridge() no-ops while one is already
    // running, which is why this has to stop first.
    stopBridge();
    await new Promise((r) => setTimeout(r, 250));
    startBridge();
    return { restarted: true };
  },
  [MSG.OPEN_SIDE_PANEL]: async () => {
    const tab = await activeTab();
    if (tab?.windowId) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      return { opened: true };
    }
    return { opened: false, error: 'no_window' };
  },
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  dispatch(handlers, message).then(sendResponse);
  return true; // keep the channel open for the async reply
});

/**
 * A turn that is still going after 15 seconds keeps the machine up.
 *
 * Taken on the ping rather than at `start`, which makes the rule fall out for
 * free: pings only begin once a turn has run longer than the agent's
 * heartbeat, so an ordinary question never touches the power state and an
 * hour-long agentic run holds it the whole way.
 *
 * Refreshed, never released. The hold is one request shared with Flow
 * ([D57](../SUMMARIZE.md#d57)) and releasing here would drop a Flow run's hold
 * along with this turn's. Its 5-minute TTL is the designed way out: stop
 * refreshing and the keepalive alarm drops it.
 *
 * Chat and turn-follow ports only, as before: a job or a browser step is not a
 * turn, and neither ever held the machine.
 */
const holdAwake = () => keepAwake({ level: 'system' }).catch((err) => console.warn('[aida] keepAwake', err));

/**
 * An open panel keeps the screen on (`display`). Counted, because each window
 * has its own panel and one closing must not drop the others' hold. The count
 * is lost with the worker, and so are the ports: every panel reconnects, which
 * counts it again.
 */
const awakePanels = new Set();
const panelHold = (open) => panelAwake({ open }).catch((err) => console.warn('[aida] panelAwake', err));

function serveAwake(port) {
  awakePanels.add(port);
  panelHold(true);
  port.onMessage.addListener((msg) => { if (msg?.type === 'awake') panelHold(true); });
  port.onDisconnect.addListener(() => {
    awakePanels.delete(port);
    if (awakePanels.size === 0) panelHold(false);
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_AWAKE) return serveAwake(port);
  const turnLike = port.name === PORT_CHAT || port.name === PORT_TURN;
  servePort(port, { onPing: turnLike ? holdAwake : null });
});
