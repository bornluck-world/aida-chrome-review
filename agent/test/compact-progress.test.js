import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';
import { createCompactions } from '../src/chat/compactions.js';
import { createCompactProgress, PROGRESS_STEPS, PROGRESS_TAIL } from '../src/chat/compact-progress.js';
import { fitForModel } from '../src/routes/chat.js';

/**
 * D563: a compaction shows in the chat while it runs — the model's reasoning,
 * the summary as it is written, and its steps — sent to the conversation's
 * room as a snapshot, and kept for a panel that asks while it runs.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Timers the test turns by hand. */
function clock() {
  const waiting = new Map();
  let n = 0;
  return {
    setTimer: (fn) => { n += 1; waiting.set(n, fn); return n; },
    clearTimer: (id) => { waiting.delete(id); },
    fire() { const all = [...waiting.values()]; waiting.clear(); for (const fn of all) fn(); },
    get pending() { return waiting.size; },
  };
}

test('a new part and a step are sent at once; reasoning and text wait for the tick, whole', () => {
  const c = clock();
  const sent = [];
  const p = createCompactProgress({ provider: 'gw', model: 'm-1', send: (s) => sent.push(s), setTimer: c.setTimer, clearTimer: c.clearTimer });
  p.part(1, 3);
  assert.equal(sent.length, 1);
  assert.deepEqual({ part: sent[0].part, parts: sent[0].parts, model: sent[0].model, provider: sent[0].provider }, { part: 1, parts: 3, model: 'm-1', provider: 'gw' });
  p.thinking('Weighing ');
  p.thinking('the facts.');
  p.text('- Tea');
  p.text(' is green.');
  assert.equal(sent.length, 1, 'not a frame a token');
  assert.equal(c.pending, 1, 'one tick waiting');
  c.fire();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].thinking, 'Weighing the facts.');
  assert.equal(sent[1].text, '- Tea is green.');
  p.step('Part 1 of 3 done: 15 characters');
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].steps, ['Part 1 of 3 done: 15 characters']);
  // A new part starts clean, its steps kept.
  p.part(2, 3);
  assert.equal(sent.at(-1).text, '');
  assert.equal(sent.at(-1).thinking, '');
  assert.equal(sent.at(-1).steps.length, 1);
  // A snapshot is a copy: what was sent does not change after.
  p.step('later');
  assert.equal(sent[2].steps.length, 1);
});

test('the reasoning and the text are their last 4,000 characters; the steps their newest 40', () => {
  const c = clock();
  const p = createCompactProgress({ setTimer: c.setTimer, clearTimer: c.clearTimer });
  p.text('a'.repeat(PROGRESS_TAIL));
  p.text('END');
  p.thinking(`${'b'.repeat(PROGRESS_TAIL + 10)}LAST`);
  for (let i = 0; i < PROGRESS_STEPS + 5; i += 1) p.step(`step ${i}`);
  const s = p.snapshot();
  assert.equal(s.text.length, PROGRESS_TAIL);
  assert.ok(s.text.endsWith('aEND'));
  assert.equal(s.thinking.length, PROGRESS_TAIL);
  assert.ok(s.thinking.endsWith('LAST'));
  assert.equal(s.steps.length, PROGRESS_STEPS);
  assert.equal(s.steps[0], 'step 5');
  assert.equal(s.steps.at(-1), `step ${PROGRESS_STEPS + 4}`);
});

test('closed, nothing more is sent: the waiting tick is dropped', () => {
  const c = clock();
  const sent = [];
  const p = createCompactProgress({ send: (s) => sent.push(s), setTimer: c.setTimer, clearTimer: c.clearTimer });
  p.text('half a sum');
  p.close();
  assert.equal(c.pending, 0);
  p.step('after');
  p.part(2, 2);
  c.fire();
  assert.equal(sent.length, 0);
});

test('a token count from a model that shows no reasoning; restart clears the text, not the steps', () => {
  const p = createCompactProgress({ setTimer: () => 1, clearTimer: () => {} });
  p.thought(0);
  assert.equal(p.snapshot().thought, null, 'none is not said');
  p.thought(1_234);
  p.text('OK');
  p.step('agy is reading message 1 of 2');
  p.restart();
  const s = p.snapshot();
  assert.equal(s.thought, 1_234);
  assert.equal(s.text, '');
  assert.equal(s.steps.length, 1);
});

test('the registry keeps the newest snapshot for the conversation while it runs, and drops it with the lock', () => {
  const reg = createCompactions();
  const key = reg.start('c-1', { sessionId: 's-1' });
  assert.equal(reg.progressFor('s-1'), null);
  reg.progress(key, { part: 1, parts: 2 });
  assert.deepEqual(reg.progressFor('s-1'), { part: 1, parts: 2 });
  assert.equal(reg.progressFor('s-2'), null);
  reg.done(key);
  assert.equal(reg.progressFor('s-1'), null);
});

/* ---------- Through the agent ---------- */

function use(agent, providers) {
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve: (name) => {
      const p = byName.get(name ?? providers[0].name);
      if (!p) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return p;
    },
    list: () => providers.map((p) => ({ name: p.name, type: p.type, model: p.model, ok: true })),
  };
}

/** A model that thinks, writes half, pauses past a tick, and writes the rest. */
function thinker({ window = 200_000, pauseMs = 400, onPause = null } = {}) {
  let parts = 0;
  return {
    name: 'think',
    type: 'stub',
    model: 'think-1',
    models: [{ id: 'think-1', contextTokens: window, maxOutputTokens: 2_000 }],
    contextTokens: window,
    supportsTools: true,
    get parts() { return parts; },
    async *stream() {
      parts += 1;
      yield { type: 'thinking', text: `Weighing part ${parts}.` };
      yield { type: 'text', text: `- Part ${parts}: tea` };
      await onPause?.();
      await sleep(pauseMs);
      yield { type: 'text', text: ' is green.' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function conversation(agent, { turns = 2, chars = 40, provider = 'think' } = {}) {
  const s = agent.ctx.sessions.create({ title: 'Progress' });
  const messages = [];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i}`, at: 1_000 + i * 2 });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: 'word '.repeat(chars / 5), at: 1_001 + i * 2 });
  }
  agent.ctx.sessions.update(s.id, { provider, model: `${provider}-1`, messages });
  return agent.ctx.sessions.get(s.id);
}

test('a compaction sends its reasoning, the summary as written and its steps to the room; the sync answer has the newest while it runs', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  let synced = null;
  let s = null;
  const model = thinker({
    // Halfway through, a panel arriving asks what is going on.
    onPause: async () => { await sleep(300); synced = await (await agent.fetch(`/sessions/${s.id}/sync`, { headers: auth })).json(); },
  });
  use(agent, [model]);
  const frames = [];
  let ended = false;
  agent.ctx.live = { ...(agent.ctx.live ?? {}), announceCompactProgress: (id, progress) => frames.push({ id, late: ended, ...progress }) };
  // The moment the lock goes: nothing may be sent after it.
  const release = agent.ctx.compactions.done;
  agent.ctx.compactions.done = (key) => { ended = true; return release(key); };
  s = conversation(agent);
  const done = await (await agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth, body: '{}' })).json();
  assert.ok(done.compaction, JSON.stringify(done));

  assert.ok(frames.length >= 2, `frames: ${frames.length}`);
  assert.ok(frames.every((f) => f.id === s.id && f.model === 'think-1' && f.provider === 'think'));
  assert.equal(frames[0].part, 1, 'the part, at once');
  const mid = frames.find((f) => f.text === '- Part 1: tea');
  assert.ok(mid, 'the summary as it was written, before it was done');
  assert.equal(mid.thinking, 'Weighing part 1.');
  assert.equal(synced?.compacting, true);
  assert.equal(synced?.compactProgress?.thinking, 'Weighing part 1.', 'a panel that asks is told');
  assert.equal(synced?.compactProgress?.text, '- Part 1: tea');
  // Nothing once it is done — the text waiting for its tick is dropped — and nothing kept.
  await sleep(400);
  assert.deepEqual(frames.filter((f) => f.late), [], 'no frame after the end');
  assert.equal(agent.ctx.compactions.progressFor(s.id), null);
  const after = await (await agent.fetch(`/sessions/${s.id}/sync`, { headers: auth })).json();
  assert.equal(after.compactProgress, undefined);
});

test('a part that fails after writing some: what waits for its tick is not sent after the end', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const failing = {
    ...thinker(),
    async *stream() {
      yield { type: 'text', text: '- Half a sum' };
      yield { type: 'error', code: 'upstream_failed', message: 'down' };
      yield { type: 'done', stopReason: 'error' };
    },
  };
  use(agent, [failing]);
  let ended = false;
  const frames = [];
  agent.ctx.live = { ...(agent.ctx.live ?? {}), announceCompactProgress: (id, progress) => frames.push({ late: ended, ...progress }) };
  const release = agent.ctx.compactions.done;
  agent.ctx.compactions.done = (key) => { ended = true; return release(key); };
  const s = conversation(agent);
  const done = await (await agent.fetch(`/sessions/${s.id}/compact`, { method: 'POST', headers: auth, body: '{}' })).json();
  assert.equal(done.error, 'upstream_failed', JSON.stringify(done));
  await sleep(400);
  assert.ok(frames.length >= 1, 'the part was said');
  assert.deepEqual(frames.filter((f) => f.late), [], 'nothing after the end');
});

test('in parts: each part is said as it starts, and each finished part is a step', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = thinker({ window: 50_000, pauseMs: 0 });
  use(agent, [model]);
  const frames = [];
  agent.ctx.live = { ...(agent.ctx.live ?? {}), announceCompacting: () => {}, announceActivity: () => {}, announceCompactProgress: (id, progress) => frames.push(progress) };
  const big = conversation(agent, { turns: 30, chars: 20_000 });
  await fitForModel(agent.ctx, big, model, 'think-1');
  assert.ok(model.parts > 2, `in parts: ${model.parts}`);
  const starts = frames.filter((f) => f.text === '' && f.thinking === '').map((f) => f.part);
  assert.deepEqual(starts, Array.from({ length: model.parts }, (_, i) => i + 1), 'each part, in order');
  const last = frames.at(-1);
  assert.equal(last.steps.length, model.parts);
  assert.match(last.steps[0], /^Part 1 of \d+ done: \d+ characters$/);
  assert.match(last.steps.at(-1), new RegExp(`^Part ${model.parts} of ${model.parts} done`));
});

/* ---------- agy ---------- */

const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-progress-user-'));
const stateFile = join(userHome, 'state.json');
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

/** What a provider told its progress, in order. */
function recorder() {
  const calls = [];
  const p = {};
  for (const name of ['thinking', 'thought', 'text', 'restart', 'step', 'part']) p[name] = (v) => calls.push([name, v]);
  return { p, calls };
}

function agyProvider(t, agy = {}) {
  const home = mkdtempSync(join(tmpdir(), 'aida-progress-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE, ...agy } } } });
  return { provider, workdir: join(home, 'c') };
}

test('agy from the record: which message it is reading, its reply as written, how much it thought', async (t) => {
  const { provider, workdir } = agyProvider(t, { messageChars: 2_000 });
  writeFileSync(stateFile, JSON.stringify({ reply: '- Tea is green.', thinking: 70 }));
  const { p, calls } = recorder();
  const text = Array.from({ length: 80 }, (_, i) => `Line ${i}: notes.`).join('\n').padEnd(4_000, 'x');
  const done = await provider.summariseText({ text, instruction: 'Summarise.', workdir, progress: p });
  assert.equal(done.summary, '- Tea is green.', JSON.stringify(done));
  const steps = calls.filter(([k]) => k === 'step').map(([, v]) => v);
  assert.deepEqual(steps, ['agy is reading message 1 of 3', 'agy is reading message 2 of 3', 'agy is reading message 3 of 3']);
  assert.equal(calls.filter(([k]) => k === 'restart').length, 3, 'each reply starts clean');
  const written = calls.filter(([k]) => k === 'text').map(([, v]) => v).join('');
  assert.match(written, /OK[\s\S]*- Tea is green\./, 'the OKs, then the summary');
  assert.ok(calls.some(([k, v]) => k === 'thought' && v === 70));
  // What agy counted for its steps (D620), for the compaction's record.
  assert.ok(done.usage?.turnCalls >= 1, JSON.stringify(done.usage));
  assert.equal(typeof done.usage.turnPrompt, 'number');
});

test('agy from the record in one message says no "reading message"; condensing is a step', async (t) => {
  const { provider, workdir } = agyProvider(t, { messageChars: 2_000 });
  writeFileSync(stateFile, JSON.stringify({ reply: '- Short.' }));
  const one = recorder();
  await provider.summariseText({ text: 'short', instruction: 'Summarise.', workdir, progress: one.p });
  assert.deepEqual(one.calls.filter(([k]) => k === 'step'), []);
  writeFileSync(stateFile, JSON.stringify({ reply: '- Long.', condenseAt: 0 }));
  const two = recorder();
  const condensed = await provider.summariseText({ text: 'y'.repeat(4_000), instruction: 'Summarise.', workdir, progress: two.p });
  assert.equal(condensed.error, 'agy_condensed');
  assert.ok(two.calls.some(([k, v]) => k === 'step' && v === 'agy condensed its context while reading'));
});

test('the panel draws the card from the frame and the sync answer, and the agent sends it to the room', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /if \(event\?\.type === 'compact_progress'\) \{\n\s+noteCompactProgress\(event\.id, event\.progress\);/);
  assert.match(panelJs, /if \(res\.data\?\.compactProgress\) noteCompactProgress\(id, res\.data\.compactProgress\);/);
  assert.match(panelJs, /if \(r\?\.ok && r\.data\?\.compactProgress\) noteCompactProgress\(opened, r\.data\.compactProgress\);/);
  const ws = readFileSync(new URL('../src/ws/server.js', import.meta.url), 'utf8');
  assert.match(ws, /JSON\.stringify\(\{ type: 'compact_progress', id: sessionId, progress \}\)/);
});

/* ---------- The compaction's box, run (D563, D571) ---------- */

/** Just enough of an element for the turn. */
function node(tag) {
  const n = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    hidden: false,
    open: false,
    type: '',
    title: '',
    dataset: {},
    attrs: {},
    children: [],
    parentElement: null,
    scrollTop: 0,
    scrollHeight: 100,
    listeners: {},
    classList: {
      add(c) { if (!n.className.split(' ').includes(c)) n.className = [n.className, c].filter(Boolean).join(' '); },
      contains(c) { return n.className.split(' ').includes(c); },
    },
    setAttribute(k, v) { n.attrs[k] = v; },
    addEventListener(k, fn) { n.listeners[k] = fn; },
    append(...kids) {
      for (const k of kids) {
        if (k.parentElement) k.remove();
        k.parentElement = n;
        n.children.push(k);
      }
    },
    replaceChildren(...kids) { n.children = []; n.append(...kids); },
    remove() {
      const p = n.parentElement;
      if (p) p.children = p.children.filter((c) => c !== n);
      n.parentElement = null;
    },
    get lastElementChild() { return n.children.at(-1) ?? null; },
  };
  return n;
}

const PANEL = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelSlice = (name) => {
  const at = PANEL.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  return PANEL.slice(at, PANEL.indexOf('\n}\n', at) + 2);
};

function liftCard() {
  const log = node('main');
  const stops = [];
  const timers = [];
  const written = new Map();
  const scope = {
    session: { id: 's-a' },
    log,
    document: { createElement: node },
    compactingHere: new Map(),
    compactingElsewhere: new Set(),
    compactParts: new Map(),
    compactProgress: new Map(),
    compactSince: new Map(),
    compactCard: null,
    compactCardTimer: null,
    syncChatBar: () => {},
    scroll: () => {},
    providerShown: (name) => `<${name}>`,
    // The bubble's words, as markdown is drawn from them.
    setBubble: (el, text) => { written.set(el, text); el.textContent = text; el.md = true; return el; },
    bubbleText: (el) => written.get(el) ?? el.textContent,
    stamp: (at) => `stamp ${at}`,
    ownCompaction: () => scope.compactingHere.get(scope.session.id) ?? null,
    conversationLocked: () => scope.compactingElsewhere.has(scope.session.id),
    stopCompacting: (o) => stops.push(o ?? null),
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: () => { timers.length = 0; },
    Date: Object.assign(function D(v) { return new Date(v); }, { now: () => scope.now }),
    now: 10_000,
  };
  const names = ['noteCompacting', 'noteCompactProgress', 'forgetCompactProgress', 'compactRunParts', 'fillCompactRun', 'tookWords', 'atScrollEnd',
    'compactCardElement', 'fillCompactCard', 'renderCompactCard', 'compactedBlock', 'compactedParts', 'compactedSpent', 'spendOf', 'costLabel', 'costTitle', 'attachCompactRun'];
  const api = new Function('scope', `with (scope) { ${names.map(panelSlice).join('\n')}\nreturn { ${names.join(', ')} }; }`)(scope);
  return { api, scope, log, stops, timers };
}

test('the compaction runs in a dashed box at the foot of the chat: its head with Stop, Thinking, Steps, the summary as written', () => {
  const { api, scope, log, stops, timers } = liftCard();
  log.append(node('div'));
  // Another device starts compacting this conversation.
  api.noteCompacting('s-a', true);
  const card = scope.compactCard;
  assert.equal(log.lastElementChild, card, 'at the foot');
  assert.equal(card.className, 'compacted compact-live', 'the box a saved one has; no `turn`');
  const { title, clock, thinking, thought, steps, stepsHead, stepsList, text } = card.parts;
  assert.equal(title.textContent, 'Compacting');
  assert.equal(thinking.hidden, true, 'nothing yet');
  assert.equal(thinking.open, true, 'open while it runs, as a reply\'s reasoning');
  assert.equal(steps.hidden, true);
  assert.equal(steps.open, true);
  assert.equal(text.hidden, true);
  assert.deepEqual(card.children.map((c) => c.className), ['compact-live-head', 'compact-run', 'compacted-body compact-live-text']);
  assert.deepEqual(card.children[0].children.map((c) => c.className), ['turn-working-dot', 'compact-live-title', 'compact-live-clock', 'linky compact-live-stop']);
  assert.equal(timers.length, 1, 'its own clock');

  scope.now = 15_000;
  api.noteCompactProgress('s-a', { provider: 'agy', model: 'neon-xhigh', part: 2, parts: 5, thinking: 'Weighing.', text: '- Tea is green.', steps: ['Part 1 of 5 done: 3,210 characters', 'Folding 2 memory lines into #smf1'] });
  assert.equal(title.textContent, 'Compacting · <agy>/neon-xhigh · part 2 of 5');
  assert.equal(clock.textContent, '5s');
  assert.equal(thinking.hidden, false);
  assert.equal(thought.textContent, 'Weighing.');
  assert.equal(stepsHead.textContent, 'Steps · 2');
  assert.deepEqual(stepsList.children.map((li) => li.textContent), ['Part 1 of 5 done: 3,210 characters', 'Folding 2 memory lines into #smf1']);
  assert.equal(text.hidden, false);
  assert.equal(text.textContent, '- Tea is green.', 'the summary as it is written');

  // agy shows no reasoning: how much, said as such. One part: no "part 1 of 1".
  api.noteCompactProgress('s-a', { model: 'gemini-x', part: 1, parts: 1, thinking: '', thought: 1_200, text: '', steps: [] });
  assert.equal(title.textContent, 'Compacting · gemini-x');
  assert.equal(thought.textContent, 'Thought for 1,200 tokens; agy does not show its reasoning.');
  assert.equal(steps.hidden, true);
  assert.equal(text.hidden, true);

  // Another conversation's snapshot is kept, not drawn here.
  api.noteCompactProgress('s-b', { model: 'other', part: 1, parts: 1 });
  assert.equal(title.textContent, 'Compacting · gemini-x');

  // Stop in its head stops the one holding this conversation.
  card.parts.stop.listeners.click();
  assert.deepEqual(stops, [{ sessionId: 's-a' }]);

  // A redraw empties the log: the box goes back at the foot.
  log.replaceChildren(node('div'));
  api.renderCompactCard();
  assert.equal(log.lastElementChild, card);

  // Done: it goes, its clock stops, and what it showed is forgotten.
  api.noteCompacting('s-a', false);
  assert.equal(card.parentElement, null);
  assert.equal(timers.length, 0);
  assert.equal(scope.compactProgress.has('s-a'), false);
  assert.equal(scope.compactProgress.has('s-b'), true);
});

test('the live box: not for another conversation; this panel\'s own keeps it when the lock frame ends first', () => {
  const { api, scope, log } = liftCard();
  api.noteCompacting('s-b', true);
  assert.equal(scope.compactCard, null, 'nothing drawn for a conversation not on screen');
  scope.compactingHere.set('s-a', 'c-1');
  api.renderCompactCard();
  api.noteCompactProgress('s-a', { model: 'm', text: 'so far' });
  // The room's "finished" can arrive before this panel's answer.
  api.noteCompacting('s-a', false);
  assert.equal(log.lastElementChild, scope.compactCard, 'still running here');
  assert.equal(scope.compactProgress.get('s-a').text, 'so far');
});

test('the saved compaction is the dashed box: the summary folded, as markdown, and who wrote it, in how many parts and when under it (D571)', () => {
  const { api } = liftCard();
  const block = api.compactedBlock({ id: 'k-1', covers: ['m1', 'm2', 'm3'], summary: '- Tea is green.', provider: 'agy', model: 'neon-xhigh', parts: 5, at: 42 });
  assert.equal(block.tagName, 'DETAILS');
  assert.equal(block.className, 'compacted', 'no `assistant`: the replies\' rail does not count it');
  assert.equal(block.dataset.compaction, 'k-1', 'found by compactChat, which opens it');
  assert.equal(block.open, false, 'folded on a reread');
  assert.deepEqual(block.children.map((c) => c.className), ['', 'compacted-body', 'compacted-run', 'compacted-by']);
  assert.equal(block.children[0].textContent, 'Compacted 3 messages into a summary');
  assert.equal(block.children[1].textContent, '- Tea is green.');
  assert.equal(block.children[1].md, true, 'drawn as markdown');
  assert.equal(block.children[3].textContent, '<agy>/neon-xhigh · in 5 parts · stamp 42');
  const run = block.parts;
  assert.equal(run.box.hidden, true, 'nothing of the run is saved');

  // Just finished here: what the run showed, folded, and how long it took, inside the box.
  api.attachCompactRun(block, { thinking: 'Weighing.', steps: ['Part 1 of 5 done: 10 characters'] }, 72_000);
  assert.equal(run.box.hidden, false);
  assert.equal(run.thinking.hidden, false);
  assert.equal(run.thinking.open, false, 'folded');
  assert.equal(run.steps.hidden, false);
  assert.equal(run.steps.open, false);
  assert.equal(run.took.textContent, 'took 1m 12s');
  assert.equal(run.took.hidden, false);
  // Nothing to show: the box stays hidden.
  const bare = api.compactedBlock({ id: 'k-2', covers: ['m1'], summary: 's', at: 1 });
  api.attachCompactRun(bare, null, 400);
  assert.equal(bare.parts.box.hidden, true);
  assert.equal(bare.children.at(-1).textContent, 'stamp 1', 'nothing reported, nothing said');

  // What its calls spent (D620), as the providers reported it, and for a key what it cost.
  const spent = api.compactedBlock({
    id: 'k-3', covers: ['m1'], summary: 's', provider: 'k', model: 'gpt-x', parts: 2, at: 7,
    spend: { in: 48_000, out: 210, rounds: 2, cost: { usd: 0.31, vendor: 'openai', model: 'gpt-x', tier: 'standard', read: '2026-12-02' } },
  });
  const by = spent.children.at(-1);
  assert.equal(by.textContent, '<k>/gpt-x · in 2 parts · 48,210 tokens · $0.310 · stamp 7');
  assert.match(by.title, /^This compaction cost \$0\.310000 at OpenAI’s standard price for gpt-x/);
  const agy = api.compactedBlock({ id: 'k-4', covers: ['m1'], summary: 's', at: 8, spend: { in: 1_000, out: 50, rounds: 3 } });
  assert.equal(agy.children.at(-1).textContent, '1,050 tokens · stamp 8', 'a subscription: tokens, no cost');
});

test('the reasoning and the steps follow their end only while you are at it (D574)', () => {
  const { api } = liftCard();
  const parts = api.compactRunParts();
  const { thought, stepsList } = parts;
  // At the end: new reasoning keeps it there.
  Object.assign(thought, { scrollHeight: 200, clientHeight: 60, scrollTop: 140 });
  api.fillCompactRun(parts, { thinking: 'one' });
  assert.equal(thought.scrollTop, 200);
  // Scrolled up to read: it stays where you are.
  Object.assign(thought, { scrollHeight: 300, scrollTop: 20 });
  api.fillCompactRun(parts, { thinking: 'one two' });
  assert.equal(thought.scrollTop, 20);
  Object.assign(stepsList, { scrollHeight: 200, clientHeight: 60, scrollTop: 0 });
  api.fillCompactRun(parts, { steps: ['a', 'b'] });
  assert.equal(stepsList.scrollTop, 0, 'scrolled up in the steps: left there');
  Object.assign(stepsList, { scrollTop: 140 });
  api.fillCompactRun(parts, { steps: ['a', 'b', 'c'] });
  assert.equal(stepsList.scrollTop, 200);
});
