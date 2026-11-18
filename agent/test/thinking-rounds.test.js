import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { createTurns } from '../src/chat/turns.js';
import { startScribe } from '../src/chat/scribe.js';
import { startTestAgent } from './helpers.js';

/**
 * A round's reasoning goes in the turn's box, before the command it produced:
 * the agent gives each command its round's `thought`, the record keeps it,
 * and the panel draws thought, command, thought, command — with only the
 * reply's reasoning above the reply.
 */

/* ---------- the agent ---------- */

test('each command carries the reasoning since the last one; a second in the same round carries none', () => {
  const turns = createTurns();
  const turn = turns.create({ sessionId: null, provider: 'p', model: 'm' });
  const say = (event) => turns.emit(turn, event);
  say({ type: 'thinking', text: 'look ' });
  say({ type: 'thinking', text: 'first' });
  say({ type: 'tool_started', jobId: 'j1', command: 'ls' });
  say({ type: 'tool_started', jobId: 'j2', command: 'pwd' });
  say({ type: 'tool_finished', jobId: 'j1', exitCode: 0 });
  say({ type: 'thinking', text: 'then this' });
  say({ type: 'approval_required', jobId: 'j3', command: 'rm x' });
  say({ type: 'thinking', text: 'the answer' });
  const snap = turns.snapshot(turn);
  const thought = Object.fromEntries(snap.runs.map((r) => [r.jobId, r.thought ?? null]));
  assert.deepEqual(thought, { j1: 'look first', j2: null, j3: 'then this' });
  assert.equal(snap.replyThinking, 'the answer', 'what no command has claimed');
  assert.equal(snap.thinking, 'look firstthen thisthe answer', 'the whole turn, unchanged');
  // A command that is first seen finishing (an adapter running its own) claims it too.
  say({ type: 'tool_finished', jobId: 'j4', exitCode: 0 });
  assert.equal(turns.snapshot(turn).runs.find((r) => r.jobId === 'j4').thought, 'the answer');
  assert.equal(turns.snapshot(turn).replyThinking, '');
});

test('the scribe writes each command its thought and the reply its own, and keeps the whole turn', async () => {
  const written = [];
  const ctx = {
    sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} },
  };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  say({ type: 'thinking', text: 'why ls' });
  say({ type: 'tool_started', jobId: 'j1', command: 'ls' });
  say({ type: 'tool_finished', jobId: 'j1', exitCode: 0 });
  say({ type: 'thinking', text: 'so the answer is' });
  say({ type: 'text', text: 'Done.' });
  await scribe.close();
  const record = written.at(-1);
  assert.equal(record.tools[0].thought, 'why ls');
  assert.equal(record.replyThinking, 'so the answer is');
  assert.equal(record.thinking, 'why lsso the answer is');
});

test('a turn whose commands carry no reasoning writes no replyThinking', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  say({ type: 'tool_started', jobId: 'j1', command: 'ls' });
  say({ type: 'thinking', text: 'after' });
  say({ type: 'text', text: 'ok' });
  await scribe.close();
  assert.equal(written.at(-1).replyThinking, undefined);
  assert.equal(written.at(-1).tools[0].thought, undefined);
});

test('the session file takes a command\'s thought and a reply\'s reasoning, as strings', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const id = agent.ctx.sessions.create({ title: 'x' }).id;
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const save = (message) => agent.fetch(`/sessions/${id}`, {
    method: 'PATCH', headers, body: JSON.stringify({ messages: [{ id: 'u1', role: 'user', content: 'hi' }, { id: 'a1', role: 'assistant', ...message }] }),
  });
  const ok = await save({ content: 'ok', replyThinking: 'reply', tools: [{ command: 'ls', thought: 'why' }] });
  assert.equal(ok.status, 200);
  const stored = agent.ctx.sessions.get(id).messages.at(-1);
  assert.deepEqual([stored.replyThinking, stored.tools[0].thought], ['reply', 'why']);
  assert.equal((await save({ content: 'ok', replyThinking: 5 })).status, 400);
  assert.equal((await save({ content: 'ok', tools: [{ command: 'ls', thought: ['x'] }] })).status, 400);
});

/* ---------- the panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};

/** Enough DOM for the box: classes, children, `:scope >` and descendant selectors. */
function makeDocument() {
  const matches = (n, simple) => {
    const m = /^([a-z]+)?((?:\.[\w-]+)*)$/.exec(simple);
    if (!m) throw new Error(`selector not supported here: ${simple}`);
    if (m[1] && n.tag !== m[1]) return false;
    return m[2].split('.').filter(Boolean).every((c) => n.classList.contains(c));
  };
  const all = (n) => n.children.flatMap((k) => [k, ...all(k)]);
  const query = (root, selector) => {
    const results = new Set();
    for (const one of selector.split(',').map((x) => x.trim())) {
      const parts = one.replace(/^:scope\s*/, '').split(/\s+/);
      let pool = [root];
      let child = one.startsWith(':scope');
      for (const part of parts) {
        if (part === '>') { child = true; continue; }
        pool = pool.flatMap((p) => (child ? p.children : all(p)).filter((k) => matches(k, part)));
        child = false;
      }
      for (const n of pool) results.add(n);
    }
    return [...results];
  };
  function node(tag) {
    const n = {
      tag, className: '', textContent: '', title: '', open: false, dataset: {}, children: [], parentElement: null,
      classList: {
        add(c) { if (!n.classList.contains(c)) n.className = [n.className, c].filter(Boolean).join(' '); },
        remove(c) { n.className = n.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => n.className.split(' ').includes(c),
      },
      get previousElementSibling() {
        const kids = n.parentElement?.children ?? [];
        return kids[kids.indexOf(n) - 1] ?? null;
      },
      get lastElementChild() { return n.children.at(-1) ?? null; },
      append(...kids) { for (const k of kids) n.insertBefore(k, null); },
      insertBefore(kid, before) {
        if (kid.parentElement) kid.parentElement.children = kid.parentElement.children.filter((k) => k !== kid);
        const at = before ? n.children.indexOf(before) : n.children.length;
        n.children.splice(at < 0 ? n.children.length : at, 0, kid);
        kid.parentElement = n;
      },
      before(kid) { n.parentElement.insertBefore(kid, n); },
      remove() { if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((k) => k !== n); },
      matches: (sel) => sel.split(',').some((x) => matches(n, x.trim())),
      closest(sel) { for (let p = n; p; p = p.parentElement) if (p.matches(sel)) return p; return null; },
      addEventListener() {},
      querySelector: (sel) => query(n, sel)[0] ?? null,
      querySelectorAll: (sel) => query(n, sel),
    };
    return n;
  }
  return { createElement: node };
}

function drawn(runs) {
  const document = makeDocument();
  const wrap = document.createElement('div');
  wrap.classList.add('turn');
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  wrap.append(bubble);
  const card = (run) => {
    const c = document.createElement('div');
    c.classList.add('tool');
    c.dataset.cmd = run.command;
    const status = document.createElement('span');
    status.classList.add('tool-status');
    status.dataset.kind = 'ok';
    c.append(status);
    return c;
  };
  const api = runInNewContext(`
    const RUNS_DRAWN = 50;
    ${['thinkingDetails', 'toolGroup', 'addToGroup', 'placeGroupSummarize', 'refreshGroupSummary', 'drawRuns', 'reasoningFor', 'madeImagesOf'].map(source).join('\n')}
    ({ drawRuns, reasoningFor });
  `, {
    document,
    groupCovering: () => null,
    replayToolCard: card,
    collapsedToolCard: () => null,
    setGroupSummarize: () => {},
    collapseTurnControl: () => null,
    oneLine: (s) => s,
  });
  api.drawRuns({ wrap }, runs);
  const body = wrap.querySelector(':scope > .tool-group > .tool-group-body');
  return { api, wrap, body };
}

test('a reread draws each round\'s reasoning in the box, right before the command it produced', () => {
  const { api, body, wrap } = drawn([
    { id: 'r1', command: 'ls', thought: 'why ls', status: 'Exit 0' },
    { id: 'r2', command: 'pwd', status: 'Exit 0' },
    { id: 'r3', command: 'cat x', thought: 'now read it', status: 'Exit 0' },
  ]);
  const order = body.children.map((n) => (n.classList.contains('thinking') ? `think:${n.children[1].textContent}` : `cmd:${n.dataset.cmd}`));
  assert.deepEqual(order, ['think:why ls', 'cmd:ls', 'cmd:pwd', 'think:now read it', 'cmd:cat x']);
  const [first] = body.children;
  assert.equal(first.open, true, 'open, as reasoning always is (D239)');
  assert.equal(first.children[0].textContent, 'Thinking');
  assert.equal(wrap.querySelector(':scope > .tool-group > .tool-group-sum > .tool-group-said').textContent, '3 commands · all exit 0',
    'the box still counts commands only');
  // The rails find each command's own reasoning beside it.
  const cards = body.children.filter((n) => n.classList.contains('tool'));
  assert.equal(api.reasoningFor(cards[0]), 'why ls');
  assert.equal(api.reasoningFor(cards[2]), 'now read it');
  assert.equal(api.reasoningFor(cards[1]), null, 'a second command in the round has none of its own');
});

test('a turn recorded before this has no thoughts on its runs, and its box holds commands only', () => {
  const { body } = drawn([{ id: 'r1', command: 'ls', status: 'Exit 0' }]);
  assert.deepEqual(body.children.map((n) => n.className), ['tool']);
});

test('the live turn moves the round\'s block into the box before its first command, and the reply\'s stays above', () => {
  const place = panelJs.match(/const placeCard = \(card, jobId = null\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? '';
  assert.match(place, /if \(think && !think\.placed && jobId\) \{/);
  assert.match(place, /addToGroup\(first\.wrap, think\.details, \{ open: true \}\);[\s\S]*runFor\(jobId\)\.thought = think\.body\.textContent;/);
  assert.ok(place.indexOf('think.details') < place.lastIndexOf('return addToGroup(first.wrap, card'), 'before the card');
  // Every command the turn itself runs names its job, so its reasoning can follow it.
  for (const call of ["placeCard(approvalCard(event), event.jobId)", "placeCard(agentCard({ jobId: event.jobId, command: event.command, agent: event.agent }), event.jobId)"]) {
    assert.ok(panelJs.includes(call), call);
  }
  // The reply's reasoning is kept apart once commands carry theirs, and a reread puts it above the bubble.
  assert.match(panelJs, /const replyThinking = claimed && think && !think\.placed \?/);
  assert.match(panelJs, /const above = \(m\.tools \?\? \[\]\)\.some\(\(r\) => r\.thought\) \? m\.replyThinking : m\.thinking;/);
  assert.match(panelJs, /\.\.\.\(m\.replyThinking \? \{ replyThinking: m\.replyThinking \} : \{\}\),/, 'kept when the transcript is read back');
  assert.match(source('condenseRun'), /run\.thought \? \{ thought: run\.thought \}/, 'kept whole (D389)');
});

test('the scribe keeps a long reasoning whole: on the reply, the reply\'s own, and a command\'s (D389)', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  const before = 'a'.repeat(30_000);
  const after = 'b'.repeat(25_000);
  say({ type: 'thinking', text: before });
  say({ type: 'tool_started', jobId: 'j1', command: 'ls' });
  say({ type: 'tool_finished', jobId: 'j1', exitCode: 0 });
  say({ type: 'thinking', text: after });
  say({ type: 'text', text: 'Done.' });
  await scribe.close();
  const record = written.at(-1);
  assert.equal(record.thinking, before + after);
  assert.equal(record.replyThinking, after);
  assert.equal(record.tools[0].thought, before);
});
