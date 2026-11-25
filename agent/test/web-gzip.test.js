import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { gunzipSync } from 'node:zlib';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { takesGzip } from '../src/web/gzip.js';
import { safeRelative } from '../src/web/files.js';

/**
 * Gzip for what the agent sends (D480): JSON answers, the web panel's page and
 * the extension files, to a client that takes it; never `/chat`'s stream. The
 * raw bytes are read with `node:http`, which does not unpack them, so what
 * went over the wire is what is checked.
 */

const PASSWORD = 'correct horse battery';
const json = { 'content-type': 'application/json' };

function raw(agent, path, { method = 'GET', headers = {}, body = null } = {}) {
  const { port } = new URL(agent.base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function signedIn(agent) {
  await agent.fetch('/web/password', {
    method: 'POST', headers: { ...json, authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ password: PASSWORD }),
  });
  const res = await agent.fetch('/web/login', { method: 'POST', headers: json, body: JSON.stringify({ password: PASSWORD }) });
  return res.headers.get('set-cookie').split(';')[0];
}

test('takesGzip reads Accept-Encoding, q=0 included', () => {
  const of = (v) => takesGzip({ headers: { 'accept-encoding': v } });
  assert.equal(of('gzip, deflate, br'), true);
  assert.equal(of('br;q=1.0, gzip;q=0.8'), true);
  assert.equal(of('gzip;q=0'), false);
  assert.equal(of('*'), true);
  assert.equal(of('br'), false);
  assert.equal(takesGzip({ headers: {} }), false);
});

test('a JSON answer is gzipped to a client that takes it, plain to one that does not, and a small one plain', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Big' });
  agent.ctx.sessions.update(s.id, { instruction: 'x'.repeat(20_000) });
  const auth = { authorization: `Bearer ${agent.token}` };

  const packed = await raw(agent, `/sessions/${s.id}`, { headers: { ...auth, 'accept-encoding': 'gzip' } });
  assert.equal(packed.status, 200);
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.match(packed.headers['content-type'], /^application\/json/);
  assert.match(packed.headers.vary, /Accept-Encoding/i);
  const back = JSON.parse(gunzipSync(packed.body));
  assert.equal(back.id, s.id);
  assert.ok(packed.body.length < 2_000, 'twenty thousand x shrink');

  const plain = await raw(agent, `/sessions/${s.id}`, { headers: auth });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(plain.body), back, 'the same answer');

  const small = await raw(agent, '/health', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(small.headers['content-encoding'], undefined, 'below the floor');

  // fetch, as the extension and the web panel read it, unpacks it itself.
  const read = await agent.fetch(`/sessions/${s.id}`, { headers: auth });
  assert.equal((await read.json()).id, s.id);
});

test('the web panel\'s page and files are gzipped, revalidate with an ETag, and pictures are not packed again', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const cookie = await signedIn(agent);
  const gz = { cookie, 'accept-encoding': 'gzip' };

  const page = await raw(agent, '/', { headers: gz });
  assert.equal(page.headers['content-encoding'], 'gzip');
  assert.match(gunzipSync(page.body).toString(), /<meta name="aida-csrf"/);
  assert.equal(page.headers['cache-control'], 'no-store', 'the page still carries the session');

  const panel = await raw(agent, '/ext/sidepanel/panel.js', { headers: gz });
  assert.equal(panel.status, 200);
  assert.equal(panel.headers['content-encoding'], 'gzip');
  assert.match(panel.headers['content-type'], /javascript/);
  const unpacked = gunzipSync(panel.body);
  assert.ok(panel.body.length < unpacked.length / 2);
  assert.equal(Number(panel.headers['content-length']), panel.body.length);

  const again = await raw(agent, '/ext/sidepanel/panel.js', { headers: { ...gz, 'if-none-match': panel.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);

  const font = await raw(agent, '/ext/vendor/fonts/inter.woff2', { headers: gz });
  assert.equal(font.status, 200);
  assert.equal(font.headers['content-encoding'], undefined, 'a font is packed already');

  const head = await raw(agent, '/ext/ui.css', { method: 'HEAD', headers: gz });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
});

test('the file routes keep their rules: signed in, the served folders only, no way out of the extension', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const cookie = await signedIn(agent);
  assert.equal((await raw(agent, '/ext/sidepanel/panel.js')).status, 401);
  assert.equal((await raw(agent, '/ext/sidepanel/mermaid-frame.html')).status, 200, 'the diagram frame has no cookie (D327)');
  assert.match((await raw(agent, '/ext/sidepanel/mermaid-frame.html')).headers['content-security-policy'], /sandbox allow-scripts/);
  for (const path of ['/ext/manifest.json', '/ext/background.js', '/ext/sidepanel/%2e%2e/manifest.json',
    '/ext/sidepanel/..%2fmanifest.json', '/ext/sidepanel/..%5cmanifest.json', '/ext/sidepanel/', '/ext/sidepanel/nope.js', '/ext/lib']) {
    const res = await raw(agent, path, { headers: { cookie } });
    assert.equal(res.status, 404, path);
  }
  assert.equal((await raw(agent, '/ext/ui.css', { method: 'POST', headers: { cookie } })).status, 404);
  assert.equal(safeRelative('/root', '%2e%2e/x'), null);
  assert.equal(safeRelative('/root', 'a//b'), null);
  assert.equal(safeRelative('/root', '%E0%A4%A'), null, 'a bad escape');
  assert.equal(safeRelative('/root', 'a/b.js').rel, 'a/b.js');
});

test('the chat stream is never gzipped, so its events arrive as they are written', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = {
    name: 'p', type: 'stub', model: 'p-1', supportsTools: false,
    async *stream() { yield { type: 'text', text: 'y'.repeat(5_000) }; yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: model,
    resolve: (name) => { if (name && name !== 'p') throw new ProviderError('unknown_provider', 'no'); return model; },
    list: () => [{ name: 'p', type: 'stub', model: 'p-1', ok: true, isDefault: true }],
  };
  const res = await raw(agent, '/chat', {
    method: 'POST',
    headers: { ...json, authorization: `Bearer ${agent.token}`, 'accept-encoding': 'gzip' },
    body: JSON.stringify({ provider: 'p', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  assert.equal(res.headers['content-encoding'], undefined);
  assert.match(res.body.toString(), /yyyy/);
});
