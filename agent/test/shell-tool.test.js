import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { runShellTool } from '../src/tools/shell-tool.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE } from '../src/shell/jobs.js';

/**
 * The tool path that Chat and MCP both run commands through.
 *
 * These exist because of a bug that produced no error at all: `jobs.create`
 * decides whether a command may run, and `jobs.start` spawns it. Approval calls
 * `start` on the way through, so `approve` mode worked — but a command allowed
 * outright arrived already RUNNING with nothing having started it, and the
 * caller then waited forever on a process that did not exist. The audit log
 * showed "requested … allow" and then silence.
 */

test('an auto-mode command actually runs', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());
  if (!agent.ctx.powershell) return; // no shell on this machine; nothing to prove

  const events = [];
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'Write-Output tool-ok' },
    emit: (e) => events.push(e.type),
  });

  assert.equal(result.isError, false);
  assert.match(result.content, /tool-ok/);
  assert.match(result.content, /exit code: 0/);
  assert.ok(events.includes('tool_started'), 'the panel is told it started');
  assert.ok(events.includes('tool_finished'), 'and that it finished');
});

test('execution disabled is reported to the model, not thrown', async (t) => {
  // The model has to be able to read the refusal and adapt. Throwing would end
  // the turn instead.
  const agent = await startTestAgent({ shellMode: 'off' });
  t.after(() => agent.close());

  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'Write-Output nope' },
    emit: () => {},
  });

  assert.equal(result.isError, true);
  assert.match(result.content, /disabled/i);
});

test('an empty command is refused before a job exists', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const result = await runShellTool({ ctx: agent.ctx, input: { command: '   ' }, emit: () => {} });
  assert.equal(result.isError, true);
  assert.match(result.content, /no command/i);
});


test('the model gets clean text while the panel keeps its colours', async () => {
  // The runner sets `$PSStyle.OutputRendering = 'ANSI'` on purpose, because the
  // panel renders it. The model cannot, and on `Get-PSDrive C` the escapes are
  // 136 of 503 characters — 27% of the payload, spent out of a 32k window.
  const coloured = `ESC[32;1mName  FreeESC[0m
ESC[36;1mC:ESC[0m  785GB`.replaceAll('ESC', 'XESCX');
  const ctx = {
    config: { shellMode: 'auto' },
    powershell: { bin: 'pwsh' },
    jobs: {
      create: () => ({
        id: 'j1',
        state: STATE.RUNNING,
        command: 'Get-PSDrive C',
        events: { on: () => {}, off: () => {} },
      }),
      start: () => {},
      subscribe: () => () => {},
      awaitCommandExit: async () => ({ exitCode: 0, truncated: false }),
      output: () => coloured.replaceAll('XESCX', '\u001b'),
    },
  };

  const result = await runShellTool({ ctx, input: { command: 'Get-PSDrive C' }, emit: () => {} });
  assert.ok(!result.content.includes('\u001b['), 'no escape sequences reach the model');
  assert.match(result.content, /785GB/, 'and the data itself survives');
});

/**
 * The command line is not where a command belongs.
 *
 * Windows caps a process command line at 32,767 characters, and the argv path
 * spent that budget on the command itself. Measured on this machine: 32,439
 * characters of command went through and 32,440 did not, and with a visible
 * console — whose launcher base64s the command twice — the ceiling was 1,019.
 * Past it `spawn` throws before any process exists, so the runner's own
 * `error` handler never fires and the turn died with `ENAMETOOLONG`.
 */

test('a chat command runs from a file in the conversation directory', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());
  if (!agent.ctx.powershell) return; // no shell on this machine; nothing to prove

  const cwd = join(agent.ctx.config.flowScriptDirectory, 'conversation-scripted');
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: 'Write-Output from-a-script' },
    emit: () => {},
    cwd,
  });

  assert.match(result.content, /from-a-script/, 'the command still runs and still answers');
  const scripts = readdirSync(cwd).filter((name) => name.endsWith('.ps1'));
  assert.equal(scripts.length, 1, 'and it was materialized rather than passed on the command line');
  assert.match(readFileSync(join(cwd, scripts[0]), 'utf8'), /Write-Output from-a-script/);
});

test('a command far longer than a command line still runs', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());
  if (!agent.ctx.powershell) return;

  // One here-string is all it takes. Survivable while a reply could only be
  // 4,096 tokens long; a model that may now write 128,000 reaches this easily.
  const filler = 'a'.repeat(40_000);
  const result = await runShellTool({
    ctx: agent.ctx,
    input: { command: `$text = '${filler}'\nWrite-Output "len=$($text.Length)"` },
    emit: () => {},
    cwd: join(agent.ctx.config.flowScriptDirectory, 'conversation-long'),
  });

  assert.equal(result.isError, false);
  assert.match(result.content, /len=40000/);
});

test('a spawn the platform refuses ends the job instead of throwing', async (t) => {
  // The backstop, not the fix. `start` used to throw out of `decide`, which
  // returns before releasing the promise the chat turn waits on: the approval
  // request answered 500 and the turn hung forever with its buttons gone.
  if (process.platform !== 'win32') return; // only Windows refuses this size
  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());
  if (!agent.ctx.powershell) return;

  // No script directory, so the command goes on the command line — which is
  // exactly what an over-long one cannot fit on.
  const job = agent.ctx.jobs.create({ command: `Write-Output ${'a'.repeat(40_000)}`, origin: 'local' });
  const decided = agent.ctx.jobs.awaitDecision(job);
  assert.equal(agent.ctx.jobs.decide(job.id, { approved: true }), true, 'deciding does not throw');
  assert.equal(await decided, true, 'and the caller waiting on that decision is released');

  const result = await agent.ctx.jobs.awaitCommandExit(job);
  assert.equal(result.state, STATE.FAILED);
  assert.match(result.error, /ENAMETOOLONG/);
});

test('a job that never started says so instead of reporting no output', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());

  const ctx = {
    ...agent.ctx,
    jobs: {
      ...agent.ctx.jobs,
      create: () => ({ id: 'j2', state: STATE.RUNNING, command: 'x', events: { on() {}, off() {} } }),
      start: () => {},
      awaitCommandExit: async () => ({ exitCode: null, error: 'spawn_failed: ENAMETOOLONG' }),
      output: () => '',
    },
  };

  const result = await runShellTool({ ctx, input: { command: 'x' }, emit: () => {} });
  assert.equal(result.isError, true);
  assert.match(result.content, /could not be started/);
  assert.match(result.content, /ENAMETOOLONG/);
});

test('the script is named after the round it ran in and what it was for', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto' });
  t.after(() => agent.close());
  if (!agent.ctx.powershell) return;

  const cwd = join(agent.ctx.config.flowScriptDirectory, 'conversation-named');
  await runShellTool({
    ctx: agent.ctx,
    input: { command: 'Write-Output named', purpose: "Get today's date from the machine." },
    emit: () => {},
    cwd,
    round: 2,
  });

  const [name] = readdirSync(cwd).filter((f) => f.endsWith('.ps1'));
  // Local clock, round, purpose, and the job id once - not a UUID written out
  // twice with a UTC timestamp in front of it.
  assert.match(name, /^\d{8}-\d{6}-r02-get-todays-date-from-machine-[0-9a-f]{8}\.ps1$/, name);
});

test('an adapter that runs its own tools still numbers its rounds', async (t) => {
  // The loop guard counts rounds of the path that hands `tool_use` back to the
  // route; the local adapter executes calls itself and never advances it, so
  // `guard.rounds + 1` named every script in a five-call turn `r01`. Caught
  // live on LFM2.5, which is the only adapter that takes that path.
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  const from = chat.indexOf('executeTool:');
  const call = chat.slice(from, chat.indexOf('});', from));
  // The line, not the block: the block explains the bug and therefore contains
  // the wrong spelling on purpose.
  const line = call.split('\n').find((l) => l.trim().startsWith('round:'));
  assert.match(line, /round: \(executed \+= 1\),/);
});
