import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';

/**
 * One conversation open on two devices (D216).
 *
 * Each panel saves the whole transcript, so the agent counts a revision and
 * refuses a save built on an old one; the panel merges and saves again, and an
 * idle panel polls the revision to pick up what the other device said.
 */

async function withAgent(t) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const { body: session } = await call('POST', '/sessions', {});
  return { call, id: session.id, session };
}

const line = (id, role, content) => ({ id, role, content });

test('a new conversation starts at revision 0, and each transcript write raises it', async (t) => {
  const { call, id, session } = await withAgent(t);
  assert.equal(session.rev, 0);

  const first = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'hi')], baseRev: 0 });
  assert.equal(first.status, 200);
  assert.equal(first.body.rev, 1);

  const rev = await call('GET', `/sessions/${id}/rev`);
  assert.deepEqual({ id: rev.body.id, rev: rev.body.rev }, { id, rev: 1 });
  assert.equal(rev.body.messages, undefined, 'the cheap question, not the transcript');
});

test('a rename or a model pick does not move the revision', async (t) => {
  const { call, id } = await withAgent(t);
  await call('PATCH', `/sessions/${id}`, { title: 'Renamed' });
  await call('PATCH', `/sessions/${id}`, { provider: 'claude', model: 'claude-opus-5' });
  assert.equal((await call('GET', `/sessions/${id}/rev`)).body.rev, 0,
    'the other device\'s next save must not look stale over a setting');
});

test('a save built on an old revision is refused, and the newer transcript is kept', async (t) => {
  const { call, id } = await withAgent(t);
  // The phone says something first.
  await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'from the phone')], baseRev: 0 });
  // The desk, still at revision 0, saves its own list, which lacks that line.
  const stale = await call('PATCH', `/sessions/${id}`, { messages: [line('m2', 'user', 'from the desk')], baseRev: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'stale_session');
  assert.equal(stale.body.rev, 1);

  const kept = await call('GET', `/sessions/${id}`);
  assert.deepEqual(kept.body.messages.map((m) => m.content), ['from the phone'], 'nothing was overwritten');
});

test('a save without baseRev is accepted as before', async (t) => {
  const { call, id } = await withAgent(t);
  await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'a')] });
  const res = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'a'), line('m2', 'assistant', 'b')] });
  assert.equal(res.status, 200);
  assert.equal(res.body.rev, 2);
});

test('baseRev must be a non-negative integer', async (t) => {
  const { call, id } = await withAgent(t);
  for (const baseRev of [-1, 1.5, '0', null]) {
    const res = await call('PATCH', `/sessions/${id}`, { messages: [], baseRev });
    assert.equal(res.status, 400, `${JSON.stringify(baseRev)} refused`);
  }
});

test('the revision route answers only for a conversation that exists', async (t) => {
  const { call } = await withAgent(t);
  assert.equal((await call('GET', '/sessions/c-nothere-0000/rev')).status, 404);
  assert.equal((await call('GET', '/sessions/..%2Fkeys/rev')).status, 400);
});

/* ---------- the panel's half, lifted out of panel.js (D139) ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
function lift(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return new Function(`${panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2)}\nreturn ${name};`)();
}
const mergeById = lift('mergeById');

test('a merge keeps the other device\'s lines and adds this panel\'s after them', () => {
  const theirs = [line('a', 'user', 'q1'), line('b', 'assistant', 'r1'), line('c', 'user', 'from the phone')];
  const mine = [line('a', 'user', 'q1'), line('b', 'assistant', 'r1'), line('d', 'user', 'from the desk')];
  assert.deepEqual(mergeById(theirs, mine).map((m) => m.id), ['a', 'b', 'c', 'd']);
});

test('a line both have is taken from this panel, which is the one still writing it', () => {
  const theirs = [line('a', 'user', 'q'), line('b', 'assistant', 'half a rep')];
  const mine = [line('a', 'user', 'q'), line('b', 'assistant', 'half a reply, now whole')];
  assert.equal(mergeById(theirs, mine)[1].content, 'half a reply, now whole');
});

test('merging an unchanged list changes nothing', () => {
  const same = [line('a', 'user', 'q'), line('b', 'assistant', 'r')];
  assert.deepEqual(mergeById(same, same.map((m) => ({ ...m }))), same);
  assert.deepEqual(mergeById([], []), []);
});

test('the panel sends the revision with every transcript save, and polls only while idle', () => {
  // The wiring, per function body: a file-wide search would pass on any
  // mention anywhere.
  const body = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  };
  assert.match(body('patchTranscript'), /baseRev:/);
  assert.match(body('saveTranscript'), /stale_session/);
  assert.match(body('saveTranscript'), /patchTranscript\(target\)/);
  assert.doesNotMatch(body('saveTranscript'), /send\(MSG\.SESSION_PATCH/, 'no save that skips the revision');
  const sync = body('syncOpenSession');
  for (const guard of ['port', 'transcriptTimer', 'savesInFlight', 'document.hidden']) {
    assert.ok(sync.includes(guard), `sync waits on ${guard}`);
  }
});

/**
 * The revision counts changes, not writes.
 *
 * Reported as "the chat is reloading after a few seconds". A panel saves the
 * whole transcript for reasons that often change nothing in it, and every one
 * of those used to raise `rev` — which is precisely the signal every other
 * device reads as "somebody else has said something". It re-opened the
 * conversation and redrew the whole transcript for nothing, a few seconds
 * after nothing had happened. On the socket it would do it instantly.
 */
test('saving a transcript that has not changed does not move the revision', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();
  const lines = [
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi', took: 120 },
  ];

  const save = (messages, baseRev) => agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ messages, ...(baseRev === undefined ? {} : { baseRev }) }),
  }).then((r) => r.json());

  const first = await save(lines);
  assert.equal(first.rev, 1, 'saying something moves it');

  // The same list again, and again. This is the shape that made the other
  // device redraw: a save that wrote the transcript without changing it.
  for (let i = 0; i < 5; i += 1) {
    const quiet = await save(lines.map((m) => ({ ...m })));
    assert.equal(quiet.rev, 1, `re-saving an identical transcript must not move the revision (${i})`);
  }

  // And a real change still counts, so nothing was traded away for the quiet.
  const next = await save([...lines, { id: 'm-3', role: 'user', content: 'and another thing' }]);
  assert.equal(next.rev, 2);

  // A stale save is still refused against the revision that is really there.
  const stale = await agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ messages: lines, baseRev: 1 }),
  });
  assert.equal(stale.status, 409);
});

test('a no-op save does not wake the other devices', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();

  // Stand in for a watching device, so what would have been pushed is counted
  // without needing a second socket.
  const announced = [];
  const real = agent.ctx.live.announce;
  agent.ctx.live.announce = (id, rev, writer) => {
    announced.push({ id, rev, writer });
    return real.call(agent.ctx.live, id, rev, writer);
  };

  const lines = [{ id: 'm-1', role: 'user', content: 'hello' }];
  const save = (messages) => agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH', headers, body: JSON.stringify({ messages }),
  });

  await save(lines);
  assert.equal(announced.length, 1, 'the first save said something');
  await save([{ ...lines[0] }]);
  await save([{ ...lines[0] }]);
  assert.equal(announced.length, 1, 'the ones that changed nothing said nothing');

  // A rename never counted, and still does not.
  await agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH', headers, body: JSON.stringify({ title: 'renamed' }),
  });
  assert.equal(announced.length, 1);

  await save([...lines, { id: 'm-2', role: 'assistant', content: 'hi' }]);
  assert.equal(announced.length, 2, 'and a real change still does');
  assert.equal(announced.at(-1).rev, 2);
});
