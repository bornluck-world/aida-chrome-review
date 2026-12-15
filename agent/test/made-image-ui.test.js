import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The panel's side of `generate_image` (D378): the picture beside the turn's
 * box, and the tick that shows it to the model with the next message only.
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

class Node {
  constructor(tag) {
    Object.assign(this, {
      tag, className: '', title: '', type: '', checked: false, disabled: false, alt: '', src: '',
      children: [], parent: null, own: '', attrs: {}, handlers: {}, dataset: {},
    });
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = String(v); }
  get classList() { return { add: (c) => { this.className = `${this.className} ${c}`.trim(); } }; }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  before(node) {
    const list = this.parent.children;
    node.parent = this.parent;
    list.splice(list.indexOf(this), 0, node);
  }
  replaceWith(node) {
    const list = this.parent.children;
    node.parent = this.parent;
    list.splice(list.indexOf(this), 1, node);
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  is(sel) {
    const classes = this.className.split(/\s+/);
    if (sel === ':scope > .made-images') return classes.includes('made-images');
    if (sel === ':scope > .made-packs') return classes.includes('made-packs');
    if (sel === ':scope > .bubble') return classes.includes('bubble');
    if (sel === '.made-image') return classes.includes('made-image');
    if (sel === '.made-image-tick input') return this.tag === 'input' && this.parent?.className === 'made-image-tick';
    if (sel === '.shown-file') return classes.includes('shown-file');
    if (sel === '.shown-tick input') return this.tag === 'input' && this.parent?.className === 'shown-tick';
    throw new Error(`no stand-in for ${sel}`);
  }
  querySelector(sel) {
    if (sel.startsWith(':scope > ')) return this.children.find((c) => c.is(sel)) ?? null;
    return [...this.walk()].find((n) => n.is(sel)) ?? null;
  }
  querySelectorAll(sel) { return [...this.walk()].filter((n) => n.is(sel)); }
}

const IMAGE = { stored: '20261111-a.png', path: '/home/.aida/uploads/20261111-a.png', name: 'a-robot.png', mediaType: 'image/png', bytes: 2048, model: 'gpt-image-2' };

function lift({ preview = { ok: true, data: { data: 'iVBORw0KGgo=', mediaType: 'image/png' } } } = {}) {
  const body = new Node('body');
  const document = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => Object.assign(new Node('#text'), { own: String(text) }),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const input = { value: '', dispatchEvent() {} };
  const sent = [];
  const notices = [];
  const saved = [];
  const objects = [];
  const opened = [];
  const scope = {
    document,
    input,
    send: async (kind, payload) => { sent.push([kind, payload]); return preview; },
    MSG: { UPLOAD_PREVIEW: 'preview', DOWNLOAD_PREVIEW: 'downloadPreview' },
    explainReply: (res) => res.error ?? 'failed',
    blobFromBase64: (data, type) => ({ blob: true, data, type }),
    URL: { createObjectURL: (blob) => { objects.push(blob); return 'blob:made'; } },
    openBlob: (blob) => opened.push(blob),
    downloadManageFile: (file) => saved.push(['upload', file]),
    downloadPack: (file) => saved.push(['download', file]),
    formatBytes: (n) => `${n} B`,
    notice: (text) => notices.push(text),
    prepareImage: async (blob, name) => ({ image: true, name, mediaType: 'image/png', data: 'AAAA', bytes: 4 }),
    Event: class { constructor(type) { this.type = type; } },
    // The side panel, not the chat inside the drawboard (D630).
    EMBED_BOARD: false,
    tellBoard: () => {},
  };
  const code = [
    'let attachedTabsContext = [];',
    'const updateAttachmentUI = () => { syncMadeImageTicks(); };',
    panelJs.match(/^const NAMED_RATIOS = .*$/m)[0],
    ...['ratioWords', 'pictureShape', 'imageReference', 'madeImageInDownloads', 'previewBlob', 'previewCarries', 'madeImageBlob', 'madeImageStrip', 'addMadeImage', 'madeImageFigure', 'setImageForNext', 'syncMadeImageTicks'].map(source),
    'const madeImageReads = new Map();',
    `return {
      addMadeImage, setImageForNext, syncMadeImageTicks, ratioWords, pictureShape,
      get attached() { return attachedTabsContext; },
      spend() { attachedTabsContext = attachedTabsContext.filter((i) => !i.image); updateAttachmentUI(); },
    };`,
  ].join('\n');
  const api = new Function(...Object.keys(scope), code)(...Object.values(scope));
  const wrap = new Node('div');
  const group = Object.assign(new Node('details'), { className: 'tool-group' });
  const bubble = Object.assign(new Node('div'), { className: 'bubble' });
  wrap.append(group, bubble);
  body.append(wrap);
  // Assigned, not spread: a spread would read the `attached` getter once.
  return Object.assign(api, { wrap, input, sent, notices, saved, objects, opened });
}

const tickOf = (fig) => fig.querySelector('.made-image-tick input');
const settle = () => new Promise((r) => setImmediate(r));

test('a made picture sits between the turn\'s box and its reply, once however often it is drawn', async () => {
  const h = lift();
  h.addMadeImage(h.wrap, IMAGE);
  h.addMadeImage(h.wrap, IMAGE);
  const [group, strip, bubble] = h.wrap.children;
  assert.equal(group.className, 'tool-group');
  assert.equal(strip.className, 'made-images');
  assert.equal(bubble.className, 'bubble');
  assert.equal(strip.children.length, 1);
  await settle();
  const fig = strip.children[0];
  assert.equal(fig.querySelector(':scope > .bubble'), null);
  assert.equal(fig.children[0].children[0].src, 'blob:made', 'drawn from the agent, read once');
  assert.deepEqual(h.sent, [['preview', { stored: IMAGE.stored }]]);
  assert.match(fig.children[1].textContent, /Let model see/);
  assert.match(fig.children[1].textContent, /gpt-image-2 · 2048 B/);
  assert.equal(tickOf(fig).checked, false, 'not shown to the model unless ticked');
});

test('a picture made since D396 is read and saved from Downloads; one made before, from Uploads', async () => {
  const h = lift();
  const made = { ...IMAGE, stored: '20261113-b.png', folder: 'downloads', path: '/home/.aida/downloads/20261113-b.png' };
  h.addMadeImage(h.wrap, made);
  h.addMadeImage(h.wrap, IMAGE);
  await settle();
  assert.deepEqual(h.sent, [['downloadPreview', { stored: made.stored }], ['preview', { stored: IMAGE.stored }]]);
  const [mine, older] = h.wrap.children[1].children;
  const save = (fig) => fig.children[1].children.find((c) => c.textContent === 'Save');
  save(mine).handlers.click();
  save(older).handlers.click();
  assert.deepEqual(h.saved, [
    ['download', { stored: made.stored, name: made.name }],
    ['upload', { stored: IMAGE.stored, name: IMAGE.name }],
  ]);
});

test('one stored name in both folders is two pictures, each read from its own', async () => {
  const h = lift();
  h.addMadeImage(h.wrap, { ...IMAGE, folder: 'downloads' });
  await settle();
  const strip = h.wrap.children[1];
  strip.children = [];
  h.addMadeImage(h.wrap, IMAGE);
  await settle();
  assert.deepEqual(h.sent.map(([kind]) => kind), ['downloadPreview', 'preview'], 'not answered from the other folder\'s read');
});

test('ticked, it joins the next message as a picture with its line; sending spends it and unticks', async () => {
  const h = lift();
  h.addMadeImage(h.wrap, IMAGE);
  await settle();
  const fig = h.wrap.children[1].children[0];
  assert.equal(await h.setImageForNext(IMAGE, true), true);
  assert.equal(h.attached.length, 1);
  assert.equal(h.attached[0].madeFrom, IMAGE.stored);
  assert.equal(h.attached[0].path, IMAGE.path);
  assert.match(h.input.value, /^Image on this machine: \/home\/\.aida\/uploads\/20261111-a\.png \(a-robot\.png\)/);
  assert.equal(tickOf(fig).checked, true);

  await h.setImageForNext(IMAGE, true);
  assert.equal(h.attached.length, 1, 'ticked twice is still one');

  h.spend();
  assert.equal(h.attached.length, 0);
  assert.equal(tickOf(fig).checked, false, 'the next message only');
});

test('unticked before sending, the picture and its line both go', async () => {
  const h = lift();
  h.input.value = 'my question';
  await h.setImageForNext(IMAGE, true);
  await h.setImageForNext(IMAGE, false);
  assert.equal(h.attached.length, 0);
  assert.equal(h.input.value, 'my question');
});

test('a picture no longer on the agent says so, and cannot be ticked', async () => {
  const h = lift({ preview: { ok: false, error: 'missing' } });
  h.addMadeImage(h.wrap, IMAGE);
  await settle();
  const fig = h.wrap.children[1].children[0];
  assert.match(fig.className, /is-missing/);
  assert.equal(tickOf(fig).disabled, true);
  assert.match(fig.textContent, /could not be shown: missing/);
  assert.equal(await h.setImageForNext(IMAGE, true), false);
  assert.match(h.notices[0], /Could not attach a-robot\.png: missing/);
});

test('a picture is kept with its run, and drawn live, on a reread, and on joining a running turn', () => {
  const condenseRun = new Function('condense', 'KEPT_THINKING_CHARS', `${source('condenseRun')}\nreturn condenseRun;`)((t) => ({ text: t }), 100);
  assert.deepEqual(condenseRun({ jobId: 'h-1', command: 'generate_image {}', image: IMAGE }).image, IMAGE);
  const live = panelJs.slice(panelJs.indexOf("      case 'tool_finished': {"), panelJs.indexOf("      case 'tool_finished': {") + 4000);
  // Every picture the call made (D436), through `madeImagesOf`.
  assert.match(live, /if \(event\.image\?\.stored\) \{\s+run\.image = event\.image;[\s\S]{0,120}for \(const image of madeImagesOf\(event\)\) addMadeImage\(first\.wrap, image\);/);
  assert.match(source('drawRuns'), /for \(const run of runs\) for \(const image of madeImagesOf\(run\)\) addMadeImage\(t\.wrap, image\);/);
  assert.match(panelJs, /const madeImage = run\.image \?\? kept\?\.image;\s+if \(madeImage\?\.stored\) \{\s+runFor\(run\.jobId\)\.image = madeImage;[\s\S]{0,200}for \(const image of madeImagesOf\(\{ image: madeImage, madeImages: all \}\)\) addMadeImage\(first\.wrap, image\);/);
  assert.match(source('updateAttachmentUI'), /^function updateAttachmentUI\(\) \{\n  syncMadeImageTicks\(\);/);
  assert.match(panelCss, /\.made-image-frame img \{[^}]*max-height: 360px/);
});

/* ---------- a download pack_files made (D390) ---------- */

test('a pack sits before the reply, beside the pictures, once however often it is drawn; kept with its run everywhere', () => {
  const body = new Node('body');
  const document = { createElement: (tag) => new Node(tag) };
  const packCard = (pack) => Object.assign(new Node('div'), { className: 'made-pack', dataset: { stored: pack.stored } });
  const addPackCard = new Function('document', 'packCard', `${source('addPackCard')}\nreturn addPackCard;`)(document, packCard);
  const wrap = new Node('div');
  const group = Object.assign(new Node('details'), { className: 'tool-group' });
  const bubble = Object.assign(new Node('div'), { className: 'bubble' });
  wrap.append(group, bubble);
  body.append(wrap);
  const PACK = { stored: '20261112-a.zip', name: 'project.zip', kind: 'zip', files: 3, bytes: 10 };
  addPackCard(wrap, PACK);
  addPackCard(wrap, PACK);
  addPackCard(wrap, { name: 'no stored name' });
  assert.deepEqual(wrap.children.map((c) => c.className), ['tool-group', 'made-packs', 'bubble']);
  assert.equal(wrap.children[1].children.length, 1);

  const condenseRun = new Function('condense', `${source('condenseRun')}\nreturn condenseRun;`)((t) => ({ text: t }));
  assert.deepEqual(condenseRun({ jobId: 'h-1', command: 'pack_files {}', pack: PACK }).pack, PACK);
  assert.equal(condenseRun({ jobId: 'h-1', command: 'x', pack: { name: 'n' } }).pack, undefined, 'not without a stored name');
  const live = panelJs.slice(panelJs.indexOf("      case 'tool_finished': {"), panelJs.indexOf("      case 'tool_finished': {") + 5000);
  assert.match(live, /if \(event\.pack\?\.stored\) \{\s+run\.pack = event\.pack;\s+addPackCard\(first\.wrap, event\.pack\);/);
  assert.match(source('drawRuns'), /for \(const run of runs\) if \(run\.pack\?\.stored\) addPackCard\(t\.wrap, run\.pack\);/);
  assert.match(panelJs, /const madePack = run\.pack \?\? kept\?\.pack;\s+if \(madePack\?\.stored\) \{\s+runFor\(run\.jobId\)\.pack = madePack;\s+addPackCard\(first\.wrap, madePack\);/);
  assert.match(panelJs, /case 'pack_progress': \{\s+const card = cards\.get\(event\.jobId\);\s+if \(card\) setToolStatus\(card, packProgressLine\(event\), 'running'\);/);
  assert.match(panelCss, /\.made-pack \{[^}]*border: 1px solid var\(--line\)/);
});

const factsOf = (fig) => [...fig.walk()].find((n) => n.className === 'made-image-facts').textContent;

test('a picture\'s ratio in words: named when it is one, reduced when small, nearest named within 2%, else decimal (D417)', () => {
  const h = lift();
  const cases = [
    [1024, 1024, '1:1'], [1536, 1024, '3:2'], [1024, 1536, '2:3'], [1920, 1080, '16:9'], [1080, 1920, '9:16'],
    [2520, 1080, '21:9'], [1280, 800, '16:10'], [1000, 700, '10:7'],
    [1248, 528, '≈21:9'], [2048, 880, '≈21:9'], [816, 1024, '≈4:5'], [2880, 2880, '1:1'],
    [1000, 423, '≈21:9'], [1000, 370, '2.7:1'], [370, 1000, '1:2.7'],
  ];
  for (const [w, h2, want] of cases) assert.equal(h.ratioWords(w, h2), want, `${w}×${h2}`);
  assert.equal(h.ratioWords(0, 10), '');
  assert.equal(h.pictureShape(1536, 1024), '1536×1024 · 3:2');
  assert.equal(h.pictureShape(undefined, 5), '');
});

test('a made picture\'s card says its model, its size and shape, and its bytes (D417)', async () => {
  const h = lift();
  h.addMadeImage(h.wrap, { ...IMAGE, width: 1536, height: 1024 });
  const [fig] = h.wrap.querySelectorAll('.made-image');
  assert.equal(factsOf(fig), 'gpt-image-2 · 1536×1024 · 3:2 · 2048 B');
});

test('a picture made before its size was kept is measured once it is drawn (D417)', async () => {
  const h = lift();
  h.addMadeImage(h.wrap, IMAGE);
  const [fig] = h.wrap.querySelectorAll('.made-image');
  assert.equal(factsOf(fig), 'gpt-image-2 · 2048 B');
  const img = [...fig.walk()].find((n) => n.tag === 'img');
  Object.assign(img, { naturalWidth: 1248, naturalHeight: 528 });
  img.handlers.load();
  assert.equal(factsOf(fig), 'gpt-image-2 · 1248×528 · ≈21:9 · 2048 B');
});

test('a picture with an SVG has an SVG button that downloads it, never opens it (D644); one without has none', async () => {
  const h = lift();
  const made = {
    ...IMAGE, stored: '20261215-c.png', folder: 'downloads', path: '/home/.aida/downloads/20261215-c.png',
    svg: '/home/.aida/downloads/20261215-c.svg', svgStored: '20261215-c.svg', svgName: 'an-apple.svg',
  };
  h.addMadeImage(h.wrap, made);
  h.addMadeImage(h.wrap, { ...IMAGE, folder: 'downloads' });
  await settle();
  const [withSvg, without] = h.wrap.children[1].children;
  const svgButton = (fig) => fig.children[1].children.find((c) => c.textContent === 'SVG');
  const button = svgButton(withSvg);
  assert.ok(button);
  assert.match(button.title, /^Download an-apple\.svg: the picture as nested groups, words kept as text$/);
  button.handlers.click();
  assert.deepEqual(h.saved, [['download', { stored: '20261215-c.svg', name: 'an-apple.svg' }]]);
  assert.equal(svgButton(without), undefined);
});

test('an SVG alone is drawn in the card typed as an SVG, saved on a click, never opened, never sent to a model; a GIF says GIF (D648)', async () => {
  const h = lift({ preview: { ok: true, data: { data: 'PHN2Zy8+', mediaType: 'text/plain; charset=utf-8' } } });
  const svg = {
    ...IMAGE, stored: '20261215-d.svg', folder: 'downloads', path: '/home/.aida/downloads/20261215-d.svg', name: 'an-apple.svg',
    mediaType: 'image/svg+xml', model: 'gpt-image-2.6-sunburst', bytes: 3911,
  };
  h.addMadeImage(h.wrap, svg);
  await settle();
  const [fig] = h.wrap.querySelectorAll('.made-image');
  assert.equal(h.objects[0].type, 'image/svg+xml', 'the agent sends it as text; the <img> needs it typed');
  assert.equal(tickOf(fig), null, 'no Let model see: models read no SVG');
  assert.equal(factsOf(fig), 'gpt-image-2.6-sunburst · SVG · 3911 B');
  const frame = [...fig.walk()].find((n) => n.className === 'made-image-frame');
  assert.equal(frame.title, 'Save the SVG');
  await frame.handlers.click();
  assert.deepEqual(h.opened, [], 'never opened as a page');
  assert.deepEqual(h.saved, [['download', { stored: '20261215-d.svg', name: 'an-apple.svg' }]]);

  const g = lift();
  g.addMadeImage(g.wrap, { ...IMAGE, mediaType: 'image/gif', width: 960, height: 960, model: 'gpt-image-2.6-flare' });
  const [gif] = g.wrap.querySelectorAll('.made-image');
  assert.equal(factsOf(gif), 'gpt-image-2.6-flare · GIF · 960×960 · 1:1 · 2048 B');
  assert.ok(tickOf(gif), 'a GIF can be seen by a model');
});
