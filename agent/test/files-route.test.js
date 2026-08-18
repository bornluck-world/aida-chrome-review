import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function post(agent, body, token = agent.token) {
  const res = await agent.fetch('/files/stat', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('a real file comes back as metadata, and only metadata', async (t) => {
  // The whole security story of this route: attaching a file attaches its
  // *path*, and the contents are read by the model through the shell tool,
  // where the approval card and the shellMode ceiling are. A route that
  // returned contents would be a way around that gate.
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-files-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });

  const path = join(dir, 'notes.MD');
  writeFileSync(path, 'x'.repeat(4096));

  const { status, body } = await post(agent, { path });
  assert.equal(status, 200);
  assert.equal(body.path, path);
  assert.equal(body.name, 'notes.MD');
  assert.equal(body.bytes, 4096);
  assert.equal(body.ext, 'md', 'lower-cased, and without the dot');
  assert.deepEqual(Object.keys(body).sort(), ['bytes', 'ext', 'name', 'path']);
  assert.ok(!JSON.stringify(body).includes('xxxx'), 'no contents, ever');
});

test('a path that is not there says so, and says which', async (t) => {
  // "Could not attach" covers up which problem you have, and the two have
  // different fixes.
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-files-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });

  const missing = await post(agent, { path: join(dir, 'nope.txt') });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'not_found');
  assert.match(missing.body.detail, /nope\.txt/, 'the path is in the message');

  mkdirSync(join(dir, 'folder'));
  const folder = await post(agent, { path: join(dir, 'folder') });
  assert.equal(folder.status, 400);
  assert.equal(folder.body.error, 'is_directory');
});

test('a relative path is refused rather than resolved', async (t) => {
  // Against what? The agent's working directory is its own — not the panel's
  // and not the conversation's — so resolving one gives a confident answer
  // about the wrong file.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { status, body } = await post(agent, { path: 'PLAN.md' });
  assert.equal(status, 400);
  assert.equal(body.error, 'not_absolute');
  assert.match(body.detail, /full path/);
});

test('stat needs a token like everything else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const res = await agent.fetch('/files/stat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: '/tmp/x.txt' }),
  });
  assert.equal(res.status, 401);
});

test('a missing or empty path is a bad request, not a crash', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  for (const path of [undefined, '', '   ', 42]) {
    const { status, body } = await post(agent, { path });
    assert.equal(status, 400, `${JSON.stringify(path)} should be refused`);
    assert.equal(body.error, 'invalid_request');
  }
});
