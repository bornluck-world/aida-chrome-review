import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readSub, saveSub, setSubModels, setSubLimits } from '../src/subs/store.js';
import { antigravityConfig } from '../src/subs/antigravity/constants.js';
import { cliUserAgent, cliVersion, cliPaths, resetCliUserAgentCache, api as cliApi, CLI_BUILDS } from '../src/subs/antigravity/cli.js';
import { fetchModels as ideFetchModels } from '../src/subs/antigravity/api.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { forgetAccess } from '../src/subs/antigravity/auth.js';
import { createRegistry } from '../src/providers/index.js';

/**
 * Google Antigravity CLI (D345): the IDE's backend and sign-in under the CLI's
 * own header, as a redacted capture of `agy` 1.4.7 recorded it, with no
 * `x-goog-api-client`; and its own records, accounts, ticks and quota.
 *
 * The user's home is an empty folder for this file, so no CLI's real sign-in
 * is read.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-user-'));
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});

const CAPTURED = 'antigravity/cli/1.4.7 (aidev_client; os_type=windows; arch=amd64; cl=1006008713; auth_method=consumer)';
const HEADER = /^antigravity\/cli\/\d+\.\d+\.\d+ \(aidev_client; os_type=\w+; arch=\w+(; cl=\d+)?; auth_method=consumer\)$/;

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-agy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('the header is the one the CLI sends, version and build as captured', () => {
  resetCliUserAgentCache();
  assert.equal(cliUserAgent({ platform: 'win32', arch: 'x64', version: '1.4.7' }), CAPTURED);
  assert.equal(
    cliUserAgent({ platform: 'darwin', arch: 'arm64', version: '1.5.0' }),
    'antigravity/cli/1.5.0 (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer)',
    'a version with no captured build sends no build, rather than another version’s',
  );
  assert.equal(cliUserAgent({ userAgent: 'stated/1' }), 'stated/1', 'a stated header wins');
  assert.equal(CLI_BUILDS['1.4.7'], 1006008713);
  assert.equal(CLI_BUILDS['1.5.18'], 1030252320);
  assert.equal(
    cliUserAgent({ platform: 'win32', arch: 'x64', version: '1.5.18' }),
    'antigravity/cli/1.5.18 (aidev_client; os_type=windows; arch=amd64; cl=1030252320; auth_method=consumer)',
  );
});

test('the version is asked of the installed agy, and the floor answers when there is none', () => {
  const ran = [];
  const run = (path) => { ran.push(path); return '1.6.2\n'; };
  assert.equal(cliVersion({ paths: ['/none', '/agy'], exists: (p) => p === '/agy', run }), '1.6.2');
  assert.deepEqual(ran, ['/agy'], 'only a path that exists is run');
  assert.equal(cliVersion({ paths: ['/none'], exists: () => false, run }), null);
  assert.equal(cliVersion({ paths: ['/agy'], exists: () => true, run: () => { throw new Error('no'); } }), null);
  const win = cliPaths({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L' }, home: 'C:\\H' });
  assert.equal(win[0], join('C:\\L', 'agy', 'bin', 'agy.exe'));
  assert.equal(win[1], join('C:\\H', '.gemini', 'bin', 'agy.exe'));
  assert.equal(cliPaths({ platform: 'win32', env: {}, cliPath: 'X:\\agy.exe' })[0], 'X:\\agy.exe', 'a stated path first');
});

test('the CLI shares the IDE’s backend and sign-in client, and neither sends x-goog-api-client (D406)', () => {
  const ide = antigravityConfig({});
  const cli = antigravityConfig({}, 'antigravity-cli');
  assert.equal(ide.apiClient, null, 'IDE 2.6 sends none');
  assert.equal(cli.apiClient, null);
  assert.equal(antigravityConfig({ subs: { antigravity: { apiClient: 'gl-go/1.28' } } }).apiClient, 'gl-go/1.28', 'config can still state one');
  assert.equal(antigravityConfig({ subs: { antigravity: { apiClient: 'gl-go/1.28' } } }, 'antigravity-cli').apiClient, null, 'and the CLI does not take it');
  assert.equal(cli.apiBase, ide.apiBase);
  assert.equal(cli.clientId === ide.clientId, true, 'the same sign-in client, which agy.exe carries');
  assert.equal(antigravityConfig({ subs: { 'antigravity-cli': { project: 'p' } } }, 'antigravity-cli').project, 'p');
});

test('model and quota calls go out under the CLI’s header, and the IDE’s still under its own', async (t) => {
  const home = tempHome(t);
  saveSub('antigravity-cli', { refreshToken: 'r', userAgent: CAPTURED }, { home });
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), headers: init.headers });
    return new Response(JSON.stringify({ models: {} }), { status: 200 });
  };
  await cliApi.fetchModels('tok', { home, config: { home }, fetchImpl });
  await cliApi.fetchQuota('tok', { home, config: { home }, fetchImpl });
  for (const call of seen) {
    assert.equal(call.headers['user-agent'], CAPTURED);
    assert.equal('x-goog-api-client' in call.headers, false, `${call.url}: the CLI sends none`);
  }
  assert.ok(seen.some((c) => c.url.endsWith('v1internal:fetchAvailableModels')));
  assert.ok(seen.some((c) => c.url.endsWith('v1internal:retrieveUserQuotaSummary')));

  saveSub('antigravity', { refreshToken: 'r', userAgent: 'antigravity/hub/2.31.2 (aidev_client; os_type=windows; arch=amd64; cl=1020628950)' }, { home });
  seen.length = 0;
  await ideFetchModels('tok', { home, config: { home }, fetchImpl });
  assert.match(seen[0].headers['user-agent'], /^antigravity\/hub\//);
  assert.equal('x-goog-api-client' in seen[0].headers, false, 'IDE 2.6 sends none (D406)');
});

test('a CLI turn streams under the CLI’s header and its own record', async (t) => {
  const home = tempHome(t);
  forgetAccess();
  // No header written down, so the one sent is derived, by type.
  saveSub('antigravity-cli', { refreshToken: 'r-cli' }, { home });
  setSubModels('antigravity-cli', ['gemini-3.8-flash-low'], { home });
  setSubLimits('antigravity-cli', { 'gemini-3.8-flash-low': { maxOutputTokens: 65_536 } }, { home });
  const provider = createAntigravityProvider({ name: 'antigravity-cli', config: { home, subType: 'antigravity-cli' } });
  assert.equal(provider.type, 'antigravity-cli');
  assert.equal(provider.connected, true);

  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      assert.match(String(init.body), /refresh_token=r-cli/, 'the CLI’s own refresh token');
      return new Response(JSON.stringify({ access_token: 'a-cli', expires_in: 3600 }), { status: 200 });
    }
    sent.push({ url: u, headers: init.headers });
    const event = { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] } };
    return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }] })) {
    if (event.type === 'error') throw new Error(event.error?.message ?? 'turn failed');
  }
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /v1internal:streamGenerateContent/);
  assert.match(sent[0].headers['user-agent'], HEADER);
  assert.equal(sent[0].headers.authorization, 'Bearer a-cli');
  assert.equal('x-goog-api-client' in sent[0].headers, false);
  forgetAccess();
});

test('it is its own subscription: a card, a provider, its own sign-in and accounts', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, method = 'GET') => {
    const res = await agent.fetch(path, { method, headers: auth });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
  };

  const card = (await call('/subs')).body.subs.find((s) => s.id === 'antigravity-cli');
  assert.equal(card.label, 'Google Antigravity CLI');
  assert.equal(card.cliFile, null, 'no CLI credential file to copy from');
  assert.equal(card.connected, false);
  const listed = agent.ctx.providers.list().find((p) => p.name === 'antigravity-cli');
  assert.equal(listed.type, 'antigravity-cli');
  assert.equal(listed.handle, '#m1');

  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1')) return real(target, init);
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r-new', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('userinfo')) return new Response(JSON.stringify({ email: 'cli@example.com' }), { status: 200 });
    return new Response('{}', { status: 500 });
  });

  const login = await call('/subs/antigravity-cli/login', 'POST');
  assert.equal(new URL(login.body.authUrl).searchParams.get('redirect_uri'), `http://127.0.0.1:${agent.ctx.config.port}/subs/antigravity-cli/callback`);
  const done = await call('/subs/antigravity-cli/callback?code=c');
  assert.equal(done.status, 200);
  assert.match(done.body, /Signed in to Google Antigravity CLI/);
  const record = readSub('antigravity-cli', { home });
  assert.equal(record.email, 'cli@example.com');
  assert.match(record.userAgent, HEADER, 'the CLI’s header is written down at sign-in');
  assert.equal(readSub('antigravity', { home }), null, 'the IDE is not signed in by it');

  const added = await call('/subs/antigravity-cli/accounts', 'POST');
  assert.equal(added.body.account, 'antigravity-cli-2');
  assert.equal(added.body.handle, '#m2');
});

test('a second CLI account is built at start as a provider of the CLI', (t) => {
  const home = tempHome(t);
  saveSub('antigravity-cli-2', { refreshToken: 'r2' }, { home });
  const registry = createRegistry({ home, providers: { 'antigravity-cli': { type: 'antigravity-cli', home } } });
  const second = registry.resolve('antigravity-cli-2');
  assert.equal(second.type, 'antigravity-cli');
  assert.equal(second.connected, true);
  assert.deepEqual(registry.list().filter((p) => p.type === 'antigravity-cli').map((p) => [p.name, p.handle]), [
    ['antigravity-cli', '#m1'],
    ['antigravity-cli-2', '#m2'],
  ]);
});

/** The `thinkingConfig` one turn sends, and what Overview says of it. */
async function thinkingSent(t, { type, model, stated }) {
  const home = tempHome(t);
  forgetAccess();
  saveSub(type, { refreshToken: `r-${type}`, userAgent: 'test/1' }, { home });
  setSubModels(type, [model], { home });
  setSubLimits(type, { [model]: stated }, { home });
  const provider = createAntigravityProvider({ name: type, config: { home, subType: type } });
  let body = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }), { status: 200 });
    }
    body = JSON.parse(init.body);
    const event = { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] } };
    return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], model })) {
    if (event.type === 'error') throw new Error(event.error?.message ?? 'turn failed');
  }
  t.mock.restoreAll();
  forgetAccess();
  return { config: body.request.generationConfig.thinkingConfig, shown: provider.describe({ model }).thinking };
}

test('a CLI Claude turn sends its level and no budget, as the CLI does; the IDE still sends budget 0 (D346)', async (t) => {
  const claude = { maxOutputTokens: 128_000 };
  const cli = await thinkingSent(t, { type: 'antigravity-cli', model: 'claude-sonnet-5-5-high', stated: claude });
  assert.deepEqual(cli.config, { includeThoughts: true, thinkingLevel: 'HIGH' });
  assert.equal(cli.shown, 'level HIGH · signed', 'and Overview says what is sent');

  const ide = await thinkingSent(t, { type: 'antigravity', model: 'claude-sonnet-5-5-high', stated: claude });
  assert.deepEqual(ide.config, { includeThoughts: true, thinkingBudget: 0, thinkingLevel: 'HIGH' });
  assert.equal(ide.shown, 'level HIGH · budget 0 · signed');

  const flash = await thinkingSent(t, { type: 'antigravity-cli', model: 'gemini-3.8-flash-high', stated: { maxOutputTokens: 65_536 } });
  assert.deepEqual(flash.config, { includeThoughts: true, thinkingBudget: -1 }, 'Flash keeps its budget on the CLI, as captured');
});
