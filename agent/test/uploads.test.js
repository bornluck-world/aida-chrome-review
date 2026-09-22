import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { request } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { startTestAgent } from './helpers.js';
import {
  saveUpload, storedName, uploadStamp, uploadExtension, displayName, readIndex, UPLOAD_MAX_BYTES,
} from '../src/uploads.js';

async function withSession(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };
  const session = await (await agent.fetch('/sessions', {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}',
  })).json();
  const upload = (name, body, { sessionId = session.id, headers = {} } = {}) => agent.fetch(
    `/files/upload?${new URLSearchParams({ session: sessionId ?? '', name })}`,
    { method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream', ...headers }, body },
  );
  return { agent, upload, sessionId: session.id, home: agent.ctx.config.home };
}

const sha = (text) => createHash('sha256').update(text).digest('hex');
const STORED = /^\d{8}-\d{6}-[0-9a-f]{16}(-\d+)?(\.[a-z0-9]+)?$/;

test('an upload is stored as time-hash under the conversation, and answered with the name it was sent as', async (t) => {
  const { upload, sessionId, home } = await withSession(t);
  const res = await upload('remote notes.txt', 'hello');
  assert.equal(res.status, 200);
  const file = await res.json();

  assert.equal(dirname(file.path), join(home, 'uploads', sessionId));
  assert.match(file.stored, STORED);
  assert.equal(basename(file.path), file.stored);
  assert.ok(file.stored.endsWith(`-${sha('hello').slice(0, 16)}.txt`), 'the hash is of the bytes, the extension kept');
  assert.equal(file.name, 'remote notes.txt', 'the tag shows what it was called');
  assert.equal(file.bytes, 5);
  assert.equal(file.ext, 'txt');
  assert.equal(readFileSync(file.path, 'utf8'), 'hello');
  assert.equal(JSON.stringify(file).includes('hello'), false, 'metadata back, never the contents');
});

test('the index is { stored name: uploaded name } and nothing else', async (t) => {
  const { upload, home } = await withSession(t);
  const a = await (await upload('a.png', 'one')).json();
  const b = await (await upload('C:\\docs\\b.pdf', 'two')).json();

  const index = JSON.parse(readFileSync(join(home, 'uploads', 'index.json'), 'utf8'));
  assert.deepEqual(index, { [a.stored]: 'a.png', [b.stored]: 'b.pdf' });
});

test('uploads finishing together are all in the index, under names of their own', async (t) => {
  const { upload, home } = await withSession(t);
  // The same bytes eight times at once: same second, same hash, so every one
  // of them wants the same name.
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => upload(`f${i}.txt`, 'same').then((r) => r.json())));
  const index = readIndex(home);
  assert.equal(new Set(all.map((f) => f.stored)).size, 8, 'no two share a name');
  for (const file of all) assert.equal(index[file.stored], file.name);
});

test('a stored name is unique across conversations, since the index key has no session in it', async (t) => {
  const { agent, upload } = await withSession(t);
  const other = await (await agent.fetch('/sessions', {
    method: 'POST', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, body: '{}',
  })).json();
  const [a, b] = await Promise.all([upload('x.txt', 'dup'), upload('x.txt', 'dup', { sessionId: other.id })].map((p) => p.then((r) => r.json())));
  assert.notEqual(a.stored, b.stored);
});

test('the same bytes sent twice in one second are kept twice, not over each other', () => {
  const at = new Date(2026, 8, 22, 8, 45, 12);
  const hash = sha('x');
  const taken = new Set();
  const first = storedName({ at, sha256: hash, ext: '.png', taken: (n) => taken.has(n) });
  taken.add(first);
  const second = storedName({ at, sha256: hash, ext: '.png', taken: (n) => taken.has(n) });
  assert.equal(first, `20260922-084512-${hash.slice(0, 16)}.png`);
  assert.equal(second, `20260922-084512-${hash.slice(0, 16)}-2.png`);
});

test('the stamp is yyyyMMdd-HHmmss in local time', () => {
  assert.equal(uploadStamp(new Date(2026, 0, 5, 3, 4, 9)), '20260105-030409');
});

test('only an extension survives from the sent name, and only a plain one', () => {
  assert.equal(uploadExtension('Report.PDF'), '.pdf');
  assert.equal(uploadExtension('..\\..\\evil.exe'), '.exe');
  assert.equal(uploadExtension('noext'), '');
  assert.equal(uploadExtension('a.tar gz'), '');
  assert.equal(uploadExtension('a.$(rm)'), '');
  assert.equal(displayName('C:\\Users\\x\\a\u0007b.txt'), 'ab.txt');
  assert.equal(displayName(''), 'upload');
});

test('a sent name never reaches the disk, so it cannot leave the folder', async (t) => {
  const { upload, sessionId } = await withSession(t);
  for (const name of ['../../token', '..\\..\\token', 'C:\\Windows\\evil.exe', '/etc/passwd', 'CON']) {
    const file = await (await upload(name, 'x')).json();
    assert.equal(dirname(file.path).endsWith(join('uploads', sessionId)), true, `${name} stayed inside`);
    assert.match(file.stored, STORED);
  }
});

test('only a conversation the agent issued can be uploaded into', async (t) => {
  const { upload } = await withSession(t);
  for (const sessionId of ['../keys', 'c-nothere-0000', '']) {
    const res = await upload('a.txt', 'x', { sessionId });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'invalid_session_id');
  }
});

test('a declared size over 1 GB is refused before the body is read', async (t) => {
  assert.equal(UPLOAD_MAX_BYTES, 1024 * 1024 * 1024);
  const { agent, sessionId, home } = await withSession(t);
  // Raw http, because fetch will not send a length it can see is false. The
  // body claims a gigabyte and a byte and carries one: the answer has to come
  // from the header alone, or this would wait for bytes that never arrive.
  const { status, body } = await new Promise((resolve, reject) => {
    const req = request(`${agent.base}/files/upload?session=${sessionId}&name=big.bin`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${agent.token}`,
        'content-type': 'application/octet-stream',
        'content-length': String(UPLOAD_MAX_BYTES + 1),
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: text }));
    });
    req.on('error', reject);
    req.write('x');
  });
  assert.equal(status, 413);
  assert.equal(JSON.parse(body).error, 'too_large');
  assert.equal(existsSync(join(home, 'uploads')), false, 'refused before a folder or a byte was written');
});

test('a stream past the cap is refused and leaves nothing behind', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-upload-'));
  try {
    const stream = Readable.from([Buffer.alloc(600), Buffer.alloc(600)]);
    await assert.rejects(saveUpload({ home, sessionId: 'c-abc-1', name: 'a.bin', stream, max: 1000 }), { code: 'too_large' });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(readdirSync(join(home, 'uploads', 'c-abc-1')), [], 'no .part left');
    assert.deepEqual(readIndex(home), {});
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a JSON body is refused, since the parser has already eaten it', async (t) => {
  const { upload } = await withSession(t);
  const res = await upload('a.txt', '{"x":1}', { headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 415);
});

test('an upload needs the same credential as every other route', async (t) => {
  const { agent, sessionId } = await withSession(t);
  const res = await agent.fetch(`/files/upload?session=${sessionId}&name=a.txt`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'x',
  });
  assert.equal(res.status, 401);
});
