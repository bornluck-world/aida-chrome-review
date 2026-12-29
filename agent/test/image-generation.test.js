import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { startTestAgent } from './helpers.js';
import { readDownloads } from '../src/downloads.js';
import { ProviderError } from '../src/providers/base.js';
import {
  IMAGE_TOOL, ASPECT_RATIOS, MAX_REFERENCES, imageTool, imageTypeOf, imageFileName, readReferences, makeImage, canMakeImages,
  conversationPictures, takesMask, pngSize, pngHasAlpha, checkParams, pictureParams, maskKind, maskGuide, MASK_GUIDE_PROMPT, readKept, sameShape,
} from '../src/chat/images.js';
import {
  GEMINI_RATIOS, OPENAI_RATIOS, GEMINI_RESOLUTIONS, OPENAI_RESOLUTIONS, CUTOUT_PROMPT,
  OPENAI_MAX_EDGE, OPENAI_MAX_PIXELS, OPENAI_MIN_PIXELS, imageFamily, imageParamsTable, openaiImageSize,
} from '../src/chat/image-params.js';
import { cutOut, decodePng, encodePng, keyGreen } from '../src/chat/cutout.js';
import { decodePicture, keepOutsideMask, resample } from '../src/chat/mask-paste.js';
import { COMMAND_MAX } from '../src/chat/house-tools.js';
import { houseTools, createHouseCalls, HOUSE_TOOLS } from '../src/chat/house-tools.js';
import { runRecord } from '../src/chat/scribe.js';
import { createCodexProvider, codexImageSize, CODEX_IMAGE_MODEL } from '../src/providers/codex.js';
import { createAntigravityProvider, ANTIGRAVITY_IMAGE_MODEL } from '../src/providers/antigravity.js';
import { saveSub } from '../src/subs/store.js';
import { forgetAccess as forgetCodex } from '../src/subs/codex/auth.js';
import { forgetAccess as forgetAntigravity } from '../src/subs/antigravity/auth.js';

/**
 * `generate_image` (D378): a picture made by the conversation's own Codex or
 * Antigravity subscription, saved to `.aida/downloads/` (D396), shown in the panel, and
 * handed back to the model as a path. Every backend here is a fake; the
 * request shapes are the ones measured in docs/image-generation-findings.md.
 */

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fake png body')]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('fake jpeg body')]);

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-images-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function jwt(inSeconds) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + inSeconds })}.sig`;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The real one, put back after each test whatever was stubbed in between. */
const REAL_FETCH = globalThis.fetch;

/** Swap `fetch` for a route table; every call is kept with its parsed body. */
function stubFetch(t, route) {
  const real = REAL_FETCH;
  const calls = [];
  globalThis.fetch = async (u, init = {}) => {
    const url = String(u);
    let body = null;
    try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
    calls.push({ url, headers: init.headers ?? {}, body });
    return route(url, init, calls.length);
  };
  t.after(() => { globalThis.fetch = real; });
  return calls;
}

/** A provider that makes pictures without a network. */
function fakeMaker({ data = PNG, mediaType = 'image/png', fail = null, model = 'fake-image-1' } = {}) {
  const asked = [];
  return {
    asked,
    name: 'codex',
    type: 'codex',
    supportsTools: true,
    async generateImage(args) {
      asked.push(args);
      if (fail) throw fail;
      return { data, mediaType, model, size: '1024x1024' };
    },
  };
}

/* ---------- the tool ---------- */

test('the tool: a prompt is required, the shapes are listed, and transparency for both families (D411)', () => {
  const codex = imageTool({ type: 'codex' });
  assert.equal(codex.name, IMAGE_TOOL);
  assert.deepEqual(codex.input_schema.required, ['prompt']);
  assert.deepEqual(codex.input_schema.properties.aspect_ratio.enum, OPENAI_RATIOS);
  assert.equal(codex.input_schema.properties.reference_images.maxItems, MAX_REFERENCES);
  assert.ok(codex.input_schema.properties.transparent_background);
  assert.match(imageTool({ type: 'antigravity' }).input_schema.properties.transparent_background.description, /cut out/,
    'Gemini: emulated, and it says so');
  assert.deepEqual(imageTool({ type: 'other' }).input_schema.properties.aspect_ratio.enum, ASPECT_RATIOS, 'no family: the old shapes');
  assert.equal(imageTool({ type: 'other' }).input_schema.properties.transparent_background, undefined);
  assert.match(codex.description, /path/);
});

test('offered wherever the conversation\'s provider can make a picture, and nowhere else', () => {
  const session = { id: 's1' };
  const names = (provider, opts = {}) => houseTools({ config: {} }, session, { provider, ...opts }).map((t) => t.name);
  assert.ok(names(fakeMaker()).includes(IMAGE_TOOL));
  assert.ok(!names({ name: 'claude', type: 'claude', supportsTools: true }).includes(IMAGE_TOOL));
  assert.ok(!names(fakeMaker(), { delegated: true }).includes(IMAGE_TOOL), 'not to a conversation running as an agent');
  assert.ok(HOUSE_TOOLS.has(IMAGE_TOOL), 'dispatched with the house tools');
  assert.equal(canMakeImages(null), false);
});

test('a picture\'s type comes from its bytes; the file name from the prompt', () => {
  assert.equal(imageTypeOf(PNG), 'image/png');
  assert.equal(imageTypeOf(JPEG), 'image/jpeg');
  assert.equal(imageTypeOf(Buffer.from('RIFF0000WEBPVP8 ')), 'image/webp');
  assert.equal(imageTypeOf(Buffer.from('GIF89a')), 'image/gif');
  assert.equal(imageTypeOf(Buffer.from('%PDF-1.7')), null);
  assert.equal(imageFileName('A Blue Robot, holding a flower!', 'image/png'), 'a-blue-robot-holding-a-flower.png');
  assert.equal(imageFileName('猫', 'image/jpeg'), 'image.jpg');
});

test('Codex sizes: square, wide and tall; anything else is the model\'s choice', () => {
  assert.equal(codexImageSize('1:1'), '1024x1024');
  assert.equal(codexImageSize('16:9'), '1536x1024');
  assert.equal(codexImageSize('9:16'), '1024x1536');
  assert.equal(codexImageSize(null), 'auto');
});

/* ---------- reference pictures ---------- */

test('reference pictures come only from the uploads or downloads folder, links followed, and must be pictures', async (t) => {
  const home = tempHome(t);
  assert.match((await readReferences(['/x.png'], home)).refused, /no saved pictures to use yet/, 'neither folder made yet');
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, 'ok.png'), PNG);
  writeFileSync(join(uploads, 'notes.txt'), 'not a picture');
  const outside = join(home, 'secret.png');
  writeFileSync(outside, PNG);
  // A folder link rather than a file one: Windows makes a junction without
  // Developer Mode or admin, where a file symlink is EPERM; POSIX ignores the
  // type. Either way realpath follows it out of uploads.
  const away = join(home, 'away');
  mkdirSync(away);
  writeFileSync(join(away, 'secret.png'), PNG);
  symlinkSync(away, join(uploads, 'linked'), 'junction');

  const ok = await readReferences([join(uploads, 'ok.png')], home);
  assert.equal(ok.references.length, 1);
  assert.equal(ok.references[0].mediaType, 'image/png');
  assert.equal(Buffer.from(ok.references[0].data, 'base64').equals(PNG), true);

  assert.match((await readReferences([outside], home)).refused, /not a picture attached in this chat, nor in the agent's uploads, downloads/);
  assert.match((await readReferences([join(uploads, 'linked', 'secret.png')], home)).refused, /not a picture attached in this chat, nor in the agent's uploads, downloads/,
    'a link inside pointing out is out');
  assert.match((await readReferences([join(uploads, 'notes.txt')], home)).refused, /not a PNG, JPEG, WebP or GIF/);
  assert.match((await readReferences([join(uploads, 'gone.png')], home)).refused, /not on this machine/);
  assert.match((await readReferences(Array(MAX_REFERENCES + 1).fill(join(uploads, 'ok.png')), home)).refused, /At most 100 reference pictures/);
  assert.match((await readReferences('x.png', home)).refused, /is a list of paths/);
  assert.deepEqual(await readReferences(undefined, home), { references: [] });
});

test('a picture made earlier, in downloads, can be changed; one beside the folder cannot (D396)', async (t) => {
  const home = tempHome(t);
  const downloads = join(home, 'downloads');
  mkdirSync(downloads, { recursive: true });
  writeFileSync(join(downloads, 'made.png'), PNG);
  // A name that starts as the folder's does, but is not in it.
  mkdirSync(join(home, 'downloads-old'));
  writeFileSync(join(home, 'downloads-old', 'x.png'), PNG);
  const ok = await readReferences([join(downloads, 'made.png')], home);
  assert.equal(ok.references.length, 1, 'only downloads exists, and it is enough');
  assert.match((await readReferences([join(home, 'downloads-old', 'x.png')], home)).refused, /not a picture attached in this chat, nor in the agent's uploads, downloads/);
});

/* ---------- making one ---------- */

test('a made picture is saved to the downloads folder with its conversation, and the model is told where, not shown it', async (t) => {
  const home = tempHome(t);
  const provider = fakeMaker();
  const made = await makeImage({ provider, input: { prompt: 'A blue robot', aspect_ratio: '16:9' }, home, sessionId: 's-9' });
  assert.equal(made.payload.status, 'created');
  assert.ok(made.payload.path.startsWith(join(home, 'downloads') + sep), 'downloads, not uploads (D396)');
  assert.equal(existsSync(join(home, 'uploads')), false);
  assert.equal(made.image.folder, 'downloads');
  const line = readDownloads(home)[made.image.stored];
  assert.equal(line.name, 'a-blue-robot.png');
  assert.equal(line.kind, 'image');
  assert.equal(line.sessionId, 's-9');
  assert.equal(line.mediaType, 'image/png');
  assert.equal(line.model, 'fake-image-1');
  assert.equal(made.image.bytes, PNG.length);
  assert.match(made.payload.detail, /Manage → Files → Downloads/);
  assert.equal(readFileSync(made.payload.path).equals(PNG), true);
  assert.equal(made.payload.mediaType, 'image/png');
  assert.equal(made.payload.model, 'fake-image-1');
  assert.ok(!JSON.stringify(made.payload).includes(PNG.toString('base64')), 'no picture in what the model reads');
  assert.deepEqual(provider.asked[0], { prompt: 'A blue robot', aspectRatio: '16:9', transparent: false, references: [], signal: undefined });
  assert.equal(made.image.stored, made.payload.path.split(/[\\/]/).at(-1));
  assert.equal(made.image.name, 'a-blue-robot.png');
  assert.match(made.note, /^Made a picture · fake-image-1/);
});

test('changing a picture hands the references to the provider and says so', async (t) => {
  const home = tempHome(t);
  const first = await makeImage({ provider: fakeMaker(), input: { prompt: 'a cat' }, home });
  const provider = fakeMaker({ data: JPEG, mediaType: 'image/jpeg' });
  const made = await makeImage({
    provider, input: { prompt: 'make it red', reference_images: [first.payload.path], transparent_background: true }, home,
  });
  assert.equal(made.payload.status, 'created');
  assert.equal(provider.asked[0].references.length, 1);
  assert.equal(provider.asked[0].transparent, true);
  assert.deepEqual(made.image.edited, [first.payload.path]);
  assert.match(made.note, /^Changed a picture/);
  assert.ok(made.payload.path.endsWith('.jpg'));
});

test('what the provider returns is typed by its bytes, not by what it says', async (t) => {
  const home = tempHome(t);
  const made = await makeImage({ provider: fakeMaker({ data: JPEG, mediaType: 'image/png' }), input: { prompt: 'x' }, home });
  assert.equal(made.payload.mediaType, 'image/jpeg');
});

test('refusals and failures are payloads for the model, never throws', async (t) => {
  const home = tempHome(t);
  const status = async (input, provider = fakeMaker()) => (await makeImage({ provider, input, home })).payload;
  assert.equal((await status({ prompt: '  ' })).status, 'refused');
  assert.match((await status({ prompt: 'x', aspect_ratio: '5:1' })).detail, /aspect_ratio is one of/);
  assert.match((await status({ prompt: 'x' }, { name: 'claude' })).detail, /cannot make pictures/);
  const failed = await status({ prompt: 'x' }, fakeMaker({ fail: new ProviderError('image_failed', 'quota spent') }));
  assert.deepEqual([failed.status, failed.detail], ['failed', 'quota spent']);
  const controller = new AbortController();
  controller.abort();
  const stopped = await makeImage({
    provider: fakeMaker({ fail: new ProviderError('aborted', 'Stopped.') }), input: { prompt: 'x' }, home, signal: controller.signal,
  });
  assert.equal(stopped.payload.status, 'stopped');
  assert.equal(existsSync(join(home, 'uploads')), false, 'nothing saved for a failure');
  assert.equal(existsSync(join(home, 'downloads')), false, 'nothing saved for a failure');
});

test('the house call says it on the card and carries the picture on its end', async (t) => {
  const home = tempHome(t);
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls({ config: { home }, sessions: { get: () => null } }, { turn, sessionId: 's1', provider: fakeMaker() });
  const said = await house.run(IMAGE_TOOL, { prompt: 'A blue robot' });
  assert.equal(said.isError, false);
  const result = JSON.parse(said.content);
  assert.equal(result.status, 'created');
  const end = events.find((e) => e.type === 'tool_finished');
  assert.equal(end.exitCode, 0);
  assert.equal(end.image.path, result.path);
  assert.equal(readDownloads(home)[end.image.stored].sessionId, 's1', 'the house call names its conversation');
  assert.match(end.note, /Made a picture/);
  assert.match(events.find((e) => e.type === 'tool_started').command, /^generate_image /);
});

test('the transcript keeps where the picture is, never its bytes', () => {
  const record = runRecord({
    jobId: 'h-1', command: 'generate_image {}', state: 'finished', exitCode: 0, note: 'Made a picture',
    image: { stored: 'a.png', folder: 'downloads', path: '/x/a.png', name: 'a.png', mediaType: 'image/png', bytes: 9, model: 'm', data: 'AAAA', extra: 1 },
  }, '');
  assert.deepEqual(record.image, { stored: 'a.png', folder: 'downloads', path: '/x/a.png', name: 'a.png', mediaType: 'image/png', bytes: 9, model: 'm' });
});

/* ---------- a picture plus a prompt (D408) ---------- */

test('D408: a conversation\'s pictures, newest first — attached by their line, made by their run — deduped and capped', () => {
  const session = {
    messages: [
      { role: 'user', content: 'Image on this machine: /h/uploads/a.png (cat.png) · 12 KB — the same picture is attached to this message when the model can see.\n\ndraw it' },
      { role: 'assistant', content: 'ok', tools: [{ command: 'generate_image {}', image: { path: '/h/downloads/m1.png', name: 'm1.png' } }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'File on this machine: /w/conv/photo 1.jpg (photo 1.jpg) · 3 MB · .jpg — read it with a shell command, in parts if it is large.' },
          { type: 'text', text: 'File on this machine: /w/conv/notes.txt (notes.txt) · 1 KB · .txt — read it.' },
          { type: 'image', mediaType: 'image/png', data: 'AAAA' },
        ],
      },
      { role: 'user', content: 'Image on this machine: /h/uploads/a.png (cat.png) · 12 KB — again' },
    ],
  };
  assert.deepEqual(conversationPictures(session), [
    { path: '/h/uploads/a.png', name: 'cat.png', from: 'attached' },
    { path: '/w/conv/photo 1.jpg', name: 'photo 1.jpg', from: 'attached' },
    { path: '/h/downloads/m1.png', name: 'm1.png', from: 'made' },
  ], 'a text file is not a picture; the same picture twice is listed once, where it was newest');
  assert.equal(conversationPictures(session, 2).length, 2);
  assert.deepEqual(conversationPictures(null), []);
  assert.deepEqual(conversationPictures({ messages: [{ role: 'user', content: 'Image on this machine: is a phrase' }] }), []);
});

test('D408: the tool says it takes a picture plus a prompt, and lists the chat\'s pictures by path', () => {
  const bare = imageTool({ type: 'antigravity' });
  assert.match(bare.description, /from a prompt alone, or from pictures plus a prompt/);
  assert.match(bare.description, /pass its path in `reference_images`/);
  assert.doesNotMatch(bare.description, /Pictures in this conversation/, 'nothing listed when there is none');
  const listed = imageTool({ type: 'antigravity' }, {
    pictures: [{ path: '/h/uploads/a.png', name: 'cat.png', from: 'attached' }, { path: '/h/downloads/m.png', from: 'made' }],
  });
  assert.match(listed.description, /Pictures in this conversation, newest first/);
  assert.match(listed.description, /\n- \/h\/uploads\/a\.png \(cat\.png\) — attached by the user/);
  assert.match(listed.description, /\n- \/h\/downloads\/m\.png — made by generate_image/);

  const session = { id: 's1', messages: [{ role: 'user', content: 'Image on this machine: /h/uploads/a.png (cat.png) · 1 KB' }] };
  const offered = houseTools({ config: {} }, session, { provider: fakeMaker() }).find((tool) => tool.name === IMAGE_TOOL);
  assert.match(offered.description, /\/h\/uploads\/a\.png \(cat\.png\) — attached by the user/, 'the turn\'s tool lists them');
});

test('D408: a reference by file name alone, from the chat\'s folder, or attached from anywhere; anything else still refused', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, 'ok.png'), PNG);
  const workdir = join(home, 'conv');
  mkdirSync(workdir);
  writeFileSync(join(workdir, 'here.jpg'), JPEG);
  const elsewhere = join(home, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, 'picked.png'), PNG);
  writeFileSync(join(elsewhere, 'other.png'), PNG);

  const byName = await readReferences(['ok.png'], home);
  assert.equal(byName.references?.length, 1, 'a bare name is looked for in the folders');
  assert.match((await readReferences(['nope.png'], home)).refused, /not on this machine/);
  assert.match((await readReferences([join('..', 'elsewhere', 'other.png')], home)).refused, /not on this machine/,
    'a relative path is its name in the folders, never a way out');

  assert.match((await readReferences([join(workdir, 'here.jpg')], home)).refused, /cannot be used/, 'no workdir, no folder');
  const inFolder = await readReferences([join(workdir, 'here.jpg')], home, { workdir });
  assert.equal(inFolder.references?.[0]?.mediaType, 'image/jpeg', 'the chat\'s own folder');
  assert.equal((await readReferences(['here.jpg'], home, { workdir })).references?.length, 1, 'and by name there');

  const attached = [join(elsewhere, 'picked.png')];
  assert.equal((await readReferences([join(elsewhere, 'picked.png')], home, { attached })).references?.length, 1, 'attached in the chat');
  assert.equal((await readReferences(['picked.png'], home, { attached })).references?.length, 1, 'by its name too');
  assert.match((await readReferences([join(elsewhere, 'other.png')], home, { attached })).refused, /not a picture attached in this chat/,
    'its neighbour was never attached');
});

test('D408: the house call hands an attached picture to the image model with the prompt', async (t) => {
  const home = tempHome(t);
  const elsewhere = join(home, 'desk');
  mkdirSync(elsewhere);
  const picked = join(elsewhere, 'photo.png');
  writeFileSync(picked, PNG);
  const provider = fakeMaker();
  const session = { id: 's1', messages: [{ role: 'user', content: `File on this machine: ${picked} (photo.png) · 1 KB · .png — read it.` }] };
  const turn = { id: 'n-2', emit: () => {}, signal: new AbortController().signal };
  const house = createHouseCalls({ config: { home }, sessions: { get: () => session } }, { turn, sessionId: 's1', provider });
  const said = await house.run(IMAGE_TOOL, { prompt: 'Make it a watercolour', reference_images: ['photo.png'] });
  assert.equal(JSON.parse(said.content).status, 'created');
  assert.equal(provider.asked[0].prompt, 'Make it a watercolour');
  assert.equal(provider.asked[0].references.length, 1);
  assert.equal(Buffer.from(provider.asked[0].references[0].data, 'base64').equals(PNG), true, 'the picture went with the words');
});

test('D409: up to 100 references, and no more than 100 MB of them together', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, 'ok.png'), PNG);
  assert.equal(MAX_REFERENCES, 100);
  assert.equal(imageTool({ type: 'codex' }).input_schema.properties.reference_images.maxItems, 100);
  const hundred = await readReferences(Array(100).fill(join(uploads, 'ok.png')), home);
  assert.equal(hundred.references?.length, 100, 'a hundred are taken');
  // 18 MB each, under the one-picture limit; six of them are over the total.
  const big = join(uploads, 'big.png');
  writeFileSync(big, Buffer.concat([PNG, Buffer.alloc(18 * 1024 * 1024 - PNG.length)]));
  assert.equal((await readReferences(Array(5).fill(big), home)).references?.length, 5, '90 MB together is under');
  assert.match((await readReferences(Array(6).fill(big), home)).refused, /over 100 MB together/);
});

/* ---------- a mask, through an OpenAI key (D410) ---------- */

/** A PNG header of a size and colour type (6 is RGBA, 2 is RGB), and a body. */
function pngOf(width, height, colourType = 6, extra = '') {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'), ihdr, Buffer.from(`body${extra}`)]);
}

test('D410: mask_image is offered where an OpenAI key draws, and on Gemini as a guide (D421); not on a Codex sign-in', () => {
  assert.ok(imageTool({ type: 'codex-key' }).input_schema.properties.mask_image);
  assert.equal(imageTool({ type: 'codex' }).input_schema.properties.mask_image, undefined, 'Codex sign-in: unmeasured');
  for (const type of ['antigravity', 'antigravity-cli', 'gemini-key']) {
    assert.match(imageTool({ type }).input_schema.properties.mask_image.description, /pixel for pixel.*shown the mask as one more picture/, type);
    assert.equal(maskKind({ type }), 'guide', type);
  }
  assert.doesNotMatch(imageTool({ type: 'codex-key' }).input_schema.properties.mask_image.description, /one more picture/);
  assert.match(imageTool({ type: 'codex-key' }).input_schema.properties.mask_image.description, /outside the mask it is that picture, pixel for pixel/);
  assert.equal(maskKind({ type: 'codex-key' }), 'native');
  assert.equal(maskKind({ type: 'codex' }), null);
  assert.equal(maskKind({ type: 'openrouter-key' }), null, 'OpenRouter documents no mask');
  assert.equal(takesMask({ type: 'codex-key' }), true);
  assert.equal(takesMask({ type: 'antigravity' }), true);
  assert.deepEqual(pngSize(pngOf(640, 480)), { width: 640, height: 480 });
  assert.equal(pngHasAlpha(pngOf(4, 4, 6)), true);
  assert.equal(pngHasAlpha(pngOf(4, 4, 2)), false);
  assert.equal(pngHasAlpha(pngOf(4, 4, 3, 'tRNS')), true, 'a palette with a transparency chunk');
});

test('D410: a mask goes with the edit; a wrong one is refused in words, and nothing is drawn', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  // Real pictures: the area outside the mask is read to pixels before drawing (D423).
  const maskBytes = encodePng(rgba(64, 32, (x) => [0, 0, 0, x < 32 ? 255 : 0]));
  writeFileSync(join(uploads, 'photo.png'), encodePng(rgba(64, 32, () => [9, 9, 9, 255])));
  writeFileSync(join(uploads, 'mask.png'), maskBytes);
  writeFileSync(join(uploads, 'small.png'), pngOf(32, 32, 6));
  writeFileSync(join(uploads, 'flat.png'), pngOf(64, 32, 2));
  writeFileSync(join(uploads, 'mask.jpg'), JPEG);
  const key = () => ({ ...fakeMaker(), type: 'codex-key' });

  const provider = key();
  const made = await makeImage({ provider, input: { prompt: 'a hat', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(made.payload.status, 'created');
  assert.equal(made.payload.masked, true);
  assert.equal(provider.asked[0].mask.mediaType, 'image/png');
  assert.equal(Buffer.from(provider.asked[0].mask.data, 'base64').equals(maskBytes), true);
  const plain = key();
  await makeImage({ provider: plain, input: { prompt: 'a hat', reference_images: ['photo.png'] }, home });
  assert.equal('mask' in plain.asked[0], false, 'no mask asked, none sent');

  const refused = async (input, p = key()) => {
    const out = await makeImage({ provider: p, input: { prompt: 'a hat', ...input }, home });
    assert.equal(p.asked.length, 0, 'nothing drawn');
    return out.payload.detail;
  };
  assert.match(await refused({ mask_image: 'mask.png' }), /needs a picture to edit/);
  assert.match(await refused({ reference_images: ['photo.png'], mask_image: 'small.png' }), /32×32 .* 64×32; they have to be the same size/);
  assert.match(await refused({ reference_images: ['photo.png'], mask_image: 'flat.png' }), /no transparency/);
  assert.match(await refused({ reference_images: ['photo.png'], mask_image: 'mask.jpg' }), /not a PNG/);
  assert.match(await refused({ reference_images: ['photo.png'], mask_image: 'gone.png' }), /not on this machine/);
  assert.match(await refused({ reference_images: ['photo.png'], mask_image: 'mask.png' }, fakeMaker()), /takes no mask/,
    'Codex sign-in: not measured, so not sent');
});

test('D421: on Gemini the mask goes as a black-and-white picture after the others, with words saying what it means', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  // 4×2: the right half transparent (redraw), the left half opaque (keep).
  const mask = encodePng(rgba(4, 2, (x) => [10, 20, 30, x >= 2 ? 0 : 255]));
  writeFileSync(join(uploads, 'photo.png'), encodePng(rgba(4, 2, () => [0, 0, 255, 255])));
  writeFileSync(join(uploads, 'mask.png'), mask);
  writeFileSync(join(uploads, 'solid.png'), encodePng(rgba(4, 2, () => [0, 0, 0, 255])));
  writeFileSync(join(uploads, 'grey16.png'), pngOf(4, 2, 4, 'x'));
  const gemini = () => ({ ...fakeMaker(), type: 'antigravity' });

  const provider = gemini();
  const made = await makeImage({ provider, input: { prompt: 'make it green', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(made.payload.status, 'created');
  assert.equal(made.payload.masked, true);
  const asked = provider.asked[0];
  assert.equal('mask' in asked, false, 'Gemini has no mask field; it is a picture');
  assert.equal(asked.references.length, 2, 'the picture, then the guide');
  assert.equal(asked.references[1].mediaType, 'image/png');
  const guide = decodePng(Buffer.from(asked.references[1].data, 'base64'));
  assert.deepEqual([guide.width, guide.height], [4, 2]);
  const at = (x, y) => [...guide.data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
  assert.deepEqual(at(0, 0), [0, 0, 0, 255], 'kept: black');
  assert.deepEqual(at(3, 1), [255, 255, 255, 255], 'redrawn: white');
  assert.equal(asked.prompt, `make it green\n\n${MASK_GUIDE_PROMPT}`);
  assert.match(MASK_GUIDE_PROMPT, /^The last image is a mask/);
  assert.deepEqual(made.image.edited, ['photo.png'], 'the guide is not one of your pictures');

  // With transparency asked too: the mask's words, then the cutout's.
  const both = gemini();
  await makeImage({ provider: both, input: { prompt: 'a hat', reference_images: ['photo.png'], mask_image: 'mask.png', transparent_background: true }, home });
  assert.equal(both.asked[0].prompt, `a hat\n\n${MASK_GUIDE_PROMPT}\n\n${CUTOUT_PROMPT}`);

  // Nothing to redraw, or a PNG this cannot read: said, nothing drawn.
  for (const [file, why] of [['solid.png', /no transparent pixel/], ['grey16.png', /grey16\.png is a kind of PNG this cannot read/]]) {
    const p = gemini();
    const out = await makeImage({ provider: p, input: { prompt: 'x', reference_images: ['photo.png'], mask_image: file }, home });
    assert.equal(out.payload.status, 'refused', file);
    assert.match(out.payload.detail, why, file);
    assert.equal(p.asked.length, 0);
  }
  assert.match(maskGuide(Buffer.from('nope')).refused, /^The mask is a kind of PNG/);

  // An OpenRouter model still takes none.
  const router = { ...fakeMaker(), type: 'openrouter-key' };
  const no = await makeImage({ provider: router, input: { prompt: 'x', mask_image: 'mask.png' }, home });
  assert.match(no.payload.detail, /takes no mask/);
});

test('D421: through OpenRouter, only Google\'s Gemini models take the guide mask, with room for it among their pictures', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, 'photo.png'), encodePng(rgba(4, 2, () => [0, 0, 255, 255])));
  writeFileSync(join(uploads, 'mask.png'), encodePng(rgba(4, 2, (x) => [0, 0, 0, x >= 2 ? 0 : 255])));
  const refs = (max) => ({ input_references: { type: 'range', min: 0, max }, aspect_ratio: { type: 'enum', values: ['1:1'] } });
  const PARAMS = { 'google/gemini-3.1-flash-image': refs(3), 'google/gemini-tiny': refs(1), 'acme/draw-1': refs(4) };
  const router = (first = 'google/gemini-3.1-flash-image') => ({
    ...fakeMaker(),
    type: 'openrouter-key',
    pictureModels: () => [first],
    imageParamsOf: (m) => PARAMS[m] ?? null,
  });

  assert.equal(maskKind(router(), 'google/gemini-3.1-flash-image'), 'guide');
  assert.equal(maskKind(router()), 'guide', 'the key\'s first ticked, when none is named');
  assert.equal(maskKind(router(), 'acme/draw-1'), null, 'not Gemini: untried, so none');
  assert.equal(maskKind(router(), 'google/gemini-tiny'), null, 'no room for a second picture');

  const tool = imageTool(router(), { model: 'google/gemini-3.1-flash-image' }).input_schema.properties;
  assert.match(tool.mask_image.description, /shown the mask as one more picture/);
  assert.match(tool.reference_images.description, /^Up to 3 pictures.*With a mask, up to 2: the mask is sent as one more\.$/);
  const plain = imageTool(router(), { model: 'acme/draw-1' }).input_schema.properties;
  assert.equal(plain.mask_image, undefined);
  assert.doesNotMatch(plain.reference_images.description, /mask/);

  const p = router();
  const made = await makeImage({ provider: p, model: 'google/gemini-3.1-flash-image', input: { prompt: 'make it green', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(made.payload.status, 'created');
  assert.equal(p.asked[0].references.length, 2);
  assert.equal(p.asked[0].prompt, `make it green\n\n${MASK_GUIDE_PROMPT}`);
  assert.equal('mask' in p.asked[0], false);
  assert.equal(p.asked[0].model, 'google/gemini-3.1-flash-image');

  // The chat's Settings chose the Gemini model, though the key's first ticked is another: still the guide.
  const chosen = router('acme/draw-1');
  await makeImage({ provider: chosen, model: 'google/gemini-3.1-flash-image', input: { prompt: 'x', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(chosen.asked[0].references.length, 2, 'the mask was not dropped');

  // Three pictures and a mask is four, and this model takes three.
  const full = router();
  const over = await makeImage({ provider: full, model: 'google/gemini-3.1-flash-image', input: { prompt: 'x', reference_images: ['photo.png', 'photo.png', 'photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(over.payload.detail, 'This image model takes at most 3 pictures, and the mask is sent as one of them: pass at most 2 in reference_images.');
  assert.equal(full.asked.length, 0);

  const other = await makeImage({ provider: router(), model: 'acme/draw-1', input: { prompt: 'x', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.match(other.payload.detail, /takes no mask/);

  // Settings → Image's OpenRouter column says it for the model that draws.
  const cell = (model) => pictureParams({ offered: true, type: 'openrouter-key', imageProvider: router(), model }).params.find((r) => r.name === 'mask_image').openrouter;
  assert.match(cell('google/gemini-3.1-flash-image').note, /guide picture/);
  assert.equal(cell('acme/draw-1'), null);
  const none = pictureParams({ offered: true, type: 'codex-key', imageProvider: { type: 'codex-key' } }, { openrouterKeys: true });
  assert.match(none.params.find((r) => r.name === 'mask_image').openrouter.note, /^Gemini models only/);
});

test('D421: Settings → Image says Gemini takes a mask as a guide', () => {
  const row = imageParamsTable().find((r) => r.name === 'mask_image');
  assert.deepEqual(row.gemini.values, ['a PNG']);
  assert.match(row.gemini.note, /black-and-white guide picture/);
});

/* ---------- parameters per family, the cutout, the whole command (D411) ---------- */

/** 16×8: the left half pure green, the right half red. Made with jpeg-js's encoder at quality 95. */
const GREEN_RED_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgoBAgICAgICBQMDBQoHBgcKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCv/AABEIAAgAEAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APWK/wArz/FM+A6/tA/7KD//2Q==', 'base64');

/** RGBA pixels of w×h from a function of (x, y) → [r, g, b, a]. */
function rgba(w, h, at) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) data.set(at(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

const alphaAt = (image, x, y) => image.data[(y * image.width + x) * 4 + 3];

test('D411: the families, and every ratio and resolution each takes', () => {
  for (const type of ['antigravity', 'antigravity-cli', 'gemini-key']) assert.equal(imageFamily({ type }), 'gemini', type);
  for (const type of ['codex', 'codex-key']) assert.equal(imageFamily({ type }), 'openai', type);
  assert.equal(imageFamily({ type: 'claude' }), null);
  assert.deepEqual(GEMINI_RATIOS, ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1']);
  assert.deepEqual(OPENAI_RATIOS, GEMINI_RATIOS.slice(0, 10), 'OpenAI: the ones no wider than 3:1');
  assert.deepEqual(GEMINI_RESOLUTIONS, ['512', '1K', '2K', '4K']);
  assert.deepEqual(OPENAI_RESOLUTIONS, ['1K', '2K', '4K']);

  const gemini = imageTool({ type: 'antigravity' }).input_schema.properties;
  assert.deepEqual(gemini.aspect_ratio.enum, GEMINI_RATIOS);
  assert.deepEqual(gemini.resolution.enum, GEMINI_RESOLUTIONS);
  for (const name of ['quality', 'output_compression']) assert.equal(gemini[name], undefined, name);
  assert.deepEqual(gemini.output_format.enum, ['png', 'jpeg'], 'png or jpeg on every Gemini model (D646)');
  assert.ok(gemini.mask_image, 'a mask, as a guide (D421)');
  const openai = imageTool({ type: 'codex-key' }).input_schema.properties;
  assert.deepEqual(openai.resolution.enum, OPENAI_RESOLUTIONS);
  assert.deepEqual(openai.quality.enum, ['low', 'medium', 'high', 'auto']);
  assert.deepEqual(openai.output_format.enum, ['png', 'jpeg', 'webp']);
  assert.deepEqual([openai.output_compression.minimum, openai.output_compression.maximum], [0, 100]);
  assert.equal(imageTool({ type: 'other' }).input_schema.properties.resolution, undefined);
});

test('D411: an OpenAI size from a resolution and a ratio, inside gpt-image-2\'s limits', () => {
  assert.equal(openaiImageSize(null, null), 'auto');
  assert.equal(openaiImageSize(null, '16:9'), '1536x1024', 'no resolution: the Codex client\'s size');
  assert.equal(openaiImageSize(null, '4:5'), '816x1024', 'a ratio it never had: exact, at 1K');
  assert.equal(openaiImageSize('1K', null), '1024x1024');
  assert.equal(openaiImageSize('2K', '16:9'), '2048x1152');
  assert.equal(openaiImageSize('4K', '16:9'), '3840x2160');
  assert.equal(openaiImageSize('4K', '9:16'), '2160x3840');
  assert.equal(openaiImageSize('4K', '1:1'), '2880x2880', 'square 4K is past 8.3 MP, so it shrinks');
  assert.equal(openaiImageSize('1K', '21:9'), '1248x528', 'under 655,360 pixels, so it grows');
  for (const resolution of OPENAI_RESOLUTIONS) {
    for (const ratio of OPENAI_RATIOS) {
      const [w, h] = openaiImageSize(resolution, ratio).split('x').map(Number);
      const where = `${resolution} ${ratio}: ${w}x${h}`;
      assert.equal(w % 16, 0, where);
      assert.equal(h % 16, 0, where);
      assert.ok(Math.max(w, h) <= OPENAI_MAX_EDGE, where);
      assert.ok(w * h <= OPENAI_MAX_PIXELS && w * h >= OPENAI_MIN_PIXELS, where);
      assert.ok(Math.max(w, h) / Math.min(w, h) <= 3, where);
    }
  }
});

test('D411: a value the drawing backend doesn\'t take is refused in words', () => {
  const gemini = { type: 'antigravity' };
  const openai = { type: 'codex' };
  assert.equal(checkParams(gemini, { aspect_ratio: '8:1', resolution: '4K' }).resolution, '4K');
  assert.match(checkParams(openai, { aspect_ratio: '8:1' }).refused, /aspect_ratio is one of 1:1, .*21:9\./);
  assert.match(checkParams(openai, { resolution: '512' }).refused, /resolution is one of 1K, 2K, 4K/);
  assert.match(checkParams(gemini, { resolution: '1k' }).refused, /resolution is one of 512, 1K, 2K, 4K/, 'Gemini wants the K upper-case');
  for (const [name, value] of [['quality', 'high'], ['output_compression', 50]]) {
    assert.match(checkParams(gemini, { [name]: value }).refused, new RegExp(`takes no ${name}; it is OpenAI's`), name);
  }
  assert.match(checkParams(openai, { quality: 'max' }).refused, /quality is one of low, medium, high, auto/);
  assert.match(checkParams(openai, { output_format: 'gif' }).refused, /output_format is one of png, jpeg, webp/);
  assert.match(checkParams(openai, { output_compression: 50 }).refused, /for jpeg or webp only/);
  // Beside png, which takes none, it is left out and said (D666).
  const png = checkParams(openai, { output_format: 'png', output_compression: 50 });
  assert.deepEqual([png.refused, png.compression, png.ignored], [undefined, null, ['output_compression: png takes none']]);
  assert.match(checkParams(openai, { output_format: 'jpeg', output_compression: 101 }).refused, /0 to 100/);
  assert.match(checkParams(openai, { output_format: 'jpeg', transparent_background: true }).refused, /JPEG has no transparency/);
  assert.equal(checkParams(openai, { output_format: 'webp', output_compression: 0, transparent_background: true }).compression, 0);
  assert.match(checkParams({ type: 'other' }, { transparent_background: true }).refused, /cannot make a transparent background/);
});

test('D411: the asked parameters reach the provider; a refused one draws nothing', async (t) => {
  const home = tempHome(t);
  const provider = fakeMaker();
  await makeImage({ provider, home, input: { prompt: 'a fox', aspect_ratio: '21:9', resolution: '2K', quality: 'high', output_format: 'webp', output_compression: 80 } });
  const asked = provider.asked[0];
  assert.deepEqual(
    [asked.aspectRatio, asked.resolution, asked.quality, asked.outputFormat, asked.compression],
    ['21:9', '2K', 'high', 'webp', 80],
  );
  const plain = fakeMaker();
  await makeImage({ provider: plain, home, input: { prompt: 'a fox' } });
  for (const name of ['resolution', 'quality', 'outputFormat', 'compression']) assert.equal(name in plain.asked[0], false, name);
  const refused = fakeMaker();
  const out = await makeImage({ provider: refused, home, input: { prompt: 'a fox', quality: 'max' } });
  assert.equal(out.payload.status, 'refused');
  assert.equal(refused.asked.length, 0);
});

test('D411: the cutout — green keyed out of a JPEG and a PNG, the rest kept, written as RGBA PNG', () => {
  const fromJpeg = cutOut(GREEN_RED_JPEG, 'image/jpeg');
  assert.equal(fromJpeg.mediaType, 'image/png');
  const back = decodePng(fromJpeg.data);
  assert.deepEqual([back.width, back.height], [16, 8]);
  assert.equal(alphaAt(back, 2, 4), 0, 'green is gone');
  assert.equal(alphaAt(back, 13, 4), 255, 'red is kept');
  assert.ok(fromJpeg.cleared > 0.3 && fromJpeg.cleared <= 0.5, `about half cleared (${fromJpeg.cleared})`);

  // A PNG with an edge pixel half green: it fades, and its spill goes.
  const png = encodePng(rgba(4, 1, (x) => [[0, 255, 0, 255], [120, 200, 120, 255], [200, 40, 40, 255], [30, 30, 200, 255]][x]));
  const keyed = decodePng(cutOut(png, 'image/png').data);
  assert.equal(alphaAt(keyed, 0, 0), 0);
  const edge = alphaAt(keyed, 1, 0);
  assert.ok(edge > 0 && edge < 255, `the edge fades (${edge})`);
  assert.equal(keyed.data[4 + 1], 120, 'its green spill held to red/blue');
  assert.deepEqual([alphaAt(keyed, 2, 0), alphaAt(keyed, 3, 0)], [255, 255], 'red and blue kept');

  assert.match(cutOut(encodePng(rgba(2, 2, () => [200, 40, 40, 255])), 'image/png').failed, /no green background/);
  assert.match(cutOut(Buffer.from('nope'), 'image/jpeg').failed, /could not be read/);
  assert.match(cutOut(Buffer.from('GIF89a'), 'image/gif').failed, /not cut out/);
  const grey = keyGreen(rgba(1, 1, () => [90, 90, 90, 255]));
  assert.equal(grey.cleared, 0);
});

test('D411: transparency on Gemini — drawn on green, cut out, saved as PNG; on OpenAI, asked natively', async (t) => {
  const home = tempHome(t);
  const gemini = { ...fakeMaker({ data: GREEN_RED_JPEG, mediaType: 'image/jpeg' }), type: 'antigravity' };
  const made = await makeImage({ provider: gemini, home, input: { prompt: 'a red block', transparent_background: true } });
  assert.equal(gemini.asked[0].prompt, `a red block\n\n${CUTOUT_PROMPT}`, 'asked for green');
  assert.equal(gemini.asked[0].transparent, false, 'not passed on: Gemini has no switch');
  assert.equal(made.payload.transparent, 'emulated');
  assert.equal(made.payload.mediaType, 'image/png');
  assert.match(made.image.name, /\.png$/);
  assert.match(made.note, /cut out/);
  assert.equal(alphaAt(decodePng(readFileSync(made.payload.path)), 1, 1), 0);

  const flat = { ...fakeMaker({ data: encodePng(rgba(2, 2, () => [200, 40, 40, 255])) }), type: 'gemini-key' };
  const kept = await makeImage({ provider: flat, home, input: { prompt: 'x', transparent_background: true } });
  assert.equal(kept.payload.status, 'created', 'a failed cutout still gives the picture');
  assert.equal(kept.payload.transparent, 'not done');
  assert.match(kept.payload.detail, /not made transparent: no green background/);

  const openai = fakeMaker();
  const native = await makeImage({ provider: openai, home, input: { prompt: 'x', transparent_background: true } });
  assert.equal(openai.asked[0].prompt, 'x');
  assert.equal(openai.asked[0].transparent, true);
  assert.equal(native.payload.transparent, 'native');
});

test('D411: Settings → Image gets both families\' parameters, every value, and which one draws', () => {
  const table = imageParamsTable();
  const row = (name) => table.find((r) => r.name === name);
  assert.deepEqual(row('resolution').gemini.values, GEMINI_RESOLUTIONS);
  assert.deepEqual(row('resolution').openai.values, OPENAI_RESOLUTIONS);
  assert.deepEqual(row('aspect_ratio').gemini.values, GEMINI_RATIOS, 'every ratio, none elided');
  assert.deepEqual(row('aspect_ratio').openai.values, OPENAI_RATIOS);
  assert.match(row('transparent_background').gemini.note, /emulated/);
  assert.equal(row('quality').gemini, null, 'a parameter one family lacks');
  assert.equal(pictureParams({ offered: true, imageProvider: { type: 'gemini-key' } }).family, 'gemini');
  assert.equal(pictureParams({ offered: true, type: 'codex' }).family, 'openai');
  assert.equal(pictureParams({ offered: false, type: 'codex' }).family, null, 'nothing draws, nothing highlighted');
});

test('D411: the card shows the whole command, capped only against a runaway', async (t) => {
  const home = tempHome(t);
  const events = [];
  const turn = { id: 'n-3', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls({ config: { home }, sessions: { get: () => null } }, { turn, sessionId: 's1', provider: fakeMaker() });
  const prompt = `A long prompt ${'with many words '.repeat(60)}end.`;
  await house.run(IMAGE_TOOL, { prompt, aspect_ratio: '16:9' });
  const command = events.find((e) => e.type === 'tool_started').command;
  assert.equal(command, `generate_image ${JSON.stringify({ prompt, aspect_ratio: '16:9' })}`, 'every character, no ellipsis');
  events.length = 0;
  await house.run(IMAGE_TOOL, { prompt: 'x'.repeat(COMMAND_MAX + 10) });
  assert.match(events.find((e) => e.type === 'tool_started').command, /… \(\d+ more characters\)$/);
});

/* ---------- Codex, as the Codex client asks ---------- */

function codexProvider(t) {
  const home = tempHome(t);
  forgetCodex();
  t.after(() => forgetCodex());
  saveSub('codex', { refreshToken: 'r-1', accessToken: jwt(3600), accountId: 'acct-1' }, { home });
  return createCodexProvider({ name: 'codex', config: { home } });
}

test('Codex: images/generations with the client\'s body and headers; the picture comes back as bytes', async (t) => {
  const provider = codexProvider(t);
  const calls = stubFetch(t, () => json({ created: 1, output_format: 'png', size: '1536x1024', data: [{ b64_json: PNG.toString('base64'), generation_id: 'g' }] }));
  const made = await provider.generateImage({ prompt: 'A robot', aspectRatio: '16:9', transparent: true, references: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/codex/images/generations');
  assert.deepEqual(calls[0].body, {
    prompt: 'A robot', model: CODEX_IMAGE_MODEL, background: 'transparent', quality: 'auto', size: '1536x1024',
  });
  const h = calls[0].headers;
  assert.match(h.authorization, /^Bearer /);
  assert.equal(h['ChatGPT-Account-Id'], 'acct-1');
  assert.match(h['x-codex-image-turn-id'], /^[0-9a-f-]{36}$/);
  assert.ok(h['user-agent']);
  assert.equal(made.data.equals(PNG), true);
  assert.equal(made.mediaType, 'image/png');
  assert.equal(made.size, '1536x1024');
});

test('Codex: with pictures to change it is images/edits, each as a data URL', async (t) => {
  const provider = codexProvider(t);
  const calls = stubFetch(t, () => json({ data: [{ b64_json: PNG.toString('base64') }] }));
  await provider.generateImage({ prompt: 'red', references: [{ mediaType: 'image/jpeg', data: JPEG.toString('base64') }] });
  assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/codex/images/edits');
  assert.deepEqual(calls[0].body.images, [{ image_url: `data:image/jpeg;base64,${JPEG.toString('base64')}` }]);
  assert.equal(calls[0].body.background, 'opaque');
  assert.equal(calls[0].body.size, 'auto');
});

test('Codex: a 5xx is tried once more; a refusal is said with its reason', async (t) => {
  const provider = codexProvider(t);
  const calls = stubFetch(t, (url, init, n) => (n === 1 ? json({ error: { message: 'busy' } }, 503) : json({ data: [{ b64_json: PNG.toString('base64') }] })));
  await provider.generateImage({ prompt: 'x' });
  assert.equal(calls.length, 2);

  const refused = codexProvider(t);
  stubFetch(t, () => json({ error: { message: 'content policy' } }, 400));
  await assert.rejects(refused.generateImage({ prompt: 'x' }), (err) => err.code === 'image_failed' && /HTTP 400\): content policy/.test(err.message));
});

/* ---------- Antigravity, as the IDE asks ---------- */

function antigravityProvider(t) {
  const home = tempHome(t);
  forgetAntigravity();
  t.after(() => forgetAntigravity());
  saveSub('antigravity', { refreshToken: 'r-g' }, { home });
  return createAntigravityProvider({ name: 'antigravity', config: { home } });
}

const geminiPicture = (data = JPEG, extra = {}) => json({
  response: {
    candidates: [{ content: { role: 'model', parts: [{ thoughtSignature: 'sig', inlineData: { mimeType: 'image/jpeg', data: data.toString('base64') } }] } }],
    modelVersion: 'gemini-3.1-flash-image',
    ...extra,
  },
});

test('Antigravity: the image model the server names, and generateContent with the picture fields', async (t) => {
  const provider = antigravityProvider(t);
  const calls = stubFetch(t, (url) => {
    if (url.includes('oauth2') || url.endsWith('/token')) return json({ access_token: 'ya-test', expires_in: 3600 });
    if (url.endsWith(':fetchAvailableModels')) return json({ models: {}, imageGenerationModelIds: ['gemini-9-image'] });
    if (url.endsWith(':generateContent')) return geminiPicture();
    return json({}, 404);
  });
  const made = await provider.generateImage({
    prompt: 'A landscape', aspectRatio: '16:9', references: [{ mediaType: 'image/png', data: PNG.toString('base64') }],
  });
  const listed = calls.find((c) => c.url.endsWith(':fetchAvailableModels'));
  assert.deepEqual(listed.body, { project: 'aicode-consumers' }, 'the model list asked as IDE 2.6 asks it (D406)');
  assert.equal('x-goog-api-client' in listed.headers, false);
  const asked = calls.find((c) => c.url.endsWith(':generateContent'));
  assert.equal(asked.body.model, 'gemini-9-image');
  assert.equal(asked.body.userAgent, 'antigravity');
  assert.equal(asked.body.requestType, 'agent');
  assert.deepEqual(asked.body.request.generationConfig, { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } });
  assert.deepEqual(asked.body.request.contents[0].parts, [
    { inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } },
    { text: 'A landscape' },
  ], 'the picture to change first, then the words');
  assert.ok(!asked.url.includes('streamGenerateContent'));
  assert.equal(made.data.equals(JPEG), true);
  assert.equal(made.mediaType, 'image/jpeg');
  assert.equal(made.model, 'gemini-3.1-flash-image');

  await provider.generateImage({ prompt: 'again' });
  assert.equal(calls.filter((c) => c.url.endsWith(':fetchAvailableModels')).length, 1, 'the model is asked for once an hour, not every picture');
  const again = calls.filter((c) => c.url.endsWith(':generateContent')).at(-1);
  assert.deepEqual(again.body.request.generationConfig, { responseModalities: ['IMAGE'] }, 'nothing asked, no imageConfig');

  // D411: a size goes in as imageSize, beside the shape or alone.
  await provider.generateImage({ prompt: 'big', aspectRatio: '21:9', resolution: '4K' });
  assert.deepEqual(calls.filter((c) => c.url.endsWith(':generateContent')).at(-1).body.request.generationConfig.imageConfig,
    { aspectRatio: '21:9', imageSize: '4K' });
  await provider.generateImage({ prompt: 'small', resolution: '512' });
  assert.deepEqual(calls.filter((c) => c.url.endsWith(':generateContent')).at(-1).body.request.generationConfig.imageConfig,
    { imageSize: '512' });
});

test('D411: Codex sign-in — resolution as a size, and quality, format and compression as asked', async (t) => {
  const provider = codexProvider(t);
  const calls = stubFetch(t, () => json({ output_format: 'webp', data: [{ b64_json: PNG.toString('base64') }] }));
  await provider.generateImage({ prompt: 'x', aspectRatio: '16:9', resolution: '4K', quality: 'high', outputFormat: 'webp', compression: 70 });
  assert.deepEqual(calls[0].body, {
    prompt: 'x', model: CODEX_IMAGE_MODEL, background: 'opaque', quality: 'high', output_format: 'webp', output_compression: 70, size: '3840x2160',
  });
  await provider.generateImage({ prompt: 'y', references: [{ mediaType: 'image/png', data: PNG.toString('base64') }], resolution: '1K', aspectRatio: '1:1' });
  assert.equal(calls[1].url.endsWith('/edits'), true);
  assert.equal(calls[1].body.size, '1024x1024');
  assert.equal('output_format' in calls[1].body, false, 'not asked, not sent');
});

test('Antigravity: with no model named it uses its own; an attempt that never answers is tried again', async (t) => {
  const provider = antigravityProvider(t);
  let tries = 0;
  const calls = stubFetch(t, (url) => {
    if (url.includes('oauth2') || url.endsWith('/token')) return json({ access_token: 'ya-test', expires_in: 3600 });
    if (url.endsWith(':fetchAvailableModels')) return json({ models: {} });
    if (url.endsWith(':generateContent')) {
      tries += 1;
      if (tries === 1) throw Object.assign(new Error('timeout awaiting response headers'), { name: 'TimeoutError' });
      return geminiPicture();
    }
    return json({}, 404);
  });
  const made = await provider.generateImage({ prompt: 'x' });
  assert.equal(tries, 2);
  assert.equal(calls.find((c) => c.url.endsWith(':generateContent')).body.model, ANTIGRAVITY_IMAGE_MODEL);
  assert.equal(made.data.equals(JPEG), true);
  assert.equal(calls.find((c) => c.url.endsWith(':generateContent')).body.request.generationConfig.imageConfig, undefined,
    'no shape asked, none sent');
});

test('Antigravity: a spent quota is said at once; words instead of a picture are the reason', async (t) => {
  const provider = antigravityProvider(t);
  let tries = 0;
  stubFetch(t, (url) => {
    if (url.includes('oauth2') || url.endsWith('/token')) return json({ access_token: 'ya-test', expires_in: 3600 });
    if (url.endsWith(':fetchAvailableModels')) return json({ imageGenerationModelIds: ['m'] });
    tries += 1;
    return json({ error: { message: 'Resource has been exhausted (e.g. check quota).' } }, 429);
  });
  await assert.rejects(provider.generateImage({ prompt: 'x' }), (err) => err.code === 'quota_exhausted');
  assert.equal(tries, 1, 'no retry into a spent quota');

  const declining = antigravityProvider(t);
  stubFetch(t, (url) => {
    if (url.includes('oauth2') || url.endsWith('/token')) return json({ access_token: 'ya-test', expires_in: 3600 });
    if (url.endsWith(':fetchAvailableModels')) return json({ imageGenerationModelIds: ['m'] });
    return json({ response: { candidates: [{ content: { parts: [{ text: 'I cannot draw that.' }] } }] } });
  });
  await assert.rejects(declining.generateImage({ prompt: 'x' }), (err) => err.code === 'image_failed' && /I cannot draw that/.test(err.message));
});

test('Stop ends the call where it is', async (t) => {
  const provider = codexProvider(t);
  const controller = new AbortController();
  let reached;
  const asked = new Promise((resolve) => { reached = resolve; });
  // As `fetch` does: an aborted signal rejects, whenever it was aborted.
  stubFetch(t, (url, init) => new Promise((resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (init.signal.aborted) stop();
    else init.signal.addEventListener('abort', stop);
    reached();
  }));
  const pending = provider.generateImage({ prompt: 'x', signal: controller.signal });
  await asked;
  controller.abort();
  await assert.rejects(pending, (err) => err.code === 'aborted');
});

/* ---------- a whole turn ---------- */

test('a turn: the model asks, the picture is saved, drawn from the event, kept on the reply, and the model reads a path', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // Every call's tools: the agent asks the same provider for other things after the turn.
  const seen = { result: null, tools: [] };
  const provider = {
    ...fakeMaker(),
    name: 'maker',
    model: 'm-1',
    async *stream({ messages, tools }) {
      seen.tools.push(...(tools ?? []).map((x) => x.name));
      const last = messages.at(-1);
      const part = Array.isArray(last?.content) ? last.content.find((p) => p.type === 'tool_result') : null;
      if (!part) {
        yield { type: 'tool_use', id: 'c-1', name: IMAGE_TOOL, input: { prompt: 'A blue robot', aspect_ratio: '1:1' } };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      seen.result = JSON.parse(part.content);
      yield { type: 'text', text: 'Here it is.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: provider, resolve: () => provider,
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
  const session = agent.ctx.sessions.create({ title: 'Pictures' });
  agent.ctx.sessions.update(session.id, { provider: 'maker', model: 'm-1' });

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: session.id, messageId: 'm-a', question: { id: 'm-q', content: 'draw' }, messages: [{ role: 'user', content: 'draw' }],
    }),
  });
  const text = await res.text();
  const events = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  assert.ok(seen.tools.includes(IMAGE_TOOL));
  const end = events.find((e) => e.type === 'tool_finished');
  assert.ok(end?.image?.stored, 'the panel is told where the picture is');
  assert.equal(seen.result.status, 'created');
  assert.equal(seen.result.path, end.image.path);
  assert.equal(readFileSync(end.image.path).equals(PNG), true);

  await agent.ctx.sessions.flush?.(session.id);
  const stored = agent.ctx.sessions.get(session.id);
  const reply = stored.messages.find((m) => m.role === 'assistant');
  assert.equal(reply.tools?.[0]?.image?.path, end.image.path, 'a reopened conversation draws it again');
  assert.equal(reply.tools?.[0]?.image?.folder, 'downloads', 'and knows which folder to draw it from');

  // Drawn by the card from Downloads, and listed there with its conversation (D396).
  const auth = { authorization: `Bearer ${agent.token}` };
  const preview = await agent.fetch(`/downloads/${end.image.stored}/preview`, { method: 'POST', headers: auth });
  assert.equal(preview.status, 200);
  const shown = await preview.json();
  assert.deepEqual([shown.name, shown.mediaType, Buffer.from(shown.data, 'base64').equals(PNG)], ['a-blue-robot.png', 'image/png', true]);
  assert.equal((await agent.fetch(`/uploads/${end.image.stored}/preview`, { method: 'POST', headers: auth })).status, 404, 'not an upload');
  assert.equal((await agent.fetch('/downloads/nope.png/preview', { method: 'POST', headers: auth })).status, 404);
  assert.equal((await agent.fetch(`/downloads/${end.image.stored}/preview`, { method: 'POST' })).status, 401, 'it needs the token');
  const listed = (await (await agent.fetch('/downloads', { headers: auth })).json()).files.find((f) => f.stored === end.image.stored);
  assert.equal(listed.kind, 'image');
  assert.deepEqual(listed.conversation, { id: session.id, title: 'Pictures' });
});

/* ---------- a mask kept to the pixel (D423) ---------- */

// An 8×4 JPEG, solid green (0,199,0 decoded), made with sips: what Antigravity sends back.
const GREEN_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAABAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgABAAIAwERAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAf/bAEMBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAf/dAAQAAf/aAAwDAQACEQMRAD8A8nr/AJ7z/lfP/9k=', 'base64');

test('D423: outside the mask the result is the edited picture, pixel for pixel, at its size; inside, the drawing', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  // 4×2 blue; the mask keeps the left column, redraws the right two, and half-keeps column 1.
  writeFileSync(join(uploads, 'photo.png'), encodePng(rgba(4, 2, (x, y) => [10 + x, 20 + y, 230, 255])));
  writeFileSync(join(uploads, 'mask.png'), encodePng(rgba(4, 2, (x) => [0, 0, 0, [255, 128, 0, 0][x]])));
  const pixel = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];

  for (const [type, drawn, kind] of [
    ['antigravity', GREEN_JPEG, 'a JPEG twice the size'],
    ['codex-key', encodePng(rgba(4, 2, () => [0, 200, 0, 255])), 'a PNG the same size'],
  ]) {
    const provider = { ...fakeMaker({ data: drawn, mediaType: imageTypeOf(drawn) }), type };
    const made = await makeImage({ provider, input: { prompt: 'make it green', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
    assert.equal(made.payload.status, 'created', kind);
    assert.equal(made.payload.mediaType, 'image/png', `${kind}: saved lossless`);
    assert.deepEqual([made.payload.width, made.payload.height], [4, 2], `${kind}: the edited picture's size`);
    assert.equal('size' in made.payload, false, `${kind}: the size asked of the model is not the picture's`);
    assert.match(made.payload.detail, /Outside the mask it is photo\.png, pixel for pixel/, kind);
    const out = decodePng(readFileSync(made.payload.path));
    assert.deepEqual(pixel(out, 0, 0), [10, 20, 230, 255], `${kind}: kept exactly`);
    assert.deepEqual(pixel(out, 0, 1), [10, 21, 230, 255], `${kind}: kept exactly`);
    const green = pixel(out, 3, 1);
    assert.ok(green[1] > 190 && green[0] < 10 && green[2] < 10, `${kind}: redrawn ${green}`);
    const half = pixel(out, 1, 0);
    assert.ok(Math.abs(half[2] - 115) <= 2 && Math.abs(half[1] - 110) <= 3, `${kind}: a half-transparent edge blends ${half}`);
  }

  // A drawing that cannot be read is kept as it came, and that is said.
  const odd = { ...fakeMaker(), type: 'antigravity' };
  const asCame = await makeImage({ provider: odd, input: { prompt: 'x', reference_images: ['photo.png'], mask_image: 'mask.png' }, home });
  assert.equal(asCame.payload.status, 'created');
  assert.match(asCame.payload.detail, /^The area outside the mask was not copied back \(.+\); the picture is kept as the model drew it\./);
  assert.doesNotMatch(asCame.payload.detail, /pixel for pixel/);
  assert.equal(readFileSync(asCame.payload.path).equals(PNG), true);
});

test('D423: what would stop the kept area matching is refused before anything is drawn', async (t) => {
  const home = tempHome(t);
  const uploads = join(home, 'uploads');
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, 'photo.png'), encodePng(rgba(4, 2, () => [0, 0, 255, 255])));
  writeFileSync(join(uploads, 'mask.png'), encodePng(rgba(4, 2, (x) => [0, 0, 0, x >= 2 ? 0 : 255])));
  writeFileSync(join(uploads, 'mask8x4.png'), encodePng(rgba(8, 4, (x) => [0, 0, 0, x >= 4 ? 0 : 255])));
  writeFileSync(join(uploads, 'header-only.png'), pngOf(4, 2, 2));
  writeFileSync(join(uploads, 'photo3x2.png'), encodePng(rgba(3, 2, () => [0, 0, 255, 255])));
  writeFileSync(join(uploads, 'mask3x2.png'), encodePng(rgba(3, 2, (x) => [0, 0, 0, x ? 0 : 255])));
  writeFileSync(join(uploads, 'green.jpg'), GREEN_JPEG);
  const refused = async (input, type = 'codex-key') => {
    const p = { ...fakeMaker(), type };
    const out = await makeImage({ provider: p, input: { prompt: 'x', reference_images: ['photo.png'], mask_image: 'mask.png', ...input }, home });
    assert.equal(p.asked.length, 0, 'nothing drawn');
    assert.equal(out.payload.status, 'refused');
    return out.payload.detail;
  };
  assert.equal(await refused({ aspect_ratio: '1:1' }, 'antigravity'), 'With a mask the picture keeps the size of photo.png, 4×2: leave aspect_ratio out.');
  assert.match(await refused({ output_format: 'jpeg' }), /^With a mask the picture is saved as PNG/);
  assert.match(await refused({ output_format: 'webp', output_compression: 50 }), /saved as PNG/);
  assert.match(await refused({ reference_images: ['header-only.png'] }), /^header-only\.png cannot be read here \(.+\), so the area outside the mask could not be kept pixel for pixel/);
  // A JPEG to edit is read too, and its size is checked against the mask's.
  assert.equal(await refused({ reference_images: ['green.jpg'] }), 'The mask is 4×2 and the first reference picture 8×4; they have to be the same size.');

  // Its own shape, and PNG, are fine.
  for (const input of [{ aspect_ratio: '3:2', reference_images: ['photo3x2.png'], mask_image: 'mask3x2.png' }, { output_format: 'png' }, { reference_images: ['green.jpg'], mask_image: 'mask8x4.png' }]) {
    const p = { ...fakeMaker(), type: input.aspect_ratio ? 'antigravity' : 'codex-key' };
    const out = await makeImage({ provider: p, input: { prompt: 'x', reference_images: ['photo.png'], mask_image: 'mask.png', ...input }, home });
    assert.equal(out.payload.status, 'created', JSON.stringify(input));
  }
  // Without a mask nothing of this applies.
  const plain = { ...fakeMaker(), type: 'codex-key' };
  assert.equal((await makeImage({ provider: plain, input: { prompt: 'x', reference_images: ['photo.png'], output_format: 'jpeg', aspect_ratio: '1:1' }, home })).payload.status, 'created');
});

test('D423: the pieces: shape, reading, scaling and pasting', () => {
  assert.equal(sameShape('2:1', { width: 4, height: 2 }), true);
  assert.equal(sameShape('16:9', { width: 1920, height: 1088 }), true, 'within 3%');
  assert.equal(sameShape('4:3', { width: 1920, height: 1080 }), false);
  assert.equal(sameShape('auto', { width: 4, height: 2 }), true, 'not a ratio: not judged');

  assert.deepEqual([...decodePicture(GREEN_JPEG, 'image/jpeg').data.subarray(0, 4)], [0, 199, 0, 255]);
  assert.throws(() => decodePicture(Buffer.from('RIFF0000WEBP'), 'image/webp'), /image\/webp is not read here/);

  // Shrinking past 2× averages; growing is bilinear; the same size is the same picture.
  const checker = rgba(4, 4, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  assert.deepEqual([...resample(checker, 2, 2).data.subarray(0, 4)], [128, 128, 128, 255]);
  assert.deepEqual([...resample(checker, 1, 1).data.subarray(0, 4)], [128, 128, 128, 255]);
  // One bright corner pixel in 8×8 counts in the 1×1 it shrinks to: every pixel is averaged in, none skipped.
  const dot = rgba(8, 8, (x, y) => (x || y ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  assert.deepEqual([...resample(dot, 1, 1).data.subarray(0, 4)], [4, 4, 4, 255]);
  const ramp = rgba(2, 1, (x) => [x * 200, 0, 0, 255]);
  assert.deepEqual([...resample(ramp, 4, 1).data].filter((_, i) => i % 4 === 0), [0, 50, 150, 200]);
  assert.equal(resample(checker, 4, 4), checker);
  const tall = resample(rgba(1, 1, () => [7, 8, 9, 10]), 3, 5);
  assert.deepEqual([tall.width, tall.height], [3, 5]);
  assert.deepEqual([...tall.data.subarray(56, 60)], [7, 8, 9, 10]);

  const source = rgba(2, 1, () => [100, 100, 100, 255]);
  const made = rgba(2, 1, () => [0, 0, 0, 0]);
  const mask = rgba(2, 1, (x) => [0, 0, 0, x ? 0 : 255]);
  assert.deepEqual([...keepOutsideMask({ source, mask, made }).data], [100, 100, 100, 255, 0, 0, 0, 0]);
  assert.throws(() => keepOutsideMask({ source, mask: rgba(1, 1, () => [0, 0, 0, 0]), made }), /differ in size/);

  // readKept: a PNG it cannot decode as the mask.
  const first = { path: 'p.png', mediaType: 'image/png', data: encodePng(source).toString('base64') };
  assert.match(readKept(first, { path: 'm.png', data: pngOf(2, 1, 4, 'x').toString('base64') }).refused, /^m\.png is a kind of PNG this cannot read/);
  assert.deepEqual(readKept(first, { path: 'm.png', data: encodePng(mask).toString('base64') }).source.width, 2);
});
