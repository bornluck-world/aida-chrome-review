import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { readDownloads } from '../src/downloads.js';
import { makeImage } from '../src/chat/images.js';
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
    stored: 'old.png', name: 'old one.png', model: 'gpt-image-1', mediaType: 'image/png', bytes: 4,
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

test('the worker asks the agent for /images', () => {
  assert.equal(typeof createHandlers()[MSG.IMAGES], 'function', 'MSG.IMAGES is handled');
  const worker = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(worker, /\[MSG\.IMAGES\]: \(\) => agent\.listImages\(\),/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /export async function listImages\(\) \{\n {2}return request\('\/images'\);/);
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
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return [...this.walk()].filter((n) => n.className.split(' ').includes(cls)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
  all(fn) { return [...this.walk()].filter(fn); }
}

const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };

function lift({ images = [], preview = null } = {}) {
  const ids = {};
  for (const id of ['manageImageList', 'manageImageCount', 'manageImagesPanel', 'manageImageByChat', 'manageImageAll']) ids[id] = new Node('div');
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
      if (kind === MSG.DOWNLOAD_PREVIEW) return preview ? preview(payload) : { ok: true, data: { data: 'AAAA', mediaType: 'image/png' } };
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
    'let manageImages = []; let manageImageView = "bychat"; let manageImageThumbs = new Map(); let manageImageObserver = null; let imagePreview = null;',
    panelJs.match(/^const IMAGE_THUMB_EDGE = \d+;$/m)[0],
    panelJs.match(/^const NAMED_RATIOS = .*$/m)[0],
    ...['manageMatches', 'manageShown', 'manageCount', 'formatBytes', 'ratioWords', 'pictureShape',
      'manageImageFields', 'manageImageGroups', 'manageImageFacts', 'loadManageImages', 'leaveManageImages', 'forgetManageImageThumbs',
      'setManageImageView', 'renderManageImages', 'manageImageGroupHead', 'manageImageGrid', 'manageImageTile', 'watchManageImageTiles',
      'showManageImageThumb', 'readManageImage', 'readManageImageThumb', 'openManageImageTab', 'openImagePreview', 'closeImagePreview'].map(source),
    `return {
      loadManageImages, leaveManageImages, setManageImageView, renderManageImages, manageImageGroups, manageImageFacts, openImagePreview, closeImagePreview,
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
  assert.deepEqual(tiles(list).map((t) => t.dataset.stored), ['p5', 'p2', 'p4', 'p1', 'p3']);
  assert.equal(p.ids.manageImageCount.textContent, '5');
  // No chat name on a tile here: the heading says it. ↗ alone, top right.
  assert.equal(list.find((n) => n.className === 'image-tile-chat'), null);
  assert.equal(tiles(list)[0].find((n) => n.className === 'image-tile-open').textContent, '↗');
  assert.equal(tiles(list)[4].find((n) => n.className === 'image-tile-open'), null, 'nothing to open for a gone chat');

  // The heading opens its chat.
  list.find((n) => n.className === 'linky manage-group-title' && n.textContent === 'Logo').handlers.click();
  assert.deepEqual(p.opened, [['s-l', 'conversation']]);
});

test('All: every picture newest first, each tile naming its chat top left and ↗ Chat top right', async () => {
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  p.setManageImageView('all');
  const list = p.ids.manageImageList;
  assert.deepEqual(heads(list), []);
  assert.deepEqual(tiles(list).map((t) => t.dataset.stored), ['p5', 'p4', 'p3', 'p2', 'p1']);
  const names = tiles(list).map((t) => t.find((n) => n.className === 'image-tile-chat'));
  assert.deepEqual(names.map((n) => n.textContent), ['Logo', 'Trip ideas for Kyoto', 'No conversation', 'Logo', 'Trip ideas for Kyoto']);
  assert.equal(names[1].title, 'Trip ideas for Kyoto', 'the whole name on hover, as it may be cut short');
  const open = tiles(list)[1].find((n) => n.className === 'image-tile-open');
  assert.equal(open.textContent, '↗ Chat');
  assert.equal(open.title, 'Open chat');
  open.handlers.click();
  assert.deepEqual(p.opened, [['s-k', 'conversation']]);
  assert.equal(p.ids.manageImageAll.attrs['aria-selected'], 'true');
  assert.equal(p.ids.manageImageByChat.attrs['aria-selected'], 'false');
});

test('the strip under each tile: the model, then w×h · ratio · size; no size when none was kept', async () => {
  const p = lift({ images: IMAGES });
  assert.deepEqual(p.manageImageFacts(IMAGES[0]), { model: 'gpt-image-1', size: '1536×1024 · 3:2 · 1.8 MB' });
  assert.deepEqual(p.manageImageFacts(IMAGES[1]), { model: 'gemini-3-pro-image', size: '1024×1536 · 2:3 · 1.8 MB' });
  assert.deepEqual(p.manageImageFacts(IMAGES[3]), { model: 'gpt-image-1', size: '900 B' });
  assert.equal(p.manageImageFacts({ ...IMAGES[0], model: null }).model, 'Image model');

  await p.loadManageImages();
  const tile = tiles(p.ids.manageImageList)[0];
  // The square is the picture's area above, and the strip under it.
  assert.deepEqual(tile.children.map((c) => c.className), ['image-tile-pic image-checker', 'image-tile-strip']);
  assert.equal(tile.children[1].tag, 'figcaption');
  assert.deepEqual(tile.children[1].children.map((c) => c.textContent), ['gpt-image-1', '1536×1024 · 3:2 · 1.8 MB']);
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
  assert.deepEqual(top.children.map((c) => c.textContent), ['Trip ideas for Kyoto', '↗ Open chat', '⧉ Open in new tab', '✕']);
  assert.equal(shade.find((n) => n.className === 'image-preview-facts').textContent, 'gemini-3-pro-image · 1024×1536 · 2:3 · 1.8 MB · p4.png');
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
  assert.deepEqual(acts.children.map((c) => [c.className, c.textContent]), [['image-tile-open', '↗'], ['image-tile-tab', '⧉']]);
  assert.equal(tab(all[0]).title, 'Open in new tab');
  assert.equal(tab(all[0]).attrs['aria-label'], 'Open p5.png in a new tab');
  const gone = all[4].find((n) => n.className === 'image-tile-acts');
  assert.deepEqual(gone.children.map((c) => c.textContent), ['⧉']);

  await tab(all[0]).handlers.click();
  // Read afresh, whole: never the thumbnail.
  assert.deepEqual(p.sent.at(-1), [MSG.DOWNLOAD_PREVIEW, { stored: 'p5' }]);
  assert.deepEqual(p.tabs, [{ data: 'whole-p5', type: 'image/webp' }]);
  await tab(all[4]).handlers.click();
  assert.deepEqual(p.tabs.at(-1), { data: 'whole-p3', type: 'image/webp' });

  // All: ↗ Chat and ⧉ Tab.
  p.setManageImageView('all');
  all = tiles(p.ids.manageImageList);
  assert.deepEqual(all[1].find((n) => n.className === 'image-tile-acts').children.map((c) => c.textContent), ['↗ Chat', '⧉ Tab']);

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
  assert.equal(empty.ids.manageImageList.textContent, 'No pictures yet. Pictures an image model makes in a chat appear here.');
  const p = lift({ images: IMAGES });
  await p.loadManageImages();
  p.search('nothing like it');
  p.renderManageImages();
  assert.equal(p.ids.manageImageList.textContent, 'No picture matches “nothing like it”.');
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
  for (const id of ['manageImagesPanel', 'manageImageByChat', 'manageImageAll', 'manageImageSearch', 'manageImageList', 'manageImageCount', 'manageImageRefresh']) {
    assert.match(panelHtml, new RegExp(`id="${id}"`), id);
  }
  const section = source('setManageSection');
  assert.match(section, /\['images', 'manageTabImages', 'manageImagesPanel'\]/);
  assert.match(section, /if \(name === 'images'\) loadManageImages\(\);\n {2}else if \(left === 'images'\) leaveManageImages\(\);/);
  assert.match(panelJs, /images: 'manageImageSearch'/, 'its search is emptied on leaving, as the other tabs\' are (D412)');
  assert.match(source('clearManageSearch'), /else if \(list === 'images'\) renderManageImages\(\);/);
  assert.match(panelJs, /\['manageImageSearch', 'images'\]/);
  assert.match(panelJs, /\['manageImageRefresh', \(\) => loadManageImages\(\)\]/);

  // Square tiles across the width; the picture whole on the checkerboard.
  assert.match(panelCss, /\.image-grid \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(140px, 1fr\)\);/);
  assert.match(panelCss, /\.image-tile \{[^}]*aspect-ratio: 1;/);
  assert.match(panelCss, /\.image-tile-frame img \{[^}]*object-fit: contain;/);
  // ↗ and ⧉ side by side, top right, as chips (D427).
  assert.match(panelCss, /\.image-tile-acts \{ position: absolute; top: 4px; right: 4px; display: flex; gap: 3px; \}/);
  assert.match(panelCss, /\.image-checker \{[^}]*#fff[^}]*conic-gradient\(#ccc 25%, #fff 0 50%, #ccc 0 75%, #fff 0\)/);
});
