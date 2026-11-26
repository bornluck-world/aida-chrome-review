import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { WebSocket, WebSocketServer } from 'ws';

import { startTestAgent } from './helpers.js';
import { describeVersion, devtoolsFile, normalizePorts, portOf } from '../src/electron/debug.js';

/**
 * `/electron/<port>` (D503): an app's DevTools from a browser on the LAN or
 * Tailscale, through the agent. A fake app stands in for Antigravity: its
 * `/json/*`, its `/devtools/*` files and one page's socket.
 */

const PASSWORD = 'correct horse battery';
const json = { 'content-type': 'application/json' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Antigravity/1.107.0 Chrome/142.0.7444.175 Electron/39.2.3 Safari/537.36';

async function fakeApp(t) {
  const seen = { origins: [] };
  const server = createServer((req, res) => {
    const { port } = server.address();
    const send = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (req.url === '/json/version') {
      return send(200, 'application/json', JSON.stringify({ Browser: 'Chrome/142.0.7444.175', 'User-Agent': UA, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/b-1` }));
    }
    if (req.url === '/json/list') {
      const front = (page, id) => `https://chrome-devtools-frontend.appspot.com/serve_rev/@abc/${page}?ws=127.0.0.1:${port}/devtools/page/${id}`;
      return send(200, 'application/json', JSON.stringify([
        { id: 'PAGE1', type: 'page', title: '<b>Main</b> window', url: 'vscode-file://workbench.html', devtoolsFrontendUrl: front('inspector.html', 'PAGE1'), webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/PAGE1` },
        { id: 'FRAME1', type: 'iframe', title: 'frame', url: 'https://x/', devtoolsFrontendUrl: front('inspector.html', 'FRAME1'), webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/FRAME1` },
        { id: 'WORK1', type: 'worker', title: 'worker', url: 'blob:x', devtoolsFrontendUrl: front('worker_app.html', 'WORK1'), webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/WORK1` },
        { id: '../bad', type: 'page', title: 'bad id', webSocketDebuggerUrl: 'ws://x' },
      ]));
    }
    if (req.url === '/devtools/inspector.html') return send(200, 'text/html', '<!doctype html><script type="module" src="./entrypoints/inspector/inspector.js"></script>');
    if (req.url === '/devtools/entrypoints/inspector/inspector.js') return send(200, 'text/javascript', `import './x.js';${' '.repeat(2000)}`);
    return send(404, 'text/plain', 'no');
  });
  const wss = new WebSocketServer({ server, path: '/devtools/page/PAGE1' });
  wss.on('connection', (ws, req) => {
    seen.origins.push(req.headers.origin ?? null);
    ws.on('message', (data, isBinary) => ws.send(isBinary ? data : `echo:${data}`, { binary: isBinary }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(r); }));
  return { port: server.address().port, seen };
}

async function signedIn(agent, headers = {}) {
  await agent.fetch('/web/password', {
    method: 'POST', headers: { ...json, authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ password: PASSWORD }),
  });
  const res = await agent.fetch('/web/login', { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify({ password: PASSWORD }) });
  return res.headers.get('set-cookie').split(';')[0];
}

const bearer = (agent) => ({ ...json, authorization: `Bearer ${agent.token}` });

/** A socket's handshake: `{ ws }` once open, or `{ status, error }` when refused. */
function connect(url, { origin, headers = {} } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { origin, headers });
    ws.once('open', () => resolve({ ws }));
    ws.once('unexpected-response', (_req, res) => resolve({ status: res.statusCode, error: res.headers['x-aida-error'] }));
    ws.once('error', (err) => resolve({ error: err.message }));
  });
}

const nextMessage = (ws) => new Promise((resolve) => ws.once('message', (data, isBinary) => resolve(isBinary ? data : String(data))));

test('ports, versions and file paths are read strictly', () => {
  assert.equal(portOf('29222'), 29222);
  assert.equal(portOf(9222), 9222);
  for (const bad of ['0', '65536', '9222x', '', null, -1, 1.5]) assert.equal(portOf(bad), null, String(bad));
  assert.deepEqual(normalizePorts([9222, '29222', 9222, 8787, 'x', 70000], 8787), [9222, 29222], 'sorted, once, never the agent\'s own');
  assert.deepEqual(describeVersion({ Browser: 'Chrome/142.0.7444.175', 'User-Agent': UA }), { app: 'Antigravity 1.107.0', electron: '39.2.3', chrome: '142.0.7444.175' });
  assert.equal(describeVersion({ Browser: 'Chrome/142.0.1.2', 'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.1.2 Safari/537.36' }).app, 'Chrome');
  assert.equal(devtoolsFile('entrypoints/inspector/inspector.js'), 'entrypoints/inspector/inspector.js');
  for (const bad of ['../json/list', 'a/../../x', 'a//b', '/abs', 'a\\b', '%2e%2e/x', '.hidden', 'a/./b', '']) assert.equal(devtoolsFile(bad), null, bad);
});

test('Manage → Debug ports: added and removed on this PC only, written to config, each probed', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  assert.deepEqual((await (await agent.fetch('/debug-ports', { headers: bearer(agent) })).json()).ports, []);

  const added = await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ port: app.port }) });
  assert.equal(added.status, 200);
  const [row] = (await added.json()).ports;
  assert.deepEqual({ ...row }, { port: app.port, ok: true, app: 'Antigravity 1.107.0', electron: '39.2.3', chrome: '142.0.7444.175', pages: 2 });
  assert.deepEqual(JSON.parse(readFileSync(agent.ctx.config.configFile, 'utf8')).electronPorts, [app.port], 'written');

  for (const port of [0, 'x', agent.ctx.config.port]) {
    assert.equal((await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ port }) })).status, 400, String(port));
  }

  // From another machine, signed in: listed, never changed.
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  const cookie = await signedIn(agent, REMOTE);
  const panel = await (await agent.fetch('/', { headers: { ...REMOTE, cookie } })).text();
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(panel)[1];
  const remote = { ...json, ...REMOTE, cookie, 'x-aida-csrf': csrf };
  assert.equal((await agent.fetch('/debug-ports', { headers: remote })).status, 200);
  const refused = await agent.fetch('/debug-ports', { method: 'POST', headers: remote, body: JSON.stringify({ port: 9333 }) });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'local_only');
  assert.equal((await agent.fetch(`/debug-ports/${app.port}`, { method: 'DELETE', headers: remote })).status, 403);

  const removed = await agent.fetch(`/debug-ports/${app.port}`, { method: 'DELETE', headers: bearer(agent) });
  assert.deepEqual((await removed.json()).ports, []);
  assert.deepEqual(JSON.parse(readFileSync(agent.ctx.config.configFile, 'utf8')).electronPorts, []);
});

test('the pages: the login page signed out, then the windows with their DevTools links; files from the app\'s own port', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({ electronPorts: [] }, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ port: app.port }) });

  // Signed out, from another machine: the login page for a page, 401 for a file.
  const cookieless = await agent.fetch(`/electron/${app.port}`, { headers: REMOTE });
  assert.equal(cookieless.status, 503, 'no password yet: the panel\'s own "not set" page');
  const cookie = await signedIn(agent, REMOTE);
  for (const path of ['/electron', `/electron/${app.port}`, `/electron/${app.port}/`]) {
    const out = await agent.fetch(path, { headers: REMOTE });
    assert.equal(out.status, 200, path);
    assert.match(await out.text(), /type="password"/, `${path}: the login page`);
  }
  assert.equal((await agent.fetch(`/electron/${app.port}/devtools/inspector.html`, { headers: REMOTE })).status, 401);

  const as = { ...REMOTE, cookie };
  const index = await (await agent.fetch('/electron', { headers: as })).text();
  assert.match(index, new RegExp(`href="/electron/${app.port}">Port ${app.port}</a>`));
  assert.match(index, /Antigravity 1\.107\.0/);

  const list = await agent.fetch(`/electron/${app.port}`, { headers: as });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  const html = await list.text();
  const host = new URL(agent.base).host;
  const link = (pageName, id) => `/electron/${app.port}/devtools/${pageName}?${new URLSearchParams({ ws: `${host}/electron/${app.port}/devtools/page/${id}` })}`;
  assert.ok(html.includes(`href="${link('inspector.html', 'PAGE1').replace(/&/g, '&amp;')}"`), 'a window opens in inspector.html, on this address');
  assert.ok(html.includes(`href="${link('worker_app.html', 'WORK1').replace(/&/g, '&amp;')}"`), 'a worker in its own page');
  assert.match(html, /&lt;b&gt;Main&lt;\/b&gt; window/, 'titles escaped');
  assert.ok(!html.includes('../bad'), 'an id that is not one is left out');
  assert.match(html, /Windows · 1[\s\S]*Frames · 1[\s\S]*Workers · 1/);
  const secure = await (await agent.fetch(`/electron/${app.port}`, { headers: { ...as, 'x-forwarded-proto': 'https' } })).text();
  assert.match(secure, /inspector\.html\?wss=/, 'behind https, wss');

  const file = await agent.fetch(`/electron/${app.port}/devtools/entrypoints/inspector/inspector.js`, { headers: { ...as, 'accept-encoding': 'identity' } });
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-type'), /text\/javascript/);
  assert.equal(file.headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await file.text(), /^import '\.\/x\.js';/);
  assert.equal((await agent.fetch(`/electron/${app.port}/devtools/missing.js`, { headers: as })).status, 404);
  assert.equal((await agent.fetch(`/electron/${app.port}/devtools/a/%2e%2e/%2e%2e/json/list`, { headers: as })).status, 404);
  assert.equal((await agent.fetch(`/electron/${app.port}/json/list`, { headers: as })).status, 404, 'only /devtools/ files');
  assert.equal((await agent.fetch(`/electron/${app.port}`, { method: 'POST', headers: { ...as, ...json } })).status, 403, 'from another machine, the guard\'s CSRF check first');
  assert.equal((await agent.fetch(`/electron/${app.port}`, { method: 'POST', headers: { cookie, ...json } })).status, 404, 'GET only');

  // A port not added; one added with nothing on it.
  const other = await agent.fetch('/electron/9', { headers: as });
  assert.equal(other.status, 403);
  assert.match(await other.text(), /Port 9 is not added/);
  assert.equal((await agent.fetch('/electron/9/devtools/inspector.html', { headers: as })).status, 403);
  const free = createServer();
  await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const freePort = free.address().port;
  await new Promise((r) => free.close(r));
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ port: freePort }) });
  const empty = await agent.fetch(`/electron/${freePort}`, { headers: as });
  assert.equal(empty.status, 502);
  assert.match(await empty.text(), new RegExp(`--remote-debugging-port=${freePort}`));
});

test('the socket: passed through both ways on the session and this origin; refused otherwise; the app sees no Origin', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ port: app.port }) });
  const cookie = await signedIn(agent, REMOTE);
  const url = (id = 'PAGE1', port = app.port) => `${agent.base.replace('http', 'ws')}/electron/${port}/devtools/page/${id}`;
  const origin = agent.base;

  const { ws } = await connect(url(), { origin, headers: { ...REMOTE, cookie } });
  assert.ok(ws, 'joined');
  t.after(() => ws.terminate());
  ws.send('{"id":1,"method":"Runtime.enable"}');
  assert.equal(await nextMessage(ws), 'echo:{"id":1,"method":"Runtime.enable"}');
  ws.send(Buffer.from([1, 2, 3]));
  assert.deepEqual([...(await nextMessage(ws))], [1, 2, 3], 'binary kept binary');
  assert.deepEqual(app.seen.origins, [null], 'no Origin upstream, so the app need not allow one');

  assert.deepEqual(await connect(url(), { origin, headers: REMOTE }), { status: 401, error: 'sign_in_required' });
  assert.deepEqual(await connect(url(), { origin: 'https://evil.example', headers: { ...REMOTE, cookie } }), { status: 403, error: 'origin_not_allowed' });
  assert.deepEqual(await connect(url(), { headers: { ...REMOTE, cookie } }), { status: 403, error: 'origin_not_allowed' }, 'no Origin at all');
  assert.deepEqual(await connect(url('PAGE1', 9), { origin, headers: { ...REMOTE, cookie } }), { status: 403, error: 'port_not_allowed' });
  assert.deepEqual(await connect(url('NOPE'), { origin, headers: { ...REMOTE, cookie } }), { status: 502, error: 'upstream_unreachable' });
  assert.equal((await connect(`${agent.base.replace('http', 'ws')}/electron/${app.port}/devtools/browser/b-1`, { origin, headers: { ...REMOTE, cookie } })).status, 404, 'a window, never the browser itself');

  // The chat socket is still there.
  assert.equal((await connect(agent.wsUrl, { origin, headers: REMOTE })).status, 401);

  // Closing the browser's end closes the app's.
  assert.equal(agent.ctx.electron.open, 1);
  ws.close(1000);
  for (let i = 0; i < 50 && agent.ctx.electron.open !== 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(agent.ctx.electron.open, 0);
});

test('wired: the upgrade hook, the public list page, the mounts', () => {
  const ws = readFileSync(new URL('../src/ws/server.js', import.meta.url), 'utf8');
  assert.match(ws, /if \(ctx\.electron\?\.upgrade\?\.\(req, socket, head, path\)\) return undefined;\n\s+if \(path !== WS_PATH\)/);
  const remote = readFileSync(new URL('../src/middleware/remote.js', import.meta.url), 'utf8');
  assert.ok(remote.includes(String.raw`/^\/electron(\/\d{1,5})?\/?$/.test(req.path)`));
});

test('Manage → Debug ports in the panel: its tab, its list, Add and Remove through the agent, Open to /electron/<port>', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="manageTabImages"[^\n]*\n\s+<button class="chat-tab" id="manageTabDebug" type="button" aria-selected="false">Debug ports<\/button>/);
  for (const id of ['manageDebugPanel', 'manageDebugForm', 'manageDebugPort', 'manageDebugList', 'manageDebugNote', 'manageDebugRefresh']) assert.ok(html.includes(`id="${id}"`), id);

  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /\['debug', 'manageTabDebug', 'manageDebugPanel'\],/);
  assert.match(panelJs, /if \(name === 'debug'\) loadManageDebug\(\);/);
  assert.match(panelJs, /send\(MSG\.DEBUG_ADD, \{ port \}\)/);
  assert.match(panelJs, /send\(MSG\.DEBUG_REMOVE, \{ port: entry\.port \}\)/);
  // Relative in the web panel, so it opens on whatever address the LAN reached.
  const at = panelJs.indexOf('async function electronUrl(port) {');
  const fn = panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
  const run = (web) => new Function('document', 'getSettings', 'agentBase', `${fn}\nreturn electronUrl(29222);`)(
    { documentElement: { dataset: { web } } }, async () => ({ port: 8787 }), ({ port }) => `http://127.0.0.1:${port}`,
  );
  return Promise.all([run('1'), run(undefined)]).then(([web, ext]) => {
    assert.equal(web, '/electron/29222');
    assert.equal(ext, 'http://127.0.0.1:8787/electron/29222');
    const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
    assert.match(messages, /DEBUG_PORTS: 'aida\/debugPorts',\n\s+DEBUG_ADD: 'aida\/debugPortAdd',\n\s+DEBUG_REMOVE: 'aida\/debugPortRemove',/);
    const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
    assert.match(handlers, /\[MSG\.DEBUG_ADD\]: \(\{ port \}\) => agent\.addDebugPort\(port\),/);
    const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
    assert.match(client, /request\(`\/debug-ports\/\$\{encodeURIComponent\(port\)\}`, \{ method: 'DELETE' \}\)/);
  });
});
