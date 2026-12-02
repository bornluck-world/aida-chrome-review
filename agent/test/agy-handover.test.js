import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentId, handoverDir, isHandoverId, partsOf, readHandover, saveHandover } from '../src/chat/handover.js';
import { AGY_PART_CHARS, MESSAGE_CHARS, fitMessage } from '../src/agy/fit.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';

/**
 * D524: a message too long for `agy` goes as a handover. `agy` keeps the
 * first ~192,000 characters of a message and drops the rest silently, and
 * shows its model an MCP result only up to ~10,000 characters (both measured
 * 2026-12-02), so the message is a file and `read_handover` gives it in
 * 9,000-character parts.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-handover-user-'));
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
mkdirSync(join(userHome, '.gemini'), { recursive: true });
const setState = (s = {}) => { writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s })); writeFileSync(logFile, ''); };
const runs = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

function tempDir(t, prefix = 'aida-agy-handover-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const lines = (n, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${String(i + 1).padStart(5, '0')} the quick brown fox`).join('\n');

test('the limits are the measured ones', () => {
  assert.equal(MESSAGE_CHARS, 150_000);
  assert.equal(AGY_PART_CHARS, 9_000);
});

test('a handover is read in parts, cut at line ends, framed with where it is and what comes next', (t) => {
  const text = lines(400);
  const parts = partsOf(text, 3_000);
  assert.equal(parts.join(''), text, 'the parts are the whole');
  assert.ok(parts.every((p) => p.length <= 3_000));
  assert.ok(parts.slice(0, -1).every((p) => p.endsWith('\n')), 'each cut at a line end');
  assert.deepEqual(partsOf('', 10), ['']);
  assert.deepEqual(partsOf('x'.repeat(25), 10), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)], 'no line end: cut at the size');

  const dir = tempDir(t);
  const saved = saveHandover(dir, { id: 'h-1', text, partChars: 3_000 });
  assert.deepEqual(saved, { id: 'h-1', path: join(handoverDir(dir), 'h-1.md'), chars: text.length, parts: parts.length });
  const first = readHandover(dir, { id: 'h-1' }, { partChars: 3_000 });
  assert.equal(first.isError, false);
  assert.match(first.content, new RegExp(`^\\[handover h-1 · part 1 of ${parts.length} · characters 1–${parts[0].length.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')}\\]\\n`));
  assert.ok(first.content.includes(parts[0]));
  assert.match(first.content, /\[end of part 1 of \d+: call read_handover with part 2 for the rest\]$/);
  const last = readHandover(dir, { id: 'h-1.md', part: parts.length }, { partChars: 3_000 });
  assert.ok(last.content.includes(parts.at(-1)));
  assert.match(last.content, /\[end of handover h-1: this was the last part\]$/);

  assert.equal(readHandover(dir, { id: 'h-1', part: 0 }).isError, true);
  assert.equal(readHandover(dir, { id: 'h-1', part: 99 }, { partChars: 3_000 }).isError, true);
  assert.match(readHandover(dir, { id: 'nope' }).content, /No handover "nope"/);
  for (const bad of ['../h-1', '..', '', '/etc/passwd', 'a/b']) assert.equal(isHandoverId(bad), false, bad);
  assert.equal(readHandover(dir, { id: '../h-1' }).isError, true);
  assert.throws(() => saveHandover(dir, { id: '../x', text: 'x' }));

  // The same text is not written again.
  const before = statSync(saved.path).mtimeMs;
  saveHandover(dir, { id: 'h-1', text, partChars: 3_000 });
  assert.equal(statSync(saved.path).mtimeMs, before);
  assert.equal(contentId('s', 'a'), contentId('s', 'a'));
  assert.notEqual(contentId('s', 'a'), contentId('s', 'b'));
});

test('fitMessage: within the limit as it is; a long recap to the file with the question on stdin; long on its own, all to the file', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(fitMessage('short', { workdir: dir, limit: 100 }), { message: 'short', handover: null });
  assert.ok(!existsSync(handoverDir(dir)), 'nothing written');

  const recap = `The conversation so far:\n${lines(50, 'said')}\n`;
  const now = 'What did I say on line 42?';
  const opening = fitMessage(`${recap}\n${now}`, { workdir: dir, now, limit: 500, partChars: 400 });
  assert.match(opening.handover.id, /^agy-recap-[0-9a-f]{12}$/);
  assert.ok(opening.message.endsWith(`\n\n${now}`), 'the question stays on stdin');
  assert.match(opening.message, /call_mcp_tool with ServerName "aida", ToolName "read_handover", Arguments \{"id": "agy-recap-[0-9a-f]{12}", "part": 1\}/);
  const kept = readFileSync(opening.handover.path, 'utf8');
  assert.equal(kept, recap.trimEnd(), 'the file holds the recap, not the question');
  assert.equal(opening.handover.parts, partsOf(kept, 400).length);

  const big = lines(60);
  const whole = fitMessage(big, { workdir: dir, now: big, limit: 500, partChars: 400 });
  assert.match(whole.handover.id, /^agy-message-/);
  assert.equal(readFileSync(whole.handover.path, 'utf8'), big, 'long on its own: all of it');
  assert.match(whole.message, /^My message is too long to send directly \([\d,]+ characters\), so it is in a file\./);
  assert.deepEqual(fitMessage(big, { workdir: dir, now: big, limit: 500, partChars: 400 }), whole, 'the same message, the same file and words');
});

test('the provider: a message over the limit reaches agy as a handover it reads with read_handover', async (t) => {
  const home = tempDir(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE, messageChars: 2_000, handoverPartChars: 800 } } } });
  const big = `${lines(100)}\nQUESTION: which is the last line?`;
  const id = contentId('agy-message', big);
  const ask = async (messages, extra = {}) => {
    const events = [];
    for await (const e of provider.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages, sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir, ...extra })) events.push(e);
    return events;
  };

  // No tools of the turn's own: the run serves read_handover alone.
  setState({ call: { name: 'read_handover', arguments: { id, part: 2 } } });
  const events = await ask([{ role: 'user', content: big }]);
  const run = runs().find((r) => r.turn);
  assert.match(run.content, /^My message is too long to send directly/);
  assert.ok(run.content.length < 1_000, 'the stdin message is short');
  assert.ok(!run.content.includes('QUESTION'), 'the question is in the file');
  const settings = JSON.parse(run.args[run.args.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions.allow, ['mcp(aida/read_handover)', 'mcp(aida/check_tool)']);
  const said = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.match(said, /tool said: \[handover agy-message-[0-9a-f]{12} · part 2 of \d+ ·/, 'part 2, from the file');
  assert.equal(readFileSync(join(workdir, 'handover', `${id}.md`), 'utf8'), big);

  // A message within the limit: served as before, no read_handover.
  setState({ call: { name: 'add_memory', arguments: { text: 'x' } } });
  const tools = [{ name: 'add_memory', description: 'Add', input_schema: { type: 'object', properties: { text: { type: 'string' } } } }];
  await ask([{ role: 'user', content: 'short' }], { sessionId: 'c-mta0aq10-zzzz', workdir: join(workdir, '..', 'd'), tools, executeTool: async () => ({ content: 'ok' }) });
  const plain = runs().find((r) => r.turn);
  assert.deepEqual(JSON.parse(plain.args[plain.args.indexOf('--settings') + 1]).permissions.allow, ['mcp(aida/add_memory)', 'mcp(aida/check_tool)']);
  assert.equal(plain.content, 'short');
});

test('the provider: a long conversation moved to agy sends the recap as a handover, and the context chip names the file', async (t) => {
  const home = tempDir(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE, messageChars: 2_000, handoverPartChars: 800 } } } });
  setState({});
  const ran = [];
  const tools = [{ name: 'add_memory', description: 'Add', input_schema: { type: 'object', properties: { text: { type: 'string' } } } }];
  const events = [];
  for await (const e of provider.stream({
    model: 'gemini-4-hydrogen-low', system: 'S', sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir,
    messages: [{ role: 'user', content: `Keep this:\n${lines(100)}` }, { role: 'assistant', content: 'Kept.' }, { role: 'user', content: 'What is line 7?' }],
    tools, executeTool: async (call) => { ran.push(call); return { content: 'ok' }; },
  })) events.push(e);
  const run = runs().find((r) => r.turn);
  assert.match(run.content, /^The conversation so far is too long to send in one message/);
  assert.ok(run.content.endsWith('\n\nWhat is line 7?'), 'the question on stdin');
  const allow = JSON.parse(run.args[run.args.indexOf('--settings') + 1]).permissions.allow;
  assert.deepEqual(allow, ['mcp(aida/add_memory)', 'mcp(aida/read_handover)', 'mcp(aida/check_tool)'], "the turn's tools and read_handover");
  const chip = events.find((e) => e.type === 'tool_finished' && e.note === 'Context sent to agy');
  assert.ok(chip, 'the chip is there');
  assert.match(chip.output, /handover[\\/]agy-recap-[0-9a-f]{12}\.md · [\d,]+ characters · \d+ parts\]$/);
  assert.ok(!chip.output.includes('line 00050'), 'the file named, not copied into the turn');
});
