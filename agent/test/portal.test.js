import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';

const json = { 'content-type': 'application/json' };

async function login(agent, token = agent.token) {
  const res = await agent.fetch('/portal/login', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? null;
  const body = await res.json().catch(() => null);
  return { status: res.status, cookie, csrf: body?.csrf ?? null };
}

test('the portal page is served', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /AIDA/);
});

test('a wrong token cannot start a session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { status, cookie } = await login(agent, 'not-the-token');
  assert.equal(status, 401);
  assert.equal(cookie, null, 'a rejected login must not set a session cookie');
});

test('login issues an HttpOnly, SameSite=Strict session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/portal/login', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token: agent.token }),
  });
  assert.equal(res.status, 200);

  const setCookie = res.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i, 'the session must be unreadable from script');
  assert.match(setCookie, /SameSite=Strict/i, 'first line of CSRF defence');
  assert.ok((await res.json()).csrf, 'a CSRF token is required for state-changing requests');
});

test('a session authenticates GETs without a bearer token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { cookie } = await login(agent);
  const res = await agent.fetch('/whoami', { headers: { cookie } });
  assert.equal(res.status, 200);
});

test('a state-changing request without the CSRF token is refused', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());

  const { cookie } = await login(agent);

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

  const { cookie, csrf } = await login(agent);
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

  const a = await login(agent);
  const b = await login(agent);

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: { ...json, cookie: a.cookie, 'x-aida-csrf': b.csrf },
    body: JSON.stringify({ command: 'Write-Output hi' }),
  });
  assert.equal(res.status, 403);
});

test('logout invalidates the session', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { cookie, csrf } = await login(agent);
  await agent.fetch('/portal/logout', { method: 'POST', headers: { cookie, 'x-aida-csrf': csrf } });

  const res = await agent.fetch('/whoami', { headers: { cookie } });
  assert.equal(res.status, 401);
});
