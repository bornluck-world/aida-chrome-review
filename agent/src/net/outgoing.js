import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';
import { lookup as dnsLookup } from 'node:dns/promises';

import { DEFAULT_NO_PROXY, hostPort, noProxyEnv, noProxyTest } from './addresses.js';
import { ProxyError, openThrough, tlsOver } from './tunnel.js';

/**
 * Outgoing (D588): AIDA's own requests through a proxy, off by default.
 *
 * One small wrapper sits in `globalThis.fetch` from the agent's start and
 * passes each call to the `fetch` of the moment: Node's own while Outgoing
 * is off, undici's own (a dependency, one version whatever Node is
 * installed) with a proxy dispatcher while it is on. A client that kept a
 * reference to `fetch` when it was built holds the wrapper, so a change
 * reaches it too. A request already streaming finishes where it started.
 *
 * The proxy variables are never set on the agent itself: agy and, with
 * their box ticked, shell commands get them as they start (`proxyEnv`).
 */

export const KINDS = ['http', 'https', 'socks5', 'socks5h'];

/** Outgoing as it starts: off, nothing typed, the No-proxy list, shell commands left alone. */
export const OUT_DEFAULTS = Object.freeze({ on: false, kind: 'socks5h', host: '', port: 8788, noProxy: DEFAULT_NO_PROXY, shell: false });

const state = {
  nodeFetch: null,
  settings: { ...OUT_DEFAULTS },
  dispatcher: null,
  bypass: noProxyTest(DEFAULT_NO_PROXY),
  lookup: dnsLookup,
};

/** The proxy's URL, as `HTTPS_PROXY` and undici take it. */
export function proxyUrl(settings = state.settings, { forGo = false } = {}) {
  if (!settings?.host) return null;
  const scheme = settings.kind === 'socks5h' && forGo ? 'socks5' : settings.kind;
  return `${scheme}://${hostPort(settings.host, settings.port)}`;
}

/** A failed request said as the proxy's failure (D588), when it was one. */
function said(err, settings = state.settings) {
  // undici wraps what the proxy said a level or two down ("Request was cancelled." over it).
  const chain = [];
  for (let e = err, i = 0; e && i < 6; e = e.cause, i += 1) chain.push(e);
  const cause = chain.find((e) => e instanceof ProxyError || /Proxy response \(\d{3}\)/.test(String(e?.message ?? '')) || e?.code) ?? err?.cause;
  const proxyCause = chain.find((e) => e instanceof ProxyError) ?? null;
  if (proxyCause) {
    const e = new TypeError(`fetch failed: ${proxyCause.message}`, { cause: proxyCause });
    e.code = proxyCause.code;
    return e;
  }
  const text = String(cause?.message ?? err?.message ?? '');
  const status = /Proxy response \((\d{3})\)/.exec(text)?.[1];
  const at = hostPort(settings.host, settings.port);
  if (status === '407') {
    const e = new TypeError(`fetch failed: the proxy at ${at} asks for a login, which AIDA does not send.`, { cause });
    e.code = 'proxy_login';
    return e;
  }
  if (status) {
    const e = new TypeError(`fetch failed: the proxy at ${at} refused the connection (${status}).`, { cause });
    e.code = 'proxy_refused';
    return e;
  }
  if (['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause?.code) && settings.on !== false) {
    const e = new TypeError(`fetch failed: could not reach the proxy at ${at} (${cause.code}).`, { cause });
    e.code = 'proxy_unreachable';
    return e;
  }
  return err;
}

/** A Request from Node's own `fetch` handed to undici's, which knows only its own. */
function asUndici(input, init) {
  if (typeof input === 'string' || input instanceof URL) return [input, init];
  if (input && typeof input === 'object' && typeof input.url === 'string') {
    const from = {
      method: input.method,
      headers: input.headers,
      signal: input.signal,
      redirect: input.redirect,
      ...(input.body ? { body: input.body, duplex: 'half' } : {}),
    };
    return [input.url, { ...from, ...(init ?? {}) }];
  }
  return [input, init];
}

function hostOf(input) {
  try {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input?.url);
    return url.hostname;
  } catch {
    return null;
  }
}

/** The `fetch` every caller holds. */
async function aidaFetch(input, init) {
  const { settings, dispatcher } = state;
  if (!settings.on || !dispatcher) return state.nodeFetch(input, init);
  const host = hostOf(input);
  if (!host || state.bypass(host)) return state.nodeFetch(input, init);
  const [url, options] = asUndici(input, init);
  try {
    return await undiciFetch(url, { ...(options ?? {}), dispatcher });
  } catch (err) {
    throw said(err);
  }
}

/**
 * Put the wrapper in `globalThis.fetch`, once a process. Node's own `fetch`
 * is the one it found then; a `fetch` put there later (a test's stand-in)
 * is left as it is, and never taken for Node's own, which would have the
 * two call each other.
 */
export function installFetch() {
  if (state.nodeFetch) return;
  state.nodeFetch = globalThis.fetch.bind(globalThis);
  aidaFetch.aidaProxy = true;
  globalThis.fetch = aidaFetch;
}

/** A dispatcher for these settings: undici's `ProxyAgent` for HTTP and HTTPS, an `Agent` dialling through SOCKS5. */
export function dispatcherFor(settings, { lookup = state.lookup } = {}) {
  if (!settings?.host) return null;
  if (settings.kind === 'http' || settings.kind === 'https') return new ProxyAgent({ uri: proxyUrl(settings) });
  const proxy = { kind: settings.kind, host: settings.host, port: settings.port };
  return new Agent({
    connect(opts, callback) {
      let done = false;
      const once = (err, socket) => { if (!done) { done = true; callback(err, socket); } };
      const https = opts.protocol === 'https:';
      const port = Number(opts.port) || (https ? 443 : 80);
      openThrough(proxy, { host: opts.hostname, port, lookup })
        .then((socket) => (https ? tlsOver(socket, opts.servername || opts.hostname) : socket))
        .then((socket) => once(null, socket), (err) => once(err));
    },
  });
}

/**
 * Put Outgoing's settings into effect at once. The old dispatcher is closed
 * gracefully, so a request already streaming finishes where it started.
 */
export function applyOutgoing(settings) {
  const next = { ...OUT_DEFAULTS, ...(settings ?? {}) };
  const old = state.dispatcher;
  state.settings = next;
  state.bypass = noProxyTest(next.noProxy);
  state.dispatcher = next.on ? dispatcherFor(next) : null;
  if (old) old.close().catch(() => {});
  return next;
}

export function outgoingSettings() {
  return { ...state.settings };
}

/** For tests: names resolved by a stand-in (SOCKS5's own lookup). */
export function setLookup(lookup) {
  state.lookup = lookup ?? dnsLookup;
}

const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];

/**
 * The environment a program the agent starts gets (D588). With Outgoing
 * off, as it is: a proxy this PC sets stays. With it on, `agy` gets
 * `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` in Go's form (`socks5://` for
 * SOCKS, which Go resolves at the proxy); a shell command gets those and
 * `ALL_PROXY` only with "Also for commands it runs" ticked. Windows'
 * environment is one case, so its every spelling is replaced by one.
 */
export function proxyEnv(kind, base = process.env, { settings = state.settings, platform = process.platform } = {}) {
  const env = { ...(base ?? {}) };
  if (!settings?.on || !settings.host) return base;
  if (kind === 'shell' && settings.shell !== true) return base;
  if (kind !== 'shell' && kind !== 'agy') return base;
  const url = proxyUrl(settings, { forGo: kind === 'agy' });
  const values = { HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: noProxyEnv(settings.noProxy) };
  if (kind === 'shell') values.ALL_PROXY = url;
  for (const key of Object.keys(env)) {
    if (PROXY_KEYS.includes(key.toUpperCase())) delete env[key];
  }
  for (const [k, v] of Object.entries(values)) {
    env[k] = v;
    if (platform !== 'win32') env[k.toLowerCase()] = v;
  }
  return env;
}

/** The proxy variables this PC sets itself, for the page to say (names and values; no secrets are expected there). */
export function systemProxyVars(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (PROXY_KEYS.includes(k.toUpperCase()) && v) out[k] = v;
  }
  return out;
}

/**
 * Check (D588): one request through the proxy, `https://www.google.com/generate_204`
 * unless a test names another, answering `{ ok, status, ms }` or `{ ok: false, error, ms }`.
 * Made only when pressed.
 */
export async function checkOutgoing(settings = state.settings, { url = 'https://www.google.com/generate_204', timeoutMs = 15_000, lookup = state.lookup } = {}) {
  const started = Date.now();
  if (!settings?.host) return { ok: false, error: 'No proxy address yet.', ms: 0 };
  const dispatcher = dispatcherFor(settings, { lookup });
  try {
    const res = await undiciFetch(url, { dispatcher, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    await res.arrayBuffer().catch(() => {});
    return { ok: res.status < 500, status: res.status, ms: Date.now() - started };
  } catch (err) {
    const e = said(err, settings);
    const why = e?.cause instanceof ProxyError ? e.cause.message : (String(e?.message ?? 'failed').replace(/^fetch failed: ?/, '') || 'failed');
    return { ok: false, error: err?.name === 'TimeoutError' ? `No answer within ${Math.round(timeoutMs / 1000)} s.` : why, ms: Date.now() - started };
  } finally {
    dispatcher.close().catch(() => {});
  }
}
