import { createServer, connect as netConnect, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

import { buildList, hostPort, isThisMachine, onList, ownAddresses, plainIp } from './addresses.js';
import { ProxyError, byteReader, openThrough, readSocksRequest, socksReply } from './tunnel.js';

/**
 * Incoming (D588): this PC as a proxy for other PCs, HTTP and SOCKS5 on one
 * port (8788 by default), off until switched on. The first byte tells them
 * apart: `0x05` is SOCKS5, a letter is HTTP; SOCKS4 is refused.
 *
 * Who may use it is a whitelist (default `network`) and a blacklist, which
 * wins; anyone else is closed before a byte is read. No login. A target that
 * resolves to this machine (loopback, its own addresses, link-local,
 * unspecified) is refused, checked on the address connected to, so a DNS
 * answer cannot steer around it. Any port by default; unticked, 80 and 443.
 * 64 connections at once, 10 per client, an idle tunnel closed after 5
 * minutes. The last 50 connections are kept for the page: when, who, kind,
 * host:port, bytes each way, how it ended — never a path, header or body.
 */

export const IN_DEFAULTS = Object.freeze({ on: false, listen: '0.0.0.0', port: 8788, whitelist: ['network'], blacklist: [], anyPort: true });

export const LIMITS = Object.freeze({ total: 64, perClient: 10, idleMs: 5 * 60_000, recent: 50 });

const HOP_BY_HOP = new Set(['connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/**
 * @param {object} options
 * @param {(settings) => void} [options.onChange] the Recent list moved.
 * @param {() => object|null} [options.upstream] Outgoing's settings when on: connections go out through it.
 * @param {(host) => boolean} [options.bypass] Outgoing's No-proxy test.
 * @param {(host) => Promise<{address}>} [options.lookup] a seam for tests.
 * @param {(ip, port) => boolean} [options.thisMachine] a seam for tests.
 * @param {object} [options.log]
 */
export function createIncoming({ onChange = () => {}, upstream = () => null, bypass = () => false, lookup = dnsLookup, thisMachine = null, log = null, limits = LIMITS } = {}) {
  let settings = { ...IN_DEFAULTS };
  let lists = { white: buildList(settings.whitelist).list, black: buildList(settings.blacklist).list };
  let server = null;
  let listening = null;
  let listenError = null;
  const open = new Set();
  const perClient = new Map();
  const recent = [];
  const machine = thisMachine ?? ((ip) => isThisMachine(ip, ownAddresses()));

  const note = (entry) => {
    recent.unshift(entry);
    if (recent.length > limits.recent) recent.length = limits.recent;
    onChange();
  };

  function admitted(ip) {
    if (onList(lists.black, ip)) return 'blacklist';
    if (!onList(lists.white, ip)) return 'not in whitelist';
    if (open.size >= limits.total) return 'too many connections';
    if ((perClient.get(ip) ?? 0) >= limits.perClient) return 'too many from this client';
    return null;
  }

  /** The address a target is reached at, checked: never this machine, never a port not allowed. */
  async function checkTarget(host, port) {
    if (!settings.anyPort && port !== 80 && port !== 443) throw new ProxyError('port', `port ${port} (only 80 and 443)`);
    let address = plainIp(host);
    if (!isIP(address)) {
      try {
        address = plainIp((await lookup(host)).address);
      } catch {
        throw new ProxyError('not_found', 'name not found');
      }
    }
    if (machine(address, port)) throw new ProxyError('this_pc', 'this PC');
    return address;
  }

  /** A connection to the target: direct to the checked address, or through Outgoing's proxy. */
  async function reach(host, port) {
    const address = await checkTarget(host, port);
    const up = upstream();
    if (up?.on && up.host && !bypass(host) && !bypass(address)) {
      return openThrough({ kind: up.kind, host: up.host, port: up.port }, { host: up.kind === 'socks5h' ? host : address, port, lookup });
    }
    return new Promise((resolve, reject) => {
      const s = netConnect({ host: address, port });
      s.once('connect', () => resolve(s));
      s.once('error', (err) => reject(new ProxyError('target_unreachable', err.code ?? err.message)));
    });
  }

  function pipeBoth(client, target, entry) {
    const idle = () => { client.destroy(); target.destroy(); };
    client.setTimeout(limits.idleMs, idle);
    target.setTimeout(limits.idleMs, idle);
    client.on('data', (d) => { entry.up += d.length; });
    target.on('data', (d) => { entry.down += d.length; });
    const end = () => {
      if (entry.state === 'open') {
        entry.state = 'closed';
        onChange();
      }
      client.destroy();
      target.destroy();
    };
    client.on('close', end);
    target.on('close', end);
    client.on('error', end);
    target.on('error', end);
    client.pipe(target);
    target.pipe(client);
    client.resume();
  }

  async function serveSocks(socket, reader, entry) {
    entry.kind = 'SOCKS5';
    let host;
    let port;
    try {
      ({ host, port } = await readSocksRequest(socket, reader));
    } catch (err) {
      entry.state = `refused: ${err.code === 'socks_login' ? 'asked for a login' : err.message}`;
      socket.destroy();
      return;
    }
    entry.target = hostPort(host, port);
    let target;
    try {
      target = await reach(host, port);
    } catch (err) {
      entry.state = err.code === 'this_pc' || err.code === 'port' ? `refused: ${err.message}` : `failed: ${err.message}`;
      socket.end(socksReply(err.code === 'this_pc' || err.code === 'port' ? 2 : 5));
      return;
    }
    reader.release();
    socket.write(socksReply(0));
    entry.state = 'open';
    onChange();
    pipeBoth(socket, target, entry);
  }

  async function serveHttp(socket, reader, entry) {
    entry.kind = 'HTTP';
    let head;
    try {
      head = (await reader.readUntil('\r\n\r\n')).toString('latin1');
    } catch {
      entry.state = 'refused: not a proxy request';
      socket.destroy();
      return;
    }
    const [line, ...headerLines] = head.split('\r\n').filter(Boolean);
    const [method, uri, version] = line.split(' ');
    const fail = (code, text, state) => {
      entry.state = state;
      socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (method === 'CONNECT') {
      const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(uri ?? '');
      if (!m) return fail(400, 'Bad Request', 'refused: bad CONNECT');
      const host = m[1];
      const port = Number(m[2]);
      entry.target = hostPort(host, port);
      let target;
      try {
        target = await reach(host, port);
      } catch (err) {
        const refused = err.code === 'this_pc' || err.code === 'port';
        return fail(refused ? 403 : 502, refused ? 'Forbidden' : 'Bad Gateway', `${refused ? 'refused' : 'failed'}: ${err.message}`);
      }
      reader.release();
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      entry.state = 'open';
      onChange();
      return pipeBoth(socket, target, entry);
    }
    let url;
    try { url = new URL(uri); } catch { return fail(400, 'Bad Request', 'refused: not a proxy request'); }
    if (url.protocol !== 'http:') return fail(400, 'Bad Request', 'refused: only http:// is forwarded; https goes by CONNECT');
    const port = Number(url.port) || 80;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    entry.target = hostPort(host, port);
    let target;
    try {
      target = await reach(host, port);
    } catch (err) {
      const refused = err.code === 'this_pc' || err.code === 'port';
      return fail(refused ? 403 : 502, refused ? 'Forbidden' : 'Bad Gateway', `${refused ? 'refused' : 'failed'}: ${err.message}`);
    }
    const headers = headerLines.filter((h) => !HOP_BY_HOP.has(h.split(':')[0].trim().toLowerCase()));
    if (!headers.some((h) => /^host:/i.test(h))) headers.unshift(`Host: ${url.host}`);
    target.write(`${method} ${url.pathname}${url.search} ${version ?? 'HTTP/1.1'}\r\n${[...headers, 'Connection: close'].join('\r\n')}\r\n\r\n`);
    reader.release();
    entry.state = 'open';
    onChange();
    return pipeBoth(socket, target, entry);
  }

  function onConnection(socket) {
    const ip = plainIp(socket.remoteAddress);
    const entry = { at: Date.now(), who: ip, kind: null, target: null, up: 0, down: 0, state: 'opening' };
    const refused = admitted(ip);
    if (refused) {
      socket.destroy();
      entry.state = `refused: ${refused}`;
      log?.info?.('net_proxy_refused', { who: ip, why: refused });
      note(entry);
      return;
    }
    open.add(socket);
    perClient.set(ip, (perClient.get(ip) ?? 0) + 1);
    socket.on('close', () => {
      open.delete(socket);
      const n = (perClient.get(ip) ?? 1) - 1;
      if (n <= 0) perClient.delete(ip);
      else perClient.set(ip, n);
      if (entry.state === 'opening') { entry.state = 'closed'; onChange(); }
    });
    socket.on('error', () => {});
    socket.setTimeout(limits.idleMs, () => socket.destroy());
    note(entry);
    const reader = byteReader(socket);
    reader.peek(1).then((first) => {
      if (first[0] === 0x05) return serveSocks(socket, reader, entry);
      if (first[0] === 0x04) {
        entry.kind = 'SOCKS4';
        entry.state = 'refused: SOCKS4';
        socket.end(Buffer.from([0x00, 0x5b, 0, 0, 0, 0, 0, 0]));
        return undefined;
      }
      return serveHttp(socket, reader, entry);
    }).catch(() => {
      socket.destroy();
    }).finally(() => {
      if (entry.state !== 'opening') log?.info?.('net_proxy_connection', { who: entry.who, kind: entry.kind, target: entry.target, state: entry.state });
      onChange();
    });
  }

  async function stop() {
    if (!server) return;
    const s = server;
    server = null;
    listening = null;
    for (const socket of open) socket.destroy();
    await new Promise((resolve) => s.close(() => resolve()));
    log?.info?.('net_proxy_stopped', {});
  }

  async function start() {
    await stop();
    listenError = null;
    const s = createServer(onConnection);
    await new Promise((resolve) => {
      s.once('error', (err) => {
        listenError = err.code === 'EADDRINUSE'
          ? `Port ${settings.port} is already in use on this PC.`
          : `Could not listen on ${hostPort(settings.listen, settings.port)}: ${err.code ?? err.message}.`;
        log?.warn?.('net_proxy_listen_failed', { port: settings.port, code: err.code ?? null });
        resolve();
      });
      s.listen(settings.port, settings.listen, () => {
        server = s;
        listening = { host: settings.listen, port: s.address().port };
        log?.info?.('net_proxy_started', { listen: settings.listen, port: listening.port });
        resolve();
      });
    });
  }

  return {
    /** Put Incoming's settings into effect: the lists at once for new connections; the listener started, moved or stopped. */
    async apply(next) {
      const was = settings;
      settings = { ...IN_DEFAULTS, ...(next ?? {}) };
      lists = { white: buildList(settings.whitelist).list, black: buildList(settings.blacklist).list };
      const relisten = settings.on && (!server || was.port !== settings.port || was.listen !== settings.listen);
      if (!settings.on) await stop();
      else if (relisten) await start();
      onChange();
    },
    status: () => ({ listening, error: listenError, open: [...open].length }),
    recent: () => recent.map((e) => ({ ...e })),
    close: stop,
  };
}
