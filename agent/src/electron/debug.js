import { WebSocket, WebSocketServer } from 'ws';

import { isLoopback } from '../middleware/remote.js';
import { isSameOrigin } from '../middleware/origin.js';
import { log } from '../logger.js';
import { readApps } from './apps.js';

/**
 * An app's DevTools over the LAN and Tailscale (D503).
 *
 * An Electron app (or Chrome) started with `--remote-debugging-port` answers
 * DevTools on that port, on 127.0.0.1 only. A browser on another machine can
 * reach neither the port nor a `devtools://` link, so the agent stands in:
 *
 *   - `/electron/<port>` lists the app's windows, each with Open DevTools;
 *   - `/electron/<port>/devtools/…` is the app's own DevTools, fetched from
 *     its port, so it matches its Chromium;
 *   - the WebSocket `/electron/<port>/devtools/page/<id>` is passed through
 *     to `ws://127.0.0.1:<port>/devtools/page/<id>`.
 *
 * Whoever opens DevTools on an app can run code in its windows, and in a
 * VS Code-style app that reaches its terminal and files. So: only the ports
 * listed in Manage → Debugging Ports (D505), only behind the web
 * panel's login, only 127.0.0.1 upstream, and only `/json/version`,
 * `/json/list` and `/devtools/*` on it — never a host or a path from the URL.
 */

export const ELECTRON_PREFIX = '/electron';
/** `/electron/<port>/devtools/page/<id>`: the one socket passed through. */
export const SOCKET_PATH = /^\/electron\/(\d{1,5})\/devtools\/page\/([A-Za-z0-9._-]{1,128})$/;
/** A DevTools file under `/devtools/`: plain names, no `..`, no query. */
const FILE_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
/** The DevTools pages a target is opened in, as its own link names them. */
export const FRONTEND_PAGES = new Set(['inspector.html', 'js_app.html', 'worker_app.html', 'devtools_app.html']);
/** CDP messages carry screenshots and heap snapshots. */
const MAX_PAYLOAD = 512 * 1024 * 1024;
const PROBE_MS = 2_000;
const FILE_MS = 15_000;

/** A port number, or null. */
export function portOf(value) {
  const n = typeof value === 'number' ? value : (/^\d{1,5}$/.test(String(value ?? '')) ? Number(value) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

/** The ports listed, as a sorted list with no repeats, never the agent's own. */
export function normalizePorts(list, ownPort = null) {
  const out = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    const p = portOf(v);
    if (p && p !== ownPort) out.add(p);
  }
  return [...out].sort((a, b) => a - b);
}

/** The ports added in Manage → Debugging Ports (`.aida/debugging-ports.json`, D505). */
export function allowedPorts(ctx) {
  return normalizePorts(readApps(ctx.config.home).map((a) => a.port), ctx.config.port);
}

export function portAllowed(ctx, port) {
  return port !== null && allowedPorts(ctx).includes(port);
}

const upstream = (port, path) => `http://127.0.0.1:${port}${path}`;

async function getJson(port, path) {
  const res = await fetch(upstream(port, path), { signal: AbortSignal.timeout(PROBE_MS), redirect: 'manual' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * What `/json/version` says, read into names: `{ app, electron, chrome }`.
 * The app is the User-Agent's own product (`Antigravity/1.107.0`), the one
 * that is not a browser engine's.
 */
export function describeVersion(version) {
  const ua = String(version?.['User-Agent'] ?? '');
  const tokens = [...ua.matchAll(/([A-Za-z][A-Za-z0-9 ._-]*?)\/([0-9][0-9A-Za-z.+-]*)/g)].map((m) => [m[1].trim(), m[2]]);
  const engine = new Set(['Mozilla', 'AppleWebKit', 'Chrome', 'HeadlessChrome', 'Safari', 'Electron', 'Gecko', 'KHTML']);
  const app = tokens.find(([name]) => !engine.has(name));
  const electron = tokens.find(([name]) => name === 'Electron')?.[1] ?? null;
  const chrome = /(?:Headless)?Chrome\/([0-9.]+)/.exec(String(version?.Browser ?? ''))?.[1]
    ?? tokens.find(([name]) => name === 'Chrome')?.[1] ?? null;
  return { app: app ? `${app[0]} ${app[1]}` : (electron ? 'Electron app' : 'Chrome'), electron, chrome };
}

/** One port as Manage lists it: whether something answers, what it is, how many windows. */
export async function probePort(port) {
  try {
    const version = await getJson(port, '/json/version');
    if (typeof version?.webSocketDebuggerUrl !== 'string') return { port, ok: false, detail: 'It answers, but not as a debug port.' };
    let targets = null;
    try {
      const list = await getJson(port, '/json/list');
      targets = Array.isArray(list) ? list.filter((t) => t?.type === 'page').length : null;
    } catch { /* the version is enough to say it is there */ }
    return { port, ok: true, ...describeVersion(version), pages: targets };
  } catch (err) {
    return { port, ok: false, detail: err?.name === 'TimeoutError' ? 'It did not answer in time.' : 'Nothing answers on this port.' };
  }
}

/** The app's windows, from `/json/list`, each with the DevTools page it opens in. */
export async function listTargets(port) {
  const list = await getJson(port, '/json/list');
  return (Array.isArray(list) ? list : [])
    .filter((t) => typeof t?.id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(t.id) && typeof t.webSocketDebuggerUrl === 'string')
    .map((t) => {
      const named = /\/([a-z_]+\.html)(?:\?|$)/.exec(String(t.devtoolsFrontendUrl ?? ''))?.[1];
      return {
        id: t.id,
        type: String(t.type ?? 'other'),
        title: String(t.title ?? ''),
        url: String(t.url ?? ''),
        page: FRONTEND_PAGES.has(named) ? named : 'inspector.html',
      };
    });
}

/** A DevTools file's path under `/devtools/`, or null for anything else. */
export function devtoolsFile(rest) {
  const path = String(rest ?? '');
  if (!FILE_PATH.test(path) || path.split('/').some((s) => s === '.' || s === '..')) return null;
  return path;
}

/** A DevTools file from the app's own port: `{ status, type, body }`. */
export async function fetchFile(port, file) {
  const res = await fetch(upstream(port, `/devtools/${file}`), { signal: AbortSignal.timeout(FILE_MS), redirect: 'manual' });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type') || 'application/octet-stream', body };
}

/** A close code that may be sent on: 1005, 1006 and 1015 are only ever received. */
function sendable(code) {
  return Number.isInteger(code) && ((code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999))
    ? code
    : 1000;
}

/**
 * The socket half. An upgrade never enters Express, so the checks the routes
 * get from `remoteGuard` are made here, and stricter: the browser's `Origin`
 * must be this agent's own address (the DevTools page it serves), and the web
 * panel's session must ride on the handshake. A token is no use: the
 * DevTools page cannot send one.
 */
export function createElectronSockets(ctx, { peerAddress = (req) => req.socket.remoteAddress } = {}) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_PAYLOAD });
  let open = 0;

  function admit(req, path) {
    const m = SOCKET_PATH.exec(path);
    if (!m) return { status: 404, error: 'not_found' };
    const origin = req.headers.origin ?? '';
    const shim = { get: (name) => req.headers[String(name).toLowerCase()] };
    if (!origin || !isSameOrigin(shim, origin)) return { status: 403, error: 'origin_not_allowed' };
    if (!ctx.web?.sessionFor?.(req)) return { status: 401, error: 'sign_in_required' };
    const port = portOf(m[1]);
    if (!portAllowed(ctx, port)) return { status: 403, error: 'port_not_allowed' };
    return { ok: true, port, id: m[2] };
  }

  function refuse(socket, status, error) {
    const line = { 401: '401 Unauthorized', 403: '403 Forbidden', 404: '404 Not Found', 502: '502 Bad Gateway' }[status] ?? '400 Bad Request';
    socket.write(`HTTP/1.1 ${line}\r\nConnection: close\r\nX-Aida-Error: ${error}\r\n\r\n`);
    socket.destroy();
  }

  /** Handle an upgrade under `/electron/`; true when it was ours. */
  function upgrade(req, socket, head, path) {
    if (!path.startsWith(`${ELECTRON_PREFIX}/`)) return false;
    const verdict = admit(req, path);
    const remote = !isLoopback(peerAddress(req));
    if (!verdict.ok) {
      log.warn('electron_socket_refused', { why: verdict.error, remote });
      refuse(socket, verdict.status, verdict.error);
      return true;
    }
    const { port, id } = verdict;
    // No `origin` is sent upstream: Chromium refuses a DevTools socket whose
    // Origin it was not told to allow, and this one is the agent's own.
    const up = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${id}`, {
      perMessageDeflate: false, maxPayload: MAX_PAYLOAD, handshakeTimeout: PROBE_MS * 2,
    });
    // Settled once: joined to the browser, or refused to it.
    let settled = false;
    let client = null;
    const fail = () => {
      if (settled) return;
      settled = true;
      log.warn('electron_socket_refused', { why: 'upstream_unreachable', port, remote });
      if (!socket.destroyed) refuse(socket, 502, 'upstream_unreachable');
    };
    // Kept for the socket's life: an error with no listener would end the agent.
    up.on('error', () => {
      if (!settled) fail();
      else client?.terminate();
    });
    up.once('unexpected-response', (_req, res) => {
      res.resume();
      fail();
      up.terminate();
    });
    // The browser gave up while the app was being reached.
    socket.once('close', () => { if (!settled) { settled = true; up.terminate(); } });
    up.once('open', () => {
      if (settled) return up.terminate();
      settled = true;
      wss.handleUpgrade(req, socket, head, (joined) => {
        client = joined;
        open += 1;
        log.info('electron_devtools_opened', { port, target: id, remote, open });
        client.on('message', (data, isBinary) => { if (up.readyState === WebSocket.OPEN) up.send(data, { binary: isBinary }); });
        up.on('message', (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }); });
        let closed = false;
        const end = (other, code, reason) => {
          if (!closed) {
            closed = true;
            open -= 1;
            log.info('electron_devtools_closed', { port, target: id, open });
          }
          if (other.readyState === WebSocket.OPEN) other.close(sendable(code), reason?.length <= 123 ? reason : undefined);
          else if (other.readyState === WebSocket.CONNECTING) other.terminate();
        };
        client.on('close', (code, reason) => end(up, code, reason));
        up.on('close', (code, reason) => end(client, code, reason));
        client.on('error', () => up.terminate());
      });
      return undefined;
    });
    return true;
  }

  return { upgrade, get open() { return open; } };
}
