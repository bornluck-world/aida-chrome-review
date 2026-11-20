import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Refresh (the live mark) reads this conversation's turn as the agent has it
 * and makes the panel agree (D309): a turn drawn as running that the agent has
 * ended is ended here; one running that is not drawn is picked up. Lifted and
 * run (D139).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const from = panelJs.slice(at - 6, at) === 'async ' ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
};

function lift({ session = { id: 'c-1' }, turns = {}, port = null, liveTurnId = null }) {
  const calls = [];
  const state = { port, liveTurnId };
  const liveTurns = new Map(Object.entries(turns));
  const reconcile = new Function('state', 'session', 'liveTurns', 'calls', `
    let port = state.port;
    let liveTurnId = state.liveTurnId;
    const endDrawnTurn = () => { calls.push('end'); port = null; liveTurnId = null; };
    const attachLiveTurn = () => { calls.push('attach'); };
    ${source('reconcileOpenTurn')}
    return reconcileOpenTurn;
  `)(state, session, liveTurns, calls);
  return { reconcile, calls };
}

test('drawn as running and running on the agent: left alone', () => {
  const { reconcile, calls } = lift({ port: {}, liveTurnId: 'n-1', turns: { 'c-1': { id: 'n-1', working: true } } });
  assert.equal(reconcile(), 'running');
  assert.deepEqual(calls, []);
});

test('drawn as running, but the agent has it ended — stopped on another device: ended here', () => {
  const ended = lift({ port: {}, liveTurnId: 'n-1', turns: { 'c-1': { id: 'n-1', working: false } } });
  assert.match(ended.reconcile(), /^ended/);
  assert.deepEqual(ended.calls, ['end']);

  const gone = lift({ port: {}, liveTurnId: 'n-1', turns: {} });
  assert.match(gone.reconcile(), /^ended/, 'swept, or lost to a restart');
  assert.deepEqual(gone.calls, ['end']);
});

test('drawn as running, and the agent is running a different one: the old one ends, the new one is picked up', () => {
  const { reconcile, calls } = lift({ port: {}, liveTurnId: 'n-1', turns: { 'c-1': { id: 'n-2', working: true } } });
  assert.equal(reconcile(), 'running elsewhere, picked up');
  assert.deepEqual(calls, ['end', 'attach']);
});

test('not drawn, and running on the agent: picked up; nothing running: idle', () => {
  const running = lift({ turns: { 'c-1': { id: 'n-1', working: true } } });
  assert.equal(running.reconcile(), 'running elsewhere, picked up');
  assert.deepEqual(running.calls, ['attach']);
  const idle = lift({ turns: { 'c-2': { id: 'n-9', working: true } } });
  assert.equal(idle.reconcile(), 'idle', 'another conversation\'s turn is not this one\'s');
  assert.deepEqual(idle.calls, []);
});

test('a turn still being sent, with no id yet, is left alone', () => {
  const { reconcile, calls } = lift({ port: {}, liveTurnId: null, turns: {} });
  assert.equal(reconcile(), 'sending');
  assert.deepEqual(calls, []);
});

test('Refresh runs it after the transcript, and reads the transcript again when it ended one', () => {
  const refresh = source('refreshLive');
  assert.match(refresh, /await syncOpenSession\(\{ now: true \}\);\n[^]*?const turnState = reconcileOpenTurn\(\);[^]*?if \(turnState\.startsWith\('ended'\)\) await syncOpenSession\(\{ now: true \}\);/);
  // The handle is the drawn turn's own, and its own ending clears it.
  assert.match(panelJs, /endDrawnTurn = \(\) => \{\n    if \(port !== myPort\) return;/);
  assert.match(panelJs, /    liveTurnId = null;\n    endDrawnTurn = null;\n/);
});

function liftScreen({ view = 'chat', section = 'conversation', session = { id: 'c-1' } } = {}) {
  const calls = [];
  const rec = (name) => async () => { calls.push(name); };
  const make = new Function('calls', 'rec', 'activeView', 'chatSection', 'session', `
    const loadProviders = rec('providers');
    const refreshSessionSettings = rec('settings');
    const resumeLiveRuns = rec('commands');
    const loadManage = rec('manage');
    const loadScheduler = rec('scheduler');
    const renderAgents = () => calls.push('agents');
    const refreshAgentLinks = rec('agentLinks');
    const refreshSentBody = rec('overview');
    const loadSkills = rec('skills');
    const renderMemory = () => calls.push('memory');
    const loadChatMedia = rec('media');
    ${source('refreshOnScreen')}
    return refreshOnScreen;
  `);
  return { run: make(calls, rec, view, section, session), calls };
}

test('Refresh also reads the models, this chat\'s settings, its left-behind commands, and the tab on screen', async () => {
  const conv = liftScreen();
  assert.deepEqual(await conv.run(), ['models', 'settings', 'commands']);
  assert.deepEqual(conv.calls, ['providers', 'settings', 'commands']);

  for (const [section, expect] of [
    ['scheduler', ['scheduler']],
    ['agents', ['agents', 'agentLinks']],
    ['overview', ['overview']],
    ['skill', ['skills']],
    ['tools', ['skills', 'media']],
    ['settings', ['media']],
    ['memory', ['memory']],
    ['instruction', []],
  ]) {
    const tab = liftScreen({ section });
    const read = await tab.run();
    assert.deepEqual(tab.calls.slice(3), expect, section);
    assert.equal(read.at(-1), section);
  }

  const manage = liftScreen({ view: 'manage', section: 'scheduler' });
  assert.deepEqual(await manage.run(), ['models', 'settings', 'commands', 'Manage']);
  assert.deepEqual(manage.calls.slice(3), ['manage'], 'Manage, not the chat tab behind it');

  const none = liftScreen({ session: null });
  assert.deepEqual(await none.run(), ['models'], 'no conversation open: nothing of one to read');
});

test('a left-behind command is followed once, however many times Refresh asks', () => {
  const connects = [];
  const make = new Function('chrome', 'PORT_JOB', 'session', 'redrawRun', `
    const watchingRuns = new Set();
    ${source('watchResumedRun')}
    return { watchResumedRun, watchingRuns };
  `);
  const port = () => {
    const p = { listeners: {}, disconnected: false, posted: [] };
    p.onMessage = { addListener: (fn) => { p.listeners.message = fn; } };
    p.onDisconnect = { addListener: (fn) => { p.listeners.disconnect = fn; } };
    p.postMessage = (m) => p.posted.push(m);
    p.disconnect = () => { p.disconnected = true; };
    connects.push(p);
    return p;
  };
  const { watchResumedRun, watchingRuns } = make({ runtime: { connect: port } }, 'aida/job', { id: 'c-1' }, () => null);
  const run = { jobId: 'j-1' };
  watchResumedRun(run, 'c-1');
  watchResumedRun(run, 'c-1');
  assert.equal(connects.length, 1, 'one watcher');
  connects[0].listeners.message({ type: 'denied' });
  assert.equal(connects[0].disconnected, true);
  assert.equal(watchingRuns.has('j-1'), false, 'let go once it ended');
  watchResumedRun({ jobId: 'j-2' }, 'c-1');
  connects[1].listeners.disconnect();
  assert.equal(watchingRuns.has('j-2'), false, 'or once the worker went');
});
