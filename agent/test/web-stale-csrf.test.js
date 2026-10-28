import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * A web-panel page whose CSRF token has gone stale heals itself.
 *
 * Signing in again in another tab replaces the cookie every tab shares, while
 * this page keeps the token it was served with; each change it makes is then
 * refused `403 csrf_failed`, and stayed refused. It now reloads, as a 401 does,
 * and the agent serves it the current token. Driven through the real client,
 * on a plain request and on a stream.
 */

globalThis.chrome = {
  storage: { local: { get: async () => ({ port: 8787 }), set: async () => {}, remove: async () => {} } },
};

const { compactSession, jobStream } = await import('../../extension/lib/agent-client.js');

function webPage() {
  const page = { csrf: 'old', reloads: 0 };
  page.signedOut = () => { page.reloads += 1; };
  globalThis.__AIDA_WEB__ = page;
  return page;
}

function answer(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status });
}

async function drain(gen) {
  for await (const _ of gen) { /* nothing */ }
}

test('a 403 csrf_failed reloads the web panel, on a request and on a stream', async (t) => {
  t.after(() => { delete globalThis.__AIDA_WEB__; });
  const page = webPage();

  answer(403, { error: 'csrf_failed' });
  await assert.rejects(compactSession('c-a-b', 'k'), { code: 'csrf_failed' });
  assert.equal(page.reloads, 1, 'a plain request');

  await assert.rejects(drain(jobStream('j1')), { code: 'csrf_failed' });
  assert.equal(page.reloads, 2, 'a stream, which reads the reply before checking it');
});

test('a 401 still reloads, and another 403 does not', async (t) => {
  t.after(() => { delete globalThis.__AIDA_WEB__; });
  const page = webPage();

  answer(401, { error: 'missing_bearer_token' });
  await assert.rejects(compactSession('c-a-b', 'k'));
  assert.equal(page.reloads, 1);

  // A refusal that is about the request, not the page: nothing to heal.
  answer(403, { error: 'remote_forbidden' });
  await assert.rejects(compactSession('c-a-b', 'k'), { code: 'remote_forbidden' });
  assert.equal(page.reloads, 1);
});

test('the extension, which has no web page, is untouched by either', async () => {
  delete globalThis.__AIDA_WEB__;
  answer(403, { error: 'csrf_failed' });
  await assert.rejects(compactSession('c-a-b', 'k'), { code: 'csrf_failed' });
});
