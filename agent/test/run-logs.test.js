import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCapture, logPartPath, readNew, SHOWN_BYTES, RUN_LOGS_DIR } from '../src/shell/capture.js';
import { runCommand } from '../src/shell/runner.js';
import { SHELLS } from '../src/shell/shells.js';
import { overflowLine, sizeWords, runShellTool } from '../src/tools/shell-tool.js';
import { runRecord, logNote } from '../src/chat/scribe.js';
import { startTestAgent } from './helpers.js';

/**
 * A command's output kept whole (D389): the first 256 KB shown and handed to
 * the model as before, all of it in `.aida/run-logs/<run>.log` once it passes
 * that, in 1 GB parts, and the model told where and to read the rest itself.
 */

const posix = process.platform !== 'win32';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-runlogs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function captured(options) {
  const events = [];
  const capture = createCapture({ emit: (e) => events.push(e), ...options });
  return { events, capture, shown: () => events.filter((e) => e.type === 'stdout' || e.type === 'stderr').map((e) => e.text).join('') };
}

test('under the shown part nothing is logged, and every byte is shown', (t) => {
  const dir = tempDir(t);
  const logPath = join(dir, 'run-logs', 'j1.log');
  const { events, capture, shown } = captured({ shownBytes: 10, logPath });
  capture.write(Buffer.from('hello'));
  capture.write(Buffer.from('oops'), 'stderr');
  capture.close();
  assert.equal(shown(), 'hellooops');
  assert.deepEqual(events.map((e) => e.type), ['stdout', 'stderr']);
  assert.deepEqual(capture.summary(), { truncated: false, bytes: 9 });
  assert.equal(existsSync(join(dir, 'run-logs')), false, 'no file for output that fits');
});

test('past it, all of the output — the shown part too — goes to the log, in the order it came', (t) => {
  const dir = tempDir(t);
  const logPath = join(dir, 'run-logs', 'j2.log');
  let clock = 0;
  const { events, capture, shown } = captured({ shownBytes: 8, logPath, now: () => clock });
  capture.write(Buffer.from('abcde'));
  capture.write(Buffer.from('FGHIJ'), 'stderr');
  clock = 500;
  capture.write(Buffer.from('klm'));
  clock = 1_200;
  capture.write(Buffer.from('nop'));
  capture.close();
  assert.equal(shown(), 'abcdeFGH', 'only the shown part is shown');
  assert.equal(readFileSync(logPath, 'utf8'), 'abcdeFGHIJklmnop', 'the whole of it, from the first byte');
  const passed = events.find((e) => e.type === 'truncated');
  assert.deepEqual(passed, { type: 'truncated', limit: 8, log: logPath });
  assert.deepEqual(events.filter((e) => e.type === 'output_size').map((e) => e.bytes), [16], 'at most once a second');
  assert.deepEqual(capture.summary(), { truncated: true, bytes: 16, log: { path: logPath, parts: 1, bytes: 16 } });
  // Windows reports only 0o666 or 0o444 here; privacy there is the folder's
  // ACL, which private-files.test.js checks.
  if (posix) assert.equal(statSync(logPath).mode & 0o777, 0o600, 'the owner\'s alone');
});

test('a log past a part\'s size goes on in .2.log, .3.log, with no ceiling', (t) => {
  const dir = tempDir(t);
  const logPath = join(dir, 'j3.log');
  const { capture } = captured({ shownBytes: 2, logPath, partBytes: 5 });
  capture.write(Buffer.from('0123456789ABCD'));
  capture.close();
  assert.equal(logPartPath(logPath, 1), logPath);
  assert.equal(logPartPath(logPath, 3), join(dir, 'j3.3.log'));
  assert.deepEqual([1, 2, 3].map((n) => readFileSync(logPartPath(logPath, n), 'utf8')), ['01234', '56789', 'ABCD']);
  assert.equal(existsSync(logPartPath(logPath, 4)), false);
  assert.deepEqual(capture.summary().log, { path: logPath, parts: 3, bytes: 14 });
});

test('a log that cannot be written is said once, and the shown part is still whole', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'a-file'), 'x');
  const { events, capture, shown } = captured({ shownBytes: 4, logPath: join(dir, 'a-file', 'j4.log') });
  capture.write(Buffer.from('abcdefgh'));
  capture.write(Buffer.from('more'));
  capture.close();
  assert.equal(shown(), 'abcd');
  assert.equal(events.filter((e) => e.type === 'log_failed').length, 1);
  const summary = capture.summary();
  assert.equal(summary.truncated, true);
  assert.equal(summary.log, undefined);
  assert.match(summary.logError, /ENOTDIR|EEXIST|not a directory/i);
  // With no log at all, the shown part is still shown and the rest counted.
  const bare = captured({ shownBytes: 3 });
  bare.capture.write(Buffer.from('123456'));
  assert.deepEqual(bare.capture.summary(), { truncated: true, bytes: 6 });
});

test('a character split at the shown part\'s edge, or across reads, is decoded whole', () => {
  const { capture, shown } = captured({ shownBytes: 64 });
  const euro = Buffer.from('€');
  capture.write(euro.subarray(0, 1));
  capture.write(euro.subarray(1));
  assert.equal(shown(), '€');
});

test('a growing file is read from where the last read stopped, a bounded piece at a time', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'out.txt');
  assert.equal(readNew(file, 0), null, 'not there yet');
  writeFileSync(file, 'abcdefghij');
  assert.equal(readNew(file, 0, 4).toString(), 'abcd');
  assert.equal(readNew(file, 4).toString(), 'efghij');
  assert.equal(readNew(file, 10), null, 'nothing new');
});

test('the runner keeps a command running past the shown part, and logs every byte of it', { skip: !posix }, async (t) => {
  const dir = tempDir(t);
  const logPath = join(dir, RUN_LOGS_DIR, 'j5.log');
  const events = [];
  const exit = await new Promise((resolve) => {
    const handle = runCommand({ shell: SHELLS.bash, bin: 'bash', command: 'head -c 300000 /dev/zero | tr "\\0" y; echo; echo end', maxOutputBytes: 4_096, logPath });
    handle.emitter.on('event', (e) => { events.push(e); if (e.type === 'exit') resolve(e); });
  });
  assert.equal(exit.exitCode, 0);
  assert.equal(exit.killed, false);
  assert.equal(exit.truncated, true);
  assert.deepEqual(exit.log, { path: logPath, parts: 1, bytes: 300_005 });
  const logged = readFileSync(logPath, 'utf8');
  assert.equal(logged.length, 300_005);
  assert.ok(logged.endsWith('\nend\n'), 'to the last line');
  assert.equal(events.filter((e) => e.type === 'stdout').map((e) => e.text).join('').length, 4_096);
});

test('the model is told the size, where all of it is, and to read the rest in parts of the shown size', () => {
  const ctx = { config: { maxOutputBytes: SHOWN_BYTES } };
  const one = overflowLine(ctx, { shellId: 'bash' }, { log: { path: '/h/run-logs/j.log', parts: 1, bytes: 3_565_158 } });
  assert.equal(one, 'the output is 3.4 MB; only the first 256 KB is shown below. '
    + 'All of it is in /h/run-logs/j.log. Read the rest yourself in parts of at most 256 KB, by byte offset — '
    + "for the second part: dd if='/h/run-logs/j.log' bs=262144 skip=1 count=1 2>/dev/null. "
    + 'A read that prints more than 256 KB is cut the same way.');
  const many = overflowLine(ctx, { shellId: 'powershell' }, { log: { path: 'C:\\h\\j.log', parts: 3, bytes: 2.5 * 1024 ** 3 } });
  assert.match(many, /^the output is 2\.5 GB;/);
  assert.match(many, /All of it is in C:\\h\\j\.log and 2 more files of up to 1 GB each, named like it with \.2, \.3 … before \.log\./);
  assert.match(many, /\$f=\[IO\.File\]::OpenRead\('C:\\h\\j\.log'\); \$f\.Position=262144;/);
  assert.match(overflowLine(ctx, {}, { log: { path: '/p', parts: 2 } }), /and 1 more file of up to 1 GB/);
  assert.match(overflowLine(ctx, {}, { log: { path: '/p', parts: 1, bytes: null } }), /^the output is over 256 KB so far;/);
  assert.equal(overflowLine(ctx, {}, {}), 'the output passed 256 KB and only the first 256 KB is shown; it could not be kept in a log');
  assert.deepEqual([sizeWords(512), sizeWords(2048), sizeWords(5 * 1024 ** 2), sizeWords(null)], ['512 bytes', '2 KB', '5 MB', null]);
});

test('run_shell: the result, the card and the saved record all point at the log', { skip: !posix }, async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto', maxOutputBytes: 2_048 });
  t.after(() => agent.close());
  const events = [];
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'head -c 10000 /dev/zero | tr "\\0" z', shell: 'bash' },
    emit: (e) => events.push(e),
  });
  const job = agent.ctx.jobs.list().at(-1);
  const logPath = join(agent.ctx.config.home, RUN_LOGS_DIR, `${job.id}.log`);
  assert.equal(readFileSync(logPath, 'utf8').length, 10_000);
  assert.match(result.content, new RegExp(`the output is 9\\.8 KB; only the first 2 KB is shown below\\. All of it is in ${logPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
  assert.equal(result.isError, false);
  assert.deepEqual(events.find((e) => e.type === 'tool_output_logged'), { type: 'tool_output_logged', jobId: job.id, log: logPath });
  assert.deepEqual(events.find((e) => e.type === 'tool_finished').log, { path: logPath, parts: 1, bytes: 10_000 });
  assert.deepEqual(job.log, { path: logPath, parts: 1, bytes: 10_000 });

  const record = runRecord({ jobId: job.id, command: 'x', state: 'finished', exitCode: 0, log: job.log }, 'zz');
  assert.deepEqual(record.log, { path: logPath, parts: 1, bytes: 10_000 });
  assert.equal(record.status, `Exit 0 · 9.8 KB of output · all of it in ${logPath}`);
  assert.equal(logNote(null), '');
  assert.equal(logNote({ path: '/p', bytes: null }), ' · over 256 KB of output · all of it in /p');
});

test('the panel keeps a run\'s log when it saves it, and says how much a running command has printed', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const fn = (name) => { const at = panelJs.indexOf(`\nfunction ${name}(`) + 1; return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2); };
  const condenseRun = new Function(`${fn('condense')}\n${fn('condenseRun')}; return condenseRun;`)();
  const log = { path: '/h/run-logs/j.log', parts: 1, bytes: 9 };
  assert.deepEqual(condenseRun({ command: 'x', thought: 't'.repeat(9_000), log }).log, log);
  assert.equal(condenseRun({ command: 'x', thought: 't'.repeat(9_000) }).thought.length, 9_000, 'reasoning kept whole');
  const card = panelJs.slice(panelJs.indexOf("case 'tool_output_logged':"), panelJs.indexOf("case 'tool_finished': {"));
  assert.match(card, /case 'tool_output_size': \{/);
  assert.match(card, /setToolStatus\(card, `Running · \$\{size \? `\$\{size\} printed` : 'over 256 KB printed'\} · all of it going to \$\{run\.log\?\.path \?\? 'its log'\}`, 'running'\)/);
  assert.match(panelJs, /Object\.assign\(run, \{ status, tone, \.\.\.\(event\.background \? \{ background: true \} : \{\}\), \.\.\.\(event\.log \? \{ log: event\.log \} : \{\}\) \}\);/);
  assert.ok(!/KEPT_THINKING_CHARS/.test(panelJs), 'no reasoning cut left in the panel');
});
