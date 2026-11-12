import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { wireMessages } from '../src/chat/wire.js';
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

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

/** The panel's `forWire(liveView().tail)`, over one conversation's record. */
function panelWire(session, { thinking = false } = {}) {
  const run = new Function('messages', 'compactions', 'thinking', `
    ${source('liveView')}
    ${source('withEvidence')}
    ${source('forWire')}
    return forWire(liveView().tail, { thinking });
  `);
  return run(session.messages, session.compactions ?? [], thinking);
}

const conversations = {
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

test('the reasoning is in what a compaction reads, and only there', () => {
  assert.match(JSON.stringify(wireMessages(conversations.plain, { thinking: true })), /\[reasoning\]\\nsecret reasoning/);
  assert.ok(!JSON.stringify(wireMessages(conversations.plain)).includes('secret reasoning'));
});

test('what is sent leaves out the covered lines and the reasoning, and keeps the evidence', () => {
  const wire = wireMessages(conversations['a compaction and compacted runs']);
  assert.equal(wire.length, 2, 'the two lines the summary stands for are not sent');
  assert.match(wire[1].content, /\[ran, compacted, 2 commands\] Ran a and b; both fine\./);
  assert.match(wire[1].content, /\[ran\] c\n\[result\] Exit 1\n\[output\]\nboom/);
  assert.ok(!JSON.stringify(wireMessages(conversations.plain)).includes('secret reasoning'));
});

test('a conversation with no instruction gets the same default from the agent as from its panel', () => {
  const declared = panelJs.match(/const DEFAULT_INSTRUCTIONS =\s*([\s\S]*?);\n/)[1];
  // eslint-disable-next-line no-new-func
  assert.equal(new Function(`return ${declared};`)(), DEFAULT_INSTRUCTION);
});
