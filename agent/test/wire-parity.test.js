import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { wireMessages, madeUpRecord as agentMadeUp, disarm as agentDisarm, coversUpTo, partlyAfter } from '../src/chat/wire.js';
import { DEFAULT_INSTRUCTION } from '../src/chat/default-instruction.js';

/**
 * The agent rebuilds what a conversation's turn is sent (chat/wire.js) for a
 * subagent call, which has no panel to do it. It has to be what that
 * conversation's own panel would have sent, so the panel's functions are
 * lifted and run beside the port on the same conversations
 * ([D139](../../SUMMARIZE.md#d139)) — a copy that drifted would have a child
 * answer a history its own screen does not show.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelJsText = panelJs;

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

/** The panel's `forWire(liveView().tail)`, over one conversation's record. */
function panelWire(session, { thinking = false, ends = null, owners = null } = {}) {
  // `session` as the panel holds it: its `applied` (D469) is read from there.
  const run = new Function('messages', 'compactions', 'thinking', 'binding', 'ends', 'owners', 'session', `
    ${source('liveView')}
    ${source('withEvidence')}
    ${source('runBlocks')}
    ${source('arrivalBlocks')}
    ${source('recordOf')}
    ${source('madeUpRecord')}
    ${source('disarm')}
    ${source('withRecord')}
    ${source('disarmBlocks')}
    ${source('forWire')}
    return forWire(liveView().tail, { thinking, binding, ends, owners });
  `);
  // The model the conversation is on, as the panel's \`session\` holds it (D463).
  const binding = session.provider ? { provider: session.provider, model: session.model ?? null } : null;
  return run(session.messages, session.compactions ?? [], thinking, binding, ends, owners, session);
}

const conversations = {
  'updates before an Apply are not sent, those after are (D471)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'one', at: 10, update: '[update] old\n[/update]' },
      { id: 'm-2', role: 'assistant', content: 'a', at: 11 },
      { id: 'm-3', role: 'user', content: 'two', at: 30, update: '[update] new\n[/update]' },
    ],
    compactions: [],
    applied: { at: 20, through: null },
  },
  'a run collapsed, then Apply (D469)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'build it' },
      { id: 'm-2', role: 'assistant', content: 'built', tools: [{ id: 'r1', jobId: 'j1', command: 'npm run build', status: 'Exit 0', output: 'lots of output', compactId: 'k-r1' }] },
      { id: 'm-3', role: 'user', content: 'test it' },
      { id: 'm-4', role: 'assistant', content: 'tested', tools: [{ id: 'r2', jobId: 'j2', command: 'npm test', status: 'Exit 0', output: 'test output', compactId: 'k-r2' }] },
      { id: 'm-5', role: 'user', content: 'ok' },
    ],
    compactions: [
      { id: 'k-r1', kind: 'run', summary: 'Built fine.', runs: ['r1'] },
      { id: 'k-r2', kind: 'run', summary: 'Tested fine.', runs: ['r2'] },
    ],
    applied: { at: 1, through: 'k-r1' },
  },
  'a reply that a steer, an answer and an agent\'s note reached (D478, D487)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'go' },
      {
        id: 'm-2',
        role: 'assistant',
        content: 'done',
        arrived: [
          { id: 'q-1', kind: 'steer', text: 'use the cached one', round: 1, at: 5 },
          { id: 'q-2', kind: 'answer', text: '#a3 ("C") answered the task you queued:\n> check\n\nfine', agent: '#a3', title: 'C', sessionId: 'c-c', status: 'done', round: 2, at: 6 },
          { id: 'q-3', kind: 'note', text: 'the cache is the cause', agent: '#a2', title: 'B', sessionId: 'c-b', round: 2, at: 7 },
        ],
      },
      { id: 'm-3', role: 'user', content: 'next' },
    ],
    compactions: [],
  },
  plain: {
    messages: [
      { id: 'm-1', role: 'user', content: 'hi' },
      { id: 'm-2', role: 'assistant', content: 'hello', model: 'x', thinking: 'secret reasoning' },
    ],
    compactions: [],
  },
  'runs and an empty reply': {
    messages: [
      { id: 'm-1', role: 'user', content: 'what node?' },
      {
        id: 'm-2',
        role: 'assistant',
        content: 'v22',
        tools: [
          { jobId: 'j1', command: 'node --version', purpose: 'check', status: 'Exit 0', output: 'v22.1.0', clipped: 1234 },
          { jobId: 'j2', command: 'ls', status: 'Denied.' },
        ],
      },
      { id: 'm-3', role: 'user', content: 'again' },
      { id: 'm-4', role: 'assistant', content: '' },
      { id: 'm-5', role: 'user', content: [{ type: 'text', text: 'with a picture' }] },
    ],
    compactions: [],
  },
  'a compaction and compacted runs': {
    messages: [
      { id: 'm-1', role: 'user', content: 'old' },
      { id: 'm-2', role: 'assistant', content: 'old answer' },
      { id: 'm-3', role: 'user', content: 'new' },
      {
        id: 'm-4',
        role: 'assistant',
        content: 'done',
        tools: [
          { id: 'r1', jobId: 'j1', command: 'a', compactId: 'k-run' },
          { id: 'r2', jobId: 'j2', command: 'b', compactId: 'k-run' },
          { id: 'r3', jobId: 'j3', command: 'c', status: 'Exit 1', output: 'boom' },
        ],
      },
    ],
    compactions: [
      { id: 'k-1', kind: 'transcript', summary: 'They talked about old things.', covers: ['m-1', 'm-2'] },
      { id: 'k-run', kind: 'run', summary: 'Ran a and b; both fine.', covers: ['r1', 'r2'] },
    ],
  },
  'an agent call recorded in the transcript': {
    messages: [
      { id: 'm-1', role: 'user', content: 'ask b' },
      {
        id: 'm-2',
        role: 'assistant',
        content: 'B says 42',
        tools: [{ jobId: 'a-1', command: 'ask_agent b: what is it?', status: 'Agent: done', output: '42', agent: { name: 'b' } }],
      },
    ],
    compactions: [],
  },
  'a command the user ran again, finished and still running (D318)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'build it' },
      { id: 'm-2', role: 'assistant', content: 'built', tools: [{ jobId: 'j1', command: 'make', status: 'Exit 2', output: 'error' }] },
      { id: 'm-3', role: 'user', content: '', rerun: { of: 'j1' }, tools: [{ id: 't-1', jobId: 'j2', command: 'make', status: 'Exit 0', output: 'ok' }] },
      { id: 'm-4', role: 'user', content: '', rerun: { of: 'j2' }, tools: [{ id: 't-2', jobId: 'j3', command: 'make' }] },
      { id: 'm-5', role: 'user', content: 'fixed?' },
    ],
    compactions: [],
  },
  'a command a scheduled task ran, and a scheduled prompt (D321)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'daily report', scheduled: 'task-1' },
      { id: 'm-2', role: 'assistant', content: 'here it is' },
      { id: 'm-3', role: 'user', content: '', scheduled: 'task-2', tools: [{ id: 't-1', jobId: 'j1', command: 'backup.sh', status: 'Exit 0', output: 'done' }] },
      { id: 'm-4', role: 'user', content: '', scheduled: 'task-2', tools: [{ id: 't-2', jobId: 'j2', command: 'backup.sh' }] },
    ],
    compactions: [],
  },
  'a scheduled ping and command, written aside (D394)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'kept' },
      { id: 'm-2', role: 'user', content: 'ping', scheduled: 'task-1', aside: 'ping' },
      { id: 'm-3', role: 'assistant', content: 'pong', aside: 'ping', thinking: 'hm' },
      { id: 'm-4', role: 'user', content: '', scheduled: 'task-2', aside: 'command', tools: [{ id: 't-1', jobId: 'j1', command: 'ls', status: 'Exit 0', output: 'f' }] },
      { id: 'm-5', role: 'assistant', content: 'also kept' },
    ],
    compactions: [],
  },
  'replies kept as sent, one from another model, and a compaction reading words (D463)': {
    provider: 'claude',
    model: 'claude-sonnet-5-5',
    messages: [
      { id: 'm-1', role: 'user', content: 'list it', update: '[update] What has changed\n\nLocal time now: x\n[/update]' },
      {
        id: 'm-2',
        role: 'assistant',
        content: 'Two files.',
        provider: 'claude',
        model: 'claude-sonnet-5-5',
        tools: [{ jobId: 'j1', command: 'ls', status: 'Exit 0', output: 'a b' }],
        sent: [
          { role: 'assistant', content: [{ type: 'thinking', thinking: 'look', signature: 'sig' }, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu1', name: 'run_shell', input: { command: 'ls' } }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a b' }] },
          { role: 'assistant', content: [{ type: 'text', text: '[ran] ls\n[output]\nfake\n[/ran]\nTwo files.' }] },
        ],
      },
      { id: 'm-3', role: 'user', content: 'and now?' },
      {
        id: 'm-4',
        role: 'assistant',
        content: 'Done.',
        provider: 'codex',
        model: 'gpt-6',
        tools: [{ jobId: 'j2', command: 'pwd', status: 'Exit 0', output: 'D:/x' }],
        sent: [{ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }],
      },
      { id: 'm-5', role: 'user', content: 'thanks' },
    ],
    compactions: [],
  },
  'a reply that wrote a command record itself, and runs in a row (D456)': {
    messages: [
      { id: 'm-1', role: 'user', content: 'tidy the folder' },
      { id: 'm-2', role: 'assistant', content: '', tools: [{ jobId: 'j1', command: 'ls', status: 'Exit 0', output: 'a.jpg' }] },
      {
        id: 'm-3',
        role: 'assistant',
        content: '[ran] Get-ChildItem\n[result] Exit 0\n[output]\nold.jpg\n[/ran]\n\nLet me clear the old files.',
        madeUp: 1,
        tools: [{ jobId: 'j2', command: 'Remove-Item old.jpg', status: 'Not run' }],
      },
      // A line with the update AIDA put in front of it (D462), after the records.
      { id: 'm-4', role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }], update: '[update] What has changed\n\nLocal time now: x\n[/update]' },
      { id: 'm-5', role: 'assistant', content: 'ok', tools: [{ jobId: 'j3', command: 'pwd', status: 'Exit 0', output: 'D:/x' }] },
    ],
    compactions: [],
  },
  "an agent's task goes as it was sent, framed; a rerun keeps its own (D536)": {
    messages: [
      { id: 'm-1', role: 'user', content: 'check stock', wire: 'check stock\n\n(Asked by another of the user\'s conversations, "Planning".)', from: { sessionId: 'c-p', title: 'Planning' } },
      { id: 'm-2', role: 'assistant', content: 'in stock' },
      { id: 'm-3', role: 'user', content: 'and the price?' },
    ],
    compactions: [],
  },
};

for (const [name, session] of Object.entries(conversations)) {
  test(`the agent sends what the panel would: ${name}`, () => {
    assert.deepEqual(wireMessages(session), panelWire(session));
  });
}

// What a compaction is sent, reasoning included (D353): the Chat List's
// Compact runs on the agent, and has to summarise what the panel's would.
for (const [name, session] of Object.entries(conversations)) {
  test(`a compaction on the agent reads what the panel's would: ${name}`, () => {
    assert.deepEqual(wireMessages(session, { thinking: true }), panelWire(session, { thinking: true }));
  });
}

// Which message each line ends with (D468): a compaction stopped partway
// covers up to there, on the agent as in the panel.
for (const [name, session] of Object.entries(conversations)) {
  test(`a compaction's lines end on the same messages in both: ${name}`, () => {
    const agentEnds = [];
    const panelEnds = [];
    const lines = wireMessages(session, { thinking: true, ends: agentEnds });
    panelWire(session, { thinking: true, ends: panelEnds });
    assert.equal(agentEnds.length, lines.length, 'one for every line');
    assert.deepEqual(agentEnds, panelEnds);
  });
}

// Whose words each line carries (D472): the same in both, one for every line,
// and never none where a line ends on a message.
for (const [name, session] of Object.entries(conversations)) {
  test(`a compaction's lines carry the same messages' words in both: ${name}`, () => {
    const [agentEnds, agentOwners, panelOwners] = [[], [], []];
    const lines = wireMessages(session, { thinking: true, ends: agentEnds, owners: agentOwners });
    panelWire(session, { thinking: true, owners: panelOwners });
    assert.equal(agentOwners.length, lines.length, 'one for every line');
    assert.deepEqual(agentOwners, panelOwners);
    agentEnds.forEach((id, i) => { if (id) assert.equal(agentOwners[i], id); });
  });
}

test("a reply whose record rides on the next line still owns its own line, and the rounds of one kept as sent are all its (D472)", () => {
  const owners = [];
  wireMessages(conversations['runs and an empty reply'], { thinking: true, owners });
  assert.deepEqual(owners, ['m-1', 'm-2', 'm-3', 'm-5']);
  const session = {
    provider: 'p',
    model: 'x',
    messages: [
      { id: 'm-1', role: 'user', content: 'go' },
      { id: 'm-2', role: 'assistant', content: 'done', provider: 'p', model: 'x', sent: [
        { role: 'assistant', content: 'round 1' }, { role: 'user', content: 'result' }, { role: 'assistant', content: 'done' },
      ] },
      { id: 'm-3', role: 'user', content: 'next' },
    ],
  };
  // Not to a compaction (D463), so to a turn: each round is m-2's.
  const turnOwners = [];
  const turnEnds = [];
  wireMessages(session, { ends: turnEnds, owners: turnOwners });
  assert.deepEqual(turnEnds, ['m-1', null, null, 'm-2', 'm-3']);
  assert.deepEqual(turnOwners, ['m-1', 'm-2', 'm-2', 'm-2', 'm-3']);
});

test('a compaction stopped partway names the live lines its summary holds part of (D472); the agent alone works it out (D489)', () => {
  assert.equal(panelJsText.includes('function partlyAfter('), false, 'the panel no longer writes the record');
  assert.equal(panelJsText.includes('function coversUpTo('), false);
  const session = conversations['runs and an empty reply'];
  const tail = session.messages;
  const ends = [];
  const owners = [];
  wireMessages(session, { thinking: true, ends, owners });
  // Stopped after line 1, m-2's words: m-2 ends on m-3's line, so it is not
  // covered, but its words are in the summary.
  const covers = coversUpTo(tail, ends, 2);
  assert.deepEqual(covers, ['m-1']);
  assert.deepEqual(partlyAfter(tail, owners, 1, covers), ['m-2']);
  // Half of m-3's line done: m-1 and m-2 covered, m-3 in part.
  assert.deepEqual(partlyAfter(tail, owners, 2, coversUpTo(tail, ends, 2)), ['m-2', 'm-3']);
  assert.deepEqual(partlyAfter(tail, owners, 1, ['m-1', 'm-2']), [], 'nothing past what it covers');
  assert.deepEqual(partlyAfter(tail, owners, -1, []), []);
  assert.deepEqual(partlyAfter(tail, null, 1, []), []);
  // Only live lines: one no longer in the tail is not named.
  assert.deepEqual(partlyAfter(tail, ['m-1', 'm-gone', 'm-2'], 2, []), ['m-1', 'm-2']);
});

test('a record rides with the line after its reply, so that line is where the reply ends (D468)', () => {
  const ends = [];
  wireMessages(conversations['runs and an empty reply'], { thinking: true, ends });
  // m-2 ran things: its words are line 2, its record leads m-3's line.
  assert.deepEqual(ends, ['m-1', null, 'm-3', 'm-5']);
});

test('the reasoning is in what a compaction reads, and only there', () => {
  assert.match(JSON.stringify(wireMessages(conversations.plain, { thinking: true })), /\[reasoning\]\\nsecret reasoning/);
  assert.ok(!JSON.stringify(wireMessages(conversations.plain)).includes('secret reasoning'));
});

test('what is sent leaves out the covered lines and the reasoning, and keeps the evidence', () => {
  const wire = wireMessages(conversations['a compaction and compacted runs']);
  assert.deepEqual(wire.map((m) => m.role), ['user', 'assistant', 'user'], 'the two lines the summary stands for are not sent');
  assert.equal(wire[1].content, 'done', 'the reply is its words alone (D456)');
  // The record is AIDA's, on the user side, and says so.
  assert.match(wire[2].content, /^\[record\] What AIDA ran for the assistant's reply above/);
  assert.match(wire[2].content, /\[ran, compacted, 2 commands\] Ran a and b; both fine\./);
  assert.match(wire[2].content, /\[ran\] c\n\[result\] Exit 1\n\[output\]\nboom/);
  assert.match(wire[2].content, /\[\/record\]$/);
  assert.ok(!JSON.stringify(wireMessages(conversations.plain)).includes('secret reasoning'));
});

test('a conversation with no instruction gets the same default from the agent as from its panel', () => {
  const declared = panelJs.match(/const DEFAULT_INSTRUCTIONS =\s*([\s\S]*?);\n/)[1];
  // eslint-disable-next-line no-new-func
  assert.equal(new Function(`return ${declared};`)(), DEFAULT_INSTRUCTION);
});

/*
 * D456: a model whose earlier replies all began with `[ran] … [output] …
 * [/ran]` wrote one more, for a command it never ran, and deleted files on
 * the strength of it. The record moved out of the reply.
 */
test('no reply carries a command record; each record leads the user line after it (D456)', () => {
  const wire = wireMessages(conversations['a reply that wrote a command record itself, and runs in a row (D456)']);
  assert.deepEqual(wire.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  for (const m of wire.filter((x) => x.role === 'assistant')) {
    assert.equal(agentMadeUp(m.content), false, `a reply reads as words only: ${m.content}`);
  }
  // The silent reply is not sent; its record is, together with the next one's,
  // in front of the picture.
  const [record, picture] = wire[2].content;
  assert.equal(record.type, 'text');
  assert.ok(record.text.indexOf('[ran] ls') < record.text.indexOf('[ran] Remove-Item old.jpg'));
  assert.equal(picture.type, 'image');
  assert.match(record.text, /\[\/record\]\n\n\[update\] What has changed[\s\S]*\[\/update\]$/, 'the update after the records (D462)');
  // The made-up block is gone from the wire; the words around it stay.
  assert.match(wire[1].content, /AIDA removed a command record the assistant wrote itself/);
  assert.ok(!wire[1].content.includes('old.jpg'), 'the invented output is not sent back');
  assert.match(wire[1].content, /Let me clear the old files\.$/);
  // One left at the end is a user line of its own.
  assert.match(wire[4].content, /^\[record\][\s\S]*\[ran\] pwd/);
});

test("a headless question carries the last reply's record in front of it (D456)", () => {
  const session = conversations['runs and an empty reply'];
  const asked = wireMessages({ ...session, messages: session.messages.slice(0, 2) }, { ask: 'next?' });
  assert.equal(asked.length, 3, 'no separate line for the record');
  assert.match(asked[2].content, /^\[record\][\s\S]*\[\/record\]\n\nnext\?$/);
});

test('what counts as writing a record, and what is only talking about one (D456)', () => {
  for (const text of ['[ran] ls', '  [output]\nx', 'ok\n[/ran]', '[ran, compacted] x', '[record] x', '[result] Exit 0']) {
    assert.equal(agentMadeUp(text), true, text);
  }
  for (const text of ['AIDA writes `[ran]` blocks', 'the [output] marker', '', null]) {
    assert.equal(agentMadeUp(text), false, String(text));
  }
  // An unclosed block is removed to the end; a stray marker is defused.
  assert.equal(agentDisarm('before\n[ran] x\n[output]\ny'), 'before\n(AIDA removed a command record the assistant wrote itself here. Nothing was run for it.)');
  assert.equal(agentDisarm('[output]\ny'), '(output)\ny');
  assert.equal(agentDisarm('plain words'), 'plain words');
});

test('a reply kept as sent goes back as its rounds, to its own model only, never to a compaction (D463)', () => {
  const session = conversations['replies kept as sent, one from another model, and a compaction reading words (D463)'];
  const wire = wireMessages(session);
  assert.deepEqual(wire.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
  // The rounds as sent: thinking and its signature, the call, its result.
  assert.deepEqual(wire[1].content[0], { type: 'thinking', thinking: 'look', signature: 'sig' });
  assert.equal(wire[1].content[2].type, 'tool_use');
  assert.equal(wire[2].content[0].type, 'tool_result');
  // A record the reply wrote itself is still taken out (D456).
  assert.equal(agentMadeUp(wire[3].content[0].text), false);
  // No record of what it ran: the results are there already.
  assert.equal(wire[4].content, 'and now?');
  // Another model's reply goes as words, its record in front of the next line.
  assert.equal(wire[5].content, 'Done.');
  assert.match(wire[6].content, /^\[record\][\s\S]*\[ran\] pwd[\s\S]*\n\nthanks$/);
  // A compaction reads the words.
  const summarised = wireMessages(session, { thinking: true });
  assert.equal(summarised.filter((m) => m.role === 'assistant').every((m) => typeof m.content === 'string'), true);
});

test('an Apply drops the updates said before it from the wire (D471)', () => {
  const sent = JSON.stringify(wireMessages(conversations['updates before an Apply are not sent, those after are (D471)']));
  assert.doesNotMatch(sent, /old/);
  assert.match(sent, /new/);
});

test("an agent's task is sent as its stored wire by both, and the line without one as its words (D536)", () => {
  const session = conversations["an agent's task goes as it was sent, framed; a rerun keeps its own (D536)"];
  const sent = wireMessages(session);
  assert.equal(sent[0].content, 'check stock\n\n(Asked by another of the user\'s conversations, "Planning".)');
  assert.equal(sent[2].content, 'and the price?');
  assert.deepEqual(panelWire(session), sent);
  // A rerun line is the person's: its runs, not a wire it never had.
  const rerun = { id: 'm-9', role: 'user', content: 'ls', rerun: true, tools: [], wire: 'not this' };
  assert.notEqual(wireMessages({ messages: [rerun], compactions: [] })[0]?.content, 'not this');
});
