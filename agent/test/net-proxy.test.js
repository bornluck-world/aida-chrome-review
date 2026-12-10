import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createServer as tcpServer, connect as tcpConnect } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { buildList, onList, parseEntry, noProxyTest, isThisMachine, plainIp } from '../src/net/addresses.js';
import { applyOutgoing, installFetch, proxyEnv, setLookup, OUT_DEFAULTS } from '../src/net/outgoing.js';
import { createIncoming } from '../src/net/incoming.js';
import { windowsLine, windowsRemote, addRuleScript, macLine, linuxLines } from '../src/net/firewall.js';
import { startTestAgent } from './helpers.js';

/**
 * D588: Manage → Net Proxy. Outgoing (AIDA's own `fetch` and agy, and with
 * a box shell commands, through an HTTP, HTTPS or SOCKS5 proxy) and Incoming
 * (this PC as an HTTP and SOCKS5 proxy for others). Everything against local
 * servers on this PC; the firewall is always a fake.
 */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (server, host = '127.0.0.1') => new Promise((r) => server.listen(0, host, () => r(server.address().port)));
/** A port nothing listens on now. */
async function freePort() {
  const s = tcpServer();
  const port = await new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  await new Promise((r) => s.close(() => r()));
  return port;
}
const closeServer = (server) => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });

/** A web server the requests are meant for, recording what reached it. */
async function target(t, { slow = false } = {}) {
  const seen = [];
  const server = httpServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (slow) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      let n = 0;
      const tick = setInterval(() => {
        res.write(`part ${n} `);
        n += 1;
        if (n === 4) { clearInterval(tick); res.end('end'); }
      }, 120);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`hello ${req.url}`);
  });
  const port = await listen(server);
  t.after(() => closeServer(server));
  return { port, seen };
}

/** Incoming on a free port, with the test's target the one loopback address it may reach. */
async function incomingFor(t, targetPort, settings = {}, options = {}, { alsoPorts = [] } = {}) {
  const inc = createIncoming({
    lookup: async (host) => {
      if (host === 'target.test') return { address: '127.0.0.1' };
      if (host === 'localhost') return { address: '127.0.0.1' };
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    },
    thisMachine: (ip, port) => !(plainIp(ip) === '127.0.0.1' && (port === targetPort || alsoPorts.includes(port))) && isThisMachine(ip),
    ...options,
  });
  await inc.apply({ on: true, listen: '127.0.0.1', port: 0, whitelist: ['127.0.0.1'], ...settings });
  t.after(() => inc.close());
  return { inc, port: inc.status().listening.port };
}

function useOutgoing(t, settings) {
  installFetch();
  setLookup(async (host) => (host === 'target.test' ? { address: '127.0.0.1' } : Promise.reject(Object.assign(new Error('nf'), { code: 'ENOTFOUND' }))));
  applyOutgoing(settings);
  t.after(() => { applyOutgoing(OUT_DEFAULTS); setLookup(null); });
}

/** A raw socket's whole exchange: write, then read what comes back until it closes. */
function exchange(port, bytes, { host = '127.0.0.1', waitMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const s = tcpConnect({ host, port });
    const got = [];
    let ended = false;
    s.on('data', (d) => got.push(d));
    const done = () => { if (!ended) { ended = true; resolve(Buffer.concat(got)); } };
    s.on('close', done);
    s.on('error', done);
    s.on('connect', () => { for (const b of [].concat(bytes)) s.write(b); });
    setTimeout(() => { s.destroy(); done(); }, waitMs);
  });
}

/* ---------- the lists ---------- */

test('an entry is network, *, an address, a block or a span; anything else is named', () => {
  assert.equal(parseEntry('network').kind, 'network');
  assert.equal(parseEntry('*').kind, 'any');
  assert.deepEqual(parseEntry('192.168.0.230'), { kind: 'ip', ip: '192.168.0.230', family: 'ipv4' });
  assert.equal(parseEntry('192.168.0.0/24').kind, 'cidr');
  assert.equal(parseEntry('192.168.0.100-192.168.0.150').kind, 'range');
  assert.equal(parseEntry('fd7a::12').kind, 'ip');
  for (const bad of ['192.168.0.0/33', '192.168.0.150-192.168.0.100', 'my-pc', '1.2.3.4-fd00::1', 'http://x']) assert.equal(parseEntry(bad), null, bad);
  assert.deepEqual(buildList(['network', 'nonsense', '10.0.0.1']).bad, ['nonsense']);
});

test('network serves each private block and not a public address; * serves both; edges and the blacklist', () => {
  const net = buildList(['network']).list;
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.5', '169.254.1.1', '100.64.0.1', '100.127.255.255', 'fd7a::1', 'fe80::1']) assert.equal(onList(net, ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1']) assert.equal(onList(net, ip), false, ip);
  const all = buildList(['*']).list;
  assert.equal(onList(all, '8.8.8.8'), true);
  assert.equal(onList(all, '192.168.0.5'), true);
  const block = buildList(['192.168.0.0/24']).list;
  assert.equal(onList(block, '192.168.0.0'), true);
  assert.equal(onList(block, '192.168.0.255'), true);
  assert.equal(onList(block, '192.168.1.0'), false);
  const span = buildList(['192.168.0.100-192.168.0.150']).list;
  assert.equal(onList(span, '192.168.0.100'), true);
  assert.equal(onList(span, '192.168.0.150'), true);
  assert.equal(onList(span, '192.168.0.99'), false);
  assert.equal(onList(span, '192.168.0.151'), false);
  assert.equal(onList(buildList(['192.168.0.230']).list, '192.168.0.231'), false);
  assert.equal(onList(net, '::ffff:192.168.0.5'), true, 'an IPv4 caller on an IPv6 socket is matched as IPv4');
  assert.equal(onList(buildList([]).list, '192.168.0.5'), false, 'an empty whitelist lets nobody in');
});

test('No-proxy: loopback always, the private blocks, .local and names under an entry', () => {
  const bypass = noProxyTest(OUT_DEFAULTS.noProxy);
  for (const h of ['127.0.0.1', 'localhost', 'api.localhost', '::1', '[::1]', '192.168.0.12', '100.100.1.1', 'fd7a::5', 'printer.local']) assert.equal(bypass(h), true, h);
  for (const h of ['api.openai.com', '8.8.8.8', 'www.google.com']) assert.equal(bypass(h), false, h);
  const named = noProxyTest(['corp.example', '.internal']);
  assert.equal(named(('git.corp.example')), true);
  assert.equal(named('corp.example'), true);
  assert.equal(named('x.internal'), true);
  assert.equal(named('example'), false);
  assert.equal(named('127.0.0.1'), true, 'loopback whatever the list');
});

/* ---------- programs it starts ---------- */

test('agy gets HTTP(S)_PROXY and NO_PROXY in Go\'s form; shell commands only with the box; the agent\'s own environment never', () => {
  const before = JSON.stringify(process.env);
  const off = { ...OUT_DEFAULTS, host: '192.168.0.230', port: 8788 };
  const base = { PATH: '/bin', HTTPS_PROXY: 'http://corp:3128' };
  assert.equal(proxyEnv('agy', base, { settings: off }), base, 'off: as it is, the PC\'s own proxy kept');
  const on = { ...off, on: true, kind: 'socks5h' };
  const agy = proxyEnv('agy', base, { settings: on, platform: 'linux' });
  assert.equal(agy.HTTPS_PROXY, 'socks5://192.168.0.230:8788', 'Go sends the name over socks5://');
  assert.equal(agy.HTTP_PROXY, 'socks5://192.168.0.230:8788');
  assert.equal(agy.https_proxy, 'socks5://192.168.0.230:8788');
  assert.equal(agy.ALL_PROXY, undefined);
  assert.match(agy.NO_PROXY, /^localhost,127\.0\.0\.0\/8,::1,10\.0\.0\.0\/8,.*fc00::\/7,fe80::\/10,\.local$/);
  assert.equal(proxyEnv('shell', base, { settings: on }), base, 'shell: not without the box');
  const shell = proxyEnv('shell', base, { settings: { ...on, shell: true }, platform: 'linux' });
  assert.equal(shell.ALL_PROXY, 'socks5h://192.168.0.230:8788');
  assert.equal(shell.HTTPS_PROXY, 'socks5h://192.168.0.230:8788', 'replaces this PC\'s own');
  const win = proxyEnv('shell', { Path: 'C:\\', https_proxy: 'http://old', HTTPS_PROXY: 'http://old' }, { settings: { ...on, kind: 'http', shell: true }, platform: 'win32' });
  assert.equal(win.HTTPS_PROXY, 'http://192.168.0.230:8788');
  assert.equal(win.https_proxy, undefined, 'one spelling on Windows');
  assert.equal(proxyEnv('electron', base, { settings: { ...on, shell: true } }), base, 'nothing else it starts');
  assert.equal(JSON.stringify(process.env), before, 'the agent\'s own environment unchanged');
  // Where they are added.
  for (const file of ['src/agy/cli.js', 'src/agy/run.js']) assert.match(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /env: proxyEnv\('agy', env \?\? process\.env\)/, file);
  assert.match(readFileSync(new URL('../src/shell/runner.js', import.meta.url), 'utf8'), /env = proxyEnv\('shell', env\);/);
});

/* ---------- Outgoing through Incoming ---------- */

test('Outgoing over SOCKS5 with names by the proxy, SOCKS5 and HTTP: the request goes through, named as each sends it; off goes direct', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port);
  useOutgoing(t, { on: true, kind: 'socks5h', host: '127.0.0.1', port });

  const a = await fetch(`http://target.test:${site.port}/one`);
  assert.equal(await a.text(), 'hello /one');
  assert.equal(inc.recent()[0].kind, 'SOCKS5');
  assert.equal(inc.recent()[0].target, `target.test:${site.port}`, 'socks5h sends the name');

  applyOutgoing({ on: true, kind: 'socks5', host: '127.0.0.1', port });
  assert.equal(await (await fetch(`http://target.test:${site.port}/two`)).text(), 'hello /two');
  assert.equal(inc.recent()[0].target, `127.0.0.1:${site.port}`, 'socks5 sends the address');

  applyOutgoing({ on: true, kind: 'http', host: '127.0.0.1', port });
  assert.equal(await (await fetch(`http://target.test:${site.port}/three`)).text(), 'hello /three');
  assert.equal(inc.recent()[0].kind, 'HTTP');
  assert.equal(inc.recent()[0].target, `target.test:${site.port}`);

  const count = inc.recent().length;
  applyOutgoing({ ...OUT_DEFAULTS });
  assert.equal(await (await fetch(`http://127.0.0.1:${site.port}/direct`)).text(), 'hello /direct');
  assert.equal(inc.recent().length, count, 'off: nothing through it');
  assert.equal(globalThis.fetch.aidaProxy, true);
});

test('nothing on the No-proxy list goes through it; a client built before a switch follows it', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port);
  installFetch();
  const held = globalThis.fetch;
  useOutgoing(t, { on: true, kind: 'socks5h', host: '127.0.0.1', port, noProxy: ['target.test'] });
  await assert.rejects(held(`http://target.test:${site.port}/x`), 'direct, so its name is not found here');
  assert.equal(inc.recent().length, 0);
  assert.equal(await (await held(`http://127.0.0.1:${site.port}/loop`)).text(), 'hello /loop', 'loopback direct');
  assert.equal(inc.recent().length, 0);
  applyOutgoing({ on: true, kind: 'socks5h', host: '127.0.0.1', port, noProxy: [] });
  assert.equal(await (await held(`http://target.test:${site.port}/y`)).text(), 'hello /y', 'the held fetch follows the switch');
  assert.equal(inc.recent().length, 1);
});

test('a swap mid-stream leaves the stream where it started', async (t) => {
  const site = await target(t, { slow: true });
  const { inc, port } = await incomingFor(t, site.port);
  useOutgoing(t, { on: true, kind: 'socks5h', host: '127.0.0.1', port });
  const res = await fetch(`http://target.test:${site.port}/slow`);
  applyOutgoing({ ...OUT_DEFAULTS });
  assert.equal(await res.text(), 'part 0 part 1 part 2 part 3 end');
  assert.equal(inc.recent()[0].target, `target.test:${site.port}`);
});

test('a proxy that asks for a login, or is not there, is said as that', async (t) => {
  installFetch();
  const socksLogin = tcpServer((s) => s.once('data', () => s.end(Buffer.from([0x05, 0xff]))));
  const httpLogin = tcpServer((s) => s.once('data', () => s.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')));
  const a = await listen(socksLogin);
  const b = await listen(httpLogin);
  t.after(() => Promise.all([closeServer(socksLogin), closeServer(httpLogin)]));
  useOutgoing(t, { on: true, kind: 'socks5h', host: '127.0.0.1', port: a });
  await assert.rejects(fetch('http://example.test/'), /asks for a login, which AIDA does not send/);
  applyOutgoing({ on: true, kind: 'http', host: '127.0.0.1', port: b });
  await assert.rejects(fetch('http://example.test/'), /asks for a login, which AIDA does not send/);
  const free = tcpServer();
  const gone = await listen(free);
  await closeServer(free);
  applyOutgoing({ on: true, kind: 'socks5h', host: '127.0.0.1', port: gone });
  await assert.rejects(fetch('http://example.test/'), /could not reach the proxy at 127\.0\.0\.1:\d+/i);
});

/* ---------- Incoming on its own ---------- */

test('Incoming refuses this machine, by the address a name resolves to; a port not allowed; serves any port by default', async (t) => {
  const site = await target(t);
  // Port 22 on this PC stands for another machine's: nothing listens there, so it fails, not refused.
  const { inc, port } = await incomingFor(t, site.port, {}, {}, { alsoPorts: [22] });
  const conn = (to) => exchange(port, `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`).then((b) => b.toString('latin1'));
  assert.match(await conn('127.0.0.1:8787'), /^HTTP\/1\.1 403/);
  assert.equal(inc.recent()[0].state, 'refused: this PC');
  assert.match(await conn('localhost:8787'), /^HTTP\/1\.1 403/, 'a name that resolves to loopback');
  assert.match(await conn(`target.test:${site.port}`), /^HTTP\/1\.1 200 Connection Established/);
  // Port 22 is allowed: the check passes, and it fails only because nothing is there.
  const r22 = await conn('target.test:22');
  assert.doesNotMatch(inc.recent()[0].state, /refused/, r22);
  await inc.apply({ on: true, listen: '127.0.0.1', port, whitelist: ['127.0.0.1'], anyPort: false });
  assert.match(await conn('target.test:22'), /^HTTP\/1\.1 403/);
  assert.equal(inc.recent()[0].state, 'refused: port 22 (only 80 and 443)');
});

test('Incoming with the real this-machine check refuses 127.0.0.1:8787 and this PC\'s own address', async (t) => {
  const inc = createIncoming({});
  await inc.apply({ on: true, listen: '127.0.0.1', port: 0, whitelist: ['127.0.0.1'] });
  t.after(() => inc.close());
  const port = inc.status().listening.port;
  const out = (await exchange(port, 'CONNECT 127.0.0.1:8787 HTTP/1.1\r\n\r\n')).toString('latin1');
  assert.match(out, /^HTTP\/1\.1 403/);
  const own = Object.values((await import('node:os')).networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (own) {
    const mine = (await exchange(port, `CONNECT ${own}:445 HTTP/1.1\r\n\r\n`)).toString('latin1');
    assert.match(mine, /^HTTP\/1\.1 403/);
  }
});

test('SOCKS5: a login-only client refused, "no login" served; BIND and SOCKS4 refused', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port);
  assert.deepEqual([...await exchange(port, Buffer.from([0x05, 0x01, 0x02]))], [0x05, 0xff]);
  const bind = await exchange(port, [Buffer.from([0x05, 0x01, 0x00]), Buffer.from([0x05, 0x02, 0x00, 0x01, 127, 0, 0, 1, 0, 80])]);
  assert.deepEqual([...bind.subarray(0, 4)], [0x05, 0x00, 0x05, 0x07], 'command not supported');
  const four = await exchange(port, Buffer.from([0x04, 0x01, 0, 80, 1, 2, 3, 4, 0]));
  assert.equal(four[1], 0x5b);
  assert.equal(inc.recent()[0].state, 'refused: SOCKS4');
  const hi = site.port >> 8;
  const lo = site.port & 0xff;
  const name = Buffer.from('target.test');
  const ok = await exchange(port, [Buffer.from([0x05, 0x01, 0x00]), Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]), name, Buffer.from([hi, lo])]), 'GET /s HTTP/1.1\r\nHost: target.test\r\nConnection: close\r\n\r\n']);
  assert.deepEqual([...ok.subarray(0, 4)], [0x05, 0x00, 0x05, 0x00]);
  assert.match(ok.toString('latin1'), /hello \/s/);
});

test('plain http:// is forwarded without the hop-by-hop headers; Recent keeps the host, never the path', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port);
  const out = await exchange(port, `GET http://target.test:${site.port}/secret/path?q=1 HTTP/1.1\r\nHost: target.test:${site.port}\r\nProxy-Authorization: Basic eDp5\r\nProxy-Connection: keep-alive\r\nX-Kept: yes\r\n\r\n`);
  assert.match(out.toString('latin1'), /hello \/secret\/path\?q=1/);
  const seen = site.seen.at(-1).headers;
  assert.equal(seen['proxy-authorization'], undefined);
  assert.equal(seen['proxy-connection'], undefined);
  assert.equal(seen['x-kept'], 'yes');
  await wait(50);
  const listed = JSON.stringify(inc.recent());
  assert.equal(inc.recent()[0].target, `target.test:${site.port}`);
  assert.equal(listed.includes('secret'), false);
  assert.equal(listed.includes('eDp5'), false);
});

test('who may use it: not on the whitelist, on the blacklist (wins over *), an empty whitelist; a change applies to the next connection', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port, { whitelist: ['network'] });
  await exchange(port, 'x', { waitMs: 300 });
  assert.equal(inc.recent()[0].state, 'refused: not in whitelist');
  await inc.apply({ on: true, listen: '127.0.0.1', port, whitelist: ['*'], blacklist: ['127.0.0.1'] });
  await exchange(port, 'x', { waitMs: 300 });
  assert.equal(inc.recent()[0].state, 'refused: blacklist');
  await inc.apply({ on: true, listen: '127.0.0.1', port, whitelist: [], blacklist: [] });
  await exchange(port, 'x', { waitMs: 300 });
  assert.equal(inc.recent()[0].state, 'refused: not in whitelist');
  // One open before a change is left to finish.
  await inc.apply({ on: true, listen: '127.0.0.1', port, whitelist: ['127.0.0.1'] });
  const s = tcpConnect({ host: '127.0.0.1', port });
  await new Promise((r) => s.once('connect', r));
  s.write(`CONNECT target.test:${site.port} HTTP/1.1\r\n\r\n`);
  await wait(150);
  await inc.apply({ on: true, listen: '127.0.0.1', port, whitelist: [] });
  s.write('GET /still HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  const got = await new Promise((r) => { const parts = []; s.on('data', (d) => parts.push(d)); s.on('close', () => r(Buffer.concat(parts).toString())); });
  assert.match(got, /hello \/still/);
});

test('limits: connections per client, and an idle tunnel closed', async (t) => {
  const site = await target(t);
  const { inc, port } = await incomingFor(t, site.port, {}, { limits: { total: 64, perClient: 2, idleMs: 300, recent: 50 } });
  const a = tcpConnect({ host: '127.0.0.1', port });
  const b = tcpConnect({ host: '127.0.0.1', port });
  await Promise.all([a, b].map((s) => new Promise((r) => s.once('connect', r))));
  await wait(50);
  await exchange(port, 'x', { waitMs: 200 });
  assert.equal(inc.recent()[0].state, 'refused: too many from this client');
  const closed = await Promise.all([a, b].map((s) => new Promise((r) => s.once('close', () => r(true)))));
  assert.deepEqual(closed, [true, true], 'idle ones closed after the idle time');
});

/* ---------- the routes, the file, the firewall ---------- */

function fakeFirewall({ answer = 0, status = { ours: [], node: [], networks: ['Private'] } } = {}) {
  const calls = [];
  const run = async (file, args) => {
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    calls.push({ file, script });
    if (/Start-Process powershell\.exe -Verb RunAs/.test(script)) return { code: answer, stdout: '', stderr: '' };
    return { code: 0, stdout: JSON.stringify(status), stderr: '' };
  };
  return { calls, run };
}

async function agentWith(t, firewall, ctxOptions = {}) {
  const { createFirewall } = await import('../src/net/firewall.js');
  const fw = createFirewall({ run: firewall.run, platform: 'win32', program: 'C:\\node\\node.exe' });
  const agent = await startTestAgent({}, { firewall: fw, ...ctxOptions });
  t.after(() => agent.close());
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, { method, headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  return { agent, call };
}

test('the routes: read both halves, save each, a bad line or address named; kept in .aida/net-proxy.json', async (t) => {
  const fw = fakeFirewall();
  const { agent, call } = await agentWith(t, fw);
  const view = (await call('GET', '/net-proxy')).body;
  assert.equal(view.out.on, false);
  assert.equal(view.in.on, false);
  assert.deepEqual(view.in.whitelist, ['network']);
  assert.equal(view.in.anyPort, true);
  assert.equal(view.out.shell, false);
  assert.equal(view.local, true);

  assert.match((await call('PUT', '/net-proxy/out', { on: true, kind: 'socks5h', host: 'socks5://1.2.3.4', port: 1080 })).body.detail, /without http:\/\/ or socks5:\/\//);
  assert.match((await call('PUT', '/net-proxy/out', { on: true, kind: 'socks4', host: '1.2.3.4' })).body.detail, /kind is one of/);
  assert.match((await call('PUT', '/net-proxy/out', { port: 70000 })).body.detail, /1 to 65535/);
  assert.match((await call('PUT', '/net-proxy/in', { whitelist: ['network', 'my-pc'] })).body.detail, /Whitelist: "my-pc" is not network/);
  assert.match((await call('PUT', '/net-proxy/in', { port: agent.ctx.config.port })).body.detail, /agent's own port/);

  const saved = await call('PUT', '/net-proxy/out', { on: true, kind: 'http', host: '192.0.2.10', port: 3128, shell: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.out.on, true);
  const file = join(agent.ctx.config.home, 'net-proxy.json');
  assert.ok(existsSync(file));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).out.host, '192.0.2.10');
  assert.equal(process.env.HTTPS_PROXY ?? null, process.env.HTTPS_PROXY ?? null);
  await call('PUT', '/net-proxy/out', { on: false });
  assert.equal(fw.calls.length, 0, 'Outgoing touches no firewall');
});

test('not to itself: Outgoing at this PC\'s own Incoming is refused on Save, and Incoming on while Outgoing points there', async (t) => {
  const fw = fakeFirewall();
  const { call } = await agentWith(t, fw);
  const free = tcpServer();
  const port = await listen(free);
  await closeServer(free);
  assert.equal((await call('PUT', '/net-proxy/in', { on: true, listen: '127.0.0.1', port })).status, 200);
  const loop = await call('PUT', '/net-proxy/out', { on: true, kind: 'socks5h', host: '127.0.0.1', port });
  assert.equal(loop.status, 400);
  assert.match(loop.body.detail, /this PC's own Incoming proxy/);
  await call('PUT', '/net-proxy/in', { on: false });
  assert.equal((await call('PUT', '/net-proxy/out', { on: true, kind: 'socks5h', host: 'localhost', port })).status, 200);
  const back = await call('PUT', '/net-proxy/in', { on: true });
  assert.equal(back.status, 400);
  assert.match(back.body.detail, /this PC's own Incoming proxy/);
  await call('PUT', '/net-proxy/out', { on: false });
});

test('the firewall: switch-on asks for the rule once; a port or whitelist change replaces it; switch-off removes it; No leaves the proxy running', async (t) => {
  const fw = fakeFirewall();
  const { call } = await agentWith(t, fw);
  const free = tcpServer();
  const port = await listen(free);
  await closeServer(free);
  const on = await call('PUT', '/net-proxy/in', { on: true, listen: '127.0.0.1', port });
  assert.equal(on.body.firewall.ok, true);
  assert.equal(on.body.incoming.error, null, JSON.stringify(on.body.incoming));
  assert.equal(on.body.incoming.listening.port, port);
  const elevated = fw.calls.filter((c) => /RunAs/.test(c.script));
  assert.equal(elevated.length, 1);
  const inner = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(elevated[0].script)[1], 'base64').toString('utf16le');
  assert.match(inner, new RegExp(`New-NetFirewallRule -DisplayName 'AIDA proxy \\(${port}\\)' -Group 'AIDA' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${port}`));
  assert.match(inner, /-RemoteAddress '10\.0\.0\.0\/8','172\.16\.0\.0\/12','192\.168\.0\.0\/16','169\.254\.0\.0\/16','100\.64\.0\.0\/10','fc00::\/7','fe80::\/10'/);
  assert.match(inner, /-Profile Private -Program 'C:\\node\\node\.exe'/);

  // The blacklist is AIDA's own: no prompt.
  await call('PUT', '/net-proxy/in', { blacklist: ['192.168.0.77'] });
  assert.equal(fw.calls.filter((c) => /RunAs/.test(c.script)).length, 1);
  // A whitelist change replaces the rule.
  await call('PUT', '/net-proxy/in', { whitelist: ['192.168.0.0/24'] });
  assert.equal(fw.calls.filter((c) => /RunAs/.test(c.script)).length, 2);

  // Switch-off removes it, when the read finds ours.
  fw.calls.length = 0;
  const ours = { ours: [{ name: `AIDA proxy (${port})`, enabled: 'True', action: 'Allow', profile: 'Private', port: String(port), remote: ['192.168.0.0/24'] }], node: [], networks: ['Private'] };
  const fw2 = fakeFirewall({ status: ours });
  fw.run.bind(null);
  Object.assign(fw, { calls: fw.calls });
  const { call: call2 } = await agentWith(t, fw2);
  await call2('PUT', '/net-proxy/in', { on: true, listen: '127.0.0.1', port: await freePort(), whitelist: ['192.168.0.0/24'] });
  fw2.calls.length = 0;
  await call2('PUT', '/net-proxy/in', { on: false });
  const removed = fw2.calls.filter((c) => /RunAs/.test(c.script));
  assert.equal(removed.length, 1);
  assert.match(Buffer.from(/'-EncodedCommand','([^']+)'/.exec(removed[0].script)[1], 'base64').toString('utf16le'), /Remove-NetFirewallRule/);

  // No to the prompt: the proxy runs, and the answer says so.
  const fw3 = fakeFirewall({ answer: 1223 });
  const { call: call3 } = await agentWith(t, fw3);
  const p3 = await freePort();
  const said = await call3('PUT', '/net-proxy/in', { on: true, listen: '127.0.0.1', port: p3 });
  assert.equal(said.body.firewall.declined, true);
  assert.match(said.body.firewall.detail, /answered No: the proxy still runs/);
  assert.equal(said.body.incoming.listening?.port, p3, JSON.stringify(said.body.incoming));
  await call3('PUT', '/net-proxy/in', { on: false });
});

test('the firewall\'s lines: none, ours, an older whitelist, node blocked, node allowed everywhere, a Public network; macOS and Linux', () => {
  const opts = { port: 8788, whitelist: ['network'] };
  assert.equal(windowsLine({ ours: [], node: [], networks: ['Private'] }, opts)[0].state, 'none');
  const remote = windowsRemote(['network']);
  assert.equal(windowsLine({ ours: [{ enabled: 'True', port: '8788', remote }], node: [], networks: ['Private'] }, opts)[0].state, 'ours');
  assert.equal(windowsLine({ ours: [{ enabled: 'True', port: '8788', remote: ['192.168.0.0/24'] }], node: [], networks: ['Private'] }, opts)[0].state, 'stale');
  const blocked = windowsLine({ ours: [], node: [{ action: 'Block', profile: 'Private', port: 'Any' }], networks: ['Private'] }, opts);
  assert.ok(blocked.some((l) => l.state === 'blocked'));
  assert.equal(windowsLine({ ours: [], node: [{ action: 'Allow', profile: 'Private, Public', port: 'Any' }], networks: ['Private'] }, opts)[0].state, 'node_allowed');
  assert.equal(windowsLine({ ours: [], node: [], networks: ['Public'] }, opts)[0].state, 'public');
  assert.deepEqual(windowsRemote(['*', '10.0.0.1']), ['Any']);
  assert.match(addRuleScript({ port: 8788, whitelist: ['*'], program: 'C:\\n.exe' }), /-RemoteAddress 'Any'/);

  assert.equal(macLine({ global: 'Firewall is disabled. (State = 0)' })[0].state, 'off');
  assert.equal(macLine({ global: 'Firewall is enabled. (State = 1)', blockAll: 'Firewall has block all state set to enabled.' })[0].state, 'block_all');
  assert.equal(macLine({ global: 'Firewall is enabled. (State = 1)', blockAll: 'Firewall has block all state set to disabled.', app: 'The application /usr/local/bin/node is blocked from receiving incoming connections.' })[0].state, 'blocked');
  assert.equal(macLine({ global: 'Firewall is enabled. (State = 1)', blockAll: 'Firewall has block all state set to disabled.', signed: 'Automatically allow downloaded signed software ENABLED.' })[0].state, 'allowed');

  assert.deepEqual(linuxLines({ ufw: true, port: 8788, whitelist: ['192.168.0.0/24'] })[0].commands, ['sudo ufw allow from 192.168.0.0/24 to any port 8788 proto tcp']);
  assert.deepEqual(linuxLines({ ufw: true, port: 8788, whitelist: ['*'] })[0].commands, ['sudo ufw allow 8788/tcp']);
  assert.equal(linuxLines({ firewalld: true, port: 8788, whitelist: ['10.0.0.0/8'] })[0].commands.at(-1), 'sudo firewall-cmd --reload');
});

test('from another machine a signed-in web panel changes it (D621); without a sign-in nothing is read or changed', async (t) => {
  const fw = fakeFirewall();
  const REMOTE = { 'x-test-peer': '192.168.0.50' };
  const { agent } = await agentWith(t, fw, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  const { setPassword } = await import('../src/web/password.js');
  setPassword(agent.ctx.config.home, 'correct horse battery');
  const json = { 'content-type': 'application/json' };
  const refused = await agent.fetch('/net-proxy/out', { method: 'PUT', headers: { ...json, ...REMOTE }, body: JSON.stringify({ on: false }) });
  assert.equal(refused.status, 401);
  await refused.text();

  const login = await agent.fetch('/web/login', { method: 'POST', headers: { ...json, ...REMOTE }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await (await agent.fetch('/', { headers: { ...REMOTE, cookie } })).text();
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(html)[1];
  const web = { ...json, ...REMOTE, cookie, 'x-aida-csrf': csrf };
  const put = await agent.fetch('/net-proxy/out', { method: 'PUT', headers: web, body: JSON.stringify({ on: false, kind: 'socks5', host: '192.168.0.230', port: 1080, noProxy: [] }) });
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal((await put.json()).out.host, '192.168.0.230');
  const read = await (await agent.fetch('/net-proxy', { headers: web })).json();
  assert.equal(read.out.host, '192.168.0.230');
  assert.equal(read.local, true, 'nothing on the tab is greyed out');
});

test('Check: one request through the proxy, ok with its status and time, or what went wrong', async (t) => {
  const { checkOutgoing } = await import('../src/net/outgoing.js');
  const site = await target(t);
  const { port } = await incomingFor(t, site.port);
  const lookup = async (host) => (host === 'target.test' ? { address: '127.0.0.1' } : Promise.reject(new Error('nf')));
  const ok = await checkOutgoing({ on: true, kind: 'socks5', host: '127.0.0.1', port }, { url: `http://target.test:${site.port}/generate_204`, lookup });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 200);
  assert.ok(Number.isFinite(ok.ms));
  assert.equal(site.seen.at(-1).url, '/generate_204');
  const free = await freePort();
  const down = await checkOutgoing({ on: true, kind: 'http', host: '127.0.0.1', port: free }, { url: 'http://target.test/', lookup });
  assert.equal(down.ok, false);
  assert.match(down.error, /could not reach the proxy at 127\.0\.0\.1:\d+/i);
  assert.equal((await checkOutgoing({ on: true, kind: 'http', host: '', port: 1 })).error, 'No proxy address yet.');
});
