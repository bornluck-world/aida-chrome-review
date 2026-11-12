import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promptCacheKeyFor, trajectoryIdFor, isUuid, conversationKeys } from '../src/sessions/keys.js';
import { createSessionStore } from '../src/sessions/store.js';
import { startTestAgent } from './helpers.js';

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * The upstream ids a conversation carries on its record, made from its AIDA id
 * (D283, D284): Codex's `prompt_cache_key` as a UUIDv7, Antigravity's
 * `labels.trajectory_id` as a UUIDv4.
 */

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-keys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The milliseconds in a UUIDv7's first 48 bits. */
const timeOf = (uuid) => parseInt(uuid.replace(/-/g, '').slice(0, 12), 16);

test('the cache key is a UUIDv7 made from the id alone, with the time the id carries', () => {
  const id = 'c-mta0aq10-mzdj';
  const key = promptCacheKeyFor(id);
  assert.ok(isUuid(key, 7), key);
  assert.equal(timeOf(key), parseInt('mta0aq10', 36), 'the time in the id');
  assert.equal(promptCacheKeyFor(id), key, 'the same id, the same key — on any device');
  assert.equal(promptCacheKeyFor(id, 5), key, 'createdAt does not move it, a millisecond off or not');
  assert.notEqual(promptCacheKeyFor('c-mta0aq10-mzdk'), key, 'another conversation, another key');
  assert.equal(timeOf(promptCacheKeyFor('legacy', 1_791_240_601_471)), 1_791_240_601_471, 'an id without a time takes createdAt');
  assert.equal(promptCacheKeyFor(''), null);
  assert.equal(promptCacheKeyFor(null), null);
  assert.ok(!isUuid(key, 4), 'not a v4');
  assert.ok(!isUuid('c-mta0aq10-mzdj', 7), 'the raw id is not one');
});

test('the trajectory is a UUIDv4 made from the id, and not the cache key', () => {
  const id = 'c-mta0aq10-mzdj';
  const trajectory = trajectoryIdFor(id);
  assert.ok(isUuid(trajectory, 4), trajectory);
  assert.equal(trajectoryIdFor(id), trajectory, 'fixed for the conversation, as the IDE keeps it');
  assert.notEqual(trajectoryIdFor('c-mta0aq10-mzdk'), trajectory);
  assert.notEqual(trajectory.slice(15), promptCacheKeyFor(id).slice(15), 'each purpose hashed apart, past the version digit');
  assert.equal(trajectoryIdFor(''), null);
});

test('a new conversation is written with its key, and a patch cannot set it', async (t) => {
  const dir = home(t);
  const store = createSessionStore({ home: dir });
  const s = store.create();
  assert.equal(s.promptCacheKey, promptCacheKeyFor(s.id));
  await store.flush(s.id);
  const onDisk = JSON.parse(readFileSync(join(dir, 'sessions', `${s.id}.json`), 'utf8'));
  assert.equal(onDisk.promptCacheKey, s.promptCacheKey, 'on the record in .aida/sessions/<id>.json');
  assert.equal(onDisk.trajectoryId, trajectoryIdFor(s.id));

  store.update(s.id, { promptCacheKey: '01a03dd8-6433-7e61-addc-63bc0058f9bf', trajectoryId: 'c0646383-fa7c-408e-b79e-e923988d2da3', title: 'Renamed' });
  assert.equal(store.get(s.id).promptCacheKey, promptCacheKeyFor(s.id), 'the agent writes it, not a patch');
  assert.equal(store.get(s.id).trajectoryId, trajectoryIdFor(s.id));
});

test('a branch is a new conversation, so it gets a key of its own', () => {
  const store = createSessionStore({ home: mkdtempSync(join(tmpdir(), 'aida-keys-')) });
  const source = store.create();
  store.writeMessage(source.id, { id: 'm-1', role: 'user', content: 'hi' });
  // What the panel's branchFrom does: a new conversation, the lines patched in.
  const branch = store.create();
  store.update(branch.id, { messages: store.get(source.id).messages, title: 'x — branch' });
  assert.notEqual(branch.id, source.id);
  assert.equal(store.get(branch.id).promptCacheKey, promptCacheKeyFor(branch.id), 'made from the branch id');
  assert.notEqual(store.get(branch.id).promptCacheKey, source.promptCacheKey);
  assert.equal(store.get(branch.id).trajectoryId, trajectoryIdFor(branch.id));
  assert.notEqual(store.get(branch.id).trajectoryId, source.trajectoryId, 'a new trajectory too');
});

test('an older conversation gets its key on its next turn, and its timecodes stay put', async (t) => {
  const dir = home(t);
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  const id = 'c-mta0aq10-mzdj';
  const old = {
    id, title: 'Old', createdAt: 1_791_240_601_472, updatedAt: 1_791_240_601_472,
    at: '1791240601472-0', metaAt: '1791240601472-0', messages: [], compactions: [],
  };
  writeFileSync(join(dir, 'sessions', `${id}.json`), JSON.stringify(old));

  const store = createSessionStore({ home: dir });
  assert.equal(store.get(id).promptCacheKey, undefined, 'not written at startup');
  const before = { at: store.get(id).at, metaAt: store.get(id).metaAt };
  const s = store.ensureKeys(id);
  assert.equal(s.promptCacheKey, promptCacheKeyFor(id), 'the same key it would have been made with');
  assert.equal(s.trajectoryId, trajectoryIdFor(id));
  assert.deepEqual({ at: s.at, metaAt: s.metaAt }, before, 'neither a setting nor a line');
  await store.flush(id);
  const written = JSON.parse(readFileSync(join(dir, 'sessions', `${id}.json`), 'utf8'));
  assert.equal(written.promptCacheKey, s.promptCacheKey);
  assert.equal(written.trajectoryId, s.trajectoryId);

  // A hand edit that broke it is mended the same way.
  s.promptCacheKey = 'not-a-uuid';
  s.trajectoryId = promptCacheKeyFor(id);
  assert.equal(store.ensureKeys(id).promptCacheKey, promptCacheKeyFor(id));
  assert.equal(store.ensureKeys(id).trajectoryId, trajectoryIdFor(id), 'a v7 where a v4 belongs is mended');
  assert.equal(store.ensureKeys('c-nothere-0000'), null);
  assert.deepEqual(conversationKeys(id), { promptCacheKey: promptCacheKeyFor(id), trajectoryId: trajectoryIdFor(id) });
  // The mend is saved too; waited for, so the folder is not removed under the write (ENOTEMPTY, D396).
  await store.flush(id);
});

test('a turn hands the provider the key on the record, and fills it in for an older one', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  let asked = null;
  const provider = {
    name: 'codex', type: 'codex', model: 'gpt-6-luna', supportsTools: true,
    describe: () => ({ model: 'gpt-6-luna', stream: true }),
    async *stream(request) {
      asked = request;
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
  agent.ctx.providers = { size: 1, default: provider, resolve: () => provider, list: () => [] };
  const chat = (sessionId) => agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'codex', model: 'gpt-6-luna', sessionId, messages: [{ role: 'user', content: 'hi' }] }),
  }).then((res) => res.text());

  const s = agent.ctx.sessions.create();
  await chat(s.id);
  assert.equal(asked.promptCacheKey, promptCacheKeyFor(s.id));
  assert.equal(asked.trajectoryId, trajectoryIdFor(s.id));

  delete agent.ctx.sessions.get(s.id).promptCacheKey;
  delete agent.ctx.sessions.get(s.id).trajectoryId;
  await chat(s.id);
  assert.equal(asked.promptCacheKey, promptCacheKeyFor(s.id), 'made on the turn, not left out');
  assert.equal(asked.trajectoryId, trajectoryIdFor(s.id));
  assert.equal(agent.ctx.sessions.get(s.id).promptCacheKey, promptCacheKeyFor(s.id), 'and kept on the record');
  assert.equal(agent.ctx.sessions.get(s.id).trajectoryId, trajectoryIdFor(s.id));

  await chat(null);
  assert.equal(asked.promptCacheKey, null, 'no conversation, no key');
  assert.equal(asked.trajectoryId, null);
});

test("Overview names Antigravity's labels, and nothing for a provider that sends none", () => {
  const at = panelJs.indexOf('function parameterLines(');
  const parameterLines = new Function(`${panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2)}\nreturn parameterLines;`)();
  assert.match(parameterLines({ model: 'm', labels: 'trajectory_id = UUIDv4 of the conversation' }), /^labels: trajectory_id = UUIDv4 of the conversation$/m);
  assert.doesNotMatch(parameterLines({ model: 'm' }), /labels:/);
});
