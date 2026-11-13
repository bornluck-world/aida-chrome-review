import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestAgent } from './helpers.js';
import { resolvePowerShell } from '../src/shell/resolve.js';

const ps = resolvePowerShell();
const noShell = { skip: ps ? false : 'no PowerShell on this machine' };

const auth = (agent) => ({
  authorization: `Bearer ${agent.token}`,
  'content-type': 'application/json',
});

async function exec(agent, command) {
  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ command }),
  });
  return { status: res.status, body: await res.json() };
}

async function waitFor(agent, id, predicate, ms = 12_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const res = await agent.fetch(`/exec/${id}`, { headers: auth(agent) });
    const body = await res.json();
    if (predicate(body)) return body;
    if (Date.now() > deadline) throw new Error(`timed out; last state ${body.state}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('shell off: execution is refused and nothing is spawned', async (t) => {
  const agent = await startTestAgent(); // default shellMode: off
  t.after(() => agent.close());

  const { status, body } = await exec(agent, 'Write-Output hi');
  assert.equal(status, 403);
  assert.equal(body.state, 'denied');
  assert.equal(body.error, 'execution_disabled');
});

test('approve mode: a command waits for a decision and does not run on its own', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());

  const { status, body } = await exec(agent, 'Write-Output hi');
  assert.equal(status, 201);
  assert.equal(body.state, 'awaiting_approval');

  // Give it room to misbehave — nothing should start without a decision.
  await new Promise((r) => setTimeout(r, 250));
  const still = await agent.fetch(`/exec/${body.id}`, { headers: auth(agent) });
  assert.equal((await still.json()).state, 'awaiting_approval');
});

test('denying a command marks it denied and never runs it', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Write-Output nope');
  const res = await agent.fetch(`/exec/${body.id}/decision`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ approved: false }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).state, 'denied');
});

test('a second decision on the same job is rejected', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: { bin: 'pwsh', major: 7 } });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Write-Output once');
  const decide = () =>
    agent.fetch(`/exec/${body.id}/decision`, {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({ approved: false }),
    });

  assert.equal((await decide()).status, 200);
  assert.equal((await decide()).status, 409, 'approval must not be replayable');
});

test('approved command runs and reports exit code', noShell, async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: ps });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Write-Output hello-from-aida');
  await agent.fetch(`/exec/${body.id}/decision`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ approved: true }),
  });

  const done = await waitFor(agent, body.id, (j) => j.state === 'done');
  assert.equal(done.exitCode, 0);
  assert.match(done.output, /hello-from-aida/);
});

test('a failing command surfaces a non-zero exit code', noShell, async (t) => {
  const agent = await startTestAgent({ shellMode: 'allowlist', allowlist: ['exit '] }, { powershell: ps });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'exit 3');
  const done = await waitFor(agent, body.id, (j) => j.state === 'done');
  assert.equal(done.exitCode, 3);
});

test('allowlist match runs without asking', noShell, async (t) => {
  const agent = await startTestAgent(
    { shellMode: 'allowlist', allowlist: ['Write-Output allowed'] },
    { powershell: ps },
  );
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Write-Output allowed');
  assert.equal(body.state, 'running', 'an allowlisted command should not wait for approval');
  const done = await waitFor(agent, body.id, (j) => j.state === 'done');
  assert.match(done.output, /allowed/);
});

// Since D389 the command is not stopped at the cap: it runs to its end and the
// rest goes to the log. So 5,000 lines (~55 KB, far past 2 KB) rather than
// 100,000, which made PowerShell print for 5-8 s and pushed this file past the
// suite's 15 s per-file timeout under load.
test('output beyond the cap is truncated, and the command still runs to its end', noShell, async (t) => {
  const agent = await startTestAgent(
    { shellMode: 'allowlist', allowlist: ['1..'], maxOutputBytes: 2048 },
    { powershell: ps },
  );
  t.after(() => agent.close());

  const { body } = await exec(agent, '1..5000 | ForEach-Object { "line $_" }');
  const done = await waitFor(agent, body.id, (j) => j.state === 'done', 20_000);

  assert.equal(done.truncated, true);
  assert.ok(done.output.length <= 4096, `expected capped output, got ${done.output.length} bytes`);
});

test('a long-running command can be killed', noShell, async (t) => {
  const agent = await startTestAgent({ shellMode: 'allowlist', allowlist: ['Start-Sleep'] }, { powershell: ps });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Start-Sleep -Seconds 60');
  await new Promise((r) => setTimeout(r, 400));

  const killed = await agent.fetch(`/exec/${body.id}/kill`, { method: 'POST', headers: auth(agent) });
  assert.equal(killed.status, 200);

  const done = await waitFor(agent, body.id, (j) => j.state === 'done', 15_000);
  assert.equal(done.killed, true, 'killing must stop the whole process tree, not just signal the shell');
});

test('timeout kills a command that overruns', noShell, async (t) => {
  const agent = await startTestAgent(
    { shellMode: 'allowlist', allowlist: ['Start-Sleep'], commandTimeoutMs: 800 },
    { powershell: ps },
  );
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Start-Sleep -Seconds 60');
  const done = await waitFor(agent, body.id, (j) => j.state === 'done', 20_000);
  assert.equal(done.killed, true);

  // `killed` alone cannot say why. It is equally true when the user stops the
  // job and when the output cap is hit, so a caller reporting to a model has to
  // be able to tell a time limit from a fault in the script — those call for
  // opposite next moves.
  assert.equal(done.timedOut, true, 'the timeout must be distinguishable from any other kill');
  assert.equal(done.timeoutMs, 800);
});

test('a job stopped by the user is not reported as a timeout', noShell, async (t) => {
  const agent = await startTestAgent({ shellMode: 'allowlist', allowlist: ['Start-Sleep'] }, { powershell: ps });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Start-Sleep -Seconds 60');
  await new Promise((r) => setTimeout(r, 400));
  await agent.fetch(`/exec/${body.id}/kill`, { method: 'POST', headers: auth(agent) });

  const done = await waitFor(agent, body.id, (j) => j.state === 'done', 15_000);
  assert.equal(done.killed, true);
  assert.equal(done.timedOut, false, 'a deliberate stop is not the clock running out');
});

test('every decision and outcome reaches the audit log', noShell, async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { powershell: ps });
  t.after(() => agent.close());

  const { body } = await exec(agent, 'Write-Output audited');
  await agent.fetch(`/exec/${body.id}/decision`, {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ approved: true }),
  });
  await waitFor(agent, body.id, (j) => j.state === 'done');

  const lines = readFileSync(agent.ctx.audit.path, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((e) => e.id === body.id);

  const events = lines.map((l) => l.event);
  assert.deepEqual(events, ['requested', 'decided', 'finished']);
  assert.equal(lines[0].command, 'Write-Output audited', 'the exact command must be recorded');
  assert.equal(lines[0].origin, 'local', 'origin is what answers "who asked for this" after an incident');
  assert.equal(lines[1].approved, true);
  assert.equal(lines[2].exitCode, 0);
});

test('exec requires a token', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command: 'Write-Output hi' }),
  });
  assert.equal(res.status, 401);
});
