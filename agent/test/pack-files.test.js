import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { packFiles, packTool, packOffered, PACK_TOOL, zipName, fileName, packGuard } from '../src/chat/pack.js';
import { writeZip, dosTime, methodFor, ZIP64_ENTRY_AT } from '../src/chat/zip.js';
import { readDownloads, downloadPath, removeDownload, DOWNLOADS_DIR } from '../src/downloads.js';
import { houseTools, createHouseCalls, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { runRecord } from '../src/chat/scribe.js';
import { startTestAgent } from './helpers.js';

/**
 * `pack_files` (D390): one file is offered as it is, anything more becomes one
 * zip that keeps its folders, saved to `.aida/downloads/` for the chat's card
 * and Manage → Files → Downloads. Links inside folders are not followed, the
 * agent's own folder is never packed, and Stop leaves nothing behind.
 */

const posix = process.platform !== 'win32';
const python = spawnSync('python3', ['-c', 'import zipfile'], { encoding: 'utf8' }).status === 0;

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-pack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A tree to pack, and a home for the agent beside it. */
function tree(t) {
  const root = temp(t);
  const src = join(root, 'project');
  const home = join(root, 'home');
  mkdirSync(join(src, 'sub', 'empty'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(src, 'a.txt'), 'hello');
  writeFileSync(join(src, 'sub', 'b.md'), '# b\n'.repeat(1000));
  writeFileSync(join(src, 'sub', 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  writeFileSync(join(src, 'sub', 'ünï.txt'), 'ü');
  return { root, src, home };
}

/** What Python's zipfile reads in a zip: names, sizes, modes, and whether every CRC holds. */
function pyRead(path) {
  const script = [
    'import zipfile, sys, json',
    'z = zipfile.ZipFile(sys.argv[1])',
    'bad = z.testzip()',
    'print(json.dumps({"bad": bad, "entries": [[i.filename, i.file_size, i.external_attr >> 16, i.compress_type] for i in z.infolist()],',
    ' "texts": {i.filename: z.read(i.filename).decode("utf-8", "replace") for i in z.infolist() if not i.is_dir()}}))',
  ].join('\n');
  const out = spawnSync('python3', ['-I', '-c', script, path], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

/* ---------- the zip writer ---------- */

test('a zip another reader opens: folders, UTF-8 names, modes, stored and deflated entries, every CRC right', { skip: !python }, async (t) => {
  const { src, root } = tree(t);
  const out = join(root, 'out.zip');
  const entries = [
    { kind: 'dir', name: 'project', mtime: Date.now(), mode: 0o40755 },
    { kind: 'file', name: 'project/a.txt', path: join(src, 'a.txt'), size: 5, mtime: Date.now(), mode: 0o100600 },
    { kind: 'file', name: 'project/sub/b.md', path: join(src, 'sub', 'b.md'), size: 4000, mtime: Date.now(), mode: 0o100644 },
    { kind: 'file', name: 'project/sub/p.png', path: join(src, 'sub', 'p.png'), size: 7, mtime: Date.now(), mode: 0o100644 },
    { kind: 'file', name: 'project/sub/ünï.txt', path: join(src, 'sub', 'ünï.txt'), size: 2, mtime: Date.now(), mode: 0o100644 },
    { kind: 'dir', name: 'project/sub/empty/', mtime: Date.now() },
  ];
  const ticks = [];
  let files = 0;
  const written = await writeZip({ path: out, entries, onBytes: (n) => ticks.push(n), onEntry: () => { files += 1; } });
  assert.equal(written.entries, 6);
  assert.equal(files, 4, 'told once per file, not per folder');
  assert.equal(ticks.reduce((a, b) => a + b, 0), 5 + 4000 + 7 + 2, 'every byte read is counted');
  const read = pyRead(out);
  assert.equal(read.bad, null, 'every CRC holds');
  assert.deepEqual(read.entries.map(([n]) => n), ['project/', 'project/a.txt', 'project/sub/b.md', 'project/sub/p.png', 'project/sub/ünï.txt', 'project/sub/empty/']);
  const by = Object.fromEntries(read.entries.map(([n, size, mode, method]) => [n, { size, mode, method }]));
  assert.equal(by['project/a.txt'].mode, 0o100600, 'its mode kept');
  assert.equal(by['project/sub/b.md'].method, 8, 'text deflated');
  assert.equal(by['project/sub/p.png'].method, 0, 'a picture stored as it is');
  assert.equal(read.texts['project/sub/b.md'], '# b\n'.repeat(1000));
  assert.equal(read.texts['project/sub/ünï.txt'], 'ü');
});

test('ZIP64: every record, as a zip past 4 GB or 65,535 entries would have them, still reads', { skip: !python }, async (t) => {
  const { src, root } = tree(t);
  const out = join(root, 'z64.zip');
  await writeZip({
    path: out,
    forceZip64: true,
    entries: [
      { kind: 'dir', name: 'd', mtime: Date.now() },
      { kind: 'file', name: 'd/a.txt', path: join(src, 'a.txt'), size: 5, mtime: Date.now() },
      { kind: 'file', name: 'd/b.md', path: join(src, 'sub', 'b.md'), size: 4000, mtime: Date.now() },
    ],
  });
  const bytes = readFileSync(out);
  // Every central entry says its sizes and offset are in its ZIP64 field.
  const central = [];
  for (let at = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); at >= 0; at = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 4)) central.push(at);
  assert.equal(central.length, 3);
  for (const at of central) {
    assert.deepEqual([bytes.readUInt32LE(at + 20), bytes.readUInt32LE(at + 24), bytes.readUInt32LE(at + 42)], [0xffffffff, 0xffffffff, 0xffffffff]);
    assert.equal(bytes.readUInt16LE(at + 30), 28, 'a 24-byte ZIP64 field');
  }
  assert.ok(bytes.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), 'the ZIP64 end record');
  assert.ok(bytes.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])), 'and its locator');
  const read = pyRead(out);
  assert.equal(read.bad, null);
  assert.deepEqual(read.texts, { 'd/a.txt': 'hello', 'd/b.md': '# b\n'.repeat(1000) });
  if (spawnSync('unzip', ['-v'], { encoding: 'utf8' }).status === 0) {
    assert.equal(spawnSync('unzip', ['-tq', out], { encoding: 'utf8' }).status, 0, 'unzip agrees');
  }
});

test('an entry reserves ZIP64 below 4 GB; times before 1980 are 1980; what is compressed is stored', () => {
  assert.ok(ZIP64_ENTRY_AT < 0xffffffff && ZIP64_ENTRY_AT > 0xe0000000);
  assert.deepEqual(dosTime(new Date(1970, 0, 1).getTime()), { time: 0, date: 33 });
  const { time, date } = dosTime(new Date(2026, 10, 12, 21, 30, 15).getTime());
  assert.equal(date, ((2026 - 1980) << 9) | (11 << 5) | 12);
  assert.equal(time, (21 << 11) | (30 << 5) | 7);
  for (const name of ['a.zip', 'b.JPG', 'c.mp4', 'd.docx', 'e.gz']) assert.equal(methodFor(name), 0, name);
  for (const name of ['a.txt', 'b.json', 'c', 'd.pdf']) assert.equal(methodFor(name), 8, name);
});

test('a file gone between the walk and its turn is left out and said, not fatal', { skip: !python }, async (t) => {
  const { src, root } = tree(t);
  const out = join(root, 'gone.zip');
  const written = await writeZip({
    path: out,
    entries: [
      { kind: 'file', name: 'a.txt', path: join(src, 'a.txt'), size: 5 },
      { kind: 'file', name: 'gone.txt', path: join(src, 'gone.txt'), size: 9 },
    ],
  });
  assert.deepEqual(written.missing.map((m) => [m.path, /could not be read: ENOENT/.test(m.reason)]), [[join(src, 'gone.txt'), true]]);
  assert.deepEqual(pyRead(out).entries.map(([n]) => n), ['a.txt']);
});

/* ---------- packing ---------- */

test('one file is copied as it is, under its own name or the one asked for, keeping its extension', async (t) => {
  const { src, home } = tree(t);
  const r = await packFiles({ input: { paths: [join(src, 'sub', 'b.md')] }, home, sessionId: 's-1' });
  assert.equal(r.payload.status, 'created');
  assert.equal(r.payload.kind, 'file');
  assert.equal(r.payload.name, 'b.md');
  assert.equal(r.payload.files, 1);
  assert.equal(readFileSync(r.payload.path, 'utf8'), '# b\n'.repeat(1000), 'the same bytes, not zipped');
  assert.ok(r.payload.path.startsWith(join(home, DOWNLOADS_DIR)));
  assert.match(r.pack.stored, /^\d{8}-\d{6}-[0-9a-f]{16}\.md$/);
  assert.deepEqual(r.pack, { stored: r.pack.stored, path: r.payload.path, name: 'b.md', kind: 'file', files: 1, bytes: 4000, skipped: 0 });
  assert.equal(r.note, 'Ready to download: b.md');
  const line = readDownloads(home)[r.pack.stored];
  assert.equal(line.sessionId, 's-1');
  assert.deepEqual(line.sources, [join(src, 'sub', 'b.md')]);
  assert.equal(line.kind, 'file');

  assert.equal(fileName('notes', '/x/b.md'), 'notes.md', 'an asked name with no extension keeps the file\'s');
  assert.equal(fileName('notes.txt', '/x/b.md'), 'notes.txt');
  assert.equal(fileName('', '/x/b.md'), 'b.md');
  const named = await packFiles({ input: { paths: [join(src, 'a.txt')], name: 'greeting' }, home });
  assert.equal(named.payload.name, 'greeting.txt');
});

test('a folder becomes one zip named after it, with its folders kept and links listed as left out', { skip: !posix }, async (t) => {
  const { src, home, root } = tree(t);
  writeFileSync(join(root, 'outside.txt'), 'not in the tree');
  symlinkSync(join(root, 'outside.txt'), join(src, 'sub', 'link.txt'));
  const r = await packFiles({ input: { paths: [src] }, home });
  assert.equal(r.payload.status, 'created');
  assert.equal(r.payload.kind, 'zip');
  assert.equal(r.payload.name, 'project.zip');
  assert.equal(r.payload.files, 4);
  assert.deepEqual(r.payload.skipped, [{ path: join(src, 'sub', 'link.txt'), reason: 'a link, not followed' }]);
  assert.equal(r.pack.skipped, 1);
  assert.match(r.note, /^Packed 4 files into project\.zip · 1 left out$/);
  if (python) {
    const read = pyRead(r.payload.path);
    assert.equal(read.bad, null);
    assert.deepEqual(read.entries.map(([n]) => n).sort(), [
      'project/', 'project/a.txt', 'project/sub/', 'project/sub/b.md', 'project/sub/empty/', 'project/sub/p.png', 'project/sub/ünï.txt',
    ]);
  }
});

test('several paths are one files.zip, or the name asked for; two of one name are told apart', async (t) => {
  const { src, home, root } = tree(t);
  mkdirSync(join(root, 'other'));
  writeFileSync(join(root, 'other', 'a.txt'), 'second');
  const r = await packFiles({ input: { paths: [join(src, 'a.txt'), join(root, 'other', 'a.txt')] }, home });
  assert.equal(r.payload.name, 'files.zip');
  assert.equal(r.payload.files, 2);
  if (python) assert.deepEqual(pyRead(r.payload.path).texts, { 'a.txt': 'hello', 'a (2).txt': 'second' });

  const asked = await packFiles({ input: { paths: [join(src, 'a.txt'), join(src, 'sub')], name: 'report' }, home });
  assert.equal(asked.payload.name, 'report.zip');
  assert.equal(zipName('Report.ZIP', ['x']), 'Report.ZIP');
  assert.equal(zipName(undefined, ['x']), 'x.zip');
  assert.equal(zipName('  ', ['x', 'y']), 'files.zip');
});

test('the agent\'s own folder is never packed, except uploads, downloads and run logs; a folder holding it is packed without it', async (t) => {
  const { src, root } = tree(t);
  const home = join(src, '.aida');
  for (const d of ['keys', 'uploads', 'run-logs']) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, 'token'), 'secret-token');
  writeFileSync(join(home, 'keys', 'openai'), 'secret-key');
  writeFileSync(join(home, 'uploads', 'u.txt'), 'an upload');

  const refused = await packFiles({ input: { paths: [join(home, 'keys', 'openai')] }, home });
  assert.equal(refused.payload.status, 'refused');
  assert.match(refused.payload.detail, /agent's own folder/);
  assert.equal((await packFiles({ input: { paths: [home] }, home })).payload.status, 'refused');

  const upload = await packFiles({ input: { paths: [join(home, 'uploads', 'u.txt')] }, home });
  assert.equal(upload.payload.status, 'created', 'an upload is the person\'s file');

  const project = await packFiles({ input: { paths: [src] }, home });
  assert.equal(project.payload.status, 'created');
  assert.ok(project.payload.skipped.some((s) => s.path === home && /agent's own folder/.test(s.reason)));
  const bytes = readFileSync(project.payload.path);
  assert.ok(!bytes.includes(Buffer.from('secret-key')) && !bytes.includes(Buffer.from('secret-token')), 'nothing of it is in the zip');

  // Over real paths: the walk resolves before it asks.
  const blocked = await packGuard(home);
  const real = realpathSync(home);
  assert.equal(blocked(join(real, 'endpoints.json')), true);
  assert.equal(blocked(real), true);
  assert.equal(blocked(join(real, 'downloads', 'x.zip')), false);
  assert.equal(blocked(join(real, 'run-logs', 'j.log')), false);
  assert.equal(blocked(join(real, 'uploads')), false);
  assert.equal(blocked(`${real}-sibling`), false, 'a name that only starts the same is not inside');
  assert.equal(blocked(join(realpathSync(root), 'elsewhere')), false);
});

test('refused with a reason: no paths, a relative path, a path not here, only links', { skip: !posix }, async (t) => {
  const { src, home, root } = tree(t);
  for (const input of [{}, { paths: [] }, { paths: [''] }, { paths: 'x' }]) {
    assert.match((await packFiles({ input, home })).payload.detail, /`paths` is a list/);
  }
  assert.match((await packFiles({ input: { paths: ['project/a.txt'] }, home })).payload.detail, /not an absolute path/);
  assert.match((await packFiles({ input: { paths: [join(src, 'nope')] }, home })).payload.detail, /not on this machine/);
  mkdirSync(join(root, 'links'));
  writeFileSync(join(root, 'target.txt'), 't');
  symlinkSync(join(root, 'target.txt'), join(root, 'links', 'l'));
  const onlyLinks = await packFiles({ input: { paths: [join(root, 'links')] }, home });
  assert.equal(onlyLinks.payload.status, 'created', 'an empty folder is still a folder');
  assert.equal(onlyLinks.payload.files, 0);
  assert.deepEqual(readdirSync(join(home, DOWNLOADS_DIR)).filter((n) => n.startsWith('.part-')), [], 'nothing half-written');
});

test('Stop ends it, says so, and leaves nothing behind', async (t) => {
  const { src, home } = tree(t);
  const stop = new AbortController();
  stop.abort();
  const r = await packFiles({ input: { paths: [src] }, home, signal: stop.signal });
  assert.equal(r.payload.status, 'stopped');
  assert.equal(r.pack, undefined);
  assert.deepEqual(readdirSync(join(home, DOWNLOADS_DIR)), [], 'no part, no index line');
  const single = await packFiles({ input: { paths: [join(src, 'a.txt')] }, home, signal: stop.signal });
  assert.equal(single.payload.status, 'stopped');
  assert.deepEqual(readdirSync(join(home, DOWNLOADS_DIR)), []);
});

test('progress is told as it packs: bytes, and files of the total', async (t) => {
  const { src, home } = tree(t);
  writeFileSync(join(src, 'big.bin'), Buffer.alloc(3 << 20, 7));
  const seen = [];
  const r = await packFiles({ input: { paths: [src] }, home, onProgress: (p) => seen.push(p) });
  assert.equal(r.payload.status, 'created');
  assert.ok(seen.length >= 1, 'told at least once');
  assert.equal(seen[0].totalFiles, 5);
  assert.equal(seen[0].totalBytes, 5 + 4000 + 7 + 2 + (3 << 20));
  assert.ok(seen.every((p) => Number.isFinite(p.bytes) && Number.isFinite(p.files)));
});

/* ---------- the store ---------- */

test('the store: a name is looked up, never joined, and delete removes the file and its line', async (t) => {
  const { src, home } = tree(t);
  const r = await packFiles({ input: { paths: [join(src, 'a.txt')] }, home });
  assert.equal(downloadPath(r.pack.stored, home), r.payload.path);
  for (const bad of ['../x', '.hidden', 'a/b', 'nope.txt', null, 7]) assert.equal(downloadPath(bad, home), null, String(bad));
  assert.equal(await removeDownload(r.pack.stored, home), true);
  assert.equal(existsSync(r.payload.path), false, 'the file is gone');
  assert.deepEqual(readDownloads(home), {});
  assert.equal(await removeDownload(r.pack.stored, home), false);
});

/* ---------- the tool in a chat ---------- */

test('offered wherever the chat could run commands, never to one running as an agent, and dispatched as a house tool', () => {
  const session = { id: 's1' };
  const on = { shellMode: 'auto', hostedShellMode: 'approve' };
  const names = (provider, opts = {}, config = on) => houseTools({ config }, session, { provider, ...opts }).map((x) => x.name);
  const hosted = { name: 'p', type: 'claude', supportsTools: true };
  const local = { name: 'l', type: 'local', supportsTools: true };
  assert.ok(names(hosted).includes(PACK_TOOL));
  assert.ok(names(local).includes(PACK_TOOL));
  assert.ok(!names({ ...local, supportsTools: false }).includes(PACK_TOOL));
  assert.ok(!names(hosted, { delegated: true }).includes(PACK_TOOL));
  // Execution off, the default: nothing reads the disk.
  assert.ok(!names(hosted, {}, {}).includes(PACK_TOOL));
  assert.ok(!names(local, {}, { shellMode: 'off' }).includes(PACK_TOOL));
  // A hosted model by its own mode, clamped to the local one.
  assert.ok(!names(hosted, {}, { shellMode: 'auto', hostedShellMode: 'off' }).includes(PACK_TOOL));
  assert.ok(names(local, {}, { shellMode: 'auto', hostedShellMode: 'off' }).includes(PACK_TOOL));
  assert.deepEqual(packOffered({ config: {} }, hosted), { offered: false, reason: 'off' });
  assert.deepEqual(packOffered({ config: on }, { ...hosted, supportsTools: false }), { offered: false, reason: 'no_tools' });
  assert.deepEqual(packOffered({ config: on }, null), { offered: false, reason: 'no_tools' });
  assert.ok(HOUSE_TOOLS.has(PACK_TOOL));
  const tool = packTool();
  assert.deepEqual(tool.input_schema.required, ['paths']);
  assert.match(tool.description, /Manage → Files → Downloads/);
});

test('a call packs, says how far it has got, ends with the pack on its event, and the transcript keeps it', async (t) => {
  const { src, home } = tree(t);
  writeFileSync(join(src, 'big.bin'), Buffer.alloc(2 << 20, 1));
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const ctx = { config: { home, shellMode: 'auto', hostedShellMode: 'auto' }, sessions: { get: () => ({ id: 's1' }) } };
  const house = createHouseCalls(ctx, { turn, sessionId: 's1', provider: { name: 'p', supportsTools: true } });
  const said = JSON.parse((await house.run(PACK_TOOL, { paths: [src] })).content);
  assert.equal(said.status, 'created');
  const started = events.find((e) => e.type === 'tool_started');
  const finished = events.find((e) => e.type === 'tool_finished');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.pack.name, 'project.zip');
  assert.equal(finished.jobId, started.jobId);
  assert.ok(events.some((e) => e.type === 'pack_progress' && e.jobId === started.jobId), 'progress on the same card');
  assert.equal(readDownloads(home)[finished.pack.stored].sessionId, 's1');

  const record = runRecord({ jobId: started.jobId, command: started.command, state: 'finished', exitCode: 0, pack: { ...finished.pack, extra: 'dropped' } }, '');
  assert.deepEqual(record.pack, {
    stored: finished.pack.stored, path: finished.pack.path, name: 'project.zip', kind: 'zip', files: 5, bytes: finished.pack.bytes, skipped: 0,
  });

  // Execution switched off after the turn began: said, and nothing read.
  ctx.config.shellMode = 'off';
  const before = Object.keys(readDownloads(home)).length;
  const refused = JSON.parse((await house.run(PACK_TOOL, { paths: [src] })).content);
  assert.deepEqual(refused, { status: 'refused', detail: 'Running commands is switched off in the Tools tab, so files are not read or packed.' });
  assert.equal(Object.keys(readDownloads(home)).length, before);
});

/* ---------- routes ---------- */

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
  return { agent, home, call };
}

test('/downloads lists each pack with its conversation; a link downloads it once; Delete removes it', async (t) => {
  const { agent, home, call } = await withAgent(t);
  const dir = temp(t);
  writeFileSync(join(dir, 'a.txt'), 'hello');
  const chat = agent.ctx.sessions.create({ title: 'Budget' });
  const one = await packFiles({ input: { paths: [join(dir, 'a.txt')] }, home, sessionId: chat.id });
  const two = await packFiles({ input: { paths: [dir] }, home, sessionId: 'gone-conversation' });

  const list = await call('/downloads');
  assert.equal(list.status, 200);
  const by = Object.fromEntries(list.body.files.map((f) => [f.stored, f]));
  assert.deepEqual(by[one.pack.stored].conversation, { id: chat.id, title: 'Budget' });
  assert.equal(by[one.pack.stored].kind, 'file');
  assert.equal(by[one.pack.stored].bytes, 5);
  assert.deepEqual(by[one.pack.stored].sources, [join(dir, 'a.txt')]);
  assert.equal(by[two.pack.stored].conversation, null, 'its conversation is gone');
  assert.equal(by[two.pack.stored].kind, 'zip');
  assert.equal(list.body.totalBytes, 5 + two.pack.bytes);

  const link = await call(`/downloads/${one.pack.stored}/link`, { method: 'POST' });
  assert.equal(link.status, 200);
  assert.match(link.body.path, /^\/uploads\/download\/[0-9a-f]{48}$/);
  const got = await call(link.body.path, { headers: {} });
  assert.equal(got.status, 200);
  assert.equal(got.body, 'hello');
  assert.match(got.headers.get('content-disposition'), /filename="a\.txt"/);
  assert.equal(got.headers.get('content-type'), 'application/octet-stream');
  assert.equal((await call(link.body.path, { headers: {} })).status, 404, 'spent on first use');

  assert.equal((await call('/downloads/nope.zip/link', { method: 'POST' })).status, 404);
  assert.equal((await call('/downloads/..%2Fx/link', { method: 'POST' })).status, 404);
  assert.equal((await call(`/downloads/${one.pack.stored}`, { method: 'DELETE' })).status, 200);
  assert.equal(existsSync(one.payload.path), false);
  assert.equal((await call(`/downloads/${one.pack.stored}`, { method: 'DELETE' })).status, 404);
  assert.deepEqual((await call('/downloads')).body.files.map((f) => f.stored), [two.pack.stored]);
  assert.equal((await call('/downloads', { headers: {} })).status, 401, 'the list needs the token');
});

test('a link fetches from the folder it was made for, even where an upload and a pack share a stored name', async (t) => {
  const { home, call } = await withAgent(t);
  const dir = temp(t);
  writeFileSync(join(dir, 'a.txt'), 'pack bytes');
  const made = await packFiles({ input: { paths: [join(dir, 'a.txt')] }, home });
  // An upload under the very same stored name.
  mkdirSync(join(home, 'uploads'), { recursive: true });
  writeFileSync(join(home, 'uploads', made.pack.stored), 'upload bytes');
  writeFileSync(join(home, 'uploads', 'index.json'), JSON.stringify({ [made.pack.stored]: 'u.txt' }));

  const forPack = await call(`/downloads/${made.pack.stored}/link`, { method: 'POST' });
  assert.equal((await call(forPack.body.path, { headers: {} })).body, 'pack bytes');
  const forUpload = await call(`/uploads/${made.pack.stored}/link`, { method: 'POST' });
  const got = await call(forUpload.body.path, { headers: {} });
  assert.equal(got.body, 'upload bytes');
  assert.match(got.headers.get('content-disposition'), /filename="u\.txt"/);
});

test('the chat\'s Settings say whether pack_files is offered', async (t) => {
  const { agent, call } = await withAgent(t);
  const chat = agent.ctx.sessions.create({ title: 'x' });
  const media = await call(`/sessions/${chat.id}/media`);
  assert.equal(media.status, 200);
  assert.deepEqual(media.body.pack, { offered: false, reason: 'no_tools' }, 'no model, so no tools');
});
