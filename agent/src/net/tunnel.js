import { connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { lookup as dnsLookup } from 'node:dns/promises';

import { hostPort } from './addresses.js';

/**
 * Connections through a proxy (D588): an HTTP `CONNECT` client and a SOCKS5
 * client, shared by Outgoing's SOCKS dispatcher and Incoming's chained
 * upstream; and the SOCKS5 parts Incoming's server reads and answers with.
 * No login is offered or sent, on either side.
 */

/** A proxy failure said as what it was, never a bare `fetch failed`. */
export class ProxyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProxyError';
    this.code = code;
  }
}

const SOCKS_REPLIES = {
  1: 'general failure',
  2: 'not allowed by its rules',
  3: 'network unreachable',
  4: 'host unreachable',
  5: 'connection refused',
  6: 'TTL expired',
  7: 'command not supported',
  8: 'address type not supported',
};

/**
 * Bytes read off a socket a few at a time, for a handshake. `release()`
 * stops reading and puts back what was read past the handshake, so the
 * socket carries on from exactly there.
 */
export function byteReader(socket) {
  let buf = Buffer.alloc(0);
  let want = null;
  let failed = null;
  const settle = () => {
    if (!want) return;
    if (failed) { const w = want; want = null; w.reject(failed); return; }
    if (want.until) {
      const at = buf.indexOf(want.until);
      if (at < 0) {
        if (buf.length > want.max) { const w = want; want = null; w.reject(new ProxyError('proxy_bad_answer', 'The answer was too long.')); }
        return;
      }
      const out = buf.subarray(0, at + want.until.length);
      buf = buf.subarray(at + want.until.length);
      const w = want; want = null; w.resolve(out);
      return;
    }
    if (buf.length < want.n) return;
    const out = Buffer.from(buf.subarray(0, want.n));
    if (!want.peek) buf = buf.subarray(want.n);
    const w = want; want = null; w.resolve(out);
  };
  const onData = (chunk) => { buf = Buffer.concat([buf, chunk]); settle(); };
  const onEnd = () => { failed ??= new ProxyError('proxy_closed', 'The connection closed during the handshake.'); settle(); };
  const onError = (err) => { failed ??= err; settle(); };
  socket.on('data', onData);
  socket.on('end', onEnd);
  socket.on('close', onEnd);
  socket.on('error', onError);
  return {
    read: (n) => new Promise((resolve, reject) => { want = { n, resolve, reject }; settle(); }),
    /** The next `n` bytes, left to be read. */
    peek: (n) => new Promise((resolve, reject) => { want = { n, peek: true, resolve, reject }; settle(); }),
    readUntil: (until, max = 64 * 1024) => new Promise((resolve, reject) => { want = { until: Buffer.from(until), max, resolve, reject }; settle(); }),
    release() {
      socket.pause();
      socket.off('data', onData);
      socket.off('end', onEnd);
      socket.off('close', onEnd);
      socket.off('error', onError);
      if (buf.length) socket.unshift(buf);
      buf = Buffer.alloc(0);
    },
  };
}

/** The SOCKS5 address of a host: IPv4, IPv6 or a name. */
export function socksAddress(host) {
  const v = isIP(host);
  if (v === 4) return Buffer.from([0x01, ...host.split('.').map(Number)]);
  if (v === 6) {
    const full = expandV6(host);
    return Buffer.concat([Buffer.from([0x04]), Buffer.from(full.map((h) => [h >> 8, h & 0xff]).flat())]);
  }
  const name = Buffer.from(host, 'utf8');
  if (name.length > 255) throw new ProxyError('proxy_bad_target', 'The host name is too long for SOCKS5.');
  return Buffer.concat([Buffer.from([0x03, name.length]), name]);
}

function expandV6(ip) {
  const [head, tail] = ip.includes('::') ? ip.split('::') : [ip, null];
  const parse = (s) => (s ? s.split(':').map((h) => parseInt(h, 16)) : []);
  const a = parse(head);
  const b = tail === null ? [] : parse(tail);
  const fill = tail === null ? [] : Array(8 - a.length - b.length).fill(0);
  return [...a, ...fill, ...b];
}

function v6String(bytes) {
  const parts = [];
  for (let i = 0; i < 16; i += 2) parts.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return parts.join(':');
}

const portBytes = (port) => Buffer.from([(port >> 8) & 0xff, port & 0xff]);

/** Open a TCP (or, for `https:`, TLS) connection to a proxy. */
function reachProxy(proxy, { timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const options = { host: proxy.host, port: proxy.port };
    const socket = proxy.kind === 'https'
      ? tlsConnect({ ...options, servername: isIP(proxy.host) ? undefined : proxy.host, ALPNProtocols: ['http/1.1'] })
      : netConnect(options);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new ProxyError('proxy_unreachable', `Could not reach the proxy at ${hostPort(proxy.host, proxy.port)}: it did not answer.`));
    }, timeoutMs);
    socket.once(proxy.kind === 'https' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(reachError(proxy, err));
    });
  });
}

/** A failure to reach the proxy, in words (D588), macOS' Local Network refusal included. */
export function reachError(proxy, err) {
  const at = hostPort(proxy.host, proxy.port);
  if (err?.code === 'EHOSTUNREACH' && process.platform === 'darwin') {
    return new ProxyError('proxy_local_network', `Could not reach the proxy at ${at}: macOS kept AIDA off the local network. System Settings → Privacy & Security → Local Network → turn on the app that started AIDA (Terminal).`);
  }
  const why = { ECONNREFUSED: 'nothing is listening there', ETIMEDOUT: 'it did not answer', EHOSTUNREACH: 'no route to it', ENOTFOUND: 'its name was not found', ECONNRESET: 'it closed the connection' }[err?.code];
  return new ProxyError('proxy_unreachable', `Could not reach the proxy at ${at}${why ? `: ${why}` : ''}${err?.code && !why ? ` (${err.code})` : ''}.`);
}

/** The SOCKS5 handshake as a client, on an open socket: "no login" only, then `CONNECT`. */
export async function socksHandshake(socket, { host, port, proxy }) {
  const reader = byteReader(socket);
  try {
    socket.write(Buffer.from([0x05, 0x01, 0x00]));
    const [ver, method] = await reader.read(2);
    if (ver !== 0x05) throw new ProxyError('proxy_bad_answer', `The proxy at ${hostPort(proxy.host, proxy.port)} is not a SOCKS5 proxy.`);
    if (method === 0xff) throw new ProxyError('proxy_login', `The proxy at ${hostPort(proxy.host, proxy.port)} asks for a login, which AIDA does not send.`);
    if (method !== 0x00) throw new ProxyError('proxy_bad_answer', 'The proxy chose a method AIDA did not offer.');
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), socksAddress(host), portBytes(port)]));
    const [v2, rep, , atyp] = await reader.read(4);
    if (v2 !== 0x05) throw new ProxyError('proxy_bad_answer', 'The proxy answered out of turn.');
    const rest = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : (await reader.read(1))[0];
    await reader.read(rest + 2);
    if (rep !== 0x00) {
      throw new ProxyError('proxy_refused', `The proxy could not connect to ${hostPort(host, port)}: ${SOCKS_REPLIES[rep] ?? `code ${rep}`}.`);
    }
    reader.release();
    return socket;
  } catch (err) {
    reader.release();
    socket.destroy();
    throw err;
  }
}

/** An HTTP `CONNECT` tunnel through an HTTP or HTTPS proxy. */
export async function connectHandshake(socket, { host, port, proxy }) {
  const reader = byteReader(socket);
  try {
    const target = hostPort(host, port);
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    const head = (await reader.readUntil('\r\n\r\n')).toString('latin1');
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]);
    if (status === 407) throw new ProxyError('proxy_login', `The proxy at ${hostPort(proxy.host, proxy.port)} asks for a login, which AIDA does not send.`);
    if (status !== 200) throw new ProxyError('proxy_refused', `The proxy would not connect to ${target}${status ? ` (${status})` : ''}.`);
    reader.release();
    return socket;
  } catch (err) {
    reader.release();
    socket.destroy();
    throw err;
  }
}

/**
 * A connection to `host:port` through `proxy` (`{ kind, host, port }`):
 * `http`/`https` by `CONNECT`, `socks5` with the name resolved here
 * (`lookup`), `socks5h` with the name sent to the proxy.
 */
export async function openThrough(proxy, { host, port, lookup = dnsLookup }) {
  let target = host;
  if (proxy.kind === 'socks5' && !isIP(host)) {
    try {
      target = (await lookup(host)).address;
    } catch {
      throw new ProxyError('proxy_bad_target', `${host} was not found on this PC (SOCKS5 resolves names here; SOCKS5 with names by the proxy sends the name).`);
    }
  }
  const socket = await reachProxy(proxy);
  if (proxy.kind === 'socks5' || proxy.kind === 'socks5h') return socksHandshake(socket, { host: target, port, proxy });
  return connectHandshake(socket, { host: target, port, proxy });
}

/** TLS over a tunnel, for an `https:` target. */
export function tlsOver(socket, servername) {
  return new Promise((resolve, reject) => {
    const secure = tlsConnect({ socket, servername: isIP(servername) ? undefined : servername, ALPNProtocols: ['http/1.1'] });
    secure.once('secureConnect', () => resolve(secure));
    secure.once('error', reject);
  });
}

/* ---------- the server side, for Incoming ---------- */

/**
 * Read a SOCKS5 client's greeting and request. Answers `{ host, port }`,
 * or throws after answering the refusal itself: a client offering no "no
 * login" method, or a command other than `CONNECT`.
 */
export async function readSocksRequest(socket, reader) {
  const [ver, count] = await reader.read(2);
  if (ver !== 0x05) throw new ProxyError('socks_version', 'Not SOCKS5.');
  const methods = await reader.read(count);
  if (!methods.includes(0x00)) {
    socket.end(Buffer.from([0x05, 0xff]));
    throw new ProxyError('socks_login', 'The client offered only a login.');
  }
  socket.write(Buffer.from([0x05, 0x00]));
  const [v2, cmd, , atyp] = await reader.read(4);
  if (v2 !== 0x05) throw new ProxyError('socks_version', 'Not SOCKS5.');
  let host;
  if (atyp === 0x01) host = [...(await reader.read(4))].join('.');
  else if (atyp === 0x04) host = v6String(await reader.read(16));
  else if (atyp === 0x03) host = (await reader.read((await reader.read(1))[0])).toString('utf8');
  else {
    socket.end(socksReply(8));
    throw new ProxyError('socks_atyp', 'Address type not supported.');
  }
  const [hi, lo] = await reader.read(2);
  const port = (hi << 8) | lo;
  if (cmd !== 0x01) {
    socket.end(socksReply(7));
    throw new ProxyError('socks_command', cmd === 0x02 ? 'BIND is refused.' : cmd === 0x03 ? 'UDP ASSOCIATE is refused.' : 'Unknown command.');
  }
  return { host, port };
}

/** A SOCKS5 reply: `rep` 0 for connected; the bound address left as 0.0.0.0:0. */
export function socksReply(rep) {
  return Buffer.from([0x05, rep, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
}
