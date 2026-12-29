import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readDownloads } from '../src/downloads.js';
import { ProviderError } from '../src/providers/base.js';
import { IMAGE_TOOL, imageTool, makeImage, conversationPictures, pictureParams, takesCount } from '../src/chat/images.js';
import { IMAGE_COUNT_MAX, imageParamsTable, openrouterSpec } from '../src/chat/image-params.js';
import { createHouseCalls } from '../src/chat/house-tools.js';
import { runRecord, startScribe } from '../src/chat/scribe.js';
import { createTurns } from '../src/chat/turns.js';
import { encodePng } from '../src/chat/cutout.js';

/**
 * `count` on `generate_image` (D436): up to four versions of one picture in
 * one call. Through an API key only, each vendor's own way (D437): OpenAI's
 * `n`, Google's `candidateCount`, OpenRouter's `n` as far as the model lists
 * it. A request short of what it was asked, or refused for its count, is made
 * up one picture a request, once. A sign-in makes one. Left out, it is one.
 */

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fake png body')]);

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-count-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/**
 * A key that draws, `perRequest` pictures at most in one request. `answer(n,
 * i)` says how many the i-th request sends back for n asked, or throws.
 */
function fakeKey({ type = 'codex-key', perRequest = 10, answer = (n) => n, cost = undefined } = {}) {
  const asked = [];
  let open = 0;
  let most = 0;
  return {
    asked,
    get most() { return most; },
    name: type,
    type,
    supportsTools: true,
    picturesPerRequest: () => perRequest,
    pictureModels: () => ['fake-image-1'],
    async generateImage(args) {
      const i = asked.length;
      asked.push(args);
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      const sent = answer(args.count ?? 1, i);
      const pic = (k) => ({ data: Buffer.concat([PNG, Buffer.from(` #${i}.${k}`)]), mediaType: 'image/png' });
      return {
        ...pic(0), model: 'fake-image-1', size: '1024x1024',
        ...(cost !== undefined ? { cost } : {}),
        ...(sent > 1 ? { extra: Array.from({ length: sent - 1 }, (_, k) => pic(k + 1)) } : {}),
      };
    },
  };
}

/* ---------- where it is offered ---------- */

test('count is offered where a key draws, never on a sign-in; the tool says so only where it is', () => {
  for (const type of ['codex-key', 'gemini-key', 'openrouter-key']) {
    const tool = imageTool({ type, pictureModels: () => [] });
    const count = tool.input_schema.properties.count;
    assert.deepEqual([count.type, count.minimum, count.maximum], ['integer', 1, IMAGE_COUNT_MAX], type);
    assert.match(count.description, /Leave it out for 1/);
    assert.match(tool.description, /set count \(up to 4\) in one call rather than calling again/, type);
    assert.equal(takesCount({ type }), true);
  }
  for (const type of ['codex', 'antigravity', 'antigravity-cli']) {
    const tool = imageTool({ type });
    assert.equal(tool.input_schema.properties.count, undefined, type);
    assert.doesNotMatch(tool.description, /set count/, type);
    assert.equal(takesCount({ type }), false);
  }
});

test('a sign-in asked for several refuses in words, before anything is asked', async (t) => {
  const home = tempHome(t);
  for (const type of ['codex', 'antigravity']) {
    const sub = fakeKey({ type });
    const r = await makeImage({ provider: sub, input: { prompt: 'x', count: 2 }, home });
    assert.equal(r.payload.status, 'refused', type);
    assert.match(r.payload.detail, /through an API key only/);
    assert.equal(sub.asked.length, 0);
    const one = await makeImage({ provider: sub, input: { prompt: 'x', count: 1 }, home });
    assert.equal(one.payload.status, 'created', 'count 1 is just one');
  }
});

test('Settings → Image: a Pictures row saying each vendor\'s way, and that a sign-in makes one', () => {
  const row = imageParamsTable(null).find((r) => r.name === 'count');
  assert.equal(row.label, 'Pictures');
  for (const family of ['gemini', 'openai', 'openrouter']) {
    assert.deepEqual([row[family].default, row[family].values], ['1', ['1', '2', '3', '4']], family);
  }
  assert.match(row.gemini.note, /Google key only.*candidateCount.*Antigravity makes one/);
  assert.match(row.openai.note, /OpenAI key only.*\(n\).*Codex sign-in makes one/);
  assert.match(row.openrouter.note, /where the model makes several; else one request per picture/);
  const of = (n) => imageParamsTable(openrouterSpec(n ? { n } : {})).find((r) => r.name === 'count').openrouter.note;
  assert.match(of({ type: 'range', min: 1, max: 6 }), /up to 6 on this model/);
  assert.match(of({ type: 'range', min: 1, max: 1 }), /makes one at a time/);
  assert.match(of(null), /makes one at a time/);
  assert.ok(pictureParams({ offered: true, type: 'antigravity' }).params.some((r) => r.name === 'count'));
});

test('OpenRouter\'s n: its range\'s top, else one', () => {
  assert.equal(openrouterSpec({ n: { type: 'range', min: 1, max: 6 } }).maxCount, 6);
  assert.equal(openrouterSpec({ n: { type: 'range', min: 1, max: 1 } }).maxCount, 1);
  assert.equal(openrouterSpec({}).maxCount, 1);
  assert.equal(openrouterSpec(null).maxCount, 1);
});

/* ---------- how it is asked ---------- */

test('a key that makes several: one request for all of them, every picture saved and named', async (t) => {
  const home = tempHome(t);
  const key = fakeKey();
  const r = await makeImage({ provider: key, input: { prompt: 'A red kite', count: 4 }, home, sessionId: 's1' });
  assert.deepEqual(key.asked.map((a) => a.count), [4], 'one request, n 4');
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

test('a model that makes one at a time: one request per picture, all at once; one that makes some: as few requests as it takes', async (t) => {
  const home = tempHome(t);
  const single = fakeKey({ type: 'openrouter-key', perRequest: 1 });
  const r = await makeImage({ provider: single, input: { prompt: 'x', count: 4 }, home });
  assert.deepEqual(single.asked.map((a) => a.count), [undefined, undefined, undefined, undefined], 'no n past what it takes');
  assert.equal(single.most, 4, 'sent at the same time');
  assert.equal(r.payload.pictures.length, 4);
  const three = fakeKey({ type: 'openrouter-key', perRequest: 3 });
  await makeImage({ provider: three, input: { prompt: 'x', count: 4 }, home });
  assert.deepEqual(three.asked.map((a) => a.count), [3, undefined]);
  const unsaid = { ...fakeKey(), picturesPerRequest: undefined };
  await makeImage({ provider: unsaid, input: { prompt: 'x', count: 2 }, home });
  assert.deepEqual(unsaid.asked.map((a) => a.count), [undefined, undefined], 'a key that says nothing is asked one at a time');
});

test('left out, it is one, and the result is as it was', async (t) => {
  const home = tempHome(t);
  const key = fakeKey();
  const r = await makeImage({ provider: key, input: { prompt: 'A red kite' }, home });
  assert.deepEqual(key.asked.map((a) => a.count), [undefined], 'no count sent');
  assert.equal(r.payload.pictures, undefined);
  assert.ok(existsSync(r.payload.path));
  assert.equal(r.madeImages, undefined);
  assert.match(r.note, /^Made a picture · /);
});

test('a count outside 1–4, or not a whole number, is refused before anything is asked', async (t) => {
  const home = tempHome(t);
  for (const count of [0, 5, 2.5, '2', null]) {
    const key = fakeKey();
    const r = await makeImage({ provider: key, input: { prompt: 'x', count }, home });
    if (count === null) {
      assert.equal(r.payload.status, 'created', 'null is left out');
      continue;
    }
    assert.equal(r.payload.status, 'refused', String(count));
    assert.match(r.payload.detail, /count is a whole number from 1 to 4/);
    assert.equal(key.asked.length, 0);
  }
});

/* ---------- short, refused, failed ---------- */

test('a request that sends fewer: the rest asked once more, one a request; still short, said', async (t) => {
  const home = tempHome(t);
  // The first request (n 4) sends 1; the make-up requests each send their one.
  const once = fakeKey({ answer: (n, i) => (i === 0 ? 1 : n) });
  const r = await makeImage({ provider: once, input: { prompt: 'x', count: 4 }, home });
  assert.deepEqual(once.asked.map((a) => a.count), [4, undefined, undefined, undefined]);
  assert.equal(r.payload.pictures.length, 4);
  assert.equal(r.payload.asked, undefined);
  // A model that sends one whatever n is: made up one a request.
  const stubborn = fakeKey({ answer: () => 1 });
  const short = await makeImage({ provider: stubborn, input: { prompt: 'x', count: 3 }, home });
  assert.equal(stubborn.asked.length, 3, 'n 3, then two make-up requests of one each');
  assert.equal(short.payload.pictures.length, 3);
  const never = fakeKey({ answer: (n, i) => (i === 0 ? 1 : 0) });
  never.generateImage = (orig => async (args) => {
    const i = never.asked.length;
    if (i > 0) { never.asked.push(args); throw new ProviderError('image_failed', 'declined'); }
    return orig(args);
  })(never.generateImage.bind(never));
  const said = await makeImage({ provider: never, input: { prompt: 'x', count: 3 }, home });
  assert.equal(said.payload.pictures.length, 1);
  assert.equal(said.payload.asked, 3);
  assert.match(said.payload.detail, /^2 of 3 could not be made: declined\./);
  assert.match(said.note, /^Made 1 of 3 pictures/);
});

test('a request refused for its count is asked again one picture a request', async (t) => {
  const home = tempHome(t);
  const key = fakeKey({ type: 'gemini-key', perRequest: 4 });
  const draw = key.generateImage.bind(key);
  key.generateImage = async (args) => {
    if ((args.count ?? 1) > 1) {
      key.asked.push(args);
      throw new ProviderError('count_unsupported', 'gemini-x makes one picture a request');
    }
    return draw(args);
  };
  const r = await makeImage({ provider: key, input: { prompt: 'x', count: 3 }, home });
  assert.deepEqual(key.asked.map((a) => a.count), [3, undefined, undefined, undefined]);
  assert.equal(r.payload.pictures.length, 3);
  assert.equal(r.payload.asked, undefined, 'nothing missing, nothing said');
});

test('some requests fail: the rest are kept, and how many and why is said once', async (t) => {
  const home = tempHome(t);
  const quota = new ProviderError('image_failed', 'quota spent');
  const key = fakeKey({ type: 'openrouter-key', perRequest: 1, answer: (n, i) => { if (i % 2) throw quota; return n; } });
  const r = await makeImage({ provider: key, input: { prompt: 'x', count: 4 }, home });
  assert.equal(key.asked.length, 4, 'a failure is not asked again');
  assert.equal(r.payload.pictures.length, 2);
  assert.equal(r.payload.asked, 4);
  assert.match(r.payload.detail, /^2 of 4 could not be made: quota spent\./);
  assert.equal(r.madeImages.length, 2);
  assert.match(r.note, /^Made 2 of 4 pictures/);
});

test('all fail: failed (or stopped) as one did, and nothing saved', async (t) => {
  const home = tempHome(t);
  const quota = new ProviderError('image_failed', 'quota spent');
  const r = await makeImage({ provider: fakeKey({ answer: () => { throw quota; } }), input: { prompt: 'x', count: 3 }, home });
  assert.deepEqual([r.payload.status, r.payload.detail, r.note], ['failed', 'quota spent', 'The picture could not be made']);
  const controller = new AbortController();
  controller.abort();
  const stopped = await makeImage({
    provider: fakeKey({ answer: () => { throw new ProviderError('aborted', 'Stopped.'); } }), input: { prompt: 'x', count: 3 }, home, signal: controller.signal,
  });
  assert.equal(stopped.payload.status, 'stopped');
  assert.equal(existsSync(join(home, 'downloads')), false);
});

test('each picture is kept as one is: cut out from green one by one, and the requests\' costs added up', async (t) => {
  const home = tempHome(t);
  // Green with a red dot, which a cut-out turns transparent around the dot.
  const w = 8;
  const rgba = Buffer.alloc(w * w * 4);
  for (let i = 0; i < w * w; i += 1) rgba.set(i === 27 ? [255, 0, 0, 255] : [0, 255, 0, 255], i * 4);
  const green = encodePng({ width: w, height: w, data: rgba });
  const gemini = {
    type: 'gemini-key', name: 'g', supportsTools: true, asked: [], picturesPerRequest: () => 4,
    async generateImage(args) {
      this.asked.push(args);
      return { data: green, mediaType: 'image/png', model: 'g', extra: [{ data: green, mediaType: 'image/png' }] };
    },
  };
  const cut = await makeImage({ provider: gemini, input: { prompt: 'a dot', count: 2, transparent_background: true }, home });
  assert.equal(gemini.asked.length, 1);
  assert.match(gemini.asked[0].prompt, /pure green/);
  assert.deepEqual(cut.payload.pictures.map((p) => p.transparent), ['emulated', 'emulated']);
  assert.match(cut.note, / · cut out · /);

  // Two requests at $0.25 each, whatever each carried.
  const router = { ...fakeKey({ type: 'openrouter-key', perRequest: 2, cost: 0.25 }), pictureModels: () => [] };
  const priced = await makeImage({ provider: router, input: { prompt: 'x', count: 3 }, home });
  assert.equal(router.asked.length, 2);
  assert.equal(priced.payload.cost, 0.5, 'what the requests cost, not each picture again');
  assert.match(priced.note, / · \$0\.50 · /);
});

/* ---------- carried to the chat ---------- */

test('the house call carries every picture on its end, and the transcript keeps them all', async (t) => {
  const home = tempHome(t);
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls({ config: { home }, sessions: { get: () => null } }, { turn, sessionId: 's1', provider: fakeKey() });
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

test('D658: Google\'s models that refuse several candidates are asked one a request, all at once, and Settings says so', async () => {
  const { geminiPerRequest, imageParamsTable } = await import('../src/chat/image-params.js');
  for (const m of ['gemini-3.1-flash-image', 'gemini-2.5-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image-preview', 'gemini-nano-banana-3', 'gemini-nano-banana-2.1']) assert.equal(geminiPerRequest(m, 4), 1, m);
  // Nano Banana 3 and 2.1 refused too (D663, D664); a model not known is still asked for several.
  for (const m of ['gemini-nano-banana-3.5', 'gemini-nano-banana-2.15', null]) assert.equal(geminiPerRequest(m, 4), 4, String(m));
  const count = (model) => imageParamsTable(undefined, { geminiModel: model }).find((r) => r.name === 'count').gemini.note;
  assert.match(count('gemini-3.1-flash-image'), /^Google key only: one request per picture, sent at once, as gemini-3\.1-flash-image refuses several in one/);
  assert.match(count('gemini-nano-banana-3'), /^Google key only: one request per picture, sent at once, as gemini-nano-banana-3 refuses several in one/);
  assert.match(count('gemini-nano-banana-2.1'), /^Google key only: one request per picture, sent at once, as gemini-nano-banana-2\.1 refuses several in one/);
  assert.match(count('gemini-4-picture'), /in one request \(candidateCount\), or one request per picture/);
  assert.match(count(null), /every Gemini picture model tried does: Nano Banana 3 and 2\.1, Gemini 3\.1 Flash Image/);
});
