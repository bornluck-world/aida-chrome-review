import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { linkPictures, fillPictures, pictureIndex, pictureRef, hasLinks } from '../src/chat/pictures.js';
import { fillTurnPictures } from '../src/routes/chat.js';

/**
 * A conversation's pictures by link (D483): a panel is sent each as `{ ref,
 * bytes }` and fetches it when it draws it; whatever it sends back has the
 * links filled from what is stored, so the model and the file see the
 * pictures and never a link.
 */

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

const lines = () => [
  { id: 'm-1', role: 'user', at: 1, content: [{ type: 'image', mediaType: 'image/png', data: PNG }, { type: 'text', text: 'what is this' }] },
  { id: 'm-2', role: 'assistant', at: 2, content: 'a dot', sent: [{ role: 'user', content: [{ type: 'tool_result', content: [{ type: 'image', mediaType: 'image/png', data: PNG2 }] }] }] },
  { id: 'm-3', role: 'user', at: 3, content: 'thanks' },
];

test('links and fills round-trip to the very same lines, nested parts included', () => {
  const stored = lines();
  const linked = linkPictures(stored);
  const text = JSON.stringify(linked);
  assert.ok(!text.includes(PNG) && !text.includes(PNG2), 'no picture data left');
  assert.deepEqual(linked[0].content[0], { type: 'image', mediaType: 'image/png', ref: pictureRef(PNG), bytes: 70 });
  assert.equal(linked[2], stored[2], 'a line with no picture is the same object');
  assert.ok(hasLinks(linked));
  assert.equal(hasLinks(stored), false);
  const { value, missing } = fillPictures(linked, pictureIndex(stored));
  assert.deepEqual(missing, []);
  assert.equal(JSON.stringify(value), JSON.stringify(stored), 'field order and all, so a save moves nothing');
  const { missing: gone } = fillPictures(linked, pictureIndex([]));
  assert.equal(gone.length, 2);
  assert.match(pictureRef(PNG), /^[0-9a-f]{32}$/);
});

async function withPictures(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Pictures' });
  agent.ctx.sessions.update(s.id, { messages: lines(), provider: 'p', model: 'p-1' });
  return { agent, id: s.id };
}

test('a conversation is sent with links; inline on asking; each picture at its own address, kept by the browser', async (t) => {
  const { agent, id } = await withPictures(t);
  const got = await (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();
  assert.equal(got.messages[0].content[0].ref, pictureRef(PNG));
  assert.equal(got.messages[0].content[0].data, undefined);
  assert.ok(!JSON.stringify(got).includes(PNG2), 'a round\'s picture too');

  const inline = await (await agent.fetch(`/sessions/${id}?pictures=data`, { headers: auth(agent) })).json();
  assert.equal(inline.messages[0].content[0].data, PNG);

  const res = await agent.fetch(`/sessions/${id}/pictures/${pictureRef(PNG2)}`, { headers: auth(agent) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.deepEqual(await res.json(), { mediaType: 'image/png', data: PNG2 });
  assert.equal((await agent.fetch(`/sessions/${id}/pictures/${'0'.repeat(32)}`, { headers: auth(agent) })).status, 404);
  assert.equal((await agent.fetch(`/sessions/${id}/pictures/nope`, { headers: auth(agent) })).status, 400);
  assert.equal((await agent.fetch(`/sessions/${id}/pictures/${pictureRef(PNG)}`)).status, 401, 'behind the token, as the conversation is');
});

test('a save of linked lines keeps the pictures and moves nothing; a link to nothing is refused; a branch fills from its source', async (t) => {
  const { agent, id } = await withPictures(t);
  const before = agent.ctx.sessions.get(id);
  const got = await (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();
  const save = await agent.fetch(`/sessions/${id}`, {
    method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: got.messages, compactions: [], baseAt: got.at }),
  });
  assert.equal(save.status, 200, await save.clone().text());
  const after = agent.ctx.sessions.get(id);
  assert.equal(after.messages[0].content[0].data, PNG, 'the picture is still on disk');
  assert.equal(after.messages[1].sent[0].content[0].content[0].data, PNG2);
  assert.equal(after.at, before.at, 'the same lines: the transcript did not move');
  assert.equal((await save.json()).messages[0].content[0].data, undefined, 'answered with links too');

  const bad = structuredClone(got.messages);
  bad[0].content[0].ref = 'f'.repeat(32);
  const refused = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: bad }) });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).detail, /a picture linked here is not in this conversation/);
  assert.equal(agent.ctx.sessions.get(id).messages[0].content[0].data, PNG, 'nothing written');

  const branch = agent.ctx.sessions.create({ title: 'Branch' });
  const alone = await agent.fetch(`/sessions/${branch.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: got.messages }) });
  assert.equal(alone.status, 400, 'the new conversation has none of them');
  const from = await agent.fetch(`/sessions/${branch.id}`, {
    method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: got.messages, picturesFrom: id }),
  });
  assert.equal(from.status, 200);
  assert.equal(agent.ctx.sessions.get(branch.id).messages[0].content[0].data, PNG);
  assert.equal(agent.ctx.sessions.get(branch.id).picturesFrom, undefined, 'not stored');
  assert.equal((await agent.fetch(`/sessions/${branch.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ picturesFrom: '../x' }) })).status, 400);
});

test('a turn and a compaction sent with links reach the model with the pictures', async (t) => {
  const { agent, id } = await withPictures(t);
  const seen = [];
  const model = {
    name: 'p', type: 'stub', model: 'p-1', supportsTools: false,
    async *stream({ messages }) {
      seen.push(JSON.parse(JSON.stringify(messages)));
      yield { type: 'text', text: 'Summary of it all.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: model,
    resolve: (name) => { if (name && name !== 'p') throw new ProviderError('unknown_provider', 'no'); return model; },
    list: () => [{ name: 'p', type: 'stub', model: 'p-1', ok: true, isDefault: true }],
  };
  const got = await (await agent.fetch(`/sessions/${id}`, { headers: auth(agent) })).json();
  const history = got.messages.map((m) => ({ role: m.role, content: m.content }));
  const turn = await agent.fetch('/chat', {
    method: 'POST', headers: auth(agent),
    body: JSON.stringify({ provider: 'p', sessionId: id, messageId: 'm-r', messages: [...history, { role: 'user', content: [got.messages[0].content[0], { type: 'text', text: 'again' }] }] }),
  });
  assert.equal(turn.status, 200, await turn.clone().text());
  await turn.text();
  const sent = JSON.stringify(seen.at(-1));
  assert.ok(sent.includes(PNG), 'the history\'s picture, filled');
  assert.ok(!sent.includes('"ref"'), 'no link reaches the model');

  const unknown = await agent.fetch('/chat', {
    method: 'POST', headers: auth(agent),
    body: JSON.stringify({ provider: 'p', sessionId: id, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', ref: 'a'.repeat(32) }] }] }),
  });
  assert.equal(unknown.status, 400);

  const compact = await agent.fetch('/chat/compact', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ provider: 'p', sessionId: id, messages: history }),
  });
  assert.equal(compact.status, 200, await compact.clone().text());

  // The socket's start fills the same way.
  const body = { sessionId: id, messages: structuredClone(history) };
  assert.equal(fillTurnPictures(agent.ctx, body), null);
  assert.equal(body.messages[0].content[0].data, PNG);
});

test('the panel draws a linked picture as it comes into view, opens it on a click, and a branch names its source', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /const linked = !part\.data && typeof part\.ref === 'string' && session\?\.id \? \{ id: session\.id, ref: part\.ref \} : null;/);
  assert.match(panelJs, /watchPicture\(img\);/);
  assert.match(panelJs, /new IntersectionObserver\([\s\S]{0,300}\{ root: el\('log'\), rootMargin: '800px 0px' \}\)/);
  assert.match(panelJs, /if \(typeof IntersectionObserver === 'undefined'\) \{\n\s+loadPicture\(img\);/);
  assert.match(panelJs, /const data = linked \? \(await pictureOf\(linked\.id, linked\.ref\)\)\?\.data : part\.data;/);
  assert.match(panelJs, /\.\.\.\(session\?\.id \? \{ picturesFrom: session\.id \} : \{\}\),/);
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  assert.match(messages, /SESSION_PICTURE: 'aida\/sessionPicture',/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.SESSION_PICTURE\]: \(\{ id, ref \}\) => agent\.sessionPicture\(id, ref\),/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /request\(`\/sessions\/\$\{encodeURIComponent\(id\)\}\/pictures\/\$\{encodeURIComponent\(ref\)\}`\)/);
});
