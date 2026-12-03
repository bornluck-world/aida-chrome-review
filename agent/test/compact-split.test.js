import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { saveSub } from '../src/subs/store.js';
import { createCodexProvider } from '../src/providers/codex.js';
import {
  SUMMARY_PARTS_MAX, entriesTokens, fitParts, inputBudget, partLimit, summaryTokens, reachedLine, splitInTwo, tooLongForModel, transcriptEntries, wholeLines,
} from '../src/chat/compact-split.js';

/**
 * A compaction too big for one request, done in parts (D434): divided in two
 * at the turn nearest the middle, the first part compacted, then its summary
 * with the second; a part still too big divided again; a part the model
 * refuses as too long divided and asked again. One that fails or is stopped
 * partway keeps the parts done, for the messages they finished (D468).
 */

/** About `n` tokens of text: one token a word, as the estimate counts them. */
const words = (n) => Array.from({ length: n }, () => 'word').join(' ');

/* ---------- the pieces ---------- */

test('D434: the budget is the window less the reply and the instruction, with a margin', () => {
  assert.equal(inputBudget({ window: 1_048_576, maxTokens: 52_428 }), Math.floor((1_048_576 - 52_428 - 2_048) * 0.95));
  assert.equal(inputBudget({ window: 2_000, maxTokens: 1_024 }), 1_000, 'never below a floor');
  // A part leaves room for the summary it is written from: the earlier one, or a reply's worth.
  const input = inputBudget({ window: 20_000, maxTokens: 2_000 });
  assert.equal(partLimit({ window: 20_000, maxTokens: 2_000 }), input - 2_000);
  assert.equal(partLimit({ window: 20_000, maxTokens: 2_000, earlierTokens: 5_000 }), input - 5_000);
});

test('D434: divided at the turn nearest the middle, a turn kept whole; one message cut at a line', () => {
  const entries = transcriptEntries([
    { role: 'user', content: words(100, 'a') },
    { role: 'assistant', content: words(300, 'b') },
    { role: 'user', content: words(100, 'c') },
    { role: 'assistant', content: words(100, 'd') },
    { role: 'user', content: words(200, 'e') },
  ]);
  const [first, second] = splitInTwo(entries);
  assert.deepEqual([first.length, second.length], [2, 3], 'at the second question, nearest the middle by size');
  assert.equal(second[0].speaker, 'User');

  // The middle by size falls at a reply; the cut goes to the question after it.
  const offTurn = transcriptEntries([
    { role: 'user', content: words(50) },
    { role: 'assistant', content: words(350) },
    { role: 'assistant', content: words(100) },
    { role: 'user', content: words(100) },
    { role: 'assistant', content: words(200) },
  ]);
  assert.deepEqual(splitInTwo(offTurn).map((h) => h.length), [3, 2], 'a turn is not cut, even nearer the middle');

  // No question inside: at any message.
  const replies = transcriptEntries([{ role: 'assistant', content: words(50, 'x') }, { role: 'assistant', content: words(50, 'y') }]);
  assert.deepEqual(splitInTwo(replies).map((h) => h.length), [1, 1]);

  // One message: at the line break nearest its middle, each half saying so.
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i} ${words(20, 'w')}`).join('\n');
  const [[head], [tail]] = splitInTwo(transcriptEntries([{ role: 'user', content: lines }]));
  assert.match(head.text, /^line 0 [\s\S]*line 4 [^\n]*\n\[This message continues in the next part\.\]$/);
  assert.match(tail.text, /^line 5 /);
  assert.equal(tail.speaker, 'User (continued)');
  assert.equal(tail.turn, false, 'the second half is not a new question');
  // Cut again: still "continued", once.
  assert.equal(splitInTwo([tail])[1][0].speaker, 'User (continued)');
  assert.equal(splitInTwo(transcriptEntries([{ role: 'user', content: 'x' }])), null, 'nothing left to cut');

  // Filled in order, nothing lost (D558); a part ends where a turn starts.
  const parts = fitParts(entries, 350);
  assert.ok(parts.every((p) => entriesTokens(p) <= 350));
  assert.deepEqual(parts.flat().map((e) => e.text), entries.map((e) => e.text));
  assert.deepEqual(parts.map((p) => p.length), [1, 1, 2, 1], 'the 300-token reply alone; the two short turns together');
  assert.ok(parts.slice(1).every((p) => p[0].turn || p[0].speaker === 'Assistant'), 'each part opens on a question where one fits');
  // A short question before a huge reply goes with its first half.
  const lopsided = transcriptEntries([{ role: 'user', content: 'read it' }, { role: 'assistant', content: Array.from({ length: 40 }, () => words(20)).join('\n') }]);
  const [opening] = fitParts(lopsided, 500);
  assert.equal(opening[0].text, 'read it');
  assert.match(opening.at(-1).text, /\[This message continues in the next part\.\]$/);
});

test("D434: each vendor's too-long refusal is recognised, and nothing else is", () => {
  const no = (detail, error = 'backend_error') => tooLongForModel({ error, detail });
  assert.equal(no('Anthropic: HTTP 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 1050123 tokens > 1000000 maximum"}}'), true);
  assert.equal(no('Codex: Your input exceeds the context window of this model. (context_length_exceeded)', 'context_length_exceeded'), true);
  assert.equal(no("This model's maximum context length is 272000 tokens."), true);
  assert.equal(no('Antigravity: The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).'), true);
  assert.equal(no('Anthropic: HTTP 413 request too large'), true);
  assert.equal(no('Anthropic: HTTP 429 rate limited'), false);
  assert.equal(no('gpt-6-luna returned nothing.', 'empty_summary'), false);
  assert.equal(tooLongForModel({ summary: 'fine' }), false);
});

/* ---------- through Compact ---------- */

/**
 * A summariser with a small window, recording what it is sent. `refuse(text)`
 * says when it answers as a model whose window is past.
 */
function summariser({ window = 20_000, maxOutputTokens = 2_500, refuse = () => false, fail = () => null, hold = () => false } = {}) {
  const seen = [];
  const provider = {
    name: 'sum',
    type: 'stub',
    model: 'sum-1',
    supportsTools: false,
    models: [{ id: 'sum-1', contextTokens: window, maxOutputTokens }],
    async *stream({ messages, system, signal }) {
      const text = messages[0].content;
      seen.push({ text, system });
      const n = seen.length;
      if (hold(n)) await new Promise((r) => signal?.addEventListener('abort', r, { once: true }));
      if (signal?.aborted) return;
      if (refuse(text)) {
        yield { type: 'error', code: 'backend_error', message: `sum-1: HTTP 400 prompt is too long: ${text.length} > ${window} maximum` };
        return;
      }
      const failed = fail(n);
      if (failed) {
        yield { type: 'error', code: 'backend_error', message: failed };
        return;
      }
      yield { type: 'text', text: `summary ${n}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  return { provider, seen };
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const compact = (agent, id, body = {}) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

/** `turns` questions and answers, each answer about `size` tokens. */
function conversation(agent, turns, size) {
  const s = agent.ctx.sessions.create({ title: 'Long' });
  const messages = [];
  for (let k = 0; k < turns; k += 1) {
    messages.push({ id: `q-${k}`, role: 'user', content: `question ${k}` });
    messages.push({ id: `a-${k}`, role: 'assistant', content: `answer ${k}: ${words(size, `t${k}x`)}` });
  }
  agent.ctx.sessions.update(s.id, { provider: 'sum', model: 'sum-1', messages });
  return s;
}

test('D434: a conversation that fits is one request, as before', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  const s = conversation(agent, 4, 1_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0].text, /Summary of earlier conversation/);
  assert.equal('parts' in agent.ctx.sessions.get(s.id).compactions[0], false);
});

test('D434: too big for one request, it is done in parts, in order, each from the summary before it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  // Eight turns of about 6,000 tokens: about 48,000; a part holds about 13,000 (D558), two turns.
  const s = conversation(agent, 8, 6_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(seen.length, 4, 'two turns a part');
  // The first part on its own; each after it opens with the summary before it.
  assert.doesNotMatch(seen[0].text, /Summary of earlier conversation/);
  assert.doesNotMatch(seen[0].system, /opens with a summary/);
  for (let n = 1; n < 4; n += 1) {
    assert.match(seen[n].text, new RegExp(`^<transcript>\\nSummary of earlier conversation:\\nsummary ${n}\\n\\nConversation since:\\n\\nUser: question `));
    assert.match(seen[n].system, /Carry its facts forward/);
  }
  // Every turn once, in order, and each part opens on a question.
  const asked = seen.flatMap((c) => [...c.text.matchAll(/User: question (\d+)/g)].map((m) => Number(m[1])));
  assert.deepEqual(asked, [0, 1, 2, 3, 4, 5, 6, 7]);
  // The last summary stands for it all.
  const record = agent.ctx.sessions.get(s.id);
  assert.equal(record.shortMemory, 'summary 4');
  assert.equal(record.compactions[0].parts, 4);
  assert.equal(record.compactions[0].covers.length, 16);
});

test('D434: a part the model refuses as too long is divided and asked again', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // Fits by the estimate; the model counts it otherwise.
  const { provider, seen } = summariser({ refuse: (text) => text.length > 30_000 });
  withProvider(agent, provider);
  const s = conversation(agent, 4, 2_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(seen[0].text.length > 30_000, 'asked whole first');
  assert.ok(seen.length >= 3, `refused, then the halves: ${seen.length}`);
  assert.equal(agent.ctx.sessions.get(s.id).compactions[0].parts, seen.length - 1);
});

test('D434: one message bigger than a part is cut in two, each half saying so', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  const s = agent.ctx.sessions.create({ title: 'One big output' });
  const big = Array.from({ length: 300 }, (_, i) => `row ${i} ${words(60, 'r')}`).join('\n');
  agent.ctx.sessions.update(s.id, {
    provider: 'sum',
    model: 'sum-1',
    messages: [{ id: 'q', role: 'user', content: 'read it' }, { id: 'a', role: 'assistant', content: big }],
  });
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(seen.length >= 2);
  assert.match(seen[0].text, /\[This message continues in the next part\.\]\n<\/transcript>$/);
  assert.match(seen[1].text, /Conversation since:\n\nAssistant \(continued\): row \d+ /);
});

/** The ids of the messages a part sent: its questions and their answers. */
const askedIn = (text) => [...text.matchAll(/User: question (\d+)/g)].flatMap((m) => [`q-${m[1]}`, `a-${m[1]}`]);

test('D468: a part that fails, or a stop partway, keeps the parts done, and the next compaction carries on', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ fail: (n) => (n === 2 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, provider);
  const s = conversation(agent, 8, 6_000);
  const res = await compact(agent, s.id);
  // Answered with the record it kept (D489), and why the rest was not done, saying what was kept.
  assert.equal(res.status, 200);
  assert.equal(res.body.incomplete.error, 'backend_error');
  assert.equal(res.body.compaction.id, agent.ctx.sessions.get(s.id).compactions[0].id);
  assert.deepEqual([res.body.compaction.parts, res.body.compaction.of, res.body.replaced], [1, 4, 4]);
  assert.match(res.body.incomplete.detail, /^Part 2 of 4: sum-1: sum-1: HTTP 500 overloaded The first 4 messages \(1 of 4 parts\) were compacted and kept; compacting again carries on from there\.$/);
  assert.equal(seen.length, 2, 'no further part asked');
  // The first part's summary, for the first part's messages only.
  const first = askedIn(seen[0].text);
  const record = agent.ctx.sessions.get(s.id);
  assert.equal(record.compactions.length, 1);
  assert.deepEqual(record.compactions[0].covers, first);
  assert.equal(record.compactions[0].summary, 'summary 1');
  assert.equal(record.shortMemory, 'summary 1');

  // Again, with a model that answers: from the summary kept, over the rest only.
  const again = summariser();
  withProvider(agent, again.provider);
  const res2 = await compact(agent, s.id);
  assert.equal(res2.status, 200, JSON.stringify(res2.body));
  assert.match(again.seen[0].text, /^<transcript>\nSummary of earlier conversation:\nsummary 1\n\nConversation since:\n\nUser: question 2\n/);
  const asked = again.seen.flatMap((c) => askedIn(c.text));
  assert.equal(asked.length, 12, 'the parts done are not asked again');
  const record2 = agent.ctx.sessions.get(s.id);
  assert.equal(record2.compactions.length, 2);
  assert.equal(record2.compactions[1].previous, record2.compactions[0].id);
  assert.deepEqual([...record2.compactions[0].covers, ...record2.compactions[1].covers], record2.messages.map((m) => m.id));

  // Stopped while the second part is written: the first is kept.
  const held = summariser({ hold: (n) => n === 2 });
  withProvider(agent, held.provider);
  const s2 = conversation(agent, 8, 6_000);
  const running = compact(agent, s2.id, { id: 'c-split' });
  for (let i = 0; i < 200 && held.seen.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
  // Saved before the second part is asked (D489): an agent stopped here keeps it.
  const midway = agent.ctx.sessions.get(s2.id);
  assert.deepEqual(midway.compactions.map((g) => [g.covers, g.parts, g.of]), [[askedIn(held.seen[0].text), 1, 4]]);
  assert.equal(midway.shortMemory, 'summary 1');
  await agent.fetch('/chat/compact/stop', { method: 'POST', headers: auth(agent), body: JSON.stringify({ sessionId: s2.id }) });
  const stopped = await running;
  assert.equal(stopped.body.incomplete.error, 'compact_stopped');
  assert.equal(held.seen.length, 2);
  const record3 = agent.ctx.sessions.get(s2.id);
  assert.deepEqual(record3.compactions.map((g) => g.covers), [askedIn(held.seen[0].text)]);
  assert.equal(record3.shortMemory, 'summary 1');
});

test('D468: a failure on the first part keeps nothing, and half of one message is not kept as all of it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ fail: (n) => (n === 1 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, provider);
  const s = conversation(agent, 8, 6_000);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 502);
  assert.equal(res.body.detail, 'Part 1 of 4: sum-1: sum-1: HTTP 500 overloaded');
  assert.equal(seen.length, 1);
  assert.equal(agent.ctx.sessions.get(s.id).compactions?.length ?? 0, 0);

  // One message cut across parts, the second piece failing: the question
  // before it was finished, the message itself was not.
  const cut = summariser({ fail: (n) => (n === 2 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, cut.provider);
  const big = agent.ctx.sessions.create({ title: 'One big output' });
  const rows = Array.from({ length: 300 }, (_, i) => `row ${i} ${words(60, 'r')}`).join('\n');
  agent.ctx.sessions.update(big.id, {
    provider: 'sum',
    model: 'sum-1',
    messages: [{ id: 'q', role: 'user', content: 'read it' }, { id: 'a', role: 'assistant', content: rows }],
  });
  await compact(agent, big.id);
  assert.match(cut.seen[0].text, /\[This message continues in the next part\.\]/);
  const groups = agent.ctx.sessions.get(big.id).compactions ?? [];
  assert.ok(groups.every((g) => !g.covers.includes('a')), 'the cut message is not covered');
  // And the record says the summary holds part of it, and how far it got (D472).
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].covers, ['q']);
  assert.deepEqual(groups[0].partly, ['a']);
  assert.equal(groups[0].parts, 1);
  assert.equal(groups[0].of, cut.seen.length);
});

test('D472: stopped on a whole line, the record holds nothing in part; finished, it says no "of"', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider } = summariser({ fail: (n) => (n === 2 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, provider);
  const s = conversation(agent, 8, 6_000);
  await compact(agent, s.id);
  const [group] = agent.ctx.sessions.get(s.id).compactions;
  assert.deepEqual([group.parts, group.of, 'partly' in group], [1, 4, false]);
  const again = summariser();
  withProvider(agent, again.provider);
  await compact(agent, s.id);
  const later = agent.ctx.sessions.get(s.id).compactions[1];
  assert.equal('of' in later, false);
  assert.equal('partly' in later, false);
});

test('D468: /chat/compact answers the parts done to a caller that keeps them, and refuses any other as before', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ fail: (n) => (n === 2 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, provider);
  const messages = [];
  for (let k = 0; k < 8; k += 1) {
    messages.push({ role: 'user', content: `question ${k}` });
    messages.push({ role: 'assistant', content: `answer ${k}: ${words(6_000, `t${k}x`)}` });
  }
  const post = (body) => agent.fetch('/chat/compact', { method: 'POST', headers: auth(agent), body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  const kept = await post({ provider: 'sum', model: 'sum-1', messages, keepParts: true });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.summary, 'summary 1');
  assert.equal(kept.body.covered, askedIn(seen[0].text).length);
  assert.deepEqual([kept.body.parts, kept.body.of], [1, 4]);
  // The last line its parts touched, whole here (D472).
  assert.equal(kept.body.reached, kept.body.covered - 1);
  assert.equal(kept.body.incomplete.error, 'backend_error');
  assert.match(kept.body.incomplete.detail, /^Part 2 of 4: /);
  // Without it, the refusal it always was: its summary would be put over every message.
  const plain = summariser({ fail: (n) => (n === 2 ? 'sum-1: HTTP 500 overloaded' : null) });
  withProvider(agent, plain.provider);
  const refused = await post({ provider: 'sum', model: 'sum-1', messages });
  assert.equal(refused.status, 502);
  assert.equal(refused.body.summary, undefined);
});

test('D468: the panel keeps the parts done for the lines they finished, and a Send waiting on it still does not go', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  // The agent keeps them and answers with the record (D489); the panel says so.
  assert.match(panelJs, /const incomplete = res\.data\.incomplete \?\? null;/);
  assert.match(panelJs, /Compacted the first \$\{many\} \(\$\{group\.parts \?\? '\?'\} of \$\{group\.of \?\? '\?'\} parts\) and kept them;/);
  assert.match(panelJs, /Compacting again carries on from there\./);
  assert.match(panelJs, /return !incomplete;\n\}/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /\.\.\.\(keepParts === true \? \{ keepParts: true \} : \{\}\)/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /agent\.compactChat\(\{ provider, model, messages, summary, id, sessionId, keepParts \}\)/);
});

test('D468: the pieces say which message each part finished', () => {
  const entries = transcriptEntries([
    { role: 'user', content: 'a' },
    { role: 'assistant', content: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') },
  ]);
  assert.deepEqual(entries.map((e) => [e.line, e.whole]), [[0, true], [1, true]]);
  const [front, back] = splitInTwo([entries[1]]);
  assert.deepEqual([front[0].line, front[0].whole, back[0].line, back[0].whole], [1, false, 1, true]);
  assert.equal(wholeLines([entries[0]]), 1);
  assert.equal(wholeLines(front, 1), 1, 'half of a message finishes nothing more');
  assert.equal(wholeLines(back, 1), 2);
  // How far they reached, half a message included (D472).
  assert.equal(reachedLine([entries[0]]), 0);
  assert.equal(reachedLine(front, 0), 1, 'half of a message is reached');
  assert.equal(reachedLine([], 3), 3);
  assert.equal(reachedLine(undefined), -1);
});

test('D472: the panel says which lines the record holds part of, from the record the agent saved (D489)', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /const overlap = Array\.isArray\(group\.partly\) \? group\.partly : \[\];/);
  assert.match(panelJs, /The start of \$\{overlap\.length === 1 \? '1 more message is'/);
});

test(`D434: a model that refuses every part stops at ${SUMMARY_PARTS_MAX} parts, said in words`, async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser({ refuse: () => true });
  withProvider(agent, provider);
  const s = conversation(agent, 4, 500);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 502);
  assert.match(res.body.detail, new RegExp(`^It is too long for sum-1 even in ${SUMMARY_PARTS_MAX} parts\\. sum-1: `));
  assert.ok(seen.length <= SUMMARY_PARTS_MAX + 1, `${seen.length} asked`);
  assert.equal(agent.ctx.sessions.get(s.id).compactions?.length ?? 0, 0);
});

/* ---------- Codex: a response that fails after the stream opens ---------- */

test('D434: Codex reports a response that failed mid-stream, as context_length_exceeded is', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-split-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-split-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  });
  saveSub('codex', { refreshToken: 'r-fixture', accessToken: 'head.payload.sig', models: ['gpt-6-luna'] }, { home });
  const codex = createCodexProvider({ config: { home } });
  globalThis.fetch = async () => new Response([
    { type: 'response.created', response: {} },
    { type: 'response.failed', response: { error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' } } },
    { type: 'response.output_text.delta', delta: 'after the end' },
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const events = [];
  for await (const e of codex.stream({ messages: [{ role: 'user', content: 'hi' }] })) events.push(e);
  const failed = events.find((e) => e.type === 'error');
  assert.ok(failed, JSON.stringify(events));
  assert.equal(failed.code, 'context_length_exceeded');
  assert.equal(failed.message, 'Codex: Your input exceeds the context window of this model. (context_length_exceeded)');
  assert.equal(tooLongForModel({ error: failed.code, detail: failed.message }), true);
  assert.equal(events.some((e) => e.type === 'text'), false, 'nothing read after the failure');
});

/* ---------- a reply that ended early on a tool call (D451) ---------- */

/**
 * A summariser that, past `over` characters of transcript, ends the reply
 * empty as Gemini does when it calls a tool it was not offered.
 */
function derailing(over) {
  const seen = [];
  const provider = {
    name: 'sum', type: 'stub', model: 'sum-1', supportsTools: false,
    models: [{ id: 'sum-1', contextTokens: 1_000_000, maxOutputTokens: 2_500 }],
    async *stream({ messages, system }) {
      const text = messages[0].content;
      seen.push({ text, system });
      if (text.length > over) {
        yield { type: 'thinking', text: 'carrying on' };
        yield { type: 'done', stopReason: 'other', stopDetail: 'Google stopped the reply (MALFORMED_FUNCTION_CALL): the model wrote a tool call that could not be read.' };
        return;
      }
      yield { type: 'text', text: `summary ${seen.length}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  return { provider, seen };
}

test('D451: the transcript goes fenced, and the instruction says not to carry it on or call a tool', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { provider, seen } = summariser();
  withProvider(agent, provider);
  const s = conversation(agent, 2, 50);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(seen[0].text, /^<transcript>\nUser: question 0\n[\s\S]*\n<\/transcript>$/);
  assert.match(seen[0].system, /a record to summarise, not a conversation to continue/);
  assert.match(seen[0].system, /do not call any tool\. Answer with the summary as plain text only\.$/);
});

test('D451: a part that ends early with nothing written is divided and asked again', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  // Fits one request by size; the whole ends early, each half does not.
  const s = conversation(agent, 4, 1_000);
  const { provider, seen } = derailing(15_000);
  withProvider(agent, provider);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(seen[0].text.length > 15_000, 'asked whole first');
  assert.equal(seen.length, 3, 'then its two halves');
  assert.equal(agent.ctx.sessions.get(s.id).compactions[0].parts, 2);
});

test('D451: one that keeps ending early stops after three divisions and says why, in the adapter\'s words', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = conversation(agent, 4, 1_000);
  const { provider, seen } = derailing(0);
  withProvider(agent, provider);
  const res = await compact(agent, s.id);
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'empty_summary');
  assert.equal(seen.length, 4, 'the whole, then three divisions of the first part');
  assert.match(res.body.detail, /sum-1 wrote nothing\. Google stopped the reply \(MALFORMED_FUNCTION_CALL\)/);
  assert.doesNotMatch(res.body.detail, /spent the whole reply thinking|too long/);
  assert.equal(agent.ctx.sessions.get(s.id).compactions?.length ?? 0, 0, 'nothing kept');
});

test('D558: a conversation N windows long takes about N + 1 parts: 2M on 1M is 3, 1M on 200k is 6', () => {
  // The summary's room: 5% of the window, within 80% of the ceiling, at least 4,096.
  assert.equal(summaryTokens({ window: 1_048_576, ceiling: 262_144 }), 52_428);
  assert.equal(summaryTokens({ window: 200_000, ceiling: 64_000 }), 10_000);
  assert.equal(summaryTokens({ window: 32_000, ceiling: 8_192 }), 4_096, 'the floor');
  assert.equal(summaryTokens({ window: 1_048_576, ceiling: 8_192 }), 6_553, 'never past what the model may write');
  // A part leaves room for one summary carried, not half the budget.
  const input = inputBudget({ window: 1_048_576, maxTokens: 52_428 });
  assert.equal(partLimit({ window: 1_048_576, maxTokens: 52_428 }), input - 52_428);
  // Entries of 1,000 tokens, a question every other one.
  const entries = (tokens) => Array.from({ length: tokens / 1_000 }, (_, i) => ({ speaker: i % 2 ? 'Assistant' : 'User', text: `m${i}`, turn: i % 2 === 0, tokens: 1_000, line: i, whole: true }));
  const sized = (window, ceiling, tokens) => fitParts(entries(tokens), partLimit({ window, maxTokens: summaryTokens({ window, ceiling }) }));
  const twoOnOne = sized(1_048_576, 262_144, 2_000_000);
  assert.equal(twoOnOne.length, 3);
  const oneOnTwoHundred = sized(200_000, 64_000, 1_000_000);
  assert.equal(oneOnTwoHundred.length, 6);
  // A turn that starts early in a full part does not end it there: only one in its last fifth.
  const early = ['q', 'a', 'a', 'a', 'q', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a'].map((kind, i) => ({ speaker: kind === 'q' ? 'User' : 'Assistant', text: `m${i}`, turn: kind === 'q', tokens: 1_000, line: i, whole: true }));
  assert.deepEqual(fitParts(early, 10_000).map((p) => p.length), [10, 4]);
  for (const parts of [twoOnOne, oneOnTwoHundred]) {
    assert.deepEqual(parts.flat().map((e) => e.line), parts.flat().map((_, i) => i), 'every message once, in order');
    assert.ok(parts.slice(1).every((p) => p[0].turn), 'each part opens on a question');
  }
});
