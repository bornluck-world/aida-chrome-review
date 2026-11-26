import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { READY_MAX, READY_TOOL, readyImages, readyOffered, readyTool } from '../src/chat/ready.js';
import { pictureLimits, pictureTooLarge, sizeWords } from '../src/chat/picture-limits.js';
import { HOUSE_TOOLS, createHouseCalls, houseTools } from '../src/chat/house-tools.js';
import { readUsedImages } from '../src/images-used.js';
import { encodePng } from '../src/chat/cutout.js';
import { startTestAgent } from './helpers.js';

/**
 * `ready_images` (D429): pictures sent to the chat's own model to look at, in
 * the same turn, each as it is, held to that model's limits; from where
 * `generate_image` takes pictures, never anywhere else. They show in the chat
 * as cards the model saw, and in Manage → Image tagged where they came from.
 */

const MB = 1024 * 1024;
const png = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 120) });
/** A PNG of a size that says `w×h`, padded to `bytes` after its end. */
const sized = (w, h, bytes) => { const p = png(w, h); return Buffer.concat([p, Buffer.alloc(Math.max(0, bytes - p.length))]); };

function place(t) {
  const root = mkdtempSync(join(tmpdir(), 'aida-ready-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const work = join(root, 'work');
  const elsewhere = join(root, 'elsewhere');
  for (const d of [join(home, 'uploads'), join(home, 'downloads'), work, elsewhere]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, 'uploads', '20261118-1-aaa.png'), png(40, 30));
  writeFileSync(join(home, 'uploads', 'index.json'), JSON.stringify({ '20261118-1-aaa.png': 'receipt.png' }));
  writeFileSync(join(work, 'chart.png'), png(60, 20));
  writeFileSync(join(work, 'notes.txt'), 'SECRET-CONTENT');
  writeFileSync(join(elsewhere, 'photo.png'), png(10, 10));
  writeFileSync(join(elsewhere, 'private.png'), png(10, 10));
  return { root, home, work, elsewhere };
}

/* ---------- the limits ---------- */

test('each backend\'s own limits: Claude by the encoded size, OpenAI, Gemini in all, and the strictest for anything else (D429)', () => {
  const claude = pictureLimits({ type: 'claude' });
  assert.equal(claude, pictureLimits({ type: 'anthropic' }));
  assert.equal(claude.perPicture, 3_932_160, '5 MB once base64-encoded');
  assert.equal(sizeWords(claude.perPicture), '3.75 MB');
  assert.deepEqual([claude.total, claude.maxSide, claude.manySide, claude.manyOver], [20 * MB, 8000, 2000, 20]);
  for (const type of ['codex', 'codex-key']) assert.deepEqual(pictureLimits({ type }), { family: 'openai', perPicture: 20 * MB, total: 50 * MB });
  for (const type of ['antigravity', 'antigravity-cli', 'gemini-key']) assert.deepEqual(pictureLimits({ type }), { family: 'gemini', perPicture: 14 * MB, total: 14 * MB });
  for (const p of [{ type: 'openrouter-key' }, { type: 'openai-compat' }, null]) {
    const other = pictureLimits(p);
    assert.equal(other.family, 'other');
    assert.equal(other.perPicture, claude.perPicture);
    assert.equal(other.total, 14 * MB);
  }

  assert.equal(pictureTooLarge(claude, { bytes: claude.perPicture, width: 8000, height: 10 }), null, 'at the limit goes');
  assert.equal(pictureTooLarge(claude, { bytes: claude.perPicture + 1 }), '3.75 MB, over the 3.75 MB a picture may be for this chat\'s model; it is sent as it is, never made smaller');
  assert.equal(pictureTooLarge(claude, { bytes: 10, width: 8001, height: 10 }), '8001×10, over the 8000 px a side this chat\'s model takes');
  assert.equal(pictureTooLarge(claude, { bytes: 10, width: 2001, height: 10 }, { count: 20 }), null);
  assert.equal(pictureTooLarge(claude, { bytes: 10, width: 2001, height: 10 }, { count: 21 }), '2001×10, over the 2000 px a side this chat\'s model takes when more than 20 pictures go at once');
  assert.equal(pictureTooLarge(pictureLimits({ type: 'codex' }), { bytes: 10, width: 9000, height: 9000 }), null, 'OpenAI has no side limit to hold to');
  assert.equal(pictureTooLarge(claude, { bytes: 10 }), null, 'no size known: not refused for one');
});

/* ---------- offered, and the tool ---------- */

test('offered where the chat\'s model reads pictures and can call a tool; said why not otherwise (D429)', () => {
  assert.deepEqual(readyOffered({ type: 'claude', supportsTools: true }), { offered: true });
  assert.deepEqual(readyOffered({ type: 'local', supportsTools: true }), { offered: false, reason: 'blind' });
  assert.deepEqual(readyOffered({ type: 'openrouter-key', supportsTools: true, takesImages: true }), { offered: true });
  assert.deepEqual(readyOffered({ type: 'claude', supportsTools: false }), { offered: false, reason: 'no_tools' });
  assert.deepEqual(readyOffered(null), { offered: false, reason: 'no_tools' });
  assert.ok(HOUSE_TOOLS.has(READY_TOOL));

  // Offered with no tick, and with commands off: it reads only where generate_image does.
  const off = { home: '/h', shellMode: 'off', hostedShellMode: 'off' };
  const names = (provider) => houseTools({ config: off }, { id: 's1', messages: [] }, { provider }).map((x) => x.name);
  assert.ok(names({ name: 'c', type: 'claude', supportsTools: true }).includes(READY_TOOL));
  assert.ok(!names({ name: 'l', type: 'local', supportsTools: true }).includes(READY_TOOL));
  assert.deepEqual(houseTools({ config: off }, { id: 's1' }, { provider: { type: 'claude', supportsTools: true }, delegated: true }), [], 'not to a subagent\'s turn');
});

test('the tool says this chat\'s model\'s limits, up to 100, and lists the chat\'s pictures (D429)', () => {
  const claude = readyTool({ provider: { type: 'claude' }, pictures: [{ path: '/u/a.png', name: 'a.png', from: 'attached' }, { path: '/d/b.png', from: 'made' }] });
  assert.equal(claude.name, 'ready_images');
  assert.equal(claude.input_schema.properties.paths.maxItems, READY_MAX);
  assert.equal(READY_MAX, 100);
  assert.deepEqual(claude.input_schema.required, ['paths']);
  assert.match(claude.description, /Up to 100 at once\. Each goes as it is, never made smaller or converted/);
  assert.match(claude.description, /at most 3\.75 MB each, 8000 px a side \(2000 px when more than 20 go at once\), 20 MB together/);
  assert.match(claude.description, /look at, describe, compare, check, read the text in, or work from them/);
  assert.match(claude.description, /\n- \/u\/a\.png \(a\.png\) — attached by the user\n- \/d\/b\.png — made by generate_image$/);
  assert.match(readyTool({ provider: { type: 'codex' } }).description, /at most 20 MB each, 50 MB together/);
  assert.match(readyTool({ provider: { type: 'gemini-key' } }).description, /at most 14 MB each, 14 MB together/);
  assert.doesNotMatch(readyTool({ provider: { type: 'claude' } }).description, /Pictures in this conversation/);
});

/* ---------- the call ---------- */

test('sends an upload, an attached picture and the working folder\'s, whole, in order; never another file (D429)', async (t) => {
  const { home, work, elsewhere } = place(t);
  const upload = join(home, 'uploads', '20261118-1-aaa.png');
  const r = await readyImages({
    input: { paths: [upload, join(elsewhere, 'photo.png'), 'chart.png', join(elsewhere, 'private.png'), join(work, 'notes.txt'), join(home, 'config.json'), upload] },
    home, provider: { type: 'claude' }, workdir: work, attached: [join(elsewhere, 'photo.png')], sessionId: 's-1',
  });
  assert.deepEqual(r.images.map((i) => i.path), [upload, join(elsewhere, 'photo.png'), 'chart.png'], 'in the order named, once each');
  assert.ok(Buffer.from(r.images[0].data, 'base64').equals(readFileSync(upload)), 'as it is');
  assert.equal(r.images[2].mediaType, 'image/png');
  assert.equal(r.payload.status, 'sent');
  assert.deepEqual(r.payload.sent.map((s) => [s.path, s.width, s.height]), [[upload, 40, 30], [join(elsewhere, 'photo.png'), 10, 10], ['chart.png', 60, 20]]);
  const why = Object.fromEntries(r.payload.notSent.map((n) => [n.path, n.reason]));
  assert.match(why[join(elsewhere, 'private.png')], /is not a picture attached in this chat, nor in the agent's uploads, downloads or this chat's working folder/);
  assert.equal(why[join(work, 'notes.txt')], 'not a PNG, JPEG, WebP or GIF picture');
  assert.match(why[join(home, 'config.json')], /not on this machine|not a picture attached/);
  assert.ok(!JSON.stringify(r.payload).includes('SECRET-CONTENT'));
  assert.ok(!JSON.stringify(r.payload).includes(r.images[0].data), 'no bytes in the text');
  assert.match(r.payload.detail, /come with this result, in that order, for this turn only: look at them now/);
  assert.equal(r.note, 'Sent 3 pictures to the model · 3 not sent');

  // The cards: shown files the model saw, at their real paths.
  assert.equal(r.shown.note, 'Ready for the model');
  assert.deepEqual(r.shown.files.map((f) => [f.path, f.kind, f.seen, f.real]), [
    [upload, 'image', true, realpathSync(upload)],
    [join(elsewhere, 'photo.png'), 'image', true, realpathSync(join(elsewhere, 'photo.png'))],
    [realpathSync(join(work, 'chart.png')), 'image', true, realpathSync(join(work, 'chart.png'))],
  ]);
  assert.equal(r.shown.files[0].name, 'receipt.png', 'an upload by its own name, not the stored one');
  assert.equal(r.shown.files[2].name, 'chart.png');

  // Manage → Image: each, tagged where it came from, under this chat.
  const used = readUsedImages(home);
  assert.deepEqual(Object.values(used).map((u) => [u.name, u.origin, u.sessionId]).sort(), [
    ['chart.png', 'folder', 's-1'], ['photo.png', 'uploaded', 's-1'], ['receipt.png', 'uploaded', 's-1'],
  ]);
  assert.equal(used[realpathSync(upload)].width, 40);
});

test('one past this chat\'s model\'s size is not read nor sent, and is said; the rest go (D429)', async (t) => {
  const { home, work } = place(t);
  writeFileSync(join(work, 'big.png'), sized(10, 10, 4 * MB));
  writeFileSync(join(work, 'wide.png'), png(8001, 1));
  const claude = await readyImages({ input: { paths: ['big.png', 'wide.png', 'chart.png'] }, home, provider: { type: 'claude' }, workdir: work });
  assert.deepEqual(claude.images.map((i) => i.path), ['chart.png']);
  assert.deepEqual(claude.payload.notSent, [
    { path: 'big.png', reason: '4 MB, over the 3.75 MB a picture may be for this chat\'s model; it is sent as it is, never made smaller' },
    { path: 'wide.png', reason: '8001×1, over the 8000 px a side this chat\'s model takes' },
  ]);
  // The same pictures to Codex: within what OpenAI takes.
  const codex = await readyImages({ input: { paths: ['big.png', 'wide.png'] }, home, provider: { type: 'codex' }, workdir: work });
  assert.deepEqual(codex.images.map((i) => i.path), ['big.png', 'wide.png']);
  assert.equal(codex.payload.notSent, undefined);
  // Nothing that can go: refused, with each reason.
  const none = await readyImages({ input: { paths: ['big.png'] }, home, provider: { type: 'claude' }, workdir: work });
  assert.equal(none.payload.status, 'refused');
  assert.equal(none.images, undefined);
  assert.equal(none.payload.notSent.length, 1);
  assert.equal(none.note, 'No pictures sent');
  assert.deepEqual(readUsedImages(home)[realpathSync(join(work, 'big.png'))].sessionId, null, 'noted only when it went (here, to Codex)');
});

test('together, they stop at the total the model takes at once; past 20 on Claude, 2000 px a side (D429)', async (t) => {
  const { home, work } = place(t);
  // Gemini: 14 MB in all. Five of 3 MB: four go.
  for (let i = 1; i <= 5; i += 1) writeFileSync(join(work, `g${i}.png`), sized(10, 10, 3 * MB));
  const gemini = await readyImages({ input: { paths: [1, 2, 3, 4, 5].map((i) => `g${i}.png`) }, home, provider: { type: 'gemini-key' }, workdir: work });
  assert.deepEqual(gemini.images.map((i) => i.path), ['g1.png', 'g2.png', 'g3.png', 'g4.png']);
  assert.deepEqual(gemini.payload.notSent.map((n) => n.path), ['g5.png']);
  assert.match(gemini.payload.notSent[0].reason, /^the pictures before it come to 12 MB, and with it they would be over the 14 MB this chat's model takes at once; send it in another call$/);

  // Claude: 21 pictures, so 2000 px a side; one 2001 px wide is held back.
  const names = [];
  for (let i = 1; i <= 20; i += 1) { writeFileSync(join(work, `c${i}.png`), png(4, 4)); names.push(`c${i}.png`); }
  writeFileSync(join(work, 'w.png'), png(2001, 1));
  const many = await readyImages({ input: { paths: [...names, 'w.png'] }, home, provider: { type: 'claude' }, workdir: work });
  assert.equal(many.images.length, 20);
  assert.match(many.payload.notSent[0].reason, /^2001×1, over the 2000 px a side this chat's model takes when more than 20 pictures go at once$/);
  const few = await readyImages({ input: { paths: ['c1.png', 'w.png'] }, home, provider: { type: 'claude' }, workdir: work });
  assert.equal(few.images.length, 2, 'two at once: 8000 px a side');
});

test('up to 100 at once; a call that is not a list, or past 100, or with nowhere to look, is refused (D429)', async (t) => {
  const { home, work, root } = place(t);
  const hundred = [];
  for (let i = 1; i <= 100; i += 1) { writeFileSync(join(work, `n${i}.png`), png(2, 2)); hundred.push(`n${i}.png`); }
  const all = await readyImages({ input: { paths: hundred }, home, provider: { type: 'codex' }, workdir: work });
  assert.equal(all.images.length, 100);
  assert.equal(all.note, 'Sent 100 pictures to the model');
  const past = await readyImages({ input: { paths: [...hundred, 'chart.png'] }, home, provider: { type: 'codex' }, workdir: work });
  assert.deepEqual(past.payload, { status: 'refused', detail: 'At most 100 pictures at once; send the rest in another call.' });
  for (const input of [{}, { paths: [] }, { paths: 'a.png' }, { paths: [' '] }]) {
    assert.match((await readyImages({ input, home, provider: { type: 'claude' } })).payload.detail, /`paths` is a list/);
  }
  const bare = join(root, 'empty-home');
  const nowhere = await readyImages({ input: { paths: ['a.png'] }, home: bare, provider: { type: 'claude' } });
  assert.equal(nowhere.payload.detail, 'There are no pictures to send yet.');
  const one = await readyImages({ input: { paths: ['n1.png'] }, home, provider: { type: 'claude' }, workdir: work });
  assert.equal(one.note, 'Sent n1.png to the model');
});

/* ---------- through the turn ---------- */

test('a house call puts the pictures on its result, the cards on its event, and no bytes on any event (D429)', async (t) => {
  const { home, work } = place(t);
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const ctx = { config: { home, shellMode: 'off', hostedShellMode: 'off', workdirs: {} }, sessions: { get: () => ({ id: 's-1', messages: [] }) } };
  const house = createHouseCalls(ctx, { turn, sessionId: 's-1', provider: { name: 'c', type: 'claude', supportsTools: true } });
  const result = await house.run(READY_TOOL, { paths: [join(home, 'uploads', '20261118-1-aaa.png')] });
  assert.equal(result.isError, false);
  assert.equal(result.images.length, 1);
  assert.equal(JSON.parse(result.content).status, 'sent');
  const finished = events.find((e) => e.type === 'tool_finished');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.shown.note, 'Ready for the model');
  assert.equal(finished.shown.files[0].seen, true);
  assert.equal(finished.note, 'Sent receipt.png to the model');
  assert.ok(!JSON.stringify(events).includes(result.images[0].data), 'no bytes on any event');
  assert.match(events[0].command, /^ready_images /);

  const local = createHouseCalls(ctx, { turn, sessionId: 's-1', provider: { name: 'l', type: 'local', supportsTools: true } });
  const blind = await local.run(READY_TOOL, { paths: ['x.png'] });
  assert.equal(blind.isError, true);
  assert.equal(blind.images, undefined);
  assert.match(blind.content, /does not read pictures/);
  void work;
});

test('the chat\'s Settings say whether ready_images is offered, and its cards read back as shown files (D429)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const chat = agent.ctx.sessions.create({ title: 'x' });
  const media = await (await agent.fetch(`/sessions/${chat.id}/media`, { headers: auth })).json();
  assert.deepEqual(media.ready, { offered: false, reason: 'no_tools' });

  // A reply that sent a picture: its card reads it from where it is.
  const home = agent.ctx.config.home;
  mkdirSync(join(home, 'uploads'), { recursive: true });
  const upload = join(home, 'uploads', 'a.png');
  writeFileSync(upload, png(5, 5));
  const r = await readyImages({ input: { paths: [upload] }, home, provider: { type: 'claude' } });
  const saved = await agent.fetch(`/sessions/${chat.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ id: 'm', role: 'assistant', content: 'x', tools: [{ command: 'ready_images {}', shown: r.shown }] }] }),
  });
  assert.equal(saved.status, 200);
  const preview = await agent.fetch(`/sessions/${chat.id}/shown/preview`, { method: 'POST', headers: auth, body: JSON.stringify({ path: upload }) });
  assert.equal(preview.status, 200);
  assert.ok(Buffer.from((await preview.json()).data, 'base64').equals(png(5, 5)));
});

/* ---------- the panel ---------- */

test('the Tools tab says whether ready_images is offered, and why not; the card\'s mark names no one tool (D429)', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('\nfunction readyToolRow(');
  assert.ok(at > 0);
  const code = panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
  const node = () => ({
    children: [], dataset: {}, attrs: {},
    append(...k) { this.children.push(...k); },
    setAttribute(k, v) { this.attrs[k] = v; },
  });
  const row = (chatMedia) => new Function('document', 'chatMedia', 'session', `${code}\nreturn readyToolRow();`)({ createElement: node }, chatMedia, { id: 's' });
  const text = (r) => r.children[1].children.map((c) => c.textContent);
  const on = row({ id: 's', ready: { offered: true } });
  assert.equal(on.dataset.info, 'ready_images');
  assert.equal(on.children[0].checked, true);
  assert.equal(on.children[0].disabled, true, 'not a choice');
  assert.deepEqual(text(on), ['ready_images', 'Sends the model pictures to look at in this turn, up to 100, each as it is: your uploads and attached pictures, pictures made here, and this chat’s working folder.']);
  assert.equal(text(row({ id: 's', ready: { offered: false, reason: 'blind' } }))[1], 'Not offered: this chat’s model does not read pictures.');
  assert.equal(text(row({ id: 's', ready: { offered: false, reason: 'no_tools' } }))[1], 'Not offered: this chat’s model cannot call tools.');
  assert.equal(row({ id: 'other', ready: { offered: true } }).children[0].checked, false, 'another chat\'s answer is not this one\'s');
  assert.match(panelJs, /host\.append\(showToolRow\(\)\);\n {2}host\.append\(readyToolRow\(\)\);/);
  assert.match(panelJs, /seen\.title = 'Sent to the model with this tool call, for that turn only\./);
});

test('a picture readied by a bare name keeps its full path on its card, and one kept by its name alone still loads (D485)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const { home, work } = place(t);
  const r = await readyImages({ input: { paths: ['chart.png'] }, home, provider: { type: 'claude' }, workdir: work });
  const full = realpathSync(join(work, 'chart.png'));
  assert.equal(r.shown.files[0].path, full, 'where it was found, not the name asked');
  assert.equal(r.images[0].path, 'chart.png', 'the model is answered by the name it asked');

  // As kept before D485: the name alone as the path, the real path beside it.
  const old = { ...r.shown.files[0], path: 'chart.png' };
  const chat = agent.ctx.sessions.create({ title: 'x' });
  agent.ctx.sessions.update(chat.id, {
    messages: [{ id: 'm', role: 'assistant', content: 'x', tools: [{ command: 'ready_images {}', shown: { files: [old, { ...old, path: 'gone.png', real: join(work, 'gone.png') }] } }] }],
  });
  const preview = (path) => agent.fetch(`/sessions/${chat.id}/shown/preview`, { method: 'POST', headers: auth, body: JSON.stringify({ path }) });
  const got = await preview('chart.png');
  assert.equal(got.status, 200, 'read at the real path it was found at, not against the agent\'s folder');
  assert.ok(Buffer.from((await got.json()).data, 'base64').equals(png(60, 20)));
  const gone = await preview('gone.png');
  assert.equal(gone.status, 404);
  assert.match((await gone.json()).detail, /moved or deleted/);

  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.ok(panelJs.includes(String.raw`const fullPath = /^([A-Za-z]:[\\/]|[\\/])/.test(file.path) || typeof file.real !== 'string' ? file.path : file.real;`));
  assert.match(panelJs, /copyText\(fullPath\)/);
});
