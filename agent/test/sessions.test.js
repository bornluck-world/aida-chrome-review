import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionStore, isSessionId, newSessionId } from '../src/sessions/store.js';
import { sessionWorkdir, flowWorkdir, safeSegment } from '../src/sessions/workdir.js';

/**
 * A throwaway `.aida`, awaited.
 *
 * `await` rather than a bare return, and the reason is the whole of this
 * file's relationship with the store: writes are queued and atomic now
 * (`sessions/writer.js`), so a test that wants to read the file, hand-edit it,
 * or restart the store has to wait for the write first. A synchronous
 * `finally` would delete the directory out from under a test that had only
 * just started awaiting.
 */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-sessions-'));
  try {
    return await fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('a session id is safe to use as a path segment', () => {
  // It becomes a file name *and* a directory name, so this is the check that
  // keeps `..` from ever being a session.
  for (let i = 0; i < 50; i += 1) assert.equal(isSessionId(newSessionId()), true);
  for (const bad of ['..', 'c-../-x', 'c-x', '', null, 'session', 'c-abc-DEF', 'c-abc-x/y']) {
    assert.equal(isSessionId(bad), false, `${bad} must not be accepted as an id`);
  }
});

test('two sessions created in the same millisecond do not collide', () => {
  const now = () => 1_700_000_000_000;
  const ids = new Set();
  let seed = 0;
  const random = () => ((seed += 0.017) % 1);
  for (let i = 0; i < 200; i += 1) ids.add(newSessionId(now, random));
  assert.ok(ids.size > 150, `expected mostly distinct ids, got ${ids.size}`);
});

test('a session survives a restart, and one bad file costs only itself', async () => {
  await withHome(async (home) => {
    const first = createSessionStore({ home });
    const a = first.create({ title: 'First' });
    const b = first.create();
    first.update(b.id, { messages: [{ role: 'user', content: 'what is the date' }] });
    // Writes are queued now, and a restart reads the disk.
    await first.flushAll();

    // A file that will not parse — a crash mid-write, a hand edit.
    mkdirSync(join(home, 'sessions'), { recursive: true });
    writeFileSync(join(home, 'sessions', 'c-broken-0000.json'), '{ not json', 'utf8');

    const second = createSessionStore({ home });
    assert.equal(second.size, 2, 'the unreadable one is skipped, not fatal');
    assert.equal(second.get(a.id).title, 'First');
    assert.equal(second.get(b.id).messages.length, 1);
  });
});

test('Delete hides the conversation and keeps every word of it', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const keep = store.create({ title: 'Kept' });
    const gone = store.create({ title: 'Put away' });
    store.update(gone.id, { messages: [{ role: 'user', content: 'do not lose this' }] });

    assert.equal(store.hide(gone.id), true);
    assert.equal(store.hide(gone.id), false, 'hiding twice is not a second event');

    // Hidden is *not addressable*, not merely absent from the picker. The panel
    // remembers the last conversation it had open, so a `get` that still
    // answered would reopen the thing that was just put away.
    assert.deepEqual(store.list().map((s) => s.id), [keep.id]);
    assert.equal(store.get(gone.id), null);
    assert.equal(store.update(gone.id, { title: 'Renamed' }), null);
    assert.deepEqual(store.memoryFor(gone.id), { long: '', short: '' });

    // Nothing was destroyed, which is the whole point of the change.
    await store.flushAll();
    const file = join(home, 'sessions', `${gone.id}.json`);
    assert.ok(existsSync(file), 'the record stays on disk');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(raw.hide, true);
    assert.equal(raw.messages[0].content, 'do not lose this');
    assert.equal(raw.title, 'Put away');
  });
});

test('clearing hide by hand brings a conversation back, which is the only way back', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const s = store.create({ title: 'Returns' });
    store.update(s.id, { messages: [{ role: 'user', content: 'still here' }] });
    store.hide(s.id);

    // The documented recovery path, run rather than described: open the file,
    // clear the flag, restart the agent. A restart is required because sessions
    // are read from disk once at startup — so this is two steps, and the test
    // does both of them.
    await store.flushAll();
    const file = join(home, 'sessions', `${s.id}.json`);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.hide = false;
    writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8');

    const restarted = createSessionStore({ home });
    assert.deepEqual(restarted.list().map((x) => x.id), [s.id]);
    assert.equal(restarted.get(s.id).messages[0].content, 'still here');
  });
});

test('a session file with the hide line deleted outright is visible', async () => {
  await withHome(async (home) => {
    // Only `true` hides. A hand edit that removes the line is the likeliest way
    // somebody unhides one, and it has to work as well as clearing it does.
    const store = createSessionStore({ home });
    const s = store.create();
    store.hide(s.id);

    await store.flushAll();
    const file = join(home, 'sessions', `${s.id}.json`);
    const { hide, ...without } = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(hide, true);
    writeFileSync(file, JSON.stringify(without, null, 2), 'utf8');

    assert.equal(createSessionStore({ home }).list().length, 1);
  });
});

test('a conversation names itself from its first line, once', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const s = store.create();
    assert.equal(s.title, 'New session');

    store.update(s.id, { messages: [{ role: 'user', content: '  list  the running   services ' }] });
    assert.equal(store.get(s.id).title, 'list the running services', 'whitespace collapsed');

    store.update(s.id, { messages: [{ role: 'user', content: 'something else entirely' }] });
    assert.equal(store.get(s.id).title, 'list the running services', 'a name is not rewritten by later history');

    store.update(s.id, { title: 'Renamed by hand' });
    store.update(s.id, { messages: [{ role: 'user', content: 'and again' }] });
    assert.equal(store.get(s.id).title, 'Renamed by hand', 'nor does it overwrite a chosen one');

    // The store writes in the background now; the temporary home is
    // removed the moment this returns.
    await store.flushAll();
  });
});

test('update writes only the fields it knows, whatever the caller sends', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const s = store.create();
    const created = s.createdAt;

    store.update(s.id, {
      id: 'c-evil-0000',
      createdAt: 0,
      title: 'ok',
      somethingInvented: true,
    });

    const after = store.get(s.id);
    assert.equal(after.id, s.id, 'id is not writable');
    assert.equal(after.createdAt, created, 'createdAt is not writable');
    assert.equal(after.somethingInvented, undefined, 'unknown fields are not stored');
    assert.equal(after.title, 'ok');

    // The store writes in the background now; the temporary home is
    // removed the moment this returns.
    await store.flushAll();
  });
});

test('the transcript has no cap: every line and every compaction is kept (D389)', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const s = store.create();
    const over = 2_560;
    const many = Array.from({ length: over }, (_, i) => ({ role: 'user', content: `m${i}` }));
    const groups = Array.from({ length: 260 }, (_, i) => ({ id: `k-${i}`, summary: 's', covers: [] }));
    store.update(s.id, { messages: many, compactions: groups });
    const kept = store.get(s.id);
    assert.equal(kept.messages.length, over, 'nothing dropped from the front');
    assert.equal(kept.messages[0].content, 'm0');
    assert.equal(kept.compactions.length, 260);
    store.writeMessage(s.id, { id: 'last', role: 'assistant', content: 'one more' });
    assert.equal(store.get(s.id).messages.length, over + 1, 'nor when the agent writes a line');

    // The store writes in the background now; the temporary home is
    // removed the moment this returns.
    await store.flushAll();
  });
});

test('long-term memory is shared; a chat that had it off before D399 keeps only its first line', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const a = store.create();
    const b = store.create();
    store.setLongMemory('the user prefers PowerShell 7');
    const tea = store.addLong({ text: 'the user drinks tea' }).fragment;
    store.update(a.id, { shortMemory: 'looked at C: earlier' });
    store.update(b.id, { useLongMemory: false, shortMemory: 'clean room' });
    // As a session written before D399 is: a switch, and no ticks.
    delete store.get(b.id).longOff;

    assert.deepEqual(store.memoryFor(a.id), {
      long: 'the user prefers PowerShell 7\n- #lmf2 the user drinks tea',
      short: 'looked at C: earlier',
    });
    assert.deepEqual(store.memoryFor(b.id), { long: 'the user prefers PowerShell 7', short: 'clean room' },
      'switched off before: every line but the first left out, and nothing deleted');
    assert.equal(store.memoryLists(b.id).long.find((f) => f.id === tea.id).on, false);

    // And it survives a restart, because it is the one thing meant to.
    await store.flushAll();
    const reopened = createSessionStore({ home });
    assert.equal(reopened.longMemory, 'the user prefers PowerShell 7');
    assert.deepEqual(reopened.longList().map((f) => f.text), ['the user prefers PowerShell 7', 'the user drinks tea']);
  });
});

test('a workdir is one directory per conversation, named from ids', () => {
  const config = { flowScriptDirectory: join('C:', 'work', 'aida-temp-script') };
  assert.equal(
    sessionWorkdir(config, 'c-abc-0001'),
    join(config.flowScriptDirectory, 'conversation-c-abc-0001'),
  );
  assert.equal(
    flowWorkdir(config, { site: 'chatgpt', conversationId: '68a1-Fe' }),
    join(config.flowScriptDirectory, 'flow-chatgpt-68a1-fe'),
  );
  // A run with nothing bound still gets its own directory rather than the
  // shared root, which is how one run overwrites another's files.
  assert.equal(
    flowWorkdir(config, { site: 'gemini' }),
    join(config.flowScriptDirectory, 'flow-gemini-unbound'),
  );

  // No root configured is a supported state — scripts are kept nowhere and the
  // job runs in the agent's own directory, as it did before either of these
  // existed. Building a path on `undefined` would throw from `join` and turn an
  // absent setting into a crash the moment a run starts.
  assert.equal(sessionWorkdir({}, 'c-abc-0001'), null);
  assert.equal(flowWorkdir({}, { site: 'chatgpt' }), null);
});

test('nothing a user can type escapes the script directory', () => {
  // The path segment is built from ids, but `safeSegment` is what makes that
  // true rather than merely likely.
  assert.equal(safeSegment('../../etc'), 'etc');
  assert.equal(safeSegment('..'), 'unknown');
  assert.equal(safeSegment('...'), 'unknown');
  assert.equal(safeSegment('.'), 'unknown');
  assert.equal(safeSegment('C:\\Windows\\System32'), 'c-windows-system32');
  assert.ok(!safeSegment('a..b').includes('.'), 'a segment that cannot hold a dot cannot be ".."');
  assert.equal(safeSegment(''), 'unknown');
  assert.equal(safeSegment('a'.repeat(200)).length, 64);
});

test('the routes create, patch, list and delete a session', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  assert.equal(isSessionId(created.id), true);
  assert.match(created.workdir, /conversation-c-/, 'the panel is told where its commands will run');

  const patched = await (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ instruction: 'be terse', skills: ['aida-machine-facts'], useLongMemory: false }),
  })).json();
  assert.equal(patched.instruction, 'be terse');
  assert.deepEqual(patched.skills, ['aida-machine-facts']);
  assert.equal(patched.useLongMemory, false);

  const { sessions } = await (await agent.fetch('/sessions', { headers: auth })).json();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].messages, undefined, 'a picker does not need transcripts');
  assert.equal(sessions[0].messageCount, 0);

  // The verb stays DELETE and the panel still says Delete; the reply says what
  // was actually done, and afterwards the conversation is unreachable by id —
  // which is what makes hiding equivalent to deletion from the panel's side.
  const gone = await (await agent.fetch(`/sessions/${created.id}`, { method: 'DELETE', headers: auth })).json();
  assert.deepEqual(gone, { id: created.id, hidden: true });
  assert.equal((await agent.fetch(`/sessions/${created.id}`, { headers: auth })).status, 404);
  assert.equal((await (await agent.fetch('/sessions', { headers: auth })).json()).sessions.length, 0);
});

test('a session id that is not one is refused before it reaches the disk', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };

  // `/sessions/..` is not in this list on purpose: the URL is normalised before
  // routing, so it resolves to `/sessions` and lists — it never reaches the id
  // route to be refused by it. The encoded form does reach it, which is the
  // case worth pinning.
  for (const path of ['/sessions/etc', '/sessions/c-..-00', '/sessions/..%2f..%2fetc']) {
    const res = await agent.fetch(path, { headers: auth });
    assert.equal(res.status, 400, `${path} must be refused`);
    assert.equal((await res.json()).error, 'invalid_session_id');
  }
});

test('long memory over the old limit is stored without truncation or a limit field', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: 'Bearer ' + agent.token, 'content-type': 'application/json' };
  const long = 'x'.repeat(410_000);
  const saved = await agent.fetch('/memory', { method: 'PUT', headers, body: JSON.stringify({ long }) });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { long });
  assert.equal((await (await agent.fetch('/memory', { headers })).json()).long[0].text, long, 'the first line (D399)');
  assert.equal(createSessionStore({ home: agent.ctx.config.home }).longMemory, long);
});

test('a session directory is only created when something is written to it', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    assert.equal(existsSync(join(home, 'sessions')), false, 'reading changes nothing');
    store.create();
    assert.equal(existsSync(join(home, 'sessions')), true);

    // The store writes in the background now; the temporary home is
    // removed the moment this returns.
    await store.flushAll();
  });
});

test('a turn stores how it was produced, and it survives a round trip', async (t) => {
  // The answer used to come back and everything that explained it did not: the
  // reasoning and the commands were rendered live and lost the moment the panel
  // closed, so a reopened conversation was the conclusions with the working
  // removed.
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();

  const turn = {
    role: 'assistant',
    content: 'It is Friday.',
    model: 'openai/gpt-5.6-luna',
    at: 1_700_000_000_000,
    thinking: 'The user asked for the date, so the shell is the way to answer it.',
    tools: [{
      command: 'Get-Date',
      purpose: 'read the clock',
      output: 'Friday, August 21, 2026',
      status: 'Exit 0',
      tone: 'ok',
    }],
  };
  const patched = await (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'what day is it' }, turn] }),
  })).json();
  assert.deepEqual(patched.messages[1], turn, 'stored whole, field for field');

  const read = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  assert.deepEqual(read.messages[1], turn, 'and read back the same');
});

test('a caller cannot make a session file that is slow to open', async (t) => {
  // A session is read and rewritten whole on every save, so one enormous field
  // costs every later open. These bound anything that is not the panel.
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const patch = async (message) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ role: 'assistant', content: 'ok', ...message }] }),
  })).status;

  // Reasoning is kept whole (D389).
  assert.equal(await patch({ thinking: 'x'.repeat(300_000), replyThinking: 'y'.repeat(150_000) }), 200);
  assert.equal(await patch({ tools: [{ command: 'x', thought: 'z'.repeat(150_000) }] }), 200);
  // A run's output is kept whole (D343): the shell's capture bounds it, not this.
  assert.equal(await patch({ tools: [{ command: 'x'.repeat(20_000), output: 'y'.repeat(300_000) }] }), 200);
  // A turn of several hundred rounds is the case this panel exists for, so the
  // cap has to be above them rather than in the middle of them: at 100 the
  // 101st command made every later save fail and the record froze mid-turn.
  assert.equal(await patch({ tools: Array.from({ length: 800 }, () => ({ command: 'x' })) }), 200);
  assert.equal(await patch({ tools: Array.from({ length: 2_600 }, () => ({ command: 'x' })) }), 200, 'no cap on runs (D389)');
  // Where all of a command's output is, past 256 KB (D389), checked like the rest.
  assert.equal(await patch({ tools: [{ command: 'x', log: { path: '/h/run-logs/j.log', parts: 2, bytes: 1_500_000_000 } }] }), 200);
  assert.equal(await patch({ tools: [{ command: 'x', log: { parts: 1 } }] }), 400);
  assert.equal(await patch({ tools: [{ command: 'x', log: { path: '/p', parts: 0 } }] }), 400);
  assert.equal(await patch({ tools: [{ command: 'x', log: { path: '/p', bytes: -1 } }] }), 400);
  // A download `pack_files` made (D390), checked the same way.
  assert.equal(await patch({ tools: [{ command: 'x', pack: { stored: 's.zip', path: '/h/downloads/s.zip', name: 'n.zip', kind: 'zip', files: 2, bytes: 10, skipped: 0 } }] }), 200);
  assert.equal(await patch({ tools: [{ command: 'x', pack: { name: 'n.zip' } }] }), 400);
  assert.equal(await patch({ tools: [{ command: 'x', pack: { stored: 's.zip', files: -1 } }] }), 400);
  assert.equal(await patch({ tools: [{ command: 'x', pack: { stored: 's.zip', name: 7 } }] }), 400);

  // And the shapes are checked, not merely the sizes.
  assert.equal(await patch({ thinking: 12 }), 400);
  assert.equal(await patch({ tools: 'Get-Date' }), 400);
  assert.equal(await patch({ tools: [{ purpose: 'no command' }] }), 400);
  assert.equal(await patch({ tools: [{ command: 'x', clipped: 'lots' }] }), 400);

  // What the turn cost, on the message rather than in a running total on the
  // session - so the cumulative figure is derived, and survives a reload, a
  // branch and a compaction without anything having to be kept in step.
  assert.equal(await patch({ spend: { in: 100, out: 20, moved: 0, rounds: 2 } }), 200);
  // Two shapes and both partial: a hosted vendor fills in/out, a local runtime
  // fills moved, and a provider that reports nothing sends no spend at all.
  assert.equal(await patch({ spend: { moved: 137 } }), 200);
  assert.equal(await patch({ spend: {} }), 200);
  // Counts, checked as counts.
  assert.equal(await patch({ spend: 4_200 }), 400);
  assert.equal(await patch({ spend: [100, 20] }), 400);
  assert.equal(await patch({ spend: { in: -1 } }), 400);
  assert.equal(await patch({ spend: { out: 'lots' } }), 400);
});

test('none of it reaches a provider', () => {
  // Same rule as `model` and `at`: panel bookkeeping, stored on disk, stripped
  // at the wire. A strict vendor that rejects a turn over a field it did not
  // expect would be rejecting one nothing needed to send.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  // One function does the stripping now, so there is one thing to check rather
  // than one per call site — and both call sites go through it. Both send the
  // live portion: a turn sends what no compaction covers, and compaction sends
  // what it is about to cover.
  assert.match(panelJs, /messages: forWire\(liveView\(\)\.tail\)/, 'a turn sends the live portion');
  // Compaction is the agent's since D489: the panel asks for it by the
  // conversation's id and sends no lines, and the agent summarises the live
  // portion of the stored conversation, reasoning included.
  const ask = panelJs.slice(panelJs.indexOf('async function askCompaction('));
  const asked = ask.slice(0, ask.indexOf('\n}\n'));
  assert.match(asked, /send\(MSG\.SESSION_COMPACT, \{ id: sessionId, compactId: id, provider, \.\.\.\(model \? \{ model \} : \{\}\) \}\)/, 'the panel asks by id');
  assert.doesNotMatch(asked, /messages/, 'and sends no lines');
  const agentSrc = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
  assert.match(agentSrc('routes/chat.js'), /const messages = wireMessages\(session, \{ thinking: true, ends, owners \}\);/, 'compaction summarises the live portion');
  const wire = agentSrc('chat/wire.js');
  const wired = wire.slice(wire.indexOf('export function wireMessages('));
  assert.match(wired.slice(0, wired.indexOf('\n}\n')), /const sent = liveTail\(session\)/, 'the live portion, not the archive');
  assert.ok(
    !/forWire\(messages\)/.test(panelJs),
    'nothing sends the archive — it is kept, not transmitted',
  );
  const fn = panelJs.slice(panelJs.indexOf('function forWire('));
  const body = fn.slice(0, fn.indexOf('\n}'));
  // Role and content, and content alone is where the evidence goes: a sibling
  // field would slip past `validateTranscript`, which counts `m.content`.
  // Pinned to the shape rather than to the argument list, which grew a
  // `covered` set the moment a run could be collapsed on its own.
  // Each line goes out as `{ role, content }` and nothing else; a reply's record
  // leads the next user line (D456).
  assert.match(body, /out\.push\(\{ role: m\.role, content: lead\.length \? withRecord\(content, lead\.join\('\\n\\n'\)\) : content \}\)/);
  assert.match(body, /if \(content\) \{ out\.push\(\{ role: 'assistant', content \}\); ended\(record \? null : last, last\); \}/);
  // Read off the objects being sent, not the whole function: the body also
  // resolves which runs were collapsed, and that lookup legitimately mentions a
  // group's `id`. What matters is that none of it reaches what is sent.
  const sent = body.match(/out\.push\(\{[^\n]*\}\)/g).join('\n');
  for (const field of ['id', 'rounds', 'model', 'provider', 'effort', 'at', 'madeUp']) {
    assert.ok(!new RegExp(`\\b${field}:`).test(sent), `${field} must not reach the wire`);
  }
  // And a turn cut before it said anything is dropped whole: it is a record of
  // what ran, and an assistant message with no content is a vendor error.
  // Cut *and* having run nothing. A turn that ran commands and never got to
  // its words still has its record sent, ahead of the next user line (D456).
  assert.match(body, /if \(m\.role === 'assistant' && !m\.content && !m\.tools\?\.length\) continue;/);
});

test('a turn cut before it spoke is stored for what it ran', async (t) => {
  // Every tool round is written to the session as it finishes, so a turn ended
  // by a dropped connection or a closed panel keeps its commands. Until the
  // model writes its first word, the only thing that message has is those.
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const patch = async (message) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth, body: JSON.stringify({ messages: [message] }),
  })).status;

  const cut = { role: 'assistant', content: '', rounds: 2, tools: [{ command: 'Get-Date', output: '2026-08-21' }] };
  assert.equal(await patch(cut), 200, 'commands and no words is a record');

  // And it is the *evidence* that earns the exception, not the empty string.
  assert.equal(await patch({ role: 'assistant', content: '' }), 400);
  assert.equal(await patch({ role: 'assistant', content: '', tools: [] }), 400);
  assert.equal(await patch({ role: 'user', content: '' }), 400);

  // What comes back is what went in.
  const back = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  assert.equal(back.messages.at(-1).content, '');
  assert.equal(back.messages.at(-1).tools[0].command, 'Get-Date');
});

test('a turn stopped while it was thinking is stored for its reasoning', async (t) => {
  // The scribe writes a turn once it has words, runs *or* reasoning (D254). A
  // turn stopped mid-thought has only the last, and a route that refused it
  // refused every later save of the conversation, because a save sends the
  // whole archive: the agent wrote a line it would not take back.
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const patch = async (messages) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth, body: JSON.stringify({ messages }),
  })).status;

  const stopped = { role: 'assistant', content: '', ending: 'stopped', took: 7048, thinking: 'Checking the repo layout first.' };
  const around = [
    { role: 'user', content: 'look at the middleware' },
    stopped,
    { role: 'user', content: 'go on' },
    { role: 'assistant', content: 'Done.' },
  ];
  assert.equal(await patch(around), 200, 'reasoning and no words is a record');

  // Still the evidence that earns it: empty reasoning is no reasoning.
  assert.equal(await patch([{ role: 'assistant', content: '', thinking: '' }]), 400);
  assert.equal(await patch([{ role: 'user', content: '', thinking: 'x' }]), 400);

  const back = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  const kept = back.messages.find((m) => m.ending === 'stopped');
  assert.equal(kept.content, '');
  assert.equal(kept.thinking, 'Checking the repo layout first.');
});

test('the route accepts every line the scribe would write', async () => {
  // The two rules side by side, so they cannot drift apart again.
  const fs = await import('node:fs');
  const scribe = fs.readFileSync(new URL('../src/chat/scribe.js', import.meta.url), 'utf8');
  const route = fs.readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(scribe, /if \(!record\.content && !record\.tools && !record\.thinking\) return;/);
  assert.match(route, /m\.tools\.length > 0\)\s*\|\| \(typeof m\.thinking === 'string' && m\.thinking\.length > 0\)/);
});

test('a stored turn says how many rounds it took', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const patch = async (message) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ role: 'assistant', content: 'ok', ...message }] }),
  })).status;

  assert.equal(await patch({ rounds: 25_000 }), 200, 'no cap on rounds (D389)');
  assert.equal(await patch({ rounds: 4 }), 200);
  assert.equal(await patch({ rounds: 0 }), 200);
  assert.equal(await patch({ rounds: -1 }), 400);
  assert.equal(await patch({ rounds: 2.5 }), 400);
  assert.equal(await patch({ rounds: '4' }), 400);

  const back = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  assert.equal(back.messages.at(-1).rounds, 0);
});

test('a stored turn says who answered it, not only what model', async (t) => {
  // The model id does not identify the account that answered.
  // `claude-opus-5` reaches the panel through the Claude subscription and
  // through an API key; a Luna through Codex and through OpenRouter. Those
  // differ in quota, in cost and in which credential was spent, so a reread
  // that can only name the model cannot answer the first question anyone asks
  // of an unexpected reply ([D189](../../SUMMARIZE.md#d189)).
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth, body: '{}' })).json();
  const patch = async (message) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ messages: [{ role: 'assistant', content: 'ok', ...message }] }),
  })).status;

  assert.equal(await patch({ model: 'gpt-6-astra', provider: 'codex', effort: 'high' }), 200);
  // Absent is a real answer: a line written before these were recorded, and a
  // model with no rungs, both legitimately have nothing to say here.
  assert.equal(await patch({ model: 'gpt-6-astra' }), 200);
  // Checked like anything else that reaches the disk.
  assert.equal(await patch({ provider: 7 }), 400);
  assert.equal(await patch({ effort: ['high'] }), 400);
  assert.equal(await patch({ provider: 'x'.repeat(121) }), 400);

  const back = await (await agent.fetch(`/sessions/${created.id}`, { headers: auth })).json();
  assert.equal(back.messages.at(-1).model, 'gpt-6-astra');
  // The last accepted patch had no provider, so the record has none — the
  // store keeps the message it was given rather than merging fields forward.
  assert.equal(back.messages.at(-1).provider, undefined);
});

test('opening a session reloads a hand edit while list and get remain cached', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: 'Bearer ' + agent.token };
  const original = agent.ctx.sessions.create({ title: 'cached' });
  // `create` queues its write; the hand edit below has to come after it lands,
  // or the write arrives second and quietly undoes the edit.
  await agent.ctx.sessions.flushAll();
  const file = join(agent.ctx.config.home, 'sessions', original.id + '.json');
  const edited = { ...original, title: 'edited in IDE', shortMemory: 'hand edited', compactions: null };
  writeFileSync(file, JSON.stringify(edited));
  assert.equal(agent.ctx.sessions.get(original.id).shortMemory, '');
  const list = await (await agent.fetch('/sessions', { headers })).json();
  assert.equal(list.sessions[0].title, 'cached');
  const opened = await (await agent.fetch('/sessions/' + original.id, { headers })).json();
  assert.equal(opened.title, 'edited in IDE');
  assert.equal(opened.shortMemory, 'hand edited');
  assert.deepEqual(opened.compactions, []);
  agent.ctx.sessions.update(original.id, { title: 'next save' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).shortMemory, 'hand edited');
});

test('reload rejects unsafe or mismatched ids and keeps cached data for unreadable or missing files', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const session = store.create({ title: 'keep' });
    // The queued write has to land before the file is written over, or it
    // arrives afterwards and undoes the hand edit this test depends on.
    await store.flushAll();
    const file = join(home, 'sessions', session.id + '.json');
    assert.equal(store.reload('../escape'), null);
    for (const contents of ['{ broken', '{}', JSON.stringify({ ...session, id: 'c-other-1' })]) {
      writeFileSync(file, contents);
      assert.equal(store.reload(session.id).title, 'keep');
      assert.equal(store.get('c-other-1'), null);
    }
    rmSync(file);
    assert.equal(store.reload(session.id).title, 'keep');
    writeFileSync(file, JSON.stringify({ ...session, hide: true }));
    assert.equal(store.reload(session.id), null);
    assert.deepEqual(store.list(), []);
    writeFileSync(file, JSON.stringify({ ...session, hide: false }));
    assert.equal(store.reload(session.id).title, 'keep');
  });
});

test('the list is ordered by the last chat, not the last change: a rename or a model pick does not move it (D371)', async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    let clock = 1_000;
    const realNow = Date.now;
    Date.now = () => clock;
    try {
      const a = store.create({ title: 'A' });
      clock += 10;
      const b = store.create({ title: 'B' });
      clock += 10;
      assert.deepEqual(store.list().map((s) => s.title), ['B', 'A'], 'no lines yet: by when it was made');

      store.writeMessage(a.id, { id: 'm-1', role: 'user', content: 'hi' });
      clock += 10;
      assert.deepEqual(store.list().map((s) => s.title), ['A', 'B']);
      assert.equal(store.list()[0].chattedAt, 1_020, "its line's own time");

      // A rename and a model pick are changes, not chats.
      store.update(b.id, { title: 'B renamed', model: 'other' });
      clock += 10;
      assert.deepEqual(store.list().map((s) => s.title), ['A', 'B renamed']);
      assert.ok(store.list()[1].updatedAt > store.list()[0].chattedAt, 'though it was changed last');
      // And one with lines keeps its line's time through a rename.
      store.update(a.id, { title: 'A renamed' });
      clock += 10;
      assert.equal(store.list().find((s) => s.id === a.id).chattedAt, 1_020);

      // A line with no `at`, from before lines were stamped: its updatedAt.
      store.update(b.id, { messages: [{ id: 'm-old', role: 'user', content: 'from long ago' }] });
      assert.equal(store.list()[0].title, 'B renamed');
      assert.equal(store.list()[0].chattedAt, store.list()[0].updatedAt);
    } finally {
      Date.now = realNow;
      await Promise.all(store.list().map((s) => store.flush(s.id)));
    }
  });
});

test("an agent's task as it was sent stays on its line through later writes while its words do, and a panel cannot add one (D536)", async () => {
  await withHome(async (home) => {
    const store = createSessionStore({ home });
    const s = store.create({ title: 'Scout' });
    const framed = 'check stock\n\n(Asked by another conversation.)';
    store.writeMessage(s.id, { id: 'm-1', role: 'user', content: 'check stock', wire: framed });
    const line = () => store.get(s.id).messages.find((m) => m.id === 'm-1');

    // Written again without it (a retry): kept.
    store.writeMessage(s.id, { id: 'm-1', role: 'user', content: 'check stock' });
    assert.equal(line().wire, framed);
    // A panel's whole-list save without it: kept.
    store.update(s.id, { messages: [{ id: 'm-1', role: 'user', content: 'check stock' }] });
    assert.equal(line().wire, framed);
    // A panel's save that offers another: the stored one, not that.
    store.update(s.id, { messages: [{ id: 'm-1', role: 'user', content: 'check stock', wire: 'made up' }] });
    assert.equal(line().wire, framed);
    // The words edited: it goes as it now reads.
    store.update(s.id, { messages: [{ id: 'm-1', role: 'user', content: 'check stock and price' }] });
    assert.equal(line().wire, undefined);
    // And a panel cannot put one on a line that never had one.
    store.update(s.id, { messages: [{ id: 'm-1', role: 'user', content: 'check stock and price' }, { id: 'm-2', role: 'user', content: 'x', wire: 'hidden' }] });
    assert.equal(store.get(s.id).messages.find((m) => m.id === 'm-2').wire, undefined);

    // writeMessage with new words drops it too.
    store.writeMessage(s.id, { id: 'm-3', role: 'user', content: 'a', wire: 'a, framed' });
    store.writeMessage(s.id, { id: 'm-3', role: 'user', content: 'b' });
    assert.equal(store.get(s.id).messages.find((m) => m.id === 'm-3').wire, undefined);
  });
});
