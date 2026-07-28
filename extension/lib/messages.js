/**
 * The message contract between UI surfaces (side panel, options) and the
 * service worker. The worker is the only thing that talks to the agent, so
 * every outbound call is one of these.
 */

export const MSG = {
  HEALTH: 'aida/health',
  PAIR: 'aida/pair',
  UNPAIR: 'aida/unpair',
  STATUS: 'aida/status',
  WHOAMI: 'aida/whoami',
  PROVIDERS: 'aida/providers',
  TEST_PROVIDER: 'aida/testProvider',
  EXEC_DECISION: 'aida/execDecision',
  EXEC_KILL: 'aida/execKill',
  PAGE_CONTEXT: 'aida/pageContext',
  MULTI_PAGE_CONTEXT: 'aida/multiPageContext',
  ALL_TABS: 'aida/allTabs',
  OPEN_SIDE_PANEL: 'aida/openSidePanel',
  TOGGLE_PANEL_BEHAVIOR: 'aida/togglePanelBehavior',
  // The bridge sends this browser's name when it connects, so renaming has to
  // drop the stream and reconnect — otherwise the agent keeps the old name
  // until something else happens to break the connection.
  RESTART_BRIDGE: 'aida/restartBridge',
  RELAY: 'aida/relay',
};

/**
 * Streaming uses a long-lived port rather than sendMessage — one request
 * yields many events, and disconnecting the port is what aborts the upstream
 * provider stream (the agent watches for the socket closing).
 */
export const PORT_CHAT = 'aida/chat';

/** Send to the service worker and normalise the reply to {ok, data|error}. */
export async function send(type, payload = {}) {
  try {
    const reply = await chrome.runtime.sendMessage({ type, payload });
    if (!reply) return { ok: false, error: 'no_reply_from_worker' };
    return reply;
  } catch (err) {
    return { ok: false, error: err?.message ?? 'send_failed' };
  }
}
