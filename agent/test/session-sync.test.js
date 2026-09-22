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
  // One writer, reached by the debounced save and by the one Send makes now.
  assert.match(body('flushTranscript'), /stale_session/);
  assert.match(body('flushTranscript'), /patchTranscript\(target\)/);
  assert.match(body('saveTranscript'), /flushTranscript\(target\)/);
  assert.match(body('saveTranscriptNow'), /flushTranscript\(target\)/);
  for (const name of ['saveTranscript', 'saveTranscriptNow', 'flushTranscript']) {
    assert.doesNotMatch(body(name), /send\(MSG\.SESSION_PATCH/, 'no save that skips the revision');
  }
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

/**
 * The cheap question is about the end of the transcript, not the counter.
 *
 * Reported as the chat still refreshing. The revision answers "has this been
 * written since?", and re-opening throws the log away and rebuilds it — so a
 * write that added nothing visible cost a redraw, the scroll position and any
 * expanded "Show earlier".
 */
test('the revision route says what the end of the transcript looks like', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();

  const head = () => agent.fetch(`/sessions/${made.id}/rev`, { headers }).then((r) => r.json());
  const save = (messages) => agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH', headers, body: JSON.stringify({ messages }),
  }).then((r) => r.json());

  const empty = await head();
  assert.equal(empty.count, 0);
  assert.equal(empty.lastId, null);
  assert.equal(empty.lastLen, 0);

  await save([
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi there' },
  ]);
  const after = await head();
  assert.equal(after.count, 2);
  assert.equal(after.lastId, 'm-2');
  assert.equal(after.lastLen, 'hi there'.length);

  // The three catch each way the end of a conversation changes.
  await save([
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi there, and more' },
  ]);
  assert.equal((await head()).lastLen, 'hi there, and more'.length, 'the last line rewritten');

  await save([
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi there, and more' },
    { id: 'm-3', role: 'user', content: 'again' },
  ]);
  const grown = await head();
  assert.equal(grown.count, 3, 'a line appended');
  assert.equal(grown.lastId, 'm-3');

  // And it never carries the transcript, whatever is in it: this is asked on
  // a timer, and a reply travelling in it would make the cheap question dear.
  assert.equal(grown.messages, undefined);
  // Plus the name and the model (D225), four short strings a panel on the poll
  // needs to follow a rename; still nothing that grows with the conversation.
  assert.deepEqual(
    Object.keys(grown).sort(),
    ['count', 'effort', 'id', 'lastId', 'lastLen', 'model', 'provider', 'rev', 'title', 'updatedAt'],
  );
});

test('the panel redraws only when the end of the transcript is not the one on screen', () => {
  // `screenMatches` reads the module-level `messages`, so it is lifted with one
  // supplied — which is also the only thing it needs from the panel.
  const from = panelJs.indexOf('function screenMatches(');
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  const build = (messages) => new Function('messages', `${body}\nreturn screenMatches;`)(messages);

  const onScreen = [
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi there' },
  ];
  const matches = build(onScreen);
  const head = { count: 2, lastId: 'm-2', lastLen: 8 };

  assert.equal(matches(head), true, 'the same three: nothing to redraw for');
  assert.equal(matches({ ...head, lastId: 'm-3' }), false, 'a new turn');
  assert.equal(matches({ ...head, count: 3 }), false, 'a line appended or dropped');
  assert.equal(matches({ ...head, lastLen: 40 }), false, 'the last line rewritten elsewhere');

  // An agent that does not send the three at all — an older one — must fall
  // back to redrawing rather than to assuming the screen is right.
  assert.equal(matches({ rev: 4 }), false);
  assert.equal(matches(null), false);

  // An empty conversation on screen, and an empty one on the agent.
  assert.equal(build([])({ count: 0, lastId: null, lastLen: 0 }), true);
  assert.equal(build([])({ count: 1, lastId: 'm-1', lastLen: 3 }), false);

  /*
   * And the sync actually asks it, before re-opening.
   *
   * Asserted on the call site and not only on the function, because a correct
   * `screenMatches` that nothing calls is exactly the state this test was in
   * when it was first written: every case above passed while the panel went
   * on redrawing.
   */
  const sync = panelJs.slice(panelJs.indexOf('async function syncOpenSession({'));
  const guard = sync.slice(0, sync.indexOf('\n}\n'));
  assert.match(guard, /if \(!staleScreens\.has\(id\) && screenMatches\(res\.data\)\) \{/);
  assert.ok(
    guard.indexOf('screenMatches(res.data)') < guard.indexOf('await openSession(id, { inPlace: true })'),
    'the screen is compared before it is redrawn at all',
  );
  // The revision is still recorded on the quiet path, or the same question is
  // asked and answered the same way on every tick.
  assert.match(guard, /screenMatches\(res\.data\)\) \{\n\s+noteRev\(id, res\.data\.rev\);/);
});

test('the panel stops polling while the socket is being heard from', () => {
  /*
   * Two halves of one proof, and the second half was what was missing.
   *
   * The heartbeat says the connection is a connection, and it expires: a
   * worker collected mid-session or a slept laptop leaves a socket that
   * reports itself open and is not. But a connection the agent has put in no
   * room sends heartbeats forever and `session_changed` never — so believing
   * the heartbeat alone silenced the only thing still covering for it, and
   * the panel sat on a conversation that had moved on. The room the agent
   * confirmed, for the conversation actually on screen, is the other half.
   */
  assert.match(panelJs, /const socketAlive = \(\) => Date\.now\(\) - lastLiveSignal < LIVE_TRUSTED_MS\n\s+&& liveRoom !== null && liveRoom === session\?\.id;/);
  assert.match(panelJs, /const LIVE_TRUSTED_MS = 45_000;/,
    'three missed heartbeats, against the agent\'s 15s');
  // And the room is only ever claimed on the agent's own word.
  assert.match(panelJs, /if \(event\?\.type === 'watching'\) \{\n\s+liveRoom = event\.id \?\? null;/);
  for (const forgets of [
    /if \(event\?\.type === 'closed' \|\| event\?\.type === 'error'\) \{[\s\S]{0,120}?liveRoom = null;/,
    /if \(event\?\.type === 'live'\) \{[\s\S]{0,200}?liveRoom = null;/,
  ]) {
    assert.match(panelJs, forgets, 'a connection that went takes its room with it');
  }

  // The poll is skipped entirely while that holds — not merely slowed.
  const from = panelJs.indexOf('setInterval(() => {\n  if (socketAlive()) return;');
  assert.ok(from !== -1, 'the sync interval returns early on a live socket');

  // And the standing subscription must not carry a `watch`: that is an
  // instruction, and re-opening it would revoke the one the panel had given.
  const live = readFileSync(new URL('../../extension/lib/live.js', import.meta.url), 'utf8');
  assert.match(live, /listen\(\{ signal \} = \{\} \) ?=?>?|listen\(\{ signal \} = \{\}\) \{/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const events = client.slice(client.indexOf('export async function* liveEvents('));
  assert.match(events.slice(0, events.indexOf('\n}\n')), /conn\.listen\(\{ signal \}\)/);
  assert.doesNotMatch(events.slice(0, events.indexOf('\n}\n')), /type: 'watch'/);
});

test('Send saves the question before it starts the turn, and a started turn is picked up', () => {
  // The order the other devices hear it in is the order it happened in: a
  // reply picked up before its question was saved would have nowhere to go.
  const ask = panelJs.slice(panelJs.indexOf('async function ask('));
  const body = ask.slice(0, ask.indexOf('\n}\n'));
  assert.match(body, /setBusy\(true\);\s*\n\s*await saveTranscriptNow\(\);\s*\n\s*runTurn\(\);/);
  const now = panelJs.slice(panelJs.indexOf('async function saveTranscriptNow('));
  assert.match(now.slice(0, now.indexOf('\n}\n')), /await flushTranscript\(target\);/, 'no debounce on this one');
  const live = panelJs.slice(panelJs.indexOf("if (event?.type === 'turn_started') {"));
  assert.match(live.slice(0, 400), /!port/, 'a device already drawing a turn leaves it alone');
  assert.match(live.slice(0, 400), /reattachLiveTurn\(\)/);
});
