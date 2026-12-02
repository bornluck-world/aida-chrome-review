import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { planTurn, openingMessage, newLines } from '../src/agy/message.js';
import { createAgyProvider, failureEvent } from '../src/agy/provider.js';
import { hashOf, readState } from '../src/agy/workspace.js';
import { takeSlot, runsInFlight } from '../src/agy/run.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';
import { trajectoryIdFor, isUuid } from '../src/sessions/keys.js';

/**
 * D514: chat through Google's `agy`, one run per turn, as the `aida` agent in
 * the conversation's folder, with `agy`'s own conversation id kept as the
 * record's `trajectoryId`. The fake `agy` streams as 1.5.21 did.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-chat-user-'));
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
for (const p of ['chemistry', 'firebase']) mkdirSync(join(userHome, '.gemini', 'config', 'plugins', p), { recursive: true });

const setState = (s = {}) => { writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s })); writeFileSync(logFile, ''); };
const turns = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.turn);
const SID = 'c-mta0aq10-mzdj';
const user = (content) => ({ role: 'user', content });
/**
 * A folder as the system names it: on macOS the temp folder is `/var/…` to
 * the agent and `/private/var/…` to a process started in it, and Windows
 * does not mind case (D519).
 */
const samePath = (p) => {
  let real = p;
  try { real = realpathSync(p); } catch { /* not there: as given */ }
  return real.toLowerCase();
};
const said = (content) => ({ role: 'assistant', content });

function tempDir(t, prefix = 'aida-agy-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('planTurn: start with a recap unless agy holds exactly what AIDA sent it, then send only what is new', () => {
  const derived = trajectoryIdFor(SID);
  const agyId = '3612c3da-ac5b-4462-bdbb-eb7dffbf97a5';
  const first = [user('hello')];
  assert.deepEqual(planTurn({ sessionId: SID, trajectoryId: derived, system: 'S', messages: first }).why, 'none_yet');
  const start = planTurn({ sessionId: SID, trajectoryId: derived, system: 'S', messages: first });
  assert.equal(start.conversation, null);
  assert.equal(start.message, 'hello');
  const saved = start.state(agyId);
  assert.deepEqual(saved, { conversationId: agyId, systemHash: hashOf('S'), inputCount: 1, inputHash: hashOf(first) });

  const next = [user('hello'), said('hi there'), user('[ran] x\nand then?'), user('more')];
  const cont = planTurn({ sessionId: SID, trajectoryId: agyId, system: 'S', messages: next, saved });
  assert.equal(cont.why, 'continue');
  assert.equal(cont.conversation, agyId);
  assert.equal(cont.message, '[ran] x\nand then?\n\nmore', 'everything after agy\'s reply, AIDA\'s lines included');

  const why = (over) => planTurn({ sessionId: SID, trajectoryId: agyId, system: 'S', messages: next, saved, ...over }).why;
  assert.equal(why({ system: 'S2' }), 'head_reset');
  assert.equal(why({ saved: { ...saved, conversationId: 'other' } }), 'not_ours');
  assert.equal(why({ saved: null }), 'not_ours');
  assert.equal(why({ messages: [user('HELLO'), said('hi there'), user('x')] }), 'history_changed');
  assert.equal(why({ messages: [user('hello'), said('hi'), user('a'), said('from OpenRouter'), user('back')] }), 'another_model');
  assert.equal(why({ trajectoryId: derived }), 'none_yet');
  assert.equal(why({ messages: [user('hello'), said('hi')] }), 'nothing_new');
  const ping = planTurn({ sessionId: SID, trajectoryId: agyId, system: 'S', messages: [user('ping')], saved, oneOff: true });
  assert.deepEqual([ping.conversation, ping.message, ping.state, ping.why], [null, 'ping', null, 'one_off']);

  const opening = openingMessage([user('a'), said('b'), user([{ type: 'text', text: 'c' }, { type: 'image', mediaType: 'image/png', data: 'x' }])]);
  assert.match(opening, /^The conversation so far, before you joined it/);
  assert.match(opening, /<conversation>\nUser: a\n\nAssistant: b\n<\/conversation>\n\nc\n\[a picture\]$/);
  assert.equal(newLines([user('x'), { role: 'assistant', content: '', items: [{ type: 'function_call', name: 'add_memory', arguments: '{}' }] }]), 'x\n\nAssistant: [called add_memory({})]');
});

test('a failed run says why in AIDA\'s terms: signed out, rate limited, or agy\'s own words', () => {
  assert.deepEqual(failureEvent('error: authentication required'), { type: 'error', code: 'not_connected', message: 'agy is not signed in: press Connect on its card in Subs.', retryable: false });
  assert.equal(failureEvent('RESOURCE_EXHAUSTED: weekly quota reached').code, 'rate_limited');
  assert.equal(failureEvent('').message, 'agy: agy stopped without an answer.');
  assert.equal(failureEvent('boom').code, 'agy_failed');
});

test('run slots: at most the stated number at once, the rest wait their turn', async () => {
  const a = await takeSlot(2);
  const b = await takeSlot(2);
  let third = false;
  let waited = 0;
  const c = takeSlot(2, { onWait: (n) => { waited = n; } }).then((r) => { third = true; return r; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(third, false);
  assert.equal(waited, 2);
  a();
  const release = await c;
  assert.equal(third, true);
  b(); release();
  assert.equal(runsInFlight(), 0);
});

async function collect(stream) {
  const events = [];
  for await (const e of stream) events.push(e);
  return events;
}

test('the provider: a turn runs agy as the aida agent in the conversation folder, adopts its id, then continues it', async (t) => {
  const home = tempDir(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'conversation-x');
  saveSignedInElsewhere('agy', { signedInBy: 'agy', email: 'someone@example.com' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  assert.equal(provider.type, 'agy');
  assert.equal(provider.model, 'gemini-4-hydrogen-low');
  assert.equal(provider.connected, true);
  assert.equal(provider.supportsTools, true, 'AIDA tools through MCP (D515)');

  setState({ thinking: 120, reply: 'Hello from agy' });
  let adopted = null;
  const ask = (messages, trajectoryId, extra = {}) => collect(provider.stream({
    model: 'gemini-4-hydrogen-low', system: 'You are AIDA.', messages, sessionId: SID, trajectoryId, workdir,
    adoptTrajectory: (v) => { adopted = v; }, ...extra,
  }));
  const one = await ask([user('hi')], trajectoryIdFor(SID));
  assert.equal(one.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello from agy\n');
  assert.deepEqual(one.find((e) => e.type === 'thinking'), { type: 'thinking', text: '', stated: 'Thought for 120 tokens; agy does not show its reasoning.' });
  const done = one.at(-1);
  assert.equal(done.type, 'done');
  assert.deepEqual(done.usage, { turnCalls: 1, turnPrompt: 2000, turnCompletion: 30, turnCached: 0, prompt_tokens: 2000, completion_tokens: 30 }, 'the steps\' usage, not the result\'s conversation total');
  assert.ok(isUuid(adopted, 4), 'agy\'s id, handed back to be kept');
  const [run1] = turns();
  assert.deepEqual(run1.args, ['--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', 'aida', '--model', 'gemini-4-hydrogen-low']);
  assert.equal(samePath(run1.cwd), samePath(workdir));
  assert.equal(run1.content, 'hi', 'the message on stdin');
  assert.match(run1.agent, /^---\nname: aida\n[\s\S]*\ntools: \[\]\nmainAgent: true\nsubagent: false\n---\nYou are AIDA\.\n$/);
  assert.deepEqual(run1.plugins, { exclude: ['chemistry', 'firebase'] }, 'the person\'s plugins kept out');
  assert.equal(readState(workdir).conversationId, adopted);

  setState({ reply: 'second' });
  adopted = null;
  const two = await ask([user('hi'), said('Hello from agy'), user('and you?')], one && readState(workdir).conversationId);
  assert.equal(two.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'second\n');
  assert.equal(adopted, null, 'continued: nothing new to keep');
  const [run2] = turns();
  assert.deepEqual(run2.args.slice(-2), ['--conversation', readState(workdir).conversationId]);
  assert.equal(run2.content, 'and you?', 'only what agy has not seen');
  assert.equal(two.at(-1).usage.turnCached, 6000);

  // agy no longer has it: one new conversation, with the recap, and its id kept.
  const was = readState(workdir).conversationId;
  setState({ gone: [was], reply: 'fresh' });
  const three = await ask([user('hi'), said('Hello from agy'), user('and you?'), said('second'), user('third')], was);
  assert.equal(three.at(-1).type, 'done');
  const runs = turns();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[0].args.slice(-2), ['--conversation', was]);
  assert.ok(!runs[1].args.includes('--conversation'));
  assert.match(runs[1].content, /<conversation>\nUser: hi\n\nAssistant: Hello from agy\n\nUser: and you\?\n\nAssistant: second\n<\/conversation>\n\nthird$/);
  assert.ok(isUuid(adopted, 4) && adopted !== was);

  // A ping runs apart and changes nothing of the conversation's.
  setState({});
  adopted = null;
  await ask([user('ping')], adopted ?? readState(workdir).conversationId, { oneOff: true, system: '' });
  const [ping] = turns();
  assert.ok(!ping.args.includes('--conversation'));
  assert.equal(samePath(ping.cwd), samePath(join(workdir, '.aida-ping')));
  assert.equal(adopted, null);
  assert.equal(readState(workdir).conversationId !== null, true);
});

test('the provider: errors, signed out, no model, no folder; and Stop ends agy', async (t) => {
  const home = tempDir(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  const ask = (extra = {}) => collect(provider.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [user('hi')], sessionId: SID, trajectoryId: null, workdir, ...extra }));

  assert.equal((await ask())[0].code, 'not_connected', 'no record');
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  assert.equal((await ask({ model: undefined }))[0].code, 'no_model');
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  assert.equal((await ask({ workdir: null }))[0].code, 'no_workdir');

  setState({ error: 'RESOURCE_EXHAUSTED: You have reached your weekly limit' });
  const limited = await ask();
  assert.equal(limited.at(-1).code, 'rate_limited', 'so the conversation\'s fallback takes over');

  setState({ signedOut: true });
  assert.equal((await ask()).at(-1).code, 'not_connected');

  const pidFile = join(userHome, 'pid.txt');
  setState({ holdMs: 30_000, pidFile });
  const controller = new AbortController();
  const started = Date.now();
  const running = ask({ signal: controller.signal });
  for (let i = 0; i < 100 && !existsSync(pidFile); i += 1) await new Promise((r) => setTimeout(r, 50));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  controller.abort();
  const stopped = await running;
  assert.equal(stopped.at(-1).stopReason, 'aborted');
  assert.ok(Date.now() - started < 15_000, 'not left to finish');
  let alive = true;
  for (let i = 0; i < 40 && alive; i += 1) {
    try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the agy process is gone');
});

test('through /chat: an agy conversation answers, keeps agy\'s id as its trajectoryId, and /providers lists agy', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const providers = (await (await agent.fetch('/providers', { headers: auth })).json()).providers;
  const row = providers.find((p) => p.name === 'agy');
  assert.equal(row.type, 'agy');
  assert.equal(row.connected, true);
  assert.deepEqual(row.models.map((m) => m.id), ['gemini-4-hydrogen-low']);

  const session = agent.ctx.sessions.create({ title: 'agy' });
  agent.ctx.sessions.update(session.id, { provider: 'agy', model: 'gemini-4-hydrogen-low' });
  setState({ reply: 'Answered by agy' });
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ sessionId: session.id, provider: 'agy', model: 'gemini-4-hydrogen-low', messageId: 'm-r1', question: { id: 'm-q1', content: 'hello' }, messages: [user('hello')] }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  const text = body.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.equal(text, 'Answered by agy\n');
  const kept = agent.ctx.sessions.get(session.id).trajectoryId;
  assert.ok(isUuid(kept, 4) && kept !== trajectoryIdFor(session.id), 'agy\'s id is the trajectory now');
  const [run] = turns();
  assert.match(run.cwd, new RegExp(`conversation-${session.id}$`));
  assert.match(run.agent, /\n---\n[\s\S]+/, 'the conversation\'s system text as the agent\'s prompt');
  assert.ok(existsSync(join(run.cwd, '.aida-agy.json')));
});
