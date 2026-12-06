import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/**
 * Addresses for the net proxy (D588): the lists of who may use Incoming,
 * Outgoing's No-proxy list, and "this machine".
 */

/** Every private address: LAN, link-local, Tailscale, IPv6 unique-local and link-local. */
export const NETWORK_BLOCKS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', 'fc00::/7', 'fe80::/10'];

/** Outgoing's No-proxy list as it starts: this PC, the private blocks, and `.local`. */
export const DEFAULT_NO_PROXY = ['localhost', '127.0.0.0/8', '::1', ...NETWORK_BLOCKS, '.local'];

const familyOf = (ip) => (isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** An address as it is compared: no brackets, no zone, an IPv4 caller on an IPv6 socket as IPv4. */
export function plainIp(address) {
  let a = String(address ?? '').trim();
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
  const zone = a.indexOf('%');
  if (zone > 0) a = a.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(a);
  if (mapped) return mapped[1];
  return a.toLowerCase();
}

const v4ToNumber = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

/**
 * One line of a whitelist or blacklist: `network`, `*`, an address, a block
 * (`192.168.0.0/24`) or a span (`192.168.0.100-192.168.0.150`). Answers
 * `{ kind, … }`, or null for a line that is none of these.
 */
export function parseEntry(line) {
  const text = String(line ?? '').trim();
  if (!text) return null;
  if (text.toLowerCase() === 'network') return { kind: 'network' };
  if (text === '*') return { kind: 'any' };
  const slash = /^([^/\s]+)\/(\d{1,3})$/.exec(text);
  if (slash) {
    const ip = plainIp(slash[1]);
    const bits = Number(slash[2]);
    const v = isIP(ip);
    if (!v || bits > (v === 4 ? 32 : 128)) return null;
    return { kind: 'cidr', ip, bits, family: familyOf(ip) };
  }
  const dash = /^([^\s-]+)\s*-\s*([^\s-]+)$/.exec(text);
  if (dash && isIP(plainIp(dash[1])) && isIP(plainIp(dash[2]))) {
    const from = plainIp(dash[1]);
    const to = plainIp(dash[2]);
    if (isIP(from) !== isIP(to)) return null;
    if (isIP(from) === 4 && v4ToNumber(from) > v4ToNumber(to)) return null;
    // Node's BlockList refuses an IPv6 span whose ends are the wrong way round.
    try { new BlockList().addRange(from, to, familyOf(from)); } catch { return null; }
    return { kind: 'range', from, to, family: familyOf(from) };
  }
  const ip = plainIp(text);
  if (isIP(ip)) return { kind: 'ip', ip, family: familyOf(ip) };
  return null;
}

function addTo(block, entry) {
  if (entry.kind === 'ip') block.addAddress(entry.ip, entry.family);
  else if (entry.kind === 'cidr') block.addSubnet(entry.ip, entry.bits, entry.family);
  else if (entry.kind === 'range') block.addRange(entry.from, entry.to, entry.family);
}

/**
 * A list of entries as one test. `{ list, bad }`: `bad` the lines that are
 * none of the kinds, by their text, so Save can name them.
 */
export function buildList(lines) {
  const block = new BlockList();
  let any = false;
  const bad = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!String(line ?? '').trim()) continue;
    const entry = parseEntry(line);
    if (!entry) { bad.push(String(line).trim()); continue; }
    if (entry.kind === 'any') any = true;
    else if (entry.kind === 'network') for (const b of NETWORK_BLOCKS) addTo(block, parseEntry(b));
    else addTo(block, entry);
  }
  return { list: { any, block }, bad };
}

/** Whether an address is on a built list. */
export function onList(list, address) {
  const ip = plainIp(address);
  if (!isIP(ip)) return false;
  if (list.any) return true;
  return list.block.check(ip, familyOf(ip));
}

/** Loopback, unspecified or link-local: never a proxy's target, never through Outgoing. */
export function isLoopback(address) {
  const ip = plainIp(address);
  if (isIP(ip) === 4) return ip.startsWith('127.') || ip === '0.0.0.0';
  if (isIP(ip) === 6) return ip === '::1' || ip === '::';
  return false;
}

export function isLinkLocal(address) {
  const ip = plainIp(address);
  if (isIP(ip) === 4) return ip.startsWith('169.254.');
  if (isIP(ip) === 6) return /^fe[89ab][0-9a-f]:/.test(ip);
  return false;
}

/** This PC's own addresses, every interface. */
export function ownAddresses(read = networkInterfaces) {
  const out = new Set();
  for (const list of Object.values(read() ?? {})) {
    for (const a of list ?? []) if (a?.address) out.add(plainIp(a.address));
  }
  return out;
}

/** This PC's LAN addresses, for "set its proxy to" (IPv4, not loopback, not link-local), as the start-up lines list them. */
export function lanAddresses(read = networkInterfaces) {
  const out = [];
  for (const list of Object.values(read() ?? {})) {
    for (const a of list ?? []) {
      const ip = plainIp(a?.address);
      if (a?.family === 'IPv4' || a?.family === 4) {
        if (!a.internal && !isLoopback(ip) && !isLinkLocal(ip)) out.push(ip);
      }
    }
  }
  return [...new Set(out)];
}

/**
 * Whether a target address is this machine (D588): loopback, unspecified,
 * link-local, or one of its own addresses. Checked on the address a name
 * resolves to, not the name.
 */
export function isThisMachine(address, own = ownAddresses()) {
  const ip = plainIp(address);
  return isLoopback(ip) || isLinkLocal(ip) || own.has(ip);
}

/**
 * Outgoing's No-proxy list as one test of a URL's host: loopback always;
 * an address against the addresses, blocks and spans on it; a name equal
 * to an entry or under it (`example.com`, `.local`), `localhost` and its
 * subdomains, or `*` for every host.
 */
export function noProxyTest(entries) {
  const names = [];
  const addressLines = [];
  let all = false;
  for (const raw of Array.isArray(entries) ? entries : []) {
    const e = String(raw ?? '').trim().toLowerCase();
    if (!e) continue;
    if (e === '*') { all = true; continue; }
    if (parseEntry(e) && e !== 'network') addressLines.push(e);
    else if (e === 'network') addressLines.push(...NETWORK_BLOCKS);
    else names.push(e.replace(/^\*\./, '.'));
  }
  const { list } = buildList(addressLines);
  return (hostname) => {
    if (all) return true;
    const host = plainIp(hostname);
    if (isIP(host)) return isLoopback(host) || onList(list, host);
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    return names.some((n) => (n.startsWith('.') ? host.endsWith(n) || host === n.slice(1) : host === n || host.endsWith(`.${n}`)));
  };
}

/** No-proxy entries in the form Go, curl and git read `NO_PROXY`. */
export function noProxyEnv(entries) {
  return (Array.isArray(entries) ? entries : []).map((e) => String(e).trim()).filter(Boolean).join(',');
}

/** `host:port` with an IPv6 address bracketed. */
export function hostPort(host, port) {
  return `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}
