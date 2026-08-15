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
  // Local model weights. Starts the transfer; progress is read back through
  // PROVIDERS, since the agent owns the download and outlives the panel.
  DOWNLOAD_MODEL: 'aida/downloadModel',
  // Bring a local model into memory or let it go, and choose GPU or CPU.
  // Loading returns immediately; the panel watches `state` through PROVIDERS.
  LOAD_MODEL: 'aida/loadModel',
  UNLOAD_MODEL: 'aida/unloadModel',
  SET_DEVICE: 'aida/setDevice',
  // Which model a hosted provider talks to, chosen from the shortlist it
  // publishes. Persisted by the agent; applied when it next starts.
  SET_PROVIDER_MODEL: 'aida/setProviderModel',
  // Everything a turn would send, before one is sent.
  CHAT_PREVIEW: 'aida/chatPreview',
  // Reasoning effort and the thinking switch, both per model.
  SET_PROVIDER_OPTIONS: 'aida/setProviderOptions',
  EXEC_DECISION: 'aida/execDecision',
  EXEC_KILL: 'aida/execKill',
  PAGE_CONTEXT: 'aida/pageContext',
  MULTI_PAGE_CONTEXT: 'aida/multiPageContext',
  ALL_TABS: 'aida/allTabs',
  OPEN_SIDE_PANEL: 'aida/openSidePanel',
  // The bridge sends this browser's name when it connects, so renaming has to
  // drop the stream and reconnect — otherwise the agent keeps the old name
  // until something else happens to break the connection.
  RESTART_BRIDGE: 'aida/restartBridge',
  RELAY: 'aida/relay',
  FLOW: 'aida/flow',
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
