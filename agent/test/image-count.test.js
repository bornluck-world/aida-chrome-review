import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readDownloads } from '../src/downloads.js';
import { ProviderError } from '../src/providers/base.js';
import { IMAGE_TOOL, imageTool, makeImage, conversationPictures, pictureParams } from '../src/chat/images.js';
import { IMAGE_COUNT_MAX, imageParamsTable } from '../src/chat/image-params.js';
import { createHouseCalls } from '../src/chat/house-tools.js';
import { runRecord, startScribe } from '../src/chat/scribe.js';
import { createTurns } from '../src/chat/turns.js';
import { encodePng } from '../src/chat/cutout.js';

/**
 * `count` on `generate_image` (D436): up to four versions of one picture in
 * one call, on every route. The same request is sent that many times at once,
 * each picture kept as one is, and every one drawn in the chat. Left out, it
 * is one, and the call is what it was.
 */

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fake png body')]);

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-count-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A provider that draws; `fail(n)` says whether its n-th request (from 0) fails. */
function fakeMaker({ type = 'codex', fail = () => null, cost = undefined } = {}) {
  const asked = [];
  let open = 0;
  let most = 0;
  return {
    asked,
    get most() { return most; },
    name: type,
    type,
    supportsTools: true,
    async generateImage(args) {
      const n = asked.length;
      asked.push(args);
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      const err = fail(n);
      if (err) throw err;
      return { data: Buffer.concat([PNG, Buffer.from(` #${n}`)]), mediaType: 'image/png', model: 'fake-image-1', size: '1024x1024', ...(cost !== undefined ? { cost } : {}) };
    },
  };
}

test('every tool has count, 1 to 4, and says to use it for versions rather than calling again', () => {
  for (const provider of [{ type: 'codex' }, { type: 'antigravity' }, { type: 'gemini-key' }, { type: 'codex-key' }]) {
    const count = imageTool(provider).input_schema.properties.count;
    assert.deepEqual([count.type, count.minimum, count.maximum], ['integer', 1, IMAGE_COUNT_MAX], provider.type);
    assert.match(count.description, /Leave it out for 1/);
  }
  const router = imageTool({ type: 'openrouter-key', pictureModels: () => [] }).input_schema.properties.count;
  assert.equal(router.maximum, 4, 'OpenRouter too');
  assert.match(imageTool({ type: 'codex' }).description, /set count \(up to 4\) in one call rather than calling again/);
});

test('Settings → Image has a Pictures row for every family, default 1, 1–4', () => {
  const row = imageParamsTable(null).find((r) => r.name === 'count');
  assert.equal(row.label, 'Pictures');
  for (const family of ['gemini', 'openai', 'openrouter']) {
    assert.deepEqual([row[family].default, row[family].values], ['1', ['1', '2', '3', '4']], family);
  }
  assert.ok(pictureParams({ offered: true, type: 'antigravity' }).params.some((r) => r.name === 'count'));
});

test('count 4: four requests at once, four pictures saved, each named on the result and carried for the chat', async (t) => {
  const home = tempHome(t);
  const provider = fakeMaker();
  const r = await makeImage({ provider, input: { prompt: 'A red kite', count: 4 }, home, sessionId: 's1' });
  assert.equal(provider.asked.length, 4);
  assert.equal(provider.most, 4, 'sent at the same time, not one after another');
  assert.ok(provider.asked.every((a) => a.prompt === 'A red kite'), 'the same request each time');
  assert.equal(r.payload.status, 'created');
  assert.equal(r.payload.pictures.length, 4);
  assert.equal(new Set(r.payload.pictures.map((p) => p.path)).size, 4, 'four files, none overwritten');
  assert.ok(r.payload.pictures.every((p) => existsSync(p.path)));
  assert.equal(r.payload.path, undefined, 'several are listed, not one');
  assert.equal(r.payload.asked, undefined, 'all made: nothing to say');
  assert.match(r.payload.detail, /see the 4 pictures in the chat/);
  assert.deepEqual(r.madeImages.map((i) => i.path), r.payload.pictures.map((p) => p.path));
  assert.equal(r.image, r.madeImages[0], 'the first is the run\'s picture, as before');
  assert.equal(Object.values(readDownloads(home)).filter((d) => d.sessionId === 's1').length, 4);
  assert.match(r.note, /^Made 4 pictures · fake-image-1 · /);
});

test('left out, it is one, and the result is as it was', async (t) => {
  const home = tempHome(t);
  const provider = fakeMaker();
  const r = await makeImage({ provider, input: { prompt: 'A red kite' }, home });
  assert.equal(provider.asked.length, 1);
  assert.equal(r.payload.pictures, undefined);
  assert.ok(existsSync(r.payload.path));
  assert.equal(r.madeImages, undefined);
  assert.match(r.note, /^Made a picture · /);
  const one = await makeImage({ provider: fakeMaker(), input: { prompt: 'x', count: 1 }, home });
  assert.ok(one.payload.path && !one.payload.pictures, 'count 1 is the same');
});

test('a count outside 1–4, or not a whole number, is refused before anything is asked', async (t) => {
  const home = tempHome(t);
  for (const count of [0, 5, 2.5, '2', null]) {
    const provider = fakeMaker();
    const r = await makeImage({ provider, input: { prompt: 'x', count }, home });
    if (count === null) {
      assert.equal(r.payload.status, 'created', 'null is left out');
      continue;
    }
    assert.equal(r.payload.status, 'refused', String(count));
    assert.match(r.payload.detail, /count is a whole number from 1 to 4/);
    assert.equal(provider.asked.length, 0);
  }
});

test('some fail: the rest are kept, and how many and why is said once', async (t) => {
  const home = tempHome(t);
  const quota = new ProviderError('image_failed', 'quota spent');
  const r = await makeImage({ provider: fakeMaker({ fail: (n) => (n % 2 ? quota : null) }), input: { prompt: 'x', count: 4 }, home });
  assert.equal(r.payload.status, 'created');
  assert.equal(r.payload.pictures.length, 2);
  assert.equal(r.payload.asked, 4);
  assert.match(r.payload.detail, /^2 of 4 could not be made: quota spent\./);
  assert.equal(r.madeImages.length, 2);
  assert.match(r.note, /^Made 2 of 4 pictures/);
});

test('all fail: failed (or stopped) as one did, and nothing saved', async (t) => {
  const home = tempHome(t);
  const quota = new ProviderError('image_failed', 'quota spent');
  const r = await makeImage({ provider: fakeMaker({ fail: () => quota }), input: { prompt: 'x', count: 3 }, home });
  assert.deepEqual([r.payload.status, r.payload.detail, r.note], ['failed', 'quota spent', 'The picture could not be made']);
  const controller = new AbortController();
  controller.abort();
  const stopped = await makeImage({
    provider: fakeMaker({ fail: () => new ProviderError('aborted', 'Stopped.') }), input: { prompt: 'x', count: 3 }, home, signal: controller.signal,
  });
  assert.equal(stopped.payload.status, 'stopped');
  assert.equal(existsSync(join(home, 'downloads')), false);
});

test('each picture is kept as one is: cut out from green one by one, and OpenRouter\'s costs added up', async (t) => {
  const home = tempHome(t);
  // Green with a red dot, which a cut-out turns transparent around the dot.
  const w = 8;
  const rgba = Buffer.alloc(w * w * 4);
  for (let i = 0; i < w * w; i += 1) rgba.set(i === 27 ? [255, 0, 0, 255] : [0, 255, 0, 255], i * 4);
  const green = encodePng({ width: w, height: w, data: rgba });
  const gemini = {
    type: 'antigravity', name: 'antigravity', supportsTools: true, asked: [],
    async generateImage(args) { this.asked.push(args); return { data: green, mediaType: 'image/png', model: 'g' }; },
  };
  const cut = await makeImage({ provider: gemini, input: { prompt: 'a dot', count: 2, transparent_background: true }, home });
  assert.equal(gemini.asked.length, 2);
  assert.ok(gemini.asked.every((a) => /pure green/.test(a.prompt)));
  assert.deepEqual(cut.payload.pictures.map((p) => p.transparent), ['emulated', 'emulated']);
  assert.match(cut.note, / · cut out · /);

  const router = { ...fakeMaker({ type: 'openrouter-key', cost: 0.25 }), pictureModels: () => [] };
  const priced = await makeImage({ provider: router, input: { prompt: 'x', count: 3 }, home });
  assert.equal(priced.payload.cost, 0.75, 'what all of them cost');
  assert.match(priced.note, / · \$0\.75 · /);
});

test('the house call carries every picture on its end, and the transcript keeps them all', async (t) => {
  const home = tempHome(t);
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls({ config: { home }, sessions: { get: () => null } }, { turn, sessionId: 's1', provider: fakeMaker() });
  const said = await house.run(IMAGE_TOOL, { prompt: 'A kite', count: 3 });
  assert.equal(said.isError, false);
  const end = events.find((e) => e.type === 'tool_finished');
  assert.equal(end.madeImages.length, 3);
  assert.equal(end.image.path, end.madeImages[0].path);
  const record = runRecord({ jobId: end.jobId, command: 'generate_image {}', state: 'finished', exitCode: 0, image: end.image, madeImages: end.madeImages.map((i) => ({ ...i, data: 'AAAA' })) }, '');
  assert.deepEqual(record.madeImages.map((i) => i.path), end.madeImages.map((i) => i.path));
  assert.ok(record.madeImages.every((i) => !('data' in i)), 'where they are, never their bytes');
  events.length = 0;
  await house.run(IMAGE_TOOL, { prompt: 'One kite' });
  assert.equal(events.find((e) => e.type === 'tool_finished').madeImages, undefined, 'one picture, as before');
});

test('every picture a call made is offered back as a reference', () => {
  const session = {
    messages: [{
      role: 'assistant',
      content: 'ok',
      tools: [{ command: 'generate_image {}', image: { path: '/d/a.png' }, madeImages: [{ path: '/d/a.png' }, { path: '/d/b.png' }, { path: '/d/c.png' }] }],
    }],
  };
  assert.deepEqual(conversationPictures(session).map((p) => p.path).sort(), ['/d/a.png', '/d/b.png', '/d/c.png']);
});

test('the panel draws every picture a call made, and one where it made one', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('\nfunction madeImagesOf(');
  assert.ok(at >= 0);
  const madeImagesOf = new Function(`${panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2)}\nreturn madeImagesOf;`)();
  const a = { stored: 'a' };
  const b = { stored: 'b' };
  assert.deepEqual(madeImagesOf({ image: a, madeImages: [a, b] }), [a, b]);
  assert.deepEqual(madeImagesOf({ image: a }), [a]);
  assert.deepEqual(madeImagesOf({ image: a, madeImages: [] }), [a]);
  assert.deepEqual(madeImagesOf({}), []);
  // Every place a picture is drawn goes through it: live, a late opener, and a reread.
  assert.equal((panelJs.match(/for \(const image of madeImagesOf\(/g) ?? []).length, 3);
  assert.doesNotMatch(panelJs, /addMadeImage\([^)]*\.image\)/, 'no place draws only the first');
  assert.match(panelJs, /\.\.\.\(Array\.isArray\(run\.madeImages\) \? \{ madeImages: run\.madeImages \} : \{\}\)/, 'kept when the panel saves the turn');
});

test('the saved transcript keeps every picture, from the turn\'s own record', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  const made = ['a', 'b'].map((n) => ({ stored: `${n}.png`, folder: 'downloads', path: `/h/downloads/${n}.png`, name: `${n}.png`, mediaType: 'image/png', bytes: 9, model: 'm' }));
  say({ type: 'tool_started', jobId: 'h-1', command: 'generate_image {}' });
  say({ type: 'tool_finished', jobId: 'h-1', exitCode: 0, note: 'Made 2 pictures', output: '{}', image: made[0], madeImages: made });
  say({ type: 'text', text: 'ok' });
  await scribe.close();
  const [run] = written.at(-1).tools;
  assert.deepEqual(run.madeImages, made);
  assert.deepEqual(run.image, made[0]);
});
