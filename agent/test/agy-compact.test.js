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
