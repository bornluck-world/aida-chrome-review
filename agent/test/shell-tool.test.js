import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { runShellTool } from '../src/tools/shell-tool.js';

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
