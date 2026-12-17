import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { previewType, PREVIEW_INLINE_BYTES } from '../src/routes/files.js';
import { blobFromBase64 } from '../../extension/lib/agent-client.js';
import { blobEncoding, utf8Text } from '../../extension/lib/text-encoding.js';

/**
 * One flow for an attached picture or file in both panels (D328): a pasted
 * picture uploaded from either, the original kept as a blob, a preview button
 * for pictures and text, and the agent's narrow preview route for a file that
 * never passed through the browser.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const handlersJs = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
const fn = (name) => {
  const at = panelJs.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(at !== -1, name);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const constant = (name) => {
  const at = panelJs.indexOf(`const ${name} =`);
  return panelJs.slice(at, panelJs.indexOf(';\n', at) + 2);
};

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

async function api(agent, path, body) {
  const res = await agent.fetch(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/* ---------- the agent's preview route ---------- */

test('preview shows an attached picture or text, and nothing it has not seen attached', async (t) => {
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-preview-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });
  const png = join(dir, 'shot.png');
  const page = join(dir, 'page.html');
  writeFileSync(png, PNG);
  writeFileSync(page, '<script>alert(1)</script>');

  const before = await api(agent, '/files/preview', { path: png });
  assert.deepEqual([before.status, before.body.error], [403, 'not_attached'], 'only what was attached');

  assert.equal((await api(agent, '/files/stat', { path: png })).status, 200);
  const shown = await api(agent, '/files/preview', { path: png });
  assert.equal(shown.status, 200);
  assert.deepEqual([shown.body.name, shown.body.mediaType, shown.body.bytes], ['shot.png', 'image/png', PNG.length]);
  assert.deepEqual(Buffer.from(shown.body.data, 'base64'), PNG);

  await api(agent, '/files/stat', { path: page });
  const html = await api(agent, '/files/preview', { path: page });
  assert.equal(html.body.mediaType, 'text/plain; charset=utf-8', 'html is shown as its source, never as a page');
});

test('preview refuses what is not a picture or text, or a picture whose bytes disagree; past 32 MB it gives a one-use link (D433)', async (t) => {
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-preview-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });
  const files = {
    'archive.zip': Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]),
    'fake.png': Buffer.from('not a png at all'),
    'big.log': Buffer.alloc(PREVIEW_INLINE_BYTES + 1, 0x61),
    'edge.log': Buffer.alloc(PREVIEW_INLINE_BYTES, 0x62),
  };
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(join(dir, name), bytes);
    await api(agent, '/files/stat', { path: join(dir, name) });
  }
  const zip = await api(agent, '/files/preview', { path: join(dir, 'archive.zip') });
  assert.deepEqual([zip.status, zip.body.error], [415, 'not_previewable']);
  assert.equal((await api(agent, '/files/preview', { path: join(dir, 'fake.png') })).status, 415);
  // Past what goes inline: its facts and a link, no bytes; the link gives the file once.
  const big = await api(agent, '/files/preview', { path: join(dir, 'big.log') });
  assert.equal(big.status, 200);
  assert.equal(big.body.data, undefined);
  assert.deepEqual([big.body.name, big.body.mediaType, big.body.bytes], ['big.log', 'text/plain; charset=utf-8', PREVIEW_INLINE_BYTES + 1]);
  assert.match(big.body.path, /^\/uploads\/download\/[0-9a-f]{48}$/);
  const got = await agent.fetch(big.body.path);
  assert.equal(got.status, 200, 'the ticket is the credential');
  assert.equal(got.headers.get('content-type'), 'application/octet-stream', 'never rendered from the agent');
  assert.equal(Buffer.from(await got.arrayBuffer()).length, PREVIEW_INLINE_BYTES + 1);
  assert.equal((await agent.fetch(big.body.path)).status, 404, 'one use');
  // At the line: inline still.
  const edge = await api(agent, '/files/preview', { path: join(dir, 'edge.log') });
  assert.equal(Buffer.from(edge.body.data, 'base64').length, PREVIEW_INLINE_BYTES);
  assert.equal(edge.body.path, undefined);
  assert.equal(PREVIEW_INLINE_BYTES, 32 * 1024 * 1024);
  assert.equal((await api(agent, '/files/preview', {})).status, 400);
});

test('an upload or a dialog pick counts as attached; a dialog pick is previewable', async (t) => {
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-preview-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });
  const notes = join(dir, 'notes.md');
  writeFileSync(notes, '# hello');
  agent.ctx.picker = { pick: async () => ({ paths: [notes] }) };
  await api(agent, '/files/pick', {});
  const picked = await api(agent, '/files/preview', { path: notes });
  assert.deepEqual([picked.status, Buffer.from(picked.body.data, 'base64').toString()], [200, '# hello']);

  const up = await agent.fetch('/files/upload?name=pasted%20image.png', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/octet-stream' },
    body: PNG,
  });
  const saved = await up.json();
  const fromUpload = await api(agent, '/files/preview', { path: saved.path });
  assert.deepEqual([fromUpload.status, fromUpload.body.mediaType, saved.name], [200, 'image/png', 'pasted image.png']);
});

test('what a preview may show the bytes as', () => {
  assert.equal(previewType('/a/x.PNG', PNG), 'image/png');
  assert.equal(previewType('/a/x.jpg', Buffer.from([0xff, 0xd8, 0xff])), 'image/jpeg');
  assert.equal(previewType('/a/x.gif', Buffer.from('GIF89a')), 'image/gif');
  assert.equal(previewType('/a/x.svg', Buffer.from('<svg onload="x()"/>')), 'text/plain; charset=utf-8', 'an svg is text, never an image that runs');
  assert.equal(previewType('/a/README', Buffer.from('plain words')), 'text/plain; charset=utf-8');
  assert.equal(previewType('/a/shot.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg', 'a JPEG saved as .png is shown as the JPEG it is');
  assert.equal(previewType('/a/x.jpg', PNG), 'image/png');
  assert.equal(previewType('/a/x.png', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(previewType('/a/x.png', Buffer.from('not a picture')), null, 'named a picture and holding none is not shown as text either');
  assert.equal(previewType('/a/x.bin', Buffer.from([1, 0, 2])), null);
  assert.equal(previewType('/a/x.txt', Buffer.from([0xc3, 0x28])), null, 'not UTF-8');
  assert.equal(previewType('/a/x.txt', Buffer.from([0xe2, 0x82])), 'text/plain; charset=utf-8', 'a character cut at the 8 KB edge is not a reason to refuse');
});

/* ---------- the extension's upload, through the worker ---------- */

test('the extension sends a picture as base64 through the worker, which makes it bytes again', async () => {
  assert.match(handlersJs, /\[MSG\.FILE_UPLOAD\]: \(\{ name, blob, data, mediaType \}\) => agent\.uploadFile\(\{ name, blob: blob \?\? agent\.blobFromBase64\(data, mediaType\) \}\)/);
  assert.match(handlersJs, /\[MSG\.FILE_PREVIEW\]: \(\{ path \}\) => agent\.previewFile\(\{ path \}\)/);
  const blob = blobFromBase64(PNG.toString('base64'), 'image/png');
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), PNG);

  const sent = [];
  const make = (web) => new Function('WEB_PANEL', 'send', 'blobToBase64', 'formatBytes', 'MSG',
    `${constant('UPLOAD_MAX_BYTES')}${constant('EXTENSION_UPLOAD_MAX_BYTES')}${fn('uploadBlob')} return uploadBlob;`)(
    web, async (type, payload) => { sent.push([type, payload]); return { ok: true }; }, async () => 'QUJD', (n) => `${n} B`, { FILE_UPLOAD: 'aida/fileUpload' });
  const file = new Blob(['ABC'], { type: 'image/png' });
  await make(false)(file, 'pasted image.png');
  assert.deepEqual(sent.pop(), ['aida/fileUpload', { name: 'pasted image.png', data: 'QUJD', mediaType: 'image/png' }]);
  await make(true)(file, 'x.png');
  assert.equal(sent.pop()[1].blob, file, 'the web panel hands over the blob itself');
  const huge = { size: 33 * 1024 * 1024, type: 'image/png' };
  assert.equal((await make(false)(huge, 'h.png')).error, 'too_large');
});

/* ---------- the panel ---------- */

test('a picture is saved in both panels, keeps its blob, and its line names it', async () => {
  assert.doesNotMatch(fn('keepImage'), /WEB_PANEL/, 'no longer the web panel alone');
  const box = { value: 'question', dispatchEvent() {} };
  const keep = new Function('uploadBlob', 'nameWithExtension', 'notice', 'explainReply', 'el', 'formatBytes',
    `${fn('keepImage')}${fn('imageReference')} return keepImage;`)(
    async () => ({ ok: true, data: { path: '/h/.aida/uploads/20261016-ab.png', name: 'pasted image.png', bytes: 2048 } }),
    (name) => `${name}.png`, () => {}, () => '', () => box, (n) => `${n / 1024} KB`);
  const blob = { type: 'image/png' };
  const kept = await keep({ image: true, name: 'pasted image', bytes: 900 }, blob);
  assert.equal(kept.blob, blob, 'the original, for the preview');
  assert.equal(box.value, 'Image on this machine: /h/.aida/uploads/20261016-ab.png (pasted image.png) · 2 KB — the same picture is attached to this message when the model can see.\n\nquestion');

  const failed = await new Function('uploadBlob', 'nameWithExtension', 'notice', 'explainReply', 'el', 'formatBytes',
    `${fn('keepImage')} return keepImage;`)(async () => ({ ok: false }), (n) => n, () => {}, () => '', () => box, String)({ image: true, name: 'x' }, blob);
  assert.deepEqual([failed.blob, failed.path], [blob, undefined], 'not saved: still attached, still previewable');

  // Every way a picture arrives goes through it: paste, Image…, both captures, the drawboard's → Chat (D441),
  // and a file dropped on the chat inside the drawboard (D630).
  assert.equal(panelJs.match(/await keepImage\(await prepareImage\(/g)?.length, 6);
});

test('a preview button for pictures and text only, opened from the blob the panel holds', async () => {
  const consts = ['RASTER_TYPES', 'RASTER_EXTS', 'TEXT_EXTS'].map(constant).join('');
  const previewable = new Function(`${consts}${fn('previewable')} return previewable;`)();
  assert.equal(previewable({ image: true, blob: { type: 'image/png' } }), true);
  assert.equal(previewable({ image: true, data: 'x', mediaType: 'image/jpeg' }), true);
  assert.equal(previewable({ image: true, blob: { type: 'image/svg+xml' } }), false, 'an svg picture is not opened as one');
  for (const ext of ['md', 'log', 'json', 'png', 'ps1', 'html', null]) assert.equal(previewable({ file: true, ext }), true, String(ext));
  for (const ext of ['pdf', 'zip', 'exe', 'docx']) assert.equal(previewable({ file: true, ext }), false, ext);

  const opened = [];
  const asked = [];
  const fetched = [];
  const run = (reply) => new Function('send', 'MSG', 'notice', 'explainReply', 'openBlob', 'blobEncoding', 'utf8Text', 'fetch',
    `${consts}${fn('blobFromBase64')}${fn('blobIsText')}${fn('previewBlob')}${fn('previewAttachment')} return previewAttachment;`)(
    async (type, payload) => { asked.push(payload); return reply; }, { FILE_PREVIEW: 'aida/filePreview' }, (m) => opened.push(`notice: ${m}`), () => 'nope',
    (b) => opened.push(b), blobEncoding, utf8Text,
    async (url) => { fetched.push(url); return url.endsWith('/gone') ? { ok: false, status: 404, json: async () => ({ detail: 'This download link has been used or has expired.' }) } : { ok: true, blob: async () => new Blob(['big']) }; });

  const original = new Blob(['png'], { type: 'image/png' });
  await run()({ image: true, blob: original, data: 'eA==', mediaType: 'image/jpeg' });
  assert.equal(opened.pop(), original, 'the original picture, not the resized copy');

  await run()({ file: true, name: 'page.html', ext: 'html', blob: new Blob(['<script>'], { type: 'text/html' }) });
  assert.equal(opened.pop().type, 'text/plain;charset=utf-8', 'text is always opened as text');

  // 你好，报告 in GBK (D652), from the panel's own blob and from the agent: opened as its words.
  const gbk = Buffer.from('c4e3bac3a3acb1a8b8e6', 'hex');
  await run()({ file: true, name: 'a.txt', ext: 'txt', blob: new Blob([gbk]) });
  assert.equal(await opened.pop().text(), '你好，报告');
  await run({ ok: true, data: { mediaType: 'text/plain; charset=gb18030', data: gbk.toString('base64') } })({ file: true, name: 'a.txt', path: '/p/a.txt', ext: 'txt' });
  asked.pop();
  const words = opened.pop();
  assert.equal(words.type, 'text/plain;charset=utf-8');
  assert.equal(await words.text(), '你好，报告');
  await run()({ file: true, name: 'odd', ext: null, blob: new Blob([Buffer.from([1, 0, 2])]) });
  assert.match(opened.pop(), /^notice: odd is not a picture or text/);

  await run({ ok: true, data: { mediaType: 'image/png', data: PNG.toString('base64') } })({ file: true, name: 'shot.png', path: '/p/shot.png', ext: 'png' });
  assert.deepEqual(asked.pop(), { path: '/p/shot.png' }, 'no blob: asked of the agent');
  assert.equal(opened.pop().type, 'image/png');

  // Past 32 MB (D433): fetched by its link, typed as the agent said.
  await run({ ok: true, data: { mediaType: 'image/png', bytes: 40 * 1024 * 1024, url: 'http://agent/uploads/download/t-1' } })({ file: true, name: 'big.png', path: '/p/big.png', ext: 'png' });
  assert.deepEqual(fetched, ['http://agent/uploads/download/t-1']);
  const linked = opened.pop();
  assert.equal(linked.type, 'image/png');
  assert.equal(await linked.text(), 'big');
  await run({ ok: true, data: { mediaType: 'image/png', url: 'http://agent/gone' } })({ file: true, name: 'late.png', path: '/p/late.png', ext: 'png' });
  assert.equal(opened.pop(), 'notice: Could not preview late.png: This download link has been used or has expired.');

  await run({ ok: true, data: { mediaType: 'text/html', data: 'eA==' } })({ file: true, name: 'x', path: '/p/x', ext: null });
  assert.match(opened.pop(), /^notice: x is not a picture or text/, 'the agent\'s word held to the same two kinds');
});

test('a preview tab is a blob url, cut loose from the panel and revoked later, not at once', () => {
  const body = fn('openBlob');
  assert.match(body, /URL\.createObjectURL\(blob\)/);
  assert.match(body, /if \(tab\) tab\.opener = null;/);
  assert.match(body, /setTimeout\(\(\) => URL\.revokeObjectURL\(url\), PREVIEW_REVOKE_MS\)/);
  assert.match(panelJs, /const PREVIEW_REVOKE_MS = 60_000;/);
});

test('the tags: a preview button where it applies, and an image\'s tag puts its line back', () => {
  const group = fn('fillAttachGroup');
  assert.match(group, /if \(previewable\(item\)\) \{/);
  assert.match(group, /look\.addEventListener\('click', \(\) => previewAttachment\(item\)\);/);
  assert.match(group, /: item\.image \? \(\) => restoreImageLine\(item\)/);

  const input = { value: 'question', dispatchEvent() {}, focus() {} };
  const notes = [];
  const restore = new Function('input', 'notice', 'formatBytes', `${fn('imageReference')}${fn('restoreImageLine')} return restoreImageLine;`)(input, (m) => notes.push(m), () => '1 KB');
  restore({ image: true, name: 'shot', savedName: 'shot.png', path: '/u/1.png', savedBytes: 1024 });
  assert.match(input.value, /^Image on this machine: \/u\/1\.png \(shot\.png\) · 1 KB — .*\n\nquestion$/);
  restore({ image: true, name: 'shot', savedName: 'shot.png', path: '/u/1.png', savedBytes: 1024 });
  assert.equal(input.value.match(/Image on this machine/g).length, 1, 'not twice');
  restore({ image: true, name: 'unsaved' });
  assert.match(notes[0], /unsaved was not saved on the agent/);
});

test('a picture in a sent message opens in a new tab, picture types only', () => {
  const turnFn = panelJs.slice(panelJs.indexOf('function turn(role'));
  const part = turnFn.slice(0, turnFn.indexOf("bubble.append(img);"));
  assert.match(part, /if \(RASTER_TYPES\.has\(part\.mediaType\)\) \{/);
  // From its own data, or fetched by its link first (D483).
  assert.match(part, /const data = linked \? \(await pictureOf\(linked\.id, linked\.ref\)\)\?\.data : part\.data;\n\s+if \(data\) openBlob\(blobFromBase64\(data, part\.mediaType\)\);/);
});
