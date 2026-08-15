import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { runShellTool } from '../src/tools/shell-tool.js';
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
