import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { startTestAgent } from './helpers.js';
import { rerunnable, findRun } from '../src/chat/rerun.js';
import { wireMessages } from '../src/chat/wire.js';
import { sessionWorkdir } from '../src/sessions/workdir.js';

/**
 * Rerun on a command's card (D318): the agent runs the recorded command again
 * with no model call, the click standing for the approval, and writes it into
 * the conversation as the person's own line.
 *
 * POSIX only for the runs themselves: they use the machine's own shell, and
 * `pwd` and `echo` are what is checked.
 */
const posix = process.platform !== 'win32';

const auth = (agent) => ({
  authorization: `Bearer ${agent.token}`,
  'content-type': 'application/json',
});

async function rerun(agent, sessionId, body) {
  const res = await agent.fetch(`/sessions/${sessionId}/rerun`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** A conversation with one turn that ran these commands. */
function withRuns(agent, tools) {
  const s = agent.ctx.sessions.create();
  agent.ctx.sessions.update(s.id, {
    messages: [
      { id: 'm-q', role: 'user', content: 'where am I?' },
      { id: 'm-a', role: 'assistant', content: 'there', tools },
    ],
  });
  return s.id;
}

async function settled(agent, sessionId, messageId, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const line = agent.ctx.sessions.get(sessionId).messages.find((m) => m.id === messageId);
    if (line?.tools?.[0]?.status) return line;
    if (Date.now() > deadline) throw new Error('the rerun never finished');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('Rerun runs the recorded command in the conversation folder, without asking, and writes it as your line', { skip: !posix }, async (t) => {
  // Approve mode: the model's own run would have waited for a yes.
  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());
  const id = withRuns(agent, [{ jobId: 'j-old', command: 'pwd; echo again', purpose: 'where', status: 'Exit 0', tone: 'ok' }]);

  // A command in the request is ignored: what runs is what the record says.
  const { status, body } = await rerun(agent, id, { jobId: 'j-old', command: 'echo injected' });
  assert.equal(status, 201);
  assert.notEqual(body.jobId, 'j-old');
  assert.equal(body.message.role, 'user');
  assert.equal(body.message.content, '');
  assert.deepEqual(body.message.rerun, { of: 'j-old' });
  assert.equal(body.message.tools[0].jobId, body.jobId);
  assert.match(body.message.tools[0].id, /^t-/, 'a run the card can be found by');
  assert.equal(body.message.tools[0].status, undefined, 'still running when answered');

  const line = await settled(agent, id, body.message.id);
  const run = line.tools[0];
  assert.equal(run.status, 'Exit 0');
  assert.equal(run.tone, 'ok');
  assert.equal(run.purpose, 'where');
  assert.match(run.output, /again/);
  assert.doesNotMatch(run.output, /injected/);
  // `pwd` printed the conversation's own folder.
  const folder = realpathSync(sessionWorkdir(agent.ctx.config, id));
  assert.equal(realpathSync(run.output.split('\n')[0].trim()), folder);
  assert.ok(Number.isFinite(line.at), "stamped with the agent's clock");
  assert.equal(agent.ctx.jobs.get(body.jobId).state, 'done');

  // A rerun can itself be rerun: it is a command that ran.
  const again = await rerun(agent, id, { jobId: body.jobId });
  assert.equal(again.status, 201);
  assert.deepEqual(again.body.message.rerun, { of: body.jobId });
  await settled(agent, id, again.body.message.id);
});

test('a model reads a rerun as what the user did, not as its own run', () => {
  const [, , line] = wireMessages({
    messages: [
      { id: 'm-1', role: 'user', content: 'go' },
      { id: 'm-2', role: 'assistant', content: 'done', tools: [{ jobId: 'j1', command: 'make', status: 'Exit 2' }] },
      { id: 'm-3', role: 'user', content: '', rerun: { of: 'j1' }, tools: [{ jobId: 'j2', command: 'make', status: 'Exit 0', output: 'ok' }] },
    ],
  });
  assert.equal(line.role, 'user');
  // The reply's own record leads it (D456), then the user's rerun, as theirs.
  assert.match(line.content, /^\[record\][\s\S]*\[\/record\]\n\n\[rerun\] The user ran this command again themselves/);
  assert.match(line.content, /\[ran\] make\n\[result\] Exit 0\n\[output\]\nok\n\[\/ran\]/);
  const running = wireMessages({ messages: [{ id: 'm', role: 'user', content: '', rerun: { of: 'j1' }, tools: [{ jobId: 'j2', command: 'make' }] }] });
  assert.match(running[0].content, /\[result\] Still running/);
});

test('Rerun is refused where there is nothing to run, or the conversation is busy', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());
  const id = withRuns(agent, [
    { jobId: 'j-ok', command: 'echo ok', status: 'Exit 0' },
    { jobId: 'j-denied', command: 'rm -rf x', status: 'Denied.' },
    { jobId: 'j-going', command: 'sleep 9' },
    { jobId: 'a-1', command: 'ask_agent b: hi', status: 'Agent: done', agent: { name: 'b' } },
    { jobId: 'h-1', command: 'add_agent x', status: 'Added agent' },
    { jobId: 'j-cut', command: 'echo a\n… 9,000 characters not kept …\necho b', status: 'Exit 0' },
    { jobId: 'j-shell', command: 'echo hi', status: 'Exit 0', shell: 'nosuchshell' },
  ]);

  assert.equal((await rerun(agent, id, { jobId: 'nope' })).status, 404);
  for (const jobId of ['j-denied', 'j-going', 'a-1', 'h-1', 'j-cut']) {
    const { status, body } = await rerun(agent, id, { jobId });
    assert.equal(status, 400, jobId);
    assert.equal(body.error, 'not_rerunnable', jobId);
  }
  assert.equal((await rerun(agent, id, { jobId: 'j-shell' })).body.error, 'unknown_shell');
  assert.equal((await rerun(agent, id, {})).status, 400);
  assert.equal((await rerun(agent, 'c-nope-0000', { jobId: 'j-ok' })).status, 404);

  // A turn running here: a line now would land between its question and answer.
  const list = agent.ctx.turns.list;
  agent.ctx.turns.list = () => [{ sessionId: id, state: 'running' }];
  const busy = await rerun(agent, id, { jobId: 'j-ok' });
  agent.ctx.turns.list = list;
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, 'busy');

  // Nothing above wrote a line.
  assert.equal(agent.ctx.sessions.get(id).messages.length, 2);
});

test('the click is the approval, but execution switched off still refuses', async (t) => {
  const agent = await startTestAgent(); // default shellMode: off
  t.after(() => agent.close());
  const id = withRuns(agent, [{ jobId: 'j-ok', command: 'echo ok', status: 'Exit 0' }]);
  const { status, body } = await rerun(agent, id, { jobId: 'j-ok' });
  assert.equal(status, 403);
  assert.equal(body.error, 'execution_disabled');
  assert.equal(agent.ctx.sessions.get(id).messages.length, 2);
});

test('a background command is run again in the background', { skip: !posix }, async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());
  const id = withRuns(agent, [{ jobId: 'j-bg', command: 'echo up', status: 'Running in the background · pid 1' }]);
  const { status, body } = await rerun(agent, id, { jobId: 'j-bg' });
  assert.equal(status, 201);
  assert.equal(agent.ctx.jobs.get(body.jobId).background, true);
  assert.equal(body.message.tools[0].background, true);
  await settled(agent, id, body.message.id);
});

test('a save carries a rerun line back, and refuses one that is not a rerun', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create();
  const patch = (messages) => agent.fetch(`/sessions/${s.id}`, {
    method: 'PATCH',
    headers: auth(agent),
    body: JSON.stringify({ messages }),
  });
  const ran = { jobId: 'j1', command: 'make', status: 'Exit 0', shell: 'bash', background: true };
  const ok = await patch([
    { id: 'm-1', role: 'user', content: 'go' },
    { id: 'm-2', role: 'user', content: '', rerun: { of: 'j0' }, tools: [ran] },
  ]);
  assert.equal(ok.status, 200);
  assert.deepEqual(agent.ctx.sessions.get(s.id).messages[1].rerun, { of: 'j0' });
  assert.equal(findRun(agent.ctx.sessions.get(s.id), 'j1').shell, 'bash');

  for (const bad of [
    { id: 'm-2', role: 'user', content: '', tools: [ran] },
    { id: 'm-2', role: 'user', content: '', rerun: {}, tools: [ran] },
    { id: 'm-2', role: 'assistant', content: 'x', rerun: { of: 'j0' } },
    { id: 'm-2', role: 'user', content: '', rerun: { of: 'j0' }, tools: [{ ...ran, background: 'yes' }] },
  ]) {
    assert.equal((await patch([bad])).status, 400, JSON.stringify(bad));
  }
});

/* ---------- the panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

const RUNS = [
  { jobId: 'j1', command: 'ls', status: 'Exit 0' },
  { jobId: 'j1', command: 'ls', status: 'Exit 1' },
  { jobId: 'j1', command: 'npm start', status: 'Running in the background · pid 4' },
  { jobId: 'j1', command: 'ls', status: 'Ended while the panel was away — the agent no longer has this job' },
  { jobId: 'j1', command: 'ls' },
  { jobId: 'j1', command: 'ls', status: 'Denied.' },
  { jobId: 'j1', command: 'ls', status: 'Not run — execution is disabled.' },
  { jobId: 'j1', command: 'ls', status: 'Never ran — it was still waiting for approval when the panel closed' },
  { jobId: 'a-1', command: 'ask_agent b: hi', status: 'Agent: done' },
  { jobId: 'j1', command: 'ask_agent b: hi', status: 'Agent: done', agent: { name: 'b' } },
  { jobId: 'h-1', command: 'add_agent', status: 'Added agent #a2' },
  { command: 'ls', status: 'Exit 0' },
  { jobId: 'j1', command: '  ', status: 'Exit 0' },
  { jobId: 'j1', command: 'a\n… 12,000 characters not kept …\nb', status: 'Exit 0' },
];

test('the panel offers Rerun on exactly the runs the agent will rerun', () => {
  const panelRerunnable = new Function(`${source('rerunnable')}; return rerunnable;`)();
  for (const run of RUNS) {
    assert.equal(panelRerunnable(run), rerunnable(run), JSON.stringify(run));
  }
  assert.deepEqual(RUNS.map(rerunnable), [true, true, true, true, false, false, false, false, false, false, false, false, false, false]);
});

/** A tiny DOM, enough for a row of buttons. */
function fakeDocument() {
  const make = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      children: [],
      className: '',
      textContent: '',
      attrs: {},
      listeners: {},
      append(...kids) { node.children.push(...kids); },
      setAttribute(k, v) { node.attrs[k] = v; },
      addEventListener(type, fn) { node.listeners[type] = fn; },
    };
    return node;
  };
  return { createElement: make };
}

test('a finished card carries Rerun beside Summarise, and alone where Summarise is not offered', () => {
  const clicked = [];
  const runActions = new Function('document', 'collapseControl', 'rerunRun', `
    ${source('runActions')}
    ${source('rerunnable')}
    ${source('rerunButton')}
    return runActions;
  `)(
    fakeDocument(),
    () => { const row = fakeDocument().createElement('div'); row.className = 'tool-actions tool-summarize'; row.children.push({ textContent: 'Summarise' }); return row; },
    (run) => clicked.push(run.jobId),
  );
  const labels = (row) => row?.children.map((c) => c.textContent) ?? null;

  assert.deepEqual(labels(runActions({ id: 't-1', jobId: 'j1', command: 'ls', status: 'Exit 0' }, {})), ['Summarise', 'Rerun']);
  // Written by the agent with no id: nothing to summarise, still a command.
  assert.deepEqual(labels(runActions({ jobId: 'j1', command: 'ls', status: 'Exit 0' }, {})), ['Rerun']);
  // Inside a summarised group the card is drawn with collapsible: false.
  assert.deepEqual(labels(runActions({ id: 't-1', jobId: 'j1', command: 'ls', status: 'Exit 0' }, {}, { collapsible: false })), ['Rerun']);
  assert.deepEqual(labels(runActions({ id: 't-1', jobId: 'a-1', command: 'ask_agent b: x', status: 'Agent: done', agent: {} }, {})), ['Summarise']);
  assert.equal(runActions({ jobId: 'j1', command: 'ls' }, {}), null, 'a run still going has neither');

  const row = runActions({ jobId: 'j9', command: 'ls', status: 'Exit 0' }, {});
  row.children[0].listeners.click();
  assert.deepEqual(clicked, ['j9']);
});

test('the panel keeps a rerun line, draws it as yours, and never takes it for a question', () => {
  // Kept on the way in, so a reopened conversation still sends it as a rerun.
  assert.match(panelJs, /\.\.\.\(m\.rerun\?\.of \? \{ rerun: m\.rerun \} : \{\}\),/);
  assert.match(panelJs, /const commandLine = userCommandLine\(m\);\n\s+if \(commandLine\) markRerunLine\(t, commandLine\);/);
  assert.match(panelJs, /\.\.\.\(typeof m\.scheduled === 'string' && m\.scheduled \? \{ scheduled: m\.scheduled \} : \{\}\),/, 'and a scheduled one (D321)');
  // And the run's shell and background flag survive a panel's save.
  const condenseRun = new Function('condense', 'KEPT_COMMAND_CHARS', 'KEPT_OUTPUT_CHARS', 'KEPT_AGENT_REPLY_CHARS', 'KEPT_THINKING_CHARS',
    `${source('condenseRun')}; return condenseRun;`)((t) => ({ text: t, cut: 0 }), 1, 1, 1, 1);
  const kept = condenseRun({ jobId: 'j', command: 'ls', shell: 'zsh', background: true });
  assert.equal(kept.shell, 'zsh');
  assert.equal(kept.background, true);

  const lifted = new Function(`${source('userCommandLine')}\n${source('storedQuestion')}; return { storedQuestion, userCommandLine };`)();
  const q = lifted.storedQuestion([
    { id: 'm-1', role: 'user', content: 'why?' },
    { id: 'm-2', role: 'assistant', content: 'because' },
    { id: 'm-3', role: 'user', content: '', rerun: { of: 'j' }, tools: [] },
    { id: 'm-4', role: 'user', content: '', scheduled: 'task-1', tools: [{ jobId: 'j2', command: 'ls' }] },
  ]);
  assert.equal(q.id, 'm-1', 'neither a rerun nor a scheduled command is a question');
  // A scheduled *prompt* is a question like any other.
  assert.equal(lifted.storedQuestion([{ id: 'm-5', role: 'user', content: 'daily report', scheduled: 'task-2' }]).id, 'm-5');
  assert.equal(lifted.userCommandLine({ role: 'user', content: '', scheduled: 'task-1', tools: [{ command: 'ls' }] }), 'Scheduled task ran a command');
  assert.equal(lifted.userCommandLine({ role: 'user', content: '', rerun: { of: 'j' }, tools: [{ command: 'ls' }] }), 'Ran a command again');
  assert.equal(lifted.userCommandLine({ role: 'user', content: 'hi', scheduled: 'task-2' }), null);
  assert.equal(lifted.userCommandLine({ role: 'assistant', content: '', tools: [{ command: 'ls' }] }), null);
});

test('a rerun line puts its note above the card, and a redrawn card recounts its box', () => {
  // Found live: the note sat under the card, and the box's line still read
  // "running" after the run had ended and its card said Exit 0.
  assert.match(panelJs, /if \(commandLine\) t\.wrap\.querySelector\(':scope > \.tool-group'\)\?\.before\(t\.bubble\);/);
  const redrawRun = source('redrawRun');
  assert.match(redrawRun, /if \(card\) refreshGroupSummary\(fresh\.closest\('\.tool-group'\)\);/);
});

test('a command a scheduled task ran reads as the user\'s, and a save keeps its line (D321)', async (t) => {
  const [line] = wireMessages({
    messages: [{ id: 'm-1', role: 'user', content: '', scheduled: 'task-1', tools: [{ jobId: 'j1', command: 'backup.sh', status: 'Exit 0', output: 'done' }] }],
  });
  assert.equal(line.role, 'user');
  assert.match(line.content, /^\[scheduled\] A task the user scheduled ran this command, in a window on their machine\. The result is theirs\./);
  assert.match(line.content, /\[ran\] backup\.sh\n\[result\] Exit 0\n\[output\]\ndone\n\[\/ran\]/);

  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create();
  const task = 't-abc123-xyz9';
  const save = (m) => agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [m] }) });
  const ran = { jobId: 'j1', command: 'backup.sh', status: 'Exit 0' };
  assert.equal((await save({ id: 'm-1', role: 'user', content: '', scheduled: task, tools: [ran] })).status, 200);
  assert.equal(agent.ctx.sessions.get(s.id).messages[0].scheduled, task);
  // No words is allowed only with the run it carries.
  assert.equal((await save({ id: 'm-1', role: 'user', content: '', scheduled: task })).status, 400);
});

test('a rerun or scheduled command is shown whole while it is the latest row, and folds once it is not (D329)', () => {
  const lift = (name) => { const at = panelJs.indexOf(`function ${name}(`); return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2); };
  const row = (cls) => {
    const group = { open: false };
    const cards = [{ open: false }];
    return {
      cls, dataset: {}, group, cards,
      querySelector: (sel) => (sel === ':scope > .tool-group' ? group : null),
      querySelectorAll: (sel) => (sel === '.tool-group-body > .tool' ? cards : []),
    };
  };
  const rows = [];
  const log = {
    querySelectorAll: (sel) => (sel.includes('rerun-line') ? rows.filter((r) => r.cls.includes('rerun-line'))
      : sel === ':scope > .turn.user, :scope > .turn.assistant' ? rows.filter((r) => /\b(user|assistant)\b/.test(r.cls))
        : rows),
  };
  const sync = new Function('log', `${lift('expandCommandLine')}${lift('syncCommandLines')} return syncCommandLines;`)(log);

  const question = row('turn user');
  const rerun = row('turn user rerun-line');
  rows.push(question, rerun);
  sync();
  assert.deepEqual([rerun.group.open, rerun.cards[0].open], [true, true], 'the latest row: open, finished or not');

  rerun.group.open = false;
  sync();
  assert.equal(rerun.group.open, false, 'folded by hand while still latest: left folded');

  rerun.group.open = true;
  rows.push(row('turn user'));
  sync();
  assert.equal(rerun.group.open, false, 'something said after it: folded like any box');
  rerun.group.open = true;
  sync();
  assert.equal(rerun.group.open, true, 'opened by hand afterwards: left open');

  rows.push(row('turn note'));
  const scheduled = row('turn user rerun-line');
  rows.push(scheduled);
  sync();
  assert.equal(scheduled.group.open, true, 'a scheduled command that is last opens too');
  rows.push(row('turn note'));
  sync();
  assert.equal(scheduled.group.open, true, 'a note of AIDA\'s own after it is not a row said after it');

  // Watched on the log, so every way a row arrives counts; and a finished card
  // stays open only on the latest row.
  assert.match(panelJs, /if \(log\) new MutationObserver\(syncCommandLines\)\.observe\(log, \{ childList: true \}\);/);
  const redraw = lift('redrawRun');
  assert.match(redraw, /if \(card && fresh\.closest\?\.\('\.rerun-line'\)\?\.dataset\.latest === '1'\) fresh\.open = true;/);
});
