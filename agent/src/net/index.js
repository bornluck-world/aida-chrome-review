import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';
import { isIP } from 'node:net';

import { buildList, isThisMachine, lanAddresses, noProxyTest, ownAddresses, plainIp } from './addresses.js';
import { IN_DEFAULTS, createIncoming } from './incoming.js';
import { KINDS, OUT_DEFAULTS, applyOutgoing, checkOutgoing, installFetch, systemProxyVars } from './outgoing.js';
import { createFirewall } from './firewall.js';

/**
 * Manage → Net Proxy (D588): Outgoing (AIDA's own requests through a proxy)
 * and Incoming (this PC as a proxy for others), kept in
 * `.aida/net-proxy.json`, mode 0600, not in `config.json`.
 */

export const FILE = 'net-proxy.json';

const SHELL_NOTE = 'Only commands that read HTTP_PROXY / HTTPS_PROXY go through it (git over HTTPS, npm, pip, curl); some take an HTTP proxy only, not SOCKS. ssh, ping and a Node script using its own fetch stay direct.';

function readFile(home) {
  try {
    const parsed = JSON.parse(readFileSync(join(home, FILE), 'utf8'));
    return {
      out: { ...OUT_DEFAULTS, ...(parsed?.out ?? {}) },
      in: { ...IN_DEFAULTS, ...(parsed?.in ?? {}) },
    };
  } catch {
    return { out: { ...OUT_DEFAULTS }, in: { ...IN_DEFAULTS } };
  }
}

function writeFile(home, saved) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(saved, null, 2), { mode: 0o600 });
  try { chmodSync(temp, 0o600); } catch { /* Windows keeps its own ACL */ }
  renameSync(temp, path);
}

const isPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
const lines = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]+/) : []).map((x) => String(x).trim()).filter(Boolean);

/** A proxy host as typed: a name or an address, no scheme, no path. */
function hostProblem(host) {
  if (!host) return 'Type the proxy\'s address.';
  if (host.length > 253) return 'The address is too long.';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) return 'Type the address alone, without http:// or socks5://: the kind is chosen above it.';
  if (isIP(plainIp(host))) return null;
  if (!/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$/i.test(host)) return `"${host}" is not an address or a name.`;
  return null;
}

/** Whether an Outgoing address is this PC itself (loopback, one of its addresses, its name). */
function pointsHere(host, own) {
  const h = plainIp(host);
  if (isIP(h)) return isThisMachine(h, own);
  const name = h.toLowerCase();
  return name === 'localhost' || name.endsWith('.localhost') || name === osHostname().toLowerCase();
}

const LOOP = 'That is this PC\'s own Incoming proxy: its connections would come back to it.';

export function createNetProxy({ home, log = null, announce = () => {}, firewall = createFirewall(), agentPort = 8787, ownAddrs = () => ownAddresses(), incomingOptions = {}, checkUrl = null } = {}) {
  installFetch();
  let saved = readFile(home);
  applyOutgoing(saved.out);
  let announced = 0;
  let pending = null;
  const changed = () => {
    // At most a few a second: the Recent list moves with every byte count's close.
    const now = Date.now();
    if (now - announced > 500) {
      announced = now;
      announce();
      return;
    }
    if (!pending) pending = setTimeout(() => { pending = null; announced = Date.now(); announce(); }, 500);
  };
  const incoming = createIncoming({
    onChange: changed,
    upstream: () => (saved.out.on ? saved.out : null),
    bypass: (h) => noProxyTest(saved.out.noProxy)(h),
    log,
    ...incomingOptions,
  });

  function checkOut(body, { inOn = saved.in.on, inPort = saved.in.port } = {}) {
    const out = { ...saved.out };
    if (body.on !== undefined) {
      if (typeof body.on !== 'boolean') return { error: 'on is true or false.' };
      out.on = body.on;
    }
    if (body.kind !== undefined) {
      if (!KINDS.includes(body.kind)) return { error: `kind is one of ${KINDS.join(', ')}.` };
      out.kind = body.kind;
    }
    if (body.host !== undefined) {
      if (typeof body.host !== 'string') return { error: 'host is text.' };
      out.host = body.host.trim();
    }
    if (body.port !== undefined) {
      const port = Number(body.port);
      if (!isPort(port)) return { error: 'The port is a number from 1 to 65535.' };
      out.port = port;
    }
    if (body.noProxy !== undefined) out.noProxy = lines(body.noProxy).slice(0, 200);
    if (body.shell !== undefined) {
      if (typeof body.shell !== 'boolean') return { error: 'shell is true or false.' };
      out.shell = body.shell;
    }
    if (out.on || out.host) {
      const problem = hostProblem(out.host);
      if (problem && (out.on || body.host !== undefined)) return { error: problem };
    }
    if (out.on && inOn && out.port === inPort && pointsHere(out.host, ownAddrs())) return { error: LOOP };
    return { out };
  }

  function checkIn(body) {
    const next = { ...saved.in };
    if (body.on !== undefined) {
      if (typeof body.on !== 'boolean') return { error: 'on is true or false.' };
      next.on = body.on;
    }
    if (body.listen !== undefined) {
      const listen = plainIp(String(body.listen ?? '').trim());
      const allowed = ['0.0.0.0', '::'].includes(listen) || (isIP(listen) && ownAddrs().has(listen));
      if (!allowed) return { error: 'Listen on every address, or one of this PC\'s own.' };
      next.listen = listen;
    }
    if (body.port !== undefined) {
      const port = Number(body.port);
      if (!isPort(port)) return { error: 'The port is a number from 1 to 65535.' };
      if (port === agentPort) return { error: `${port} is the agent's own port.` };
      next.port = port;
    }
    for (const field of ['whitelist', 'blacklist']) {
      if (body[field] === undefined) continue;
      const list = lines(body[field]);
      const { bad } = buildList(list);
      if (bad.length) {
        return { error: `${field === 'whitelist' ? 'Whitelist' : 'Blacklist'}: "${bad[0]}" is not network, *, an address, a block (192.168.0.0/24) or a span (192.168.0.100-192.168.0.150).` };
      }
      next[field] = list.slice(0, 500);
    }
    if (body.anyPort !== undefined) {
      if (typeof body.anyPort !== 'boolean') return { error: 'anyPort is true or false.' };
      next.anyPort = body.anyPort;
    }
    const out = saved.out;
    if (next.on && out.on && out.port === next.port && pointsHere(out.host, ownAddrs())) return { error: LOOP };
    return { in: next };
  }

  const persist = () => writeFile(home, saved);

  return {
    /** Incoming listening if it was on (after the agent listens). */
    async start() {
      if (saved.in.on) await incoming.apply(saved.in);
    },
    view({ local = true } = {}) {
      return {
        out: { ...saved.out },
        in: { ...saved.in },
        local,
        incoming: incoming.status(),
        addresses: lanAddresses(),
        system: systemProxyVars(),
        shellNote: SHELL_NOTE,
        agentPort,
        platform: firewall.platform ?? process.platform,
        whitelistEmpty: lines(saved.in.whitelist).length === 0,
      };
    },
    async saveOut(body) {
      const checked = checkOut(body ?? {});
      if (checked.error) return checked;
      saved = { ...saved, out: checked.out };
      persist();
      applyOutgoing(saved.out);
      log?.info?.('net_proxy_out_saved', { on: saved.out.on, kind: saved.out.kind, shell: saved.out.shell });
      return { ok: true };
    },
    async saveIn(body) {
      const checked = checkIn(body ?? {});
      if (checked.error) return checked;
      const was = saved.in;
      saved = { ...saved, in: checked.in };
      persist();
      await incoming.apply(saved.in);
      log?.info?.('net_proxy_in_saved', { on: saved.in.on, port: saved.in.port, listen: saved.in.listen, anyPort: saved.in.anyPort });
      // The firewall: at switch-on, or a port or whitelist change while on, the
      // rule is asked for (the system's own prompt); at switch-off, removed.
      // The blacklist is AIDA's own and needs no prompt.
      let fw = null;
      const ruleMoved = was.port !== saved.in.port || JSON.stringify(was.whitelist) !== JSON.stringify(saved.in.whitelist);
      if (saved.in.on && (!was.on || ruleMoved)) {
        const status = await firewall.status({ port: saved.in.port, whitelist: saved.in.whitelist });
        const wants = status.find((l) => l.action === 'add' || l.action === 'update' || (l.action === 'allow' && l.state === 'blocked'));
        if (wants && wants.state !== 'node_allowed') fw = await firewall.add({ port: saved.in.port, whitelist: saved.in.whitelist });
      } else if (!saved.in.on && was.on && firewall.platform === 'win32') {
        const status = await firewall.status({ port: was.port, whitelist: was.whitelist });
        if (status.some((l) => l.action === 'remove' || l.state === 'stale')) fw = await firewall.remove();
      }
      return { ok: true, ...(fw ? { firewall: fw } : {}) };
    },
    check: (body) => {
      const checked = body && Object.keys(body).length ? checkOut({ ...body, on: true }, { inOn: false }) : { out: saved.out };
      if (checked.error) return Promise.resolve({ ok: false, error: checked.error, ms: 0 });
      return checkOutgoing(checked.out, checkUrl ? { url: checkUrl } : {});
    },
    recent: () => incoming.recent(),
    firewallStatus: () => firewall.status({ port: saved.in.port, whitelist: saved.in.whitelist }),
    firewallAdd: () => firewall.add({ port: saved.in.port, whitelist: saved.in.whitelist }),
    firewallRemove: () => firewall.remove(),
    async close() {
      if (pending) clearTimeout(pending);
      await incoming.close();
      applyOutgoing(OUT_DEFAULTS);
    },
    /** For tests. */
    incoming,
  };
}
