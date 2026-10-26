import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import { saveSub, readSub, setSubLimits } from '../src/subs/store.js';
import { forgetAccess as forgetCodex } from '../src/subs/codex/auth.js';
import { forgetAccess as forgetClaude } from '../src/subs/claude/auth.js';
import { forgetAccess as forgetAntigravity } from '../src/subs/antigravity/auth.js';
import { createCodexProvider } from '../src/providers/codex.js';

/**
 * A model list or quota read that gets a 401 refreshes the token once and asks
 * again, as a chat turn does; one that is refused again says the sign-in has
 * expired, and how to get it back, rather than "backend unreachable".
 *
 * A throwaway user home as well as the test agent's `.aida`, so nothing here
 * reads the developer's own `~/.codex` or `~/.claude`. Every outbound call goes
 * to a stub keyed by URL; no token value is ever printed.
 */

function jwt(name, inSeconds) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + inSeconds, name })}.sig`;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
});

/** A started agent in a throwaway user home, with `fetch` stubbed by `route`. */
async function setUp(t, route) {
  const userHome = mkdtempSync(join(tmpdir(), 'aida-401-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  const realFetch = globalThis.fetch;
  const agent = await startTestAgent();
  const calls = [];
  globalThis.fetch = async (u, init = {}) => {
    const url = String(u);
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return realFetch(u, init);
    const bearer = (init.headers?.authorization ?? init.headers?.Authorization ?? '').replace(/^Bearer /, '');
    calls.push({ url, bearer });
    return route(url, bearer, init);
  };
  forgetCodex();
  forgetClaude();
  forgetAntigravity();
  t.after(() => {
    globalThis.fetch = realFetch;
    agent.close();
    forgetCodex();
    forgetClaude();
    forgetAntigravity();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(userHome, { recursive: true, force: true });
  });
  const auth = { authorization: `Bearer ${agent.token}` };
  const get = async (path) => {
    const res = await agent.fetch(path, { headers: auth });
    return { status: res.status, body: await res.json() };
  };
  return { agent, home: agent.ctx.config.home, calls, get };
}

const tokenCalls = (calls, host) => calls.filter((c) => c.url.includes(host));

test('Codex: an in-date token that works is used as it is; Refresh spends no refresh token', async (t) => {
  const live = jwt('live', 3600);
  const { home, calls, get } = await setUp(t, (url) => {
    if (url.includes('/codex/models')) return json({ models: [{ slug: 'gpt-x', context_window: 400000 }] });
    if (url.includes('wham/usage')) return json({ rate_limit: {}, plan_type: 'plus' });
    return json({}, 404);
  });
  saveSub('codex', { refreshToken: 'r-1', accessToken: live }, { home });

  const models = await get('/subs/codex/models');
  assert.equal(models.status, 200);
  assert.equal(models.body.models[0], 'gpt-x');
  assert.equal(models.body.signinExpired, undefined);
  assert.equal((await get('/subs/codex/quota')).status, 200);
  assert.equal(tokenCalls(calls, 'auth.openai.com').length, 0, 'no 401, no refresh');
  assert.equal(readSub('codex', { home }).refreshToken, 'r-1');
});

test('Codex: a 401 on the model list refreshes the token once and asks again', async (t) => {
  const stale = jwt('stale', 3600);
  const fresh = jwt('fresh', 3600);
  const { home, calls, get } = await setUp(t, (url, bearer) => {
    if (url.includes('auth.openai.com')) return json({ access_token: fresh, refresh_token: 'r-2', expires_in: 3600 });
    if (url.includes('/codex/models')) {
      return bearer === fresh ? json({ models: [{ slug: 'gpt-x', context_window: 400000 }] }) : json({ error: 'revoked' }, 401);
    }
    return json({}, 404);
  });
  // In date by its own `exp`, but the backend no longer takes it.
  saveSub('codex', { refreshToken: 'r-1', accessToken: stale }, { home });

  const models = await get('/subs/codex/models');
  assert.equal(models.status, 200);
  assert.equal(models.body.models[0], 'gpt-x');
  assert.equal(models.body.source, 'backend', 'the backend list, not the saved one');
  assert.equal(models.body.signinExpired, undefined);
  assert.equal(tokenCalls(calls, 'auth.openai.com').length, 1, 'one refresh');
  const asked = calls.filter((c) => c.url.includes('/codex/models'));
  assert.deepEqual(asked.map((c) => c.bearer === fresh), [false, true], 'asked with the old token, then the new');
  assert.equal(readSub('codex', { home }).refreshToken, 'r-2', 'the rotated refresh token is kept');
});

test('Codex: refused again, the card keeps the saved list and says the sign-in expired', async (t) => {
  const stale = jwt('stale', 3600);
  const { home, calls, get } = await setUp(t, (url) => {
    if (url.includes('auth.openai.com')) return json({ error: 'invalid_grant' }, 400);
    if (url.includes('/codex/models') || url.includes('wham/usage')) return json({ error: 'revoked' }, 401);
    return json({}, 404);
  });
  saveSub('codex', {
    refreshToken: 'r-dead',
    accessToken: stale,
    lastQuota: { windows: [{ name: 'Session', remainingFraction: 0.4 }], buckets: [], cachedAt: 1 },
  }, { home });
  setSubLimits('codex', { 'gpt-saved': { contextTokens: 272000, maxOutputTokens: 128000 } }, { home });

  const models = await get('/subs/codex/models');
  assert.equal(models.status, 200);
  assert.equal(models.body.signinExpired, true);
  assert.match(models.body.detail, /Codex sign-in expired: Refetch, or sign in again/);
  assert.equal(models.body.models[0], 'gpt-saved', 'what was last saved still goes back');
  assert.equal(models.body.source, 'saved');
  assert.equal(models.body.unauthorized, undefined);

  const quota = await get('/subs/codex/quota');
  assert.equal(quota.status, 200);
  assert.equal(quota.body.signinExpired, true);
  assert.equal(quota.body.windows[0].remainingFraction, 0.4, 'and the last quota');
  assert.equal(readSub('codex', { home }).refreshToken, 'r-dead', 'nothing is written over the record');
  assert.ok(tokenCalls(calls, 'auth.openai.com').length >= 1);
});

test('Claude: a 401 on the quota refreshes once and asks again', async (t) => {
  const { home, calls, get } = await setUp(t, (url, bearer) => {
    if (url.includes('oauth/token')) return json({ access_token: 'a-fresh', refresh_token: 'r-2', expires_in: 3600 });
    if (url.includes('oauth/usage')) {
      return bearer === 'a-fresh'
        ? json({ five_hour: { utilization: 10, resets_at: null }, seven_day: { utilization: 20, resets_at: null } })
        : json({ error: 'revoked' }, 401);
    }
    return json({}, 200);
  });
  saveSub('claude', { refreshToken: 'r-1', accessToken: 'a-stale', expiresAt: Date.now() + 3_600_000, email: 'x@y.z', emailFrom: 'skip' }, { home });

  const quota = await get('/subs/claude/quota');
  assert.equal(quota.status, 200);
  assert.equal(quota.body.signinExpired, undefined);
  assert.equal(quota.body.cached, undefined, 'a live reading, not the saved one');
  assert.equal(tokenCalls(calls, 'oauth/token').length, 1);
  assert.equal(readSub('claude', { home }).refreshToken, 'r-2');
});

test('Antigravity: refused twice, the route answers 401 signin_expired with no Refetch to offer', async (t) => {
  const { home, calls, get } = await setUp(t, (url) => {
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: `g-${Math.random()}`, expires_in: 3600 });
    if (url.includes('fetchAvailableModels')) return json({ error: { message: 'Request had invalid authentication credentials.' } }, 401);
    return json({}, 404);
  });
  saveSub('antigravity', { refreshToken: 'r-g' }, { home });

  const models = await get('/subs/antigravity/models');
  assert.equal(models.status, 401);
  assert.equal(models.body.error, 'signin_expired');
  assert.equal(models.body.detail, 'Google Antigravity IDE sign-in expired: sign in again.');
  assert.equal(tokenCalls(calls, 'oauth2.googleapis.com').length, 2, 'the first token, then one forced refresh');
  assert.equal(calls.filter((c) => c.url.includes('fetchAvailableModels')).length, 2, 'asked twice, no more');
});

test('a refresh token the endpoint refuses before anything is asked says sign-in expired too', async (t) => {
  const { home, get } = await setUp(t, (url) => {
    if (url.includes('oauth2.googleapis.com/token')) return json({ error: 'invalid_grant' }, 400);
    return json({}, 404);
  });
  saveSub('antigravity', { refreshToken: 'r-dead' }, { home });

  const quota = await get('/subs/antigravity/quota');
  assert.equal(quota.status, 401);
  assert.equal(quota.body.error, 'signin_expired');
  assert.match(quota.body.detail, /^Google Antigravity IDE sign-in expired: sign in again\. \(/);
});

test('a chat turn still refused after its own refresh says the sign-in expired', async (t) => {
  const stale = jwt('stale', 3600);
  const { home } = await setUp(t, (url) => {
    if (url.includes('auth.openai.com')) return json({ error: 'invalid_grant' }, 400);
    if (url.includes('/responses')) return json({ error: 'revoked' }, 401, { 'retry-after': '0' });
    return json({}, 404);
  });
  saveSub('codex', { refreshToken: 'r-dead', accessToken: stale }, { home });

  const codex = createCodexProvider({ config: { home } });
  const events = [];
  for await (const event of codex.stream({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-x' })) events.push(event);
  const error = events.find((e) => e.type === 'error');
  assert.ok(error, 'the turn ends in an error');
  assert.equal(error.code, 'signin_expired');
  assert.match(error.message, /^Codex sign-in expired: Refetch, or sign in again, on the Subs tab\./);
});
