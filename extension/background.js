import { MSG, PORT_BROWSER, PORT_CHAT, PORT_JOB, PORT_TURN } from './lib/messages.js';
import * as agent from './lib/agent-client.js';
import { startBridge, stopBridge } from './lib/bridge.js';
import { keepAwake, restoreKeepAwake } from './lib/power.js';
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

const handlers = {
  [MSG.HEALTH]: ({ port }) => agent.health(port),
  [MSG.PAIR]: ({ code, port }) => agent.pair({ code, port }),
  [MSG.UNPAIR]: () => agent.unpair().then(() => ({ unpaired: true })),
  [MSG.STATUS]: () => agent.status(),
  [MSG.WHOAMI]: () => agent.whoami(),
  [MSG.PROVIDERS]: () => agent.providers(),
  [MSG.SUBS]: () => agent.subs(),
  [MSG.SUB_LOGIN]: ({ id }) => agent.subLogin(id),
  [MSG.SUB_LOGOUT]: ({ id }) => agent.subLogout(id),
  [MSG.SUB_MODELS]: ({ id }) => agent.subModels(id),
  [MSG.SUB_QUOTA]: ({ id }) => agent.subQuota(id),
  [MSG.SUB_SET_MODELS]: ({ id, models }) => agent.subSetModels(id, models),
  [MSG.SUB_SET_EFFORT]: ({ id, effort }) => agent.subSetEffort(id, effort),
  [MSG.SUB_SET_EXPANDED]: ({ id, expanded }) => agent.subSetExpanded(id, expanded),
  [MSG.TEST_PROVIDER]: ({ name }) => agent.testProvider(name),
  [MSG.DOWNLOAD_MODEL]: ({ name }) => agent.downloadProviderModel(name),
  [MSG.LOAD_MODEL]: ({ name }) => agent.loadProviderModel(name),
  [MSG.UNLOAD_MODEL]: ({ name }) => agent.unloadProviderModel(name),
  [MSG.SET_DEVICE]: ({ name, device }) => agent.setProviderDevice({ name, device }),
  [MSG.DELETE_MODEL]: ({ name }) => agent.deleteProviderModel(name),
  [MSG.SET_PROVIDER_MODEL]: ({ name, model }) => agent.setProviderModel({ name, model }),
  [MSG.CHAT_PREVIEW]: ({ provider, model, system, sessionId }) => agent.previewChat({ provider, model, system, sessionId }),
  [MSG.CHAT_COUNT]: ({ provider, text }) => agent.countChat({ provider, text }),
  [MSG.CHAT_COMPACT]: ({ provider, model, messages, summary, id }) => agent.compactChat({ provider, model, messages, summary, id }),
  [MSG.CHAT_COMPACT_STOP]: ({ id }) => agent.stopCompact({ id }),
  [MSG.CHAT_DESCRIBE_RUN]: (body) => agent.describeRun(body),
  [MSG.EXEC_STATUS]: ({ jobId }) => agent.jobStatus(jobId),
  [MSG.TURNS]: () => agent.turnList(),
  [MSG.TURN_STATUS]: ({ turnId }) => agent.turnStatus(turnId),
  [MSG.TURN_STOP]: ({ turnId }) => agent.turnStop(turnId),
  [MSG.FILE_STAT]: ({ path }) => agent.statFile({ path }),
  [MSG.FILE_PICK]: () => whileWaiting(() => agent.pickFiles()),
  [MSG.BROWSER_SHOT]: ({ id, mode }) => agent.shotPage({ id, mode }),
  [MSG.DESKTOP_SHOT]: ({ mode, monitor }) => agent.shotDesktop({ mode, monitor }),
  [MSG.DESKTOP_MONITORS]: () => agent.desktopMonitors(),
  [MSG.SESSIONS]: () => agent.listSessions(),
  [MSG.SESSION_NEW]: ({ title } = {}) => agent.createSession(title),
  [MSG.SESSION_GET]: ({ id }) => agent.getSession(id),
  [MSG.SESSION_PATCH]: ({ id, ...fields }) => agent.patchSession(id, fields),
  [MSG.SESSION_DELETE]: ({ id }) => agent.deleteSession(id),
  [MSG.SAVE_MEMORY]: ({ long }) => agent.saveLongMemory(long),
  [MSG.SKILLS]: () => agent.listSkills(),
  [MSG.BROWSER_TABS]: ({ port } = {}) => agent.browserTabs({ port }),
  [MSG.BROWSER_PAGE]: ({ id, port, text } = {}) => agent.browserPage({ id, port, text }),
  [MSG.BROWSER_PICK]: ({ id, port, hint } = {}) => agent.browserPick({ id, port, hint }),
  [MSG.BROWSER_PICK_CANCEL]: () => agent.browserPickCancel(),
  [MSG.BROWSER_RESELECT]: ({ id, picked, port } = {}) => agent.browserReselect({ id, picked, port }),
  [MSG.SHELL_POLICY]: () => agent.shellPolicy(),
  [MSG.SET_SHELL_MODE]: ({ origin, mode }) => agent.setShellMode({ origin, mode }),
  [MSG.TEST_KEY]: ({ name, key }) => agent.testProviderKey({ name, key }),
  [MSG.SAVE_KEY]: ({ name, key }) => agent.saveProviderKey({ name, key }),
  [MSG.CLEAR_KEY]: ({ name }) => agent.clearProviderKey(name),
  [MSG.SET_PROVIDER_OPTIONS]: ({ name, ...options }) => agent.setProviderOptions({ name, options }),
  [MSG.SET_PROVIDER_MODELS]: ({ name, models }) => agent.setProviderModels({ name, models }),
  [MSG.PANEL_STATE]: () => agent.panelState(),
  [MSG.SET_MODELS_TAB]: ({ tab }) => agent.setModelsTab(tab),
  [MSG.EXEC_DECISION]: ({ jobId, approved }) => agent.execDecision({ jobId, approved }),
  [MSG.EXEC_KILL]: ({ jobId }) => agent.execKill({ jobId }),
  [MSG.RESTART_BRIDGE]: async () => {
    // The instance name is sent when the stream opens, so a rename only takes
    // effect on a fresh connection. startBridge() no-ops while one is already
    // running, which is why this has to stop first.
    stopBridge();
    await new Promise((r) => setTimeout(r, 250));
    startBridge();
    return { restarted: true };
  },
  [MSG.RELAY]: ({ path = '', method = 'GET', body }) => agent.relay({ path, method, body }),
  [MSG.FLOW]: ({ path = '', method = 'GET', body }) => agent.flow({ path, method, body }),
  [MSG.OPEN_SIDE_PANEL]: async () => {
    const tab = await activeTab();
    if (tab?.windowId) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      return { opened: true };
    }
    return { opened: false, error: 'no_window' };
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) {
    // Name the type. "unknown_message_type" alone leaves the panel showing an
    // error with no way to tell a typo from a worker running an older build —
    // which is the usual cause, because a reloaded extension page picks up new
    // code while the service worker keeps the old one.
    console.warn('[aida] unknown message type', message?.type);
    sendResponse({ ok: false, error: 'unknown_message_type', detail: message?.type ?? null });
    return false;
  }

  handler(message.payload ?? {})
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({
      ok: false,
      error: err?.code ?? err?.message ?? 'failed',
      detail: err?.detail ?? err?.message ?? null,
    }));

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
        // Forwarded first, and every type including `ping`. The post is the
        // keepalive: a port message is an extension API call, which is what
        // resets this worker's ~30s idle timer. A turn that shells out has no
        // other traffic for as long as the command runs, and a pending fetch
        // does not count as activity — so before this, a long tool round could
        // end with the worker collected and both ends silently assuming the
        // other had finished.
        port.postMessage(event);

        if (event.type !== 'ping') continue;
        /*
         * A turn that is still going after 15 seconds keeps the machine up.
         *
         * Taken on the ping rather than at `start`, which makes the rule fall
         * out for free: pings only begin once a turn has run longer than the
         * agent's heartbeat, so an ordinary question never touches the power
         * state and an hour-long agentic run holds it the whole way.
         *
         * Refreshed, never released. The hold is one request shared with Flow
         * ([D57](../SUMMARIZE.md#d57)) and releasing here would drop a Flow run's
         * hold along with this turn's. Its 5-minute TTL is the designed way out:
         * stop refreshing and the keepalive alarm drops it.
         */
        keepAwake({ level: 'system' }).catch((err) => console.warn('[aida] keepAwake', err));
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

/**
 * Watching a command that outlived the panel that started it.
 *
 * The turn is long over — the connection dropped, or the conversation was
 * closed — but the agent kept running the command, and reopening that
 * conversation should show it finishing rather than a card frozen where the
 * panel stopped looking. `GET /exec/:id/stream` replays the job's buffer before
 * it forwards anything new, so attaching late still shows the whole run.
 *
 * Everything is forwarded, `ping` included, for the reason the chat port
 * forwards it: a port message is what resets this worker's idle timer, and a
 * job nobody is talking to produces no other traffic.
 */
/**
 * Following a turn that is already the agent's.
 *
 * Mirrors the job port below it, and differs from the chat port above in the
 * one way that matters: disconnecting this aborts only *this fetch*. The turn
 * carries on, because the turn was never this port's to end.
 *
 * `ping` is forwarded like everywhere else — a port message is an extension
 * API call, and that is what keeps this worker alive while a turn nobody is
 * typing into runs to its end.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_TURN) return;

  const controller = new AbortController();
  let active = false;
  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'detach') return controller.abort();
    if (msg?.type !== 'start' || active) return;
    active = true;

    try {
      for await (const event of agent.turnStream(msg.turnId, { signal: controller.signal })) {
        if (controller.signal.aborted) break;
        port.postMessage(event);
        if (event.type !== 'ping') continue;
        keepAwake({ level: 'system' }).catch((err) => console.warn('[aida] keepAwake', err));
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
      try {
        port.postMessage({ type: 'closed' });
      } catch {
        /* port already disconnected */
      }
    }
  });
});

/**
 * Page and Tabs, step by step. Short-lived: one request, a handful of lines,
 * one answer — and closing the port only stops the forwarding.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_BROWSER) return;

  const controller = new AbortController();
  let active = false;
  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async (msg) => {
    if (msg?.type !== 'start' || active) return;
    active = true;
    try {
      for await (const event of agent.browserStream(msg.kind, msg.body ?? {}, { signal: controller.signal })) {
        if (controller.signal.aborted) break;
        port.postMessage(event);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        port.postMessage({ type: 'error', error: err?.code ?? 'failed', detail: err?.message ?? String(err) });
      }
    } finally {
      try {
        port.postMessage({ type: 'closed' });
      } catch {
        /* port already disconnected */
      }
    }
  });
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_JOB) return;

  const controller = new AbortController();
  let active = false;
  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'abort') return controller.abort();
    if (msg?.type !== 'start' || active) return;
    active = true;

    try {
      for await (const event of agent.jobStream(msg.jobId, { signal: controller.signal })) {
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
      try {
        port.postMessage({ type: 'closed' });
      } catch {
        /* port already disconnected */
      }
    }
  });
});
