import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { readState } from '../src/agy/workspace.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';
import { trajectoryIdFor, isUuid } from '../src/sessions/keys.js';

/**
 * D517: compacting an `agy` conversation. `agy` writes the summary in its own
 * conversation; the record is `kagy-<that conversation>`; the next turn starts
 * a new `agy` conversation from the summary; the old one is shrunk on disk.
 * AIDA writes it from its record when `agy` cannot.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-compact-user-'));
const stateFile = join(userHome, 'state.json');
const logFile = join(userHome, 'runs.jsonl');
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, FAKE_AGY_STATE: process.env.FAKE_AGY_STATE };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
process.env.FAKE_AGY_STATE = stateFile;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});
const setState = (s = {}) => { writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s })); writeFileSync(logFile, ''); };
const runs = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

function tempDir(t, prefix = 'aida-agy-compact-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function agentWithAgy(t) {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const session = agent.ctx.sessions.create({ title: 'agy compact' });
  agent.ctx.sessions.update(session.id, { provider: 'agy', model: 'gemini-4-hydrogen-low' });
  let n = 0;
  const say = async (text) => {
    n += 1;
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ sessionId: session.id, provider: 'agy', model: 'gemini-4-hydrogen-low', messageId: `m-r${n}`, question: { id: `m-q${n}`, content: text }, messages: [...wire(), { role: 'user', content: text }] }),
    });
    return res.text();
  };
  // What the panel would send: the stored lines as they are.
  const wire = () => (agent.ctx.sessions.get(session.id).messages ?? []).filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content }));
  const compact = async () => (await agent.fetch(`/sessions/${session.id}/compact`, { method: 'POST', headers: auth, body: '{}' })).json();
  return { agent, session, say, compact };
}

async function shrunk(id) {
  for (let i = 0; i < 100; i += 1) {
    if (runs().some((r) => r.args?.[0] === 'conversations' && r.args?.[3] === id)) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return false;
}

test('Compact on an agy conversation: agy writes the summary in its own conversation, kagy-<id>, then a new agy conversation from it', async (t) => {
  const { agent, session, say, compact } = await agentWithAgy(t);
  setState({ reply: 'Noted: you like green tea.' });
  await say('I like green tea.');
  const first = agent.ctx.sessions.get(session.id).trajectoryId;
  assert.ok(isUuid(first, 4) && first !== trajectoryIdFor(session.id));

  setState({ reply: '- The user likes green tea.' });
  const done = await compact();
  assert.ok(done.compaction, JSON.stringify(done));
  assert.equal(done.compaction.id, `kagy-${first}`, 'the record names the agy conversation it closed');
  assert.equal(done.compaction.summary, '- The user likes green tea.');
  assert.equal(done.compaction.provider, 'agy');
  const [asked] = runs().filter((r) => r.turn);
  assert.deepEqual(asked.args.slice(-2), ['--conversation', first], 'asked in its own conversation');
  assert.match(asked.content, /^Summarise the conversation below so it can replace the full transcript\.[\s\S]*This time the conversation to summarise is this one/);
  assert.equal(asked.plugins !== null, true);
  assert.match(asked.agent, /\ntools: \[\]\n/, 'no tool of agy\'s own for the summary');
  const after = agent.ctx.sessions.get(session.id);
  assert.equal(after.trajectoryId, trajectoryIdFor(session.id), 'closed: the next turn starts a new agy conversation');
  assert.equal(after.shortMemory, '- The user likes green tea.', '#smf1 is the summary');
  assert.ok(await shrunk(first), 'the old one is shrunk on disk with agy conversations compact');
  const shrink = runs().find((r) => r.args?.[0] === 'conversations');
  assert.deepEqual(shrink.args, ['conversations', 'compact', '--yes', first], 'flags before the id, as agy reads them');

  setState({ reply: 'Green tea, yes.' });
  await say('What do I like?');
  const [next] = runs().filter((r) => r.turn);
  assert.ok(!next.args.includes('--conversation'), 'a new agy conversation');
  assert.match(next.agent, /The user likes green tea\./, 'which starts from the summary, in its instructions');
  const second = agent.ctx.sessions.get(session.id).trajectoryId;
  assert.ok(isUuid(second, 4) && second !== first && second !== trajectoryIdFor(session.id));
});

test('when agy cannot write it, AIDA writes the summary from its record, apart, and the agy conversation is still closed', async (t) => {
  const { agent, session, say, compact } = await agentWithAgy(t);
  setState({ reply: 'ok' });
  await say('Remember: the build uses Node 23.');
  const first = agent.ctx.sessions.get(session.id).trajectoryId;

  setState({ gone: [first], reply: '- Builds use Node 23.' });
  const done = await compact();
  assert.ok(done.compaction, JSON.stringify(done));
  assert.match(done.compaction.id, /^k-[0-9a-f-]{36}$/, 'not agy\'s own summary: an ordinary record');
  assert.equal(done.compaction.summary, '- Builds use Node 23.');
  const turns = runs().filter((r) => r.turn);
  assert.deepEqual(turns[0].args.slice(-2), ['--conversation', first], 'agy was asked first');
  assert.ok(!turns[1].args.includes('--conversation'), 'then a one-off');
  assert.match(turns[1].cwd, /\.aida-ping$/, 'apart from the chat\'s own');
  assert.match(turns[1].agent, /Summarise the conversation below/, 'with AIDA\'s instruction as its prompt');
  assert.match(turns[1].content, /<transcript>[\s\S]*Node 23[\s\S]*<\/transcript>/, 'from the record');
  assert.equal(agent.ctx.sessions.get(session.id).trajectoryId, trajectoryIdFor(session.id));
  assert.ok(await shrunk(first));
});

test('a conversation agy holds nothing of is compacted as any is, and nothing of agy\'s is touched', async (t) => {
  const { agent, session, compact } = await agentWithAgy(t);
  agent.ctx.sessions.update(session.id, { messages: [{ id: 'm-1', role: 'user', content: 'hello' }, { id: 'm-2', role: 'assistant', content: 'hi' }] });
  setState({ reply: '- Greetings.' });
  const done = await compact();
  assert.ok(done.compaction, JSON.stringify(done));
  assert.match(done.compaction.id, /^k-/);
  const turns = runs().filter((r) => r.turn);
  assert.equal(turns.length, 1, 'no agy conversation to ask: straight to the summary from the record');
  assert.equal(agent.ctx.sessions.get(session.id).trajectoryId, trajectoryIdFor(session.id));
  assert.ok(!runs().some((r) => r.args?.[0] === 'conversations'));
});

test('summarise: only in the conversation the folder holds, and a Stop ends it; a checkpoint step is marked in the turn', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const p = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  setState({ checkpoint: 'Condensed 40 steps.' });
  const events = [];
  let adopted = null;
  for await (const e of p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'x' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir, adoptTrajectory: (v) => { adopted = v; } })) events.push(e);
  const mark = events.find((e) => e.type === 'tool_finished');
  assert.equal(mark.note, 'agy condensed its context here');
  assert.equal(mark.output, 'Condensed 40 steps.');

  assert.equal((await p.summarise({ trajectoryId: 'other', workdir, instruction: 'x' })).error, 'no_agy_conversation');
  assert.equal(readState(workdir).conversationId, adopted);
  setState({ holdMs: 30_000 });
  const control = new AbortController();
  const asked = p.summarise({ trajectoryId: adopted, workdir, instruction: 'summarise', signal: control.signal });
  setTimeout(() => control.abort(), 300);
  assert.equal((await asked).error, 'compact_stopped');
});

/*
 * D556: after another model answered, `agy`'s own conversation holds none of
 * its turns. Switched back to `agy` and compacted before a turn, the summary
 * is written from the record, which has them, and the old `agy` conversation
 * is still closed.
 */
for (const [name, reply] of [
  ['another model answered after agy (OpenRouter)', { provider: 'openrouter', model: 'some/model-2m' }],
  ['the fallback finished a turn agy started', { provider: 'spare', model: 'spare-1', fallback: { from: { provider: 'agy', model: 'gemini-4-hydrogen-low' }, reason: 'rate_limited' } }],
]) {
  test(`Compact on agy after ${name}: from the record, not agy's own conversation`, async (t) => {
    const { agent, session, say, compact } = await agentWithAgy(t);
    setState({ reply: 'Noted: green tea.' });
    await say('I like green tea.');
    const first = agent.ctx.sessions.get(session.id).trajectoryId;
    assert.ok(isUuid(first, 4) && first !== trajectoryIdFor(session.id));
    const before = agent.ctx.sessions.get(session.id).messages;
    agent.ctx.sessions.update(session.id, { messages: [...before,
      { id: 'm-q-other', role: 'user', content: 'And the deploy target is eu-west-9.' },
      { id: 'm-r-other', role: 'assistant', content: 'Noted: eu-west-9.', ...reply },
    ] });

    setState({ reply: '- Green tea. Deploys to eu-west-9.' });
    const done = await compact();
    assert.ok(done.compaction, JSON.stringify(done));
    assert.match(done.compaction.id, /^k-[0-9a-f-]{36}$/, 'an ordinary record, not agy\'s own summary');
    const turns = runs().filter((r) => r.turn);
    assert.equal(turns.length, 1, 'agy\'s old conversation is not asked');
    assert.ok(!turns[0].args.includes('--conversation'), 'a one-off');
    assert.match(turns[0].content, /<transcript>[\s\S]*green tea[\s\S]*eu-west-9[\s\S]*<\/transcript>/, 'the other model\'s turn is in what is summarised');
    assert.deepEqual(done.compaction.covers, agent.ctx.sessions.get(session.id).messages.map((m) => m.id), 'and the record covers every line');
    assert.equal(agent.ctx.sessions.get(session.id).trajectoryId, trajectoryIdFor(session.id), 'the old agy conversation is closed');
    assert.ok(await shrunk(first));
  });
}

test('agyAnsweredLast: the newest reply since the last compaction, by provider name', async () => {
  const { agyAnsweredLast } = await import('../src/routes/chat.js');
  const said = (id, provider) => ({ id, role: 'assistant', content: 'x', ...(provider ? { provider } : {}) });
  const asked = (id) => ({ id, role: 'user', content: 'q' });
  assert.equal(agyAnsweredLast({ messages: [asked('a'), said('b', 'agy')] }, 'agy'), true);
  assert.equal(agyAnsweredLast({ messages: [asked('a'), said('b', 'agy'), asked('c')] }, 'agy'), true, 'a question after it is not a reply');
  assert.equal(agyAnsweredLast({ messages: [said('b', 'agy'), said('d', 'openrouter')] }, 'agy'), false);
  assert.equal(agyAnsweredLast({ messages: [said('d', 'openrouter'), said('b', 'agy')] }, 'agy'), true, 'agy answered again since');
  assert.equal(agyAnsweredLast({ messages: [said('b', 'agy'), said('d', 'openrouter')], compactions: [{ id: 'k', covers: ['d'] }] }, 'agy'), true, 'only what is not compacted');
  assert.equal(agyAnsweredLast({ messages: [asked('a')] }, 'agy'), false, 'no reply at all');
  assert.equal(agyAnsweredLast({ messages: [said('b')] }, 'agy'), false, 'a reply with no provider');
  assert.equal(agyAnsweredLast({ messages: [said('b')] }, undefined), false, 'no name matches no provider');
});

/*
 * D558: agy reads a part as several messages in one run, each under its
 * 150,000-character message, so a part sized to the window goes in whole
 * (one message is cut at ~192,000 characters, measured).
 */
function longLines(count, chars) {
  const messages = [];
  for (let i = 0; i < count; i += 1) {
    const body = Array.from({ length: Math.ceil(chars / 60) }, (_, k) => `Line ${i}.${k}: the build notes say step ${k} passed.`).join('\n').slice(0, chars);
    messages.push({ id: `m-l${i}`, role: i % 2 ? 'assistant' : 'user', content: body, ...(i % 2 ? { provider: 'openrouter', model: 'some/model-2m' } : {}) });
  }
  return messages;
}

test('Compact on agy, a 400,000-character conversation: one run, several messages under 150,000 each, the last answered with the summary', async (t) => {
  const { agent, session, compact } = await agentWithAgy(t);
  agent.ctx.sessions.update(session.id, { messages: longLines(20, 20_000) });
  setState({ reply: '- Build notes: every step passed.' });
  const done = await compact();
  assert.ok(done.compaction, JSON.stringify(done));
  const [run, ...more] = runs().filter((r) => r.turn);
  assert.ok(run.contents.length >= 3, `several messages: ${run.contents.length}`);
  for (const [i, c] of run.contents.entries()) assert.ok(c.length <= 150_000, `message ${i + 1} is ${c.length} characters`);
  assert.match(run.contents[0], /^Part 1 of \d+ of what to summarise\. Read it and reply only with OK;[\s\S]*<transcript>/);
  assert.match(run.contents.at(-1), /That was all of it\. Now answer as your instructions say\.$/);
  // Nothing left out, nothing twice: the pieces, with their headings taken off, are the transcript.
  const body = run.contents.map((c) => c.replace(/^Part \d+ of \d+[^\n]*\n\n/, '').replace(/\n\nThat was all of it\.[^\n]*$/, '')).join('');
  assert.match(body, /^<transcript>\n[\s\S]*Line 19\.\d+[\s\S]*<\/transcript>$/);
  assert.equal((body.match(/Line 7\.12: /g) ?? []).length, 1);
  assert.doesNotMatch(run.contents.join(''), /read_handover/);
  assert.match(run.agent, /Summarise the conversation below/, 'the instruction is the agent\'s prompt');
  assert.match(run.cwd, /\.aida-ping$/, 'apart from the chat\'s own');
  assert.equal(done.compaction.summary, '- Build notes: every step passed.', 'the last turn\'s reply, not the OKs');
  assert.equal(more.length + 1, done.compaction.parts ?? 1);
  assert.deepEqual(done.compaction.covers, agent.ctx.sessions.get(session.id).messages.map((m) => m.id), 'every line covered');
});

test('Compact on agy: agy condensing what it read is answered as too long, and the part is divided and asked again', async (t) => {
  const { agent, session, compact } = await agentWithAgy(t);
  agent.ctx.sessions.update(session.id, { messages: longLines(20, 20_000) });
  setState({ reply: '- Build notes.', condenseAt: 0 });
  const done = await compact();
  assert.ok(done.compaction, JSON.stringify(done));
  const turns = runs().filter((r) => r.turn);
  assert.ok(turns[0].contents.length > 1, 'asked whole first, in several messages');
  assert.ok(turns.length > 2, `then divided: ${turns.length} runs`);
  // It stops being condensed once each part is one message.
  assert.equal(turns.at(-1).contents.length, 1);
  assert.deepEqual(done.compaction.covers, agent.ctx.sessions.get(session.id).messages.map((m) => m.id));
});

test('textPieces: in order, nothing lost, each at most the limit, cut at a line break in its second half', async () => {
  const { textPieces } = await import('../src/agy/provider.js');
  const text = Array.from({ length: 1_000 }, (_, i) => `row ${i} of the notes`).join('\n');
  const pieces = textPieces(text, 2_000);
  assert.equal(pieces.join(''), text);
  assert.ok(pieces.every((p) => p.length <= 2_000));
  assert.ok(pieces.slice(0, -1).every((p) => p.endsWith('\n')));
  assert.deepEqual(textPieces('short', 2_000), ['short']);
  assert.deepEqual(textPieces('x'.repeat(5_000), 2_000).map((p) => p.length), [2_000, 2_000, 1_000], 'no line break: at the limit');
});
