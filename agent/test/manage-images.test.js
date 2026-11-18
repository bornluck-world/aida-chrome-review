import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readDownloads } from '../src/downloads.js';
import { makeImage } from '../src/chat/images.js';
import { USED_FILE, originOf, readUsedImages, recordUsedImages } from '../src/images-used.js';
import { createHandlers } from '../../extension/lib/worker-handlers.js';
import { MSG } from '../../extension/lib/messages.js';

/**
 * Manage → Image (D420): the pictures an image model made, as square tiles,
 * by chat or all together, newest first; each tile reads its picture when it
 * comes into view, and a click shows it whole. The agent's list is run through
 * its route; the panel's functions are lifted and run (D139) over a small DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};

/** A PNG's first bytes, enough to say its size: the signature and IHDR. */
function pngHeader(width, height) {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/* ---------- the agent ---------- */

test('a made picture keeps its width and height in the downloads index (D420)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-manage-images-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const provider = {
    name: 'codex', type: 'codex', supportsTools: true,
    generateImage: async () => ({ data: pngHeader(1536, 1024), mediaType: 'image/png', model: 'gpt-image-1' }),
  };
  const made = await makeImage({ provider, input: { prompt: 'A wide field' }, home, sessionId: 's-1' });
  const line = readDownloads(home)[made.image.stored];
  assert.equal(line.kind, 'image');
  assert.equal(line.width, 1536);
  assert.equal(line.height, 1024);

  // Bytes whose size cannot be read are kept without one, not with a guess.
  const blind = { ...provider, generateImage: async () => ({ data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('x')]), mediaType: 'image/png', model: 'm' }) };
  const other = await makeImage({ provider: blind, input: { prompt: 'Odd' }, home, sessionId: 's-1' });
  const kept = readDownloads(home)[other.image.stored];
  assert.equal('width' in kept, false);
  assert.equal('height' in kept, false);
});

test('/images lists only made pictures still on the disk, newest first, with their chat and size', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const chat = agent.ctx.sessions.create({ title: 'Kyoto trip' });
  const dir = join(home, 'downloads');
  mkdirSync(dir, { recursive: true });
  const files = {
    'old.png': 'aaaa',
    'new.png': 'bbbbbbbb',
    'mid.webp': 'cc',
    'before.png': pngHeader(1248, 528),
    'pack.zip': 'zip',
  };
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  writeFileSync(join(dir, 'index.json'), JSON.stringify({
    'old.png': { name: 'old one.png', at: 1_000, kind: 'image', sessionId: chat.id, mediaType: 'image/png', model: 'gpt-image-1', width: 1024, height: 1024 },
    'new.png': { name: 'new one.png', at: 3_000, kind: 'image', sessionId: 'gone', mediaType: 'image/png', model: 'gemini-3-pro-image', width: 1536, height: 1024 },
    'mid.webp': { name: 'mid.webp', at: 2_000, kind: 'image', sessionId: chat.id, mediaType: 'image/webp', model: null, width: -4, height: 'x' },
    'pack.zip': { name: 'pack.zip', at: 4_000, kind: 'zip', sessionId: chat.id },
    'before.png': { name: 'before.png', at: 500, kind: 'image', sessionId: chat.id, mediaType: 'image/png', model: 'gpt-image-1' },
    'lost.png': { name: 'lost.png', at: 5_000, kind: 'image', sessionId: chat.id, model: 'm' },
  }));

  const res = await agent.fetch('/images', { headers: auth });
  assert.equal(res.status, 200);
  const { images } = await res.json();
  assert.deepEqual(images.map((i) => i.stored), ['new.png', 'mid.webp', 'old.png', 'before.png'], 'pictures only, on the disk, newest first');
  const by = Object.fromEntries(images.map((i) => [i.stored, i]));
  assert.deepEqual(by['old.png'], {
    stored: 'old.png', origin: 'generated', name: 'old one.png', model: 'gpt-image-1', mediaType: 'image/png', bytes: 4,
    width: 1024, height: 1024, at: 1_000, conversation: { id: chat.id, title: 'Kyoto trip' },
  });
  assert.equal(by['new.png'].conversation, null, 'its conversation is gone');
  assert.equal(by['new.png'].bytes, 8);
  assert.equal(by['mid.webp'].width, null, 'a size that is not one, and bytes that say none, are none');
  assert.equal(by['mid.webp'].height, null);
  // Made before the size was kept: measured from the file.
  assert.equal(by['before.png'].width, 1248);
  assert.equal(by['before.png'].height, 528);
  assert.equal(by['mid.webp'].model, null);
  assert.ok(!JSON.stringify(images).includes('YWFh'), 'facts only, no picture');

  assert.equal((await agent.fetch('/images')).status, 401, 'the list needs the token');
});

/* ---------- D428: the pictures sent to a model ---------- */

/** A picture's bytes for a reference: a PNG header with its size, then filler. */
const png = (w, h, extra = 64) => Buffer.concat([pngHeader(w, h), Buffer.alloc(extra)]);

test('where a sent picture came from: uploads or attached, a made one, else the working folder (D428)', () => {
  const roots = { uploads: join('/h', 'uploads'), downloads: join('/h', 'downloads') };
  assert.equal(originOf(join('/h', 'uploads', 'a.png'), roots), 'uploaded');
  assert.equal(originOf(join('/h', 'downloads', 'a.png'), roots), 'generated');
  assert.equal(originOf(join('/w', 'shot.png'), roots), 'folder');
  assert.equal(originOf(join('/d', 'photo.jpg'), { ...roots, attached: new Set([join('/d', 'photo.jpg')]) }), 'uploaded', 'attached from anywhere');
  assert.equal(originOf(join('/h', 'uploads-old', 'a.png'), roots), 'folder', 'a folder by the same start is not it');
});

test('generate_image records each reference it sends, by real path, with its origin, chat and size (D428)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-images-used-'));
  const work = mkdtempSync(join(tmpdir(), 'aida-images-work-'));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });
  mkdirSync(join(home, 'uploads'), { recursive: true });
  writeFileSync(join(home, 'uploads', '20261118-1-abc.png'), png(640, 480));
  writeFileSync(join(home, 'uploads', 'index.json'), JSON.stringify({ '20261118-1-abc.png': 'holiday photo.png' }));
  writeFileSync(join(work, 'shot.png'), png(300, 200));
  const sent = [];
  const provider = {
    name: 'codex', type: 'codex', supportsTools: true,
    generateImage: async ({ references }) => { sent.push(references); return { data: pngHeader(1024, 1024), mediaType: 'image/png', model: 'gpt-image-1' }; },
  };
  const made = await makeImage({
    provider, home, sessionId: 's-1', workdir: work,
    input: { prompt: 'Put them together', reference_images: [join(home, 'uploads', '20261118-1-abc.png'), 'shot.png'] },
  });
  assert.equal(made.payload.status, 'created');
  const used = readUsedImages(home);
  const upload = realpathSync(join(home, 'uploads', '20261118-1-abc.png'));
  const shot = realpathSync(join(work, 'shot.png'));
  assert.deepEqual(Object.keys(used).sort(), [upload, shot].sort());
  const { at, ...rest } = used[upload];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(rest, { origin: 'uploaded', name: 'holiday photo.png', mediaType: 'image/png', bytes: 97, width: 640, height: 480, sessionId: 's-1' });
  assert.equal(used[shot].origin, 'folder');
  assert.equal(used[shot].name, 'shot.png');

  // The made picture, sent back to change it, is noted as generated; the latest sending wins.
  await makeImage({ provider, home, sessionId: 's-2', input: { prompt: 'Brighter', reference_images: [made.payload.path] } });
  const again = readUsedImages(home)[realpathSync(made.payload.path)];
  assert.equal(again.origin, 'generated');
  assert.equal(again.name, made.image.name);
  assert.equal(again.sessionId, 's-2');
  // What a backend is given is unchanged in what it reads.
  assert.deepEqual(Object.keys(sent[0][0]).sort(), ['data', 'mediaType', 'origin', 'path', 'real']);

  // A call refused before anything is sent records nothing.
  rmSync(join(home, USED_FILE));
  await makeImage({ provider, home, sessionId: 's-3', input: { prompt: 'x', reference_images: [join(work, 'nope.png')] } });
  assert.deepEqual(readUsedImages(home), {});
});

test('two recordings keep both; a record that cannot be written is let go (D428)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-images-used-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  recordUsedImages(home, [{ real: join(home, 'a.png'), origin: 'folder', mediaType: 'image/png', bytes: 1 }], { sessionId: 's' });
  recordUsedImages(home, [{ real: join(home, 'b.png'), origin: 'folder', mediaType: 'image/png', bytes: 2 }], { sessionId: 's' });
  assert.deepEqual(Object.keys(readUsedImages(home)).sort(), [join(home, 'a.png'), join(home, 'b.png')].sort());
  writeFileSync(join(home, USED_FILE), 'not json');
  assert.deepEqual(readUsedImages(home), {});
  // A home that is a file: nothing thrown.
  recordUsedImages(join(home, USED_FILE, 'x'), [{ real: '/x.png', origin: 'folder' }]);
});

test('/images lists the pictures sent to a model beside the made ones, tagged, each once (D428)', async (t) => {
  const agent = await startTestAgent();
  const work = mkdtempSync(join(tmpdir(), 'aida-images-work-'));
  t.after(async () => { await agent.close(); rmSync(work, { recursive: true, force: true }); });
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const chat = agent.ctx.sessions.create({ title: 'Logo' });
  mkdirSync(join(home, 'downloads'), { recursive: true });
  writeFileSync(join(home, 'downloads', 'made.png'), png(512, 512));
  writeFileSync(join(home, 'downloads', 'index.json'), JSON.stringify({
    'made.png': { name: 'made.png', at: 2_000, kind: 'image', sessionId: chat.id, mediaType: 'image/png', model: 'gpt-image-1', width: 512, height: 512 },
  }));
  mkdirSync(join(home, 'uploads'), { recursive: true });
  writeFileSync(join(home, 'uploads', 'up.png'), png(640, 480));
  writeFileSync(join(work, 'shot.png'), png(300, 200));
  const real = (p) => realpathSync(p);
  writeFileSync(join(home, USED_FILE), JSON.stringify({
    [real(join(home, 'uploads', 'up.png'))]: { origin: 'uploaded', name: 'holiday.png', mediaType: 'image/png', bytes: 97, width: 640, height: 480, at: 3_000, sessionId: chat.id },
    [real(join(work, 'shot.png'))]: { origin: 'folder', name: 'shot.png', mediaType: 'image/png', bytes: 97, at: 1_000, sessionId: 'gone' },
    [real(join(home, 'downloads', 'made.png'))]: { origin: 'generated', name: 'made.png', at: 4_000, sessionId: chat.id },
    [join(work, 'deleted.png')]: { origin: 'folder', name: 'deleted.png', at: 5_000, sessionId: chat.id },
    [real(work)]: { origin: 'folder', name: 'a folder', at: 6_000, sessionId: chat.id },
    [[real(work), 'sub', '..', 'shot.png'].join(sep)]: { origin: 'folder', name: 'roundabout', at: 7_000, sessionId: chat.id },
  }));

  const { images } = await (await agent.fetch('/images', { headers: auth })).json();
  assert.deepEqual(images.map((i) => [i.stored ?? i.name, i.origin]), [['holiday.png', 'uploaded'], ['made.png', 'generated'], ['shot.png', 'folder']],
    'newest first; the made picture once, as made; a gone file, a folder and a path not as the record wrote it left out');
  assert.deepEqual(images[0], {
    path: real(join(home, 'uploads', 'up.png')), origin: 'uploaded', name: 'holiday.png', model: null, mediaType: 'image/png', bytes: 97,
    width: 640, height: 480, at: 3_000, conversation: { id: chat.id, title: 'Logo' },
  });
  assert.equal(images[2].conversation, null);
  assert.equal(images[2].width, 300, 'no size kept: measured from the file');
  assert.equal(images[1].at, 2_000, 'when it was made, not when it was sent');

  // Its picture, by the path the record holds, and no other.
  const ask = (path, headers = auth) => agent.fetch('/images/preview', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  const ok = await ask(images[2].path);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.mediaType, 'image/png');
  assert.equal(Buffer.from(body.data, 'base64').length, 97);
  writeFileSync(join(work, 'other.png'), png(10, 10));
  assert.equal((await ask(real(join(work, 'other.png')))).status, 404, 'a picture never sent is not read');
  assert.equal((await ask(join(home, 'config.json'))).status, 404);
  assert.equal((await ask(undefined)).status, 404);
  assert.equal((await ask([real(work), 'sub', '..', 'shot.png'].join(sep))).status, 404, 'in the record, but not its own real path');
  assert.equal((await ask(images[2].path, {})).status, 401, 'it needs the token');

  // A one-use link to download it whole (D432), by the same rule.
  const link = (path, headers = auth) => agent.fetch('/images/link', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  const made = await link(images[0].path);
  assert.equal(made.status, 200);
  const { path: at } = await made.json();
  assert.match(at, /^\/uploads\/download\/[0-9a-f]{48}$/);
  const got = await agent.fetch(at);
  assert.equal(got.status, 200, 'the ticket is the credential');
  assert.equal(got.headers.get('content-type'), 'application/octet-stream');
  assert.match(got.headers.get('content-disposition'), /filename="holiday\.png"/);
  assert.equal(Buffer.from(await got.arrayBuffer()).length, 97);
  assert.equal((await agent.fetch(at)).status, 404, 'one use');
  assert.equal((await link(real(join(work, 'other.png')))).status, 404, 'a picture never sent has no link');
  assert.equal((await link(join(home, 'config.json'))).status, 404);
  assert.equal((await link([real(work), 'sub', '..', 'shot.png'].join(sep))).status, 404, 'not its own real path');
  assert.equal((await link(images[0].path, {})).status, 401, 'it needs the token');
  // Gone between the link and the fetch: refused then.
  const late = await (await link(images[2].path)).json();
  rmSync(join(work, 'shot.png'));
  assert.equal((await agent.fetch(late.path)).status, 404);
  writeFileSync(join(work, 'shot.png'), png(300, 200));
  rmSync(join(work, 'shot.png'));
  assert.equal((await ask(images[2].path)).status, 404, 'gone since');
});

test('the worker asks the agent for /images', () => {
  assert.equal(typeof createHandlers()[MSG.IMAGES], 'function', 'MSG.IMAGES is handled');
  assert.equal(typeof createHandlers()[MSG.IMAGE_PREVIEW], 'function', 'MSG.IMAGE_PREVIEW is handled (D428)');
  const worker = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(worker, /\[MSG\.IMAGES\]: \(\) => agent\.listImages\(\),/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /export async function listImages\(\) \{\n {2}return request\('\/images'\);/);
  assert.match(worker, /\[MSG\.IMAGE_PREVIEW\]: \(\{ path \}\) => agent\.previewImage\(path\),/);
  assert.equal(typeof createHandlers()[MSG.IMAGE_LINK], 'function', 'MSG.IMAGE_LINK is handled (D432)');
  assert.match(worker, /\[MSG\.IMAGE_LINK\]: \(\{ path \}\) => agent\.imageLink\(path\),/);
  assert.match(client, /export async function imageLink\(path\) \{\n {2}const data = await request\('\/images\/link', \{ method: 'POST', body: \{ path \} \}\);/);
  assert.match(client, /export async function previewImage\(path\) \{\n {2}return linkedPreview\(await request\('\/images\/preview', \{ method: 'POST', body: \{ path \} \}\)\);/);
});

/* ---------- the panel ---------- */

class Node {
  constructor(tag) {
    Object.assign(this, { tag, className: '', title: '', type: '', alt: '', src: '', decoding: '', disabled: false, children: [], parent: null, own: '', attrs: {}, handlers: {}, dataset: {} });
  }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; this.own = String(v); }
  get classList() {
    return {
      add: (c) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); },
      contains: (c) => this.className.split(' ').includes(c),
      toggle: (c, on) => {
        const has = this.className.split(' ').includes(c);
        if (on && !has) this.className = `${this.className} ${c}`.trim();
        if (!on && has) this.className = this.className.split(' ').filter((x) => x !== c).join(' ');
      },
    };
  }
  get isConnected() { let n = this; while (n.parent) n = n.parent; return n.root === true; }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  focus() { this.focused = true; }
  click() { Node.clicked.push({ href: this.href, download: this.download, target: this.target, rel: this.rel }); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return [...this.walk()].filter((n) => n.className.split(' ').includes(cls)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
  all(fn) { return [...this.walk()].filter(fn); }
}

Node.clicked = [];

const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };

function lift({ images = [], preview = null, link = null } = {}) {
  const ids = {};
  for (const id of ['manageImageList', 'manageImageCount', 'manageImagesPanel', 'manageImageByChat', 'manageImageAll',
    'manageImageOriginAll', 'manageImageOriginUploaded', 'manageImageOriginGenerated', 'manageImageOriginFolder', 'manageImageOriginLayer']) ids[id] = new Node('div');
  ids.manageImageList.root = true;
  const body = new Node('body');
  body.root = true;
  const sent = [];
  const opened = [];
  const tabs = [];
  const notices = [];
  const observers = [];
  const urls = { made: 0, revoked: [] };
  const docKeys = {};
  const scope = {
    document: {
      createElement: (tag) => new Node(tag),
      body,
      addEventListener: (type, fn) => { docKeys[type] = fn; },
      removeEventListener: (type, fn) => { if (docKeys[type] === fn) delete docKeys[type]; },
    },
    el: (id) => ids[id] ?? null,
    MSG,
    send: async (kind, payload) => {
      sent.push([kind, payload]);
      if (kind === MSG.IMAGES) return { ok: true, data: { images } };
      if (kind === MSG.DOWNLOAD_PREVIEW || kind === MSG.IMAGE_PREVIEW) return preview ? preview(payload) : { ok: true, data: { data: 'AAAA', mediaType: 'image/png' } };
      if (kind === MSG.DOWNLOAD_LINK || kind === MSG.IMAGE_LINK) return link ? link(kind, payload) : { ok: true, data: { url: `http://agent/uploads/download/t-${payload.stored ?? payload.path}` } };
      return { ok: true, data: {} };
    },
    explainReply: (res) => res.detail ?? res.error ?? 'failed',
    showError: (host, text) => { host.textContent = text ?? ''; },
    openFromManage: (id, section) => opened.push([id, section]),
    openBlob: (blob) => tabs.push(blob),
    notice: (text) => notices.push(text),
    blobFromBase64: (data, type) => ({ data, type }),
    imageThumb: async (blob) => ({ thumbOf: blob }),
    URL: { createObjectURL: () => `blob:${(urls.made += 1)}`, revokeObjectURL: (u) => urls.revoked.push(u) },
    // A linked preview's fetch (D433).
    fetch: async (url) => (url.includes('gone')
      ? { ok: false, status: 404, json: async () => ({ detail: 'This download link has been used or has expired.' }) }
      : { ok: true, blob: async () => ({ fetchedFrom: url }) }),
    Blob: class { constructor(parts, opts) { Object.assign(this, { parts, type: opts?.type }); } },
    IntersectionObserver: class {
      constructor(callback, options) { Object.assign(this, { callback, options, watched: [], done: false }); observers.push(this); }
      observe(node) { this.watched.push(node); }
      unobserve(node) { this.watched = this.watched.filter((n) => n !== node); }
      disconnect() { this.done = true; this.watched = []; }
      /** The browser saying these tiles are near the view. */
      show(nodes) { this.callback(nodes.map((target) => ({ target, isIntersecting: true })), this); }
    },
  };
  const code = [
    'let manageSearch = { images: "" };',
    'let manageImages = []; let manageImageView = "bychat"; let manageImageOrigin = "all"; let manageImageThumbs = new Map(); let manageImageObserver = null; let imagePreview = null;',
    panelJs.match(/^const IMAGE_THUMB_EDGE = \d+;$/m)[0],
    panelJs.match(/^const IMAGE_ORIGINS = .*$/m)[0],
    panelJs.match(/^const NAMED_RATIOS = .*$/m)[0],
    ...['manageMatches', 'manageShown', 'manageCount', 'formatBytes', 'ratioWords', 'pictureShape',
      'manageImageOriginOf', 'manageImageKey', 'manageImageFields', 'manageImageGroups', 'manageImageFacts', 'loadManageImages', 'leaveManageImages', 'forgetManageImageThumbs',
      'setManageImageView', 'setManageImageOrigin', 'renderManageImages', 'manageImageGroupHead', 'manageImageGrid', 'manageImageTile', 'watchManageImageTiles',
      'showManageImageThumb', 'previewBlob', 'previewCarries', 'readManageImage', 'readManageImageThumb', 'openManageImageTab', 'downloadManageImage', 'openImagePreview', 'closeImagePreview'].map(source),
    `return {
      loadManageImages, leaveManageImages, setManageImageView, setManageImageOrigin, renderManageImages, manageImageGroups, manageImageFacts, openImagePreview, closeImagePreview,
      search: (q) => { manageSearch = { images: q }; },
      get preview() { return imagePreview; },
    };`,
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  return { ...api, ids, body, sent, opened, tabs, notices, observers, urls, docKeys };
}

const pic = (stored, at, conversation, extra = {}) => ({
  stored, name: `${stored}.png`, model: 'gpt-image-1', mediaType: 'image/png', bytes: 1_887_437, width: 1536, height: 1024, at, conversation, ...extra,
});
const KYOTO = { id: 's-k', title: 'Trip ideas for Kyoto' };
const LOGO = { id: 's-l', title: 'Logo' };
const IMAGES = [
  pic('p5', 5, LOGO),
  pic('p4', 4, KYOTO, { model: 'gemini-3-pro-image', width: 1024, height: 1536 }),
  pic('p3', 3, null),
  pic('p2', 2, LOGO, { width: null, height: null, bytes: 900 }),
  pic('p1', 1, KYOTO),
];

const tiles = (host) => host.all((n) => n.className === 'image-tile');
const heads = (host) => host.all((n) => n.className === 'manage-group').map((h) => h.textContent);

test('By chat: the chat with the newest picture first, each one\'s pictures newest first', async () => {
  const p = lift({ images: IMAGES });
  // Out of order on purpose: the grouping orders them itself.
  const groups = p.manageImageGroups([IMAGES[4], IMAGES[2], IMAGES[0], IMAGES[3], IMAGES[1]]);
  assert.deepEqual(groups.map((g) => g.map((i) => i.stored)), [['p5', 'p2'], ['p4', 'p1'], ['p3']]);

  await p.loadManageImages();
  const list = p.ids.manageImageList;
  assert.deepEqual(heads(list), ['Logo2 pictures', 'Trip ideas for Kyoto2 pictures', 'A conversation no longer here1 picture']);
  assert.deepEqual(tiles(list).map((t) => t.dataset.key), ['p5', 'p2', 'p4', 'p1', 'p3']);
  assert.equal(p.ids.manageImageCount.textContent, '5');
  // No chat name on a tile here: the heading says it. ↗ alone, top right.
  assert.equal(list.find((n) => n.className === 'image-tile-chat'), null);
  assert.equal(tiles(list)[0].find((n) => n.className === 'image-tile-open').textContent, '↗');
  assert.equal(tiles(list)[4].find((n) => n.className === 'image-tile-open'), null, 'nothing to open for a gone chat');

  // The heading opens its chat.
  list.find((n) => n.className === 'linky manage-group-title' && n.textContent === 'Logo').handlers.click();
  assert.deepEqual(p.opened, [['s-l', 'conversation']]);
});

test('All: every picture newest first, each tile naming its chat top left and ↗ top right', async () => {
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  p.setManageImageView('all');
  const list = p.ids.manageImageList;
  assert.deepEqual(heads(list), []);
  assert.deepEqual(tiles(list).map((t) => t.dataset.key), ['p5', 'p4', 'p3', 'p2', 'p1']);
  const names = tiles(list).map((t) => t.find((n) => n.className === 'image-tile-chat'));
  assert.deepEqual(names.map((n) => n.textContent), ['Logo', 'Trip ideas for Kyoto', 'No conversation', 'Logo', 'Trip ideas for Kyoto']);
  assert.equal(names[1].title, 'Trip ideas for Kyoto', 'the whole name on hover, as it may be cut short');
  const open = tiles(list)[1].find((n) => n.className === 'image-tile-open');
  assert.equal(open.textContent, '↗', 'bare, so the chat\'s name has room (D432)');
  assert.equal(open.title, 'Open chat');
  open.handlers.click();
  assert.deepEqual(p.opened, [['s-k', 'conversation']]);
  assert.equal(p.ids.manageImageAll.attrs['aria-selected'], 'true');
  assert.equal(p.ids.manageImageByChat.attrs['aria-selected'], 'false');
});

test('the strip under each tile: the model, then w×h · ratio · size; no size when none was kept', async () => {
  const p = lift({ images: IMAGES });
  assert.deepEqual(p.manageImageFacts(IMAGES[0]), { tag: 'Generated', model: 'gpt-image-1', size: '1536×1024 · 3:2 · 1.8 MB' });
  assert.deepEqual(p.manageImageFacts(IMAGES[1]), { tag: 'Generated', model: 'gemini-3-pro-image', size: '1024×1536 · 2:3 · 1.8 MB' });
  assert.deepEqual(p.manageImageFacts(IMAGES[3]), { tag: 'Generated', model: 'gpt-image-1', size: '900 B' });
  assert.equal(p.manageImageFacts({ ...IMAGES[0], model: null }).model, 'Image model');

  await p.loadManageImages();
  const tile = tiles(p.ids.manageImageList)[0];
  // The square is the picture's area above, and the strip under it.
  assert.deepEqual(tile.children.map((c) => c.className), ['image-tile-pic image-checker', 'image-tile-strip']);
  assert.equal(tile.children[1].tag, 'figcaption');
  assert.deepEqual(tile.children[1].children.map((c) => c.textContent), ['Generatedgpt-image-1', '1536×1024 · 3:2 · 1.8 MB']);
  // No delete, anywhere in the tab.
  assert.equal(p.ids.manageImageList.find((n) => n.tag === 'button' && /delete/i.test(`${n.textContent} ${n.title}`)), null);
});

test('a tile reads its picture once, when it comes near the view, and draws a thumbnail', async () => {
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  const observer = p.observers.at(-1);
  assert.equal(observer.options.root, p.ids.manageImagesPanel, 'watched within the section that scrolls');
  assert.equal(observer.options.rootMargin, '100% 0px', 'a screen ahead');
  assert.equal(observer.watched.length, 5);
  assert.equal(p.sent.filter(([k]) => k === MSG.DOWNLOAD_PREVIEW).length, 0, 'nothing read before it is near');

  const [first, second] = tiles(p.ids.manageImageList);
  assert.equal(first.find((n) => n.className === 'image-tile-wait').textContent, 'loading…');
  observer.show([first, second]);
  observer.show([first]);
  await settle();
  assert.deepEqual(p.sent.filter(([k]) => k === MSG.DOWNLOAD_PREVIEW).map(([, b]) => b.stored), ['p5', 'p2'], 'each once');
  assert.equal(observer.watched.length, 3, 'and no longer watched');
  const img = first.find((n) => n.tag === 'img');
  assert.equal(img.src, 'blob:1');
  assert.equal(img.alt, 'p5.png');

  // Searching draws the tiles again; a thumbnail already read this visit is not read again.
  p.search('logo');
  p.renderManageImages();
  const again = p.observers.at(-1);
  assert.equal(observer.done, true, 'the old watch is put away');
  again.show(tiles(p.ids.manageImageList));
  await settle();
  assert.deepEqual(p.sent.filter(([k]) => k === MSG.DOWNLOAD_PREVIEW).map(([, b]) => b.stored), ['p5', 'p2']);
  assert.equal(p.ids.manageImageCount.textContent, '2 of 5');

  // Refresh (a load) or leaving the tab lets every thumbnail go, so the next visit reads afresh.
  await p.loadManageImages();
  assert.deepEqual(p.urls.revoked.sort(), ['blob:1', 'blob:2']);
  p.observers.at(-1).show(tiles(p.ids.manageImageList));
  await settle();
  assert.deepEqual(p.sent.filter(([k]) => k === MSG.DOWNLOAD_PREVIEW).map(([, b]) => b.stored), ['p5', 'p2', 'p5', 'p2']);
  p.leaveManageImages();
  assert.equal(p.observers.at(-1).done, true);
});

test('a picture that cannot be read says so on its tile', async () => {
  const p = lift({ images: [IMAGES[0]], preview: () => ({ ok: false, error: 'not_found' }) });
  await p.loadManageImages();
  const [tile] = tiles(p.ids.manageImageList);
  p.observers.at(-1).show([tile]);
  await settle();
  assert.ok(tile.classList.contains('is-missing'));
  assert.equal(tile.find((n) => n.className === 'image-tile-wait').textContent, 'could not be read');
});

test('clicking the picture shows it whole; ↗ Open chat top right; Esc, ✕ or outside closes', async () => {
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  p.setManageImageView('all');
  tiles(p.ids.manageImageList)[1].find((n) => n.className === 'image-tile-frame').handlers.click();
  await settle();
  const shade = p.body.children[0];
  assert.equal(shade.className, 'image-preview');
  assert.equal(shade.attrs['aria-modal'], 'true');
  const top = shade.find((n) => n.className === 'image-preview-top');
  assert.deepEqual(top.children.map((c) => c.textContent), ['Trip ideas for Kyoto', '↗ Open chat', '⧉ Open in new tab', '↓ Download', '✕']);
  assert.equal(shade.find((n) => n.className === 'image-preview-facts').textContent, 'Generated · gemini-3-pro-image · 1024×1536 · 2:3 · 1.8 MB · p4.png');
  const whole = shade.find((n) => n.tag === 'img');
  assert.ok(whole, 'the picture, read afresh');
  assert.deepEqual(p.sent.at(-1), [MSG.DOWNLOAD_PREVIEW, { stored: 'p4' }]);
  assert.equal(shade.find((n) => n.tag === 'button' && /delete/i.test(n.textContent)), null, 'no delete');

  p.docKeys.keydown({ key: 'Escape' });
  assert.equal(p.body.children.length, 0, 'Esc');
  assert.equal(p.docKeys.keydown, undefined, 'and stops listening');
  assert.ok(p.urls.revoked.includes(whole.src), 'the picture let go');

  p.openImagePreview(IMAGES[1]);
  p.body.children[0].find((n) => n.textContent === '↗ Open chat' && n.tag === 'button').handlers.click();
  assert.equal(p.body.children.length, 0);
  assert.deepEqual(p.opened, [['s-k', 'conversation']]);

  p.openImagePreview(IMAGES[1]);
  p.body.children[0].find((n) => n.textContent === '✕').handlers.click();
  assert.equal(p.body.children.length, 0, '✕');

  p.openImagePreview(IMAGES[1]);
  const again = p.body.children[0];
  again.handlers.click({ target: again.children[0] });
  assert.equal(p.body.children.length, 1, 'a click on the picture itself keeps it open');
  again.handlers.click({ target: again });
  assert.equal(p.body.children.length, 0, 'a click outside closes');

  // A gone conversation: nothing to open, but the picture still opens in a tab.
  p.openImagePreview(IMAGES[2]);
  assert.equal(p.body.children[0].find((n) => n.textContent === '↗ Open chat'), null);
  assert.ok(p.body.children[0].find((n) => n.textContent === '⧉ Open in new tab'));
  p.closeImagePreview();
});

test('⧉ opens the picture whole in a new tab, from a tile or the preview, chat or none (D427)', async () => {
  const p = lift({ images: IMAGES, preview: ({ stored }) => ({ ok: true, data: { data: `whole-${stored}`, mediaType: 'image/webp' } }) });
  await p.loadManageImages();
  const tab = (t) => t.find((n) => n.className === 'image-tile-tab');

  // By chat: ⧉ beside ↗, top right; on a gone chat's tile too, alone.
  let all = tiles(p.ids.manageImageList);
  const acts = all[0].find((n) => n.className === 'image-tile-acts');
  assert.deepEqual(acts.children.map((c) => [c.className, c.textContent]), [['image-tile-open', '↗'], ['image-tile-tab', '⧉'], ['image-tile-save', '↓']]);
  assert.equal(tab(all[0]).title, 'Open in new tab');
  assert.equal(tab(all[0]).attrs['aria-label'], 'Open p5.png in a new tab');
  const gone = all[4].find((n) => n.className === 'image-tile-acts');
  assert.deepEqual(gone.children.map((c) => c.textContent), ['⧉', '↓']);

  await tab(all[0]).handlers.click();
  // Read afresh, whole: never the thumbnail.
  assert.deepEqual(p.sent.at(-1), [MSG.DOWNLOAD_PREVIEW, { stored: 'p5' }]);
  assert.deepEqual(p.tabs, [{ data: 'whole-p5', type: 'image/webp' }]);
  await tab(all[4]).handlers.click();
  assert.deepEqual(p.tabs.at(-1), { data: 'whole-p3', type: 'image/webp' });

  // All: the same bare chips, the chat's name beside them (D432; was ↗ Chat ⧉ Tab).
  p.setManageImageView('all');
  all = tiles(p.ids.manageImageList);
  assert.deepEqual(all[1].find((n) => n.className === 'image-tile-acts').children.map((c) => c.textContent), ['↗', '⧉', '↓']);

  // The preview's button: the same, and the preview stays open.
  p.openImagePreview(IMAGES[1]);
  await settle();
  await p.body.children[0].find((n) => n.textContent === '⧉ Open in new tab').handlers.click();
  assert.deepEqual(p.tabs.at(-1), { data: 'whole-p4', type: 'image/webp' });
  assert.equal(p.body.children.length, 1);
  p.closeImagePreview();
  assert.deepEqual(p.notices, []);
});

test('⧉ on a picture that cannot be read says why, and opens nothing (D427)', async () => {
  const p = lift({ images: [IMAGES[0]], preview: () => ({ ok: false, detail: 'No download by that name.' }) });
  await p.loadManageImages();
  await tiles(p.ids.manageImageList)[0].find((n) => n.className === 'image-tile-tab').handlers.click();
  assert.deepEqual(p.tabs, []);
  assert.deepEqual(p.notices, ['Could not open the picture: No download by that name.']);
});

test('a preview that cannot be read says why, where the picture would be', async () => {
  const p = lift({ images: [IMAGES[0]], preview: () => ({ ok: false, detail: 'No download by that name.' }) });
  p.openImagePreview(IMAGES[0]);
  await settle();
  assert.equal(p.body.children[0].find((n) => n.className === 'image-preview-pic image-checker').textContent, 'Could not read it: No download by that name.');
  p.closeImagePreview();
});

test('nothing yet, and nothing found, are said', async () => {
  const empty = lift({ images: [] });
  await empty.loadManageImages();
  assert.equal(empty.ids.manageImageList.textContent, 'No pictures yet. Pictures an image model makes, and pictures sent to a model, appear here.');
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  p.search('nothing like it');
  p.renderManageImages();
  assert.equal(p.ids.manageImageList.textContent, 'No picture matches “nothing like it”.');
});

/* ---------- D428 in the panel ---------- */

const UP = { path: '/h/uploads/up.png', origin: 'uploaded', name: 'holiday.png', model: null, mediaType: 'image/png', bytes: 2048, width: 640, height: 480, at: 6, conversation: LOGO };
const SHOT = { path: '/w/shot.png', origin: 'folder', name: 'shot.png', model: null, mediaType: 'image/png', bytes: 900, width: 300, height: 200, at: 0, conversation: KYOTO };
const MIXED = [UP, ...IMAGES, SHOT];

test('each tile says where its picture came from; one sent to a model is named, not given a model (D428)', async () => {
  const p = lift({ images: MIXED });
  assert.deepEqual(p.manageImageFacts(UP), { tag: 'Uploaded', model: 'holiday.png', size: '640×480 · 4:3 · 2.0 KB' });
  assert.deepEqual(p.manageImageFacts(SHOT), { tag: 'Working folder', model: 'shot.png', size: '300×200 · 3:2 · 900 B' });
  assert.equal(p.manageImageFacts({ ...IMAGES[0], origin: 'nonsense' }).tag, 'Generated', 'one listed before D428 was made');
  await p.loadManageImages();
  p.setManageImageView('all');
  const all = tiles(p.ids.manageImageList);
  assert.deepEqual(all.map((t) => t.dataset.key), ['/h/uploads/up.png', 'p5', 'p4', 'p3', 'p2', 'p1', '/w/shot.png'], 'by path when it has no stored name');
  const tag = (t) => t.find((n) => n.className.startsWith('image-tile-tag'));
  assert.deepEqual(all.map((t) => tag(t).textContent), ['Uploaded', 'Generated', 'Generated', 'Generated', 'Generated', 'Generated', 'Working folder']);
  assert.equal(tag(all[0]).className, 'image-tile-tag is-uploaded');
  assert.equal(tag(all[6]).className, 'image-tile-tag is-folder');
  assert.equal(all[0].find((n) => n.className === 'image-tile-model').title, 'Uploaded · holiday.png');

  // Its picture through the recorded path; a made one through its stored name.
  p.observers.at(-1).show([all[0], all[1]]);
  await settle();
  assert.deepEqual(p.sent.filter(([k]) => k !== MSG.IMAGES), [[MSG.IMAGE_PREVIEW, { path: '/h/uploads/up.png' }], [MSG.DOWNLOAD_PREVIEW, { stored: 'p5' }]]);
  assert.equal(all[0].find((n) => n.tag === 'img').alt, 'holiday.png');

  // The preview and ⧉ read it the same way; its name is said once.
  p.openImagePreview(UP);
  await settle();
  assert.equal(p.body.children[0].find((n) => n.className === 'image-preview-facts').textContent, 'Uploaded · holiday.png · 640×480 · 4:3 · 2.0 KB');
  p.closeImagePreview();
  await all[0].find((n) => n.className === 'image-tile-tab').handlers.click();
  assert.deepEqual(p.sent.at(-1), [MSG.IMAGE_PREVIEW, { path: '/h/uploads/up.png' }]);
  assert.equal(p.tabs.length, 1);
});

test('↓ downloads the picture by a one-use link, under its name, from a tile or the preview; made by stored name, sent by path (D432)', async () => {
  Node.clicked = [];
  const p = lift({ images: MIXED });
  await p.loadManageImages();
  const save = (t) => t.find((n) => n.className === 'image-tile-save');
  const all = tiles(p.ids.manageImageList);
  const made = all.find((t) => t.dataset.key === 'p5');
  assert.equal(save(made).title, 'Download');
  assert.equal(save(made).attrs['aria-label'], 'Download p5.png');
  await save(made).handlers.click();
  assert.deepEqual(p.sent.at(-1), [MSG.DOWNLOAD_LINK, { stored: 'p5' }]);
  assert.deepEqual(Node.clicked.at(-1), { href: 'http://agent/uploads/download/t-p5', download: 'p5.png', target: '_blank', rel: 'noopener' });
  const up = all.find((t) => t.dataset.key === '/h/uploads/up.png');
  await save(up).handlers.click();
  assert.deepEqual(p.sent.at(-1), [MSG.IMAGE_LINK, { path: '/h/uploads/up.png' }]);
  assert.equal(Node.clicked.at(-1).download, 'holiday.png', 'under the name it is known by');

  // The preview's ↓ Download: the same, and the preview stays open.
  p.openImagePreview(SHOT);
  await settle();
  await p.body.children[0].find((n) => n.textContent === '↓ Download').handlers.click();
  assert.deepEqual(p.sent.at(-1), [MSG.IMAGE_LINK, { path: '/w/shot.png' }]);
  assert.equal(p.body.children.length, 1);
  p.closeImagePreview();
  assert.deepEqual(p.notices, []);

  // A link refused: said, nothing clicked.
  Node.clicked = [];
  const no = lift({ images: [IMAGES[0]], link: () => ({ ok: false, detail: 'No download by that name.' }) });
  await no.loadManageImages();
  await save(tiles(no.ids.manageImageList)[0]).handlers.click();
  assert.deepEqual(Node.clicked, []);
  assert.deepEqual(no.notices, ['Could not download p5.png: No download by that name.']);
});

test('a picture past 32 MB is read by its link, for the tile, the preview and ⧉; a dead link is said (D433)', async () => {
  const p = lift({ images: [IMAGES[0]], preview: () => ({ ok: true, data: { mediaType: 'image/webp', bytes: 40 * 1024 * 1024, url: 'http://agent/uploads/download/v-1' } }) });
  await p.loadManageImages();
  const [tile] = tiles(p.ids.manageImageList);
  p.observers.at(-1).show([tile]);
  await settle();
  assert.ok(tile.find((n) => n.tag === 'img'), 'drawn');
  await tile.find((n) => n.className === 'image-tile-tab').handlers.click();
  assert.deepEqual({ ...p.tabs.at(-1) }, { parts: [{ fetchedFrom: 'http://agent/uploads/download/v-1' }], type: 'image/webp' });
  const dead = lift({ images: [IMAGES[0]], preview: () => ({ ok: true, data: { mediaType: 'image/png', url: 'http://agent/gone' } }) });
  await dead.loadManageImages();
  await tiles(dead.ids.manageImageList)[0].find((n) => n.className === 'image-tile-tab').handlers.click();
  assert.deepEqual(dead.notices, ['Could not open the picture: This download link has been used or has expired.']);
});

test('the routes give a picture past 32 MB as a one-use link: made, sent and uploaded (D433)', async (t) => {
  const agent = await startTestAgent();
  const work = mkdtempSync(join(tmpdir(), 'aida-images-big-'));
  t.after(async () => { await agent.close(); rmSync(work, { recursive: true, force: true }); });
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const big = png(16, 16, 33 * 1024 * 1024);
  mkdirSync(join(home, 'downloads'), { recursive: true });
  writeFileSync(join(home, 'downloads', 'huge.png'), big);
  writeFileSync(join(home, 'downloads', 'index.json'), JSON.stringify({ 'huge.png': { name: 'huge.png', at: 1, kind: 'image', mediaType: 'image/png' } }));
  mkdirSync(join(home, 'uploads'), { recursive: true });
  writeFileSync(join(home, 'uploads', 'up.png'), big);
  writeFileSync(join(home, 'uploads', 'index.json'), JSON.stringify({ 'up.png': 'photo.png' }));
  writeFileSync(join(work, 'w.png'), big);
  const w = realpathSync(join(work, 'w.png'));
  writeFileSync(join(home, USED_FILE), JSON.stringify({ [w]: { origin: 'folder', name: 'w.png', at: 2 } }));
  const post = async (path, body) => (await agent.fetch(path, { method: 'POST', headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
  for (const [route, body] of [['/downloads/huge.png/preview'], ['/uploads/up.png/preview'], ['/images/preview', { path: w }]]) {
    const r = await post(route, body);
    assert.equal(r.data, undefined, route);
    assert.equal(r.mediaType, 'image/png', route);
    assert.equal(r.bytes, big.length, route);
    const got = await agent.fetch(r.path);
    assert.equal(got.status, 200, route);
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(big), `${route}: the file whole`);
  }
});

test('the origin filter lists one kind, with the views and search, and says when there is none (D428)', async () => {
  const p = lift({ images: MIXED });
  await p.loadManageImages();
  const keys = () => tiles(p.ids.manageImageList).map((t) => t.dataset.key);
  p.setManageImageOrigin('uploaded');
  assert.deepEqual(keys(), ['/h/uploads/up.png']);
  assert.equal(p.ids.manageImageCount.textContent, '1 of 7');
  assert.equal(p.ids.manageImageOriginUploaded.attrs['aria-selected'], 'true');
  assert.equal(p.ids.manageImageOriginAll.attrs['aria-selected'], 'false');
  assert.ok(p.ids.manageImageOriginUploaded.classList.contains('active'));
  p.setManageImageOrigin('folder');
  assert.deepEqual(keys(), ['/w/shot.png']);
  // By chat groups what the filter leaves.
  assert.deepEqual(heads(p.ids.manageImageList), ['Trip ideas for Kyoto1 picture']);
  p.setManageImageOrigin('generated');
  assert.deepEqual(keys(), ['p5', 'p2', 'p4', 'p1', 'p3']);
  p.search('kyoto');
  p.renderManageImages();
  assert.deepEqual(keys(), ['p4', 'p1']);
  assert.equal(p.ids.manageImageCount.textContent, '2 of 7');
  p.search('');
  p.setManageImageOrigin('all');
  assert.equal(keys().length, 7);
  assert.equal(p.ids.manageImageCount.textContent, '7');
  // The tag is searched too.
  p.search('working folder');
  p.renderManageImages();
  assert.deepEqual(keys(), ['/w/shot.png']);

  const only = lift({ images: IMAGES });
  await only.loadManageImages();
  only.setManageImageOrigin('uploaded');
  assert.equal(only.ids.manageImageList.textContent, 'No uploaded pictures.');
  only.setManageImageOrigin('folder');
  assert.equal(only.ids.manageImageList.textContent, 'No working folder pictures.');
});

test('a thumbnail is the picture made small, as WebP, never larger than it was', async () => {
  const drawn = [];
  const run = (bitmap, dpr = 1) => new Function('createImageBitmap', 'OffscreenCanvas', 'globalThis', `
    ${panelJs.match(/^const IMAGE_THUMB_EDGE = \d+;$/m)[0]}
    ${source('imageThumb')}
    return imageThumb;`)(
    async () => ({ ...bitmap, close() { drawn.push('closed'); } }),
    class {
      constructor(w, h) { drawn.push(['canvas', w, h]); }
      getContext() { return { drawImage: (_b, x, y, w, h) => drawn.push(['draw', x, y, w, h]) }; }
      async convertToBlob(opts) { return { small: true, ...opts }; }
    },
    { devicePixelRatio: dpr },
  );
  assert.deepEqual(await run({ width: 1536, height: 1024 })('blob'), { small: true, type: 'image/webp', quality: 0.85 });
  assert.deepEqual(drawn.slice(0, 2), [['canvas', 256, 171], ['draw', 0, 0, 256, 171]]);
  drawn.length = 0;
  await run({ width: 1024, height: 1536 }, 3)('blob');
  assert.deepEqual(drawn[0], ['canvas', 341, 512], 'twice as sharp at most');
  drawn.length = 0;
  assert.equal(await run({ width: 200, height: 100 })('original'), 'original', 'small already: kept as it is');
  assert.deepEqual(drawn, ['closed']);
});

test('the tab, its views, its search, and leaving it', () => {
  assert.match(panelHtml, /<button class="chat-tab" id="manageTabImages" type="button" aria-selected="false">Image<\/button>/);
  for (const id of ['manageImagesPanel', 'manageImageByChat', 'manageImageAll', 'manageImageSearch', 'manageImageList', 'manageImageCount', 'manageImageRefresh',
    'manageImageOriginAll', 'manageImageOriginUploaded', 'manageImageOriginGenerated', 'manageImageOriginFolder', 'manageImageOriginLayer', 'manageImageDrawboard']) {
    assert.match(panelHtml, new RegExp(`id="${id}"`), id);
  }
  const section = source('setManageSection');
  assert.match(section, /\['images', 'manageTabImages', 'manageImagesPanel'\]/);
  assert.match(section, /if \(name === 'images'\) loadManageImages\(\);\n {2}else if \(left === 'images'\) leaveManageImages\(\);/);
  assert.match(panelJs, /images: 'manageImageSearch'/, 'its search is emptied on leaving, as the other tabs\' are (D412)');
  assert.match(source('clearManageSearch'), /else if \(list === 'images'\) renderManageImages\(\);/);
  assert.match(panelJs, /\['manageImageSearch', 'images'\]/);
  assert.match(panelJs, /\['manageImageRefresh', \(\) => loadManageImages\(\)\]/);
  for (const [id, origin] of [['All', 'all'], ['Uploaded', 'uploaded'], ['Generated', 'generated'], ['Folder', 'folder'], ['Layer', 'layer']]) {
    assert.match(panelJs, new RegExp(`el\\('manageImageOrigin${id}'\\)\\?\\.addEventListener\\('click', \\(\\) => setManageImageOrigin\\('${origin}'\\)\\);`));
  }

  // Square tiles across the width; the picture whole on the checkerboard.
  assert.match(panelCss, /\.image-grid \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(140px, 1fr\)\);/);
  assert.match(panelCss, /\.image-tile \{[^}]*aspect-ratio: 1;/);
  assert.match(panelCss, /\.image-tile-frame img \{[^}]*object-fit: contain;/);
  // ↗ and ⧉ side by side, top right, as chips (D427).
  assert.match(panelCss, /\.image-tile-acts \{ position: absolute; top: 4px; right: 4px; display: flex; gap: 3px; \}/);
  assert.match(panelCss, /\.image-checker \{[^}]*#fff[^}]*conic-gradient\(#ccc 25%, #fff 0 50%, #ccc 0 75%, #fff 0\)/);
});

/* ---------- D440: the drawboard's ---------- */

test('a picture downloaded from a drawboard is tagged Layer, and has a filter of its own (D440)', async () => {
  const BOARDED = { path: '/h/drawboards/c-1/exports/x.png', origin: 'layer', name: 'Poster.png', model: null, mediaType: 'image/png', bytes: 4096, width: 800, height: 600, at: 9, conversation: LOGO };
  const p = lift({ images: [BOARDED, ...MIXED] });
  assert.deepEqual(p.manageImageFacts(BOARDED), { tag: 'Layer', model: 'Poster.png', size: '800×600 · 4:3 · 4.0 KB' });
  await p.loadManageImages();
  p.setManageImageView('all');
  p.setManageImageOrigin('layer');
  const shown = tiles(p.ids.manageImageList);
  assert.deepEqual(shown.map((t) => t.dataset.key), ['/h/drawboards/c-1/exports/x.png']);
  assert.equal(shown[0].find((n) => n.className.startsWith('image-tile-tag')).className, 'image-tile-tag is-layer');
  assert.equal(p.ids.manageImageOriginLayer.attrs['aria-selected'], 'true');
  assert.match(panelCss, /\.image-tile-tag\.is-layer \{/);
});

test('Manage → Image → Drawboard, beside Refresh, opens the agent’s page in a new tab (D440)', async () => {
  assert.match(panelHtml, /id="manageImageDrawboard"[^>]*>Drawboard<\/button>\n\s*<button[^>]*id="manageImageRefresh"/);
  assert.match(panelJs, /el\('manageImageDrawboard'\)\?\.addEventListener\('click', \(\) => openDrawboard\(\)\);/);
  const url = (web) => new Function('document', 'getSettings', 'agentBase', `${source('drawboardUrl')}\nreturn drawboardUrl;`)(
    { documentElement: { dataset: web ? { web: '1' } : {} } },
    async () => ({ port: 8787 }),
    ({ port }) => `http://127.0.0.1:${port}`,
  );
  assert.equal(await url(true)(), '/drawboard', 'the web panel: its own origin');
  assert.equal(await url(true)('c-a1-b2'), '/drawboard?c=c-a1-b2');
  assert.equal(await url(false)(), 'http://127.0.0.1:8787/drawboard', 'the extension: the agent');
});
