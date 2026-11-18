import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { showFiles, showTool, kindOf, rememberShown, shownRecord, SHOW_TOOL } from '../src/chat/show.js';
import { houseTools, createHouseCalls, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { runRecord, startScribe } from '../src/chat/scribe.js';
import { createTurns } from '../src/chat/turns.js';
import { startTestAgent } from './helpers.js';

/**
 * `show_files` (D392): files shown in the chat from where they are. Nothing
 * is copied into the agent's folder, the model is told what was shown and
 * never what is in it, and a file that is no longer the one shown is an
 * unloaded card. Only paths a conversation recorded can be read back.
 */

const posix = process.platform !== 'win32';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
/** A real 8×4 JPEG. */
const GREEN_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAABAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgABAAIAwERAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAf/bAEMBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAf/dAAQAAf/aAAwDAQACEQMRAD8A8nr/AJ7z/lfP/9k=', 'base64');

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-show-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function files(t) {
  const root = temp(t);
  const home = join(root, 'home');
  const dir = join(root, 'work');
  mkdirSync(home, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'chart.png'), PNG);
  writeFileSync(join(dir, 'notes.md'), 'SECRET-CONTENT line one\nline two\n');
  writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 9]));
  return { root, home, dir };
}

/* ---------- kinds ---------- */

test('a file\'s kind comes from its name and its first bytes; text is always plain text', () => {
  assert.deepEqual(kindOf('/x/a.png', PNG), { kind: 'image', mediaType: 'image/png' });
  assert.deepEqual(kindOf('/x/a.png', Buffer.from('not a png')), { kind: 'file', mediaType: null }, 'a name the bytes deny');
  assert.deepEqual(kindOf('/x/a.png', GREEN_JPEG), { kind: 'image', mediaType: 'image/jpeg' }, 'a JPEG saved as .png is the JPEG it is (D435)');
  assert.deepEqual(kindOf('/x/a.md', Buffer.from('# hi')), { kind: 'text', mediaType: 'text/plain; charset=utf-8' });
  assert.deepEqual(kindOf('/x/page.html', Buffer.from('<script>alert(1)</script>')), { kind: 'text', mediaType: 'text/plain; charset=utf-8' }, 'shown as source, never run');
  assert.deepEqual(kindOf('/x/r.pdf', Buffer.from('%PDF-1.7')), { kind: 'pdf', mediaType: 'application/pdf' });
  assert.equal(kindOf('/x/r.pdf', Buffer.from('nope')).kind, 'file');
  assert.deepEqual(kindOf('/x/s.mp3', Buffer.from('ID3\x04')), { kind: 'audio', mediaType: 'audio/mpeg' });
  assert.deepEqual(kindOf('/x/v.mp4', Buffer.from('\x00\x00\x00\x18ftypmp42')), { kind: 'video', mediaType: 'video/mp4' });
  assert.deepEqual(kindOf('/x/v.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), { kind: 'video', mediaType: 'video/webm' });
  assert.equal(kindOf('/x/v.mp4', Buffer.from('plain')).kind, 'file');
  assert.equal(kindOf('/x/blob.bin', Buffer.from([0, 1, 2])).kind, 'file');
});

/* ---------- the call ---------- */

test('a JPEG saved as .png is shown as a picture, with its size, as what it is (D435)', async (t) => {
  const { home, dir } = files(t);
  writeFileSync(join(dir, 'screenshot.png'), GREEN_JPEG);
  const r = await showFiles({ input: { paths: [join(dir, 'screenshot.png')] }, home });
  assert.equal(r.payload.status, 'shown');
  const [file] = r.shown.files;
  assert.deepEqual([file.kind, file.mediaType, file.width, file.height], ['image', 'image/jpeg', 8, 4]);
});

test('shown: the model is told name, kind and size, never what is in them, and nothing is copied', async (t) => {
  const { home, dir } = files(t);
  const r = await showFiles({ input: { paths: [join(dir, 'chart.png'), join(dir, 'notes.md'), join(dir, 'blob.bin')], note: 'Here they are' }, home });
  assert.equal(r.payload.status, 'shown');
  assert.deepEqual(Object.keys(r.payload.files[0]).sort(), ['bytes', 'kind', 'name', 'path'], 'the model is told these, and only these');
  assert.deepEqual(r.payload.files.map((f) => [f.name, f.kind, f.bytes]), [['chart.png', 'image', 12], ['notes.md', 'text', 33], ['blob.bin', 'file', 6]]);
  assert.ok(!JSON.stringify(r.payload).includes('SECRET-CONTENT'), 'no contents to the model');
  assert.match(r.payload.detail, /You have not seen their contents/);
  assert.equal(r.shown.note, 'Here they are');
  assert.deepEqual(Object.keys(r.shown.files[0]).sort(), ['at', 'bytes', 'kind', 'mediaType', 'name', 'path', 'real']);
  assert.ok(!JSON.stringify(r.shown).includes('SECRET-CONTENT'), 'no contents on the record either');
  assert.deepEqual(readdirSync(home), [], 'nothing written into the agent\'s folder');
  assert.equal(r.note, 'Showed 3 files');
});

test('what cannot be shown is said, file by file; nothing at all is a refusal', { skip: !posix }, async (t) => {
  const { home, dir } = files(t);
  mkdirSync(join(home, 'keys'), { recursive: true });
  writeFileSync(join(home, 'keys', 'k'), 'secret');
  mkdirSync(join(home, 'uploads'), { recursive: true });
  writeFileSync(join(home, 'uploads', 'u.txt'), 'an upload');
  const r = await showFiles({
    input: { paths: ['relative.txt', join(dir, 'gone.txt'), dir, join(home, 'keys', 'k'), join(home, 'uploads', 'u.txt'), join(dir, 'notes.md'), join(dir, 'notes.md')] },
    home,
  });
  assert.deepEqual(r.payload.files.map((f) => f.name), ['u.txt', 'notes.md'], 'an upload can be shown; the same path once');
  assert.deepEqual(r.payload.skipped.map((s) => s.reason), [
    'not an absolute path',
    'not on this machine',
    'a folder; pack_files makes one into a download',
    'in the agent\'s own folder, which holds its keys, sign-ins and settings',
  ]);
  assert.match(r.note, /Showed 2 files · 4 not shown/);

  const none = await showFiles({ input: { paths: [join(dir, 'nope')] }, home });
  assert.equal(none.payload.status, 'refused');
  assert.equal(none.shown, undefined);
  for (const input of [{}, { paths: [] }, { paths: [''] }, { paths: 'x' }]) {
    assert.match((await showFiles({ input, home })).payload.detail, /`paths` is a list/);
  }
});

test('a link is shown as the file it leads to, and recorded by both paths', { skip: !posix }, async (t) => {
  const { home, dir, root } = files(t);
  symlinkSync(join(dir, 'chart.png'), join(root, 'alias.png'));
  const r = await showFiles({ input: { paths: [join(root, 'alias.png')] }, home });
  const [file] = r.shown.files;
  assert.equal(file.path, join(root, 'alias.png'));
  assert.ok(file.real.endsWith(join('work', 'chart.png')));
  assert.equal(file.kind, 'image');
});

/* ---------- in a chat ---------- */

test('offered beside pack_files, behind the same gate; a call ends with the record on its event', async (t) => {
  const { home, dir } = files(t);
  const on = { home, shellMode: 'auto', hostedShellMode: 'auto' };
  const provider = { name: 'p', type: 'claude', supportsTools: true };
  assert.ok(houseTools({ config: on }, { id: 's1' }, { provider }).some((x) => x.name === SHOW_TOOL));
  assert.ok(!houseTools({ config: {} }, { id: 's1' }, { provider }).some((x) => x.name === SHOW_TOOL), 'not with execution off');
  assert.ok(!houseTools({ config: on }, { id: 's1' }, { provider, delegated: true }).some((x) => x.name === SHOW_TOOL));
  assert.ok(HOUSE_TOOLS.has(SHOW_TOOL));
  assert.deepEqual(showTool().input_schema.required, ['paths']);
  assert.match(showTool().description, /never its contents/);

  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const ctx = { config: on, sessions: { get: () => ({ id: 's-live', messages: [] }) } };
  const house = createHouseCalls(ctx, { turn, sessionId: 's-live', provider });
  const said = JSON.parse((await house.run(SHOW_TOOL, { paths: [join(dir, 'notes.md')] })).content);
  assert.equal(said.status, 'shown');
  const finished = events.find((e) => e.type === 'tool_finished');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.shown.files[0].name, 'notes.md');
  assert.ok(!finished.output.includes('SECRET-CONTENT'), 'the card\'s output has no contents either');
  assert.equal(shownRecord(ctx, 's-live', join(dir, 'notes.md'))?.name, 'notes.md', 'readable before the transcript is saved');

  const record = runRecord({ jobId: 'h-1', command: 'show_files {}', state: 'finished', exitCode: 0, shown: { note: 'n', files: [{ ...finished.shown.files[0], extra: 'dropped' }] } }, '');
  assert.deepEqual(Object.keys(record.shown.files[0]).sort(), ['at', 'bytes', 'kind', 'mediaType', 'name', 'path', 'real']);
  // A picture's size and its seen mark are kept (D417, D418); anything else is not.
  const picture = runRecord({ jobId: 'h-2', command: 'show_files {}', state: 'finished', exitCode: 0, shown: { files: [{ path: '/p.png', kind: 'image', width: 4, height: 3, seen: true, data: 'BYTES' }] } }, '');
  assert.deepEqual(picture.shown.files[0], { path: '/p.png', kind: 'image', width: 4, height: 3, seen: true });
  const made = runRecord({ jobId: 'h-3', command: 'generate_image {}', state: 'finished', exitCode: 0, image: { stored: 'a.png', bytes: 9, width: 1536, height: 1024, data: 'BYTES' } }, '');
  assert.deepEqual(made.image, { stored: 'a.png', bytes: 9, width: 1536, height: 1024 });
  assert.equal(record.shown.note, 'n');

  ctx.config.shellMode = 'off';
  assert.match(JSON.parse((await house.run(SHOW_TOOL, { paths: [join(dir, 'notes.md')] })).content).detail, /switched off/);
});

/* ---------- reading them back ---------- */

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const call = async (path, { method = 'POST', body, headers = auth } = {}) => {
    const res = await agent.fetch(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  };
  return { agent, call, home: agent.ctx.config.home };
}

/** A conversation whose reply showed these files. */
async function chatShowing(agent, home, paths) {
  const r = await showFiles({ input: { paths }, home });
  const chat = agent.ctx.sessions.create({ title: 'Shown' });
  agent.ctx.sessions.update(chat.id, {
    messages: [
      { id: 'm-1', role: 'user', content: 'show me' },
      { id: 'm-2', role: 'assistant', content: 'There.', tools: [{ command: 'show_files {}', shown: r.shown }] },
    ],
  });
  return chat;
}

test('a shown file is read from where it is, by its kind; a path the conversation never showed is not', async (t) => {
  const { agent, call, home } = await withAgent(t);
  const { dir } = files(t);
  const chat = await chatShowing(agent, home, [join(dir, 'chart.png'), join(dir, 'notes.md'), join(dir, 'blob.bin')]);
  const preview = (path) => call(`/sessions/${chat.id}/shown/preview`, { body: { path } });

  const png = await preview(join(dir, 'chart.png'));
  assert.equal(png.status, 200);
  assert.equal(png.body.kind, 'image');
  assert.equal(Buffer.from(png.body.data, 'base64').equals(PNG), true);
  const md = await preview(join(dir, 'notes.md'));
  assert.equal(md.body.kind, 'text');
  assert.match(Buffer.from(md.body.data, 'base64').toString(), /^SECRET-CONTENT/);
  // As it is now: changed since, shown changed.
  writeFileSync(join(dir, 'notes.md'), 'changed');
  assert.equal(Buffer.from((await preview(join(dir, 'notes.md'))).body.data, 'base64').toString(), 'changed');
  assert.equal((await preview(join(dir, 'blob.bin'))).status, 415, 'no view: the card offers Download');

  const other = await preview(join(dir, 'other.txt'));
  assert.deepEqual([other.status, other.body.error], [404, 'unloaded']);
  writeFileSync(join(dir, 'never.txt'), 'never shown');
  assert.equal((await preview(join(dir, 'never.txt'))).status, 404, 'on the disk, but never shown here');
  const elsewhere = agent.ctx.sessions.create({ title: 'Other' });
  assert.equal((await call(`/sessions/${elsewhere.id}/shown/preview`, { body: { path: join(dir, 'chart.png') } })).status, 404, 'shown in another conversation only');
  assert.equal((await call('/sessions/bad id/shown/preview', { body: { path: join(dir, 'chart.png') } })).status, 400);
  assert.equal((await call(`/sessions/${chat.id}/shown/preview`, { body: { path: join(dir, 'chart.png') }, headers: { 'content-type': 'application/json' } })).status, 401);
});

test('moved, deleted or swapped for a link: unloaded, with why', { skip: !posix }, async (t) => {
  const { agent, call, home } = await withAgent(t);
  const { dir, root } = files(t);
  writeFileSync(join(dir, 'a.txt'), 'a');
  writeFileSync(join(dir, 'b.txt'), 'b');
  writeFileSync(join(root, 'secret.txt'), 'not shown');
  const chat = await chatShowing(agent, home, [join(dir, 'a.txt'), join(dir, 'b.txt')]);
  const preview = (path) => call(`/sessions/${chat.id}/shown/preview`, { body: { path } });

  renameSync(join(dir, 'a.txt'), join(dir, 'moved.txt'));
  const moved = await preview(join(dir, 'a.txt'));
  assert.deepEqual([moved.status, moved.body.error], [404, 'unloaded']);
  assert.match(moved.body.detail, /moved or deleted/);
  renameSync(join(dir, 'moved.txt'), join(dir, 'a.txt'));
  assert.equal((await preview(join(dir, 'a.txt'))).status, 200, 'put back, shown again');

  unlinkSync(join(dir, 'b.txt'));
  symlinkSync(join(root, 'secret.txt'), join(dir, 'b.txt'));
  const swapped = await preview(join(dir, 'b.txt'));
  assert.deepEqual([swapped.status, swapped.body.error], [404, 'unloaded']);
  assert.match(swapped.body.detail, /now leads elsewhere/);
});

test('past 32 MB a card is sent a one-use link, not the bytes; any file downloads by one, checked again at the fetch (D433)', async (t) => {
  const { agent, call, home } = await withAgent(t);
  const { dir } = files(t);
  writeFileSync(join(dir, 'big.log'), Buffer.alloc(33 * 1024 * 1024, 0x61));
  writeFileSync(join(dir, 'mid.log'), Buffer.alloc(11 * 1024 * 1024, 0x61));
  const chat = await chatShowing(agent, home, [join(dir, 'big.log'), join(dir, 'mid.log'), join(dir, 'notes.md')]);
  const big = await call(`/sessions/${chat.id}/shown/preview`, { body: { path: join(dir, 'big.log') } });
  assert.equal(big.status, 200);
  assert.equal(big.body.data, undefined);
  assert.deepEqual([big.body.kind, big.body.bytes], ['text', 33 * 1024 * 1024]);
  const fetched = await call(big.body.path, { method: 'GET', headers: {} });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.length, 33 * 1024 * 1024);
  // 11 MB, refused before D433: inline now.
  const mid = await call(`/sessions/${chat.id}/shown/preview`, { body: { path: join(dir, 'mid.log') } });
  assert.equal(Buffer.from(mid.body.data, 'base64').length, 11 * 1024 * 1024);

  const link = await call(`/sessions/${chat.id}/shown/link`, { body: { path: join(dir, 'notes.md') } });
  assert.equal(link.status, 200);
  const got = await call(link.body.path, { method: 'GET', headers: {} });
  assert.equal(got.status, 200);
  assert.match(got.body, /^SECRET-CONTENT/);
  assert.match(got.headers.get('content-disposition'), /filename="notes\.md"/);
  assert.equal((await call(link.body.path, { method: 'GET', headers: {} })).status, 404, 'spent');

  // The file itself swapped for a link to something never shown, after the
  // link was made: the fetch resolves the path again, and refuses.
  if (posix) {
    writeFileSync(join(dir, 'other-secret.txt'), 'never shown');
    const swap = await call(`/sessions/${chat.id}/shown/link`, { body: { path: join(dir, 'notes.md') } });
    renameSync(join(dir, 'notes.md'), join(dir, 'notes.keep'));
    symlinkSync(join(dir, 'other-secret.txt'), join(dir, 'notes.md'));
    const swapped = await call(swap.body.path, { method: 'GET', headers: {} });
    assert.deepEqual([swapped.status, swapped.body.error], [404, 'unloaded']);
    unlinkSync(join(dir, 'notes.md'));
    renameSync(join(dir, 'notes.keep'), join(dir, 'notes.md'));
  }
  const again = await call(`/sessions/${chat.id}/shown/link`, { body: { path: join(dir, 'notes.md') } });
  unlinkSync(join(dir, 'notes.md'));
  const late = await call(again.body.path, { method: 'GET', headers: {} });
  assert.deepEqual([late.status, late.body.error], [404, 'unloaded'], 'gone between the link and the fetch');
  assert.equal((await call(`/sessions/${chat.id}/shown/link`, { body: { path: join(dir, 'nope') } })).status, 404);
  assert.ok(!existsSync(join(home, 'uploads')) || !readdirSync(join(home, 'uploads')).length, 'nothing copied');
});

test('a record naming the agent\'s own folder is never read back', async (t) => {
  const { agent, call, home } = await withAgent(t);
  writeFileSync(join(home, 'token-copy'), 'secret');
  const chat = agent.ctx.sessions.create({ title: 'x' });
  // Recorded with its true real path, so only the folder rule can refuse it.
  const real = realpathSync(join(home, 'token-copy'));
  rememberShown(chat.id, [{ path: join(home, 'token-copy'), real, name: 'token-copy', kind: 'text' }]);
  const got = await call(`/sessions/${chat.id}/shown/preview`, { body: { path: join(home, 'token-copy') } });
  assert.equal(got.status, 404);
  assert.equal(got.body.error, 'unloaded');
});

test('the saved transcript keeps what a turn showed and packed, from the turn\'s own record', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  const shown = { note: 'n', files: [{ path: '/w/a.png', real: '/w/a.png', name: 'a.png', kind: 'image', mediaType: 'image/png', bytes: 3, at: 1 }] };
  const pack = { stored: 's.zip', path: '/h/downloads/s.zip', name: 'x.zip', kind: 'zip', files: 2, bytes: 9, skipped: 0 };
  say({ type: 'tool_started', jobId: 'h-1', command: 'show_files {}' });
  say({ type: 'tool_finished', jobId: 'h-1', exitCode: 0, note: 'Showed a.png', output: '{}', shown });
  say({ type: 'tool_started', jobId: 'h-2', command: 'pack_files {}' });
  say({ type: 'tool_finished', jobId: 'h-2', exitCode: 0, note: 'Packed', output: '{}', pack });
  say({ type: 'text', text: 'ok' });
  await scribe.close();
  const [showed, packed] = written.at(-1).tools;
  assert.deepEqual(showed.shown, shown);
  assert.deepEqual(packed.pack, pack);
  assert.deepEqual(turns.snapshot?.(turn)?.runs?.[0]?.shown ?? turn.runs.get('h-1').shown, shown, 'on the turn, for a panel joining it');
});

test('a saved run\'s shown record is checked; the chat\'s Settings say whether show_files is offered', async (t) => {
  const { agent, call } = await withAgent(t);
  const chat = agent.ctx.sessions.create({ title: 'x' });
  const patch = async (tools) => (await call(`/sessions/${chat.id}`, { method: 'PATCH', body: { messages: [{ id: 'm', role: 'assistant', content: 'x', tools }] } })).status;
  assert.equal(await patch([{ command: 'x', shown: { note: 'n', files: [{ path: '/a', real: '/a', name: 'a', kind: 'text', mediaType: 'text/plain', bytes: 1, at: 2 }] } }]), 200);
  assert.equal(await patch([{ command: 'x', shown: { files: 'no' } }]), 400);
  assert.equal(await patch([{ command: 'x', shown: { files: [{ name: 'no path' }] } }]), 400);
  assert.equal(await patch([{ command: 'x', shown: { files: [{ path: '/a', bytes: -1 }] } }]), 400);
  assert.equal(await patch([{ command: 'x', shown: { files: [{ path: '/a', kind: 3 }] } }]), 400);
  assert.equal(await patch([{ command: 'x', shown: { note: 4, files: [] } }]), 400);
  const media = await call(`/sessions/${chat.id}/media`, { method: 'GET' });
  assert.deepEqual(media.body.show, { offered: false, reason: 'no_tools' });
});
