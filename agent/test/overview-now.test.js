import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Overview's Now and Agents (D303): this conversation's turn as the agent
 * has it, its subagent calls, and the agents it can ask. Lifted and run
 * (D139) against a small stand-in for the DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const from = panelJs.slice(at - 6, at) === 'async ' ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
};

function node(tag) {
  const n = { tag, className: '', textContent: '', title: '', children: [], dataset: {} };
  n.replaceChildren = (...kids) => { n.children = kids; };
  n.append = (...kids) => { n.children.push(...kids); };
  return n;
}

function lift({ session = null, sessionList = [], turns = [], ok = true, open = true } = {}) {
  const ids = { overviewNow: node('div'), overviewAgents: node('div') };
  const asked = [];
  const timers = [];
  const scope = {
    document: { createElement: node },
    el: (id) => ids[id],
    displayChoiceLabel: (key) => key.replace('::', ' · '),
    overviewOpen: () => open,
    send: async (type) => { asked.push(type); return ok ? { ok: true, data: { turns } } : { ok: false }; },
    MSG: { TURNS: 'turns' },
    session,
    sessionList,
    OVERVIEW_TICK_MS: 2000,
    overviewTimer: null,
    setTimeout: (fn, ms) => { timers.push(ms); return 1; },
    clearTimeout: () => {},
    compactDue: new WeakMap(),
    IDLE_COUNTDOWN_TITLE: 'idle title',
    idleCountdownTimer: null,
  };
  const names = ['elapsedLabel', 'agentCallPhase', 'countdownClock', 'compactDueOf', 'idleCountdownText', 'idleCountdownSpan', 'tickIdleCountdowns', 'overviewTurnLines', 'overviewAgentLines', 'paintNowLines', 'refreshOverviewNow'];
  const code = `${names.map(source).join('\n')}\nreturn { ${names.join(', ')} };`;
  // eslint-disable-next-line no-new-func
  const fns = new Function(...Object.keys(scope), code)(...Object.values(scope));
  const text = (id) => ids[id].children.map((c) => [c.textContent, c.className]);
  return { ...fns, ids, asked, timers, text };
}

test('the Overview has Now and Agents above what is sent', () => {
  const now = panelHtml.indexOf('id="overviewNow"');
  const agents = panelHtml.indexOf('id="overviewAgents"');
  const sent = panelHtml.indexOf('id="sentText"');
  assert.ok(now > 0 && now < agents && agents < sent);
  assert.match(panelJs, /async function refreshSentBody\(\) \{\n  const pre = el\('sentText'\);\n  if \(!pre\) return;\n[^]*?refreshOverviewNow\(\);/);
});

test('idle when no turn is running', () => {
  const { overviewTurnLines } = lift();
  assert.deepEqual(overviewTurnLines(null), [['Idle — no turn running.', 'idle']]);
  assert.deepEqual(overviewTurnLines({ state: 'done' }), [['Idle — no turn running.', 'idle']]);
});

test('a running turn: model, time, round, the command running and the one waiting for Allow', () => {
  const { overviewTurnLines } = lift();
  const lines = overviewTurnLines({
    state: 'running', provider: 'codex', model: 'gpt-5.5', startedAt: 0, now: 83_000, rounds: 3,
    runs: [
      { jobId: 'j1', state: 'done', command: 'ls' },
      { jobId: 'j2', state: 'running', command: 'npm test' },
      { jobId: 'j3', state: 'awaiting_approval', command: 'rm -rf build' },
      { jobId: 'a-1', state: 'running', command: 'ask_agent #a1: x', agent: { name: '#a1' } },
    ],
  });
  assert.deepEqual(lines, [
    ['Running · codex · gpt-5.5 · 1m 23s · round 3', ''],
    ['Running: npm test', 'sub'],
    ['Waiting for Allow: rm -rf build', 'wait'],
  ], 'a subagent call is listed with the agents, not as a command');
});

test('a parked turn says it is waiting for someone', () => {
  const { overviewTurnLines } = lift();
  const [head] = overviewTurnLines({ state: 'paused', startedAt: 0, now: 5_000 });
  assert.deepEqual(head, ['Parked — waiting for someone to answer · 5s', 'wait']);
});

test('each subagent call out: which agent and what it is doing', () => {
  const { overviewTurnLines } = lift();
  const lines = overviewTurnLines({
    state: 'running', startedAt: 0, now: 0,
    agents: [
      { callId: 'c1', agent: { name: '#a1', title: 'Scout' }, phase: 'writing', chars: 1234 },
      { callId: 'c2', agent: { name: '#a2', title: 'Coder' }, phase: 'tool' },
      { callId: 'c3', agent: { name: '#a3', title: 'Ops' }, phase: 'approval', request: { command: 'deploy' } },
      { callId: 'c4', agent: { name: '#a4' }, phase: 'started' },
    ],
  });
  assert.deepEqual(lines.slice(1), [
    ['Agent #a1 Scout — writing (1,234 chars)', 'sub'],
    ['Agent #a2 Coder — running a command', 'sub'],
    ['Agent #a3 Ops — waiting for Allow: deploy', 'wait'],
    ['Agent #a4 — started', 'sub'],
  ]);
});

test('the attached agents, numbered as the Agents tab numbers them, with their model', () => {
  const { overviewAgentLines } = lift();
  const list = [{ id: 'c-b', title: 'Scout', provider: 'claude', model: 'opus' }, { id: 'c-c', title: '' }, { id: 'c-d', title: 'New' }];
  assert.deepEqual(overviewAgentLines([
    { id: 'c-b', provider: null, model: null },
    { id: 'c-c', provider: 'codex', model: 'gpt-5.5' },
    { id: 'c-gone', provider: null, model: null },
    { id: 'c-d', provider: null, model: null },
  ], list), [
    // On its own model, that model is named (D367).
    ['#a1 Scout · its own model: claude · opus', ''],
    ['#a2 Untitled · codex · gpt-5.5', ''],
    ['#a3 a conversation that is gone · its own model', 'idle'],
    ['#a4 New · no model chosen yet', ''],
  ]);
  assert.deepEqual(overviewAgentLines(null, list), [['None attached — add one on the Agents tab.', 'idle']]);
});

test('an agent switched off is listed with "off", greyed', () => {
  const { overviewAgentLines } = lift();
  assert.deepEqual(overviewAgentLines([{ id: 'c-b', provider: null, model: null, off: true }], [{ id: 'c-b', title: 'Scout', provider: 'local', model: 'lfm' }]), [
    ['#a1 Scout · its own model: local · lfm · off', 'idle'],
  ]);
});

test('refresh reads this conversation\'s live turn, newest first, and ticks only while one runs', async () => {
  const turns = [
    { sessionId: 'c-other', state: 'running', startedAt: 9 },
    { sessionId: 'c-me', state: 'done', startedAt: 8 },
    { sessionId: 'c-me', state: 'running', startedAt: 5, now: 5, model: 'm', provider: 'p' },
  ];
  const live = lift({ session: { id: 'c-me', agents: [{ id: 'c-b' }] }, sessionList: [{ id: 'c-b', title: 'Scout', provider: 'p', model: 'm' }], turns });
  await live.refreshOverviewNow();
  assert.deepEqual(live.asked, ['turns']);
  assert.equal(live.text('overviewNow')[0][0], 'Running · p · m · 0s');
  assert.deepEqual(live.text('overviewAgents'), [['#a1 Scout · its own model: p · m', 'now-line']]);
  assert.deepEqual(live.timers, [2000], 'read again while it runs');

  const idle = lift({ session: { id: 'c-me' }, turns: [{ sessionId: 'c-me', state: 'done' }] });
  await idle.refreshOverviewNow();
  assert.deepEqual(idle.text('overviewNow'), [['Idle — no turn running.', 'now-line is-idle']]);
  assert.deepEqual(idle.timers, [], 'nothing running: no ticking');

  const shut = lift({ session: { id: 'c-me' }, turns, open: false });
  await shut.refreshOverviewNow();
  assert.deepEqual(shut.asked, [], 'not asked while Overview is not showing');

  const down = lift({ session: { id: 'c-me' }, ok: false });
  await down.refreshOverviewNow();
  assert.match(down.text('overviewNow')[0][0], /Could not ask the agent/);
});

test('a call waiting for its agent to finish compacting says so, live and in Now (D443)', () => {
  const { agentCallPhase } = lift();
  assert.equal(agentCallPhase({ phase: 'settling' }), 'waiting for it to finish compacting');
  assert.equal(agentCallPhase({ phase: 'idle_compacting' }), 'waiting for it to finish its idle compaction');
  const live = panelJs.slice(panelJs.indexOf("case 'agent_progress': {"), panelJs.indexOf("case 'fallback':"));
  assert.match(live, /event\.phase === 'settling'\) \{[\s\S]{0,200}?setAgentLine\(asked, `Waiting for “[\s\S]{0,80}?to finish compacting`\);\s*working\.set\(`Waiting for \$\{name\} to finish compacting`\)/);
  assert.doesNotMatch(live, /phase === 'compacting'/, 'the parent no longer waits for the summary, so nothing says it does');
});

test('a call waiting for its agent to finish a task for this conversation says so, live and in Now (D444)', () => {
  const { agentCallPhase } = lift();
  assert.equal(agentCallPhase({ phase: 'queued' }), 'waiting for it to finish its task for this conversation');
  const live = panelJs.slice(panelJs.indexOf("case 'agent_progress': {"), panelJs.indexOf("case 'fallback':"));
  assert.match(live, /event\.phase === 'queued'\) \{[\s\S]{0,200}?setAgentLine\(asked, `Waiting for “[\s\S]{0,80}?to finish its task for this conversation`\);\s*working\.set\(`Waiting for \$\{name\}`\)/);
});

test('Now: this conversation\'s idle countdown as someone\'s agent, or its idle summary; a turn running is said instead (D476)', async () => {
  const { overviewTurnLines, paintNowLines, ids } = lift();
  const self = { id: 'c-a', compactInMs: 552_000 };
  const [line] = overviewTurnLines(null, self);
  assert.deepEqual(line.slice(0, 2), ['Idle — no turn running.', 'idle']);
  assert.ok(Math.abs(line[2].due - (Date.now() + 552_000)) < 2_000);
  paintNowLines(ids.overviewNow, [line]);
  const [row] = ids.overviewNow.children;
  assert.equal(row.textContent, 'Idle — no turn running.');
  assert.equal(row.children[0].className, 'idle-countdown');
  assert.match(row.children[0].textContent, /^ · idle compact in 9:1[12]$/);
  assert.equal(row.children[0].title, 'idle title');
  assert.deepEqual(overviewTurnLines(null, { id: 'c-a', idleCompacting: true, compactInMs: 10 }), [['Compacting (idle)', 'sub']]);
  assert.deepEqual(overviewTurnLines(null, { id: 'c-a' }), [['Idle — no turn running.', 'idle']]);
  const running = overviewTurnLines({ state: 'running', startedAt: Date.now(), now: Date.now() }, self);
  assert.equal(running[0][0].startsWith('Running'), true, 'a turn running is what Now says');
  assert.equal(running[0][2], undefined);

  // Read from the list the panel holds.
  const read = lift({ session: { id: 'c-a', agents: [] }, sessionList: [{ id: 'c-a', compactInMs: 60_000 }] });
  await read.refreshOverviewNow();
  assert.equal(read.ids.overviewNow.children[0].children[0].className, 'idle-countdown');
  assert.match(panelJs, /if \(chatSection === 'overview'\) refreshOverviewNow\(\);/, 'redrawn when the list is read again');
});

test('D561: Now holds at most five lines and scrolls the rest', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const rule = /#overviewNow \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /max-height: calc\(5lh \+ 8px\);/, 'five lines and the four gaps between them');
  assert.match(rule, /overflow-y: auto;/);
  assert.match(rule, /overscroll-behavior: contain;/, 'the wheel stays in it at its ends');
});
