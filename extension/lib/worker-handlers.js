import { MSG, PORT_BROWSER, PORT_CHAT, PORT_JOB, PORT_LIVE, PORT_TURN } from './messages.js';
import * as agent from './agent-client.js';

/**
 * What the UI asks for, and how each ask becomes a call to the agent.
 *
 * Two hosts run this. The service worker, for the side panel inside the
 * extension; and the web panel's shim (`extension/web/shim.js`), for the same
 * panel served by the agent to a browser that has no extension at all (D210).
 * One table rather than two, so the served panel cannot drift from the real
 * one: a message added here reaches both, and a message missing here is
 * missing from both, which a test can see.
 *
 * Nothing here touches `chrome.*`. What does — opening the side panel,
 * restarting the bridge, holding the worker awake through a file dialog — is
 * the worker's, and it adds those as `extras`.
 */
export function createHandlers(extras = {}) {
  const table = {
    [MSG.HEALTH]: ({ port }) => agent.health(port),
    [MSG.PAIR]: ({ code, port }) => agent.pair({ code, port }),
    [MSG.UNPAIR]: () => agent.unpair().then(() => ({ unpaired: true })),
    [MSG.STATUS]: () => agent.status(),
    [MSG.WHOAMI]: () => agent.whoami(),
    [MSG.PROVIDERS]: () => agent.providers(),
    [MSG.SUBS]: () => agent.subs(),
    [MSG.SUB_LOGIN]: ({ id }) => agent.subLogin(id),
    [MSG.SUB_ADD_ACCOUNT]: ({ id }) => agent.subAddAccount(id),
    [MSG.SUB_LOGOUT]: ({ id }) => agent.subLogout(id),
    [MSG.SUB_MODELS]: ({ id, saved }) => agent.subModels(id, { saved: saved === true }),
    [MSG.SUB_QUOTA]: ({ id }) => agent.subQuota(id),
    [MSG.SUB_REFETCH]: ({ id }) => agent.subRefetch(id),
    [MSG.SUB_SWAP]: ({ id }) => agent.subSwap(id),
    [MSG.SUB_UPDATE]: ({ id }) => agent.subUpdate(id),
    [MSG.SUB_INSTALL]: ({ id }) => agent.subInstall(id),
    [MSG.PROVIDERS_RESCAN]: () => agent.rescanProviders(),
    [MSG.SUB_RELOAD]: ({ id }) => agent.subReload(id),
    [MSG.SUB_SET_MODELS]: ({ id, models }) => agent.subSetModels(id, models),
    [MSG.SUB_SET_EFFORT]: ({ id, effort }) => agent.subSetEffort(id, effort),
    [MSG.SUB_SET_ENABLED]: ({ id, enabled }) => agent.subSetEnabled(id, enabled),
    [MSG.SUB_SET_EXPANDED]: ({ id, expanded }) => agent.subSetExpanded(id, expanded),
    [MSG.TEST_PROVIDER]: ({ name }) => agent.testProvider(name),
    [MSG.DOWNLOAD_MODEL]: ({ name }) => agent.downloadProviderModel(name),
    [MSG.LOAD_MODEL]: ({ name }) => agent.loadProviderModel(name),
    [MSG.UNLOAD_MODEL]: ({ name }) => agent.unloadProviderModel(name),
    [MSG.SET_DEVICE]: ({ name, device }) => agent.setProviderDevice({ name, device }),
    [MSG.DELETE_MODEL]: ({ name }) => agent.deleteProviderModel(name),
    [MSG.SET_PROVIDER_MODEL]: ({ name, model }) => agent.setProviderModel({ name, model }),
    [MSG.CHAT_PREVIEW]: ({ provider, model, effort, system, sessionId }) => agent.previewChat({ provider, model, effort, system, sessionId }),
    [MSG.CHAT_COUNT]: ({ provider, text }) => agent.countChat({ provider, text }),
    [MSG.CHAT_COMPACT]: ({ provider, model, messages, summary, id, sessionId, keepParts }) => agent.compactChat({ provider, model, messages, summary, id, sessionId, keepParts }),
    [MSG.CHAT_COMPACT_STOP]: ({ id, sessionId }) => agent.stopCompact({ id, sessionId }),
    [MSG.SESSION_COMPACT]: ({ id, compactId, provider, model }) => agent.compactSession(id, compactId, { provider, model }),
    [MSG.SESSION_APPLY]: ({ id }) => agent.applySession(id),
    [MSG.SESSION_DISCARD]: ({ id }) => agent.discardSession(id),
    [MSG.CHAT_DESCRIBE_RUN]: (body) => agent.describeRun(body),
    [MSG.CHAT_DRAFT_INSTRUCTION]: (body) => agent.draftInstruction(body),
    [MSG.EXEC_STATUS]: ({ jobId }) => agent.jobStatus(jobId),
    [MSG.TURNS]: () => agent.turnList(),
    [MSG.TURN_STATUS]: ({ turnId }) => agent.turnStatus(turnId),
    [MSG.TURN_STOP]: ({ turnId }) => agent.turnStop(turnId),
    [MSG.FILE_STAT]: ({ path }) => agent.statFile({ path }),
    [MSG.FILE_PICK]: () => agent.pickFiles(),
    // A Blob from the web panel's page, or base64 from the extension's, whose
    // messages to the worker carry no binary (D328).
    [MSG.FILE_UPLOAD]: ({ name, blob, data, mediaType }) => agent.uploadFile({ name, blob: blob ?? agent.blobFromBase64(data, mediaType) }),
    [MSG.FILE_PREVIEW]: ({ path }) => agent.previewFile({ path }),
    [MSG.BROWSER_SHOT]: ({ id, mode }) => agent.shotPage({ id, mode }),
    [MSG.DESKTOP_SHOT]: ({ mode, monitor }) => agent.shotDesktop({ mode, monitor }),
    [MSG.DESKTOP_MONITORS]: () => agent.desktopMonitors(),
    [MSG.SESSIONS]: () => agent.listSessions(),
    [MSG.SESSION_NEW]: ({ title } = {}) => agent.createSession(title),
    [MSG.SESSION_GET]: ({ id }) => agent.getSession(id),
    [MSG.SESSION_PICTURE]: ({ id, ref }) => agent.sessionPicture(id, ref),
    [MSG.SESSION_MOVED]: ({ id, kid }) => agent.sessionMoved(id, kid),
    [MSG.NET_PROXY]: () => agent.netProxy(),
    [MSG.NET_PROXY_OUT]: (body) => agent.netProxyOut(body),
    [MSG.NET_PROXY_IN]: (body) => agent.netProxyIn(body),
    [MSG.NET_PROXY_CHECK]: (body) => agent.netProxyCheck(body),
    [MSG.NET_PROXY_RECENT]: () => agent.netProxyRecent(),
    [MSG.NET_PROXY_FIREWALL]: () => agent.netProxyFirewall(),
    [MSG.NET_PROXY_FIREWALL_DO]: ({ action }) => agent.netProxyFirewallDo(action),
    [MSG.MCP_SERVER]: () => agent.mcpServer(),
    [MSG.MCP_SERVER_LOCAL]: (body) => agent.mcpServerLocal(body),
    [MSG.MCP_SERVER_TUNNEL]: (body) => agent.mcpServerTunnel(body),
    [MSG.MCP_SERVER_NAMED]: (body) => agent.mcpServerNamed(body),
    [MSG.MCP_SERVER_NAMED_REMOVE]: () => agent.mcpServerNamedRemove(),
    [MSG.MCP_SERVER_SECRET]: () => agent.mcpServerSecret(),
    [MSG.MCP_SERVER_START]: ({ kind }) => agent.mcpServerStart(kind),
    [MSG.MCP_SERVER_STOP]: ({ kind }) => agent.mcpServerStop(kind),
    [MSG.TUNNEL]: () => agent.tunnel(),
    [MSG.TUNNEL_PORT]: ({ port }) => agent.tunnelPort(port),
    [MSG.TUNNEL_NAMED]: (body) => agent.tunnelNamed(body),
    [MSG.TUNNEL_NAMED_REMOVE]: () => agent.tunnelNamedRemove(),
    [MSG.TUNNEL_SECRET]: () => agent.tunnelSecret(),
    [MSG.TUNNEL_START]: ({ kind }) => agent.tunnelStart(kind),
    [MSG.TUNNEL_STOP]: ({ kind }) => agent.tunnelStop(kind),
    [MSG.SESSION_RENEW]: ({ id, provider }) => agent.renewSessionKey(id, provider),
    [MSG.DEBUG_PORTS]: () => agent.debugPorts(),
    [MSG.DEBUG_ADD]: ({ path, args }) => agent.addDebugPort({ path, args }),
    [MSG.DEBUG_REMOVE]: ({ port }) => agent.removeDebugPort(port),
    [MSG.DEBUG_START]: ({ port }) => agent.startDebugApp(port),
    [MSG.DEBUG_RESTART]: ({ port }) => agent.restartDebugApp(port),
    [MSG.SESSION_MEDIA]: ({ id }) => agent.sessionMedia(id),
    [MSG.BOARD_SUMMARY]: ({ id }) => agent.boardSummary(id),
    [MSG.SESSION_PATCH]: ({ id, ...fields }) => agent.patchSession(id, fields),
    [MSG.SESSION_RERUN]: ({ id, jobId }) => agent.rerunCommand(id, jobId),
    [MSG.SCHEDULER_LIST]: ({ sessionId }) => agent.listTasks(sessionId),
    [MSG.SCHEDULER_ADD]: ({ sessionId, kind, text, shell, showWindow, provider, model, effort, cacheTtl, when, at, cron, enabled, description }) => agent.addTask({ sessionId, kind, text, shell, showWindow, provider, model, effort, cacheTtl, when, at, cron, enabled, description }),
    [MSG.SCHEDULER_PATCH]: ({ id, ...fields }) => agent.patchTask(id, fields),
    [MSG.SCHEDULER_COPY]: ({ id }) => agent.copyTask(id),
    [MSG.SCHEDULER_SEND_NOW]: ({ id }) => agent.sendTaskNow(id),
    [MSG.SCHEDULER_REMOVE]: ({ id }) => agent.removeTask(id),
    [MSG.QUEUE_GET]: ({ id }) => agent.getQueue(id),
    [MSG.QUEUE_ADD]: ({ id, text, steer }) => agent.queuePrompt(id, text, steer === true),
    [MSG.QUEUE_REMOVE]: ({ id, itemId }) => agent.unqueuePrompt(id, itemId),
    [MSG.QUEUE_CANCEL]: ({ id, taskId }) => agent.cancelQueued(id, taskId),
    [MSG.QUEUE_RESUME]: ({ id }) => agent.resumeQueue(id),
    [MSG.MANAGE]: () => agent.manage(),
    [MSG.UPLOADS]: () => agent.listUploads(),
    [MSG.UPLOAD_PREVIEW]: ({ stored }) => agent.previewUpload(stored),
    [MSG.UPLOAD_LINK]: ({ stored }) => agent.uploadLink(stored),
    [MSG.UPLOAD_DELETE]: ({ stored }) => agent.deleteUpload(stored),
    [MSG.DOWNLOADS]: () => agent.listDownloads(),
    [MSG.DOWNLOAD_PREVIEW]: ({ stored }) => agent.previewDownload(stored),
    [MSG.IMAGES]: () => agent.listImages(),
    [MSG.IMAGE_PREVIEW]: ({ path }) => agent.previewImage(path),
    [MSG.IMAGE_LINK]: ({ path }) => agent.imageLink(path),
    [MSG.DOWNLOAD_LINK]: ({ stored }) => agent.downloadLink(stored),
    [MSG.DOWNLOAD_DELETE]: ({ stored }) => agent.deleteDownload(stored),
    [MSG.SHOWN_PREVIEW]: ({ id, path }) => agent.shownPreview(id, path),
    [MSG.SHOWN_LINK]: ({ id, path }) => agent.shownLink(id, path),
    [MSG.SESSION_SYNC]: ({ id }) => agent.sessionSync(id),
    [MSG.SESSION_WATCH]: ({ id }) => agent.watchSession(id ?? null),
    [MSG.LIVE_POKE]: () => agent.pokeLive(),
    [MSG.SESSION_DELETE]: ({ id }) => agent.deleteSession(id),
    [MSG.MEMORY_ALL]: () => agent.allMemory(),
    [MSG.MEMORY_LONG_ADD]: ({ text }) => agent.addLongMemory(text),
    [MSG.MEMORY_LONG_PATCH]: ({ fid, text }) => agent.patchLongMemory(fid, text),
    [MSG.MEMORY_LONG_DELETE]: ({ fid }) => agent.deleteLongMemory(fid),
    [MSG.SESSION_MEMORY]: ({ id }) => agent.sessionMemory(id),
    [MSG.SESSION_MEMORY_ADD]: ({ id, text }) => agent.addSessionMemory(id, text),
    [MSG.SESSION_MEMORY_PATCH]: ({ id, fid, text, on }) => agent.patchSessionMemory(id, fid, { text, on }),
    [MSG.SESSION_MEMORY_DELETE]: ({ id, fid }) => agent.deleteSessionMemory(id, fid),
    [MSG.SESSION_MEMORY_TO_LONG]: ({ id, fid }) => agent.sessionMemoryToLong(id, fid),
    [MSG.MEMORY_LONG_ORDER]: ({ ids }) => agent.orderLongMemory(ids),
    [MSG.SESSION_MEMORY_ORDER]: ({ id, ids }) => agent.orderSessionMemory(id, ids),
    [MSG.SKILLS]: () => agent.listSkills(),
    [MSG.SKILL_GET]: ({ id }) => agent.getSkill(id),
    [MSG.SKILL_PREVIEW]: ({ url, path, zip, name } = {}) => agent.previewSkills({ url, path, zip, name }),
    [MSG.SKILL_INSTALL]: ({ token, ids } = {}) => agent.installSkills({ token, ids }),
    [MSG.SKILL_REMOVE]: ({ id }) => agent.removeSkill(id),
    [MSG.SKILLS_RELOAD]: () => agent.reloadSkills(),
    [MSG.BROWSER_TABS]: ({ port } = {}) => agent.browserTabs({ port }),
    [MSG.BROWSER_PAGE]: ({ id, port, text } = {}) => agent.browserPage({ id, port, text }),
    [MSG.BROWSER_CLOSE_TAB]: ({ id, port } = {}) => agent.browserCloseTab({ id, port }),
    [MSG.BROWSER_PICK]: ({ id, port, hint } = {}) => agent.browserPick({ id, port, hint }),
    [MSG.BROWSER_PICK_CANCEL]: () => agent.browserPickCancel(),
    [MSG.BROWSER_RESELECT]: ({ id, picked, port } = {}) => agent.browserReselect({ id, picked, port }),
    [MSG.SHELL_POLICY]: () => agent.shellPolicy(),
    [MSG.SET_SHELL_MODE]: ({ origin, mode }) => agent.setShellMode({ origin, mode }),
    [MSG.TEST_KEY]: ({ name, key }) => agent.testProviderKey({ name, key }),
    [MSG.SAVE_KEY]: ({ name, key }) => agent.saveProviderKey({ name, key }),
    [MSG.CLEAR_KEY]: ({ name }) => agent.clearProviderKey(name),
    [MSG.ENDPOINT_TEST]: (fields = {}) => agent.testEndpoint(fields),
    [MSG.ENDPOINT_ADD]: (fields = {}) => agent.addEndpoint(fields),
    [MSG.ENDPOINT_REMOVE]: ({ name }) => agent.removeEndpoint(name),
    [MSG.ENDPOINT_GET]: ({ name }) => agent.getEndpoint(name),
    [MSG.ENDPOINT_UPDATE]: (fields = {}) => agent.updateEndpoint(fields),
    [MSG.SET_PROVIDER_OPTIONS]: ({ name, ...options }) => agent.setProviderOptions({ name, options }),
    [MSG.SET_PROVIDER_MODELS]: ({ name, models }) => agent.setProviderModels({ name, models }),
    [MSG.KEYS]: () => agent.apiKeys(),
    [MSG.KEY_ADD]: ({ label, key, vendor } = {}) => agent.addApiKey({ label, key, vendor }),
    [MSG.KEY_UPDATE]: ({ id, ...fields } = {}) => agent.updateApiKey(id, fields),
    [MSG.KEY_REFETCH]: ({ id } = {}) => agent.refetchApiKey(id),
    [MSG.KEY_SET_MODELS]: ({ id, models } = {}) => agent.setApiKeyModels(id, models),
    [MSG.KEY_REMOVE]: ({ id } = {}) => agent.removeApiKey(id),
    [MSG.PANEL_STATE]: () => agent.panelState(),
    [MSG.SET_MODELS_TAB]: ({ tab }) => agent.setModelsTab(tab),
    [MSG.EXEC_DECISION]: ({ jobId, approved }) => agent.execDecision({ jobId, approved }),
    [MSG.EXEC_KILL]: ({ jobId }) => agent.execKill({ jobId }),
    [MSG.RELAY]: ({ path = '', method = 'GET', body }) => agent.relay({ path, method, body }),
    [MSG.FLOW]: ({ path = '', method = 'GET', body }) => agent.flow({ path, method, body }),
    // The web panel's password. Set from the Options page, which is paired;
    // the agent refuses these to anything but the bearer token.
    [MSG.WEB_PASSWORD_STATUS]: () => agent.webPasswordStatus(),
    [MSG.WEB_PASSWORD_SET]: ({ password }) => agent.setWebPassword(password),
    [MSG.WEB_PASSWORD_CLEAR]: () => agent.clearWebPassword(),
  };
  return { ...table, ...extras };
}

/**
 * Answer one message with the reply shape `send()` expects.
 *
 * Never throws: the caller is either a `sendResponse` callback or a promise the
 * panel awaits, and both want a `{ ok }` object, not a rejection.
 */
export async function dispatch(handlers, message) {
  const handler = handlers[message?.type];
  if (!handler) {
    // Name the type. "unknown_message_type" alone leaves the panel showing an
    // error with no way to tell a typo from a worker running an older build —
    // which is the usual cause, because a reloaded extension page picks up new
    // code while the service worker keeps the old one.
    console.warn('[aida] unknown message type', message?.type);
    return { ok: false, error: 'unknown_message_type', detail: message?.type ?? null };
  }
  try {
    return { ok: true, data: await handler(message.payload ?? {}) };
  } catch (err) {
    return {
      ok: false,
      error: err?.code ?? err?.message ?? 'failed',
      detail: err?.detail ?? err?.message ?? null,
    };
  }
}

/**
 * The four streaming ports, and the one thing each differs in.
 *
 * - **chat**: the port disconnecting — panel closed, user hit stop — aborts the
 *   fetch, which closes the socket, which the agent uses to abort the provider
 *   stream. That chain is the reason this isn't sendMessage.
 * - **turn**: following a turn that is already the agent's. Disconnecting
 *   aborts only *this fetch*; the turn carries on, because the turn was never
 *   this port's to end.
 * - **browser**: Page and Tabs, step by step. Short-lived: one request, a
 *   handful of lines, one answer — and closing the port only stops the
 *   forwarding.
 * - **job**: watching a command that outlived the panel that started it.
 *   `GET /exec/:id/stream` replays the job's buffer before it forwards
 *   anything new, so attaching late still shows the whole run.
 * - **live**: the connection rather than anything on it — another device
 *   changing the conversation being looked at, and the heartbeat between
 *   turns. Open for as long as the panel is, and empty on SSE, where the
 *   panel asks for the revision on its own clock instead.
 */
const PORTS = {
  [PORT_CHAT]: {
    stop: 'abort',
    stream: (msg, signal) => agent.chat({ ...msg.payload, signal }),
  },
  [PORT_TURN]: {
    stop: 'detach',
    stream: (msg, signal) => agent.turnStream(msg.turnId, { signal }),
  },
  [PORT_BROWSER]: {
    stop: null,
    stream: (msg, signal) => agent.browserStream(msg.kind, msg.body ?? {}, { signal }),
    // The browser port has always reported failures as `error`/`detail`, and
    // the panel reads them that way.
    failure: (err) => ({ type: 'error', error: err?.code ?? 'failed', detail: err?.message ?? String(err) }),
  },
  [PORT_JOB]: {
    stop: 'abort',
    stream: (msg, signal) => agent.jobStream(msg.jobId, { signal }),
  },
  [PORT_LIVE]: {
    stop: 'abort',
    stream: (msg, signal) => agent.liveEvents({ signal }),
  },
};

const failed = (err) => ({ type: 'error', code: err?.code ?? 'failed', message: err?.message ?? String(err) });

/**
 * Drive one port to its end. Returns false for a port name that is not ours,
 * so a host can let another listener have it.
 *
 * Everything is forwarded, `ping` included: in the worker a port message is an
 * extension API call, which is what resets its ~30 s idle timer, and a turn
 * that shells out has no other traffic for as long as the command runs. A
 * ping no longer takes a power hold as well; the agent holds the machine for
 * its turns itself (D601).
 */
export function servePort(port) {
  const spec = PORTS[port.name];
  if (!spec) return false;

  const controller = new AbortController();
  let active = false;
  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async (msg) => {
    if (spec.stop && msg?.type === spec.stop) return controller.abort();
    if (msg?.type !== 'start' || active) return;
    active = true;

    try {
      for await (const event of spec.stream(msg, controller.signal)) {
        if (controller.signal.aborted) break;
        port.postMessage(event);
      }
    } catch (err) {
      if (!controller.signal.aborted) port.postMessage((spec.failure ?? failed)(err));
    } finally {
      // The panel may already be gone; posting into a dead port throws.
      try {
        port.postMessage({ type: 'closed' });
      } catch {
        /* port already disconnected */
      }
    }
  });
  return true;
}
