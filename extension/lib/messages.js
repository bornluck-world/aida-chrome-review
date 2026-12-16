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
  // Subscriptions signed into rather than configured. Listed for the Subs
  // tab; a built one can be connected, its models and quota read.
  SUBS: 'aida/subs',
  SUB_LOGIN: 'aida/subLogin',
  SUB_ADD_ACCOUNT: 'aida/subAddAccount',
  SUB_LOGOUT: 'aida/subLogout',
  SUB_MODELS: 'aida/subModels',
  SUB_QUOTA: 'aida/subQuota',
  SUB_REFETCH: 'aida/subRefetch',
  SUB_SWAP: 'aida/subSwap',
  SUB_UPDATE: 'aida/subUpdate',
  SUB_INSTALL: 'aida/subInstall',
  PROVIDERS_RESCAN: 'aida/providersRescan',
  SUB_RELOAD: 'aida/subReload',
  SUB_SET_MODELS: 'aida/subSetModels',
  SUB_SET_EFFORT: 'aida/subSetEffort',
  SUB_SET_ENABLED: 'aida/subSetEnabled',
  SUB_SET_EXPANDED: 'aida/subSetExpanded',
  TEST_PROVIDER: 'aida/testProvider',
  // Local model weights. Starts the transfer; progress is read back through
  // PROVIDERS, since the agent owns the download and outlives the panel.
  DOWNLOAD_MODEL: 'aida/downloadModel',
  // Bring a local model into memory or let it go, and choose GPU or CPU.
  // Loading returns immediately; the panel watches `state` through PROVIDERS.
  LOAD_MODEL: 'aida/loadModel',
  UNLOAD_MODEL: 'aida/unloadModel',
  SET_DEVICE: 'aida/setDevice',
  // Remove a local model's weights from disk. Refused while it is resident.
  DELETE_MODEL: 'aida/deleteModel',
  // Which model a hosted provider talks to, chosen from the shortlist it
  // publishes. Persisted by the agent; applied when it next starts.
  SET_PROVIDER_MODEL: 'aida/setProviderModel',
  // Everything a turn would send, before one is sent.
  CHAT_PREVIEW: 'aida/chatPreview',
  // How many tokens that would be, for the model it is going to. Answers
  // null wherever the provider has no tokenizer to ask, which is every
  // openai-compat one.
  CHAT_COUNT: 'aida/chatCount',
  // Summarise the conversation so the panel can drop the transcript.
  CHAT_COMPACT: 'aida/chatCompact',
  CHAT_COMPACT_STOP: 'aida/chatCompactStop',
  // Compact a stored conversation on the agent, from the Chat List (D353).
  SESSION_COMPACT: 'aida/sessionCompact',
  // Overview's Apply (D469): what waits for the next compaction, put into effect now.
  SESSION_APPLY: 'aida/sessionApply',
  // Overview's Discard (D471): the held ticks cancelled.
  SESSION_DISCARD: 'aida/sessionDiscard',
  // Say what one command established, so the panel can drop its output.
  CHAT_DESCRIBE_RUN: 'aida/chatDescribeRun',
  // Draft an instruction for a conversation from what it has done, for an
  // agent whose own is missing. Drafted only; the panel saves it.
  CHAT_DRAFT_INSTRUCTION: 'aida/chatDraftInstruction',
  // Is this job still going? Asked when a conversation is reopened and a run
  // in it never recorded an exit.
  EXEC_STATUS: 'aida/execStatus',
  // A turn the agent owns: what it is doing, and the one control over it.
  // Every turn the agent is running, so a panel that has just opened can find
  // the ones it left behind. The map of live turns is per page; this is not.
  TURNS: 'aida/turns',
  TURN_STATUS: 'aida/turnStatus',
  TURN_STOP: 'aida/turnStop',
  FILE_STAT: 'aida/fileStat',
  // The machine's file dialog, opened by the agent. A browser file input gives
  // a name and no directory, so the panel cannot do this itself.
  FILE_PICK: 'aida/filePick',
  // A file from the computer the web panel is open on, saved into the
  // agent's uploads folder so it has a path here.
  FILE_UPLOAD: 'aida/fileUpload',
  FILE_PREVIEW: 'aida/filePreview',
  BROWSER_SHOT: 'aida/browserShot',
  DESKTOP_SHOT: 'aida/desktopShot',
  DESKTOP_MONITORS: 'aida/desktopMonitors',
  // Conversations and what was chosen for each. Held by the agent, not here:
  // the working directory, the memory and the identity all have to outlive a
  // side panel that Chrome may close at any moment.
  SESSIONS: 'aida/sessions',
  SESSION_NEW: 'aida/sessionNew',
  SESSION_GET: 'aida/sessionGet',
  // One picture of a conversation, by its link (D483).
  SESSION_PICTURE: 'aida/sessionPicture',
  SESSION_MOVED: 'aida/sessionMoved',
  NET_PROXY: 'aida/netProxy',
  NET_PROXY_OUT: 'aida/netProxyOut',
  NET_PROXY_IN: 'aida/netProxyIn',
  NET_PROXY_CHECK: 'aida/netProxyCheck',
  NET_PROXY_RECENT: 'aida/netProxyRecent',
  NET_PROXY_FIREWALL: 'aida/netProxyFirewall',
  NET_PROXY_FIREWALL_DO: 'aida/netProxyFirewallDo',
  // Manage → MCP → As MCP Server (D613).
  MCP_SERVER: 'aida/mcpServer',
  MCP_SERVER_LOCAL: 'aida/mcpServerLocal',
  MCP_SERVER_TUNNEL: 'aida/mcpServerTunnel',
  MCP_SERVER_NAMED: 'aida/mcpServerNamed',
  MCP_SERVER_NAMED_REMOVE: 'aida/mcpServerNamedRemove',
  MCP_SERVER_SECRET: 'aida/mcpServerSecret',
  MCP_SERVER_START: 'aida/mcpServerStart',
  MCP_SERVER_STOP: 'aida/mcpServerStop',
  // Manage → Tunnel (D649): the web panel through Cloudflare.
  TUNNEL: 'aida/tunnel',
  TUNNEL_PORT: 'aida/tunnelPort',
  TUNNEL_NAMED: 'aida/tunnelNamed',
  TUNNEL_NAMED_REMOVE: 'aida/tunnelNamedRemove',
  TUNNEL_SECRET: 'aida/tunnelSecret',
  TUNNEL_START: 'aida/tunnelStart',
  TUNNEL_STOP: 'aida/tunnelStop',
  SESSION_RENEW: 'aida/sessionRenew',
  DEBUG_PORTS: 'aida/debugPorts',
  DEBUG_ADD: 'aida/debugPortAdd',
  DEBUG_REMOVE: 'aida/debugPortRemove',
  DEBUG_START: 'aida/debugAppStart',
  DEBUG_RESTART: 'aida/debugAppRestart',
  // A chat's Settings (D385): who draws for it, its speech model, and the choices.
  SESSION_MEDIA: 'aida/sessionMedia',
  BOARD_SUMMARY: 'aida/boardSummary',
  SESSION_PATCH: 'aida/sessionPatch',
  SESSION_RERUN: 'aida/sessionRerun',
  // A conversation's scheduled tasks: a prompt and a time each, sent by the
  // agent when the time comes, so a closed panel misses nothing.
  SCHEDULER_LIST: 'aida/schedulerList',
  SCHEDULER_ADD: 'aida/schedulerAdd',
  SCHEDULER_PATCH: 'aida/schedulerPatch',
  SCHEDULER_COPY: 'aida/schedulerCopy',
  SCHEDULER_SEND_NOW: 'aida/schedulerSendNow',
  SCHEDULER_REMOVE: 'aida/schedulerRemove',
  // A conversation's queue (D459): the agent tasks it queued, the answers and
  // the person's messages waiting for its next turn.
  QUEUE_GET: 'aida/queueGet',
  QUEUE_ADD: 'aida/queueAdd',
  QUEUE_REMOVE: 'aida/queueRemove',
  QUEUE_CANCEL: 'aida/queueCancel',
  QUEUE_RESUME: 'aida/queueResume',
  // Manage: every conversation and every task, in one read.
  MANAGE: 'aida/manage',
  UPLOADS: 'aida/uploads',
  UPLOAD_PREVIEW: 'aida/uploadPreview',
  UPLOAD_LINK: 'aida/uploadLink',
  UPLOAD_DELETE: 'aida/uploadDelete',
  // What `pack_files` and `generate_image` made (D390, D396): Manage → Files → Downloads.
  DOWNLOADS: 'aida/downloads',
  DOWNLOAD_PREVIEW: 'aida/downloadPreview',
  IMAGES: 'aida/images',
  // A picture sent to a model (D428), read by the path the agent recorded.
  IMAGE_PREVIEW: 'aida/imagePreview',
  // A one-use link to download it (D432).
  IMAGE_LINK: 'aida/imageLink',
  DOWNLOAD_LINK: 'aida/downloadLink',
  DOWNLOAD_DELETE: 'aida/downloadDelete',
  // A file `show_files` put in a chat (D392), read from where it is.
  SHOWN_PREVIEW: 'aida/shownPreview',
  SHOWN_LINK: 'aida/shownLink',
  // How far a conversation's transcript has got, polled by an idle panel so a
  // message sent from another device shows up (D216).
  SESSION_SYNC: 'aida/sessionSync',
  /**
   * Say which conversation this panel has open, so the agent can tell it when
   * another device changes that one — and only that one.
   */
  SESSION_WATCH: 'aida/sessionWatch',
  /**
   * Somebody is at the panel — a click, a key, the mouse moving, the tab
   * coming back to the front.
   *
   * It crosses because the two halves are in different places: the person is
   * in the page and the socket is in the worker, and neither can see the
   * other. A worker that has been collected, or a connection across a slept
   * laptop, is indistinguishable from a quiet one from the page's side, so
   * presence is forwarded as a fact rather than acted on where it is noticed.
   */
  LIVE_POKE: 'aida/livePoke',
  SESSION_DELETE: 'aida/sessionDelete',
  // Memory as lists (D399): long-term, shared by every session, and each
  // session's short-term; MEMORY_ALL is Manage → Memory.
  MEMORY_ALL: 'aida/memoryAll',
  MEMORY_LONG_ADD: 'aida/memoryLongAdd',
  MEMORY_LONG_PATCH: 'aida/memoryLongPatch',
  MEMORY_LONG_DELETE: 'aida/memoryLongDelete',
  SESSION_MEMORY: 'aida/sessionMemory',
  SESSION_MEMORY_ADD: 'aida/sessionMemoryAdd',
  SESSION_MEMORY_PATCH: 'aida/sessionMemoryPatch',
  SESSION_MEMORY_DELETE: 'aida/sessionMemoryDelete',
  SESSION_MEMORY_TO_LONG: 'aida/sessionMemoryToLong',
  // A list's lines after its first, in a new order (D400).
  MEMORY_LONG_ORDER: 'aida/memoryLongOrder',
  SESSION_MEMORY_ORDER: 'aida/sessionMemoryOrder',
  // Every skill on disk, so the panel can draw a box per skill. Which ones are
  // in play for a turn is a different question, and `/chat/preview` answers it.
  SKILLS: 'aida/skills',
  // One skill's text; and installing skills from GitHub, a folder or a zip, in
  // two steps — preview shows what was found, install copies exactly that.
  SKILL_GET: 'aida/skillGet',
  SKILL_PREVIEW: 'aida/skillPreview',
  SKILL_INSTALL: 'aida/skillInstall',
  SKILL_REMOVE: 'aida/skillRemove',
  // Both shelves read again from disk: the Skills tab's Refresh (D618).
  SKILLS_RELOAD: 'aida/skillsReload',
  // Tabs, read by the agent over the debug port rather than by the extension
  // through `chrome.scripting`, which can only reach a host the manifest
  // lists. Also the only way to see another browser's tabs.
  BROWSER_TABS: 'aida/browserTabs',
  BROWSER_PAGE: 'aida/browserPage',
  BROWSER_CLOSE_TAB: 'aida/browserCloseTab',
  BROWSER_PICK: 'aida/browserPick',
  BROWSER_PICK_CANCEL: 'aida/browserPickCancel',
  BROWSER_RESELECT: 'aida/browserReselect',
  // The shell ceiling, read and set from the Tools panel. It was already
  // settable — by editing config.json and restarting — which is a poor answer
  // to "why is this asking me to approve every command?".
  SHELL_POLICY: 'aida/shellPolicy',
  SET_SHELL_MODE: 'aida/setShellMode',
  // An API key, typed in the panel. Sent through the worker to the agent,
  // which writes it to .aida/keys/. Never stored by the extension.
  TEST_KEY: 'aida/testKey',
  SAVE_KEY: 'aida/saveKey',
  CLEAR_KEY: 'aida/clearKey',
  // An OpenAI-compatible endpoint added from Models → API (D251): a URL, a key
  // and a model. The key goes where SAVE_KEY's does; the URL to `.aida/`.
  ENDPOINT_TEST: 'aida/endpointTest',
  ENDPOINT_ADD: 'aida/endpointAdd',
  ENDPOINT_REMOVE: 'aida/endpointRemove',
  ENDPOINT_GET: 'aida/endpointGet',
  ENDPOINT_UPDATE: 'aida/endpointUpdate',
  // Reasoning effort and the thinking switch, both per model.
  SET_PROVIDER_OPTIONS: 'aida/setProviderOptions',
  // Which of a local or API provider's models appear in the Chat picker. The
  // subscription equivalent is SUB_SET_MODELS; they are separate because the
  // two tick lists live in separate files, beside the thing each describes.
  SET_PROVIDER_MODELS: 'aida/setProviderModels',
  // Which Models tab was last open, remembered by the agent so it is the same
  // one in the next window.
  // OpenAI Platform keys on Model → Keys (D379). The key goes to the agent,
  // which keeps it in `.aida/keys/<vendor>-<name>.json`; nothing answers with it again.
  KEYS: 'aida/keys',
  KEY_ADD: 'aida/keyAdd',
  KEY_UPDATE: 'aida/keyUpdate',
  KEY_REFETCH: 'aida/keyRefetch',
  KEY_SET_MODELS: 'aida/keySetModels',
  KEY_REMOVE: 'aida/keyRemove',
  PANEL_STATE: 'aida/panelState',
  SET_MODELS_TAB: 'aida/setModelsTab',
  EXEC_DECISION: 'aida/execDecision',
  EXEC_KILL: 'aida/execKill',
  // `pageContext`, `multiPageContext` and `allTabs` used to live here. They
  // read pages through `chrome.scripting`, which needs a host permission per
  // URL, so they worked on the eight sites the manifest lists and quietly
  // failed everywhere else. Replaced by BROWSER_PAGE and BROWSER_TABS above.
  // The bridge still uses `page.js` directly — Flow and the relay *want* the
  // extension's access, because it is what drives a chat site.
  OPEN_SIDE_PANEL: 'aida/openSidePanel',
  // The web panel's password (D210), set from the Options page. Status never
  // carries the password or its hash.
  WEB_PASSWORD_STATUS: 'aida/webPasswordStatus',
  WEB_PASSWORD_SET: 'aida/webPasswordSet',
  WEB_PASSWORD_CLEAR: 'aida/webPasswordClear',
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

/**
 * Watching a job that outlived the turn that started it.
 *
 * A port for the same reason the chat one is: the events arrive over time, and
 * forwarding each one is what keeps the service worker awake while a command
 * the panel is no longer driving runs to its end.
 */
export const PORT_JOB = 'aida/job';

/**
 * Watching a *turn* that is already running.
 *
 * `PORT_CHAT` starts one and follows it in the same breath, which is why
 * disconnecting it used to end the turn. This one only follows: the turn is
 * already the agent's, and the port opening or closing says nothing about
 * whether it should keep going. That separation is the whole point — a panel
 * that closes is a reader leaving, not a decision.
 */
export const PORT_TURN = 'aida/turn';

/**
 * Page and Tabs, reported step by step.
 *
 * A port rather than one message because the answer is many lines over a few
 * seconds — which tab is being asked, which one has not answered — and those
 * lines are the point: the wait they describe used to look like a hang.
 */
export const PORT_BROWSER = 'aida/browser';

/**
 * The connection itself, rather than anything on it.
 *
 * The other four ports each follow one thing and end when it does. This one
 * is open for as long as the panel is, and carries what the *connection* has
 * to say: that another device changed the conversation being looked at, and
 * the heartbeat that keeps the worker alive between turns.
 *
 * Only live on the WebSocket transport. On SSE the panel keeps asking for the
 * revision every few seconds, which is what it has always done.
 */
export const PORT_LIVE = 'aida/live';

/**
 * The panel being open, and nothing else: while this port is connected the
 * screen is kept on (`display`), and when it disconnects the hold falls back
 * to whatever a run holds. The panel posts `awake` on it every 30 seconds so
 * the hold outlives a worker that was killed under it, and reconnects when
 * the worker goes.
 */
export const PORT_AWAKE = 'aida/awake';

/** Every type this build of the extension knows how to send. */
const KNOWN_TYPES = new Set(Object.values(MSG));

/**
 * Send to the service worker and normalise the reply to {ok, data|error}.
 *
 * One error is translated rather than passed through. A worker that does not
 * recognise a type *this build defines* is not a bug in the caller — it is an
 * older service worker still running, because an extension page reloads its
 * own code while the worker keeps whatever it started with. The panel then
 * showed "Could not start: unknown_message_type" on a button that was
 * perfectly correct, with nothing pointing at the actual fix.
 */
export async function send(type, payload = {}) {
  try {
    const reply = await chrome.runtime.sendMessage({ type, payload });
    if (!reply) return { ok: false, error: 'no_reply_from_worker' };
    if (reply.error === 'unknown_message_type' && KNOWN_TYPES.has(type)) {
      return { ok: false, error: 'extension_stale', detail: type };
    }
    return reply;
  } catch (err) {
    return { ok: false, error: err?.message ?? 'send_failed' };
  }
}
