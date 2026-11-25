import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { createSessionStore } from '../src/sessions/store.js';

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * Compaction, after it stopped destroying the conversation.
 *
 * It used to do `messages.length = 0` and save that: the summary was the whole
 * of what survived, on screen and on disk, so a compacted conversation could
 * never be read back, branched from before the cut, or summarised differently.
 * Nothing recorded which lines a summary stood for either — a paragraph with no
 * provenance.
 *
 * Now the archive is append-only and each compaction records a group: the ids
 * it covers, the compaction it was built on, and what it produced.
 */

async function api(agent, path, body, method = 'POST') {
  const res = await agent.fetch(path, {
    method,
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() };
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: () => provider,
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

/**
 * A function lifted out of `panel.js` and actually run.
 *
 * The panel cannot be imported — it touches the DOM at module scope — and a
 * source-string assertion about a derivation this central would be satisfied by
 * the code written to satisfy it ([D139](../../SUMMARIZE.md#d139)). Lifting the
 * text and calling it tests the logic rather than its spelling.
 */
function lift(name, ...params) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  // Up to the closing brace in the first column, which is where a top-level
  // function in this file ends and nothing inside one begins.
  const end = panelJs.indexOf('\n}\n', from) + 2;
  const source = panelJs.slice(from, end);
  // The parameters stand in for what the function closes over in the panel.
  return new Function(...params, `${source}\nreturn ${name}();`);
}

const line = (id, role = 'user') => ({ id, role, content: `${role} ${id}` });

test('the live portion is what no compaction covers, under the newest summary', () => {
  const liveView = lift('liveView', 'messages', 'compactions');

  const messages = [line('m-1'), line('m-2', 'assistant'), line('m-3'), line('m-4', 'assistant')];
  assert.deepEqual(
    liveView(messages, []),
    { summary: null, tail: messages, covered: new Set() },
    'with nothing compacted the live portion is the whole conversation',
  );

  const first = { id: 'k-1', covers: ['m-1', 'm-2'], previous: null, summary: 'notes one' };
  const live = liveView(messages, [first]);
  assert.equal(live.summary, first);
  assert.deepEqual(live.tail.map((m) => m.id), ['m-3', 'm-4']);

  // A second compaction supersedes the first and covers only what came after.
  const second = { id: 'k-2', covers: ['m-3', 'm-4'], previous: 'k-1', summary: 'notes two' };
  const after = liveView(messages, [first, second]);
  assert.equal(after.summary, second, 'the newest summary is the one in play');
  assert.deepEqual(after.tail, [], 'and nothing is left to send');
  // The archive is untouched by any of it. This is the whole point.
  assert.equal(messages.length, 4);
});

test('a collapsed tool run is covered without its turn being compacted', () => {
  const liveView = lift('liveView', 'messages', 'compactions');
  const messages = [line('m-1'), line('m-2', 'assistant')];

  // One command inside a turn that is otherwise still live. The message stays
  // in the tail — its prose is still the conversation — and only the run is
  // named as covered.
  // A run record carries no `covers` at all: the runs name it, in the message
  // that holds them. `liveView` has to be about messages and survive that.
  const run = { id: 'k-9', kind: 'run', previous: null, summary: 'node v22.14.0' };
  const live = liveView(messages, [run]);
  assert.deepEqual(live.tail.map((m) => m.id), ['m-1', 'm-2'], 'the turn is untouched');
  assert.equal(live.covered.size, 0, 'and nothing is covered by it');

  // A run group is never the conversation's summary. Taking it as one would
  // make a note about one command the thing this session remembers.
  assert.equal(live.summary, null, 'a run group is not the conversation summary');

  const notes = { id: 'k-1', covers: ['m-1'], previous: null, summary: 'notes' };
  assert.equal(liveView(messages, [notes, run]).summary, notes, 'the newest transcript group is');
  assert.equal(liveView(messages, [run, notes]).summary, notes, 'whichever order they were made in');
});

test('a summary is drawn where the last line it covers used to be', () => {
  const boundaries = lift('compactionBoundaries', 'messages', 'compactions');

  const messages = [line('m-1'), line('m-2'), line('m-3')];
  const at = boundaries(messages, [{ id: 'k-1', covers: ['m-1', 'm-2'], summary: 's' }]);
  assert.deepEqual([...at.keys()], [2], 'above the first line it does not cover');

  // A conversation compacted with nothing said since: the summary sits after
  // the last line, which is where every compaction is the moment it is made.
  const end = boundaries(messages, [{ id: 'k-1', covers: ['m-1', 'm-2', 'm-3'], summary: 's' }]);
  assert.deepEqual([...end.keys()], [3]);

  // And a group whose lines have all been trimmed off the front of a full
  // archive lands at the top of what is left, rather than nowhere.
  const orphan = boundaries(messages, [{ id: 'k-0', covers: ['m-gone'], summary: 's' }]);
  assert.deepEqual([...orphan.keys()], [0]);

  // A run group stands above no position at all: the turn that ran the command
  // is still there in full, with the card collapsed inside it, and a summary
  // block in the log would be a second and wrong rendering of the same thing.
  const inline = boundaries(messages, [{ id: 'k-9', kind: 'run', summary: 's' }]);
  assert.deepEqual([...inline.keys()], [], 'a collapsed run draws no block of its own');
});

test('a summary says how many parts it was written in, and the live lines it holds part of (D472)', () => {
  const from = panelJs.indexOf('function compactedParts(');
  assert.ok(from > 0);
  const compactedParts = new Function(`${panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2)}\nreturn compactedParts;`)();
  assert.equal(compactedParts({}), '');
  assert.equal(compactedParts({ parts: 1 }), '');
  assert.equal(compactedParts({ parts: 3 }), 'in 3 parts');
  assert.equal(compactedParts({ parts: 1, of: 4 }), '1 of 4 parts');
  assert.equal(compactedParts({ parts: 2, of: 3, partly: ['m-5'] }), '2 of 3 parts, part of 1 more message');
  assert.equal(compactedParts({ parts: 2, of: 3, partly: ['m-5', 'm-6'] }), '2 of 3 parts, part of 2 more messages');
  assert.equal(compactedParts({ partly: ['m-5'] }), 'part of 1 more message');
  // On the line under the block, between who wrote it and when.
  assert.match(panelJs, /by\.textContent = \[wrote, compactedParts\(group\), stamp\(group\.at\)\]\.filter\(Boolean\)\.join\(' · '\);/);
});

test('compacting no longer empties the transcript', () => {
  // The regression this exists to prevent, named in the code that caused it.
  const from = panelJs.indexOf('async function compactChat');
  const body = panelJs.slice(from, panelJs.indexOf('\nlet autoCompacted', from));
  assert.ok(!/messages\.length = 0/.test(body), 'the archive must survive a compaction');
  assert.match(body, /covers: covered\.map\(\(m\) => m\.id\)/, 'the group says which lines it stands for');
  assert.match(body, /previous: previous\?\.id \?\? null/, 'and which summary it was built on');
  // Superseded rather than appended: the summariser can see the previous
  // summary now, so stacking them would send the same facts twice.
  assert.match(body, /conversationSummary = summary;/);
  assert.ok(!/conversationSummary \? `\$\{conversationSummary\}/.test(body));
});

test('a new conversation starts with no compactions of its own', () => {
  // Both are conversation state and both have to go together. A fresh session
  // holding the last one's groups would draw a summary above the first line you
  // write, and chain its next compaction to a session this is not.
  for (const fn of ['async function newSession()', 'async function openSessionNow(id, {']) {
    const from = panelJs.indexOf(fn);
    assert.ok(from > 0, `${fn} moved`);
    const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from));
    // A *new* array each time, not the same one emptied. A running turn
    // captures the array it writes into, so that it goes on writing into its
    // own conversation after another is opened; clearing in place would hand
    // it whatever is now on screen, and PATCH it there.
    assert.match(body, /messages = \[\];/);
    assert.match(body, /compactions = \[\];/, `${fn} must replace both`);
  }
});

test('a session keeps its archive and its compactions across a restart', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-compaction-'));
  try {
    const store = createSessionStore({ home });
    const session = store.create({ title: 'Long one' });
    const messages = [line('m-1'), line('m-2', 'assistant'), line('m-3')];
    store.update(session.id, {
      messages,
      compactions: [{ id: 'k-1', covers: ['m-1', 'm-2'], previous: null, summary: 'notes', at: 1 }],
    });

    await store.flushAll();
    await store.flushAll();
    const reopened = createSessionStore({ home }).get(session.id);
    assert.equal(reopened.messages.length, 3, 'every line is still there');
    assert.equal(reopened.compactions.length, 1);
    assert.deepEqual(reopened.compactions[0].covers, ['m-1', 'm-2']);

    // The picker carries neither: twenty sessions in a dropdown must not drag
    // twenty transcripts and every summary they have ever produced.
    const [row] = createSessionStore({ home }).list();
    assert.equal(row.messages, undefined);
    assert.equal(row.compactions, undefined);
    assert.equal(row.messageCount, 3);
    assert.equal(row.compactionCount, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a session written before ids and compactions existed still loads', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aida-compaction-old-'));
  try {
    const store = createSessionStore({ home });
    const session = store.create({});
    // The old shape: no ids on the messages, no compactions field at all.
    store.update(session.id, { messages: [{ role: 'user', content: 'hello' }] });

    await store.flushAll();
    const reopened = createSessionStore({ home }).get(session.id);
    assert.deepEqual(reopened.compactions, [], 'given the field rather than left undefined');
    assert.equal(reopened.messages[0].content, 'hello');
    // The panel is what mints the missing ids, on the way in.
    assert.match(panelJs, /id: m\.id \|\| newId\('m'\)/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a compaction record is checked like anything else written to disk', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { body: session } = await api(agent, '/sessions', {});
  const patch = (compactions) => api(agent, `/sessions/${session.id}`, { compactions }, 'PATCH');
  const good = { id: 'k-1', covers: ['m-1'], previous: null, summary: 'notes' };

  assert.equal((await patch([good])).status, 200);
  assert.equal((await patch([{ ...good, previous: 'k-0' }])).status, 200);
  assert.equal((await patch('k-1')).status, 400, 'compactions must be an array');
  assert.equal((await patch([{ ...good, id: undefined }])).status, 400, 'a group needs an id');
  // A group with no covers is a summary standing for nothing — the state this
  // whole change replaces.
  assert.equal((await patch([{ ...good, covers: undefined }])).status, 400);
  assert.equal((await patch([{ ...good, covers: [12] }])).status, 400);
  assert.equal((await patch([{ ...good, summary: '   ' }])).status, 400);
  assert.equal((await patch([{ ...good, summary: 'x'.repeat(40_001) }])).status, 200);
  assert.equal((await patch([{ ...good, previous: 12 }])).status, 400);
  assert.equal((await patch([{ ...good, at: 'yesterday' }])).status, 400);

  // What a group stands for. Absent is `transcript`, which is what every group
  // written before run groups existed is.
  assert.equal((await patch([{ ...good, kind: 'transcript' }])).status, 200);
  // A run record says which runs it stands for, and they name it back.
  assert.equal((await patch([{ ...good, kind: 'run', covers: ['t-1'] }])).status, 200);
  assert.equal((await patch([{ ...good, kind: 'run', covers: undefined }])).status, 400);
  assert.equal((await patch([{ ...good, kind: 'everything' }])).status, 400);

  // How many parts, of how many, and the live lines it holds part of (D472).
  assert.equal((await patch([{ ...good, parts: 2, of: 3, partly: ['m-2'] }])).status, 200);
  assert.equal((await patch([{ ...good, parts: 3 }])).status, 200);
  assert.equal((await patch([{ ...good, parts: 0 }])).status, 400);
  assert.equal((await patch([{ ...good, parts: 1.5 }])).status, 400);
  assert.equal((await patch([{ ...good, parts: '2' }])).status, 400);
  assert.equal((await patch([{ ...good, of: 1_001 }])).status, 400);
  assert.equal((await patch([{ ...good, parts: 3, of: 2 }])).status, 400, 'of is at least its parts');
  assert.equal((await patch([{ ...good, partly: 'm-2' }])).status, 400);
  assert.equal((await patch([{ ...good, partly: [12] }])).status, 400);
  assert.equal((await patch([{ ...good, partly: ['x'.repeat(65)] }])).status, 400);

  // The ids a run carries: what names it, and what names the job behind it.
  const withRuns = (tools) => api(
    agent,
    `/sessions/${session.id}`,
    { messages: [{ role: 'assistant', content: 'done', tools }] },
    'PATCH',
  );
  assert.equal((await withRuns([{ id: 't-1', jobId: 'job-1', compactId: 'k-1', command: 'x' }])).status, 200);
  // Optional, so a session written before either existed still loads.
  assert.equal((await withRuns([{ command: 'x' }])).status, 200);
  assert.equal((await withRuns([{ id: 12, command: 'x' }])).status, 400);
  assert.equal((await withRuns([{ id: '', command: 'x' }])).status, 400);
  assert.equal((await withRuns([{ jobId: 'x'.repeat(65), command: 'x' }])).status, 400);
  assert.equal((await withRuns([{ compactId: 12, command: 'x' }])).status, 400);

  // And the line ids on the transcript itself.
  const message = { role: 'user', content: 'hello' };
  assert.equal((await api(agent, `/sessions/${session.id}`, { messages: [{ ...message, id: 'm-1' }] }, 'PATCH')).status, 200);
  assert.equal((await api(agent, `/sessions/${session.id}`, { messages: [{ ...message, id: 12 }] }, 'PATCH')).status, 400);
  assert.equal((await api(agent, `/sessions/${session.id}`, { messages: [{ ...message, id: 'x'.repeat(65) }] }, 'PATCH')).status, 400);
});

test('the previous summary goes up with the transcript, to be superseded', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'notes two' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const { status, body } = await api(agent, '/chat/compact', {
    provider: 'stub',
    summary: 'notes one: node is v22.14.0',
    messages: [{ role: 'user', content: 'and the npm version?' }],
  });

  assert.equal(status, 200);
  assert.equal(body.summary, 'notes two');
  // Who wrote it, so the record can say. By the time anyone asks why a summary
  // lost half a conversation, the picker has moved on.
  assert.equal(body.model, 'stub-1');

  const sent = asked.messages[0].content;
  assert.match(sent, /Summary of earlier conversation:\nnotes one: node is v22\.14\.0/);
  assert.match(sent, /Conversation since:\n\nUser: and the npm version\?/);
  // Carried forward, not described. Without this the model writes "the earlier
  // summary covered the node version" and one compaction later the conversation
  // has forgotten what the version was.
  assert.match(asked.system, /Carry its facts forward/);
  assert.match(asked.system, /do not describe it/);

  // A first compaction has no earlier summary, and is not told about one.
  await api(agent, '/chat/compact', { provider: 'stub', messages: [{ role: 'user', content: 'hello' }] });
  // Fenced as a record, not a conversation to carry on (D451).
  assert.equal(asked.messages[0].content, '<transcript>\nUser: hello\n</transcript>');
  assert.ok(!/Carry its facts forward/.test(asked.system));
});

test('attached pictures do not count against compaction: it reads them as a note, so their bytes cannot refuse it (D455)', async (t) => {
  // The conversation the user hit: 4,479 KB against the 3,906 KB limit, 4,203
  // KB of it attached images. Compaction flattens each picture to a note and
  // never sends its bytes, so counting them refused Compact in the very
  // conversation it was the way out of.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  let asked = null;
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'notes' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });
  // Two 2.2 MB pictures, then an answer: 4.4 MB of bytes, a few words of text.
  const picture = { type: 'image', mediaType: 'image/png', data: 'A'.repeat(Math.ceil((2.2 * 1024 * 1024 * 4) / 3)) };
  const messages = [
    { role: 'user', content: [picture, { type: 'text', text: 'what is in these?' }] },
    { role: 'user', content: [picture, { type: 'text', text: 'and this one?' }] },
    { role: 'assistant', content: 'two screenshots of the login page' },
  ];

  const { status, body } = await api(agent, '/chat/compact', { provider: 'stub', messages });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.summary, 'notes');
  const sent = asked.messages[0].content;
  assert.match(sent, /User: \[an image was attached here\]\nwhat is in these\?/);
  assert.ok(sent.length < 1000, 'the pictures themselves were not sent');

  // A turn still counts them: there they are sent.
  const turn = await api(agent, '/chat', { provider: 'stub', messages: messages.slice(0, 2) });
  assert.equal(turn.status, 400);
  assert.match(turn.body.detail, /conversation too large: .* most of it is attached images/);
});

test('a summary is told to keep what a command established', async (t) => {
  // Evidence is on the wire now, so it is in front of the summariser. "Checked
  // the node version" is the note it writes by default; "node v22.14.0" is the
  // one that stops the next turn running the command again.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'notes' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  await api(agent, '/chat/compact', { provider: 'stub', messages: [{ role: 'user', content: 'hello' }] });
  assert.match(asked.system, /keep what the output establishe/);
  assert.match(asked.system, /rather than noting that a command was run/);
});


test('a picture in a turn does not take the words with it', async (t) => {
  // `${m.content}` on parts content gave `User: [object Object]` — the
  // question's text lost from the summary, silently, on any turn that carried
  // an image. `flatten` is what the transcript line was always meant to use.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'notes' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  await api(agent, '/chat/compact', {
    provider: 'stub',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', mediaType: 'image/png', data: 'AAAA' },
        { type: 'text', text: 'what does this say' },
      ],
    }],
  });

  const sent = asked.messages[0].content;
  assert.match(sent, /what does this say/, 'the words survive');
  assert.match(sent, /an image was attached here/, 'and the picture is named rather than dropped');
  assert.ok(!sent.includes('[object Object]'));
});

test('a run is described by what it established, not by what it was', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'node v22.14.0 is on PATH' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const { status, body } = await api(agent, '/chat/describe-run', {
    provider: 'stub',
    command: 'node --version',
    purpose: 'check the node version',
    status: 'Exit 0',
    output: 'v22.14.0',
  });

  assert.equal(status, 200);
  assert.equal(body.description, 'node v22.14.0 is on PATH');
  assert.equal(body.model, 'stub-1');

  // The record, labelled, so a wall of output does not read as a question.
  assert.match(asked.messages[0].content, /Command: node --version/);
  assert.match(asked.messages[0].content, /Output:/);
  // The instruction is the whole reason this is not `/chat/compact`.
  assert.match(asked.system, /what it established/);
  assert.match(asked.system, /Do not describe what the command was/);
  // No tools, and the least reasoning: this compresses a record, it does not
  // act on one.
  assert.deepEqual(asked.tools, []);
});

test('a description that runs long is trimmed, not refused', async (t) => {
  // It replaces an output. A description longer than what it stands for is a
  // compaction that made things worse — but a model that answered in three
  // sentences still answered, and throwing that away would leave the run
  // uncollapsible.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream() {
      yield { type: 'text', text: `${'word '.repeat(400)}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const { status, body } = await api(agent, '/chat/describe-run', {
    provider: 'stub',
    command: 'x',
    output: 'y',
  });
  assert.equal(status, 200);
  const cap = Number(readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8')
    .match(/const MAX_DESCRIPTION = (\d+);/)[1]);
  assert.ok(body.description.length <= cap, `${body.description.length} is over ${cap}`);
});

test('a model that thinks and writes nothing says which kind of nothing', async (t) => {
  // Shared with `/chat/compact`, and worth having once: a run out of budget
  // mid-reasoning and a provider returning an empty string need different
  // fixes, and "returned nothing" describes both.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream() {
      yield { type: 'thinking', text: 'thinking about it at length' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const { status, body } = await api(agent, '/chat/describe-run', { provider: 'stub', command: 'x' });
  assert.equal(status, 502);
  assert.equal(body.error, 'empty_summary');
  assert.match(body.detail, /spent the whole reply thinking/);
});

test('describe-run refuses a request with no command', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'stub-1',
    async *stream() { yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  });
  const { status, body } = await api(agent, '/chat/describe-run', { provider: 'stub', command: '  ' });
  assert.equal(status, 400);
  assert.equal(body.error, 'invalid_request');
});

for (const size of [12021, 410000]) {
  test('a generated ' + size + '-character summary reaches short memory and its record survives reopening', async (t) => {
    const agent = await startTestAgent();
    t.after(() => agent.close());
    const summary = 's'.repeat(size);
    withProvider(agent, {
      name: 'stub', model: 'chosen', maxOutputTokens: 384000,
      async *stream() { yield { type: 'text', text: summary }; yield { type: 'done', stopReason: 'end_turn' }; },
    });
    const created = await api(agent, '/sessions', {});
    const id = created.body.id;
    const messages = [line('m-1'), line('m-2', 'assistant')];
    const compacted = await api(agent, '/chat/compact', { messages });
    assert.equal(compacted.status, 200);
    const group = { id: 'k-1', at: Date.now(), covers: ['m-1', 'm-2'], previous: null, summary: compacted.body.summary };
    // These are the panel's two writes, not just an in-memory store update.
    const memory = await api(agent, '/sessions/' + id, { shortMemory: compacted.body.summary }, 'PATCH');
    assert.equal(memory.status, 200);
    const record = await api(agent, '/sessions/' + id, { messages, compactions: [group] }, 'PATCH');
    assert.equal(record.status, 200);
    const reopened = await api(agent, '/sessions/' + id, undefined, 'GET');
    assert.equal(reopened.body.shortMemory, summary);
    assert.equal(reopened.body.compactions[0].summary, summary);
    const restarted = createSessionStore({ home: agent.ctx.config.home }).get(id);
    assert.equal(restarted.shortMemory, summary);
    assert.equal(restarted.messages.length, 2);
  });
}

test('a refused compaction memory write produces a notice, including transport failures', async () => {
  // The write names the conversation the compaction started in, not the one
  // on screen when it finished (D256).
  const from = panelJs.indexOf('  send(MSG.SESSION_PATCH, { id: sessionId, shortMemory: summary })');
  const end = panelJs.indexOf('\n  saveTranscript(target);', from);
  assert.ok(from > 0 && end > from);
  const source = `return ${panelJs.slice(from, end).trim()}`;
  const write = new Function('session', 'sessionId', 'summary', 'send', 'MSG', 'notice', 'explainReply', source);
  for (const send of [async () => ({ ok: false, error: 'disk full' }), async () => { throw Error('bridge disconnected'); }]) {
    const notices = [];
    await write({ id: 'c-test-1' }, 'c-test-1', 'notes', send, { SESSION_PATCH: 'patch' }, text => notices.push(text), r => r.error);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /Could not save this conversation's memory: (disk full|bridge disconnected)/);
  }
  const notices = [];
  await write({ id: 'c-test-1' }, 'c-test-1', 'notes', async () => ({ ok: true, data: {} }), { SESSION_PATCH: 'patch' }, text => notices.push(text), r => r.error);
  assert.deepEqual(notices, []);
});
