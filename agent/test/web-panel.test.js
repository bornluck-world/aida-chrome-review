import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import { loadConfig, LISTEN_HOSTS } from '../src/config.js';
import { panelHtml } from '../src/web/routes.js';
import { webPanelUrls } from '../src/web/urls.js';
import { isLoopback } from '../src/middleware/remote.js';

/**
 * The web panel (D210): the real side panel, served by the agent, behind a
 * password set from the paired extension — and, with `host: "0.0.0.0"`, the
 * only thing a caller from another machine can reach.
 */

const json = { 'content-type': 'application/json' };
const PASSWORD = 'correct horse battery';

const bearer = (agent) => ({ authorization: `Bearer ${agent.token}` });

async function setPassword(agent, password = PASSWORD) {
  return agent.fetch('/web/password', {
    method: 'POST',
    headers: { ...json, ...bearer(agent) },
    body: JSON.stringify({ password }),
  });
}

async function login(agent, password = PASSWORD, headers = {}) {
  const res = await agent.fetch('/web/login', {
    method: 'POST',
    headers: { ...json, ...headers },
    body: JSON.stringify({ password }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? null;
  const body = await res.json().catch(() => null);
  return { status: res.status, cookie, body, setCookie: res.headers.get('set-cookie') ?? '' };
}

/** Sign in and read the CSRF token out of the served panel, as the shim does. */
async function signedIn(agent) {
  const { cookie } = await login(agent);
  const page = await (await agent.fetch('/', { headers: { cookie } })).text();
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(page)?.[1] ?? null;
  return { cookie, csrf, page };
}

/**
 * A request with a `Host` of our choosing. `fetch` silently replaces `Host`
 * with the address it connected to, which is exactly the header this test is
 * about, so it cannot be used for it.
 */
function rawPost(agent, path, headers, body) {
  const { port } = new URL(agent.base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** An agent that believes some requests come from another machine. */
function remotely(ctxOptions = {}) {
  return startTestAgent({}, {
    ...ctxOptions,
    peerAddress: (req) => req.get('x-test-peer') ?? req.socket.remoteAddress,
  });
}
const REMOTE = { 'x-test-peer': '100.101.102.103' };

/* ---------- no password ---------- */

test('with no password the panel is locked, and says how to unlock it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/');
  assert.equal(res.status, 503);
  const html = await res.text();
  assert.match(html, /No password is set/);
  assert.match(html, /Options/);
  assert.doesNotMatch(html, /panel\.js|aida-csrf/, 'no panel markup without a password');

  assert.equal((await agent.fetch('/ext/lib/agent-client.js')).status, 401);
  const attempt = await login(agent, 'anything at all');
  assert.equal(attempt.status, 503);
  assert.equal(attempt.cookie, null);
});

/* ---------- setting it ---------- */

test('the password is set with the bearer token and stored as an scrypt hash', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await setPassword(agent);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.set, true);
  // Still an exact list, not a "does not contain hash" — the point of the
  // assertion is that a field has to be added here on purpose. D248 added the
  // four lock fields; they are counts and a timestamp, nothing derived.
  assert.deepEqual(
    Object.keys(status).sort(),
    ['failures', 'locked', 'lockedAt', 'remaining', 'set', 'setAt'],
    'status carries no hash, salt or password',
  );

  const got = await (await agent.fetch('/web/password', { headers: bearer(agent) })).json();
  assert.equal(got.set, true);
  assert.equal(got.hash, undefined);

  const file = readFileSync(join(agent.ctx.config.home, 'web-password'), 'utf8');
  assert.match(file, /"algo": "scrypt"/);
  assert.doesNotMatch(file, new RegExp(PASSWORD), 'the password itself is never written');
  assert.ok(!existsSync(join(agent.ctx.config.home, 'config.json'))
    || !readFileSync(join(agent.ctx.config.home, 'config.json'), 'utf8').includes('scrypt'), 'never in config.json');
});

test('a short password is refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await setPassword(agent, 'short');
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'password_too_short');
});

test('a web session cannot read or change the password', async (t) => {
  // The lock is changed from the paired extension. A browser that got in with
  // the password must not be able to change the password it got in with.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie, csrf } = await signedIn(agent);

  const read = await agent.fetch('/web/password', { headers: { cookie } });
  assert.equal(read.status, 403);
  const write = await agent.fetch('/web/password', {
    method: 'POST',
    headers: { ...json, cookie, 'x-aida-csrf': csrf },
    body: JSON.stringify({ password: 'a different one' }),
  });
  assert.equal(write.status, 403);
  assert.equal((await write.json()).error, 'token_required');
});

/* ---------- signing in ---------- */

test('a wrong password gets no session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const { status, cookie } = await login(agent, 'not the password');
  assert.equal(status, 401);
  assert.equal(cookie, null);
});

// Was a timed lock — 60s, doubling. It is now permanent (D248), so this test
// pins the fifth attempt itself being the refusal and the lock not lifting.
// The rest of the rule lives in web-login-lock.test.js.
test('five wrong passwords lock the login, even against the right one', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  for (let i = 0; i < 4; i++) assert.equal((await login(agent, `wrong ${i}`)).status, 401);
  const fifth = await login(agent, 'wrong again');
  assert.equal(fifth.status, 403, 'the fifth wrong password is the lock, not a sixth attempt');
  assert.equal(fifth.body.error, 'login_locked');

  const locked = await login(agent);
  assert.equal(locked.status, 403);
  assert.equal(locked.body.error, 'login_locked');
  assert.equal(locked.body.retryAfterMs, undefined, 'nothing to wait for');
  assert.equal(locked.cookie, null);
});

test('the right password issues an HttpOnly, SameSite=Strict session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const { status, setCookie } = await login(agent);
  assert.equal(status, 200);
  assert.match(setCookie, /HttpOnly/i, 'the session must be unreadable from script');
  assert.match(setCookie, /SameSite=Strict/i, 'first line of CSRF defence');
});

test('signed in, / is the real side panel with the shim injected', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const { page, csrf } = await signedIn(agent);
  assert.ok(csrf, 'the CSRF token rides in the page');
  // Under the extension version (D481).
  assert.match(page, /<base href="\/ext\/v-[0-9a-f]{12}\/sidepanel\/" \/>/);
  // Shim first: module scripts run in document order, and the panel's first
  // message needs `chrome` to exist.
  assert.ok(page.indexOf('/web/shim.js') < page.indexOf('src="panel.js"'), 'shim before panel');
  assert.match(page, /id="composer"/, 'this is the extension\'s own markup');
});

test('the served copy declares a phone viewport, and the extension\'s own page does not', async () => {
  // Without one a phone lays the page out 980px wide and shrinks it (D215).
  const page = panelHtml({ csrf: 'x' });
  const viewport = /<meta name="viewport" content="([^"]+)"/.exec(page)?.[1] ?? '';
  for (const part of ['width=device-width', 'maximum-scale=1', 'user-scalable=no', 'viewport-fit=cover', 'interactive-widget=resizes-content']) {
    assert.ok(viewport.includes(part), `viewport has ${part}`);
  }
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /name="viewport"/, 'a side panel has no viewport to declare; only the web copy gets one');
});

test('signing a subscription in belongs to the extension, not the served panel', () => {
  // Every provider's OAuth callback is loopback by construction, so consent
  // given anywhere but the agent's own machine redirects that device to itself
  // and ends nowhere. One rule for the whole served copy rather than a
  // loopback carve-out: the web panel is for using what is already signed in
  // (D247).
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const hidden = css.slice(css.indexOf('html[data-web] #flowBtn'));
  const block = hidden.slice(0, hidden.indexOf('}') + 1);
  assert.ok(block.includes('html[data-web] .sub-actions'), 'the action row is hidden on the web panel');

  // The whole row, so no gap is left holding nothing: it carries Connect, Sign
  // out and the mid-sign-in Cancel, and nothing else. Refresh is not in it —
  // re-reading a quota works from anywhere.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /actions\.className = 'sub-actions';/);
  assert.match(panelJs, /refresh\.className = 'secondary sub-btn sub-refresh';/);
  assert.doesNotMatch(panelJs, /refresh\.className = '[^']*sub-actions/);

  // Nothing is left of the carve-out. A page that still asked the agent how
  // remote its reader was, or a shim that still read the answer, would be
  // dead weight reading as though something used it.
  const shim = readFileSync(new URL('../../extension/web/shim.js', import.meta.url), 'utf8');
  const routes = readFileSync(new URL('../src/web/routes.js', import.meta.url), 'utf8');
  for (const [what, text] of [['the stylesheet', css], ['the shim', shim], ['the route', routes]]) {
    assert.doesNotMatch(text, /aida-remote|data-remote|dataset\.remote/, `${what} has no remoteness carve-out left`);
  }
  assert.doesNotMatch(panelHtml({ csrf: 'x' }), /aida-remote/);
});

test('the web panel keeps Tabs and drops the two that need the page in front of you', () => {
  // Tabs asks the *agent*, over the same bridge the extension uses, so what it
  // lists is the browser on the agent's machine — a real answer to a real
  // question from a phone. Page and Selector are about the page in front of
  // you: Selector needs you to click in it, and Page's "which tab is in front"
  // hint comes from `chrome.windows`, which the served copy has not got, so
  // remotely it would attach a guess (D246).
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const hidden = css.slice(css.indexOf('html[data-web] #flowBtn'));
  const block = hidden.slice(0, hidden.indexOf('}') + 1);
  for (const id of ['#page', '#pickElement']) {
    assert.ok(block.includes(`html[data-web] ${id},`), `${id} is hidden on the web panel`);
  }
  assert.ok(!block.includes('#multiTabBtn'), 'Tabs is not hidden on the web panel');
  assert.match(block, /display: none !important;/);

  // It reaches the agent rather than this browser, which is the whole reason
  // it can stay. `chrome.tabs.query` is `notHere` in the shim; a Tabs that
  // went through it would be dead on the web and this would be wrong.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const handler = panelJs.slice(panelJs.indexOf("el('multiTabBtn')?.addEventListener"));
  assert.match(handler.slice(0, 2_000), /browserSteps\('tabs'/);
  const worker = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(worker, /\[PORT_BROWSER\]: \{[\s\S]*?agent\.browserStream/);

  // Compact was never hidden and stays that way — it is a conversation's own
  // action and needs nothing on any machine.
  assert.ok(!block.includes('#chatCompact'), 'Compact is not hidden on the web panel');
});

test('D650: Manage → Tunnel is the extension\'s alone; Manage → MCP is the web panel\'s too', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const hidden = css.slice(css.indexOf('html[data-web] #flowBtn'));
  const block = hidden.slice(0, hidden.indexOf('}') + 1);
  for (const id of ['#manageTabTunnel', '#manageTunnelPanel']) assert.ok(block.includes(`html[data-web] ${id},`), id);
  for (const id of ['#manageTabMcp', '#manageMcpPanel']) assert.ok(!block.includes(id), `${id} stays`);
  // Not only hidden: the section cannot be opened there, so its settings are never asked for.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const section = panelJs.slice(panelJs.indexOf('function setManageSection('));
  assert.match(section.slice(0, 300), /if \(name === 'tunnel' && WEB_PANEL\) return;/);
});

test('the panel markup refuses to be served without its shim', () => {
  assert.throws(() => panelHtml({ csrf: 'x', source: '<html><head></head><body>changed</body></html>' }), /shim could not be injected/);
});

test('the extension files the panel needs are served, and nothing else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie } = await signedIn(agent);

  for (const path of ['/ext/sidepanel/panel.js', '/ext/lib/agent-client.js', '/ext/web/shim.js', '/ext/ui.css', '/ext/vendor/balloon.min.css']) {
    assert.equal((await agent.fetch(path, { headers: { cookie } })).status, 200, path);
  }
  for (const path of ['/ext/manifest.json', '/ext/background.js', '/ext/options/options.js']) {
    assert.equal((await agent.fetch(path, { headers: { cookie } })).status, 404, path);
  }
});

test('a session authenticates GETs without a bearer token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie } = await signedIn(agent);

  assert.equal((await agent.fetch('/whoami', { headers: { cookie } })).status, 200);
});

test('a state-changing request without the CSRF token is refused', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie } = await signedIn(agent);

  // The cookie rides along automatically in a browser, so this is exactly the
  // shape a cross-site POST would take. It must not be enough on its own.
  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: { ...json, cookie },
    body: JSON.stringify({ command: 'Write-Output pwned' }),
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'csrf_failed');
});

test('a state-changing request with the CSRF token succeeds', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie, csrf } = await signedIn(agent);

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: { ...json, cookie, 'x-aida-csrf': csrf },
    body: JSON.stringify({ command: 'Write-Output hi' }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).state, 'awaiting_approval');
});

test('a CSRF token from one session does not work with another', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());
  await setPassword(agent);

  const a = await signedIn(agent);
  const b = await signedIn(agent);
  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: { ...json, cookie: a.cookie, 'x-aida-csrf': b.csrf },
    body: JSON.stringify({ command: 'Write-Output hi' }),
  });
  assert.equal(res.status, 403);
});

test('logout ends the session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie, csrf } = await signedIn(agent);

  await agent.fetch('/web/logout', { method: 'POST', headers: { cookie, 'x-aida-csrf': csrf } });
  assert.equal((await agent.fetch('/whoami', { headers: { cookie } })).status, 401);
});

test('changing or removing the password signs everyone out', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const first = await signedIn(agent);
  await setPassword(agent, 'another good one');
  assert.equal((await agent.fetch('/whoami', { headers: { cookie: first.cookie } })).status, 401, 'changed');

  const second = (await login(agent, 'another good one')).cookie;
  await agent.fetch('/web/password', { method: 'DELETE', headers: bearer(agent) });
  assert.equal((await agent.fetch('/whoami', { headers: { cookie: second } })).status, 401, 'removed');
  assert.equal((await agent.fetch('/')).status, 503, 'and the panel is locked again');
});

test('nothing the agent serves may be framed', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  for (const path of ['/', '/health']) {
    const res = await agent.fetch(path);
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'", path);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
  }
});

/* ---------- any address ---------- */

test('the panel works at whatever address it was opened at', async (t) => {
  // A Tailscale IP: the page's origin is that address, and so is every POST it
  // makes. The fixed loopback allowlist alone refused these.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const { cookie, csrf } = await signedIn(agent);

  const same = await rawPost(agent, '/sessions', {
    ...json, cookie, 'x-aida-csrf': csrf, host: '100.101.102.103:8787', origin: 'http://100.101.102.103:8787',
  }, JSON.stringify({ title: 'from the phone' }));
  assert.ok(same < 400, `same-origin POST at a Tailscale address: ${same}`);

  const cross = await agent.fetch('/sessions', {
    method: 'POST',
    headers: { ...json, cookie, 'x-aida-csrf': csrf, origin: 'http://evil.test' },
    body: JSON.stringify({ title: 'nope' }),
  });
  assert.equal(cross.status, 403, 'a cross-site origin is still refused');
});

/* ---------- a caller from another machine ---------- */

test('a network caller gets the panel pages and the login', async (t) => {
  const agent = await remotely();
  t.after(() => agent.close());
  await setPassword(agent);

  assert.equal((await agent.fetch('/', { headers: REMOTE })).status, 200);
  const { cookie } = await login(agent, PASSWORD, REMOTE);
  assert.ok(cookie, 'signed in from another machine');
  assert.equal((await agent.fetch('/whoami', { headers: { ...REMOTE, cookie } })).status, 200, 'API on the session');
});

test('a network caller is refused the token, pairing and the password', async (t) => {
  const agent = await remotely();
  t.after(() => agent.close());
  await setPassword(agent);

  // Correct, and still refused: a token belongs to this machine's extension
  // and CLI, and neither is on another machine.
  const withToken = await agent.fetch('/whoami', { headers: { ...REMOTE, ...bearer(agent) } });
  assert.equal(withToken.status, 403);
  assert.equal((await withToken.json()).error, 'token_not_accepted_remotely');

  // Eight characters, about 40 bits, guessable from the network in the ten
  // minutes it is open — and a right guess is the token.
  const pair = await agent.fetch('/pair', {
    method: 'POST',
    headers: { ...json, ...REMOTE, origin: `chrome-extension://${'a'.repeat(32)}` },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(pair.status, 403);

  const { cookie } = await login(agent, PASSWORD, REMOTE);
  for (const path of ['/web/password', '/mcp', '/bridge/stream']) {
    assert.equal((await agent.fetch(path, { headers: { ...REMOTE, cookie } })).status, 403, path);
  }
});

test('a network caller without a session reaches no API at all', async (t) => {
  const agent = await remotely();
  t.after(() => agent.close());
  await setPassword(agent);

  for (const path of ['/health', '/whoami', '/sessions', '/providers']) {
    assert.equal((await agent.fetch(path, { headers: REMOTE })).status, 401, path);
  }
});

test('loopback is decided on the socket address, in every notation', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.8.9.10']) assert.equal(isLoopback(address), true, address);
  for (const address of ['100.101.102.103', '192.168.1.5', '::ffff:10.0.0.1', '', undefined]) assert.equal(isLoopback(address), false, String(address));
});

/* ---------- listening ---------- */

test('host is loopback by default, 0.0.0.0 by opt-in, and nothing in between', (t) => {
  assert.equal(loadConfig({ home: t.name, configFile: join('nonexistent', 'config.json') }).host, '127.0.0.1');
  assert.deepEqual([...LISTEN_HOSTS].sort(), ['0.0.0.0', '127.0.0.1', 'localhost']);
});

test('a turn ending puts the caret back in the box in the extension only (D623)', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('function setBusy(busy) {');
  const body = panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
  for (const [web, focused] of [[undefined, 1], [{ csrf: 'x' }, 0]]) {
    let count = 0;
    const ids = {};
    const el = (id) => { ids[id] ??= { hidden: false, focus() { count += 1; } }; return ids[id]; };
    const scope = { el, globalThis: { __AIDA_WEB__: web }, document: { querySelector: () => null }, previewRun: {} };
    // Everything else it calls does nothing here.
    const run = new Function('scope', `with (new Proxy(scope, { has: (_, k) => typeof k === 'string' && k !== 'undefined', get: (o, k) => (typeof k === 'symbol' ? undefined : (k in o ? o[k] : () => {})) , set: () => true })) { ${body}\n setBusy(true); setBusy(false); }`);
    run(scope);
    assert.equal(count, focused, web ? 'the web panel: no keyboard over the reply' : 'the extension');
  }
});

test('the banner lists a Tailscale address as such, and only when listening on every interface', () => {
  const interfaces = {
    Tailscale: [{ address: '100.101.102.103', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '192.168.1.5', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  };
  assert.deepEqual(webPanelUrls({ host: '127.0.0.1', port: 8787 }, interfaces).map((u) => u.url), ['http://127.0.0.1:8787/']);
  const all = webPanelUrls({ host: '0.0.0.0', port: 8787 }, interfaces);
  assert.deepEqual(all.map((u) => [u.url, u.label]), [
    ['http://127.0.0.1:8787/', 'this computer'],
    ['http://100.101.102.103:8787/', 'tailscale'],
    ['http://192.168.1.5:8787/', 'Wi-Fi'],
  ]);
});

test('a compressed body is refused before anything decodes it, from another machine or this one', async (t) => {
  // The parser runs before every password and token check, so inflating there
  // put Node's Brotli decoder (CVE-2026-111497) in front of anyone who could
  // reach the port.
  const { brotliCompressSync, gzipSync, deflateSync } = await import('node:zlib');
  const agent = await remotely();
  t.after(() => agent.close());
  assert.equal((await setPassword(agent)).status, 200);
  const body = JSON.stringify({ password: PASSWORD });
  const packed = { br: brotliCompressSync(body), gzip: gzipSync(body), deflate: deflateSync(body) };
  const junk = Buffer.from('not a compressed stream at all');
  const send = async (path, encoding, payload, headers = REMOTE) => {
    const res = await agent.fetch(path, { method: 'POST', headers: { ...json, ...headers, 'content-encoding': encoding }, body: payload });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  for (const path of ['/web/login', '/api/v1/chat/completions']) {
    for (const [encoding, payload] of Object.entries(packed)) {
      const res = await send(path, encoding, payload);
      assert.equal(res.status, 415, `${path} ${encoding}: refused, not inflated`);
      assert.equal(res.body?.error, 'encoding.unsupported');
    }
    // A stream the decoder would choke on gets the same answer: it never
    // reaches the decoder, so no decoder error comes back either.
    const bad = await send(path, 'br', junk);
    assert.equal(bad.status, 415, `${path}: a bad Brotli stream is not decoded`);
    assert.doesNotMatch(JSON.stringify(bad.body), /ERR__|PADDING|BROTLI/i);
  }
  const local = await send('/web/password', 'br', packed.br, bearer(agent));
  assert.equal(local.status, 415, 'from this machine with the token, too');

  // Plain JSON is untouched, and `identity` is not compression.
  assert.equal((await login(agent, PASSWORD, REMOTE)).status, 200);
  assert.equal((await send('/web/login', 'identity', body)).status, 200);
});
