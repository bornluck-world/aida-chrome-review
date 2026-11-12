import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { runShellTool, buildShellTool } from '../src/tools/shell-tool.js';
import { runCommand, PIPE_GRACE_MS } from '../src/shell/runner.js';
import { RELEASE, STATE } from '../src/shell/jobs.js';
import { SHELLS } from '../src/shell/shells.js';
import { readFileSync } from 'node:fs';
import { createTurns } from '../src/chat/turns.js';
import { startScribe } from '../src/chat/scribe.js';

/**
 * A command that starts a server and a turn that never came back (D312).
 *
 * The runner waited on `close`, which waits for the pipes as well as the
 * process, and a server started with `&` holds both pipes for as long as it
 * runs. A server started in the foreground never ends at all. Either way the
 * turn sat on the command until the timeout — and the timeout then killed the
 * server it had set out to start.
 *
 * POSIX only: `&`, process groups and `sleep` are what is being tested, and a
 * Windows run skips visibly rather than asserting nothing.
 */
const posix = process.platform !== 'win32';
const bash = SHELLS.bash;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Kill a job's whole process group, as the result tells a model to. */
const killGroup = (pid) => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
};

const run = (command, options = {}) => new Promise((resolve) => {
  const events = [];
  const handle = runCommand({ shell: bash, bin: '/bin/bash', command, cwd: '/tmp', timeoutMs: 20_000, ...options });
  handle.emitter.on('event', (event) => {
    events.push(event);
    if (event.type === 'exit') resolve({ handle, events, exit: event });
  });
});

/** Release quickly in tests; the real numbers are seconds. */
function fastRelease(t) {
  const saved = { ...RELEASE };
  Object.assign(RELEASE, { minMs: 150, quietMs: 150, maxMs: 3_000, pollMs: 25 });
  t.after(() => Object.assign(RELEASE, saved));
}

test('the runner ends when the shell exits, though a child it started holds the pipes', { skip: !posix }, async (t) => {
  const started = Date.now();
  const { handle, exit, events } = await run('sleep 30 & echo started');
  t.after(() => killGroup(handle.pid));

  assert.equal(exit.exitCode, 0);
  assert.equal(exit.lingering, true, 'the caller is told something still runs');
  assert.equal(exit.killed, false);
  assert.ok(Date.now() - started < PIPE_GRACE_MS + 2_000, 'not held until the timeout');
  assert.ok(events.some((e) => e.type === 'stdout' && /started/.test(e.text)));
  assert.ok(alive(handle.pid) === false, 'the shell itself has gone');

  // The child was left running, which is what `&` asked for.
  await new Promise((r) => setTimeout(r, 50));
  let child = false;
  try {
    process.kill(-handle.pid, 0);
    child = true;
  } catch {
    child = false;
  }
  assert.ok(child, 'the background process is still running');
});

test('output a lingering child writes after the job ended is read and dropped', { skip: !posix }, async (t) => {
  const { handle, events } = await run('(sleep 0.9; echo late) & echo started');
  t.after(() => killGroup(handle.pid));
  const ended = events.length;
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal(events.length, ended, 'nothing is reported after the exit');
});

test('a command that ends on its own is not called lingering', { skip: !posix }, async () => {
  const { exit } = await run('echo done');
  assert.equal(exit.exitCode, 0);
  assert.equal(exit.lingering, undefined);
});

test('a background runner has no timeout and is not killed by a full output buffer', { skip: !posix }, async () => {
  const { exit, events } = await run('head -c 50000 /dev/zero | tr "\\0" x; sleep 1.2; echo end', {
    timeoutMs: null,
    maxOutputBytes: 1_000,
    background: true,
  });
  assert.ok(events.some((e) => e.type === 'truncated'), 'output past the cap is dropped');
  assert.equal(exit.killed, false, 'and the process carries on');
  assert.equal(exit.exitCode, 0);
  assert.ok(!events.some((e) => e.type === 'timeout'));
});

test('a foreground runner past the shown part is not killed for it: it runs to its end (D389)', { skip: !posix }, async () => {
  const { exit, events } = await run('head -c 50000 /dev/zero | tr "\\0" x; echo end', { maxOutputBytes: 1_000 });
  assert.equal(exit.killed, false);
  assert.equal(exit.exitCode, 0);
  assert.equal(exit.truncated, true);
  assert.equal(exit.bytes, 50_004, 'every byte counted');
  assert.equal(events.filter((e) => e.type === 'stdout').map((e) => e.text).join('').length, 1_000, 'only the shown part is shown');
});

test('run_shell with background is handed back while it runs, with its pid', { skip: !posix }, async (t) => {
  fastRelease(t);
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const events = [];
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'echo listening on 4321; exec sleep 30', shell: 'bash', background: true },
    emit: (e) => events.push(e),
  });
  const job = agent.ctx.jobs.list().at(-1);
  t.after(() => killGroup(job.pid));

  assert.equal(result.isError, false, 'a server that is up is not a failure');
  assert.match(result.content, /listening on 4321/);
  assert.match(result.content, new RegExp(`still running in the background as process ${job.pid}`));
  assert.match(result.content, new RegExp(`kill -- -${job.pid}`));
  assert.equal(job.state, STATE.RUNNING, 'the job runs on in the registry');
  assert.equal(job.released, true);
  assert.equal(job.timeoutMs, null);
  const finished = events.find((e) => e.type === 'tool_finished');
  assert.equal(finished.background, true);
  assert.equal(finished.pid, job.pid);
  assert.ok(alive(job.pid));
});

test('a background command that fails at once is reported as its exit, not as running', { skip: !posix }, async (t) => {
  fastRelease(t);
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'echo port in use; exit 3', shell: 'bash', background: true },
    emit: () => {},
  });
  assert.equal(result.isError, true);
  assert.match(result.content, /exit code: 3/);
  assert.doesNotMatch(result.content, /still running/);
});

test('run_shell without background is not handed back early', { skip: !posix }, async (t) => {
  fastRelease(t);
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'echo a; sleep 0.6; echo b', shell: 'bash' },
    emit: () => {},
  });
  assert.match(result.content, /a\s+b/);
  assert.doesNotMatch(result.content, /still running/);
});

test('run_shell says when the shell exited but something it started still runs', { skip: !posix }, async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const started = Date.now();
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'sleep 30 & echo started', shell: 'bash' },
    emit: () => {},
  });
  t.after(() => killGroup(agent.ctx.jobs.list().at(-1).pid));

  assert.ok(Date.now() - started < 3_000, 'the turn is not held by the pipes');
  assert.equal(result.isError, false);
  assert.match(result.content, /a process it started is still running/);
});

test('Stop kills the command the turn is waiting on', { skip: !posix }, async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const started = Date.now();
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'sleep 30', shell: 'bash' },
    emit: () => {},
    signal: controller.signal,
  });
  const job = agent.ctx.jobs.list().at(-1);

  assert.ok(Date.now() - started < 3_000, 'not left to the timeout');
  assert.equal(job.killed, true);
  assert.match(result.content, /stopped before finishing/);
});

test('Stop after a background job is handed back leaves it running', { skip: !posix }, async (t) => {
  fastRelease(t);
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const controller = new AbortController();
  await runShellTool({
    ctx: agent.ctx,
    input: { command: 'exec sleep 30', shell: 'bash', background: true },
    emit: () => {},
    signal: controller.signal,
  });
  const job = agent.ctx.jobs.list().at(-1);
  t.after(() => killGroup(job.pid));
  controller.abort();
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(alive(job.pid), 'it was started to outlive the turn');
});

test('a background job outlives the command timeout', { skip: !posix }, async (t) => {
  fastRelease(t);
  const agent = await startTestAgent({ shellMode: 'auto', commandTimeoutMs: 1_000 });
  t.after(() => agent.close());

  await runShellTool({
    ctx: agent.ctx,
    input: { command: 'exec sleep 30', shell: 'bash', background: true },
    emit: () => {},
  });
  const { pid } = agent.ctx.jobs.list().at(-1);
  t.after(() => killGroup(pid));
  await new Promise((r) => setTimeout(r, 1_300));
  assert.ok(alive(pid));
  assert.equal(agent.ctx.jobs.list().at(-1).timedOut, false);
});

test('a timed-out command tells the model about background', { skip: !posix }, async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto', commandTimeoutMs: 1_000 });
  t.after(() => agent.close());

  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'sleep 10', shell: 'bash' },
    emit: () => {},
  });
  assert.match(result.content, /did not finish within 1 seconds/);
  assert.match(result.content, /background set to true/);
});

test('the tool offers background and says a command must finish', () => {
  const tool = buildShellTool({ list: () => [{ id: 'bash', label: 'Bash' }], defaultId: 'bash' });
  assert.equal(tool.input_schema.properties.background.type, 'boolean');
  assert.deepEqual(tool.input_schema.required, ['command'], 'optional');
  assert.match(tool.description, /must finish/);
  assert.match(tool.description, /background/);
});

/* ---------- how a run still going is written down ---------- */

test('the turn and the saved transcript say a background run is running, not "Exit none"', async () => {
  const written = [];
  const ctx = { sessions: { writeMessage: (_id, record) => { written.push(record); return { at: 1 }; }, flush: async () => {} } };
  const turns = createTurns();
  const turn = turns.create({ sessionId: 'c-a', messageId: 'm-1', provider: 'p', model: 'm' });
  const scribe = startScribe(ctx, turn);
  const say = (event) => { turns.emit(turn, event); scribe.note(event); };
  say({ type: 'tool_started', jobId: 'j1', command: 'npm run dev' });
  say({ type: 'tool_finished', jobId: 'j1', exitCode: null, background: true, pid: 4321 });
  say({ type: 'tool_started', jobId: 'j2', command: 'false' });
  say({ type: 'tool_finished', jobId: 'j2', exitCode: 1 });
  say({ type: 'text', text: 'up' });
  await scribe.close();

  const run = turns.snapshot(turn).runs.find((r) => r.jobId === 'j1');
  assert.deepEqual([run.background, run.pid], [true, 4321]);
  const [server, failed] = written.at(-1).tools;
  assert.deepEqual([server.status, server.tone], ['Running in the background · pid 4321', 'ok']);
  assert.deepEqual([failed.status, failed.tone], ['Exit 1', 'bad']);
});

test('the panel draws the same line from the event and from a turn snapshot', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const from = panelJs.indexOf('function runEnding(');
  const fn = (name) => { const at = panelJs.indexOf(`function ${name}(`); return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2); };
  const runEnding = new Function(`${fn('runEnding')}\n${fn('byteWords')}\n${fn('outputNote')}; return runEnding;`)();
  assert.deepEqual(runEnding({ background: true, pid: 9 }), { status: 'Running in the background · pid 9', tone: 'ok' });
  assert.deepEqual(runEnding({ exitCode: 0, truncated: true }), { status: 'Exit 0 · output truncated', tone: 'ok' }, 'a record from before D389');
  assert.deepEqual(runEnding({ exitCode: 0, truncated: true, log: { path: '/h/run-logs/j.log', parts: 1, bytes: 3_565_158 } }),
    { status: 'Exit 0 · 3.4 MB of output · all of it in /h/run-logs/j.log', tone: 'ok' });
  assert.deepEqual(runEnding({ exitCode: null }), { status: 'Exit none', tone: 'bad' });
  // Both places the panel ends a run go through it.
  assert.match(panelJs, /case 'tool_finished': \{[\s\S]{0,1200}?const \{ status, tone \} = runEnding\(event\);/);
  assert.match(panelJs, /run\.state === 'finished'\s*\?\s*runEnding\(run\)/);
});
