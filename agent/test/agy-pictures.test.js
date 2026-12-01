import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { picturesToFiles } from '../src/agy/pictures.js';
import { planTurn } from '../src/agy/message.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { pictureLimits } from '../src/chat/picture-limits.js';
import { readyOffered } from '../src/chat/ready.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';

/**
 * D516: pictures in and out of an `agy` turn, the context a new `agy`
 * conversation was opened with, and the task form's Q16 warning.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-pics-user-'));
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
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGP8z8Dwn4GBgQEAFxsCAUnVIk0AAAAASUVORK5CYII=';

function tempDir(t, prefix = 'aida-agy-pics-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function provider(t) {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  return { home, p: createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } }) };
}

async function collect(stream) {
  const events = [];
  for await (const e of stream) events.push(e);
  return events;
}

test("a message's picture becomes a file in the conversation folder, named for ready_images, the same every turn", (t) => {
  const dir = join(tempDir(t), 'pictures-in');
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image', mediaType: 'image/png', data: PNG }] },
    { role: 'assistant', content: 'a dot' },
    { role: 'user', content: [{ type: 'image', url: 'https://example.com/x.png' }, { type: 'image' }] },
  ];
  const once = picturesToFiles(messages, dir);
  const twice = picturesToFiles(messages, dir);
  assert.deepEqual(once, twice, 'the same words every turn, so agy\'s conversation stays comparable');
  assert.equal(once[0].content[0].text, 'what is this?');
  const said = once[0].content[1].text;
  const path = /attached: (.+\.png)\. Look at it with ready_images\.\]$/.exec(said)?.[1];
  assert.ok(path && path.startsWith(dir), said);
  assert.equal(readFileSync(path).toString('base64'), PNG);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal(once[1], messages[1], 'a message with no picture is left as it is');
  assert.deepEqual(once[2].content.map((p) => p.text), ['[A picture is attached: https://example.com/x.png]', '[a picture]']);
});

test('agy sees pictures: ready_images is offered with the Antigravity limits', () => {
  const p = createAgyProvider({ name: 'agy', config: {} });
  assert.equal(p.takesImages, true);
  assert.deepEqual(readyOffered(p), { offered: true });
  assert.equal(pictureLimits(p), pictureLimits({ type: 'antigravity' }));
});

test('the agent\'s tools are part of what agy keeps: drawing switched on or off starts a new agy conversation', () => {
  const sid = 'c-mta0aq10-mzdj';
  const start = planTurn({ sessionId: sid, trajectoryId: null, system: 'S', messages: [{ role: 'user', content: 'a' }] });
  const saved = start.state('3612c3da-ac5b-4462-bdbb-eb7dffbf97a5');
  const next = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
  assert.equal(planTurn({ sessionId: sid, trajectoryId: saved.conversationId, system: 'S', messages: next, saved }).why, 'continue');
  const drawing = planTurn({ sessionId: sid, trajectoryId: saved.conversationId, system: 'S', agentTools: ['generate_image'], messages: next, saved });
  assert.equal(drawing.why, 'head_reset');
  assert.equal(drawing.recap, true, 'it opens with the conversation so far');
});

test('with the Image setting on Default, agy draws with its own generate_image, and the picture is saved and shown in the chat', async (t) => {
  const { home, p } = provider(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  setState({ draw: 'blue_square' });
  const events = await collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'draw a blue square' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir, drawsItself: true }));
  const [run] = turns();
  assert.match(run.agent, /\ntools: \[generate_image\]\n/, 'its one tool of its own');
  const finished = events.find((e) => e.type === 'tool_finished');
  assert.equal(finished.note, 'Drawn by agy');
  assert.equal(finished.image.folder, 'downloads');
  assert.equal(finished.image.mediaType, 'image/png');
  assert.equal(finished.image.width, 2);
  assert.equal(finished.image.height, 3);
  assert.ok(existsSync(finished.image.path), 'saved as AIDA\'s own download');
  assert.ok(finished.image.path.startsWith(home), 'in AIDA\'s home');
  const startedIdx = events.findIndex((e) => e.type === 'tool_started');
  assert.ok(startedIdx >= 0 && startedIdx < events.findIndex((e) => e.type === 'done'));

  // Not on Default: no tool of agy's own, nothing picked up.
  setState({ draw: 'red_dot' });
  const plain = await collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'draw' }], sessionId: 'c-mta0aq10-mzdk', trajectoryId: null, workdir: join(workdir, '..', 'd') }));
  assert.match(turns()[0].agent, /\ntools: \[\]\n/);
  assert.ok(!plain.some((e) => e.type === 'tool_finished'));
});

test('a new agy conversation opened with a recap shows what agy was given, folded on the turn', async (t) => {
  const { p } = provider(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  setState({});
  const fresh = await collect(p.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'hi' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir }));
  assert.ok(!fresh.some((e) => e.type === 'tool_finished'), 'nothing to show for a first message');
  const later = await collect(p.stream({
    model: 'gemini-4-hydrogen-low', system: 'S', sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir,
    messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'from OpenRouter' }, { role: 'user', content: 'back on agy' }],
  }));
  const chip = later.find((e) => e.type === 'tool_finished');
  assert.equal(chip.note, 'Context sent to agy');
  assert.match(chip.output, /Assistant: from OpenRouter[\s\S]*back on agy$/);
  assert.equal(turns().at(-1).content, chip.output, 'exactly what agy was sent');
});

test("through /chat: a picture attached to a message reaches agy as a file it can look at with ready_images", async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const session = agent.ctx.sessions.create({ title: 'agy pictures' });
  agent.ctx.sessions.update(session.id, { provider: 'agy', model: 'gemini-4-hydrogen-low' });
  setState({ reply: 'a small picture' });
  const content = [{ type: 'text', text: 'What is in this picture?' }, { type: 'image', mediaType: 'image/png', data: PNG }];
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session.id, provider: 'agy', model: 'gemini-4-hydrogen-low', messageId: 'm-r1', question: { id: 'm-q1', content }, messages: [{ role: 'user', content }] }),
  });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  assert.ok(events.find((e) => e.type === 'start').tools.includes('ready_images'));
  const [run] = turns();
  const path = /attached: (.+\.png)\. Look at it with ready_images\.\]/.exec(run.content)?.[1];
  assert.ok(path, run.content);
  assert.match(path, new RegExp(`conversation-${session.id}[\\\\/]pictures-in[\\\\/]`));
  assert.equal(readFileSync(path).toString('base64'), PNG);
});

test('the task form warns when a task\'s model and the chat\'s are one agy and one not (Q16)', () => {
  const start = panelJs.indexOf('function taskAgyWarning(');
  const end = panelJs.indexOf('\n}\n', start) + 2;
  const taskAgyWarning = new Function(`${panelJs.slice(start, end)}\nreturn taskAgyWarning;`)();
  const providers = [{ name: 'agy', type: 'agy' }, { name: 'openrouter', type: 'openai-compat' }, { name: 'claude', type: 'claude' }];
  const words = 'This model differs from the chat’s; each run starts agy over with the whole conversation.';
  assert.equal(taskAgyWarning('agy::gemini-4-neon-high', 'openrouter', providers), words);
  assert.equal(taskAgyWarning('openrouter::x', 'agy', providers), words);
  assert.equal(taskAgyWarning('agy::gemini-4-neon-high', 'agy', providers), '', 'both agy');
  assert.equal(taskAgyWarning('claude::opus', 'openrouter', providers), '', 'neither');
  assert.equal(taskAgyWarning('', 'openrouter', providers), '', 'the conversation\'s own model');
  assert.match(panelJs, /agyNote\.className = 'task-agy-note models-note';/);
  assert.match(panelJs, /model\.addEventListener\('change', noteAgy\);/);
});
