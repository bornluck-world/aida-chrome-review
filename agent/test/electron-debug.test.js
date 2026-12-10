import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

import { startTestAgent } from './helpers.js';
import { describeVersion, devtoolsFile, normalizePorts, portOf } from '../src/electron/debug.js';
import { parseEntry, splitArgs } from '../src/electron/apps.js';
import { pickWindow, pidFromNetstat, restoreWindow } from '../src/electron/windows.js';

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

test('Manage → Debugging Ports (D505): a port alone, or with its program; from this PC or signed in elsewhere; kept in .aida', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const stored = () => JSON.parse(readFileSync(join(agent.ctx.config.home, 'debugging-ports.json'), 'utf8')).apps;
  assert.deepEqual((await (await agent.fetch('/debug-ports', { headers: bearer(agent) })).json()).ports, []);

  const added = await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ args: String(app.port) }) });
  assert.equal(added.status, 200);
  const [row] = (await added.json()).ports;
  assert.deepEqual({ ...row }, { port: app.port, name: null, ok: true, app: 'Antigravity 1.107.0', electron: '39.2.3', chrome: '142.0.7444.175', pages: 2 });
  assert.deepEqual(stored(), [{ port: app.port }], 'a port alone, in .aida');
  assert.ok(!existsSync(agent.ctx.config.configFile), 'nothing written to config.json');

  const refusals = [
    [{ args: '' }, 'invalid_args'],
    [{ args: '--user-data-dir=x' }, 'no_debugging_port'],
    [{ args: '0' }, 'invalid_port'],
    [{ args: String(agent.ctx.config.port) }, 'invalid_port'],
    [{ args: String(app.port) }, 'port_taken'],
    [{ path: 'relative.exe', args: '9333' }, 'invalid_path'],
    [{ path: join(agent.ctx.config.home, 'nothing.exe'), args: '9333' }, 'invalid_path'],
    [{ path: agent.ctx.config.home, args: '9333' }, 'invalid_path'],
  ];
  for (const [body, error] of refusals) {
    const res = await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify(body) });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).error, error, JSON.stringify(body));
  }

  // From another machine, signed in: everything, Add and Remove included.
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  const cookie = await signedIn(agent, REMOTE);
  const panel = await (await agent.fetch('/', { headers: { ...REMOTE, cookie } })).text();
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(panel)[1];
  const remote = { ...json, ...REMOTE, cookie, 'x-aida-csrf': csrf };
  const withProgram = await agent.fetch('/debug-ports', {
    method: 'POST', headers: remote, body: JSON.stringify({ path: `"${process.execPath}"`, args: '--inspect=0 --remote-debugging-port=9333' }),
  });
  assert.equal(withProgram.status, 200);
  assert.deepEqual(stored(), [{ port: app.port }, { port: 9333, path: process.execPath, args: '--inspect=0 --remote-debugging-port=9333' }].sort((x, y) => x.port - y.port), 'quotes off the path; sorted by port');
  const listed = (await withProgram.json()).ports.find((p) => p.port === 9333);
  assert.equal(listed.name, 'node', 'the program’s name, .exe off');
  assert.equal(listed.ok, false);

  // A port alone has nothing to start.
  const nothing = await agent.fetch(`/debug-ports/${app.port}/start`, { method: 'POST', headers: remote, body: '{}' });
  assert.equal(nothing.status, 409);
  assert.equal((await nothing.json()).error, 'no_path');
  assert.equal((await agent.fetch('/debug-ports/9999/start', { method: 'POST', headers: remote, body: '{}' })).status, 404);

  assert.equal((await agent.fetch('/debug-ports/9333', { method: 'DELETE', headers: remote })).status, 200);
  const removed = await agent.fetch(`/debug-ports/${app.port}`, { method: 'DELETE', headers: bearer(agent) });
  assert.deepEqual((await removed.json()).ports, []);
  assert.deepEqual(stored(), []);
});

test('the two boxes read strictly: a port or arguments naming it once; a full path to a file', () => {
  assert.deepEqual(parseEntry({ args: ' 29222 ' }), { port: 29222 });
  assert.deepEqual(parseEntry({ path: process.execPath, args: '29222' }), { port: 29222, path: process.execPath, args: '--remote-debugging-port=29222' });
  assert.deepEqual(parseEntry({ path: process.execPath, args: '"--remote-debugging-port=9222" --user-data-dir="C:\\a b"' }).port, 9222);
  assert.equal(parseEntry({ args: '--remote-debugging-port=9222 --remote-debugging-port=9222' }).port, 9222, 'the same port twice is one');
  const code = (fn) => { try { fn(); return null; } catch (err) { return err.code; } };
  assert.equal(code(() => parseEntry({ args: '--remote-debugging-port=1 --remote-debugging-port=2' })), 'invalid_args');
  assert.equal(code(() => parseEntry({ args: '--remote-debugging-port 9222' })), 'no_debugging_port', 'Chromium wants the =');
  assert.equal(code(() => parseEntry({ args: '--remote-debugging-port=70000' })), 'invalid_port');
  assert.deepEqual(splitArgs('a "b c" \'d e\' "" f'), ['a', 'b c', 'd e', '', 'f']);
  assert.deepEqual(splitArgs('--x=1 && calc.exe'), ['--x=1', '&&', 'calc.exe'], 'no shell: these are arguments, nothing more');
});

test('config.json\'s electronPorts (D503) move into .aida, as ports alone; its other keys stay', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-move-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ shellMode: 'off', electronPorts: [29222, 'x', 29222, 9333], keep: { a: 1 } }));
  const agent = await startTestAgent({ home });
  t.after(() => agent.close());
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'debugging-ports.json'), 'utf8')).apps, [{ port: 9333 }, { port: 29222 }]);
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.equal(config.electronPorts, undefined);
  assert.deepEqual(config.keep, { a: 1 });
  assert.equal(config.shellMode, 'off');
});

test('Start runs the program with its arguments and waits for its port; again is refused while it answers', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.electronStartWaitMs = 10_000;
  const dir = mkdtempSync(join(tmpdir(), 'aida-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'fake app.mjs');
  writeFileSync(script, `
    import { createServer } from 'node:http';
    const port = Number(process.argv.find((a) => a.startsWith('--remote-debugging-port=')).split('=')[1]);
    const server = createServer((req, res) => {
      if (req.url === '/quit') { res.end('bye'); server.close(); process.exit(0); }
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/json/version'
        ? JSON.stringify({ Browser: 'Chrome/142.0.0.1', 'User-Agent': 'Mozilla/5.0 FakeApp/2.0 Chrome/142.0.0.1 Electron/39.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/browser/x' })
        : '[]');
    });
    server.listen(port, '127.0.0.1');
    setTimeout(() => process.exit(0), 60_000);
  `);
  const free = createServer();
  await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise((r) => free.close(r));
  t.after(() => fetch(`http://127.0.0.1:${port}/quit`).catch(() => {}));

  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ path: process.execPath, args: `"${script}" --remote-debugging-port=${port}` }) });
  const started = await agent.fetch(`/debug-ports/${port}/start`, { method: 'POST', headers: bearer(agent), body: '{}' });
  assert.equal(started.status, 200, await started.clone().text());
  const body = await started.json();
  assert.equal(body.said.answered, true);
  assert.match(body.said.text, new RegExp(`answers on ${port}`));
  const row = body.ports.find((p) => p.port === port);
  assert.equal(row.ok, true);
  assert.equal(row.app, 'FakeApp 2.0');

  const again = await agent.fetch(`/debug-ports/${port}/start`, { method: 'POST', headers: bearer(agent), body: '{}' });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'already_running');
});

test('Restart closes every copy of that program and only that one, then starts it (Windows)', { skip: process.platform !== 'win32' }, async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.electronCloseWaitMs = 1_000;
  agent.ctx.electronStartWaitMs = 500;
  const dir = mkdtempSync(join(tmpdir(), 'aida-restart-'));
  // A program of its own, by path: a copy of ping, which waits as long as it is told.
  const program = join(dir, 'fakeapp.exe');
  copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE'), program);
  const running = spawn(program, ['-n', '60', '127.0.0.1'], { stdio: 'ignore', detached: true, windowsHide: true });
  running.unref();
  await new Promise((r) => running.once('spawn', r));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(async () => {
    if (alive(running.pid)) process.kill(running.pid);
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true });
  });

  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ path: program, args: '-n 1 127.0.0.1 --remote-debugging-port=9444' }) });
  const res = await agent.fetch('/debug-ports/9444/restart', { method: 'POST', headers: bearer(agent), body: '{}' });
  assert.equal(res.status, 200, await res.clone().text());
  const { said } = await res.json();
  assert.ok(said.closed >= 1, 'the copy running was found');
  assert.equal(said.forced, said.closed, 'no window to close: closed by force once the wait was over');
  assert.equal(said.answered, false);
  assert.match(said.text, /^Closed \d+ fakeapp process(es)?.*started it again, but nothing answers on 9444 yet\.$/);
  assert.equal(alive(running.pid), false, 'the one running is gone');
  assert.equal(alive(process.pid), true, 'and this Node, another program, is not');
});
test('the pages: the login page signed out, then the windows with their DevTools links; files from the app\'s own port', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({ electronPorts: [] }, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ args: String(app.port) }) });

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
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ args: String(freePort) }) });
  const empty = await agent.fetch(`/electron/${freePort}`, { headers: as });
  assert.equal(empty.status, 502);
  assert.match(await empty.text(), new RegExp(`--remote-debugging-port=${freePort}`));
});

test('the viewer (D506): a window\'s page with the app\'s windows as tabs; signed out, the login page; the tabs\' list behind the session', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ args: String(app.port) }) });
  const cookie = await signedIn(agent, REMOTE);
  const as = { ...REMOTE, cookie };
  const viewer = `/electron/${app.port}/inspect/PAGE1`;

  // Signed out from another machine: the login page for the viewer, 401 for its tabs.
  const out = await agent.fetch(viewer, { headers: REMOTE });
  assert.equal(out.status, 200);
  assert.match(await out.text(), /type="password"/);
  assert.equal((await agent.fetch(`/electron/${app.port}/pages`, { headers: REMOTE })).status, 401);

  // The windows list opens a window in the viewer; DevTools alone stays a link.
  const list = await (await agent.fetch(`/electron/${app.port}`, { headers: as })).text();
  assert.ok(list.includes(`<a class="open" href="${viewer}" target="_blank" rel="noopener">Open</a>`));
  assert.match(list, /class="plain" href="\/electron\/\d+\/devtools\/inspector\.html\?ws=[^"]*PAGE1"[^>]*>DevTools only<\/a>/);
  assert.match(list, /href="\/electron\/\d+\/devtools\/worker_app\.html\?ws=[^"]*WORK1"[^>]*>Open DevTools<\/a>/, 'a worker has no viewer');

  const res = await agent.fetch(viewer, { headers: as });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'", 'the viewer itself is never framed');
  const html = await res.text();
  const { csrf, ...boot } = JSON.parse(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.match(csrf, /^[A-Za-z0-9_-]{20,}$/, 'D509: the session\'s CSRF token, for Restore');
  assert.deepEqual(boot, {
    port: app.port, id: 'PAGE1', app: 'Antigravity 1.107.0', page: 'inspector.html',
    pages: [{ id: 'PAGE1', title: '<b>Main</b> window', url: 'vscode-file://workbench.html' }],
  }, 'only windows are tabs: no frames, no workers, no bad ids');
  assert.ok(html.includes('\\u003cb>Main\\u003c/b> window'), 'a title cannot close the script it sits in');
  assert.ok(!html.includes('<b>Main</b>'));
  for (const id of ['tabs', 'devtools', 'shown', 'width', 'height', 'apply', 'reset', 'frame', 'stage', 'away', 'balloon']) assert.ok(html.includes(`id="${id}"`), id);
  for (const gone of ['id="console"', 'id="viewport"']) assert.ok(!html.includes(gone), `D508: ${gone} is gone`);
  assert.match(html, /<input id="width" type="number"[^>]*min="200" max="7680"[^>]*value="1280"/);
  assert.match(html, /<input id="height" type="number"[^>]*min="200" max="4320"[^>]*value="720"/);
  assert.match(html, /balloon\.css v1\.2\.0 \| MIT License/, 'balloon.css, carried with its licence notice');
  assert.match(html, /\.stage \{[^}]*overflow: clip;/, 'clipped, so DevTools focusing itself cannot scroll its side into view');

  const pages = await agent.fetch(`/electron/${app.port}/pages`, { headers: as });
  assert.equal(pages.status, 200);
  assert.equal(pages.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await pages.json(), { pages: boot.pages });

  // A window that is gone, one that is not a window, an id that is not one.
  const gone = await agent.fetch(`/electron/${app.port}/inspect/NOPE`, { headers: as });
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /That window is not open/);
  assert.equal((await agent.fetch(`/electron/${app.port}/inspect/WORK1`, { headers: as })).status, 404);
  assert.equal((await agent.fetch(`/electron/${app.port}/inspect/a%2Fb`, { headers: as })).status, 404);
  assert.equal((await agent.fetch(`/electron/9/inspect/PAGE1`, { headers: as })).status, 403, 'a port not added');

  // D509: Restore, by Windows through the agent: the session and its CSRF token; the app's own title.
  const asked = [];
  let answer = { ok: true, wasMinimized: true };
  agent.ctx.restoreWindow = async (what) => { asked.push(what); return answer; };
  const restore = (path, headers) => agent.fetch(path, { method: 'POST', headers });
  const here = `/electron/${app.port}/restore/PAGE1`;
  assert.equal((await restore(here, REMOTE)).status, 401, 'signed out');
  assert.equal((await restore(here, { ...REMOTE, cookie })).status, 403, 'from another machine without the CSRF token');
  assert.equal((await restore(here, { cookie })).status, 403, 'from this PC without it too');
  assert.equal((await restore(here, {})).status, 401, 'from this PC with no session');
  assert.deepEqual(asked, [], 'none of those reached Windows');
  const ok = await restore(here, { ...REMOTE, cookie, 'x-aida-csrf': csrf });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { restored: true, wasMinimized: true });
  assert.deepEqual(asked, [{ port: app.port, title: '<b>Main</b> window' }], 'the title is the app\'s, never the request\'s');
  const withToken = { cookie, 'x-aida-csrf': csrf };
  assert.equal((await restore(`/electron/${app.port}/restore/WORK1`, withToken)).status, 404, 'a worker has no window');
  assert.equal((await restore(`/electron/${app.port}/restore/NOPE`, withToken)).status, 404);
  assert.equal((await restore('/electron/9/restore/PAGE1', withToken)).status, 403, 'a port not added');
  answer = { ok: false, error: 'not_supported', detail: 'Windows only.' };
  assert.equal((await restore(here, withToken)).status, 501);
  answer = { ok: false, error: 'no_window', detail: 'None of its 2 windows is titled "x".' };
  const none = await restore(here, withToken);
  assert.equal(none.status, 409);
  assert.deepEqual(await none.json(), { error: 'no_window', detail: 'None of its 2 windows is titled "x".' });
});

test('Restore (D509): the port\'s process from netstat; the window by its title; Windows only', async () => {
  const netstat = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
    '  TCP    127.0.0.1:29222        0.0.0.0:0              LISTENING       4242',
    '  TCP    127.0.0.1:29222        127.0.0.1:50000        ESTABLISHED     4242',
    '  TCP    127.0.0.1:50000        127.0.0.1:29222        ESTABLISHED     9999',
    '  TCP    [::1]:8787             [::]:0                 LISTENING       7000',
  ].join('\r\n');
  assert.equal(pidFromNetstat(netstat, 29222), 4242);
  assert.equal(pidFromNetstat(netstat, 8787), 7000);
  assert.equal(pidFromNetstat(netstat, 50000), null, 'a connection is not a listener');
  assert.equal(pidFromNetstat(netstat, 2922), null);

  const wins = [
    { handle: '1', title: 'main.ts - project - Antigravity', minimized: true },
    { handle: '2', title: 'notes.md - other - Antigravity', minimized: false },
    { handle: '3', title: '', minimized: true },
  ];
  assert.equal(pickWindow(wins, 'notes.md - other - Antigravity').handle, '2', 'the exact title');
  assert.equal(pickWindow(wins, 'main.ts - project').handle, '1', 'or the one containing it');
  assert.equal(pickWindow(wins, 'Launchpad').handle, '1', 'else the only minimized one');
  assert.equal(pickWindow(wins.map((w) => ({ ...w, minimized: true })), 'Launchpad'), null, 'never a guess between two');
  assert.equal(pickWindow([{ handle: '7', title: 'Only', minimized: false }], 'Other').handle, '7', 'the only one');

  assert.deepEqual(await restoreWindow({ port: 29222, title: 'x' }, { platform: 'linux' }),
    { ok: false, error: 'not_supported', detail: 'Restoring a window from here works on Windows only.' });
  const run = (cmd, _args, _opts, cb) => (cmd === 'netstat.exe' ? cb(null, netstat) : cb(new Error('not here')));
  assert.equal((await restoreWindow({ port: 1, title: 'x' }, { platform: 'win32', run })).error, 'no_process');

  const src = readFileSync(new URL('../src/electron/windows.js', import.meta.url), 'utf8');
  assert.match(src, /\$pidWanted = \[uint32\]\$env:AIDA_WINDOW_PID/, 'the pid in the environment, not the script');
  assert.match(src, /\$h = \[IntPtr\]\[int64\]\$env:AIDA_WINDOW_HANDLE/);
  assert.ok(!/\$\{(port|title|pid)/.test(src.slice(src.indexOf('const SCRIPT'), src.indexOf('function powershell'))), 'nothing put into the script');

  // The viewer asks only when the app's own calls left the window hidden.
  const viewer = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(viewer, /await bringBack\(\);\n\s+await pause\(800\);\n\s+await checkShown\(\);\n\s+if \(shown !== 'hidden'\) return;\n\s+const why = await restoreByAgent\(current\);/);
  assert.match(viewer, /method: 'POST', headers: \{ 'x-aida-csrf': BOOT\.csrf \?\? '' \}/);
});

test('the viewer\'s script: tabs cut at 10 characters; DevTools\' side kept past the edge while closed; its settings read where it keeps them', () => {
  const src = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  const from = src.indexOf('  const segmenter =');
  const to = src.indexOf('  /** An address for the balloon');
  assert.ok(from > 0 && to > from);
  const clip = new Function('LABEL_MAX', `${src.slice(from, to)}\nreturn clip;`)(10);
  assert.equal(clip('Google'), 'Google', 'ten or fewer: whole');
  assert.equal(clip('Lofi hip hop radio beats to relax/study to'), 'Lofi hip h…');
  assert.equal(clip('0123456789'), '0123456789');
  assert.equal(clip('01234567890'), '0123456789…');
  assert.equal(clip('  padded title here  '), 'padded tit…');
  assert.equal(clip('👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻'), `${'👩‍💻'.repeat(10)}…`, 'a character is what the eye counts');

  assert.match(src, /frame\.style\.width = view\.devtools \? '100%' : `calc\(100% \+ \$\{sideWidth\(\)\}px\)`/);
  for (const key of ["'screencast-enabled'", "'inspector-view.screencast-split-view-state'"]) assert.ok(src.includes(key), key);
  assert.ok(!/keyCode: 27|pressEscape/.test(src), 'D508: no Console button any more');

  // D508: the size is typed, prefilled 1280×720, applied only on Apply, given back on Default.
  assert.match(src, /const SIZE = \{ width: 1280, height: 720 \};/);
  assert.match(src, /const LIMITS = \{ width: \[200, 7680\], height: \[200, 4320\] \};/);
  assert.match(src, /'Emulation\.setDeviceMetricsOverride', \{ \.\.\.size, deviceScaleFactor: 0, mobile: false \}/);
  assert.match(src, /'Emulation\.clearDeviceMetricsOverride'/);
  const start = src.slice(src.indexOf('/* ---------- start'));
  assert.ok(!/apply\(|applySize\(/.test(start), 'opening the viewer applies no size');
  const sizeAt = src.indexOf('  function sizeOf(value, which) {');
  const sizeOf = new Function('LIMITS', `${src.slice(sizeAt, src.indexOf('\n  }\n', sizeAt) + 4)}\nreturn sizeOf;`)({ width: [200, 7680], height: [200, 4320] });
  assert.equal(sizeOf('1920', 'width'), 1920);
  assert.equal(sizeOf(' 1080 ', 'height'), 1080);
  for (const bad of ['199', '7681', '12.5', '', 'abc', '1e3', '-5']) assert.equal(sizeOf(bad, 'width'), null, bad);
  assert.equal(sizeOf('4321', 'height'), null);

  // D508: Active / Inactive from the window's own visibility; Inactive brings it back.
  assert.match(src, /'Runtime\.evaluate', \{ expression: 'document\.visibilityState', returnByValue: true \}/);
  assert.match(src, /bounds\?\.windowState === 'minimized'\) \{\n\s+await link\.call\('Browser\.setWindowBounds', \{ windowId, bounds: \{ windowState: 'normal' \} \}\);/,
    'restored only when minimized: a maximized window stays maximized');
  // D507: a tab clicked brings that window to the front in the app too, even the one already shown.
  assert.match(src, /await link\.call\('Page\.bringToFront'\);/);
  assert.match(src, /if \(!tab\) return;\n\s+switchTo\(tab\.dataset\.id\);\n\s+bringBack\(\)/);
  assert.match(src, /const timer = setTimeout\(\(\) => \{ waiting\.delete\(n\); resolve\(\{ error: \{ message: 'no answer' \} \}\); \}, CALL_MS\);/, 'no call waits forever');
  assert.ok(!/innerHTML/.test(src), 'titles only ever as text');
  assert.ok(existsSync(new URL('../src/electron/viewer/LICENSE-balloon.txt', import.meta.url)));
});

test('two fingers dragged on the picture are the wheel in the app, between them and as far as they moved; nothing else is (D626)', async () => {
  const src = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  const from = src.indexOf("  const PICTURE = '.screencast-canvas-container';");
  const to = src.indexOf("  frame.addEventListener('load'", from);
  assert.ok(from > 0 && to > from);
  // A 2000×1000 window at 125% zoom, its picture 1000 wide at (100, 50).
  const sent = [];
  const link = {
    async call(method, params) {
      if (method === 'Runtime.evaluate') return { result: { result: { value: [1600, 800] } } };
      if (method === 'Page.getLayoutMetrics') return { result: { cssVisualViewport: { zoom: 1.25 } } };
      sent.push([method, params]);
      return { result: {} };
    },
  };
  let linked = link;
  const { onFrameTouch } = new Function('control', 'pause', `${src.slice(from, to)}\nreturn { onFrameTouch };`)(() => linked, () => new Promise(() => {}));
  const canvas = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 1000, height: 500 }) };
  const picture = { matches: (sel) => sel === '.screencast-canvas-container', querySelector: () => canvas };
  const touch = (type, points, path = [picture]) => {
    const event = { type, touches: points.map(([x, y]) => ({ clientX: x, clientY: y })), cancelable: true, prevented: false, preventDefault() { this.prevented = true; }, composedPath: () => [{}, ...path] };
    onFrameTouch(event);
    return event.prevented;
  };
  const settled = () => new Promise((r) => setTimeout(r, 5));

  // One finger is DevTools', then a second lands.
  assert.equal(touch('touchstart', [[300, 400]]), false);
  assert.equal(touch('touchmove', [[300, 390]]), false);
  assert.equal(touch('touchstart', [[300, 400], [500, 400]]), true, 'not a pinch of the page');
  assert.equal(touch('touchmove', [[300, 350], [500, 350]]), true);
  await settled();
  assert.deepEqual(sent, [['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 600, deltaX: -0, deltaY: 100 }]], 'up by 50 on the picture is down by 100 in the app');
  // Moved while one is on its way, and lifted: it all goes.
  sent.length = 0;
  touch('touchmove', [[300, 340], [500, 340]]);
  touch('touchmove', [[310, 330], [510, 330]]);
  assert.equal(touch('touchend', [[310, 330]]), true, 'and no click');
  await settled();
  assert.deepEqual([sent.reduce((n, [, p]) => n + p.deltaX, 0), sent.reduce((n, [, p]) => n + p.deltaY, 0)], [-20, 40]);

  // The finger left, three fingers, two elsewhere in DevTools, and no connection: nothing sent.
  sent.length = 0;
  assert.equal(touch('touchmove', [[310, 300]]), false);
  assert.equal(touch('touchstart', [[1, 1], [2, 2], [3, 3]]), false);
  assert.equal(touch('touchmove', [[1, 9], [2, 9], [3, 9]]), false);
  assert.equal(touch('touchstart', [[300, 400], [500, 400]], [{ matches: () => false }]), false);
  assert.equal(touch('touchmove', [[300, 300], [500, 300]], [{ matches: () => false }]), false);
  linked = null;
  touch('touchstart', [[300, 400], [500, 400]]);
  touch('touchmove', [[300, 300], [500, 300]]);
  touch('touchcancel', []);
  await settled();
  assert.deepEqual(sent, []);
  // Listened for in DevTools' frame, where a touch can still be refused.
  assert.match(src, /for \(const type of \['touchstart', 'touchmove', 'touchend', 'touchcancel'\]\) \{\n\s+frame\.contentWindow\.addEventListener\(type, onFrameTouch, \{ capture: true, passive: false \}\);/);
});

test('the socket: passed through both ways on the session and this origin; refused otherwise; the app sees no Origin', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer(agent), body: JSON.stringify({ args: String(app.port) }) });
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
  assert.ok(remote.includes(String.raw`/^\/electron(\/\d{1,5}(\/inspect\/[A-Za-z0-9._-]{1,128})?)?\/?$/.test(req.path)`));
});

test('Manage → Debugging Ports in the panel: its tab, two boxes, Start, Restart, Remove through the agent, Open to /electron/<port>', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="manageTabImages"[^\n]*\n\s+<button class="chat-tab" id="manageTabDebug" type="button" aria-selected="false">Debugging Ports<\/button>/);
  for (const id of ['manageDebugPanel', 'manageDebugForm', 'manageDebugPath', 'manageDebugArgs', 'manageDebugList', 'manageDebugNote', 'manageDebugRefresh']) assert.ok(html.includes(`id="${id}"`), id);

  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /\['debug', 'manageTabDebug', 'manageDebugPanel'\],/);
  assert.match(panelJs, /if \(name === 'debug'\) loadManageDebug\(\);/);
  assert.match(panelJs, /send\(MSG\.DEBUG_ADD, \{ path, args \}\)/);
  assert.match(panelJs, /start\.addEventListener\('click', \(\) => runDebugApp\(entry, start, MSG\.DEBUG_START, 'Starting…'\)\);/);
  assert.match(panelJs, /twicePressed\(restart, 'Restart', `Confirm: close every \$\{entry\.name \?\? 'copy'\}`, \(\) => runDebugApp\(entry, restart, MSG\.DEBUG_RESTART, 'Restarting…'\)\);/);
  const argsAt = panelJs.indexOf('function debugArgsPort(text) {');
  const debugArgsPort = new Function(`${panelJs.slice(argsAt, panelJs.indexOf('\n}\n', argsAt) + 2)}\nreturn debugArgsPort;`)();
  assert.equal(debugArgsPort('29222'), 29222);
  assert.equal(debugArgsPort('--x "--remote-debugging-port=9222" --y'), 9222);
  assert.equal(debugArgsPort('--user-data-dir=x'), null, 'no port: the panel says so before asking the agent');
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
    assert.match(messages, /DEBUG_PORTS: 'aida\/debugPorts',\n\s+DEBUG_ADD: 'aida\/debugPortAdd',\n\s+DEBUG_REMOVE: 'aida\/debugPortRemove',\n\s+DEBUG_START: 'aida\/debugAppStart',\n\s+DEBUG_RESTART: 'aida\/debugAppRestart',/);
    const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
    assert.match(handlers, /\[MSG\.DEBUG_ADD\]: \(\{ path, args \}\) => agent\.addDebugPort\(\{ path, args \}\),/);
    assert.match(handlers, /\[MSG\.DEBUG_RESTART\]: \(\{ port \}\) => agent\.restartDebugApp\(port\),/);
    const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
    assert.match(client, /request\(`\/debug-ports\/\$\{encodeURIComponent\(port\)\}`, \{ method: 'DELETE' \}\)/);
  });
});
