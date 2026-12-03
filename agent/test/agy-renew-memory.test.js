import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';
import { trajectoryIdFor } from '../src/sessions/keys.js';

/**
 * D522: Renew and memory with `agy`, as checked live on 2026-12-02, held
 * against the fake. Renew starts a new `agy` conversation opened with the
 * recap; a memory line added between turns reaches `agy` on the next message
 * of the same conversation; a new chat starts with none of another's.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-renew-user-'));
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
writeFileSync(stateFile, JSON.stringify({ log: logFile }));
writeFileSync(logFile, '');
mkdirSync(join(userHome, '.gemini'), { recursive: true });
const turns = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.turn);

test('Renew starts a new agy conversation with the recap; memory rides on the next message; a new chat inherits none', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-agy-renew-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const chat = (title) => {
    const session = agent.ctx.sessions.create({ title });
    agent.ctx.sessions.update(session.id, { provider: 'agy', model: 'gemini-4-hydrogen-low' });
    let n = 0;
    const wire = () => (agent.ctx.sessions.get(session.id).messages ?? []).filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content }));
    const say = async (text) => {
      n += 1;
      const res = await agent.fetch('/chat', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ sessionId: session.id, provider: 'agy', model: 'gemini-4-hydrogen-low', system: 'You are AIDA.', messageId: `${title}-r${n}`, question: { id: `${title}-q${n}`, content: text }, messages: [...wire(), { role: 'user', content: text }] }),
      });
      const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
      return { events, run: turns().at(-1), trajectory: agent.ctx.sessions.get(session.id).trajectoryId };
    };
    return { session, say };
  };
  const conversationOf = (run) => { const i = run.args.indexOf('--conversation'); return i >= 0 ? run.args[i + 1] : null; };
  const recapSent = (events) => events.some((e) => e.type === 'tool_finished' && e.note === 'Context sent to agy');

  const a = chat('a');
  const first = await a.say('Remember the code word PELICAN.');
  assert.equal(conversationOf(first.run), null, 'the first turn starts a conversation');
  const second = await a.say('What is the code word?');
  assert.equal(conversationOf(second.run), first.trajectory, 'the next one continues it');
  assert.equal(second.run.content, 'What is the code word?', 'with only what is new');

  // Renew: the next turn starts a new agy conversation, opened with the recap.
  const renew = await agent.fetch(`/sessions/${a.session.id}/renew`, { method: 'POST', headers: auth, body: JSON.stringify({ provider: 'agy' }) });
  assert.equal(renew.status, 200);
  const renewed = await renew.json();
  assert.equal(renewed.renewed, 'trajectoryId');
  // Not a random id (D560): the conversation's own, "no agy conversation yet".
  assert.equal(renewed.value, trajectoryIdFor(a.session.id));
  assert.equal(agent.ctx.sessions.get(a.session.id).trajectoryId, trajectoryIdFor(a.session.id));
  assert.equal(renewed.already, undefined);
  const again = await (await agent.fetch(`/sessions/${a.session.id}/renew`, { method: 'POST', headers: auth, body: JSON.stringify({ provider: 'agy' }) })).json();
  assert.equal(again.already, true, 'nothing to leave the second time');
  const third = await a.say('After the renew: what is the code word?');
  assert.equal(conversationOf(third.run), null, 'not the old conversation');
  assert.notEqual(third.trajectory, first.trajectory);
  assert.ok(recapSent(third.events), 'opened with the conversation so far');
  assert.match(third.run.content, /PELICAN/);

  // A memory line added between turns: the same conversation, and the line
  // on the message, since the agent's prompt is read once per conversation.
  const mem = await agent.fetch(`/sessions/${a.session.id}/memory`, { method: 'POST', headers: auth, body: JSON.stringify({ text: "The user's favourite colour is TEAL." }) });
  assert.equal(mem.status, 201);
  const fourth = await a.say('What is my favourite colour?');
  assert.equal(conversationOf(fourth.run), third.trajectory, 'still the same agy conversation');
  assert.match(fourth.run.content, /favourite colour is TEAL/, 'the new line reaches agy');
  assert.ok(!recapSent(fourth.events));

  // New: another chat starts its own conversation with none of a's lines.
  const b = chat('b');
  const other = await b.say('Do you know a code word or my favourite colour?');
  assert.equal(conversationOf(other.run), null);
  assert.doesNotMatch(`${other.run.content}\n${other.run.agent}`, /PELICAN|TEAL/);
});
