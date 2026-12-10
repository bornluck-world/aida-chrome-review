import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer as tcpServer } from 'node:net';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { effectiveMode } from '../src/shell/policy.js';
import { findCloudflared, installHint, runTunnel } from '../src/mcp/cloudflared.js';
import { FILE, hostnameProblem, localEnabled, portProblem, readSettings, tokenProblem } from '../src/mcp/settings.js';

/**
 * D613: Manage → MCP → "As MCP Server". The local switch, and Cloudflare
 * tunnels that reach an MCP-only listener of their own. cloudflared is always
 * a fake here: no test opens a real tunnel or reaches Cloudflare.
 */

const TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MGFiY2RlZiIsInQiOiJhYmNkZWYtMTIzNCIsInMiOiJzZWNyZXRzZWNyZXQifQ==';

async function freePort() {
  const s = tcpServer();
  const port = await new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  await new Promise((r) => s.close(() => r()));
  return port;
}

/**
 * A cloudflared that prints what the real one does and exits when killed.
 * `say: false` prints nothing (a tunnel that never connects); `die` exits
 * on its own after printing an error.
 */
function fakeCloudflared({ say = true, die = false } = {}) {
  const spawned = [];
  const spawn = (bin, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return true;
      child.killed = true;
      setImmediate(() => child.emit('exit', null, 'SIGTERM'));
      return true;
    };
    spawned.push({ bin, args, env: options.env, child });
    setImmediate(() => {
      if (die) {
        child.stderr.write('ERR failed to request quick Tunnel: 429 Too Many Requests\n');
        setImmediate(() => child.emit('exit', 1, null));
        return;
      }
      if (!say) return;
      if (args.includes('--url')) {
        child.stderr.write('INF Requesting new quick Tunnel on trycloudflare.com...\n');
        child.stderr.write('INF |  https://plain-words-here.trycloudflare.com                    |\n');
      }
      child.stderr.write('INF Registered tunnel connection connIndex=0 location=sin01 protocol=quic\n');
    });
    return child;
  };
  return { spawn, spawned };
}

async function agentWithTunnels(t, { cloudflared = fakeCloudflared(), found = 'C:\\cf\\cloudflared.exe', overrides = {}, ctxOptions = {} } = {}) {
  const agent = await startTestAgent(overrides, {
    mcpServer: { findBinary: () => found, spawn: cloudflared.spawn, connectMs: 2_000 },
    ...ctxOptions,
  });
  t.after(() => agent.close());
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { agent, call, cloudflared };
}

/** Wait until a tunnel says `state`, reading the view the tab reads. */
async function until(call, kind, state) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await call('GET', '/mcp-server');
    const t = kind === 'named' ? body.tunnel.named : body.tunnel.quick;
    if (t?.state === state) return body;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`${kind} never reached ${state}`);
}

const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

/** An MCP client over the tunnel's listener: initialize, then list the tools. */
async function toolsAt(url, { headers = {} } = {}) {
  const init = await fetch(url, {
    method: 'POST',
    headers: { ...MCP_HEADERS, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
  });
  if (init.status !== 200) return { status: init.status };
  const session = init.headers.get('mcp-session-id');
  await fetch(url, { method: 'POST', headers: { ...MCP_HEADERS, ...headers, 'mcp-session-id': session }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  const list = await fetch(url, {
    method: 'POST',
    headers: { ...MCP_HEADERS, ...headers, 'mcp-session-id': session },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const body = await list.json();
  return { status: list.status, session, tools: (body.result?.tools ?? []).map((tool) => tool.name).sort() };
}

const listenerUrl = (agent, secret) => `http://127.0.0.1:${agent.ctx.mcpServer.listeningPort}/mcp/${secret}`;
const secretOf = (url) => url.split('/mcp/')[1];

/* ---------- settings ---------- */

test('the port, hostname and token are checked as typed', () => {
  assert.equal(portProblem(8789), null);
  assert.match(portProblem(8787, 8787), /AIDA's own port/);
  assert.match(portProblem(19222), /debugging port/);
  assert.match(portProblem(19223), /debugging port/);
  assert.match(portProblem(80), /1024 to 65535/);
  assert.match(portProblem('x'), /1024 to 65535/);

  assert.equal(hostnameProblem('mcp.example.com'), null);
  assert.match(hostnameProblem('https://mcp.example.com'), /without https/);
  assert.match(hostnameProblem('mcp.example.com/mcp'), /no path/);
  assert.match(hostnameProblem('localhost'), /not a hostname/);
  assert.match(hostnameProblem(''), /public hostname/);

  assert.equal(tokenProblem(TOKEN), null);
  assert.match(tokenProblem('short'), /not a tunnel token/);
  assert.match(tokenProblem(`${TOKEN} extra`), /no spaces/);
});

test('nothing is in config.json: the file in .aida decides, and config.mcp.enabled only until it is used', () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-mcp-'));
  try {
    assert.deepEqual(readSettings(home).tunnel, { port: 8789, browserTools: false, shell: 'off', quick: { secret: null }, named: null });
    assert.equal(localEnabled({ home, mcp: { enabled: true } }), true, 'the older place, before the tab is used');
    assert.equal(localEnabled({ home }), false);
    writeFileSync(join(home, FILE), JSON.stringify({ local: { enabled: false } }));
    assert.equal(localEnabled({ home, mcp: { enabled: true } }), false, 'the tab wins');
    writeFileSync(join(home, FILE), JSON.stringify({ local: { enabled: true }, tunnel: { shell: 'everything', port: 9000 } }));
    assert.equal(localEnabled({ home }), true);
    assert.equal(readSettings(home).tunnel.shell, 'off', 'an unknown shell choice is off');
    assert.equal(readSettings(home).tunnel.port, 9000);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/* ---------- cloudflared ---------- */

test('cloudflared is found on PATH, then where its installers put it; the install line is never run', () => {
  const env = { PATH: 'C:\\a;C:\\b', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\LAD' };
  assert.equal(findCloudflared({ env, platform: 'win32', exists: (p) => p === join('C:\\b', 'cloudflared.exe') }), join('C:\\b', 'cloudflared.exe'));
  assert.equal(findCloudflared({ env, platform: 'win32', exists: (p) => p === join('C:\\PF86', 'cloudflared', 'cloudflared.exe') }), join('C:\\PF86', 'cloudflared', 'cloudflared.exe'));
  assert.equal(findCloudflared({ env, platform: 'win32', exists: (p) => p === join('C:\\LAD', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe') }), join('C:\\LAD', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
  assert.equal(findCloudflared({ env, platform: 'win32', exists: () => false }), null);
  assert.equal(findCloudflared({ env: { PATH: '' }, platform: 'darwin', exists: (p) => p === '/opt/homebrew/bin/cloudflared' }), '/opt/homebrew/bin/cloudflared');

  assert.equal(installHint('win32').command, 'winget install --id Cloudflare.cloudflared');
  assert.equal(installHint('darwin').command, 'brew install cloudflared');
  assert.match(installHint('linux').url, /developers\.cloudflare\.com/);
});

test('a named tunnel\'s token goes in through the environment, never the command line', async () => {
  const cf = fakeCloudflared();
  const states = [];
  const run = runTunnel({ bin: 'cf', kind: 'named', port: 8789, token: TOKEN, spawn: cf.spawn, onState: (s) => states.push(s.state) });
  await new Promise((r) => setTimeout(r, 30));
  const { args, env } = cf.spawned[0];
  assert.deepEqual(args, ['tunnel', '--no-autoupdate', 'run']);
  assert.ok(!args.join(' ').includes(TOKEN));
  assert.equal(env.TUNNEL_TOKEN, TOKEN);
  assert.deepEqual(states, ['on']);
  run.stop();
});

test('a tunnel that never connects is stopped and said so; one that dies keeps its last lines', async () => {
  const quiet = fakeCloudflared({ say: false });
  const said = [];
  runTunnel({ bin: 'cf', kind: 'quick', port: 8789, spawn: quiet.spawn, connectMs: 60, onState: (s) => said.push(s) });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(said.at(-1).state, 'error');
  assert.match(said.at(-1).error, /did not connect/);
  assert.ok(quiet.spawned[0].child.killed);

  const dying = fakeCloudflared({ die: true });
  const died = [];
  runTunnel({ bin: 'cf', kind: 'quick', port: 8789, spawn: dying.spawn, onState: (s) => died.push(s) });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(died.at(-1).state, 'error');
  assert.match(died.at(-1).error, /cloudflared stopped \(exit 1\)/);
  assert.match(died.at(-1).lines.join('\n'), /429 Too Many Requests/);
});

/* ---------- the shell clamp ---------- */

test('a tunnel client\'s shell is the tab\'s choice, never looser than the local one, and never config.json\'s mcpShellMode', () => {
  assert.equal(effectiveMode({ shellMode: 'auto', mcpShellMode: 'off' }, 'tunnel', 'auto'), 'auto');
  assert.equal(effectiveMode({ shellMode: 'approve' }, 'tunnel', 'auto'), 'approve');
  assert.equal(effectiveMode({ shellMode: 'off' }, 'tunnel', 'auto'), 'off');
  assert.equal(effectiveMode({ shellMode: 'auto' }, 'tunnel', 'off'), 'off');
  assert.equal(effectiveMode({ shellMode: 'auto' }, 'tunnel', null), 'off', 'nothing said is off');
  assert.equal(effectiveMode({ shellMode: 'auto' }, 'tunnel', 'everything'), 'off');
  assert.equal(effectiveMode({ shellMode: 'allowlist' }, 'tunnel', 'auto'), 'allowlist');
});

/* ---------- tunnels end to end, with a fake cloudflared ---------- */

test('the quick tunnel: a URL with a secret, an MCP-only listener behind it, and nothing else reachable', async (t) => {
  const { agent, call, cloudflared } = await agentWithTunnels(t);
  const port = await freePort();
  assert.equal((await call('PUT', '/mcp-server/tunnel', { port })).status, 200);
  assert.equal((await call('POST', '/mcp-server/quick/start')).status, 200);
  const view = await until(call, 'quick', 'on');

  const { url } = view.tunnel.quick;
  assert.match(url, /^https:\/\/plain-words-here\.trycloudflare\.com\/mcp\/[A-Za-z0-9_-]{32}$/);
  assert.equal(view.tunnel.quick.claudeCode, `claude mcp add --transport http aida ${url}`);
  assert.deepEqual(cloudflared.spawned[0].args, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);
  assert.equal(agent.ctx.mcpServer.listeningPort, port);

  const secret = secretOf(url);
  // Both off: a client connects and is offered nothing.
  assert.deepEqual((await toolsAt(listenerUrl(agent, secret))).tools, []);
  // The secret in a header works as well as in the path.
  assert.equal((await toolsAt(`http://127.0.0.1:${port}/mcp`, { headers: { authorization: `Bearer ${secret}` } })).status, 200);

  // Everything else is a bare 404: a wrong secret, the agent's own routes.
  for (const path of ['/mcp/wrong-secret-wrong-secret', '/mcp', '/health', '/exec', '/pair', '/bridge', `/x/${secret}`]) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: MCP_HEADERS, body: '{}' });
    assert.equal(res.status, 404, path);
  }
  // No event stream: quick tunnels do not carry one.
  assert.equal((await fetch(listenerUrl(agent, secret))).status, 405);
  // On 127.0.0.1 only.
  assert.equal(agent.ctx.mcpServer.listeningPort, port);
});

test('what a tunnel client may use follows the tab, and a change starts its sessions again', async (t) => {
  const { agent, call } = await agentWithTunnels(t, { overrides: { shellMode: 'auto' } });
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('POST', '/mcp-server/quick/start');
  const secret = secretOf((await until(call, 'quick', 'on')).tunnel.quick.url);
  const before = await toolsAt(listenerUrl(agent, secret));
  assert.deepEqual(before.tools, []);

  await call('PUT', '/mcp-server/tunnel', { browserTools: true, shell: 'auto' });
  // The old session is gone: its client starts again and sees the new tools.
  const stale = await fetch(listenerUrl(agent, secret), {
    method: 'POST',
    headers: { ...MCP_HEADERS, 'mcp-session-id': before.session },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
  });
  assert.equal(stale.status, 404);
  assert.deepEqual((await toolsAt(listenerUrl(agent, secret))).tools, ['get_job_output', 'get_page_content', 'kill_job', 'list_tabs', 'open_url', 'run_shell']);

  const { body } = await call('GET', '/mcp-server');
  assert.equal(body.tunnel.effectiveShell, 'auto');
  assert.equal(body.tunnel.ownShell, 'auto');
  assert.equal((await call('PUT', '/mcp-server/tunnel', { shell: 'everything' })).status, 400);
});

test('the quick tunnel gets a new secret on every start, and the old URL stops working', async (t) => {
  const { agent, call } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('POST', '/mcp-server/quick/start');
  const first = secretOf((await until(call, 'quick', 'on')).tunnel.quick.url);
  await call('POST', '/mcp-server/quick/stop');
  assert.equal(agent.ctx.mcpServer.listeningPort, null, 'no tunnel running, no listener');
  await call('POST', '/mcp-server/quick/start');
  const second = secretOf((await until(call, 'quick', 'on')).tunnel.quick.url);
  assert.notEqual(first, second);
  assert.equal((await toolsAt(listenerUrl(agent, first))).status, 404);
  assert.equal((await toolsAt(listenerUrl(agent, second))).status, 200);
});

test('the named tunnel: token and hostname saved in .aida, a fixed URL, a secret kept until New secret', async (t) => {
  const { agent, call, cloudflared } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  assert.equal((await call('POST', '/mcp-server/named/start')).status, 400, 'nothing to start yet');
  assert.match((await call('PUT', '/mcp-server/named', { hostname: 'https://mcp.example.com', token: TOKEN })).body.detail, /without https/);

  const saved = await call('PUT', '/mcp-server/named', { hostname: 'MCP.Example.com', token: TOKEN });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.tunnel.named.hostname, 'mcp.example.com');
  assert.equal(saved.body.tunnel.named.token, `\u2022\u2022\u2022\u2022${TOKEN.slice(-4)}`, 'the token never comes back whole');
  assert.ok(!JSON.stringify(saved.body).includes(TOKEN));

  const file = JSON.parse(readFileSync(join(agent.ctx.config.home, FILE), 'utf8'));
  assert.equal(file.tunnel.named.token, TOKEN);
  assert.ok(!existsSync(join(agent.ctx.config.home, 'config.json')) || !readFileSync(join(agent.ctx.config.home, 'config.json'), 'utf8').includes(TOKEN));

  await call('POST', '/mcp-server/named/start');
  const on = await until(call, 'named', 'on');
  const url = on.tunnel.named.url;
  assert.match(url, /^https:\/\/mcp\.example\.com\/mcp\/[A-Za-z0-9_-]{32}$/);
  assert.equal(cloudflared.spawned.at(-1).env.TUNNEL_TOKEN, TOKEN);

  // Restarted: the same URL.
  await call('POST', '/mcp-server/named/stop');
  await call('POST', '/mcp-server/named/start');
  assert.equal((await until(call, 'named', 'on')).tunnel.named.url, url);
  assert.equal((await toolsAt(listenerUrl(agent, secretOf(url)))).status, 200);

  // New secret: the old URL is cut off at once, the tunnel still running.
  const renewed = await call('POST', '/mcp-server/named/secret');
  assert.notEqual(renewed.body.tunnel.named.url, url);
  assert.equal((await toolsAt(listenerUrl(agent, secretOf(url)))).status, 404);
  assert.equal((await toolsAt(listenerUrl(agent, secretOf(renewed.body.tunnel.named.url)))).status, 200);

  // Saved again with the token left empty: the old one is kept.
  assert.equal((await call('PUT', '/mcp-server/named', { hostname: 'mcp.example.com', token: '' })).status, 200);
  assert.equal(JSON.parse(readFileSync(join(agent.ctx.config.home, FILE), 'utf8')).tunnel.named.token, TOKEN);

  // Removed: stopped and forgotten.
  const removed = await call('DELETE', '/mcp-server/named');
  assert.equal(removed.body.tunnel.named, null);
  assert.equal(JSON.parse(readFileSync(join(agent.ctx.config.home, FILE), 'utf8')).tunnel.named, null);
});

test('both tunnels run at once, each with its own secret; stopping one leaves the other working', async (t) => {
  const { agent, call } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('PUT', '/mcp-server/named', { hostname: 'mcp.example.com', token: TOKEN });
  await call('POST', '/mcp-server/quick/start');
  await call('POST', '/mcp-server/named/start');
  await until(call, 'quick', 'on');
  const both = await until(call, 'named', 'on');
  const quick = secretOf(both.tunnel.quick.url);
  const named = secretOf(both.tunnel.named.url);
  assert.notEqual(quick, named);

  await call('POST', '/mcp-server/quick/stop');
  assert.equal((await toolsAt(listenerUrl(agent, quick))).status, 404, 'a stopped tunnel\'s secret no longer works');
  assert.equal((await toolsAt(listenerUrl(agent, named))).status, 200);
});

test('a port already taken is said, and cloudflared is not started; a missing cloudflared is said too', async (t) => {
  const { call, cloudflared } = await agentWithTunnels(t);
  const blocker = tcpServer();
  const port = await new Promise((r) => blocker.listen(0, '127.0.0.1', () => r(blocker.address().port)));
  t.after(() => blocker.close());
  await call('PUT', '/mcp-server/tunnel', { port });
  const started = await call('POST', '/mcp-server/quick/start');
  assert.equal(started.status, 400);
  assert.match(started.body.detail, new RegExp(`Port ${port} is in use`));
  assert.equal(cloudflared.spawned.length, 0);

  const { call: bare } = await agentWithTunnels(t, { found: null });
  const missing = await bare('POST', '/mcp-server/quick/start');
  assert.equal(missing.status, 400);
  assert.match(missing.body.detail, /cloudflared is not installed/);
  assert.equal((await bare('GET', '/mcp-server')).body.tunnel.cloudflared.install.command !== undefined, true);
});

test('changing the port moves a running tunnel to it', async (t) => {
  const { agent, call, cloudflared } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('POST', '/mcp-server/quick/start');
  await until(call, 'quick', 'on');
  const next = await freePort();
  assert.equal((await call('PUT', '/mcp-server/tunnel', { port: next })).status, 200);
  const view = await until(call, 'quick', 'on');
  assert.equal(agent.ctx.mcpServer.listeningPort, next);
  assert.deepEqual(cloudflared.spawned.at(-1).args.at(-1), `http://127.0.0.1:${next}`);
  assert.ok(cloudflared.spawned[0].child.killed, 'the old cloudflared is stopped');
  assert.equal((await toolsAt(listenerUrl(agent, secretOf(view.tunnel.quick.url)))).status, 200);
  assert.equal((await call('PUT', '/mcp-server/tunnel', { port: 8787 })).status, 400, 'not AIDA\'s own port');
});

test('stopping the agent stops its tunnels and closes the listener', async (t) => {
  const { agent, call, cloudflared } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('POST', '/mcp-server/quick/start');
  await until(call, 'quick', 'on');
  await agent.ctx.mcpServer.stopAll();
  assert.ok(cloudflared.spawned[0].child.killed);
  assert.equal(agent.ctx.mcpServer.listeningPort, null);
});

/* ---------- the local switch ---------- */

test('the local switch turns the agent\'s own /mcp on and off, and is kept in .aida', async (t) => {
  const { agent, call } = await agentWithTunnels(t);
  const init = () => agent.fetch('/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, ...MCP_HEADERS },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
  });
  assert.equal((await init()).status, 404, 'off by default');
  const on = await call('PUT', '/mcp-server/local', { enabled: true });
  assert.equal(on.body.local.enabled, true);
  assert.equal((await init()).status, 200);
  assert.equal(JSON.parse(readFileSync(join(agent.ctx.config.home, FILE), 'utf8')).local.enabled, true);
  assert.match(on.body.local.claudeCode, /^claude mcp add aida -- node ".*stdio\.js"$/);
  await call('PUT', '/mcp-server/local', { enabled: false });
  assert.equal((await init()).status, 404);
  assert.equal((await call('PUT', '/mcp-server/local', { enabled: 'yes' })).status, 400);
});

/* ---------- waiting for an OK ---------- */

test('a tunnel client\'s command that needs an OK is listed until it is answered', async (t) => {
  const { agent } = await agentWithTunnels(t);
  const job = { id: 'job-1', command: 'Get-Date', shellLabel: 'PowerShell', state: 'awaiting_approval' };
  const done = agent.ctx.mcpServer.awaiting(job, { peer: 'tunnel-quick', via: 'quick', purpose: 'the time' });
  let view = agent.ctx.mcpServer.view();
  assert.deepEqual(view.waiting.map((w) => [w.jobId, w.command, w.via, w.shell, w.purpose]), [['job-1', 'Get-Date', 'quick', 'PowerShell', 'the time']]);
  done();
  view = agent.ctx.mcpServer.view();
  assert.deepEqual(view.waiting, []);
});

/* ---------- from another machine ---------- */

test('the view for another machine holds no URL or output; a signed-in web panel gets the whole view and changes it (D621)', async (t) => {
  const { agent, call } = await agentWithTunnels(t);
  await call('PUT', '/mcp-server/tunnel', { port: await freePort() });
  await call('POST', '/mcp-server/quick/start');
  await until(call, 'quick', 'on');
  const remote = agent.ctx.mcpServer.view({ local: false });
  assert.equal(remote.tunnel.quick.state, 'on');
  assert.equal(remote.tunnel.quick.url, null);
  assert.deepEqual(remote.tunnel.quick.lines, []);
  assert.equal(remote.tunnel.cloudflared.path, 'installed');

  // From another machine (D621): a signed-in web panel reads all of it, the
  // URL included, and changes it; without a sign-in, nothing.
  const REMOTE = { 'x-test-peer': '192.168.0.50' };
  const json = { 'content-type': 'application/json' };
  const { agent: far, call: here } = await agentWithTunnels(t, { ctxOptions: { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress } });
  const refused = await far.fetch('/mcp-server/local', { method: 'PUT', headers: { ...json, ...REMOTE }, body: '{}' });
  assert.equal(refused.status, 401);
  await refused.text();
  await here('POST', '/web/password', { password: 'correct horse battery' });
  const login = await far.fetch('/web/login', { method: 'POST', headers: { ...json, ...REMOTE }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await (await far.fetch('/', { headers: { ...REMOTE, cookie } })).text();
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(html)[1];
  const web = { ...json, ...REMOTE, cookie, 'x-aida-csrf': csrf };
  const port = await freePort();
  const saved = await far.fetch('/mcp-server/tunnel', { method: 'PUT', headers: web, body: JSON.stringify({ port }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  const started = await far.fetch('/mcp-server/quick/start', { method: 'POST', headers: web, body: '{}' });
  assert.equal(started.status, 200);
  await started.text();
  await until(here, 'quick', 'on');
  const read = await (await far.fetch('/mcp-server', { headers: web })).json();
  assert.equal(read.tunnel.quick.state, 'on');
  assert.match(read.tunnel.quick.url ?? '', /^https:\/\//, 'the URL, to copy from the web panel');
});
