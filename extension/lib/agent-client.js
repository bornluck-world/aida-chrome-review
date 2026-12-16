import { getSettings, setSettings, clearToken, agentBase } from './storage.js';
import {
  live,
  dropLive,
  currentLive,
  setWatch,
  holdLive,
  waitForLive,
  pokeLive as pokeConnection,
  liveState,
} from './live.js';

/**
 * HTTP client for the local agent. Lives in the service worker only.
 *
 * MV3 workers are killed when idle, so nothing is cached in module scope —
 * every call re-reads settings. Treat each invocation as a cold start.
 */

class AgentError extends Error {
  constructor(code, status, detail = null) {
    super(detail || code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

/**
 * The web panel (D210): this same client, running in a page the agent served
 * rather than in the worker. `extension/web/shim.js` sets this before anything
 * else loads. Null everywhere else.
 */
function webPanel() {
  return globalThis.__AIDA_WEB__ ?? null;
}

/**
 * Where the agent is, and how to prove who is asking.
 *
 * In the extension that is 127.0.0.1 and the bearer token. In the web panel it
 * is **the page's own origin** — whatever address it was opened at, a
 * Tailscale IP included — and the session cookie, which the browser attaches
 * and no script can read, plus the CSRF token the page was served with. The
 * web panel never holds the bearer token at all.
 *
 * `required` throws `not_paired` when there is no credential to send, for the
 * streams that have always refused to start without one.
 */
function connection(settings, { port, token, required = false } = {}) {
  const web = webPanel();
  if (web) {
    return { base: '', headers: { 'x-aida-csrf': web.csrf }, credentials: 'same-origin' };
  }
  const auth = token ?? settings.token;
  if (required && !auth) throw new AgentError('not_paired', 0);
  const headers = {};
  if (auth) headers.authorization = `Bearer ${auth}`;
  return { base: agentBase({ port: port ?? settings.port }), headers, credentials: undefined };
}

/**
 * The connection this client would use for chat, or null for "use SSE".
 *
 * One decision, asked by everything that streams or steers a turn, so the two
 * transports cannot end up half-applied — a turn on the socket whose Stop goes
 * by POST would work, and would be a second way for them to drift.
 *
 * Null is always a usable answer. The socket is opt-in, an upgrade can fail
 * for reasons a browser will not describe, and a transport preference must
 * never be the reason chat stops working — so every caller falls back to the
 * wire that has always been there.
 */
async function liveOrNull(settings) {
  if (settings.chatTransport !== 'ws') return null;
  const web = webPanel();
  return live({
    base: web ? '' : agentBase({ port: settings.port }),
    token: settings.token,
    csrf: web?.csrf ?? null,
  });
}

/** Drop the socket — a signed-out panel, a re-pair, a changed port. */
export function closeLive() {
  dropLive();
}

/**
 * In the web panel, a 401 means the session is over: the password was changed
 * or removed from the extension, or twelve hours passed. The page would
 * otherwise go on showing a panel whose every button fails, since it only
 * re-checks its status while it is *not* ready. The shim sends it to sign-in.
 *
 * A 403 `csrf_failed` is the same page gone stale another way: the session
 * cookie is good, but it belongs to a later sign-in — in another tab, or
 * another window of this browser, which share the cookie — and this page still
 * holds the CSRF token it was first served with. Every change it makes is then
 * refused, and stays refused. The same reload heals it: the agent serves the
 * panel again with the current session's token, or the sign-in page if there
 * is no session left.
 */
function endedSession(res, data) {
  if (res.status === 401 || (res.status === 403 && data?.error === 'csrf_failed')) webPanel()?.signedOut?.();
}

async function request(path, { method = 'GET', body, raw, token, port } = {}) {
  const settings = await getSettings();
  const { base, headers, credentials } = connection(settings, { port, token });
  // Which connection is asking. The agent reads it on a transcript save, so
  // that the device that wrote a change is not told about its own change —
  // it has it already, and being told would make it re-open what it saved.
  const clientId = currentLive()?.clientId;
  if (clientId) headers['x-aida-client'] = clientId;
  if (body !== undefined) headers['content-type'] = 'application/json';
  // A file sent as itself: a Blob streams from disk, where JSON would need the
  // whole of it as one string first.
  if (raw !== undefined) headers['content-type'] = 'application/octet-stream';

  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      credentials,
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    // Connection refused is the overwhelmingly common case: agent not running.
    throw new AgentError('agent_unreachable', 0);
  }

  const text = await res.text();
  const data = text ? safeParse(text) : null;

  if (!res.ok) {
    endedSession(res, data);
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status, data?.detail);
  }
  return data;
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function health(port) {
  return request('/health', { port });
}

/**
 * Relay control surface, proxied for the side panel.
 *
 * The panel can't call the agent itself — the worker holds the token — so it
 * goes through here. Deliberately a thin pass-through of `/relay*` rather than
 * a method per route: the relay's surface is still moving, and a wrapper per
 * endpoint would be three edits per change instead of one.
 */
export async function relay({ path = '', method = 'GET', body }) {
  if (!/^[a-zA-Z0-9/_-]*$/.test(path)) {
    throw new AgentError('invalid_relay_path', 400);
  }
  return request(`/relay${path}`, { method, body });
}

export async function flow({ path = '', method = 'GET', body }) {
  if (!/^[a-zA-Z0-9/_-]*$/.test(path)) {
    throw new AgentError('invalid_flow_path', 400);
  }
  return request(`/flow${path}`, { method, body });
}

/** Exchange the printed code for the bearer token, then persist it. */
export async function pair({ code, port }) {
  const data = await request('/pair', { method: 'POST', body: { code }, port });
  await setSettings({ token: data.token, port });
  return data;
}

/**
 * Take the token back without a code, when this origin is already pinned.
 *
 * The agent's paired-origin list is per *extension*, but the token is stored
 * per *Chrome profile* — so a second browser running the same unpacked
 * extension is already trusted and merely has no copy. That is the whole reason
 * pairing used to be a per-profile chore ([D49](../../SUMMARIZE.md#d49)).
 *
 * Resolves false rather than throwing on every expected failure: no agent yet,
 * or an origin the agent has never seen and which therefore does need the code
 * typed once. This runs from the bridge's reconnect loop, so a throw here would
 * be indistinguishable from the connection failures it already handles.
 */
export async function pairIfKnown() {
  try {
    const data = await request('/pair', { method: 'POST', body: {} });
    if (!data?.token || !data.known) return false;
    await setSettings({ token: data.token });
    return true;
  } catch {
    return false;
  }
}

export async function unpair() {
  await clearToken();
}

export async function whoami() {
  return request('/whoami');
}

/** Whether the web panel has a password. Never the password, never a hash. */
export async function webPasswordStatus() {
  return request('/web/password');
}

export async function setWebPassword(password) {
  return request('/web/password', { method: 'POST', body: { password } });
}

export async function clearWebPassword() {
  return request('/web/password', { method: 'DELETE' });
}

export async function providers() {
  return request('/providers');
}

/* ---------- Subscriptions ---------- */

/** Every subscription, whether built, and — for built ones — connected as whom. */
export async function subs() {
  return request('/subs');
}

/** Begin sign-in: returns the consent URL for the panel to open. */
export async function subLogin(id) {
  return request(`/subs/${encodeURIComponent(id)}/login`, { method: 'POST' });
}

/**
 * Add an account to a subscription (D344): the agent picks the next `#mN` and
 * hands back its consent URL, as Connect does.
 */
export async function subAddAccount(id) {
  return request(`/subs/${encodeURIComponent(id)}/accounts`, { method: 'POST' });
}

/** Sign out: drop the stored refresh token. */
export async function subLogout(id) {
  return request(`/subs/${encodeURIComponent(id)}/logout`, { method: 'POST' });
}

/**
 * The models a connected subscription exposes. `saved` reads them from the
 * subscription's file as it stands, without asking the backend — what a Refresh
 * shows.
 */
export async function subModels(id, { saved = false } = {}) {
  return request(`/subs/${encodeURIComponent(id)}/models${saved ? '?source=saved' : ''}`);
}

/** Copy a subscription's tokens from its CLI's credential file into the agent's own. */
export async function subRefetch(id) {
  return request(`/subs/${encodeURIComponent(id)}/refetch`, { method: 'POST' });
}

/** Update a subscription's own program on this PC: `agy update` (D519). */
export async function subUpdate(id) {
  return request(`/subs/${encodeURIComponent(id)}/update`, { method: 'POST' });
}

/** Open the program's installer in a window on this PC, in normal mode (D552). */
export async function subInstall(id) {
  return request(`/subs/${encodeURIComponent(id)}/install`, { method: 'POST' });
}

/** Exchange an account past the first with `#m1`, records and all (D491). */
export async function subSwap(id) {
  return request(`/subs/${encodeURIComponent(id)}/swap`, { method: 'POST' });
}

/** Have the agent look in `.aida/subs/` again for accounts copied in or deleted (D495). */
export async function rescanProviders() {
  return request('/providers/rescan', { method: 'POST' });
}

/** Drop the agent's in-memory token, so the next request reads the saved file again. */
export async function subReload(id) {
  return request(`/subs/${encodeURIComponent(id)}/reload`, { method: 'POST' });
}

/** Remaining quota: the rolling windows and the per-model fractions. */
export async function subQuota(id) {
  return request(`/subs/${encodeURIComponent(id)}/quota`);
}

/** Choose which of a subscription's models appear in the Chat dropdown. */
export async function subSetModels(id, models) {
  return request(`/subs/${encodeURIComponent(id)}/models`, { method: 'PUT', body: { models } });
}

/** Set reasoning effort level for a subscription (e.g. codex, claude). */
export async function subSetEffort(id, effort) {
  return request(`/subs/${encodeURIComponent(id)}/effort`, { method: 'PUT', body: { effort } });
}

/**
 * Remember whether a subscription's card is folded open.
 *
 * In the agent rather than `chrome.storage` because it is state about this
 * agent's subscriptions, and the panel is opened against it from more than one
 * window.
 */
/** Offer an account in the model pickers or not (D496). */
export async function subSetEnabled(id, enabled) {
  return request(`/subs/${encodeURIComponent(id)}/enabled`, { method: 'PUT', body: { enabled } });
}

export async function subSetExpanded(id, expanded) {
  return request(`/subs/${encodeURIComponent(id)}/expanded`, { method: 'PUT', body: { expanded } });
}

/**
 * Start fetching a local provider's weights.
 *
 * Returns as soon as the transfer starts. Progress is read by polling
 * `providers()`, because the agent owns the download rather than the request —
 * closing the side panel must not cancel 182MB of transfer.
 */
export async function downloadProviderModel(name) {
  return request(`/providers/${encodeURIComponent(name)}/download`, { method: 'POST' });
}

/** Bring a local model into memory. Returns once loading has started. */
export async function loadProviderModel(name) {
  return request(`/providers/${encodeURIComponent(name)}/load`, { method: 'POST' });
}

/** Let a local model go, and get its memory back. */
export async function unloadProviderModel(name) {
  return request(`/providers/${encodeURIComponent(name)}/unload`, { method: 'POST' });
}

/** Remove a local model's weights from disk. */
export async function deleteProviderModel(name) {
  return request(`/providers/${encodeURIComponent(name)}/weights`, { method: 'DELETE' });
}

/** Load a local model on the GPU or the CPU, and remember the choice. */
export async function setProviderDevice({ name, device }) {
  return request(`/providers/${encodeURIComponent(name)}/device`, {
    method: 'POST',
    body: { device },
  });
}

/** Pick which model a hosted provider uses, from the shortlist it offers. */
export async function setProviderModel({ name, model }) {
  return request(`/providers/${encodeURIComponent(name)}/model`, {
    method: 'POST',
    body: { model },
  });
}

/**
 * Tick which of a local or API provider's models appear in the Chat picker.
 *
 * The subscription equivalent is `subSetModels`. Kept apart because the two
 * tick lists are stored apart — a subscription's beside its credential, a
 * provider's in `.aida/models.json` — and one route that served both would have
 * to guess which file a name meant.
 */
export async function setProviderModels({ name, models }) {
  return request(`/providers/${encodeURIComponent(name)}/models`, {
    method: 'PUT',
    body: { models },
  });
}

/**
 * What the panel was left looking like, for the parts that are not about one
 * subscription — currently which Models tab was open.
 *
 * In the agent rather than `chrome.storage` for the reason the subscription
 * folds are: one agent is looked at through several windows and more than one
 * browser profile.
 */
export async function panelState() {
  return request('/panel');
}

/** Remember which Models tab is open, so the next window opens on it. */
/** OpenAI Platform keys (D379), each with its models and ticks. Never the key itself. */
export async function apiKeys() {
  return request('/keys');
}

export async function addApiKey({ label, key, vendor }) {
  return request('/keys', { method: 'POST', body: { label, key, ...(vendor ? { vendor } : {}) } });
}

/** Rename a key, replace its secret, switch its Fast or its Enabled (D589), or choose its picture model. Only the fields given. */
export async function updateApiKey(id, { label, key, fast, imageModel, projectLogs, enabled } = {}) {
  const body = {};
  if (enabled !== undefined) body.enabled = enabled;
  if (projectLogs !== undefined) body.projectLogs = projectLogs;
  if (label !== undefined) body.label = label;
  if (key !== undefined) body.key = key;
  if (fast !== undefined) body.fast = fast;
  if (imageModel !== undefined) body.imageModel = imageModel;
  return request(`/keys/${encodeURIComponent(id)}`, { method: 'PUT', body });
}

export async function refetchApiKey(id) {
  return request(`/keys/${encodeURIComponent(id)}/refetch`, { method: 'POST' });
}

export async function setApiKeyModels(id, models) {
  return request(`/keys/${encodeURIComponent(id)}/models`, { method: 'PUT', body: { models } });
}

export async function removeApiKey(id) {
  return request(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function setModelsTab(tab) {
  return request('/panel/models-tab', { method: 'PUT', body: { tab } });
}

/** Reasoning effort and the thinking switch, validated against the model. */
export async function setProviderOptions({ name, options }) {
  return request(`/providers/${encodeURIComponent(name)}/options`, {
    method: 'POST',
    body: options,
  });
}

/**
 * A provider's API key.
 *
 * The value passes through here and is never kept: no `setSettings`, no
 * `chrome.storage`. The agent writes it to `.aida/keys/<name>`, and nothing
 * ever reads it back out — `GET /providers` reports presence and origin only.
 */
export async function testProviderKey({ name, key }) {
  return request(`/providers/${encodeURIComponent(name)}/key/test`, { method: 'POST', body: { key } });
}

export async function saveProviderKey({ name, key }) {
  return request(`/providers/${encodeURIComponent(name)}/key`, { method: 'PUT', body: { key } });
}

/**
 * An OpenAI-compatible endpoint, from the Models → API form (D251). Only the
 * fields the agent reads are sent: whatever else the page holds stays there.
 */
const endpointFields = ({ name, label, baseUrl, key, model, maxTokens, contextTokens, tools, headers } = {}) => (
  { name, label, baseUrl, key, model, maxTokens, contextTokens, tools, headers }
);

export async function testEndpoint(fields) {
  return request('/endpoints/test', { method: 'POST', body: endpointFields(fields) });
}

export async function addEndpoint(fields) {
  return request('/endpoints', { method: 'POST', body: endpointFields(fields) });
}

/** One added endpoint as stored, for the edit form (D253). Never its key. */
export async function getEndpoint(name) {
  return request(`/endpoints/${encodeURIComponent(name)}`);
}

/** Change an endpoint. The key is left out: it is changed from its own dialog. */
export async function updateEndpoint(fields) {
  const { key: _key, ...rest } = endpointFields(fields);
  return request(`/endpoints/${encodeURIComponent(fields.name)}`, { method: 'PUT', body: rest });
}

export async function removeEndpoint(name) {
  return request(`/endpoints/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export async function clearProviderKey(name) {
  return request(`/providers/${encodeURIComponent(name)}/key`, { method: 'DELETE' });
}

/**
 * Summarise a conversation so the panel can replace what it keeps.
 *
 * `summary` is what the previous compaction of this conversation produced. It
 * goes at the head of the transcript so the new summary *supersedes* it rather
 * than being appended beside it — a chain of paragraphs, each describing the
 * one before, is how a conversation forgets its own beginning.
 */
export async function compactChat({ provider, model, messages, summary, id, sessionId, keepParts }) {
  // `sessionId` named like the others, for the reason `chat()` gives: it is
  // what the agent locks while the compaction runs, and a field dropped in
  // transit is a lock nobody takes with nothing to say it was not (D236).
  // `keepParts`: stopped or failed partway, answered with the parts done (D468).
  return request('/chat/compact', { method: 'POST', body: { provider, model, messages, summary, id, sessionId, ...(keepParts === true ? { keepParts: true } : {}) } });
}

/**
 * End a compaction that is still running.
 *
 * There is no deadline behind this any more, which is what makes it necessary
 * rather than convenient: a summary is one POST with no stream to disconnect,
 * so without a stop a model that never finishes never finishes. `id` is the one
 * the caller gave when it started, so a stop ends the compaction that button
 * started rather than whichever is running.
 */
export async function stopCompact({ id, sessionId }) {
  // Either name. `sessionId` is what a device that did not start the
  // compaction has, and it is named explicitly for the reason `chat()` gives:
  // a field dropped here is a Stop button that answers nothing (D237).
  return request('/chat/compact/stop', { method: 'POST', body: { id, sessionId } });
}

/**
 * What one command established, in a line, so its output can be dropped.
 *
 * The small end of compaction: a turn's evidence is the largest thing in a
 * conversation and the least interesting to re-read, and this is what stands
 * in its place once somebody collapses it.
 */
export async function describeRun({ provider, model, runs }) {
  // `runs` whole, not one run's fields spread out. An agentic turn can carry
  // hundreds of commands and they are described together — one call, one set of
  // notes — so a signature that named a single command's fields silently sent
  // nothing at all and the route answered "each run needs a non-empty command".
  return request('/chat/describe-run', { method: 'POST', body: { provider, model, runs } });
}

/**
 * A drafted instruction for a conversation, written from what it has done.
 *
 * Answers `{ instruction }` and saves nothing: the panel saves it like any
 * other edit, after asking when it would replace one somebody wrote.
 */
export async function draftInstruction({ sessionId, provider, model }) {
  return request('/chat/draft-instruction', { method: 'POST', body: { sessionId, provider, model } });
}

/** A job the agent may or may not still have: its state, and everything it printed. */
export async function jobStatus(jobId) {
  return request(`/exec/${encodeURIComponent(jobId)}`);
}

/**
 * Attach to a job that is still going, and watch it finish.
 *
 * For a command that outlived the panel: closed, reloaded, or switched to
 * another conversation while a build ran. The agent replays the job's buffer
 * before it forwards anything new, so what arrives here is the whole run and
 * not the tail of it — nothing is lost by attaching late.
 */
export async function* jobStream(jobId, { signal } = {}) {
  const settings = await getSettings();
  const { base, headers, credentials } = connection(settings, { required: true });
  let res;
  try {
    res = await fetch(`${base}/exec/${encodeURIComponent(jobId)}/stream`, {
      headers: { ...headers, accept: 'text/event-stream' },
      credentials,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    throw new AgentError('agent_unreachable', 0);
  }

  // 404 is the ordinary answer for a job the agent swept — thirty minutes after
  // it finished, or whenever it last restarted — and the caller says so on the
  // card rather than treating it as a failure.
  if (!res.ok) {
    const data = safeParse(await res.text());
    endedSession(res, data);
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status);
  }

  yield* sseEvents(res);
}

/**
 * Follow a turn the agent is already running.
 *
 * The first frame is a `snapshot` carrying everything said so far — the prose
 * as one string, a record per run, the round count — and only what happens
 * after arrives as events. That is what makes re-attaching cheap enough to do
 * on every session switch.
 *
 * 404 is ordinary: a turn swept thirty minutes after it finished, or lost to an
 * agent restart. The caller says so rather than treating it as a failure.
 */
export async function* turnStream(turnId, { signal } = {}) {
  const settings = await getSettings();

  // Same choice the turn itself made, and for the same reason.
  const conn = await liveOrNull(settings);
  if (conn) {
    yield* conn.subscribe({ type: 'follow', turnId }, { signal });
    return;
  }

  const { base, headers, credentials } = connection(settings, { required: true });
  let res;
  try {
    res = await fetch(`${base}/chat/turns/${encodeURIComponent(turnId)}/stream`, {
      headers: { ...headers, accept: 'text/event-stream' },
      credentials,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    throw new AgentError('agent_unreachable', 0);
  }
  if (!res.ok) {
    const data = safeParse(await res.text());
    endedSession(res, data);
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status);
  }

  yield* sseEvents(res);
}

/** Every turn the agent has, running or lately finished. */
export async function turnList() {
  return request('/chat/turns');
}

/** What a turn is doing, without attaching to it. */
export async function turnStatus(turnId) {
  return request(`/chat/turns/${encodeURIComponent(turnId)}`);
}

/**
 * Stop a turn by name.
 *
 * The panel's Stop button used to be `port.disconnect()` and nothing else, so
 * stopping and the socket dying were the same event. They are two things now,
 * and this is the one that means "stop".
 */
/**
 * Send a control up the connection this client already holds.
 *
 * Returns false when there is none, which is every caller's cue to use the
 * route it always used. The socket is preferred where it exists because it is
 * the same connection the turn is on — a stop that overtakes the stream it is
 * stopping is one fewer race than a stop that races a separate request.
 */
function steer(frame) {
  return currentLive()?.send(frame) ?? false;
}

export async function turnStop(turnId) {
  if (steer({ type: 'stop', turnId })) return { id: turnId, stopped: true };
  return request(`/chat/turns/${encodeURIComponent(turnId)}/stop`, { method: 'POST' });
}

/**
 * A picture of a page: a box the user drags, or the whole scrolling thing.
 *
 * Captured by the agent over CDP rather than by the extension, for the reason
 * reading a page is: `chrome.tabs.captureVisibleTab` needs host permission for
 * the URL and cannot reach past the viewport, and neither limit belongs in
 * "take a screenshot".
 */
export async function shotPage({ id, mode, port } = {}) {
  return request('/browser/shot', { method: 'POST', body: { id: id ?? null, mode: mode ?? 'rect', port: await ownPort(port) } });
}

/**
 * A photograph of the screen: the desktop, one display, the window in front,
 * or a box the user drags over everything.
 *
 * The browser has its own capture over CDP; this is for everything that is not
 * a page — an editor, a terminal, a PDF viewer, a design tool.
 */
export async function shotDesktop({ mode, monitor } = {}) {
  return request('/desktop/shot', { method: 'POST', body: { mode: mode ?? 'desktop', monitor: monitor ?? 0 } });
}

/** The displays there are, so the panel only offers a choice when there is one. */
export async function desktopMonitors() {
  return request('/desktop/monitors');
}

/**
 * Does this path exist, and how big is it?
 *
 * Metadata only — attaching a file attaches its *path*, and the contents are
 * read by the model through the shell tool, where the approval card is.
 */
export async function statFile({ path }) {
  return request('/files/stat', { method: 'POST', body: { path } });
}

/**
 * Open the machine's file dialog and get back what was chosen, as paths.
 *
 * Not `<input type="file">`: that hands back a `File` with a name and no
 * directory, deliberately, and a name is not something the shell can read. The
 * agent is the side of AIDA that lives on the machine, so the dialog is its.
 *
 * No timeout, like every other call that waits on a person. It resolves when
 * the dialog is answered or dismissed; the agent closes one left standing.
 */
export async function pickFiles() {
  return request('/files/pick', { method: 'POST', body: {} });
}

/**
 * Save a file from this computer into the uploads folder on the agent's, and get back its description there — the same shape `statFile`
 * gives, named as it was sent. For the web panel, whose files are on another
 * computer. `blob` is a File or Blob, sent as the body.
 */
export async function uploadFile({ name, blob }) {
  const query = new URLSearchParams({ name: name ?? '' });
  return request(`/files/upload?${query}`, { method: 'POST', raw: blob });
}

/**
 * A file the extension panel sent as base64, made a Blob again for the upload.
 *
 * The extension's panel reaches the agent through the worker, and the
 * worker's messaging carries JSON: a Blob arrives as `{}`. So a picture
 * pasted there crosses as base64 and is turned back into bytes here (D328).
 */
export function blobFromBase64(data, mediaType = 'application/octet-stream') {
  const binary = atob(String(data ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mediaType });
}

/** An attached file's bytes, for the panel's preview: base64, with its type (D328). */
export async function previewFile({ path }) {
  return linkedPreview(await request('/files/preview', { method: 'POST', body: { path } }));
}

/**
 * A preview past what crosses inline (D433) answers with a one-use `path`
 * and no bytes: made absolute here, as a download link is, as `url` for the
 * panel to fetch the file from itself. One with its bytes is as it was.
 */
async function linkedPreview(data) {
  if (typeof data?.data === 'string' || typeof data?.path !== 'string') return data;
  const settings = await getSettings();
  const base = webPanel() ? '' : agentBase({ port: settings.port });
  return { ...data, url: `${base}${data.path}` };
}

/** What a turn would send to this provider, composed by the agent. */
export async function previewChat({ provider, model, effort, system, sessionId }) {
  return request('/chat/preview', { method: 'POST', body: { provider, model, effort, system, sessionId } });
}

/**
 * How many tokens a text is, for the model that would be sent it.
 *
 * The text goes up rather than the conversation, because the panel is the
 * only side that knows what the body is: the agent holds no history and has
 * never seen the draft. A `tokens` of `null` with a `why` beside it is the
 * ordinary answer, not a failure - most providers cannot be counted.
 */
export async function countChat({ provider, text }) {
  return request('/chat/count', { method: 'POST', body: { provider, text } });
}

/*
 * Sessions. The agent owns them because three things need the same identity:
 * the working directory a script runs in, memory that outlives a closed panel,
 * and an answer to "which conversation is this" that survives an MV3 worker
 * being restarted — which happens constantly.
 */
export async function listSessions() {
  return request('/sessions');
}

export async function createSession(title) {
  return request('/sessions', { method: 'POST', body: { title } });
}

export async function getSession(id) {
  return request(`/sessions/${encodeURIComponent(id)}`);
}

/** One picture of a conversation, by its link (D483): `{ mediaType, data }`. */
export async function sessionPicture(id, ref) {
  return request(`/sessions/${encodeURIComponent(id)}/pictures/${encodeURIComponent(ref)}`);
}

/** A moved compaction's messages (D583), read from the conversation's `.jsonl`: `{ id, messages }`. */
export async function sessionMoved(id, kid) {
  return request(`/sessions/${encodeURIComponent(id)}/moved/${encodeURIComponent(kid)}`);
}

/** Manage → Net Proxy (D588): both halves, and this PC's addresses to type on another. */
export async function netProxy() {
  return request('/net-proxy');
}

/** Outgoing's settings, saved and put into effect at once. */
export async function netProxyOut(body = {}) {
  const { type: _type, ...rest } = body ?? {};
  return request('/net-proxy/out', { method: 'PUT', body: rest });
}

/** Incoming's settings: the listener started, moved or stopped; the firewall asked when it needs to be. */
export async function netProxyIn(body = {}) {
  const { type: _type, ...rest } = body ?? {};
  return request('/net-proxy/in', { method: 'PUT', body: rest });
}

/** Check: one request through the proxy as typed (made only when pressed). */
export async function netProxyCheck(body = {}) {
  const { type: _type, ...rest } = body ?? {};
  return request('/net-proxy/out/check', { method: 'POST', body: rest });
}

export async function netProxyRecent() {
  return request('/net-proxy/in/recent');
}

export async function netProxyFirewall() {
  return request('/net-proxy/firewall');
}

/** `add` (or update) or `remove` the rule: the system's own prompt. */
export async function netProxyFirewallDo(action) {
  return request(`/net-proxy/firewall/${action === 'remove' ? 'remove' : 'add'}`, { method: 'POST', body: {} });
}

/** Manage → MCP → As MCP Server (D613): the local switch, the tunnels, and what waits for an OK. */
export async function mcpServer() {
  return request('/mcp-server');
}

export async function mcpServerLocal(body = {}) {
  return request('/mcp-server/local', { method: 'PUT', body: { enabled: body?.enabled } });
}

/** The listener's port, and what a tunnel client may use. */
export async function mcpServerTunnel(body = {}) {
  const { type: _type, ...rest } = body ?? {};
  return request('/mcp-server/tunnel', { method: 'PUT', body: rest });
}

/** The named tunnel's hostname, and its token (empty keeps the saved one). */
export async function mcpServerNamed(body = {}) {
  return request('/mcp-server/named', { method: 'PUT', body: { hostname: body?.hostname, token: body?.token } });
}

export async function mcpServerNamedRemove() {
  return request('/mcp-server/named', { method: 'DELETE' });
}

/** A new secret for the named tunnel: its old URL stops working. */
export async function mcpServerSecret() {
  return request('/mcp-server/named/secret', { method: 'POST', body: {} });
}

const tunnelKind = (kind) => (kind === 'named' ? 'named' : 'quick');

export async function mcpServerStart(kind) {
  return request(`/mcp-server/${tunnelKind(kind)}/start`, { method: 'POST', body: {} });
}

export async function mcpServerStop(kind) {
  return request(`/mcp-server/${tunnelKind(kind)}/stop`, { method: 'POST', body: {} });
}

/** Manage → Tunnel (D649): the web panel through Cloudflare, apart from the MCP tunnels above. */
export async function tunnel() {
  return request('/tunnel');
}

/** The port its listener is on, 127.0.0.1 only. */
export async function tunnelPort(port) {
  return request('/tunnel', { method: 'PUT', body: { port } });
}

/** The named tunnel's hostname, and its token (empty keeps the saved one). */
export async function tunnelNamed(body = {}) {
  return request('/tunnel/named', { method: 'PUT', body: { hostname: body?.hostname, token: body?.token } });
}

export async function tunnelNamedRemove() {
  return request('/tunnel/named', { method: 'DELETE' });
}

/** A new secret for the named tunnel: its old link, and every browser let in by it, stop working. */
export async function tunnelSecret() {
  return request('/tunnel/named/secret', { method: 'POST', body: {} });
}

export async function tunnelStart(kind) {
  return request(`/tunnel/${tunnelKind(kind)}/start`, { method: 'POST', body: {} });
}

export async function tunnelStop(kind) {
  return request(`/tunnel/${tunnelKind(kind)}/stop`, { method: 'POST', body: {} });
}

/** Renew (D500): a new trajectory id or cache key for this conversation, by its provider's type. */
export async function renewSessionKey(id, provider) {
  return request(`/sessions/${encodeURIComponent(id)}/renew`, { method: 'POST', body: { provider } });
}

/** Manage → Debugging Ports (D503, D505): the ports `/electron/<port>` opens, each as it answers now. */
export async function debugPorts() {
  return request('/debug-ports');
}

/** A port alone, or a port with its program (D505): `{ path, args }`, `args` a port or arguments naming it. */
export async function addDebugPort({ path = '', args = '' } = {}) {
  return request('/debug-ports', { method: 'POST', body: { path, args } });
}

/** Run its program with its arguments, and wait for the port (D505). */
export async function startDebugApp(port) {
  return request(`/debug-ports/${encodeURIComponent(port)}/start`, { method: 'POST', body: {} });
}

/** Close every copy of its program, then start it (D505). */
export async function restartDebugApp(port) {
  return request(`/debug-ports/${encodeURIComponent(port)}/restart`, { method: 'POST', body: {} });
}

export async function removeDebugPort(port) {
  return request(`/debug-ports/${encodeURIComponent(port)}`, { method: 'DELETE' });
}

/** A chat's Settings as the agent reads them (D385). */
export async function sessionMedia(id) {
  return request(`/sessions/${encodeURIComponent(id)}/media`);
}

/** What a conversation's drawboard sends with each message (D441): its sections on and how many layers are ticked. */
export async function boardSummary(id) {
  return request(`/boards/${encodeURIComponent(id)}/summary`);
}

export async function patchSession(id, fields) {
  return request(`/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: fields });
}

/**
 * Compact a stored conversation on the agent (D353): it builds the transcript
 * from the record and saves the summary itself. `compactId` names it, so
 * `stopCompact` can end it. `provider` and `model`, the panel's Compact's
 * (D489): the model it shows for the conversation; left out, the stored one.
 */
export async function compactSession(id, compactId, { provider, model } = {}) {
  return request(`/sessions/${encodeURIComponent(id)}/compact`, {
    method: 'POST',
    body: { id: compactId, ...(provider ? { provider } : {}), ...(provider && model ? { model } : {}) },
  });
}

/**
 * Put what waits for the next compaction into effect now (D469): the agent
 * drops the conversation's cached head, so its next message is composed
 * fresh. Answers `{ applied: { at, through } }`.
 */
export async function applySession(id) {
  return request(`/sessions/${encodeURIComponent(id)}/apply`, { method: 'POST', body: {} });
}

/** Cancel the conversation's held ticks (D471). Answers `{ session }`. */
export async function discardSession(id) {
  return request(`/sessions/${encodeURIComponent(id)}/discard`, { method: 'POST', body: {} });
}

/** Run a command from this conversation again, from its card (D318). */
/** A conversation's queue (D459): its queued agent tasks, and what waits for its next turn. */
export async function getQueue(id) {
  return request(`/sessions/${encodeURIComponent(id)}/queue`);
}

/** Queue the person's message, sent when the conversation is next free (D459); a steer goes into the running turn (D478). */
export async function queuePrompt(id, text, steer = false) {
  return request(`/sessions/${encodeURIComponent(id)}/queue`, { method: 'POST', body: { text, ...(steer ? { steer: true } : {}) } });
}

/** Take back a queued message (D459). */
export async function unqueuePrompt(id, itemId) {
  return request(`/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
}

/** Cancel one queued agent task, or all of this conversation's with no `taskId` (D459). */
export async function cancelQueued(id, taskId = null) {
  return request(`/sessions/${encodeURIComponent(id)}/queue/cancel`, { method: 'POST', body: taskId ? { taskId } : {} });
}

/** Resume a queue an agent restart paused (D475). */
export async function resumeQueue(id) {
  return request(`/sessions/${encodeURIComponent(id)}/queue/resume`, { method: 'POST', body: {} });
}

export async function rerunCommand(id, jobId) {
  return request(`/sessions/${encodeURIComponent(id)}/rerun`, { method: 'POST', body: { jobId } });
}

/** The conversation's timecodes and the shape of its end, without the transcript (D216, D233). */
export async function sessionSync(id) {
  return request(`/sessions/${encodeURIComponent(id)}/sync`);
}

/** A conversation's scheduled tasks, with the limits the Add button answers to. */
export async function listTasks(sessionId) {
  return request(`/scheduler?sessionId=${encodeURIComponent(sessionId)}`);
}

/**
 * Add a task: `kind` (prompt, ping or command), `text`, `shell` for a
 * command, and `when` (at or every) with `at` or `cron` (D289). A prompt or a
 * ping may name its `provider` and `model` (D363, D366), and with them its
 * `effort` and `cacheTtl` (D375).
 */
export async function addTask({ sessionId, kind, text, shell, showWindow, provider, model, effort, cacheTtl, when, at, cron, enabled, description }) {
  return request('/scheduler', { method: 'POST', body: { sessionId, kind, text, shell, showWindow, provider, model, effort, cacheTtl, when, at, cron, enabled, description } });
}

/** Change any of a task's fields: only the fields given are sent. */
export async function patchTask(id, fields) {
  return request(`/scheduler/${encodeURIComponent(id)}`, { method: 'PATCH', body: fields });
}

export async function copyTask(id) {
  return request(`/scheduler/${encodeURIComponent(id)}/copy`, { method: 'POST' });
}

export async function sendTaskNow(id) {
  return request(`/scheduler/${encodeURIComponent(id)}/send-now`, { method: 'POST' });
}

export async function removeTask(id) {
  return request(`/scheduler/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Every conversation, with its counts and whether it is running, and every scheduled task (Manage). */
export async function manage() {
  return request('/manage');
}

/** What is in `.aida/uploads/`: each file's names, size, time and the conversations it is in (Manage → Files). */
export async function listUploads() {
  return request('/uploads');
}

/** One upload's bytes for a preview: an image, text or a PDF, at any size (D433). */
export async function previewUpload(stored) {
  return linkedPreview(await request(`/uploads/${encodeURIComponent(stored)}/preview`, { method: 'POST' }));
}

/**
 * A download link for one upload, good for one use within a minute. Made
 * absolute here, because only this side knows where the agent is: the
 * extension's 127.0.0.1 and port, or the web panel's own origin.
 */
export async function uploadLink(stored) {
  const data = await request(`/uploads/${encodeURIComponent(stored)}/link`, { method: 'POST' });
  const settings = await getSettings();
  const base = webPanel() ? '' : agentBase({ port: settings.port });
  return { ...data, url: `${base}${data.path}` };
}

export async function deleteUpload(stored) {
  return request(`/uploads/${encodeURIComponent(stored)}`, { method: 'DELETE' });
}

/** What `pack_files` made, in `.aida/downloads/` (D390): Manage → Files → Downloads. */
export async function listDownloads() {
  return request('/downloads');
}

/** The pictures an image model made, newest first (D420): Manage → Image. */
export async function listImages() {
  return request('/images');
}

/** A picture sent to a model, by the path the agent recorded (D428): Manage → Image draws it from here. */
export async function previewImage(path) {
  return linkedPreview(await request('/images/preview', { method: 'POST', body: { path } }));
}

/** A one-use link to download a picture sent to a model (D432); made absolute as `uploadLink` does. */
export async function imageLink(path) {
  const data = await request('/images/link', { method: 'POST', body: { path } });
  const settings = await getSettings();
  const base = webPanel() ? '' : agentBase({ port: settings.port });
  return { ...data, url: `${base}${data.path}` };
}

/** A download's bytes for a preview, as an upload's (D396): a made picture is drawn from here. */
export async function previewDownload(stored) {
  return linkedPreview(await request(`/downloads/${encodeURIComponent(stored)}/preview`, { method: 'POST' }));
}

/** A link for one pack, good for one use within a minute; made absolute as `uploadLink` does. */
export async function downloadLink(stored) {
  const data = await request(`/downloads/${encodeURIComponent(stored)}/link`, { method: 'POST' });
  const settings = await getSettings();
  const base = webPanel() ? '' : agentBase({ port: settings.port });
  return { ...data, url: `${base}${data.path}` };
}

/** A file a conversation showed (D392), read from where it is, with its kind now: base64, or past 32 MB a link (D433). */
export async function shownPreview(id, path) {
  return linkedPreview(await request(`/sessions/${encodeURIComponent(id)}/shown/preview`, { method: 'POST', body: { path } }));
}

/** A one-use link to download a shown file from where it is; made absolute as `uploadLink` does. */
export async function shownLink(id, path) {
  const data = await request(`/sessions/${encodeURIComponent(id)}/shown/link`, { method: 'POST', body: { path } });
  const settings = await getSettings();
  const base = webPanel() ? '' : agentBase({ port: settings.port });
  return { ...data, url: `${base}${data.path}` };
}

/** Delete a pack: the file goes, since it is a copy. */
export async function deleteDownload(stored) {
  return request(`/downloads/${encodeURIComponent(stored)}`, { method: 'DELETE' });
}

export async function deleteSession(id) {
  return request(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Manage → Memory (D399): the long-term lines, and every chat's short-term lines. */
export async function allMemory() {
  return request('/memory');
}

/** A new long-term line, shared by every conversation. */
export async function addLongMemory(text) {
  return request('/memory/long', { method: 'POST', body: { text } });
}

export async function patchLongMemory(fid, text) {
  return request(`/memory/long/${encodeURIComponent(fid)}`, { method: 'PATCH', body: { text } });
}

export async function deleteLongMemory(fid) {
  return request(`/memory/long/${encodeURIComponent(fid)}`, { method: 'DELETE' });
}

/** Both lists as one conversation sees them, each line with its tick. */
export async function sessionMemory(id) {
  return request(`/sessions/${encodeURIComponent(id)}/memory`);
}

export async function addSessionMemory(id, text) {
  return request(`/sessions/${encodeURIComponent(id)}/memory`, { method: 'POST', body: { text } });
}

/** A short-term line's text, its tick, or both; `undefined` leaves one as it is. */
export async function patchSessionMemory(id, fid, { text, on } = {}) {
  const body = {};
  if (text !== undefined) body.text = text;
  if (on !== undefined) body.on = on;
  return request(`/sessions/${encodeURIComponent(id)}/memory/${encodeURIComponent(fid)}`, { method: 'PATCH', body });
}

export async function deleteSessionMemory(id, fid) {
  return request(`/sessions/${encodeURIComponent(id)}/memory/${encodeURIComponent(fid)}`, { method: 'DELETE' });
}

/** Long-term's lines after the first, in a new order (D400). */
export async function orderLongMemory(ids) {
  return request('/memory/long/order', { method: 'PUT', body: { ids } });
}

/** A conversation's short-term lines after the summary, in a new order (D400). */
export async function orderSessionMemory(id, ids) {
  return request(`/sessions/${encodeURIComponent(id)}/memory/order`, { method: 'PUT', body: { ids } });
}

/** Make a short-term line long-term: it moves to the shared list (D399); the summary is copied (D400). */
export async function sessionMemoryToLong(id, fid) {
  return request(`/sessions/${encodeURIComponent(id)}/memory/${encodeURIComponent(fid)}/to-long`, { method: 'POST' });
}

/** Every skill on disk, including the ones that failed to load. */
export async function listSkills() {
  return request('/skills');
}

export async function getSkill(id) {
  return request(`/skills/${encodeURIComponent(id)}`);
}

/** Read both skill shelves again from disk (D618): which skills came, went or changed. */
export async function reloadSkills() {
  return request('/skills/reload', { method: 'POST', body: {} });
}

/** Fetch and unpack a source, and say which skills are in it. Nothing is installed. */
export async function previewSkills({ url, path, zip, name }) {
  return request('/skills/preview', { method: 'POST', body: { url, path, zip, name } });
}

/** Install what a preview found — all of it, or the ids named. */
export async function installSkills({ token, ids }) {
  return request('/skills/install', { method: 'POST', body: { token, ids } });
}

export async function removeSkill(id) {
  return request(`/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/*
 * Tabs, read by the agent over the debug port.
 *
 * Not `chrome.tabs`: injecting into a tab needs host permission for that tab's
 * URL, and AIDA lists eight chat sites — so the picker could list every tab
 * and then fail to read most of them. Reading them all through the extension
 * would mean asking for `<all_urls>`. CDP needs no grant, and it can see a
 * *second* browser's tabs, which an extension never can.
 */
/**
 * This browser's own CDP port, unless the caller named another.
 *
 * Resolved here rather than at each button, because there are five call sites
 * and a browser read is only correct if *every* one of them carries a port —
 * one that forgets falls back to the agent's default and quietly reads a
 * different machine's Chrome. Doing it in the one place that already loads
 * settings makes that impossible to get wrong, and any browser call added later
 * inherits it.
 *
 * Null when the launcher has not written one, which leaves the agent's default
 * exactly as it was.
 */
async function ownPort(port) {
  if (port) return port;
  return (await getSettings()).debugPort ?? undefined;
}

export async function browserTabs({ port } = {}) {
  const p = await ownPort(port);
  return request(`/browser/tabs${p ? `?port=${encodeURIComponent(p)}` : ''}`);
}

/** Close a tab from the Tabs picker; the agent keeps one open if it was the last (D261). */
export async function browserCloseTab({ id, port } = {}) {
  return request('/browser/tabs/close', { method: 'POST', body: { id, port: await ownPort(port) } });
}

export async function browserPage({ id, port, text } = {}) {
  return request('/browser/page', { method: 'POST', body: { id, port: await ownPort(port), text } });
}

/**
 * Hand the pointer to the user in the tab in front, and wait for a click.
 *
 * Held open for as long as the pick takes — up to about 45 seconds. No client
 * timeout is set, deliberately: the deadline belongs to the page, which is the
 * only side that knows whether the overlay is still up.
 */
export async function browserPick({ id, port, hint } = {}) {
  return request('/browser/pick', { method: 'POST', body: { id, port: await ownPort(port), hint } });
}

/** End the pick that is waiting — the Selector button pressed a second time. */
export async function browserPickCancel() {
  return request('/browser/pick/cancel', { method: 'POST', body: {} });
}

/** Bring a picked element's tab forward, find the element, and outline it. */
export async function browserReselect({ id, picked, port } = {}) {
  return request('/browser/reselect', { method: 'POST', body: { id, picked, port: await ownPort(port) } });
}

/**
 * Page or Tabs, as the steps happen: `step` events, then one `result` or `error`.
 *
 * `kind` is `page` or `tabs`, and names the route; the body is what the plain
 * route takes, plus the last-focused `hint` for Page.
 */
export async function* browserStream(kind, body = {}, { signal } = {}) {
  if (kind !== 'page' && kind !== 'tabs') throw new AgentError('invalid_request', 0);
  const settings = await getSettings();
  const { base, headers, credentials } = connection(settings, { required: true });
  let res;
  try {
    res = await fetch(`${base}/browser/${kind}/stream`, {
      method: 'POST',
      headers: {
        ...headers,
        accept: 'text/event-stream',
        'content-type': 'application/json',
      },
      credentials,
      body: JSON.stringify({ ...body, port: await ownPort(body.port) }),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    throw new AgentError('agent_unreachable', 0);
  }
  if (!res.ok) {
    const data = safeParse(await res.text());
    endedSession(res, data);
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status);
  }
  yield* sseEvents(res);
}

/**
 * The shell ceiling: what is stored, and what it resolves to after the clamp.
 *
 * Both matter to the panel. A hosted mode of `auto` under a local `approve`
 * still asks, and a dropdown that showed only the stored value would read
 * "auto" beside a card asking for approval.
 */
export async function shellPolicy() {
  return request('/policy/shell');
}

export async function setShellMode({ origin, mode }) {
  return request('/policy/shell', { method: 'POST', body: { origin, mode } });
}

export async function testProvider(name) {
  return request(`/providers/${encodeURIComponent(name)}/test`, { method: 'POST' });
}

/** Answer a pending approval. Sent while the chat stream is still open. */
export async function execDecision({ jobId, approved }) {
  if (steer({ type: 'decision', jobId, approved })) return { id: jobId, approved };
  return request(`/exec/${encodeURIComponent(jobId)}/decision`, {
    method: 'POST',
    body: { approved },
  });
}

export async function execKill({ jobId }) {
  if (steer({ type: 'kill', jobId })) return { id: jobId, killed: true };
  return request(`/exec/${encodeURIComponent(jobId)}/kill`, { method: 'POST' });
}

/**
 * What the connection has to say, for as long as the panel is open.
 *
 * Not a turn and not a job — this is the socket itself: another device
 * changed the conversation being looked at, and the heartbeat between turns.
 *
 * **It spans reconnects**, which is the difference between a live panel and a
 * panel that was live once. It used to end when the socket did, so the port
 * closed and the panel — whose own retry was a `null` and a shrug — went to
 * the poll and stayed there for the life of the page. Here a dropped
 * connection is a gap in the stream rather than the end of it: the wait
 * happens inside this generator and the reader never learns a socket was
 * replaced.
 *
 * The gap is reported rather than hidden. `{ type: 'live', up }` is the one
 * event that is not the agent's, and the panel needs it: while the connection
 * is down the three-second poll is the mechanism again, and a panel that
 * cannot tell silence from absence will not run it.
 *
 * Yields nothing at all on the SSE transport, where the panel keeps asking
 * for the revision every few seconds as it always has.
 */
export async function* liveEvents({ signal } = {}) {
  const settings = await getSettings();
  if (settings.chatTransport !== 'ws') return;

  let up = false;
  holdLive(+1);
  try {
    while (!signal?.aborted) {
      const conn = await liveOrNull(settings);
      if (!conn) {
        if (up) {
          up = false;
          yield { type: 'live', up: false };
        }
        // Waits for the reconnect the supervisor in `live.js` is running.
        // Null means the wait was abandoned, not that it timed out.
        if (!(await waitForLive({ signal }))) return;
        continue;
      }
      /*
       * Subscribed first, and told second.
       *
       * `listen` registers the reader synchronously and queues whatever
       * arrives from that moment; announcing the connection before doing it
       * leaves a window — however small — in which the generator is suspended
       * on a `yield` and a `session_changed` arriving has nowhere to go. The
       * frame that falls into that window is the one saying the conversation
       * moved while this client was reconnecting, which is the one gap the
       * whole mechanism is here to close.
       *
       * A reader and nothing else: it is only ever sent the frames addressed
       * to the whole connection. It must not carry a `watch` — that is an
       * instruction, and this subscription opening again would revoke the one
       * `setWatch` has already given. The reconnect re-sends it on its own.
       */
      const frames = conn.listen({ signal });
      if (!up) {
        up = true;
        yield { type: 'live', up: true };
      }
      yield* frames;
      if (signal?.aborted) return;
      up = false;
      yield { type: 'live', up: false };
    }
  } finally {
    holdLive(-1);
  }
}

/**
 * Say which conversation this panel has open.
 *
 * One at a time, replacing whatever it had before — which is the whole of
 * "this device can be on a different topic from that one". A null id is a
 * panel with nothing open.
 *
 * **Recorded before it is sent, and recorded even when it cannot be.** This
 * used to answer `{ watching: null }` when there was no socket and drop the
 * id, which left every connection opened afterwards in no room — and a
 * connection in no room still sends heartbeats, so the panel went on
 * believing it was live while it was told about nothing. The intent belongs
 * to the client; the socket is only how it is delivered.
 */
export async function watchSession(sessionId) {
  const settings = await getSettings();
  const watching = setWatch(sessionId ?? null);
  // Opens one if there is none, which is what makes the id take effect now
  // rather than whenever something else happens to need a socket.
  await liveOrNull(settings);
  return { watching, state: liveState() };
}

/**
 * Somebody is looking at the panel — make sure the connection is real.
 *
 * The page cannot see the socket: in the extension it lives in the worker,
 * and a worker that has been collected, or a socket across a slept laptop,
 * looks exactly like a quiet one from here. So presence is forwarded as a
 * fact and `live.js` decides what to do with it.
 */
export async function pokeLive() {
  const settings = await getSettings();
  if (settings.chatTransport !== 'ws') return { state: 'off' };
  return { state: pokeConnection() };
}

/**
 * The events of an SSE response, as they arrive.
 *
 * One parser, two readers: a chat turn, and a job re-attached after the
 * panel was closed. Frames are separated by a blank line and a frame can
 * span chunks, which is why this is a reader rather than a split.
 */
async function* sseEvents(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // Frames are separated by a blank line; a frame can span chunks.
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let carried = false;
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload) { carried = true; yield JSON.parse(payload); }
        }
        /*
         * A frame with no data line is the agent's 15s `: keepalive` comment,
         * and it is surfaced rather than dropped — it is the only thing moving
         * while a tool runs, and something has to be moving.
         *
         * An MV3 service worker is killed after ~30s with no extension-API
         * activity, and a pending `fetch` is not activity. A turn that shells
         * out therefore had a silent window as long as the command — up to the
         * 300s command timeout — in which the worker could be collected, taking
         * the port and the fetch with it. The agent saw the socket close and
         * broke out of its loop; the panel saw the port disconnect and stopped
         * its cursor. Neither said anything, because from each end it looked
         * like the other had finished.
         *
         * Consuming this is what keeps the worker alive: the caller forwards it
         * over the port, and a port message *is* an extension API call, which
         * is what resets the idle timer. 15s against a 30s timeout is a two-fold
         * margin, and it costs one empty message a quarter-minute.
         */
        if (!carried) yield { type: 'ping' };
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Stream a chat turn. Yields normalized StreamEvents from the agent.
 *
 * `signal` matters: aborting it closes the socket, which the agent treats as
 * "client went away" and uses to abort the provider stream. Without it, a
 * closed panel keeps a model generating — and billing.
 */
export async function* chat({ messages, system, provider, model, effort, sessionId, messageId, question, signal }) {
  const settings = await getSettings();

  // The socket, if this client is on it and it can be had. Decided *before*
  // anything is sent: once a turn is streaming it stays where it started,
  // because falling back halfway would mean replaying a reply whose first half
  // is already on the screen.
  const conn = await liveOrNull(settings);
  if (conn) {
    yield* conn.subscribe(
      { type: 'start', messages, system, provider, model, effort, sessionId, messageId, question },
      { signal },
    );
    return;
  }

  const { base, headers, credentials } = connection(settings, { required: true });
  let res;
  try {
    res = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      credentials,
      // `sessionId` is named explicitly rather than spread from the caller:
      // the agent reads this conversation's memory, skills, tools and working
      // directory from it, and a field silently dropped in transit is a turn
      // composed against the wrong conversation with nothing to show for it.
      // `model` and `effort` are named here for the same reason `sessionId` is:
      // the conversation is bound to them, the agent pins the model for the
      // whole turn from this field, and one dropped in transit is a turn
      // answered by a model nobody chose.
      // `question` for the same reason again: the agent writes it down before
      // the answer, so a field dropped here is a reply to a question nothing
      // ever recorded (D234).
      body: JSON.stringify({ messages, system, provider, model, effort, sessionId, messageId, question }),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    throw new AgentError('agent_unreachable', 0);
  }

  if (!res.ok) {
    const data = safeParse(await res.text());
    endedSession(res, data);
    // The detail too: a `busy` refusal says why, and the panel shows it (D310).
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status, typeof data?.detail === 'string' ? data.detail : null);
  }

  yield* sseEvents(res);
}

/** Connection state for the UI, without throwing. */
export async function status() {
  if (webPanel()) {
    // Signed in is the only state the web panel has: the page is not served
    // at all without a session, so what can go wrong is the session ending —
    // a password changed from the extension, or the 12 hours running out.
    try {
      const info = await health();
      const me = await whoami();
      return { state: 'ready', agent: info, machine: me?.machine ?? null, port: null };
    } catch (err) {
      return { state: 'signed_out', error: err.code };
    }
  }
  let settings = await getSettings();
  try {
    const info = await health(settings.port);
    if (!settings.token) {
      // Self-heal before reporting a problem. The bridge retries pairing on its
      // own loop, but that can be 30 seconds away — long enough for a panel
      // opened on a fresh profile to say "not paired" and sit there looking
      // broken when the token was one request away.
      if (await pairIfKnown()) settings = await getSettings();
    }
    if (!settings.token) return { state: 'unpaired', agent: info, port: settings.port };
    try {
      const me = await whoami();
      return { state: 'ready', agent: info, machine: me?.machine ?? null, port: settings.port };
    } catch (err) {
      // A stored token the agent no longer accepts — home wiped, or re-paired
      // elsewhere. Surface it rather than silently failing later.
      return { state: 'token_rejected', agent: info, port: settings.port, error: err.code };
    }
  } catch (err) {
    return { state: 'agent_unreachable', port: settings.port, error: err.code };
  }
}

export { AgentError };
