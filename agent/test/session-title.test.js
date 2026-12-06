/**
 * A conversation names itself from its first words (D590), and a first line
 * with a picture attached — a list of parts, not a string — no longer stops a
 * save: the name comes from its text parts, a bare picture is passed over.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { titleFrom } from '../src/sessions/store.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const picture = { type: 'image', mediaType: 'image/png', data: PNG };
const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

test('titleFrom: a string as before; a picture\'s text parts; a bare picture passed over; nothing yet is empty', () => {
  assert.equal(titleFrom([{ role: 'user', content: '  hello\n  there  ' }]), 'hello there');
  assert.equal(titleFrom([{ role: 'user', content: [picture, { type: 'text', text: 'what is this' }] }]), 'what is this');
  assert.equal(titleFrom([{ role: 'user', content: [{ type: 'text', text: 'two' }, picture, { type: 'text', text: 'parts' }] }]), 'two parts');
  assert.equal(titleFrom([
    { role: 'user', content: [picture] },
    { role: 'assistant', content: 'a dot' },
    { role: 'user', content: 'and this one?' },
  ]), 'and this one?');
  assert.equal(titleFrom([{ role: 'assistant', content: 'only the model spoke' }]), '');
  assert.equal(titleFrom([{ role: 'user', content: [picture] }]), '');
  assert.equal(titleFrom([{ role: 'user', content: '   ' }, { role: 'user', content: null }]), '');
  assert.equal(titleFrom(undefined), '');
  assert.equal(titleFrom([{ role: 'user', content: 'x'.repeat(200) }]).length, 60);
});

test('a whole save whose first line has a picture is kept and named from its words', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create();
  const messages = [
    { id: 'm-1', role: 'user', content: [picture, { type: 'text', text: 'what is this' }] },
    { id: 'm-2', role: 'assistant', content: 'a dot' },
  ];
  const saved = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  const stored = agent.ctx.sessions.get(s.id);
  assert.equal(stored.title, 'what is this');
  assert.equal(stored.messages[0].content[0].data, PNG, 'the picture kept');

  // Saved again, as the panel does after an edit: still fine, still named.
  const again = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [...messages, { id: 'm-3', role: 'user', content: 'thanks' }] }) });
  assert.equal(again.status, 200, await again.clone().text());
  assert.equal(agent.ctx.sessions.get(s.id).title, 'what is this');
});

test('a bare picture first, words after: unnamed until the words, then named from them, either road', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const store = agent.ctx.sessions;
  const a = store.create();
  store.update(a.id, { messages: [{ id: 'm-1', role: 'user', content: [picture] }] });
  assert.equal(store.get(a.id).title, 'New session');
  store.update(a.id, { messages: [{ id: 'm-1', role: 'user', content: [picture] }, { id: 'm-2', role: 'assistant', content: 'a dot' }, { id: 'm-3', role: 'user', content: 'and now?' }] });
  assert.equal(store.get(a.id).title, 'and now?');

  const b = store.create();
  store.writeMessage(b.id, { id: 'm-1', role: 'user', content: [picture] });
  assert.equal(store.get(b.id).title, 'New session');
  store.writeMessage(b.id, { id: 'm-3', role: 'user', content: 'and now?' });
  assert.equal(store.get(b.id).title, 'and now?');
});

test('a name you gave is never replaced, by a save or by a turn\'s question', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const store = agent.ctx.sessions;
  const s = store.create({ title: 'Mine' });
  store.update(s.id, { messages: [{ id: 'm-1', role: 'user', content: [picture, { type: 'text', text: 'what is this' }] }] });
  store.writeMessage(s.id, { id: 'm-2', role: 'user', content: 'more words' });
  assert.equal(store.get(s.id).title, 'Mine');
});

test('a turn whose first question has a picture names the conversation, and the panel\'s save after it works', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = {
    name: 'p', type: 'stub', model: 'p-1', supportsTools: false,
    async *stream() {
      yield { type: 'text', text: 'a dot' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  agent.ctx.providers = {
    size: 1, default: model,
    resolve: (name) => { if (name && name !== 'p') throw new ProviderError('unknown_provider', 'no'); return model; },
    list: () => [{ name: 'p', type: 'stub', model: 'p-1', ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create();
  const content = [picture, { type: 'text', text: 'what is this' }];
  const turn = await agent.fetch('/chat', {
    method: 'POST', headers: auth(agent),
    body: JSON.stringify({ provider: 'p', sessionId: s.id, messageId: 'm-r', question: { id: 'm-q', content }, messages: [{ role: 'user', content }] }),
  });
  assert.equal(turn.status, 200, await turn.clone().text());
  await turn.text();
  assert.equal(agent.ctx.sessions.get(s.id).title, 'what is this', 'named as the question is written');

  // The panel's whole save after the turn, as it sends it (pictures as links).
  const got = await (await agent.fetch(`/sessions/${s.id}`, { headers: auth(agent) })).json();
  const saved = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: got.messages }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(agent.ctx.sessions.get(s.id).messages[0].content[0].data, PNG, 'the picture filled back, not a link');
});
