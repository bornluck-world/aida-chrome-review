import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';

import { startTestAgent } from './helpers.js';
import { fakeCloudflared, freePort } from './fake-cloudflared.js';
import { isRemote, markTunnel } from '../src/middleware/remote.js';
import { linkCookie } from '../src/tunnel/gate.js';
import { DEFAULT_PORT, FILE, portProblem } from '../src/tunnel/settings.js';

/**
 * D649: Manage → Tunnel. The web panel through Cloudflare, on a listener of
 * its own: a bare 404 until the secret link is opened, then what another
 * machine gets. cloudflared is always a fake; the requests here are the ones
 * it would make, from this PC with the public hostname as `Host`.
 */

const PASSWORD = 'correct horse battery';
const TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MGFiY2RlZiIsInQiOiJhYmNkZWYtMTIzNCIsInMiOiJzZWNyZXRzZWNyZXQifQ==';
const HOST = 'plain-words-here.trycloudflare.com';

async function agentWithTunnel(t, { password = PASSWORD, cloudflared = fakeCloudflared(), found = '/usr/local/bin/cloudflared' } = {}) {
  const agent = await startTestAgent({}, { tunnel: { findBinary: () => found, spawn: cloudflared.spawn, connectMs: 2_000 } });
  t.after(() => agent.close());
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  if (password) assert.equal((await call('POST', '/web/password', { password })).status, 200);
  assert.equal((await call('PUT', '/tunnel', { port: await freePort() })).status, 200);
  return { agent, call, cloudflared };
}

async function until(call, kind, state) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await call('GET', '/tunnel');
    if (body[kind]?.state === state) return body;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`${kind} never reached ${state}`);
}

/** A request as cloudflared makes it. `fetch` cannot set `Host`. */
function through(agent, path, { method = 'GET', headers = {}, body = null, host = HOST, port = agent.ctx.tunnel.listeningPort } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { host, 'cf-ray': 'abc-SIN', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/** Everything Manage → Tunnel asks of the agent, and in another case. */
const TUNNEL_CALLS = [['GET', '/tunnel'], ['GET', '/TUNNEL'], ['PUT', '/tunnel', { port: 9999 }], ['PUT', '/tunnel/named', { hostname: 'x.example.com', token: TOKEN }],
  ['DELETE', '/tunnel/named'], ['POST', '/tunnel/named/secret'], ['POST', '/tunnel/quick/start'], ['POST', '/tunnel/quick/stop'], ['POST', '/Tunnel/Quick/stop']];

const pathOf = (url) => new URL(url).pathname;
const cookieFrom = (res) => res.headers['set-cookie'][0].split(';')[0];

async function quickOn(t, options) {
  const all = await agentWithTunnel(t, options);
  assert.equal((await all.call('POST', '/tunnel/quick/start')).status, 200);
  const view = await until(all.call, 'quick', 'on');
  return { ...all, view };
}

/** The link opened and the password given: the two cookies, and the CSRF token. */
async function signIn(agent, url, host = HOST) {
  const link = cookieFrom(await through(agent, pathOf(url), { host }));
  const login = await through(agent, '/web/login', { method: 'POST', host, headers: { cookie: link, origin: `https://${host}` }, body: { password: PASSWORD } });
  assert.equal(login.status, 200);
  const cookie = `${link}; ${cookieFrom(login)}`;
  const page = await through(agent, '/', { host, headers: { cookie } });
  return { link, login, cookie, page, csrf: /name="aida-csrf" content="([^"]+)"/.exec(page.text)?.[1] };
}

test('settings: a port of its own, not the agent\'s, MCP\'s or a browser\'s; everything in .aida/tunnel.json', async (t) => {
  const { agent, call } = await agentWithTunnel(t);
  const { home } = agent.ctx.config;
  assert.equal(DEFAULT_PORT, 8790);
  assert.equal(portProblem(8790, { agentPort: 8787, home }), null);
  assert.match(portProblem(8789, { agentPort: 8787, home }), /MCP's tunnel port/);
  assert.match(portProblem(8787, { agentPort: 8787, home }), /AIDA's own/);
  assert.equal((await call('PUT', '/tunnel', { port: 19222 })).status, 400);
  const file = join(home, FILE);
  assert.ok(existsSync(file));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(existsSync(join(home, 'mcp-server.json')), false, 'MCP\'s file is not touched');
});

test('no password, no tunnel; no cloudflared, no tunnel; a taken port is said', async (t) => {
  const bare = await agentWithTunnel(t, { password: null });
  const refused = await bare.call('POST', '/tunnel/quick/start');
  assert.equal(refused.status, 400);
  assert.match(refused.body.detail, /password first/);
  assert.equal(bare.cloudflared.spawned.length, 0);
  assert.equal(bare.agent.ctx.tunnel.listeningPort, null);

  const missing = await agentWithTunnel(t, { found: null });
  assert.match((await missing.call('POST', '/tunnel/quick/start')).body.detail, /not installed/);

  const { call, cloudflared } = await agentWithTunnel(t);
  const { body } = await call('GET', '/tunnel');
  const taken = tcpServer();
  await new Promise((r) => taken.listen(body.port, '127.0.0.1', r));
  t.after(() => taken.close());
  assert.match((await call('POST', '/tunnel/quick/start')).body.detail, /in use/);
  assert.equal(cloudflared.spawned.length, 0);
});

test('a stranger gets a bare 404 at every address, the login\'s too, and cannot lock it', async (t) => {
  const { agent } = await quickOn(t);
  for (const [method, path] of [['GET', '/'], ['GET', '/drawboard'], ['GET', '/health'], ['GET', '/ext/sidepanel/panel.js'], ['GET', '/electron/9222'], ['GET', '/open/not-the-secret-at-all'],
    ['POST', '/pair'], ['GET', '/tunnel'], ['POST', '/mcp'], ['GET', '/api/conversation-list']]) {
    const res = await through(agent, path, { method });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.text, '');
  }
  for (let i = 0; i < 6; i += 1) {
    assert.equal((await through(agent, '/web/login', { method: 'POST', body: { password: 'wrong wrong' } })).status, 404);
    assert.equal((await through(agent, '/api/conversation-list', { headers: { 'x-aida-password': 'wrong wrong' } })).status, 404);
  }
  assert.equal((await through(agent, '/', { headers: { authorization: `Bearer ${agent.token}` } })).status, 404, 'the token opens nothing but /api/');
  const { body } = await (async () => ({ body: await (await agent.fetch('/web/password', { headers: { authorization: `Bearer ${agent.token}` } })).json() }))();
  assert.equal(body.failures, 0);
  // The diagram frame has no cookie to send, and its files nothing private (D327).
  assert.equal((await through(agent, '/ext/sidepanel/mermaid-frame.html')).status, 200);
  assert.equal((await through(agent, '/ext/v-0123456789ab/vendor/mermaid.min.js')).status, 200);
});

test('the link, then the password, then the panel, as another machine has it', async (t) => {
  const { agent, view } = await quickOn(t);
  assert.match(view.quick.url, new RegExp(`^https://${HOST}/open/[A-Za-z0-9_-]{32}$`));
  const opened = await through(agent, pathOf(view.quick.url));
  assert.equal(opened.status, 200);
  assert.match(opened.headers['set-cookie'][0], /^aida_link=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\//);
  assert.ok(!opened.headers['set-cookie'][0].includes(pathOf(view.quick.url).split('/')[2]), 'the cookie is not the secret');
  assert.equal(opened.headers['referrer-policy'], 'no-referrer');
  assert.match(opened.text, /http-equiv="refresh" content="0;url=\/"/, 'a page, so the Strict session goes with the next one');

  const link = cookieFrom(opened);
  const login = await through(agent, '/', { headers: { cookie: link } });
  assert.match(login.text, /sign in/i);
  assert.equal((await through(agent, '/whoami', { headers: { cookie: link } })).status, 401);

  const me = await signIn(agent, view.quick.url);
  assert.match(me.login.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
  assert.match(me.page.text, /web\/shim\.js/);
  assert.equal((await through(agent, '/whoami', { headers: { cookie: me.cookie } })).status, 200);
  const change = (path, body, method = 'POST') => through(agent, path, { method, headers: { cookie: me.cookie, origin: `https://${HOST}`, 'x-aida-csrf': me.csrf }, body });
  // Any case: Express takes `/MCP` for `/mcp`.
  for (const path of ['/pair', '/PAIR', '/web/password', '/Web/Password', '/mcp', '/MCP', '/bridge/hello', '/Bridge/hello']) {
    const res = await change(path, { code: 'x', password: 'another password' });
    assert.equal(res.status, 403, path);
    assert.equal(JSON.parse(res.text).error, 'local_only', path);
  }
  const withToken = await through(agent, '/whoami', { headers: { cookie: me.cookie, authorization: `Bearer ${agent.token}` } });
  assert.equal(JSON.parse(withToken.text).error, 'token_not_accepted_remotely');
  // Manage → Tunnel is the extension's alone (D650); Manage → MCP is any panel's.
  for (const [method, path, body] of TUNNEL_CALLS) {
    const res = await change(path, body, method);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.deepEqual(JSON.parse(res.text), { error: 'token_required' }, `${method} ${path}`);
  }
  const mcp = await through(agent, '/mcp-server', { headers: { cookie: me.cookie } });
  assert.equal(mcp.status, 200);
  assert.equal(JSON.parse(mcp.text).tunnel.port, 8789);
  // On loopback or the LAN the session cookie is as it was: plain http.
  const local = await agent.fetch('/web/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  assert.doesNotMatch(local.headers.get('set-cookie'), /Secure/);
});

test('D650: a web panel on this PC is refused Manage → Tunnel too, and has Manage → MCP; the extension has both', async (t) => {
  const { agent, call } = await agentWithTunnel(t);
  const { port } = (await call('GET', '/tunnel')).body;
  const json = { 'content-type': 'application/json' };
  const login = await agent.fetch('/web/login', { method: 'POST', headers: json, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const csrf = /name="aida-csrf" content="([^"]+)"/.exec(await (await agent.fetch('/', { headers: { cookie } })).text())[1];
  const web = (method, path, body) => agent.fetch(path, { method, headers: { ...json, cookie, 'x-aida-csrf': csrf }, ...(body ? { body: JSON.stringify(body) } : {}) });
  for (const [method, path, body] of TUNNEL_CALLS) {
    const res = await web(method, path, body);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.deepEqual(await res.json(), { error: 'token_required' });
  }
  assert.equal((await web('GET', '/mcp-server')).status, 200);
  const after = (await call('GET', '/tunnel')).body;
  assert.equal(after.port, port, 'nothing was changed');
  assert.equal(after.named, null);
  assert.equal(after.quick.state, 'off');
});

test('/api/ takes the agent\'s token through a tunnel, never the password', async (t) => {
  const { agent, view } = await quickOn(t);
  assert.equal((await through(agent, '/api/conversation-list', { headers: { authorization: `Bearer ${agent.token}` } })).status, 200);
  assert.equal((await through(agent, '/api/conversation-list', { headers: { authorization: 'Bearer nope' } })).status, 404);
  const link = cookieFrom(await through(agent, pathOf(view.quick.url)));
  for (const path of ['/api/conversation-list', '/API/conversation-list']) {
    assert.equal((await through(agent, path, { headers: { cookie: link, 'x-aida-password': PASSWORD } })).status, 404, path);
  }
});

test('chat\'s socket: refused without the link, then by its own rules, and ended by Stop', async (t) => {
  const { agent, call, view } = await quickOn(t);
  const open = (headers) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${agent.ctx.tunnel.listeningPort}/ws/chat`, { headers: { host: HOST, origin: `https://${HOST}`, ...headers } });
    ws.on('open', () => resolve(ws));
    ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode); ws.terminate(); });
    ws.on('error', () => {});
  });
  assert.equal(await open({}), 404);
  const me = await signIn(agent, view.quick.url);
  assert.equal(await open({ cookie: me.link }), 401);
  assert.equal(await open({ cookie: me.cookie, origin: 'https://elsewhere.example' }), 403);
  const bearer = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${agent.ctx.tunnel.listeningPort}/ws/chat`, [`aida.bearer.${agent.token}`], { headers: { host: HOST, origin: `https://${HOST}`, cookie: me.link } });
    ws.on('unexpected-response', (_req, res) => { resolve(res.headers['x-aida-error']); ws.terminate(); });
    ws.on('error', () => {});
  });
  assert.equal(bearer, 'token_not_accepted_remotely');

  const ws = await open({ cookie: me.cookie });
  const ready = new Promise((r) => ws.on('message', (m) => r(JSON.parse(m))));
  ws.send(JSON.stringify({ type: 'hello', csrf: me.csrf }));
  assert.equal((await ready).type, 'ready');
  const closed = new Promise((r) => ws.on('close', r));
  await call('POST', '/tunnel/quick/stop');
  await closed;
  assert.equal(agent.ctx.tunnel.listeningPort, null);
});

test('the quick link is new on every start; the old one and its cookie end', async (t) => {
  const { agent, call, view } = await quickOn(t);
  const link = cookieFrom(await through(agent, pathOf(view.quick.url)));
  assert.equal((await through(agent, '/', { headers: { cookie: link } })).status, 200);
  await call('POST', '/tunnel/quick/stop');
  assert.equal((await call('GET', '/tunnel')).body.quick.url, null);
  await call('POST', '/tunnel/quick/start');
  const again = await until(call, 'quick', 'on');
  assert.notEqual(again.quick.url, view.quick.url);
  assert.equal((await through(agent, pathOf(view.quick.url))).status, 404);
  assert.equal((await through(agent, '/', { headers: { cookie: link } })).status, 404);
});

test('the named tunnel: a fixed link until New secret, which ends what it let in; both run at once', async (t) => {
  const { agent, call, cloudflared } = await quickOn(t);
  assert.equal((await call('POST', '/tunnel/named/start')).status, 400);
  assert.equal((await call('PUT', '/tunnel/named', { hostname: 'https://aida.example.com', token: TOKEN })).status, 400);
  const saved = await call('PUT', '/tunnel/named', { hostname: 'aida.example.com', token: TOKEN });
  assert.equal(saved.body.named.token, '••••fQ==');
  assert.ok(!JSON.stringify(saved.body).includes(TOKEN));
  assert.equal(saved.body.named.service, `http://127.0.0.1:${saved.body.port}`);
  await call('POST', '/tunnel/named/start');
  const view = await until(call, 'named', 'on');
  assert.equal(view.quick.state, 'on');
  const run = cloudflared.spawned.at(-1);
  assert.equal(run.env.TUNNEL_TOKEN, TOKEN);
  assert.ok(!run.args.includes(TOKEN));
  assert.match(view.named.url, /^https:\/\/aida\.example\.com\/open\//);

  const host = 'aida.example.com';
  const me = await signIn(agent, view.named.url, host);
  const ws = new WebSocket(`ws://127.0.0.1:${agent.ctx.tunnel.listeningPort}/ws/chat`, { headers: { host, origin: `https://${host}`, cookie: me.cookie } });
  await new Promise((r) => ws.on('open', r));
  ws.on('error', () => {});
  const closed = new Promise((r) => ws.on('close', r));
  const renewed = await call('POST', '/tunnel/named/secret');
  assert.notEqual(renewed.body.named.url, view.named.url);
  assert.equal((await through(agent, '/', { host, headers: { cookie: me.cookie } })).status, 404);
  await closed;

  await call('POST', '/tunnel/named/stop');
  assert.equal((await call('GET', '/tunnel')).body.quick.state, 'on', 'the other runs on');
  const removed = await call('DELETE', '/tunnel/named');
  assert.equal(removed.body.named, null);
  assert.ok(!readFileSync(join(agent.ctx.config.home, FILE), 'utf8').includes(TOKEN));
});

test('a new port moves a running tunnel; the MCP tunnels are apart; stopping the agent stops it', async (t) => {
  const { agent, call, cloudflared } = await quickOn(t);
  const port = await freePort();
  await call('PUT', '/tunnel', { port });
  await until(call, 'quick', 'on');
  assert.equal(agent.ctx.tunnel.listeningPort, port);
  assert.ok(cloudflared.spawned.at(-1).args.includes(`http://127.0.0.1:${port}`));
  const mcp = (await call('GET', '/mcp-server')).body;
  assert.equal(mcp.tunnel.quick.state, 'off');
  assert.equal(mcp.tunnel.port, 8789);
  await agent.ctx.tunnel.stopAll();
  assert.equal(agent.ctx.tunnel.listeningPort, null);
  assert.ok(cloudflared.spawned.every((s) => s.child.killed));
});

test('on the agent\'s own port, what Cloudflare forwarded is another machine\'s', async (t) => {
  const { agent } = await agentWithTunnel(t);
  const port = Number(new URL(agent.base).port);
  const token = { authorization: `Bearer ${agent.token}` };
  assert.equal((await through(agent, '/whoami', { port, headers: token })).status, 403);
  assert.equal((await through(agent, '/pair', { port, method: 'POST', body: { code: 'x' } })).status, 403);
  assert.equal((await agent.fetch('/whoami', { headers: token })).status, 200, 'and this PC is still this PC');

  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(isRemote(req), false);
  assert.equal(isRemote({ ...req, headers: { 'cdn-loop': 'cloudflare' } }), true);
  assert.equal(isRemote({ ...req, socket: { remoteAddress: '100.64.0.9' } }), true);
  markTunnel(req, 'quick');
  assert.equal(isRemote(req), true);
  assert.notEqual(linkCookie('a'.repeat(32)), linkCookie('b'.repeat(32)));
});
