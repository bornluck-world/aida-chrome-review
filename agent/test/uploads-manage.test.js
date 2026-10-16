import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { startTestAgent } from './helpers.js';
import { readIndex, readHidden, saveUpload, hideUpload } from '../src/uploads.js';

/**
 * Manage → Files: `/uploads` lists `.aida/uploads/` from its index, a preview
 * is a picture, text or a PDF, a download goes by a one-use link, and delete
 * hides, keeping the file. A stored name is looked up, never joined.
 */

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const call = async (path, { method = 'GET', headers = auth } = {}) => {
    const res = await agent.fetch(path, { method, headers });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  };
  const put = (name, bytes) => saveUpload({ home, name, stream: Readable.from([Buffer.from(bytes)]) });
  return { agent, home, call, put };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test('the list: each file by the name it came with, its size and time, and the conversations it is attached in', async (t) => {
  const { agent, call, put } = await withAgent(t);
  const notes = await put('notes.txt', 'hello');
  const shot = await put('shot.png', PNG);
  const chat = agent.ctx.sessions.create({ title: 'Budget' });
  agent.ctx.sessions.update(chat.id, {
    messages: [{ id: 'm-1', role: 'user', content: `File on this machine: ${notes.path} (notes.txt) · 5 B · .txt — read it` }],
  });

  const { status, body } = await call('/uploads');
  assert.equal(status, 200);
  const byName = Object.fromEntries(body.files.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(byName).sort(), ['notes.txt', 'shot.png']);
  assert.equal(byName['notes.txt'].stored, notes.stored);
  assert.equal(byName['notes.txt'].path, notes.path);
  assert.equal(byName['notes.txt'].bytes, 5);
  assert.equal(byName['notes.txt'].ext, 'txt');
  assert.ok(Number.isFinite(byName['notes.txt'].at));
  assert.deepEqual(byName['notes.txt'].usedIn, [{ id: chat.id, title: 'Budget' }]);
  assert.deepEqual(byName['shot.png'].usedIn, [], 'in no conversation');
  assert.equal(body.totalBytes, 5 + PNG.length);
  assert.equal(shot.stored.endsWith('.png'), true);
});

test('a file gone from the disk is listed as missing, and Delete takes it off the list', async (t) => {
  const { agent, call, put } = await withAgent(t);
  const gone = await put('gone.txt', 'bye');
  unlinkSync(gone.path);
  const listed = (await call('/uploads')).body.files[0];
  assert.equal(listed.missing, true);
  assert.equal(listed.bytes, null);

  assert.equal((await call(`/uploads/${gone.stored}`, { method: 'DELETE', headers: { authorization: `Bearer ${agent.token}` } })).status, 200);
  assert.deepEqual((await call('/uploads')).body.files, []);
});

test('a preview is a picture, text or a PDF — an .html is sent as text, anything else is refused', async (t) => {
  const { agent, call, put } = await withAgent(t);
  const post = (stored) => call(`/uploads/${stored}/preview`, { method: 'POST', headers: { authorization: `Bearer ${agent.token}` } });

  const png = await put('shot.png', PNG);
  const pdf = await put('report.pdf', '%PDF-1.7\n1 0 obj\n');
  const html = await put('page.html', '<script>alert(1)</script>');
  const bin = await put('blob.bin', Buffer.from([0, 1, 2, 3]));
  const fake = await put('fake.pdf', 'not a pdf at all');

  assert.equal((await post(png.stored)).body.mediaType, 'image/png');
  const report = (await post(pdf.stored)).body;
  assert.equal(report.mediaType, 'application/pdf');
  assert.equal(Buffer.from(report.data, 'base64').toString('latin1').slice(0, 5), '%PDF-');
  assert.equal(report.name, 'report.pdf');
  assert.equal((await post(html.stored)).body.mediaType, 'text/plain; charset=utf-8', 'shown as its source, never run');
  assert.equal((await post(bin.stored)).status, 415);
  assert.equal((await post(fake.stored)).body.mediaType, 'text/plain; charset=utf-8', 'a .pdf whose bytes are not a PDF is text, not a PDF');
});

test('a download goes by a link that works once, as an attachment under the name it was uploaded as', async (t) => {
  const { agent, call, put } = await withAgent(t);
  const auth = { authorization: `Bearer ${agent.token}` };
  const file = await put('Résumé "final".html', '<b>hi</b>');

  const link = (await call(`/uploads/${file.stored}/link`, { method: 'POST', headers: auth })).body;
  assert.match(link.path, /^\/uploads\/download\/[0-9a-f]{48}$/);
  assert.ok(link.expires > Date.now());

  // No token: the ticket is the credential.
  const got = await call(link.path, { headers: {} });
  assert.equal(got.status, 200);
  assert.equal(got.body, '<b>hi</b>');
  assert.equal(got.headers.get('content-type'), 'application/octet-stream', 'never rendered from the agent\'s origin');
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(got.headers.get('content-disposition'),
    `attachment; filename="R_sum_ _final_.html"; filename*=UTF-8''${encodeURIComponent('Résumé "final".html')}`);

  const again = await call(link.path, { headers: {} });
  assert.equal(again.status, 404, 'spent on first use');
  assert.equal(again.body.error, 'link_expired');
  assert.equal((await call('/uploads/download/0123456789abcdef0123456789abcdef0123456789abcdef', { headers: {} })).status, 404);
});

test('a name the index does not hold reaches nothing: no paths, no .., not index.json', async (t) => {
  const { home, agent, call, put } = await withAgent(t);
  const auth = { authorization: `Bearer ${agent.token}` };
  await put('real.txt', 'x');
  writeFileSync(join(home, 'secret.txt'), 'do not serve');
  for (const name of ['index.json', '..%2Fsecret.txt', '%2E%2E', 'nope.txt', '.part-abc']) {
    assert.equal((await call(`/uploads/${name}/preview`, { method: 'POST', headers: auth })).status, 404, name);
    assert.equal((await call(`/uploads/${name}/link`, { method: 'POST', headers: auth })).status, 404, name);
    assert.ok([404].includes((await call(`/uploads/${name}`, { method: 'DELETE', headers: auth })).status), name);
  }
  assert.equal(existsSync(join(home, 'secret.txt')), true);
  assert.equal(existsSync(join(home, 'uploads', 'index.json')), true);
});

test('the list, preview, link and delete need the token; only the download link does not', async (t) => {
  const { call, put } = await withAgent(t);
  const file = await put('a.txt', 'a');
  assert.equal((await call('/uploads', { headers: {} })).status, 401);
  assert.equal((await call(`/uploads/${file.stored}/preview`, { method: 'POST', headers: {} })).status, 401);
  assert.equal((await call(`/uploads/${file.stored}/link`, { method: 'POST', headers: {} })).status, 401);
  assert.equal((await call(`/uploads/${file.stored}`, { method: 'DELETE', headers: {} })).status, 401);
});

test('delete hides, as a conversation\'s does: off the list, but the file and its line stay', async (t) => {
  const { home, agent, call, put } = await withAgent(t);
  const auth = { authorization: `Bearer ${agent.token}` };
  const old = await put('old.txt', 'old');
  const kept = await put('kept.txt', 'kept');
  const res = await call(`/uploads/${old.stored}`, { method: 'DELETE', headers: auth });
  assert.equal(res.status, 200);
  assert.deepEqual((await call('/uploads')).body.files.map((f) => f.name), ['kept.txt'], 'off the list');
  assert.equal(existsSync(old.path), true, 'the file stays, so a conversation naming it can still read it');
  assert.equal(readIndex(home)[old.stored], 'old.txt', 'and so does its line');
  assert.deepEqual([...readHidden(home)], [old.stored]);
  assert.equal(existsSync(kept.path), true);

  // Again is harmless: it is hidden once.
  assert.equal((await call(`/uploads/${old.stored}`, { method: 'DELETE', headers: auth })).status, 200);
  assert.deepEqual([...readHidden(home)], [old.stored]);

  const first = await put('first.txt', 'one');
  const [, second] = await Promise.all([hideUpload(first.stored, home), put('second.txt', 'two')]);
  assert.equal(readIndex(home)[second.stored], 'second.txt', 'an upload placed beside a hide keeps its line');
  assert.ok(readHidden(home).has(first.stored));
});

test('a link not used within its minute is refused, and is spent all the same', async (t) => {
  const { agent, call, put } = await withAgent(t);
  const file = await put('late.txt', 'late');
  const link = (await call(`/uploads/${file.stored}/link`, { method: 'POST', headers: { authorization: `Bearer ${agent.token}` } })).body;
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + 61_000);
  const late = await call(link.path, { headers: {} });
  assert.equal(late.status, 404);
  assert.equal(late.body.error, 'link_expired');
});
