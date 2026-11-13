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
} from '../src/chat/images.js';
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

test('the tool: a prompt is required, the shapes are listed, and transparency only where Codex has it', () => {
  const codex = imageTool({ type: 'codex' });
  assert.equal(codex.name, IMAGE_TOOL);
  assert.deepEqual(codex.input_schema.required, ['prompt']);
  assert.deepEqual(codex.input_schema.properties.aspect_ratio.enum, ASPECT_RATIOS);
  assert.equal(codex.input_schema.properties.reference_images.maxItems, MAX_REFERENCES);
  assert.ok(codex.input_schema.properties.transparent_background);
  assert.equal(imageTool({ type: 'antigravity' }).input_schema.properties.transparent_background, undefined);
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

  assert.match((await readReferences([outside], home)).refused, /not in the agent's uploads or downloads folder/);
  assert.match((await readReferences([join(uploads, 'linked', 'secret.png')], home)).refused, /not in the agent's uploads or downloads folder/,
    'a link inside pointing out is out');
  assert.match((await readReferences([join(uploads, 'notes.txt')], home)).refused, /not a PNG, JPEG, WebP or GIF/);
  assert.match((await readReferences([join(uploads, 'gone.png')], home)).refused, /not on this machine/);
  assert.match((await readReferences(Array(MAX_REFERENCES + 1).fill(join(uploads, 'ok.png')), home)).refused, /At most 5/);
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
  assert.match((await readReferences([join(home, 'downloads-old', 'x.png')], home)).refused, /not in the agent's uploads or downloads folder/);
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
