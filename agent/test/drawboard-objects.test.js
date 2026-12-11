import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent } from './helpers.js';
import { encodePng } from '../src/chat/cutout.js';
import { namesFrom, objectsPrompt, shownPicture } from '../src/chat/board-objects.js';
import { decodePng } from '../src/chat/cutout.js';

/**
 * Find them (D630): the objects in a picture on the board, named by the
 * conversation's own model and not written into the conversation.
 */

const BOARD = 'c-mwm902m5-6y1e';
const json = { 'content-type': 'application/json' };
const png = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) });

async function boardWith(t, { answer = 'Objects: lantern, red bicycle, plant pots.', type = 'claude', session = true } = {}) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const asked = [];
  const chat = {
    name: 'claude-sub', type, model: 'standing-model',
    options: { efforts: ['low', 'medium', 'high'] },
    async *stream(req) {
      asked.push(req);
      if (answer instanceof Error) throw answer;
      yield { type: 'text', text: answer };
      yield { type: 'done', stopReason: 'end_turn', usage: { input: 900, output: 12 } };
    },
  };
  agent.ctx.providers = { all: () => [chat], resolve: (n) => { if (n !== chat.name) throw new Error(`no ${n}`); return chat; } };
  const real = agent.ctx.sessions.get.bind(agent.ctx.sessions);
  agent.ctx.sessions.get = (id) => (session && id === BOARD ? { id, title: 'Street', provider: 'claude-sub', model: 'chat-model', messages: [] } : real(id));
  const headers = { authorization: `Bearer ${agent.token}` };
  const call = async (path, { method = 'GET', body, raw } = {}) => {
    const res = await agent.fetch(`/boards/${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? json : {}), ...(raw ? { 'content-type': 'image/png' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : raw,
    });
    return { status: res.status, body: await res.json() };
  };
  await call(BOARD, { method: 'PUT', body: { width: 160, height: 90, layers: [{ id: 'l001', kind: 'image', name: 'Street', w: 160, h: 90 }], opsSeen: 0 } });
  await call(`${BOARD}/layers/l001`, { method: 'PUT', raw: png(160, 90) });
  return { agent, call, asked };
}

test('the chat’s own model is shown the picture, asked for names alone, and its answer read as a list', async (t) => {
  const { call, asked } = await boardWith(t);
  const who = await call(`${BOARD}/objects`);
  assert.deepEqual(who.body, { model: 'chat-model', why: null });
  const got = await call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001' } });
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.names, ['lantern', 'red bicycle', 'plant pots']);
  assert.equal(got.body.model, 'chat-model');
  const [req] = asked;
  assert.equal(req.model, 'chat-model', 'the conversation’s model, not the provider’s standing one');
  assert.deepEqual(req.tools, [], 'nothing to reach for');
  assert.equal(req.effort, 'low', 'the least reasoning offered');
  assert.equal(req.messages.length, 1, 'the question alone: not the conversation');
  const [text, picture] = req.messages[0].content;
  assert.match(text.text, /^Name the separate objects in this picture/);
  assert.equal(picture.type, 'image');
  assert.equal(picture.mediaType, 'image/png');
});

test('for a part, its parts; the name of what it is cut from is said', async (t) => {
  const { call, asked } = await boardWith(t, { answer: 'basket, wheels, frame' });
  const got = await call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001', part: true, of: 'Bicycle' } });
  assert.deepEqual(got.body.names, ['basket', 'wheels', 'frame']);
  assert.match(asked[0].messages[0].content[0].text, /one thing, "Bicycle", cut out\. Name its parts/);
});

test('not offered for a model that takes no pictures, nor a board with no conversation', async (t) => {
  const { call, asked } = await boardWith(t, { type: 'local' });
  const who = await call(`${BOARD}/objects`);
  assert.match(who.body.why, /standing-model does not take pictures/);
  const got = await call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001' } });
  assert.equal(got.status, 409);
  assert.equal(got.body.error, 'cannot_see');
  assert.equal(asked.length, 0, 'nothing sent');

  const none = await boardWith(t, { session: false });
  assert.match((await none.call(`${BOARD}/objects`)).body.why, /no conversation/);
  assert.equal((await none.call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001' } })).body.error, 'no_conversation');
});

test('a failure, or an answer naming nothing, says so', async (t) => {
  const failed = await boardWith(t, { answer: new Error('overloaded') });
  const got = await failed.call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001' } });
  assert.equal(got.status, 502);
  assert.match(got.body.detail, /chat-model could not be asked: overloaded/);
  const empty = await boardWith(t, { answer: 'I cannot tell what is in this picture, sorry about that.' });
  assert.equal((await empty.call(`${BOARD}/objects`, { method: 'POST', body: { layer: 'l001' } })).body.error, 'none_named');
});

test('what a model puts round the names is left out', () => {
  assert.deepEqual(namesFrom('1. Lantern\n2. Bicycle\n- plant pots'), ['Lantern', 'Bicycle', 'plant pots']);
  assert.deepEqual(namesFrom('```\nlantern, lantern, "awning".\n```'), ['lantern', 'awning']);
  assert.equal(namesFrom(Array.from({ length: 30 }, (_, i) => `thing ${i}`).join(', ')).length, 12);
  assert.match(objectsPrompt(), /at most 12/);
});

test('shown no larger than 1024 px, see-through parts on white', () => {
  const big = encodePng({ width: 3000, height: 1500, data: Buffer.alloc(3000 * 1500 * 4, 0) });
  const got = shownPicture(big, 'image/png');
  assert.deepEqual([got.width, got.height], [1024, 512]);
  const px = decodePng(got.data);
  assert.deepEqual([...px.data.subarray(0, 4)], [255, 255, 255, 255]);
});
