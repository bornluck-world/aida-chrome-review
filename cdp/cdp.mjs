import { StringDecoder } from 'node:string_decoder';

/**
 * Minimal Chrome DevTools Protocol client.
 *
 * Node 22+ ships a global WebSocket, so this needs no dependency. Deliberately
 * small: enough to enumerate targets, attach to a page, and evaluate — which
 * is all the verification and selector-probing work requires.
 *
 * Usage:
 *   node cdp/cdp.mjs targets
 *   node cdp/cdp.mjs eval <url-substring> "<expression>"
 *   node cdp/cdp.mjs network <url-substring> [--seconds N] [--filter S] [--sse]
 */

/**
 * Which browser to talk to.
 *
 * Mutable, because there is more than one: 19222 is the primary instance and
 * 19223 the second, and a caller has to be able to say which without setting
 * an environment variable around the command. `CHROME_PORT` still works and
 * still wins as the ambient default; `--port` overrides it per invocation.
 */
let port = Number(process.env.CHROME_PORT ?? 19222);

export function setPort(next) {
  const parsed = Number(next);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`bad port: ${next}`);
  port = parsed;
}

export function currentPort() {
  return port;
}

const base = () => `http://127.0.0.1:${port}`;

export async function browserSocketUrl() {
  let res;
  try {
    res = await fetch(`${base()}/json/version`);
  } catch {
    throw new Error(`CDP not reachable on ${base()} — is that browser running?`);
  }
  if (!res.ok) throw new Error(`CDP not reachable on ${base()}`);
  return (await res.json()).webSocketDebuggerUrl;
}

/** One request/response session against a CDP endpoint. */
export class CdpSession {
  #ws;
  #id = 0;
  #pending = new Map();
  #handlers = new Map();

  static async connect(url) {
    const session = new CdpSession();
    session.#ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      session.#ws.addEventListener('open', resolve, { once: true });
      session.#ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    session.#ws.addEventListener('message', (event) => session.#onMessage(event.data));
    return session;
  }

  #onMessage(raw) {
    const msg = JSON.parse(raw);
    if (msg.id && this.#pending.has(msg.id)) {
      const { resolve, reject } = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    this.#handlers.get(msg.method)?.forEach((fn) => fn(msg.params));
  }

  on(method, fn) {
    if (!this.#handlers.has(method)) this.#handlers.set(method, []);
    this.#handlers.get(method).push(fn);
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId]
   * @param {{ timeoutMs?: number }} [options] a longer wait, for a call that
   *   is waiting on a *person*: an injected overlay that resolves when the user
   *   clicks or drags takes as long as the user takes. Twenty seconds is right
   *   for a call the browser answers on its own and wrong for one it does not,
   *   and the mismatch is invisible until somebody hesitates — the element
   *   picker documented forty-five seconds of patience and had twenty.
   */
  send(method, params = {}, sessionId, { timeoutMs = 20_000 } = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`${method} timed out`));
      }, timeoutMs).unref?.();
    });
  }

  close() {
    this.#ws.close();
  }
}

/**
 * Target.getTargets sees every target type — including extension service
 * workers, which /json/list omits.
 */
export async function allTargets() {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    return targetInfos;
  } finally {
    session.close();
  }
}

/**
 * Which page is frontmost, and which has the keyboard.
 *
 * `Target.getTargets` does not say. Its fields are `targetId, type, title,
 * url, attached, canAccessOpener, browserContextId` — and `attached` is about
 * debugger sessions, not about the user's tab; it reads `false` for the tab
 * you are looking at.
 *
 * So it is asked of the page instead. Measured across seven pages: exactly one
 * per browser window reports `visibilityState === "visible"`, and the rest
 * `hidden`. Two things follow, and both matter:
 *
 *   - **Visible means frontmost in its own window, not globally.** Two windows
 *     give two visible pages and both are right, so the result is grouped by
 *     `Browser.getWindowForTarget`.
 *   - **The side panel is a page too**, is visible, has no window id, and was
 *     the thing holding focus while the active tab reported `hasFocus() ===
 *     false`. Focus and frontmost are different questions.
 *
 * This costs one attach and one `Runtime.evaluate` per page — script execution
 * in every open tab merely to ask. Call it when the answer is needed, not on a
 * timer.
 */
export async function pageActivity(session, pages) {
  const activity = new Map();

  for (const target of pages) {
    let state = { visible: false, focused: false, windowId: null };
    let sessionId = null;
    try {
      ({ sessionId } = await session.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      }));
      const { result } = await session.send(
        'Runtime.evaluate',
        {
          expression: '({ visible: document.visibilityState === "visible", focused: document.hasFocus() })',
          returnByValue: true,
        },
        sessionId,
      );
      state = { ...state, ...(result.value ?? {}) };
      try {
        const win = await session.send('Browser.getWindowForTarget', { targetId: target.targetId });
        state.windowId = win.windowId ?? null;
      } catch {
        // A side panel or a devtools page has no browser window. Leaving this
        // null is what keeps it out of the per-window "active tab" answer.
      }
    } catch {
      // A target that cannot be attached or evaluated is reported as neither
      // visible nor focused rather than failing the whole listing.
    } finally {
      if (sessionId) await session.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    activity.set(target.targetId, state);
  }

  return activity;
}

/** Every page, with its activity — one connection, one probe. */
export async function pagesWithActivity() {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    const pages = targetInfos.filter((t) => t.type === 'page');
    const activity = await pageActivity(session, pages);
    return pages.map((t) => ({ ...t, ...activity.get(t.targetId) }));
  } finally {
    session.close();
  }
}

/**
 * Which target a substring means.
 *
 * One rule, because two would drift: `eval` and `network` have to agree about
 * what "chatgpt" refers to when four tabs match it. Pages only by default —
 * evaluating in a service worker is a different thing to want, and matching one
 * by accident would run the expression somewhere surprising. `types` opens it
 * up for the caller that genuinely means "whatever this is": watching the
 * extension's own traffic means attaching to its worker.
 */
export async function pickTarget(session, match, { types = ['page'] } = {}) {
  const { targetInfos } = await session.send('Target.getTargets');
  const matches = targetInfos.filter(
    (t) => types.includes(t.type) && (t.url?.includes(match) || t.title?.includes(match)),
  );
  if (matches.length === 0) {
    const what = types.length === 1 ? `${types[0]} target` : 'target';
    throw new Error(`no ${what} matching "${match}" (open one first)`);
  }

  // With one match there is nothing to choose and no reason to pay for a
  // probe. With several, "first in the list" was a coin flip — four ChatGPT
  // tabs matching "chatgpt.com" is the ordinary case — so prefer the one the
  // user is actually looking at. Only pages can be asked; a worker that
  // matched keeps its place in the list.
  if (matches.length === 1) return matches[0];
  const pages = matches.filter((t) => t.type === 'page');
  if (pages.length === 0) return matches[0];
  const activity = await pageActivity(session, pages);
  return pages.find((t) => activity.get(t.targetId)?.focused)
    ?? pages.find((t) => activity.get(t.targetId)?.visible)
    ?? matches[0];
}

/** Attach to a page target and evaluate an expression in it. */
export async function evaluateIn(match, expression) {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const target = await pickTarget(session, match);

    const { sessionId } = await session.send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const result = await session.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
        // Chrome gates a handful of extension APIs on a user gesture, and
        // `chrome.sidePanel.open()` is one of them. Reloading the extension
        // closes the side panel, and without this there is no way to put it
        // back from a script — the only route is a human clicking the icon,
        // which makes every reload a manual step in the middle of automated
        // verification. `Runtime.evaluate` can supply the gesture; it costs
        // nothing for the ordinary read-only evaluation.
        userGesture: true,
      },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  } finally {
    session.close();
  }
}

/* ---------- network observation ---------- */

/**
 * Watching what a page actually sends.
 *
 * The DOM says what a site looks like; this says what it *did*. The two hardest
 * measurements this repository has needed were network questions asked through
 * a keyhole: whether ChatGPT had accepted a 200 KB message or was still holding
 * it ([D139], answered by pressing send and counting seconds), and whether an
 * SSE stream was alive or the worker had gone ([D146], answered by adding a
 * keepalive and watching the symptom stop). Both were answerable directly.
 *
 * Deliberately a reducer over events rather than a printer: the same fold runs
 * against synthetic events in a test and against Chrome at a keyboard, so the
 * accounting is checked without a browser and only the formatting is left to be
 * looked at.
 */

/** Bytes, in the coarsest unit that is still true. */
export function bytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** How long something took, same rule. */
export function took(ms) {
  if (!Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
}

/**
 * A URL short enough for a terminal and still identifiable.
 *
 * The head and the tail, never the head alone: a chat backend's URLs differ in
 * their last segment and agree for the first sixty characters, so truncating
 * from the right renders every one of them the same line.
 */
export function shortUrl(url, max = 64) {
  const text = String(url ?? '');
  if (text.length <= max) return text;
  const keepEnd = Math.max(12, Math.floor(max / 2) - 2);
  return `${text.slice(0, max - keepEnd - 1)}…${text.slice(-keepEnd)}`;
}

/**
 * Fold CDP network events into records, and say what is worth printing.
 *
 * `apply` returns the entries a caller should show — an array, because one
 * event can be worth two lines and most are worth none. Nothing is printed from
 * in here: a reducer that writes to a console cannot be tested.
 */
/**
 * Bodies worth reading as they arrive.
 *
 * A stream is the only response whose *content* is interesting before it ends —
 * everything else can be read afterwards, in devtools, at leisure.
 */
const STREAM_TYPES = ['text/event-stream', 'application/x-ndjson', 'application/stream+json'];

/**
 * @param {object} [options]
 * @param {(requestId: string) => void} [options.onStreamable] told when a
 *   response is a stream the watcher should ask Chrome to forward the body of.
 *   A callback rather than a returned entry, because it is an instruction to
 *   the caller and not a thing to print — and because the fold stays testable
 *   with a spy where a CDP call inside it would not.
 */
export function createNetworkLog({
  filter = null,
  sse = false,
  now = () => Date.now(),
  onStreamable = null,
} = {}) {
  const started = now();
  const records = new Map();
  const order = [];
  let hidden = 0;

  const wanted = (record) => !filter || (record?.url ?? '').includes(filter);
  const since = () => now() - started;
  const find = (requestId) => records.get(requestId) ?? null;

  const open = (requestId, fields) => {
    const existing = records.get(requestId);
    if (existing) return Object.assign(existing, fields);
    const created = {
      requestId,
      url: '',
      method: '',
      type: '',
      status: null,
      mime: '',
      size: 0,
      messages: 0,
      error: null,
      startedAt: since(),
      endedAt: null,
      ...fields,
    };
    records.set(requestId, created);
    order.push(created);
    return created;
  };

  /** One decoder per response, for the same reason the shell runner has one per stream. */
  const decoderFor = (r) => {
    r.decoder ??= new StringDecoder('utf8');
    return r.decoder;
  };

  /**
   * Complete SSE frames out of a running body, leaving the tail buffered.
   *
   * A frame is `event:`/`data:` lines up to a blank line. Anything that is not
   * SSE — ndjson, a stream of bare lines — falls back to one frame per line,
   * which is the honest reading of a format this has no business parsing.
   */
  const frames = (r, text) => {
    r.buffer = (r.buffer ?? '') + text;
    const out = [];
    if (r.mime === 'text/event-stream') {
      const blocks = r.buffer.split(/\r?\n\r?\n/);
      r.buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (!block.trim()) continue;
        let event = 'message';
        const data = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trim());
          // A `: keepalive` comment is a line with no field, and it is exactly
          // what D146 added — worth seeing, since its absence is the bug.
          else if (line.startsWith(':')) out.push({ event: 'comment', data: line.slice(1).trim() });
        }
        if (data.length) out.push({ event, data: data.join('\n') });
      }
      return out;
    }
    const lines = r.buffer.split(/\r?\n/);
    r.buffer = lines.pop() ?? '';
    return lines.filter((l) => l.trim()).map((l) => ({ event: 'line', data: l }));
  };

  const entry = (phase, r, extra = {}) => ({
    at: since(),
    phase,
    url: r?.url ?? '',
    method: r?.method ?? '',
    type: r?.type ?? '',
    status: r?.status ?? null,
    mime: r?.mime ?? '',
    size: r?.size ?? 0,
    ms: (r?.endedAt ?? since()) - (r?.startedAt ?? 0),
    ...extra,
  });

  return {
    /** @returns {Array<object>} the entries worth showing, in order */
    apply(method, params = {}) {
      switch (method) {
        case 'Network.requestWillBeSent': {
          // A redirect reuses the request id, so the hop before it is closed
          // here — or it stays open forever and the summary reports a hang that
          // is really a 301.
          const out = [];
          const previous = find(params.requestId);
          if (previous && params.redirectResponse) {
            previous.status = params.redirectResponse.status ?? previous.status;
            previous.endedAt = since();
            if (wanted(previous)) out.push(entry('redirect', previous));
            records.delete(params.requestId);
          }
          const r = open(params.requestId, {
            url: params.request?.url ?? '',
            method: params.request?.method ?? '',
            type: params.type ?? '',
            startedAt: since(),
          });
          if (!wanted(r)) {
            hidden += 1;
            return out;
          }
          out.push(entry('start', r));
          return out;
        }

        case 'Network.responseReceived': {
          const r = find(params.requestId);
          if (!r) return [];
          r.status = params.response?.status ?? null;
          r.mime = params.response?.mimeType ?? '';
          r.type = params.type ?? r.type;
          // Chrome reports `eventSourceMessageReceived` only for a real
          // `EventSource`. AIDA reads its own stream with `fetch` and a reader,
          // which is the case this tool most needs to show — so the body is
          // asked for explicitly. Only for a stream, only when the payloads
          // were asked for, and only if it passes the filter: forwarding
          // response bodies is not free.
          if (sse && wanted(r) && STREAM_TYPES.includes(r.mime)) {
            r.streaming = true;
            onStreamable?.(params.requestId);
          }
          // Nothing printed. A response is the *beginning* of the answer, and
          // for a stream it is followed by minutes of body; one line when it
          // ends says more than two lines wrapped around the whole thing.
          return [];
        }

        case 'Network.dataReceived': {
          const r = find(params.requestId);
          if (!r) return [];
          r.size += params.encodedDataLength || params.dataLength || 0;
          // `data` is here only once `streamResourceContent` has been asked
          // for, and it is base64 of *bytes*: a chunk boundary can fall inside
          // a character as easily as inside a JSON object, so both are
          // buffered. The same split that needed a `StringDecoder` in the shell
          // runner needs one here.
          if (!params.data) return [];
          const text = decoderFor(r).write(Buffer.from(params.data, 'base64'));
          if (!text) return [];
          const seen = frames(r, text);
          r.messages += seen.length;
          return seen.map((f) => entry('sse', r, f));
        }

        case 'Network.loadingFinished': {
          const r = find(params.requestId);
          if (!r) return [];
          if (params.encodedDataLength) r.size = Math.max(r.size, params.encodedDataLength);
          r.endedAt = since();
          return wanted(r) ? [entry('end', r)] : [];
        }

        case 'Network.loadingFailed': {
          const r = find(params.requestId);
          if (!r) return [];
          r.endedAt = since();
          // Cancelled is not failed. A page navigating away, or a stream the
          // user stopped, reports the same event as a DNS failure — calling
          // both "failed" makes the summary cry wolf on every reload.
          r.error = params.canceled ? 'canceled' : (params.errorText || 'failed');
          if (!wanted(r)) return [];
          return [entry(params.canceled ? 'canceled' : 'fail', r, { error: r.error })];
        }

        // The event this exists for: a server-sent stream, message by message,
        // while it is still running.
        case 'Network.eventSourceMessageReceived': {
          const r = find(params.requestId);
          if (!r) return [];
          r.messages += 1;
          if (!sse || !wanted(r)) return [];
          return [entry('sse', r, { event: params.eventName || 'message', data: params.data ?? '' })];
        }

        case 'Network.webSocketCreated': {
          const r = open(params.requestId, {
            url: params.url ?? '',
            method: 'WS',
            type: 'WebSocket',
            startedAt: since(),
          });
          return wanted(r) ? [entry('ws-open', r)] : [];
        }

        case 'Network.webSocketFrameSent':
        case 'Network.webSocketFrameReceived': {
          const r = find(params.requestId);
          if (!r) return [];
          r.messages += 1;
          if (!sse || !wanted(r)) return [];
          const data = params.response?.payloadData ?? '';
          return [entry(method.endsWith('Sent') ? 'ws-out' : 'ws-in', r, { data })];
        }

        case 'Network.webSocketClosed': {
          const r = find(params.requestId);
          if (!r) return [];
          r.endedAt = since();
          return wanted(r) ? [entry('ws-close', r)] : [];
        }

        default:
          return [];
      }
    },

    /** Everything seen, in the order it started. */
    records() {
      return order.slice();
    },

    /**
     * What happened, once.
     *
     * A request with no end is **open**, not missing: a stream held for four
     * minutes is the ordinary case here and the thing most worth naming.
     */
    summary() {
      const shown = order.filter(wanted);
      const failed = shown.filter((r) => r.error && r.error !== 'canceled');
      return {
        ms: since(),
        requests: shown.length,
        hidden,
        ok: shown.filter((r) => r.endedAt !== null && !r.error).length,
        failed,
        canceled: shown.filter((r) => r.error === 'canceled').length,
        open: shown.filter((r) => r.endedAt === null),
        bytes: shown.reduce((sum, r) => sum + r.size, 0),
        messages: shown.reduce((sum, r) => sum + r.messages, 0),
      };
    },
  };
}

/** A payload on one line, short enough to read beside the others. */
function oneLine(data, max = 120) {
  const text = String(data ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** One entry as a line of terminal output. */
export function formatEntry(e) {
  const at = `${(e.at / 1000).toFixed(2)}s`.padStart(8);
  const short = shortUrl(e.url);
  switch (e.phase) {
    case 'start':
      return `${at}  ->  ${(e.method || '').padEnd(6)} ${short}`;
    case 'end':
      return `${at}  <-  ${String(e.status ?? '').padEnd(4)} ${took(e.ms).padStart(6)}  ${bytes(e.size).padStart(8)}  ${(e.mime || e.type || '').padEnd(24)} ${short}`;
    case 'redirect':
      return `${at}  =>  ${String(e.status ?? '').padEnd(4)} ${took(e.ms).padStart(6)}  redirected             ${short}`;
    case 'fail':
      return `${at}  XX  ${e.error} after ${took(e.ms)}  ${short}`;
    case 'canceled':
      return `${at}  --  canceled after ${took(e.ms)}  ${short}`;
    case 'sse':
      return `${at}   .  ${e.event}  ${oneLine(e.data)}`;
    case 'ws-open':
      return `${at}  ws  open  ${short}`;
    case 'ws-out':
      return `${at}  w>  ${oneLine(e.data)}`;
    case 'ws-in':
      return `${at}  w<  ${oneLine(e.data)}`;
    case 'ws-close':
      return `${at}  ws  closed after ${took(e.ms)}  ${short}`;
    default:
      return `${at}   ?  ${e.phase}`;
  }
}

/** How many still-open requests the summary names before it starts counting. */
const OPEN_LISTED = 8;

/** The summary, as the lines to print under a watch. */
export function formatSummary(s) {
  const lines = [
    '',
    `${s.requests} requests in ${took(s.ms)} · ${s.ok} finished · ${s.failed.length} failed`
    + `${s.canceled ? ` · ${s.canceled} canceled` : ''}`
    + `${s.open.length ? ` · ${s.open.length} still open` : ''}`
    + ` · ${bytes(s.bytes)}${s.messages ? ` · ${s.messages} stream messages` : ''}`
    + `${s.hidden ? ` · ${s.hidden} hidden by the filter` : ''}`,
  ];
  for (const r of s.failed) lines.push(`  XX ${r.error}  ${shortUrl(r.url)}`);
  // Longest held first, and only the first few. A real page keeps a dozen
  // keepalive fetches open at all times — measured, on chatgpt.com/library —
  // and a summary that lists every one of them buries the stream you were
  // watching for under beacons nobody asked about.
  const held = s.open.slice().sort((a, b) => a.startedAt - b.startedAt);
  for (const r of held.slice(0, OPEN_LISTED)) {
    const stream = r.messages ? `, ${r.messages} messages` : '';
    lines.push(`  .. open ${took(s.ms - r.startedAt)}  ${r.mime || r.type || 'pending'}${stream}  ${shortUrl(r.url)}`);
  }
  if (held.length > OPEN_LISTED) lines.push(`  .. and ${held.length - OPEN_LISTED} more still open`);
  return lines;
}

/**
 * Attach to a target and report its traffic until the time is up.
 *
 * Any target type, not only a page: the extension's own service worker is
 * where AIDA's SSE stream to the agent lives, and watching that is half the
 * reason to have this at all.
 */
export async function watchNetwork(match, {
  seconds = 30,
  filter = null,
  sse = false,
  json = false,
  out = console.log,
} = {}) {
  const session = await CdpSession.connect(await browserSocketUrl());
  const target = await pickTarget(session, match, { types: ['page', 'service_worker', 'worker', 'other'] });
  const { sessionId } = await session.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  });

  const log = createNetworkLog({
    filter,
    sse,
    // Fire and forget. A body Chrome will not forward — one already finished,
    // one from a request it has dropped — is a stream we do not get to read,
    // not a reason to stop watching everything else.
    onStreamable: (requestId) => {
      session.send('Network.streamResourceContent', { requestId }, sessionId).catch(() => {});
    },
  });
  const show = (entries) => {
    for (const e of entries) out(json ? JSON.stringify(e) : formatEntry(e));
  };
  for (const method of [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.dataReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Network.eventSourceMessageReceived',
    'Network.webSocketCreated',
    'Network.webSocketFrameSent',
    'Network.webSocketFrameReceived',
    'Network.webSocketClosed',
  ]) {
    session.on(method, (params) => show(log.apply(method, params)));
  }

  // `maxTotalBufferSize` is Chrome's own, for bodies we never ask for. Left at
  // its default deliberately: raising it would make the browser hold megabytes
  // of response body per tab for the sake of a watcher that prints sizes.
  await session.send('Network.enable', {}, sessionId);

  if (!json) {
    const where = target.title ? `${target.title} — ${target.url}` : target.url;
    out(`watching ${target.type} ${shortUrl(where, 90)}`);
    out(`${seconds ? `${seconds}s` : 'until Ctrl-C'}${filter ? `, urls containing "${filter}"` : ''}${sse ? ', stream messages shown' : ''}\n`);
  }

  let stop;
  const stopped = new Promise((resolve) => { stop = resolve; });
  const onSignal = () => stop('interrupted');
  process.once('SIGINT', onSignal);
  const timer = seconds > 0 ? setTimeout(() => stop('elapsed'), seconds * 1000) : null;
  const why = await stopped;
  if (timer) clearTimeout(timer);
  process.off('SIGINT', onSignal);

  try {
    await session.send('Network.disable', {}, sessionId);
    await session.send('Target.detachFromTarget', { sessionId });
  } catch {
    // The page can go away underneath a watch — that is an ordinary end to
    // one, and the summary below is still worth printing.
  }
  session.close();

  const summary = log.summary();
  if (json) out(JSON.stringify({ summary: { ...summary, failed: summary.failed.length, open: summary.open.length }, why }));
  else for (const line of formatSummary(summary)) out(line);
  return summary;
}

/* ---------- CLI ---------- */

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cdp.mjs')) {
  const argv = process.argv.slice(2);
  // Pulled out wherever it appears, so `--port` can follow the expression
  // without being mistaken for part of it.
  const at = argv.findIndex((a) => a === '--port');
  if (at !== -1) {
    setPort(argv[at + 1]);
    argv.splice(at, 2);
  }
  const [command, ...rest] = argv;

  if (command === 'targets') {
    const targets = await allTargets();
    // Only pages can be probed, and only when asked: `targets --active` keeps
    // the plain listing free of script execution in every open tab.
    const wanted = rest.includes('--active');
    const activity = wanted ? await pagesWithActivity() : [];
    const byId = new Map(activity.map((p) => [p.targetId, p]));

    console.log(`${targets.length} targets${wanted ? '   (* frontmost in its window, > has focus)' : ''}\n`);
    for (const t of targets) {
      const state = byId.get(t.targetId);
      const mark = wanted
        ? `${state?.visible ? '*' : ' '}${state?.focused ? '>' : ' '} `
        : '';
      console.log(`  ${mark}${t.type.padEnd(16)} ${(t.title || '').slice(0, 34).padEnd(36)} ${(t.url || '').slice(0, 70)}`);
    }
  } else if (command === 'active') {
    // One line per browser window. A page with no window id — the side panel,
    // devtools — is not a tab and is left out, however visible it is.
    const pages = await pagesWithActivity();
    const front = pages.filter((p) => p.visible && p.windowId !== null);
    if (front.length === 0) {
      console.log('no active tab found (is a browser window open?)');
    }
    for (const p of front) {
      console.log(`window ${p.windowId}${p.focused ? ' (focused)' : ''}\n  ${p.title}\n  ${p.url}\n`);
    }
  } else if (command === 'eval') {
    console.log(JSON.stringify(await evaluateIn(rest[0], rest.slice(1).join(' ')), null, 2));
  } else if (command === 'network') {
    // Flags pulled out the same way `--port` is, so they can follow the match
    // in any order. `--seconds 0` means until Ctrl-C, which is the right
    // default for watching a person do something rather than a script.
    const flag = (name) => {
      const i = rest.indexOf(name);
      if (i === -1) return null;
      const value = rest[i + 1];
      rest.splice(i, 2);
      return value;
    };
    const has = (name) => {
      const i = rest.indexOf(name);
      if (i === -1) return false;
      rest.splice(i, 1);
      return true;
    };
    const sse = has('--sse');
    const json = has('--json');
    const filter = flag('--filter');
    const secondsFlag = flag('--seconds');
    const seconds = secondsFlag === null ? 30 : Number(secondsFlag);
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`bad --seconds: ${secondsFlag}`);
    const [match] = rest;
    if (!match) throw new Error('network needs a url or title substring to watch');
    const summary = await watchNetwork(match, { seconds, filter, sse, json });
    // A failure in the page is a failure of the watch: a script that greps this
    // output should not have to parse it to find out nothing loaded.
    process.exitCode = summary.failed.length ? 1 : 0;
  } else {
    console.log([
      'usage:',
      '  cdp.mjs targets [--active]           list targets, optionally marking the frontmost',
      '  cdp.mjs active                       the active tab of each browser window',
      '  cdp.mjs eval <url-substring> "<js>"  evaluate in a page (prefers the active match)',
      '  cdp.mjs network <url-substring>      watch a target\'s requests, streams and failures',
      '      --seconds N   how long to watch; 0 waits for Ctrl-C (default 30)',
      '      --filter S    only urls containing S',
      '      --sse         print each server-sent event and websocket frame',
      '      --json        one json object per line, then a summary object',
      '',
      'every command takes --port <n> to choose the browser (default 19222)',
    ].join('\n'));
  }
}
