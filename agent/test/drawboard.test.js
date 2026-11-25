import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import { cleanBoard, fontKind, fontName, layerId, newBoard, pngSize } from '../src/boards.js';
import { drawboardHtml } from '../src/web/routes.js';

/**
 * The drawboard (D440): its page behind the web login, and its board, layers,
 * exports and fonts kept on the agent.
 */

const json = { 'content-type': 'application/json' };
const PASSWORD = 'correct horse battery';
const BOARD = 'c-mwm902m5-6y1e';
const bearer = (agent) => ({ authorization: `Bearer ${agent.token}` });

/** A real PNG's first bytes and a header saying `w × h`, then anything. */
function png(w = 4, h = 3, extra = 16) {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(w, 16);
  head.writeUInt32BE(h, 20);
  return Buffer.concat([head, Buffer.alloc(extra, 7)]);
}

const layer = (n, kind = 'paint', more = {}) => ({ id: layerId(n), kind, name: `L${n}`, w: 1024, h: 1024, ...more });

async function call(agent, path, { method = 'GET', body, raw, type } = {}) {
  const headers = { ...bearer(agent) };
  if (body !== undefined) Object.assign(headers, json);
  if (raw !== undefined) headers['content-type'] = type ?? 'application/octet-stream';
  const res = await agent.fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : raw });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data, headers: res.headers };
}

/* ---------- the board ---------- */

test('a board never saved is an empty one at 1024 × 1024, its ids from l001', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const res = await call(agent, `/boards/${BOARD}`);
  assert.equal(res.status, 200);
  assert.deepEqual(
    [res.body.width, res.body.height, res.body.sized, res.body.nextId, res.body.layers, res.body.saved],
    [1024, 1024, false, 1, [], false],
  );
  assert.equal(layerId(1), 'l001');
  assert.equal(layerId(1000), 'l1000');
  assert.deepEqual(newBoard().layers, []);
});

test('a board is named by its conversation id and nothing else reaches the disk', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  for (const id of ['..%2F..%2Fetc', 'fonts-x', 'C-UPPER-1']) {
    const res = await call(agent, `/boards/${id}`);
    assert.equal(res.status, 400, id);
    assert.equal(res.body.error, 'invalid_board');
  }
  const bad = await call(agent, `/boards/${BOARD}/layers/..%2Fboard`, { method: 'PUT', raw: png() });
  assert.equal(bad.status, 400);
});

test('saved, the board comes back as kept, and is the last board', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const board = {
    width: 800, height: 600, sized: true, nextId: 3,
    layers: [layer(1), layer(2, 'mask', { color: '#007aff', description: 'make this the sky', tick: true })],
    sections: [], tray: [],
  };
  const put = await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: board });
  assert.equal(put.status, 200);
  const got = await call(agent, `/boards/${BOARD}`);
  assert.deepEqual([got.body.width, got.body.height, got.body.sized, got.body.saved], [800, 600, true, true]);
  assert.deepEqual(got.body.layers.map((l) => [l.id, l.kind, l.tick]), [['l001', 'paint', false], ['l002', 'mask', true]]);
  assert.equal(got.body.layers[1].description, 'make this the sky');
  assert.equal(got.body.layers[1].color, '#007aff');
  assert.deepEqual((await call(agent, '/boards/last')).body, { id: BOARD });
});

test('a board is checked: kinds, one placement mask, ids unique, never an id given again', () => {
  assert.throws(() => cleanBoard({ width: 10, height: 10, layers: [{ id: 'l001', kind: 'brush' }] }), /kind/);
  assert.throws(() => cleanBoard({ width: 10, height: 10, layers: [layer(1), layer(1)] }), /same id/);
  assert.throws(() => cleanBoard({ width: 10, height: 10, layers: [layer(1, 'placement'), layer(2, 'placement')] }), /one placement/);
  assert.throws(() => cleanBoard({ width: 0, height: 10, layers: [] }), /at least/);
  assert.throws(() => cleanBoard({ width: 10, height: 10, layers: [{ id: '../x', kind: 'paint' }] }), /layer id/);
  // nextId below an id the board holds is raised past it.
  assert.equal(cleanBoard({ width: 10, height: 10, nextId: 1, layers: [layer(7)] }).nextId, 8);
  assert.equal(cleanBoard({ width: 10, height: 10, nextId: 20, layers: [layer(7)] }).nextId, 20);
  // Numbers bounded, a bad colour replaced, text kept.
  const c = cleanBoard({
    width: 10,
    height: 10,
    layers: [layer(1, 'text', { opacity: 5, scale: -1, text: { value: 'Hi', font: 'Inter', size: 40, color: 'red' } }), layer(2, 'mask', { color: 'blue' })],
  });
  assert.deepEqual([c.layers[0].opacity, c.layers[0].scale, c.layers[0].text.color, c.layers[1].color], [1, 0.001, '#000000', '#ff3b30']);
});

test('the layers: pixels only for a layer the board has, as a PNG, dropped with the layer', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const before = await call(agent, `/boards/${BOARD}/layers/l001`, { method: 'PUT', raw: png(), type: 'image/png' });
  assert.equal(before.status, 409, 'not before the board lists it');
  await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1), layer(2)] } });
  const pixels = png(4, 3);
  assert.equal((await call(agent, `/boards/${BOARD}/layers/l001`, { method: 'PUT', raw: pixels, type: 'image/png' })).status, 200);
  assert.equal((await call(agent, `/boards/${BOARD}/layers/l002`, { method: 'PUT', raw: pixels, type: 'image/png' })).status, 200);
  const notPng = await call(agent, `/boards/${BOARD}/layers/l002`, { method: 'PUT', raw: Buffer.from('<svg>not a png at all, more bytes</svg>'), type: 'image/png' });
  assert.equal(notPng.status, 415);
  const asJson = await call(agent, `/boards/${BOARD}/layers/l002`, { method: 'PUT', body: { a: 1 } });
  assert.equal(asJson.status, 415);
  const res = await agent.fetch(`/boards/${BOARD}/layers/l001`, { headers: bearer(agent) });
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pixels);
  // l002 deleted: its pixels go with the next save.
  await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1)] } });
  const dir = join(agent.ctx.config.home, 'drawboards', BOARD, 'layers');
  assert.ok(existsSync(join(dir, 'l001.png')));
  assert.ok(!existsSync(join(dir, 'l002.png')));
  assert.equal((await call(agent, `/boards/${BOARD}/layers/l002`)).status, 404);
});

test('a board outlives its conversation: kept, not removed with it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1)] } });
  // No such conversation exists in this agent, and the board is still there.
  const got = await call(agent, `/boards/${BOARD}`);
  assert.deepEqual([got.body.saved, got.body.conversation], [true, null]);
});

/* ---------- exports: Manage → Image, under Layer ---------- */

test('a download is kept with the board and listed in Manage → Image as Layer, by its name', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const res = await call(agent, `/boards/${BOARD}/exports?name=${encodeURIComponent('Poster.png')}`, { method: 'POST', raw: png(640, 480), type: 'image/png' });
  assert.equal(res.status, 201);
  assert.deepEqual([res.body.name, res.body.width, res.body.height], ['Poster.png', 640, 480]);
  const images = (await call(agent, '/images')).body.images;
  const kept = images.find((i) => i.origin === 'layer');
  assert.ok(kept, 'listed');
  assert.deepEqual([kept.name, kept.width, kept.height, kept.mediaType], ['Poster.png', 640, 480, 'image/png']);
  assert.match(kept.path, /drawboards[\\/]c-mwm902m5-6y1e[\\/]exports[\\/]/);
  // Not a PNG: refused, nothing listed.
  const bad = await call(agent, `/boards/${BOARD}/exports?name=x.png`, { method: 'POST', raw: Buffer.from('GIF89a and more bytes here...'), type: 'image/png' });
  assert.equal(bad.status, 415);
  assert.equal((await call(agent, '/images')).body.images.filter((i) => i.origin === 'layer').length, 1);
});

/* ---------- fonts ---------- */

test('fonts: a font file is kept and offered by its name; anything else is refused', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const woff2 = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60, 1)]);
  const up = await call(agent, `/boards/fonts?name=${encodeURIComponent('My Hand.woff2')}`, { method: 'POST', raw: woff2 });
  assert.equal(up.status, 201);
  assert.deepEqual([up.body.name, up.body.mediaType], ['My Hand', 'font/woff2']);
  const list = (await call(agent, '/boards/fonts')).body.fonts;
  assert.deepEqual(list.map((f) => f.name), ['My Hand']);
  const res = await agent.fetch(`/boards/fonts/${encodeURIComponent(list[0].file)}`, { headers: bearer(agent) });
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), woff2);
  assert.equal((await call(agent, '/boards/fonts/..%2F..%2Ftoken')).status, 404);
  const bad = await call(agent, '/boards/fonts?name=evil.ttf', { method: 'POST', raw: Buffer.from('<script>alert(1)</script> padding padding') });
  assert.equal(bad.status, 415);
  assert.equal((await call(agent, '/boards/fonts')).body.fonts.length, 1);
  assert.deepEqual(['wOF2', 'wOFF', 'OTTO', 'true'].map((tag) => fontKind(Buffer.from(tag))), ['woff2', 'woff', 'otf', 'ttf']);
  assert.equal(fontKind(Buffer.from([0, 1, 0, 0])), 'ttf');
  assert.equal(fontName('../../a<b>.ttf'), 'a b');
});

test('pngSize reads a PNG header, and nothing else', () => {
  assert.deepEqual(pngSize(png(1920, 1080)), { width: 1920, height: 1080 });
  assert.equal(pngSize(Buffer.from('not a png, not at all, no')), null);
});

/* ---------- the page, behind the web login ---------- */

test('/drawboard: locked with no password, the login when signed out, the page when signed in', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  assert.equal((await agent.fetch('/drawboard')).status, 503);
  await agent.fetch('/web/password', { method: 'POST', headers: { ...json, ...bearer(agent) }, body: JSON.stringify({ password: PASSWORD }) });
  const out = await (await agent.fetch('/drawboard')).text();
  assert.match(out, /type="password"/, 'the login page');
  const login = await agent.fetch('/web/login', { method: 'POST', headers: json, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await agent.fetch('/drawboard', { headers: { cookie } });
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.match(html, /<base href="\/ext\/v-[0-9a-f]{12}\/drawboard\/" \/>/);
  const csrf = /<meta name="aida-csrf" content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csrf, 'the session’s CSRF token');
  assert.ok(!html.includes(agent.token), 'never the bearer token');
  // Its files behind the session, and its calls with the CSRF token.
  assert.equal((await agent.fetch('/ext/drawboard/board.js')).status, 401);
  assert.equal((await agent.fetch('/ext/drawboard/board.js', { headers: { cookie } })).status, 200);
  assert.equal((await agent.fetch('/ext/vendor/perfect-freehand.js', { headers: { cookie } })).status, 200);
  assert.equal((await agent.fetch('/ext/vendor/fonts/inter.woff2', { headers: { cookie } })).status, 200);
  const noCsrf = await agent.fetch(`/boards/${BOARD}`, { method: 'PUT', headers: { ...json, cookie }, body: JSON.stringify({ width: 4, height: 4, layers: [] }) });
  assert.equal(noCsrf.status, 403);
  const withCsrf = await agent.fetch(`/boards/${BOARD}`, { method: 'PUT', headers: { ...json, cookie, 'x-aida-csrf': csrf }, body: JSON.stringify({ width: 4, height: 4, layers: [] }) });
  assert.equal(withCsrf.status, 200);
});

test('drawboardHtml refuses markup it cannot put the session into', () => {
  assert.throws(() => drawboardHtml({ csrf: 'x', source: '<html><body></body></html>' }), /drawboard markup changed/);
  const out = drawboardHtml({ csrf: 'a"b', source: '<html><head></head></html>' });
  assert.match(out, /content="a&quot;b"/);
  // The real page loads its own script and the shared styles.
  const real = readFileSync(new URL('../../extension/drawboard/index.html', import.meta.url), 'utf8');
  assert.match(real, /<script type="module" src="board.js"><\/script>/);
  assert.match(real, /href="\.\.\/ui\.css"/);
});

/* ---------- steps 2 and 3 (D441) ---------- */

test('a board read with its Tray and the model’s pending actions; status, summary, Tray pictures only from Downloads', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;
  const { addToTray, addOp } = await import('../src/boards.js');
  const { saveDownload } = await import('../src/downloads.js');
  await call(agent, `/boards/${BOARD}`, {
    method: 'PUT',
    body: { width: 4, height: 3, layers: [layer(1, 'paint', { tick: true })], sections: [{ name: 'Anime', model: { provider: 'k', model: 'm' }, count: 2 }] },
  });
  const made = await saveDownload({ home, name: 'cat.png', data: png(2, 2) });
  const [pic] = addToTray(BOARD, [{ path: made.path, stored: made.stored, name: 'cat.png', mediaType: 'image/png', section: 'Anime' }], { home });
  addToTray(BOARD, [{ path: join(home, 'token'), stored: 'token', mediaType: 'image/png' }], { home });
  addOp(BOARD, { op: 'tick', ids: ['l001'], tick: false }, home);

  const got = (await call(agent, `/boards/${BOARD}`)).body;
  assert.deepEqual([got.tray.length, got.ops.length, got.opsSeen], [2, 1, 0]);
  assert.deepEqual((await call(agent, `/boards/${BOARD}/status`)).body, { trayNext: 3, trayCount: 2, opsNext: 2, opsPending: 1 });
  const summary = (await call(agent, `/boards/${BOARD}/summary`)).body;
  assert.deepEqual([summary.exists, summary.ticked, summary.sections.map((s) => [s.name, s.count])], [true, 0, [['Anime', 2]]]);
  assert.deepEqual((await call(agent, '/boards/c-none00-zzzz/summary')).body, { exists: false });

  const picture = await agent.fetch(`/boards/${BOARD}/tray/${pic.n}/picture`, { headers: bearer(agent) });
  assert.equal(picture.status, 200);
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), png(2, 2));
  assert.equal((await call(agent, `/boards/${BOARD}/tray/2/picture`)).status, 404, 'a path outside Downloads is never served');
  assert.equal((await call(agent, `/boards/${BOARD}/tray/2`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(agent, `/boards/${BOARD}/tray/2`, { method: 'DELETE' })).status, 404);

  // A save that has not seen the op is refused; seen, it goes, and the op is acknowledged.
  const stale = await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1)], opsSeen: 0 } });
  assert.deepEqual([stale.status, stale.body.error], [409, 'board_changed']);
  assert.equal((await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1)], opsSeen: 1 } })).status, 200);
  assert.deepEqual((await call(agent, `/boards/${BOARD}/ops/ack`, { method: 'POST', body: { upTo: 1 } })).body, { opsNext: 2, opsPending: 0 });
  assert.equal((await call(agent, `/boards/${BOARD}/ops/ack`, { method: 'POST', body: { upTo: -1 } })).status, 400);
});

test('renders for the model only for ticked layers; a section’s parameters for its own model', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await call(agent, `/boards/${BOARD}`, { method: 'PUT', body: { width: 4, height: 3, layers: [layer(1, 'paint', { tick: true }), layer(2)] } });
  assert.equal((await call(agent, `/boards/${BOARD}/send/l001.png`, { method: 'PUT', raw: png(4, 3), type: 'image/png' })).status, 200);
  const unticked = await call(agent, `/boards/${BOARD}/send/l002.png`, { method: 'PUT', raw: png(4, 3), type: 'image/png' });
  assert.deepEqual([unticked.status, unticked.body.error], [409, 'not_ticked']);
  assert.ok(existsSync(join(agent.ctx.config.home, 'drawboards', BOARD, 'send', 'l001.png')));

  const fake = { name: 'k', label: 'OpenAI key k', type: 'codex-key', pictureModels: () => ['gpt-image-2'], generateImage: async () => ({}), picturesPerRequest: () => 10 };
  const resolve = agent.ctx.providers.resolve.bind(agent.ctx.providers);
  agent.ctx.providers.resolve = (n) => (n === 'k' ? fake : resolve(n));
  t.after(() => { agent.ctx.providers.resolve = resolve; });
  const params = (await call(agent, '/boards/params?provider=k&model=gpt-image-2')).body;
  assert.equal(params.family, 'openai');
  assert.deepEqual(params.rows.map((r) => r.name), ['count', 'aspect_ratio', 'resolution', 'quality', 'output_format', 'transparent_background']);
  assert.ok(params.rows.find((r) => r.name === 'quality').values.includes('high'));
  assert.equal((await call(agent, '/boards/params?provider=k&model=not-ticked')).status, 404);
  fake.type = 'codex';
  assert.ok(!(await call(agent, '/boards/params?provider=k&model=gpt-image-2')).body.rows.some((r) => r.name === 'count'), 'a sign-in makes one');
});

test('the chat alone may be framed by the agent’s own pages, and nothing else is ever framed (D441)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const embed = await agent.fetch('/?embed=board&c=c-a1-b2');
  assert.equal(embed.headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.equal(embed.headers.get('x-frame-options'), 'SAMEORIGIN');
  for (const path of ['/', '/drawboard', '/?embed=other', '/health']) {
    const res = await agent.fetch(path);
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'", path);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
  }
});

test('from another machine, /drawboard opens on the login page, as the panel does; its calls still need the session', async (t) => {
  const agent = await startTestAgent({}, { peerAddress: (req) => req.get('x-test-peer') ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const REMOTE = { 'x-test-peer': '100.101.102.103' };
  await agent.fetch('/web/password', { method: 'POST', headers: { ...json, ...bearer(agent) }, body: JSON.stringify({ password: PASSWORD }) });
  const out = await agent.fetch('/drawboard', { headers: REMOTE });
  assert.equal(out.status, 200);
  assert.match(await out.text(), /type="password"/, 'the login page, not a JSON 401');
  assert.equal((await agent.fetch(`/boards/${BOARD}`, { headers: REMOTE })).status, 401, 'its calls are not public');
  assert.equal((await agent.fetch('/ext/drawboard/board.js', { headers: REMOTE })).status, 401);
  const login = await agent.fetch('/web/login', { method: 'POST', headers: { ...json, ...REMOTE }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await agent.fetch('/drawboard', { headers: { ...REMOTE, cookie } });
  assert.match(await page.text(), /<meta name="aida-csrf"/);
  assert.equal((await agent.fetch(`/boards/${BOARD}`, { headers: { ...REMOTE, cookie } })).status, 200);
});
