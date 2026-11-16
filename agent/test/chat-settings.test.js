import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { IMAGE_TOOL, pictureRoute, pictureStatus } from '../src/chat/images.js';
import { houseTools, createHouseCalls, pictureRefusal } from '../src/chat/house-tools.js';
import { writeKey } from '../src/providers/api-keys.js';
import { setSelectedModels } from '../src/providers/selection.js';

/**
 * A chat's Settings (D385): which model draws for it, its speech model, and
 * whether `generate_image` is offered — through its own provider or a key's
 * ticked picture model, whatever model is chatting.
 */

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('png')]);

/** A provider that draws without a network; a key one has ticked picture models. */
function maker({ name = 'codex', type = 'codex', pictures = null, tools = true, label = null } = {}) {
  const asked = [];
  return {
    asked,
    name,
    type,
    ...(label ? { label } : {}),
    supportsTools: tools,
    async generateImage(args) {
      asked.push(args);
      return { data: PNG, mediaType: 'image/png', model: args.model ?? 'own-image-model' };
    },
    ...(pictures ? { pictureModels: () => pictures, speechModels: () => [] } : {}),
  };
}

const registry = (...providers) => ({
  resolve(name) {
    const found = providers.find((p) => p.name === name);
    if (!found) throw new Error(`No provider named "${name}".`);
    return found;
  },
  all: () => providers,
});

test('Default: the chat\'s own provider draws — a subscription with its own model, a key with its first ticked picture model', () => {
  const sub = maker();
  const ctx = { providers: registry(sub) };
  assert.deepEqual(pictureStatus(pictureRoute(ctx, { imageModel: null }, sub)), {
    offered: true, setting: 'default', provider: 'codex', label: 'codex', type: 'codex', model: null,
  });
  const key = maker({ name: 'google-studio', type: 'gemini-key', label: 'Studio', pictures: ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'] });
  const route = pictureRoute(ctx, {}, key);
  assert.equal(route.offered, true);
  assert.equal(route.model, 'gemini-3.1-flash-image');
  assert.equal(route.label, 'Studio');
  assert.equal(route.imageProvider, key);
  const bare = maker({ name: 'google-studio', type: 'gemini-key', label: 'Studio', pictures: [] });
  assert.deepEqual(pictureStatus(pictureRoute(ctx, {}, bare)), {
    offered: false, setting: 'default', provider: 'google-studio', label: 'Studio', type: 'gemini-key', reason: 'none_ticked',
  });
});

test('not offered when off, with no model, a model that cannot call tools, or one that cannot draw', () => {
  const ctx = { providers: registry() };
  assert.deepEqual(pictureRoute(ctx, { imageModel: 'off' }, maker()), { offered: false, setting: 'off', reason: 'off' });
  assert.equal(pictureRoute(ctx, {}, null).reason, 'no_model');
  assert.equal(pictureRoute(ctx, {}, maker({ tools: false })).reason, 'no_tools');
  const claude = { name: 'claude', type: 'claude', supportsTools: true };
  assert.equal(pictureRoute(ctx, {}, claude).reason, 'cannot_draw');
  assert.equal(pictureRoute(ctx, null, claude).setting, 'default', 'no session reads as Default');
});

test('a chosen key\'s picture model draws for any chat model that calls tools, while it stays ticked', () => {
  const key = maker({ name: 'openai-o', type: 'codex-key', label: 'O', pictures: ['gpt-image-2', 'gpt-image-1.5'] });
  const ctx = { providers: registry(key) };
  const claude = { name: 'claude', type: 'claude', supportsTools: true };
  const chosen = { imageModel: { provider: 'openai-o', model: 'gpt-image-1.5' } };
  const route = pictureRoute(ctx, chosen, claude);
  assert.equal(route.offered, true);
  assert.deepEqual([route.setting, route.provider, route.label, route.model], ['model', 'openai-o', 'O', 'gpt-image-1.5']);
  assert.equal(route.imageProvider, key, 'the key draws, not the chat model');
  assert.equal(pictureRoute(ctx, chosen, { ...claude, supportsTools: false }).reason, 'no_tools', 'the chat model still has to call it');
  const unticked = pictureRoute(ctx, { imageModel: { provider: 'openai-o', model: 'gpt-image-9' } }, claude);
  assert.deepEqual(pictureStatus(unticked), { offered: false, setting: 'model', provider: 'openai-o', label: 'O', model: 'gpt-image-9', reason: 'unticked' });
  const gone = pictureRoute(ctx, { imageModel: { provider: 'openai-gone', model: 'gpt-image-2' } }, claude);
  assert.deepEqual([gone.offered, gone.reason, gone.label], [false, 'gone', 'openai-gone']);
  // A subscription is never a Settings choice: it names no ticked picture models.
  const sub = maker();
  const viaSub = pictureRoute({ providers: registry(sub) }, { imageModel: { provider: 'codex', model: 'x' } }, claude);
  assert.equal(viaSub.reason, 'gone');
});

test('the tool offered is the drawing provider\'s, and the call goes to it with the chosen model', async (t) => {
  const key = maker({ name: 'openai-o', type: 'codex-key', label: 'O', pictures: ['gpt-image-2'] });
  const google = maker({ name: 'antigravity', type: 'antigravity' });
  let session = { id: 's1', imageModel: { provider: 'openai-o', model: 'gpt-image-2' } };
  const home = mkdtempSync(join(tmpdir(), 'aida-chatsettings-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ctx = { config: { home }, providers: registry(key, google), sessions: { get: () => session } };
  const tools = houseTools(ctx, session, { provider: google });
  const tool = tools.find((x) => x.name === IMAGE_TOOL);
  assert.ok(tool.input_schema.properties.transparent_background, 'an OpenAI key has transparency, though the chat is Gemini');

  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls(ctx, { turn, sessionId: 's1', provider: google });
  const said = JSON.parse((await house.run(IMAGE_TOOL, { prompt: 'a fox' })).content);
  assert.equal(said.status, 'created');
  assert.equal(said.model, 'gpt-image-2');
  assert.equal(key.asked.length, 1);
  assert.equal(key.asked[0].model, 'gpt-image-2');
  assert.equal(google.asked.length, 0, 'the chat model\'s provider drew nothing');

  // Switched off between the turn starting and the call: said, not drawn.
  session = { ...session, imageModel: 'off' };
  assert.equal(houseTools(ctx, session, { provider: google }).some((x) => x.name === IMAGE_TOOL), false);
  const refused = JSON.parse((await house.run(IMAGE_TOOL, { prompt: 'a fox' })).content);
  assert.deepEqual(refused, { status: 'refused', detail: 'Pictures are switched off in this conversation\'s Settings.' });
  assert.equal(key.asked.length, 1);

  // Default on a subscription asks for no model: it names its own.
  session = { id: 's1', imageModel: null };
  await house.run(IMAGE_TOOL, { prompt: 'a fox' });
  assert.equal('model' in google.asked[0], false);
});

test('each reason a chat cannot draw is said in words', () => {
  for (const reason of ['off', 'no_model', 'no_tools', 'cannot_draw', 'none_ticked', 'gone', 'unticked']) {
    const text = pictureRefusal({ reason, label: 'Studio', model: 'gemini-3.1-flash-image' });
    assert.notEqual(text, 'Pictures cannot be made here.', reason);
  }
  assert.equal(pictureRefusal({ reason: 'unticked', label: 'Studio', model: 'm' }), 'm is no longer ticked on Studio.');
  assert.equal(pictureRefusal({ reason: 'none_ticked', label: 'Studio' }), 'No picture model is ticked on Studio.');
});

/* ---------- through the agent ---------- */

async function agentWithKeys(t) {
  const previous = process.env.AIDA_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'aida-chatsettings-agent-'));
  process.env.AIDA_HOME = dir;
  const models = [
    { id: 'gemini-3.8-flash', methods: ['generateContent'] },
    { id: 'gemini-3.1-flash-image', methods: ['generateContent'] },
    { id: 'gemini-2.5-flash-image', methods: ['generateContent'] },
    { id: 'gemini-3.8-flash-tts', methods: ['generateContent'] },
  ];
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: ['AQ', 'Ab', 'x'.repeat(30)].join('.'), status: 'ok', models }, { home: dir });
  setSelectedModels('google-studio', ['gemini-3.8-flash', 'gemini-2.5-flash-image', 'gemini-3.8-flash-tts'], { home: dir });
  const agent = await startTestAgent({ home: dir });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { home: dir, call };
}

test('a chat\'s Settings are kept on it, checked, and its media says who draws and what can be chosen', async (t) => {
  const { call } = await agentWithKeys(t);
  const { body: session } = await call('POST', '/sessions', {});
  assert.equal(session.imageModel, null);
  assert.equal(session.ttsModel, null);

  const unbound = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.deepEqual(unbound.image, { offered: false, setting: 'default', reason: 'no_model' });
  assert.equal(unbound.chat, null, 'no model, nothing to say about it (D415)');
  assert.equal(unbound.tts, null);
  assert.deepEqual(unbound.choices, {
    image: [{ provider: 'google-studio', label: 'Studio', type: 'gemini-key', model: 'gemini-2.5-flash-image' }],
    speech: [{ provider: 'google-studio', label: 'Studio', type: 'gemini-key', model: 'gemini-3.8-flash-tts' }],
  }, 'only what is ticked, by use');

  await call('PATCH', `/sessions/${session.id}`, { provider: 'google-studio', model: 'gemini-3.8-flash' });
  const ownMedia = (await call('GET', `/sessions/${session.id}/media`)).body;
  const own = ownMedia.image;
  assert.deepEqual(own, { offered: true, setting: 'default', provider: 'google-studio', label: 'Studio', type: 'gemini-key', model: 'gemini-2.5-flash-image' });
  assert.deepEqual(ownMedia.chat, { provider: 'google-studio', label: 'Studio', type: 'gemini-key', draws: true }, 'a key draws with its own (D415)');

  for (const bad of [{ imageModel: 'on' }, { imageModel: { provider: 'x' } }, { imageModel: { provider: '', model: 'm' } }, { ttsModel: 'off' }, { ttsModel: { provider: 'x', model: 7 } }]) {
    assert.equal((await call('PATCH', `/sessions/${session.id}`, bad)).status, 400, JSON.stringify(bad));
  }
  const set = await call('PATCH', `/sessions/${session.id}`, {
    imageModel: { provider: 'google-studio', model: 'gemini-2.5-flash-image', extra: 1 },
    ttsModel: { provider: 'google-studio', model: 'gemini-3.8-flash-tts' },
  });
  assert.equal(set.status, 200);
  const stored = (await call('GET', `/sessions/${session.id}`)).body;
  assert.deepEqual(stored.imageModel, { provider: 'google-studio', model: 'gemini-2.5-flash-image' }, 'kept as a name pair, nothing else');
  assert.deepEqual(stored.ttsModel, { provider: 'google-studio', model: 'gemini-3.8-flash-tts' });
  const media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(media.image.setting, 'model');
  assert.deepEqual(media.image.chosen, { provider: 'google-studio', model: 'gemini-2.5-flash-image' });
  assert.deepEqual(media.tts, { provider: 'google-studio', model: 'gemini-3.8-flash-tts', label: 'Studio', ticked: true });

  await call('PUT', '/keys/google-studio/models', { models: ['gemini-3.8-flash'] });
  const unticked = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(unticked.image.reason, 'unticked');
  assert.equal(unticked.tts.ticked, false);

  await call('PATCH', `/sessions/${session.id}`, { imageModel: 'off', ttsModel: null });
  const off = (await call('GET', `/sessions/${session.id}`)).body;
  assert.deepEqual([off.imageModel, off.ttsModel], ['off', null]);
  assert.equal((await call('GET', `/sessions/${session.id}/media`)).body.image.reason, 'off');
  await call('PATCH', `/sessions/${session.id}`, { imageModel: null });
  assert.equal((await call('GET', `/sessions/${session.id}`)).body.imageModel, null, 'back to Default');
  assert.equal((await call('GET', '/sessions/nope/media')).status, 400);
});

test('a chat on Claude: its media says Claude has no image model, and a key\'s image model chosen draws for it (D415)', async (t) => {
  const { call } = await agentWithKeys(t);
  const { body: session } = await call('POST', '/sessions', {});
  await call('PATCH', `/sessions/${session.id}`, { provider: 'claude', model: 'claude-opus-4-1' });
  const media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(media.chat.provider, 'claude');
  assert.equal(media.chat.draws, false);
  assert.equal(media.image.reason, 'cannot_draw');
  assert.deepEqual(media.choices.image.map((c) => c.type), ['gemini-key'], 'only API keys\' image models');

  await call('PATCH', `/sessions/${session.id}`, { imageModel: { provider: 'google-studio', model: 'gemini-2.5-flash-image' } });
  const chosen = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(chosen.chat.draws, false, 'still Claude chatting');
  assert.equal(chosen.image.offered, true);
  assert.equal(chosen.image.provider, 'google-studio');
  assert.equal(chosen.imageParams.family, 'gemini');
});
