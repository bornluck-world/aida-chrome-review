import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readSub, saveSub, deleteSub } from '../src/subs/store.js';
import { REDIRECT, CONNECT_COPIES_CLI, accessToken, forgetAccess } from '../src/subs/codex/auth.js';
import { CODEX } from '../src/subs/codex/constants.js';

/**
 * Codex Connect: OpenAI sends the browser back to `localhost:1455/auth/callback`
 * and nowhere else, so the agent opens that port for the sign-in. Tests move
 * the port with `config.subs.codex.redirectUri`, so a real `codex login` on
 * this machine is never disturbed.
 *
 * The user's home is an empty folder for this whole file, so nothing is read
 * from a real `~/.codex/auth.json`.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-codex-user-'));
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

/** A port nothing is listening on, as far as anyone can tell. */
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function jwt(payload) {
  const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

/**
 * OpenAI's token endpoint, stubbed. Every request it sees is kept, and the
 * agent's own loopback calls go through untouched.
 */
function stubOpenAI(t, { email = 'me@example.com', accountId = 'acct-1' } = {}) {
  const real = globalThis.fetch;
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return real(target, init);
    if (url === CODEX.tokenUrl) {
      seen.push({ contentType: init?.headers?.['content-type'], body: String(init?.body ?? '') });
      return new Response(JSON.stringify({
        access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/profile': { email } }),
        refresh_token: `refresh-${seen.length}`,
        id_token: jwt({ email, 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }),
        expires_in: 3600,
      }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  });
  return seen;
}

async function withAgent(t, port) {
  const agent = await startTestAgent({
    subs: { codex: { redirectUri: `http://localhost:${port}${REDIRECT.path}` } },
  });
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, method = 'GET') => {
    const res = await agent.fetch(path, { method, headers: auth });
    return { status: res.status, body: await res.json() };
  };
  return { agent, home, call };
}

/** Whether anything answers on `port` now. */
async function answers(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    return true;
  } catch {
    return false;
  }
}

test('the redirect is the one the registration accepts, and Connect does not copy the CLI', () => {
  assert.deepEqual(REDIRECT, { host: 'localhost', port: 1455, path: '/auth/callback' });
  assert.equal(CONNECT_COPIES_CLI, false);
  // The client the CLI's refresh tokens were issued to, so a copied record
  // refreshes with it too.
  assert.equal(CODEX.clientId, 'app_EMoamEEZ73f0CkXaXp7hrann');
});

test('Connect opens the callback port, and the callback there signs Codex in', async (t) => {
  const port = await freePort();
  const { agent, home, call } = await withAgent(t, port);
  const seen = stubOpenAI(t);

  assert.equal(await answers(port), false, 'nothing listens before Connect');
  const started = await call('/subs/codex/login', 'POST');
  assert.equal(started.status, 200);
  const url = new URL(started.body.authUrl);
  assert.equal(`${url.origin}${url.pathname}`, CODEX.authUrl);
  const q = Object.fromEntries(url.searchParams);
  assert.equal(q.client_id, CODEX.clientId);
  assert.equal(q.redirect_uri, `http://localhost:${port}/auth/callback`);
  assert.equal(q.scope, CODEX.scopes.join(' '));
  assert.equal(q.code_challenge_method, 'S256');
  assert.ok(q.code_challenge && q.state);
  assert.equal(q.id_token_add_organizations, 'true');
  assert.equal(q.codex_cli_simplified_flow, 'true');
  assert.equal(q.originator, 'codex_vscode');
  assert.equal(q.prompt, undefined, 'the first account is whoever the browser is signed in as');

  const back = await fetch(`http://localhost:${port}/auth/callback?code=the-code&state=${q.state}`);
  assert.equal(back.status, 200);
  assert.match(await back.text(), /Signed in to OpenAI Codex/);

  // The exchange is form-encoded and carries the verifier the challenge was
  // made from.
  const exchange = seen.find((r) => r.body.includes('authorization_code'));
  assert.equal(exchange.contentType, 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(exchange.body);
  assert.equal(form.get('code'), 'the-code');
  assert.equal(form.get('client_id'), CODEX.clientId);
  assert.equal(form.get('redirect_uri'), q.redirect_uri);
  assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), q.code_challenge);

  const stored = readSub('codex', { home });
  assert.equal(stored.email, 'me@example.com');
  assert.equal(stored.accountId, 'acct-1', 'read from the ID token, where the CLI reads it');
  assert.ok(stored.refreshToken.startsWith('refresh-'));
  const listed = (await call('/subs')).body.subs.find((s) => s.id === 'codex');
  assert.equal(listed.connected, true);

  // Answered, so the port is let go of.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await answers(port), false, 'the port closes once the callback is answered');
  // And the agent's own port does not serve that path: it is not public there,
  // so a bare request meets the token check rather than a callback.
  assert.equal((await agent.fetch('/auth/callback?code=c&state=s')).status, 401);
  forgetAccess({ home });
});

test('a callback with a state the agent never minted is refused', async (t) => {
  const port = await freePort();
  const { home, call } = await withAgent(t, port);
  const seen = stubOpenAI(t);
  await call('/subs/codex/login', 'POST');
  const back = await fetch(`http://localhost:${port}/auth/callback?code=c&state=forged`);
  assert.equal(back.status, 400);
  assert.match(await back.text(), /state it was started with/);
  assert.equal(seen.length, 0, 'the code is never redeemed');
  assert.equal(readSub('codex', { home }), null);
});

test('a port somebody else holds is refused with a reason, and nothing is started', async (t) => {
  const port = await freePort();
  const { call } = await withAgent(t, port);
  const other = createServer();
  await new Promise((resolve) => other.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => other.close(resolve)));

  const started = await call('/subs/codex/login', 'POST');
  assert.equal(started.status, 409);
  assert.equal(started.body.error, 'callback_port_busy');
  assert.match(started.body.detail, new RegExp(`Port ${port} is in use.*codex login`));
});

test('the CLI\'s /cancel releases the port, and the sign-in it served is over', async (t) => {
  const port = await freePort();
  const { call } = await withAgent(t, port);
  stubOpenAI(t);
  const state = new URL((await call('/subs/codex/login', 'POST')).body.authUrl).searchParams.get('state');

  const cancel = await fetch(`http://127.0.0.1:${port}/cancel`);
  assert.equal(await cancel.text(), 'Login cancelled');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await answers(port), false, 'a `codex login` can now take the port');

  // Connect again: a fresh port and a fresh state; the old one is not honoured.
  const again = new URL((await call('/subs/codex/login', 'POST')).body.authUrl).searchParams.get('state');
  assert.notEqual(again, state);
  const stale = await fetch(`http://localhost:${port}/auth/callback?code=c&state=${state}`);
  assert.equal(stale.status, 400);
});

test('pressing Connect twice keeps one port, and the second sign-in is the one that counts', async (t) => {
  const port = await freePort();
  const { home, call } = await withAgent(t, port);
  stubOpenAI(t);
  const first = new URL((await call('/subs/codex/login', 'POST')).body.authUrl).searchParams.get('state');
  const second = new URL((await call('/subs/codex/login', 'POST')).body.authUrl).searchParams.get('state');
  assert.notEqual(first, second);
  const back = await fetch(`http://localhost:${port}/auth/callback?code=c&state=${second}`);
  assert.equal(back.status, 200);
  assert.ok(readSub('codex', { home }));
  forgetAccess({ home });
});

test('Connect signs in on OpenAI\'s page even when ~/.codex/auth.json is there', async (t) => {
  const port = await freePort();
  const { home, call } = await withAgent(t, port);
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  writeFileSync(join(userHome, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'cli-refresh', access_token: 'cli-access' } }));
  t.after(() => rmSync(join(userHome, '.codex'), { recursive: true, force: true }));
  // Signed out of AIDA: the mark keeps the CLI's file from being read in.
  saveSub('codex', { refreshToken: 'old' }, { home });
  deleteSub('codex', { home, mark: true });

  const started = await call('/subs/codex/login', 'POST');
  assert.equal(started.status, 200);
  assert.ok(started.body.authUrl, 'a consent page, not a copy of the CLI\'s sign-in');
  assert.equal(started.body.connected, undefined);
  assert.equal(readSub('codex', { home }), null, 'nothing copied while the sign-in is waited on');
});

test('Add account asks OpenAI for its login form', async (t) => {
  const port = await freePort();
  const { home, call } = await withAgent(t, port);
  saveSub('codex', { refreshToken: 'r-one', email: 'one@example.com' }, { home });
  const added = await call('/subs/codex/accounts', 'POST');
  assert.equal(added.status, 200);
  assert.equal(added.body.account, 'codex-2');
  assert.equal(new URL(added.body.authUrl).searchParams.get('prompt'), 'login');
  assert.equal(await answers(port), true, 'and the callback port is open for it');
});

test('a refresh uses the Codex client id, and keeps the account id the ID token names', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-codex-refresh-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const seen = stubOpenAI(t, { accountId: 'acct-new' });
  saveSub('codex', { refreshToken: 'cli-refresh', accessToken: jwt({ exp: 1 }), accountId: 'acct-old' }, { home });
  await accessToken({ home });
  const body = JSON.parse(seen[0].body);
  assert.equal(body.client_id, CODEX.clientId);
  assert.equal(body.grant_type, 'refresh_token');
  assert.equal(body.refresh_token, 'cli-refresh');
  assert.equal(readSub('codex', { home }).accountId, 'acct-new');
  forgetAccess({ home });
});
