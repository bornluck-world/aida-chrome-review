import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';

/**
 * One conversation open on two devices (D216).
 *
 * Each panel saves the whole transcript, so the agent stamps it from one clock
 * and refuses a save built on an older stamp; the panel merges and saves again,
 * and an idle panel polls the stamp to pick up what the other device said
 * ([D233](../../SUMMARIZE.md#d233)).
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

const STAMP = /^\d{14}\.\d{4}$/;

test('a new conversation is stamped, and each transcript write moves the stamp on', async (t) => {
  const { call, id, session } = await withAgent(t);
  assert.match(session.at, STAMP);

  const first = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'hi')], baseAt: session.at });
  assert.equal(first.status, 200);
  // Fixed width, so later reads as greater with no parsing at any reader.
  assert.ok(first.body.at > session.at, `${first.body.at} is after ${session.at}`);

  const sync = await call('GET', `/sessions/${id}/sync`);
  assert.deepEqual({ id: sync.body.id, at: sync.body.at }, { id, at: first.body.at });
  assert.equal(sync.body.messages, undefined, 'the cheap question, not the transcript');
});

test('a rename or a model pick moves the settings stamp, not the transcript stamp', async (t) => {
  const { call, id, session } = await withAgent(t);
  const renamed = await call('PATCH', `/sessions/${id}`, { title: 'Renamed' });
  const picked = await call('PATCH', `/sessions/${id}`, { provider: 'claude', model: 'claude-opus-5' });
  const sync = await call('GET', `/sessions/${id}/sync`);
  assert.equal(sync.body.at, session.at,
    'the other device\'s next save must not look stale over a setting');
  // But settings are ordered among themselves, which is how a device drops one
  // that a newer one overtook.
  assert.ok(renamed.body.metaAt > session.metaAt, 'a rename is stamped');
  assert.ok(picked.body.metaAt > renamed.body.metaAt, 'and so is the model after it');
  assert.equal(sync.body.metaAt, picked.body.metaAt);

  // A save naming the settings it is already on moves nothing: a panel sends
  // the model with every rename, and a stamp per save would have every device
  // re-applying settings nobody touched.
  const quiet = await call('PATCH', `/sessions/${id}`, { title: 'Renamed', provider: 'claude', model: 'claude-opus-5' });
  assert.equal(quiet.body.metaAt, picked.body.metaAt, 'a setting nobody changed is not news');
});

test('a save built on an older stamp is refused, and the newer transcript is kept', async (t) => {
  const { call, id, session } = await withAgent(t);
  // The phone says something first.
  const phone = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'from the phone')], baseAt: session.at });
  // The desk, still on the stamp it read at the start, saves its own list,
  // which lacks that line.
  const stale = await call('PATCH', `/sessions/${id}`, { messages: [line('m2', 'user', 'from the desk')], baseAt: session.at });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'stale_session');
  // The refusal names where the conversation actually is, so the panel merges
  // against it rather than asking again to find out.
  assert.equal(stale.body.at, phone.body.at);

  const kept = await call('GET', `/sessions/${id}`);
  assert.deepEqual(kept.body.messages.map((m) => m.content), ['from the phone'], 'nothing was overwritten');
});

test('a save without baseAt is accepted as before', async (t) => {
  const { call, id } = await withAgent(t);
  const one = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'a')] });
  const res = await call('PATCH', `/sessions/${id}`, { messages: [line('m1', 'user', 'a'), line('m2', 'assistant', 'b')] });
  assert.equal(res.status, 200);
  assert.ok(res.body.at > one.body.at);
});

test('baseAt must be a timecode', async (t) => {
  const { call, id } = await withAgent(t);
  // A counter, a truncated stamp, a number, a human-readable date and null: a
  // reader that took any of these would be comparing something that is not a
  // time against something that is.
  for (const baseAt of [0, 1, '20260923000000.12', '20260923000000', 20260923000000.1234, '2026-09-23 00:00:00.0000', null]) {
    const res = await call('PATCH', `/sessions/${id}`, { messages: [], baseAt });
    assert.equal(res.status, 400, `${JSON.stringify(baseAt)} refused`);
  }
});

test('the sync route answers only for a conversation that exists', async (t) => {
  const { call } = await withAgent(t);
  assert.equal((await call('GET', '/sessions/c-nothere-0000/sync')).status, 404);
  assert.equal((await call('GET', '/sessions/..%2Fkeys/sync')).status, 400);
});

/* ---------- the panel's half, lifted out of panel.js (D139) ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}
function lift(name, ...also) {
  return new Function(`${[...also, name].map(source).join('\n')}\nreturn ${name};`)();
}
// `mergeById` sorts what it returns (D242), so it comes with the sort. Lifted
// together rather than stubbed: what the merge is for is the *order* the two
// lists end up in, and a stub would be the thing under test.
const mergeById = lift('mergeById', 'inTimeOrder');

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

test('a line typed here while the other device was replying lands where it was said', () => {
  // The merge puts a line only this panel has on the end, which is right for a
  // question just typed and wrong for one typed *before* the reply that came
  // back from the other device. Both are timed by the agent's clock now, so
  // the order is settled by the times rather than by who arrived first (D242).
  const at = (m, ms) => ({ ...m, at: ms });
  const theirs = [at(line('a', 'user', 'q'), 100), at(line('b', 'assistant', 'their reply'), 400)];
  const mine = [at(line('a', 'user', 'q'), 100), at(line('c', 'user', 'typed at 200'), 200)];
  assert.deepEqual(mergeById(theirs, mine).map((m) => m.id), ['a', 'c', 'b']);
});

test('merging an unchanged list changes nothing', () => {
  const same = [line('a', 'user', 'q'), line('b', 'assistant', 'r')];
  assert.deepEqual(mergeById(same, same.map((m) => ({ ...m }))), same);
  assert.deepEqual(mergeById([], []), []);
});

test('the panel sends the timecode with every transcript save, and polls only while idle', () => {
  // The wiring, per function body: a file-wide search would pass on any
  // mention anywhere.
  const body = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  };
  assert.match(body('patchTranscript'), /baseAt:/);
  // One writer for the whole-transcript save, and the panel only reaches it
  // for the things that are still its own: an edit, a branch, a compaction.
  // A turn writes itself, from the agent (D234).
  assert.match(body('flushTranscript'), /stale_session/);
  assert.match(body('flushTranscript'), /patchTranscript\(target\)/);
  assert.match(body('saveTranscript'), /flushTranscript\(target\)/);
  for (const name of ['saveTranscript', 'flushTranscript']) {
    assert.doesNotMatch(body(name), /send\(MSG\.SESSION_PATCH/, 'no save that skips the timecode');
  }
  const sync = body('syncOpenSession');
  for (const guard of ['port', 'transcriptTimer', 'savesInFlight', 'document.hidden']) {
    assert.ok(sync.includes(guard), `sync waits on ${guard}`);
  }
});

/**
 * The timecode moves on changes, not on writes.
 *
 * Reported as "the chat is reloading after a few seconds". A panel saves the
 * whole transcript for reasons that often change nothing in it, and every one
 * of those used to move the marker — which is precisely the signal every other
 * device reads as "somebody else has said something". It re-opened the
 * conversation and redrew the whole transcript for nothing, a few seconds
 * after nothing had happened. On the socket it would do it instantly.
 */
test('saving a transcript that has not changed does not move the timecode', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();
  const lines = [
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'hi', took: 120 },
  ];

  const save = (messages, baseAt) => agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ messages, ...(baseAt === undefined ? {} : { baseAt }) }),
  }).then((r) => r.json());

  const first = await save(lines);
  assert.ok(first.at > made.at, 'saying something moves it');

  // The same list again, and again. This is the shape that made the other
  // device redraw: a save that wrote the transcript without changing it.
  for (let i = 0; i < 5; i += 1) {
    const quiet = await save(lines.map((m) => ({ ...m })));
    assert.equal(quiet.at, first.at, `re-saving an identical transcript must not move the timecode (${i})`);
  }

  // And a real change still counts, so nothing was traded away for the quiet.
  const next = await save([...lines, { id: 'm-3', role: 'user', content: 'and another thing' }]);
  assert.ok(next.at > first.at);

  // A stale save is still refused against the timecode that is really there.
  const stale = await agent.fetch(`/sessions/${made.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ messages: lines, baseAt: first.at }),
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
  agent.ctx.live.announce = (id, at, writer) => {
    announced.push({ id, at, writer });
    return real.call(agent.ctx.live, id, at, writer);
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

  const grown = await save([...lines, { id: 'm-2', role: 'assistant', content: 'hi' }]).then((r) => r.json());
  assert.equal(announced.length, 2, 'and a real change still does');
  // The room is told the timecode the conversation moved to, so a device
  // already holding it does nothing.
  assert.equal(announced.at(-1).at, grown.at);
});

/**
 * The cheap question is about the end of the transcript, not the timecode.
 *
 * Reported as the chat still refreshing. The timecode answers "has this been
 * written since?", and re-opening throws the log away and rebuilds it — so a
 * write that added nothing visible cost a redraw, the scroll position and any
 * expanded "Show earlier".
 */
test('the sync route says what the end of the transcript looks like', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const made = await (await agent.fetch('/sessions', { method: 'POST', headers, body: '{}' })).json();

  const head = () => agent.fetch(`/sessions/${made.id}/sync`, { headers }).then((r) => r.json());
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
  // needs to follow a rename, and Codex's Fast switch and Claude's cache
  // length beside them (D277, D306); still nothing that grows with the
  // conversation.
  assert.deepEqual(
    Object.keys(grown).sort(),
    ['at', 'cacheTtl', 'compacting', 'count', 'effort', 'fast', 'id', 'lastId', 'lastLen', 'metaAt', 'model', 'provider', 'title', 'updatedAt'],
  );
  // Both timecodes, from the one clock, so a panel on the poll orders a
  // transcript change and a rename against what it already has (D233).
  assert.match(grown.at, STAMP);
  assert.match(grown.metaAt, STAMP);
  // And whether a compaction holds this conversation, which a panel that was
  // not connected when it started can learn no other way (D236).
  assert.equal(grown.compacting, false);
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
  assert.equal(matches({ at: '20260923000000.0000' }), false);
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
  // The timecode is still recorded on the quiet path, or the same question is
  // asked and answered the same way on every tick.
  assert.match(guard, /screenMatches\(res\.data\)\) \{\n\s+noteStamp\(id, res\.data\.at\);/);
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

test('the question rides with the turn, and a started turn is picked up', () => {
  // The order the other devices hear it in is still the order it happened in,
  // but nothing in the panel has to survive for that to hold: the question
  // travels with the turn and the agent writes it before the first word of
  // the answer (D234).
  const ask = panelJs.slice(panelJs.indexOf('async function ask('));
  const body = ask.slice(0, ask.indexOf('\n}\n'));
  assert.match(body, /setBusy\(true\);\s*\n\s*runTurn\(\);/);
  assert.doesNotMatch(body, /saveTranscript/, 'the panel no longer writes the question');
  const run = panelJs.slice(panelJs.indexOf('function runTurn('));
  assert.match(run.slice(0, run.indexOf('\nfunction offerRetry(')), /question: storedQuestion\(own\.messages\),/);
  // The stored line, not the wire one: that one folds in evidence and carries
  // attached images, and neither belongs in the record twice.
  const stored = panelJs.slice(panelJs.indexOf('function storedQuestion('));
  const shape = stored.slice(0, stored.indexOf('\n}\n'));
  assert.match(shape, /m\?\.role === 'user'/);
  assert.match(shape, /\{ id: m\.id, content: m\.content, at: m\.at, \.\.\.\(m\.continued === true \? \{ continued: true \} : \{\}\) \}/,
    'and whether Continue sent it (D364)');
  assert.doesNotMatch(shape, /role:/, 'the role is the agent\'s to set');
  const live = panelJs.slice(panelJs.indexOf("if (event?.type === 'turn_started') {"));
  assert.match(live.slice(0, 400), /!port/, 'a device already drawing a turn leaves it alone');
  assert.match(live.slice(0, 400), /reattachLiveTurn\(\)/);
});

test('the panel records only timecodes the agent gave it', () => {
  // Lifted and run, not matched: this was written as a source-level regex
  // once and the backslashes did not survive the edit, so `isStamp` matched
  // nothing. Everything downstream still looked fine — saves carried the
  // session's own stamp — while the poll compared undefined against a real
  // stamp on every tick and re-opened the conversation each time.
  const from = panelJs.indexOf('const isStamp = (value)');
  assert.ok(from > 0, 'panel.js has an isStamp');
  const isStamp = new Function(`${panelJs.slice(from, panelJs.indexOf('\n', from))}\nreturn isStamp;`)();

  assert.equal(isStamp('20260923224506.7894'), true);
  for (const junk of [null, undefined, 4, '20260923224506', '20260923224506.789', 'nowish', '']) {
    assert.equal(isStamp(junk), false, `${JSON.stringify(junk)} is not a timecode`);
  }

  // A socket event naming a timecode this panel already holds is the
  // announcement of its own write, or of one it has caught up with since:
  // nothing to do, and re-opening for it would take the screen away.
  assert.ok(panelJs.includes("if (isStamp(event.at) && transcriptStamps.get(event.id) === event.at) return;"));

  // And the map is only ever written through it, so nothing else can get in.
  const note = panelJs.slice(panelJs.indexOf('function noteStamp('));
  assert.match(note.slice(0, note.indexOf('\n}\n')), /if \(id && isStamp\(at\)\) transcriptStamps\.set\(id, at\);/);
});

test('the panes read the settings again: on the signal, and when you open one', () => {
  // Instruction, Skill, Tools, Memory and Overview are drawn from the session
  // object the panel holds, which is only as fresh as the last read. Nothing
  // announced those fields and nothing re-read them, so a skill ticked on the
  // phone reached the PC only if something else made it re-open the
  // conversation (D235).
  const body = (name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  };

  // The signal: a settings timecode this panel has not seen, for the
  // conversation on screen.
  const meta = body('applySessionMeta');
  assert.match(meta, /metaStamps\.set\(meta\.id, meta\.metaAt\);[\s\S]{0,600}?if \(meta\.id === session\?\.id\) refreshSessionSettings\(\);/);

  // Opening a pane, which is when somebody is actually looking at them.
  const section = body('setChatSection');
  assert.match(section, /if \(name !== 'conversation'\) refreshSessionSettings\(\);/);

  // What it reads, and what it leaves alone: the transcript has its own road
  // here, and taking it from this answer would race the turn stream.
  const refresh = panelJs.slice(panelJs.indexOf('async function refreshSessionSettings('));
  const read = refresh.slice(0, refresh.indexOf('\n}\n'));
  for (const field of ['instruction', 'skills', 'tools', 'shortMemory', 'autoMemory', 'longOff']) {
    assert.ok(read.includes(`${field}:`), `${field} is read back`);
  }
  assert.doesNotMatch(read, /messages/, 'the transcript is not taken from this answer');
  // And it never moves the caret out from under whoever is typing.
  assert.match(read, /#chatInstructionPanel, #chatMemoryPanel, #chatSessionRow/);
});
