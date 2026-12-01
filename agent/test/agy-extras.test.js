import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { RETRY_MESSAGE, planTurn } from '../src/agy/message.js';
import { forgetRun, noteRun, reapLeftovers } from '../src/agy/run.js';
import { readState } from '../src/agy/workspace.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';

/**
 * D518: what D512–D517 left out — the agy version and a sign-out note on the
 * card, ending `agy` runs a dead agent left behind, Try again asking `agy` to
 * answer again, and attached files reaching `agy` as they reach any model.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-extras-user-'));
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
const turns = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.turn);
mkdirSync(join(userHome, '.gemini'), { recursive: true });
writeFileSync(join(userHome, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'someone@example.com' }));

function tempDir(t, prefix = 'aida-agy-extras-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function collect(stream) {
  const events = [];
  for await (const e of stream) events.push(e);
  return events;
}

test('the agy card says which agy, and after Sign out that agy itself is still signed in', async (t) => {
  const bin = tempDir(t, 'aida-agy-bin-');
  const fake = join(bin, 'agy.mjs');
  copyFileSync(FAKE, fake);
  writeFileSync(join(bin, 'agy.version.json'), JSON.stringify({ schemaVersion: 1, version: '1.5.21' }));
  const home = tempDir(t);
  setState({});
  const agent = await startTestAgent({ home, agy: { path: fake } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const card = async () => (await (await agent.fetch('/subs', { headers: auth })).json()).subs.find((s) => s.id === 'agy');

  assert.equal((await card()).version, 'agy 1.5.21');
  assert.ok(!('note' in (await card())), 'never signed out here: nothing to say');
  await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  assert.equal((await card()).connected, true);
  await agent.fetch('/subs/agy/logout', { method: 'POST', headers: auth });
  const out = await card();
  assert.equal(out.connected, false);
  assert.equal(out.note, 'agy itself is still signed in on this PC; Connect brings it back');
  await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  assert.ok(!('note' in (await card())), 'connected again: the note goes');

  // The card's state line shows both, for any subscription that sends them.
  const start = panelJs.indexOf('function drawSubState(');
  const end = panelJs.indexOf('\n}\n', start) + 2;
  const drawSubState = new Function(`${panelJs.slice(start, end)}\nreturn drawSubState;`)();
  const state = { dataset: {} };
  const dot = { dataset: {} };
  drawSubState({ built: true, connected: true, email: 'someone@example.com', version: 'agy 1.5.21' }, state, dot);
  assert.equal(state.textContent, 'Connected · someone@example.com · agy 1.5.21');
  drawSubState({ built: true, connected: false, version: 'agy 1.5.21', note: 'agy itself is still signed in on this PC; Connect brings it back' }, state, dot);
  assert.equal(state.textContent, 'Not connected · agy 1.5.21 · agy itself is still signed in on this PC; Connect brings it back');
});

test('at start, an agy a dead agent left running is ended, and only an agy', (t) => {
  const home = tempDir(t);
  noteRun(home, 101);
  noteRun(home, 202);
  noteRun(home, 303);
  noteRun(home, 404);
  forgetRun(home, 404);
  const names = { 101: 'agy.exe', 202: 'notepad.exe', 303: null };
  const killed = [];
  const ended = reapLeftovers({ home, platform: 'win32', name: (pid) => names[pid] ?? null, kill: (cmd, args) => { killed.push([cmd, ...args]); } });
  assert.deepEqual(ended, [101], 'a reused id is left alone, a gone one too, a forgotten one never looked at');
  assert.deepEqual(killed, [['taskkill', '/pid', '101', '/T', '/F']]);
  assert.equal(readFileSync(join(home, 'agy-runs.json'), 'utf8').trim(), '[]', 'the list is cleared');
  assert.deepEqual(reapLeftovers({ home, platform: 'win32', name: () => 'agy.exe', kill: () => {} }), []);
});

test('a run is noted while agy runs and forgotten when it ends', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const p = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  const pidFile = join(userHome, 'pid.txt');
  rmSync(pidFile, { force: true });
  setState({ holdMs: 600, pidFile });
  const running = collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'x' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir: join(tempDir(t, 'aida-agy-work-'), 'c') }));
  for (let i = 0; i < 100 && !existsSync(pidFile); i += 1) await new Promise((r) => setTimeout(r, 20));
  const noted = JSON.parse(readFileSync(join(home, 'agy-runs.json'), 'utf8'));
  assert.equal(noted.length, 1);
  assert.ok(Number.isInteger(noted[0].pid));
  await running;
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'agy-runs.json'), 'utf8')), []);
});

test('Try again after agy had the question asks it to answer again; after a refusal it sends the question', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const p = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  let traj = null;
  const ask = (messages) => collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages, sessionId: 'c-mta0aq10-mzdj', trajectoryId: traj, workdir, adoptTrajectory: (v) => { traj = v; } }));
  setState({});
  await ask([{ role: 'user', content: 'hi' }]);
  const asked = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'ok: hi' }, { role: 'user', content: 'and the weather?' }];

  setState({ error: 'internal error while answering' });
  const failed = await ask(asked);
  assert.equal(failed.at(-1).code, 'agy_failed');
  setState({ reply: 'Sunny.' });
  const again = await ask(asked);
  assert.equal(again.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Sunny.\n');
  const [retry] = turns();
  assert.deepEqual(retry.args.slice(-2), ['--conversation', traj], 'the same agy conversation');
  assert.equal(retry.content, RETRY_MESSAGE, 'not the question twice');

  // Refused before agy took it: nothing recorded as sent, so the question goes.
  const before = readState(workdir);
  const next = [...asked, { role: 'assistant', content: 'Sunny.' }, { role: 'user', content: 'and tomorrow?' }];
  setState({ signedOut: true });
  await ask(next);
  assert.deepEqual(readState(workdir), before, 'a refused run records nothing');
  setState({ reply: 'Rain.' });
  await ask(next);
  assert.equal(turns()[0].content, 'and tomorrow?');

  assert.equal(planTurn({ sessionId: 'c-x', trajectoryId: null, messages: [{ role: 'user', content: 'a' }] }).why, 'none_yet');
});

test('an attached file reaches agy as the line every model gets, unchanged', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const p = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  setState({});
  const line = 'File on this machine: C:\\Users\\x\\.aida\\uploads\\1796-ab12.pdf (report.pdf) · 12 KB · .pdf';
  await collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: `Summarise this.\n${line}` }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir: join(tempDir(t, 'aida-agy-work-'), 'c') }));
  assert.equal(turns()[0].content, `Summarise this.\n${line}`);
});
