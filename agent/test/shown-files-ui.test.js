import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createHandlers } from '../../extension/lib/worker-handlers.js';
import { MSG } from '../../extension/lib/messages.js';
import { utf8Text } from '../../extension/lib/text-encoding.js';

/**
 * The panel's side of `show_files` (D392): a card per file before the reply,
 * read from where the file is; an unloaded card when it cannot be; and the
 * tick that sends a picture, or a file's path line, with the next message.
 * The panel's own functions, lifted and run (D139) over a small DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};
const constLine = (name) => {
  const line = panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0];
  assert.ok(line, `${name} is a one-line const`);
  return line;
};

class Node {
  constructor(tag) {
    Object.assign(this, {
      tag, className: '', title: '', type: '', checked: false, disabled: false, alt: '', src: '', controls: false, preload: '',
      children: [], parent: null, own: '', attrs: {}, handlers: {}, dataset: {},
    });
  }
  // Its own text, then its children's, as the DOM has it after text is set and nodes appended.
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; this.own = String(v); }
  get classList() {
    return {
      add: (c) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); },
      contains: (c) => this.className.split(' ').includes(c),
      remove: (c) => { this.className = this.className.split(' ').filter((x) => x && x !== c).join(' '); },
    };
  }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  prepend(...kids) { for (const k of kids.reverse()) { k.parent = this; this.children.unshift(k); } }
  before(node) {
    const list = this.parent.children;
    node.parent = this.parent;
    list.splice(list.indexOf(this), 0, node);
  }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  is(sel) {
    const classes = this.className.split(/\s+/);
    if (sel === ':scope > .shown-files') return classes.includes('shown-files');
    if (sel === ':scope > .bubble') return classes.includes('bubble');
    throw new Error(`no stand-in for ${sel}`);
  }
  querySelector(sel) {
    if (sel.startsWith(':scope > ')) return this.children.find((c) => c.is(sel)) ?? null;
    return [...this.walk()].find((n) => n.is(sel)) ?? null;
  }
  find(fn) { return [...this.walk()].find(fn) ?? null; }
  all(fn) { return [...this.walk()].filter(fn); }
}

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const b64 = (s) => Buffer.from(s).toString('base64');

/** Replies by path: `{ ok, data }` or `{ ok: false, error, detail }`. */
function lift({ replies = {}, sessionId = 's1', draft = '', fetched = {} } = {}) {
  const sent = [];
  const fetches = [];
  const opened = [];
  const clicked = [];
  const copied = [];
  const nextImage = [];
  const input = { value: draft, dispatchEvent() {} };
  const scope = {
    document: {
      createElement: (tag) => { const n = new Node(tag); if (tag === 'a') n.click = () => clicked.push({ href: n.href, download: n.download }); return n; },
      createTextNode: (text) => Object.assign(new Node('#text'), { own: String(text) }),
    },
    input,
    send: async (kind, payload) => {
      sent.push([kind, payload]);
      if (kind === 'link') return { ok: true, data: { url: `http://agent/uploads/download/t-${sent.length}` } };
      return replies[payload.path] ?? { ok: false, error: 'unloaded', detail: 'It is no longer there: moved or deleted.' };
    },
    MSG: { SHOWN_PREVIEW: 'preview', SHOWN_LINK: 'link' },
    explainReply: (res) => res.detail ?? res.error ?? 'failed',
    utf8Text,
    blobFromBase64: (data, type) => new Blob([Buffer.from(data, 'base64')], { type }),
    // A linked preview's fetch (D433): by URL, from `fetched`.
    fetch: async (url) => {
      fetches.push(url);
      const body = fetched[url];
      if (body === undefined) return { ok: false, status: 404, json: async () => ({ detail: 'This download link has been used or has expired. Press Download again.' }) };
      return { ok: true, status: 200, blob: async () => new Blob([body]) };
    },
    URL: { createObjectURL: (blob) => `blob:${blob.type}` },
    openBlob: (blob) => opened.push(blob),
    notice: () => {},
    flash: (b, text) => { b.textContent = text; },
    copyText: async (text) => { copied.push(text); return true; },
    formatBytes: (n) => `${n} B`,
    setImageForNext: async (file, on, read, key) => { nextImage.push({ name: file.name, on, key, read: await read() }); return true; },
    Event: class { constructor(type) { this.type = type; } },
    Blob,
  };
  const code = [
    'let attachedTabsContext = [];',
    `let session = { id: ${JSON.stringify(sessionId)} };`,
    constLine('SHOWN_TEXT_LINES'),
    constLine('SHOWN_TEXT_CHARS'),
    constLine('PREVIEW_INLINE_BYTES'),
    'const shownReads = new Map();',
    panelJs.match(/^const NAMED_RATIOS = .*$/m)[0],
    ...['ratioWords', 'pictureShape', 'fileReference', 'previewBlob', 'previewCarries', 'shownBlob', 'addShownFiles', 'shownFacts', 'extOf', 'shownCard', 'describeControl'].map(source),
    'return { addShownFiles, shownCard, shownFacts };',
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  const wrap = new Node('div');
  const group = Object.assign(new Node('details'), { className: 'tool-group' });
  const bubble = Object.assign(new Node('div'), { className: 'bubble' });
  wrap.append(group, bubble);
  return { ...api, wrap, input, sent, opened, clicked, copied, nextImage, fetches };
}

const file = (over = {}) => ({ path: '/work/notes.md', real: '/work/notes.md', name: 'notes.md', kind: 'text', mediaType: 'text/plain', bytes: 40, at: 1, ...over });
const ok = (kind, mediaType, text) => ({ ok: true, data: { kind, mediaType, data: b64(text), bytes: text.length } });
const button = (card, label) => card.find((n) => n.tag === 'button' && n.textContent === label);
const bodyOf = (card) => card.find((n) => n.className === 'shown-body');

test('shown files sit before the reply, once each however often drawn, under their note', async () => {
  const h = lift({ replies: { '/work/notes.md': ok('text', 'text/plain', 'hi') } });
  const shown = { note: 'Your notes', files: [file(), file({ path: '/work/b.md', name: 'b.md' })] };
  h.addShownFiles(h.wrap, shown);
  h.addShownFiles(h.wrap, shown);
  assert.deepEqual(h.wrap.children.map((c) => c.className), ['tool-group', 'shown-files', 'bubble']);
  const strip = h.wrap.children[1];
  assert.deepEqual(strip.children.map((c) => c.className.split(' ')[0]), ['shown-note', 'shown-file', 'shown-file']);
  assert.equal(strip.children[0].textContent, 'Your notes');
  await settle();
  assert.deepEqual(h.sent.map(([kind, p]) => [kind, p.id, p.path]), [['preview', 's1', '/work/notes.md'], ['preview', 's1', '/work/b.md']],
    'read from the agent by conversation and path, once each');
});

test('a picture is drawn and opens whole; text shows its first 200 lines, Open has the rest; never as markup', async () => {
  const many = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join('\n');
  const h = lift({
    replies: {
      '/work/chart.png': ok('image', 'image/png', 'PNGBYTES'),
      '/work/log.txt': ok('text', 'text/plain', many),
      '/work/page.html': ok('text', 'text/plain', '<script>alert(1)</script>'),
    },
  });
  const pic = h.shownCard(file({ path: '/work/chart.png', name: 'chart.png', kind: 'image' }), 's1');
  const log = h.shownCard(file({ path: '/work/log.txt', name: 'log.txt' }), 's1');
  const page = h.shownCard(file({ path: '/work/page.html', name: 'page.html' }), 's1');
  await settle();

  const img = pic.find((n) => n.tag === 'img');
  assert.equal(img.src, 'blob:image/png');
  await pic.find((n) => n.className === 'shown-frame').handlers.click();
  assert.equal(h.opened[0].type, 'image/png');

  const pre = log.find((n) => n.tag === 'pre');
  assert.equal(pre.textContent.split('\n').length, 200);
  assert.equal(pre.textContent.split('\n').at(-1), 'line 200');
  assert.match(log.find((n) => n.className === 'shown-more').textContent, /^The first 200 of 250 lines/);
  await button(log, 'Open').handlers.click();
  assert.equal(h.opened.at(-1).type, 'text/plain;charset=utf-8');
  assert.equal(await h.opened.at(-1).text(), many, 'Open has all of it');

  assert.equal(page.find((n) => n.tag === 'pre').textContent, '<script>alert(1)</script>', 'set as text');
  assert.equal(page.find((n) => n.className === 'shown-more'), null, 'all of it fits');
  assert.deepEqual(log.find((n) => n.className === 'shown-acts').children.map((b) => b.textContent), ['Download', 'Open', 'Copy path']);
});

test('a PDF has Open; audio and video play; each can be downloaded from where it is', async () => {
  const h = lift({
    replies: {
      '/w/r.pdf': ok('pdf', 'application/pdf', '%PDF-1.7'),
      '/w/s.mp3': ok('audio', 'audio/mpeg', 'ID3'),
      '/w/v.mp4': ok('video', 'video/mp4', 'ftyp'),
    },
  });
  const pdf = h.shownCard(file({ path: '/w/r.pdf', name: 'r.pdf', kind: 'pdf' }), 's1');
  const song = h.shownCard(file({ path: '/w/s.mp3', name: 's.mp3', kind: 'audio' }), 's1');
  const film = h.shownCard(file({ path: '/w/v.mp4', name: 'v.mp4', kind: 'video' }), 's1');
  await settle();
  await button(pdf, 'Open').handlers.click();
  assert.equal(h.opened[0].type, 'application/pdf');
  const audio = song.find((n) => n.tag === 'audio');
  assert.deepEqual([audio.controls, audio.src], [true, 'blob:audio/mpeg']);
  assert.equal(film.find((n) => n.tag === 'video').src, 'blob:video/mp4');
  await button(film, 'Download').handlers.click();
  assert.deepEqual(h.sent.at(-1), ['link', { id: 's1', path: '/w/v.mp4' }]);
  assert.deepEqual(h.clicked, [{ href: 'http://agent/uploads/download/t-4', download: 'v.mp4' }]);
});

test('past 32 MB: behind its eye even live, with its size; pressed, fetched by its link and shown (D433)', async () => {
  const MB = 1024 * 1024;
  const h = lift({
    replies: {
      '/w/big.png': { ok: true, data: { name: 'big.png', kind: 'image', mediaType: 'image/png', bytes: 40 * MB, url: 'http://agent/uploads/download/v-1' } },
      '/w/late.png': { ok: true, data: { name: 'late.png', kind: 'image', mediaType: 'image/png', bytes: 40 * MB, url: 'http://agent/uploads/download/v-2' } },
    },
    fetched: { 'http://agent/uploads/download/v-1': 'PNG-BYTES' },
  });
  const big = h.shownCard(file({ path: '/w/big.png', name: 'big.png', kind: 'image', bytes: 40 * MB }), 's1');
  await settle();
  assert.equal(h.sent.length, 0, 'nothing read, live as it is');
  const eye = big.find((n) => n.className === 'shown-cover');
  assert.equal(eye.textContent, '👁 Show preview · 41943040 B');
  await eye.handlers.click();
  await settle();
  assert.deepEqual(h.fetches, ['http://agent/uploads/download/v-1']);
  assert.equal(big.find((n) => n.tag === 'img').src, 'blob:image/png', 'typed as the agent said');
  // A link that fails: said on the card, and Refresh asks again.
  const late = h.shownCard(file({ path: '/w/late.png', name: 'late.png', kind: 'image', bytes: 40 * MB }), 's1');
  await late.find((n) => n.className === 'shown-cover').handlers.click();
  await settle();
  assert.ok(late.classList.contains('is-unloaded'));
  assert.match(bodyOf(late).textContent, /This download link has been used or has expired/);
  // One just under: read at once, inline, as before.
  const h2 = lift({ replies: { '/w/ok.png': { ok: true, data: { name: 'ok.png', kind: 'image', mediaType: 'image/png', bytes: 32 * MB, data: b64('x') } } } });
  h2.shownCard(file({ path: '/w/ok.png', name: 'ok.png', kind: 'image', bytes: 32 * MB }), 's1');
  await settle();
  assert.equal(h2.sent.length, 1);
});

test('no view: said, with Download; moved or deleted: an empty, unloaded card', async () => {
  const h = lift({
    replies: {
      '/w/blob.bin': { ok: false, error: 'not_previewable', detail: 'no view' },
    },
  });
  const bin = h.shownCard(file({ path: '/w/blob.bin', name: 'blob.bin', kind: 'file' }), 's1');
  const gone = h.shownCard(file({ path: '/w/gone.png', name: 'gone.png', kind: 'image' }), 's1');
  await settle();
  assert.equal(bodyOf(bin).textContent, 'No view for this kind of file.');
  assert.ok(button(bin, 'Download'));

  assert.ok(gone.classList.contains('is-unloaded'));
  assert.equal(bodyOf(gone).textContent, 'Not available — It is no longer there: moved or deleted.');
  assert.equal(gone.find((n) => n.tag === 'input').disabled, true, 'nothing to send');
  assert.equal(gone.find((n) => n.tag === 'img'), null);
  assert.deepEqual(gone.find((n) => n.className === 'shown-acts').children.map((b) => b.textContent), ['Refresh', 'Copy path']);
  assert.equal(gone.find((n) => n.className === 'shown-name').textContent, 'gone.png', 'still named');

  // Asked again on the next draw: a file put back shows again.
  h.shownCard(file({ path: '/w/gone.png', name: 'gone.png', kind: 'image' }), 's1');
  await settle();
  assert.equal(h.sent.filter(([, p]) => p.path === '/w/gone.png').length, 2);
  // No view is not a failed read: no Refresh.
  assert.equal(button(bin, 'Refresh'), null);
});

test('a failed read offers Refresh, which reads again: put back, it shows; still gone, unloaded again', async () => {
  const replies = {};
  const h = lift({ replies });
  const card = h.shownCard(file({ path: '/w/c.png', name: 'c.png', kind: 'image' }), 's1');
  await settle();
  assert.ok(card.classList.contains('is-unloaded'));
  await button(card, 'Refresh').handlers.click();
  await settle();
  assert.equal(h.sent.length, 2, 'read again');
  assert.ok(card.classList.contains('is-unloaded'), 'still gone');
  assert.equal(card.find((n) => n.className === 'shown-acts').children.filter((b) => b.textContent === 'Refresh').length, 1, 'one Refresh, not two');

  replies['/w/c.png'] = ok('image', 'image/png', 'PNG');
  await button(card, 'Refresh').handlers.click();
  await settle();
  assert.equal(card.classList.contains('is-unloaded'), false);
  assert.equal(card.find((n) => n.tag === 'input').disabled, false, 'can be ticked again');
  assert.equal(card.find((n) => n.tag === 'img').src, 'blob:image/png');
  assert.equal(bodyOf(card).textContent.includes('Not available'), false);
  assert.equal(button(card, 'Refresh'), null);
  assert.ok(button(card, 'Download'));
});

test('the tick: a picture goes with the next message as a picture; any other file as its path line', async () => {
  const h = lift({ replies: { '/w/chart.png': ok('image', 'image/png', 'PNG'), '/w/notes.md': ok('text', 'text/plain', 'x') }, draft: 'my question' });
  const pic = h.shownCard(file({ path: '/w/chart.png', name: 'chart.png', kind: 'image', bytes: 3 }), 's1');
  const notes = h.shownCard(file({ path: '/w/notes.md', name: 'notes.md', bytes: 40 }), 's1');
  await settle();
  assert.equal(pic.find((n) => n.className === 'shown-tick').textContent, 'Let model see');

  const picBox = pic.find((n) => n.tag === 'input');
  picBox.checked = true;
  await picBox.handlers.change();
  assert.equal(h.nextImage[0].key, 'shown:/w/chart.png');
  assert.equal(h.nextImage[0].read.blob.type, 'image/png', 'read from where it is');

  const box = notes.find((n) => n.tag === 'input');
  assert.equal(box.checked, false, 'not sent unless ticked');
  box.checked = true;
  await box.handlers.change();
  assert.match(h.input.value, /^File on this machine: \/w\/notes\.md \(notes\.md\) · 40 B · \.md — read it with a shell command/);
  assert.match(h.input.value, /\n\nmy question$/);
  assert.equal(notes.dataset.line, h.input.value.split('\n\n')[0]);
  box.checked = false;
  await box.handlers.change();
  assert.equal(h.input.value, 'my question', 'unticked, the line goes');
});

test('after sending, a shown file\'s tick follows the draft and the attachments', () => {
  const card = (kind, path, line) => {
    const c = Object.assign(new Node('div'), { className: 'shown-file' });
    c.dataset = { kind, tick: `shown:${path}`, ...(line ? { line } : {}) };
    const label = Object.assign(new Node('label'), { className: 'shown-tick' });
    const box = Object.assign(new Node('input'), { checked: true });
    label.append(box);
    c.append(label);
    return { c, box };
  };
  const pic = card('image', '/w/a.png');
  const doc = card('text', '/w/n.md', 'File on this machine: /w/n.md');
  const all = [pic.c, doc.c];
  const input = { value: 'a question' };
  const sync = new Function('document', 'input', 'attachedTabsContext', `${source('syncMadeImageTicks')}\nreturn syncMadeImageTicks;`)(
    { querySelectorAll: (sel) => (sel === '.shown-file' ? all : []) }, input, [],
  );
  for (const c of all) c.querySelector = (sel) => (sel === '.shown-tick input' ? c.find((n) => n.tag === 'input') : null);
  sync();
  assert.deepEqual([pic.box.checked, doc.box.checked], [false, false], 'sent: neither is waiting any more');
  input.value = 'File on this machine: /w/n.md\n\nagain';
  sync();
  assert.equal(doc.box.checked, true);
});

test('drawn again (a reload): each preview waits behind an eye, read only when pressed', async () => {
  const h = lift({ replies: { '/w/chart.png': ok('image', 'image/png', 'PNG'), '/w/notes.md': ok('text', 'text/plain', 'hi') } });
  const shown = { files: [file({ path: '/w/chart.png', name: 'chart.png', kind: 'image' }), file({ path: '/w/notes.md' }), file({ path: '/w/a.zip', name: 'a.zip', kind: 'file' })] };
  h.addShownFiles(h.wrap, shown, { covered: true });
  await settle();
  assert.equal(h.sent.length, 0, 'nothing read on a reload');
  const [pic, notes, zip] = h.wrap.children[1].children;
  const eye = pic.find((n) => n.className === 'shown-cover');
  assert.equal(eye.textContent, '👁 Show preview');
  assert.match(eye.attrs['aria-label'], /Nothing is read until you press this/);
  assert.equal(pic.find((n) => n.tag === 'img'), null);
  assert.ok(notes.find((n) => n.className === 'shown-cover'));
  assert.equal(button(pic, 'Download'), null, 'offered once it is read');
  assert.equal(pic.classList.contains('is-unloaded'), false, 'covered, not unloaded');

  // No view to cover: Download at once, still without a read.
  assert.equal(zip.find((n) => n.className === 'shown-cover'), null);
  assert.equal(bodyOf(zip).textContent, 'No view for this kind of file.');
  assert.ok(button(zip, 'Download'));
  assert.equal(h.sent.length, 0);

  await eye.handlers.click();
  await settle();
  assert.deepEqual(h.sent.map(([kind, p]) => [kind, p.path]), [['preview', '/w/chart.png']], 'only the one pressed');
  assert.equal(pic.find((n) => n.className === 'shown-cover'), null, 'the eye goes');
  assert.equal(pic.find((n) => n.tag === 'img').src, 'blob:image/png');
  assert.ok(button(pic, 'Download'));
  assert.ok(notes.find((n) => n.className === 'shown-cover'), 'the others stay covered');

  // Already read in this panel: drawn again, shown without the eye, not read twice.
  const again = h.shownCard(shown.files[0], 's1', { covered: true });
  await settle();
  assert.equal(again.find((n) => n.className === 'shown-cover'), null);
  assert.ok(again.find((n) => n.tag === 'img'));
  assert.equal(h.sent.length, 1);

  // A covered file that went away is unloaded once pressed, with Refresh.
  const gone = h.shownCard(file({ path: '/w/gone.png', name: 'gone.png', kind: 'image' }), 's1', { covered: true });
  await gone.find((n) => n.className === 'shown-cover').handlers.click();
  await settle();
  assert.ok(gone.classList.contains('is-unloaded'));
  assert.ok(button(gone, 'Refresh'));
});

test('with no conversation open there is nothing to read: unloaded', () => {
  const h = lift();
  const card = h.shownCard(file(), null);
  assert.ok(card.classList.contains('is-unloaded'));
  assert.equal(h.sent.length, 0);
  assert.equal(button(card, 'Refresh'), null, 'nothing a read again could reach');
});

test('wired: drawn live, on joining a turn, on a reread; kept with its run; handlers, Tools row and styles', () => {
  const condenseRun = new Function('condense', `${source('condenseRun')}\nreturn condenseRun;`)((t) => ({ text: t }));
  const shown = { files: [file()] };
  assert.deepEqual(condenseRun({ jobId: 'h-1', command: 'show_files {}', shown }).shown, shown);
  assert.equal(condenseRun({ jobId: 'h-1', command: 'x', shown: { files: [] } }).shown, undefined);
  const live = panelJs.slice(panelJs.indexOf("      case 'tool_finished': {"), panelJs.indexOf("      case 'tool_finished': {") + 6000);
  assert.match(live, /if \(event\.shown\?\.files\?\.length\) \{\s+run\.shown = event\.shown;\s+addShownFiles\(first\.wrap, event\.shown\);/, 'live: loaded at once');
  assert.match(source('drawRuns'), /for \(const run of runs\) if \(run\.shown\?\.files\?\.length\) addShownFiles\(t\.wrap, run\.shown, \{ covered: true \}\);/);
  assert.match(panelJs, /const shownFiles = run\.shown \?\? kept\?\.shown;\s+if \(shownFiles\?\.files\?\.length\) \{\s+runFor\(run\.jobId\)\.shown = shownFiles;\s+addShownFiles\(first\.wrap, shownFiles, \{ covered: true \}\);/);
  assert.match(source('syncMadeImageTicks'), /for \(const card of document\.querySelectorAll\('\.shown-file'\)\)/);
  assert.match(source('setImageForNext'), /^async function setImageForNext\(image, on, read = madeImageBlob, key = image\.stored\)/);
  for (const kind of [MSG.SHOWN_PREVIEW, MSG.SHOWN_LINK]) assert.equal(typeof createHandlers()[kind], 'function', kind);
  assert.match(panelJs, /host\.append\(packToolRow\(\)\);\n  host\.append\(showToolRow\(\)\);/);
  assert.match(source('showToolRow'), /box\.disabled = true;\s+box\.checked = media\?\.show\?\.offered === true;/);
  assert.match(panelCss, /\.shown-file\.is-unloaded \{[^}]*border-style: dashed/);
  assert.match(panelCss, /\.shown-text \{[^}]*white-space: pre/);
  assert.match(panelCss, /\.shown-cover \{[^}]*cursor: pointer/);
});

test('a shown card stays inside the chat and its foot is one line tall (D397)', () => {
  // A long line scrolls inside the card; the card is never wider than the turn.
  assert.match(panelCss, /\.shown-files \{[^}]*max-width: 100%;[^}]*min-width: 0/);
  assert.match(panelCss, /\.shown-file \{[^}]*max-width: 100%/);
  assert.match(panelCss, /\.shown-text \{[^}]*max-width: 100%;[^}]*overflow: auto/);
  // ui.css makes every label a block with a margin, and every input 100% wide and padded.
  assert.match(panelCss, /\.shown-tick \{[^}]*display: inline-flex;[^}]*gap: 4px;[^}]*margin: 0;[^}]*white-space: nowrap/);
  assert.match(panelCss, /\.shown-tick input \{ width: auto; margin: 0; padding: 0; \}/);
  assert.match(panelCss, /\.shown-foot \{[^}]*gap: 0 8px;[^}]*line-height: 1\.3/);
});

test('a shown picture\'s facts say its size and shape; one shown before that was kept is measured when drawn (D417)', async () => {
  const h = lift({ replies: { '/work/old.png': ok('image', 'image/png', 'PNGDATA') } });
  assert.equal(h.shownFacts(file({ name: 'chart.png', kind: 'image', bytes: 2048, width: 1920, height: 1080 })), 'image · 1920×1080 · 16:9 · 2048 B');
  assert.equal(h.shownFacts(file()), 'text · 40 B', 'not a picture: no shape');
  const card = h.shownCard(file({ path: '/work/old.png', name: 'old.png', kind: 'image', bytes: 2048 }), 's1');
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  const facts = card.find((n) => n.className === 'shown-facts');
  assert.equal(facts.textContent, 'image · 2048 B');
  const img = card.find((n) => n.tag === 'img');
  Object.assign(img, { naturalWidth: 816, naturalHeight: 1024 });
  img.handlers.load();
  assert.equal(facts.textContent, 'image · 816×1024 · ≈4:5 · 2048 B');
});

test('a picture the model asked to see says "Sent for 1 turn" on its card; one it did not, nothing (D418, D431)', () => {
  const h = lift();
  const seen = h.shownCard(file({ path: '/work/p.png', name: 'p.png', kind: 'image', seen: true }), 's1');
  assert.equal(seen.className, 'shown-file is-seen');
  const mark = seen.find((n) => n.className === 'shown-seen');
  assert.equal(mark.textContent, 'Sent for 1 turn', 'what lasts, not "Model saw it", which read as if it still had it');
  assert.equal(mark.title, 'Sent to the model with this tool call, for that turn only. Later turns have just its path; ask again, or tick Let model see, to send it again.');
  const plain = h.shownCard(file({ path: '/work/q.png', name: 'q.png', kind: 'image' }), 's1');
  assert.equal(plain.find((n) => n.className === 'shown-seen'), null);
  assert.equal(plain.className, 'shown-file');
});
