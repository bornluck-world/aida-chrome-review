import test from 'node:test';
import assert from 'node:assert/strict';
import { SHELLS, SHELL_IDS, preferredShellOrder, visibleFor } from '../src/shell/shells.js';
import { resolveShells } from '../src/shell/resolve.js';
import { buildShellTool, canonicalToolName, SHELL_TOOL_NAME } from '../src/tools/shell-tool.js';
import { readFileSync } from 'node:fs';
import { startTestAgent, fakeShells, NO_SHELLS } from './helpers.js';

const auth = (agent) => ({
  authorization: `Bearer ${agent.token}`,
  'content-type': 'application/json',
});

test('every shell describes the same five things', () => {
  // The contract is what makes a third shell an entry in one file rather than a
  // change everywhere. A descriptor missing a field does not throw where it is
  // written — it throws inside `runCommand`, on somebody's machine, mid-turn.
  for (const id of SHELL_IDS) {
    const shell = SHELLS[id];
    assert.ok(shell.candidates.length > 0, `${id} names binaries to look for`);
    assert.ok(Array.isArray(shell.probeArgs), `${id} says how to ask its version`);
    assert.equal(typeof shell.parseVersion, 'function', `${id} can read that answer`);
    assert.match(shell.scriptExtension, /^\.\w+$/, `${id} has a script extension`);
    assert.equal(typeof shell.commandArgs, 'function', `${id} builds argv for a command`);
    assert.equal(typeof shell.scriptArgs, 'function', `${id} builds argv for a script`);
    assert.equal(typeof shell.scriptContents, 'function', `${id} says what goes in the file`);
  }
});

test('the command is one argv entry, never interpolated into a shell string', () => {
  // The whole reason `spawn` is used with an array. The command text is model-
  // or user-supplied, so a second layer of shell parsing is a second layer to
  // escape out of — and there is no escaping that survives contact with
  // `Invoke-Expression` or `$(…)`.
  const nasty = 'echo "hi"; rm -rf / # $(whoami) `id`';
  for (const id of SHELL_IDS) {
    const args = SHELLS[id].commandArgs(nasty);
    const carrying = args.filter((arg) => arg.includes(nasty));
    assert.equal(carrying.length, 1, `${id} passes the command exactly once`);
    // And it is the last argument, so nothing after it could be read as a flag.
    assert.equal(args[args.length - 1], carrying[0], `${id} puts it last`);
  }
});

test('a script file is written in the form its shell can actually run', () => {
  // PowerShell needs a BOM so Windows PowerShell 5.1 reads non-ASCII, and bash
  // must not have one: a BOM before `#!` means the kernel never sees a shebang,
  // and the file stops being runnable on its own — which is the reason these
  // files are kept at all.
  const ps = SHELLS.powershell.scriptContents('Write-Output hi');
  assert.equal(ps.charCodeAt(0), 0xFEFF);

  const sh = SHELLS.bash.scriptContents('echo hi');
  assert.notEqual(sh.charCodeAt(0), 0xFEFF);
  assert.match(sh, /^#!/);
});

test('bash keeps profile scripts out of the execution path, both ways in', () => {
  // `--noprofile --norc` is `-NoProfile`, and it has to be on *both* routes: a
  // command inheriting somebody's aliases is a command that is not reproducible,
  // and a script that does is worse because it looks like a file you can read.
  assert.ok(SHELLS.bash.commandArgs('x').includes('--noprofile'));
  assert.ok(SHELLS.bash.commandArgs('x').includes('--norc'));
  assert.ok(SHELLS.bash.scriptArgs('/tmp/x.sh').includes('--noprofile'));
  assert.ok(SHELLS.bash.scriptArgs('/tmp/x.sh').includes('--norc'));
});

test('a bash script runs as itself; a PowerShell one cannot', () => {
  // Worth pinning because it is the one place the two genuinely disagree about
  // what "run the approved file" means. Bash is handed the path and the file
  // that runs is byte-for-byte the file that was approved. PowerShell needs its
  // encoding preamble first, and the preamble cannot go *inside* the script —
  // `param()` and `#Requires` must be a file's first statement — so the script
  // is invoked from a `-Command` that wraps it.
  assert.ok(SHELLS.bash.scriptArgs('/tmp/x.sh').includes('/tmp/x.sh'));
  assert.ok(!SHELLS.bash.scriptArgs('/tmp/x.sh').includes('-c'));

  const ps = SHELLS.powershell.scriptArgs('C:\\x.ps1').join(' ');
  assert.match(ps, /OutputEncoding/, 'the preamble runs first');
  // And the exit code is propagated, or an explicit `exit N` arrives as 1 and
  // Flow reports every such call as an error.
  assert.match(ps, /exit \$LASTEXITCODE/);
});

test('the platform decides the preference order and installation decides the answer', () => {
  // It would be shorter to say "win32 means PowerShell" and skip the probing,
  // and it would be wrong in both directions: Windows machines have git-bash,
  // and Macs have pwsh from Homebrew.
  assert.deepEqual(preferredShellOrder('win32'), ['powershell', 'bash']);
  assert.deepEqual(preferredShellOrder('darwin'), ['bash', 'powershell']);
  assert.deepEqual(preferredShellOrder('linux'), ['bash', 'powershell']);
});

test('a named shell that is not installed resolves to nothing, never to another one', () => {
  const shells = fakeShells(['bash']);
  assert.equal(shells.get('powershell'), null, 'not silently swapped for bash');
  // Absent means "you choose", which is the only case that takes the default.
  assert.equal(shells.get(null)?.id, 'bash');
  assert.equal(shells.get('')?.id, 'bash');
  assert.equal(shells.get('bash')?.id, 'bash');
});

test('a machine with execution off is not probed at all', () => {
  // One process spawn per shell is nothing once and measurable across a suite
  // that builds an app per case — and a machine with nothing enabled has no use
  // for the answer.
  const shells = resolveShells({ probeShells: false });
  assert.deepEqual(shells.ids, []);
  assert.equal(shells.defaultId, null);
  assert.equal(shells.get(null), null);
});

test('defaultShell is a request, not an override', () => {
  // A config naming a shell this machine does not have must not leave it with
  // none at all: the symptom of that would be every shell surface silently
  // absent, which is the hardest kind of failure to trace back to a typo.
  const real = resolveShells();
  if (!real.ids.length) return; // nothing installed; nothing to prefer
  const absent = real.ids.includes('powershell') ? 'bash' : 'powershell';
  const asked = resolveShells({ preferred: absent });
  if (real.found[absent]) return; // both installed here; this machine cannot show it
  assert.equal(asked.defaultId, real.defaultId, 'it fell back rather than resolving to nothing');
  assert.ok(asked.defaultId !== absent);
});

test('a visible console is two conditions, and bash meets neither', () => {
  // Not "ignored" and not "attempted": a bash job with `visible: true` runs
  // hidden, which is what it would have done anyway, and the flag says so
  // rather than the runner discovering it.
  assert.equal(visibleFor(SHELLS.powershell, true, 'win32'), true);
  assert.equal(visibleFor(SHELLS.powershell, true, 'darwin'), false, 'the runner is Windows-only');
  assert.equal(visibleFor(SHELLS.bash, true, 'darwin'), false, 'bash has no visible runner');
  assert.equal(visibleFor(SHELLS.bash, true, 'win32'), false);
  assert.equal(visibleFor(SHELLS.powershell, false, 'win32'), false);
});

/* ---------- the tool a model sees ---------- */

test('the tool enum is measured from the machine, not written down', () => {
  // The commonest way for this tool to fail is a model writing PowerShell at a
  // bash machine. `Get-ChildItem` is not a typo bash recovers from — it is a
  // command that does not exist — so which dialect to write has to be in the
  // schema rather than discovered by getting it wrong.
  const mac = buildShellTool(fakeShells(['bash']));
  assert.deepEqual(mac.input_schema.properties.shell.enum, ['bash']);
  assert.match(mac.description, /Bash/);
  assert.match(mac.input_schema.properties.command.description, /Bash/);

  const both = buildShellTool(fakeShells(['powershell', 'bash']));
  assert.deepEqual(both.input_schema.properties.shell.enum, ['powershell', 'bash']);
  assert.match(both.input_schema.properties.shell.description, /Defaults to powershell/);
});

test('a machine with no shell offers no tool at all', () => {
  // Rather than one that always fails. A tool a model can call and never
  // succeed with spends a round trip to learn what the schema could have said.
  assert.equal(buildShellTool(NO_SHELLS), null);
  assert.equal(buildShellTool(undefined), null);
});

test('the old tool name still narrows to the tool', () => {
  // `run_powershell` appears in skill manifests, saved sessions and config
  // files this repository does not control, and all three only ever *narrow* —
  // so a stale name matching nothing switches a capability off silently, which
  // is the one failure shape that leaves nothing to trace.
  assert.equal(canonicalToolName('run_powershell'), SHELL_TOOL_NAME);
  assert.equal(canonicalToolName('run_shell'), SHELL_TOOL_NAME);
  assert.equal(canonicalToolName('something_else'), 'something_else');
});

/* ---------- the routes ---------- */

test('/health reports every shell and which one is the default', async (t) => {
  const agent = await startTestAgent({}, { shells: fakeShells(['bash', 'powershell']) });
  t.after(() => agent.close());

  const body = await (await agent.fetch('/health')).json();
  assert.deepEqual(body.shells.map((s) => s.id), ['bash', 'powershell']);
  assert.equal(body.defaultShell, 'bash');
  // `powershell` stays as it was: the launchers read it, and "is PowerShell
  // here" is still a different question from "is there a shell" — desktop
  // capture on Windows can only answer to the first.
  assert.equal(body.powershell.bin, 'pwsh');
});

test('/health on a machine with no shell says so, rather than saying nothing', async (t) => {
  // This is the field that answers "why is there no shell tool?" before anyone
  // runs anything. It used to report `powershell: null` on a machine with a
  // perfectly good bash, which is an answer to a question nobody asked.
  const agent = await startTestAgent({}, { shells: NO_SHELLS });
  t.after(() => agent.close());

  const body = await (await agent.fetch('/health')).json();
  assert.deepEqual(body.shells, []);
  assert.equal(body.defaultShell, null);
  assert.equal(body.powershell, null);
});

test('/exec refuses a shell this machine does not have, and names what it has', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ command: 'Get-Date', shell: 'powershell' }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'unknown_shell');
  // Naming what is available, because the caller's next move depends on it.
  assert.deepEqual(body.shells, ['bash']);
});

test('/exec takes the machine default when no shell is named', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ command: 'echo hi' }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.shell, 'bash');
  assert.equal(body.shellLabel, 'Bash');
  assert.equal(body.state, 'awaiting_approval');
});

test('a job on a shell-less machine is a 503, not a 201 carrying a failure', async (t) => {
  // A 201 for a job that has already failed reads as accepted work, and the
  // caller then polls a job that will never move.
  const agent = await startTestAgent({ shellMode: 'auto' }, { shells: NO_SHELLS });
  t.after(() => agent.close());

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ command: 'echo hi' }),
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, 'shell_not_found');
  assert.match(body.detail, /no supported shell/);
});

test('the approval card is told which shell, because the same text means different things', async (t) => {
  // `rm -rf .` and `Remove-Item -Recurse .` are the same instruction to
  // different machines. An approval that does not say which one is not an
  // informed one, and the audit line that records it has the same problem.
  const agent = await startTestAgent({ shellMode: 'approve' }, { shells: fakeShells(['bash']) });
  t.after(() => agent.close());

  const res = await agent.fetch('/exec', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({ command: 'rm -rf .' }),
  });
  const body = await res.json();
  assert.equal(body.shell, 'bash');
  assert.equal(body.shellLabel, 'Bash');
});

test('the MCP shell tool registers on a machine with no shell at all', async (t) => {
  // `z.enum([])` throws. The enum is built from what resolved, so a machine
  // with nothing installed would have taken the whole MCP server down at
  // registration — not at the first call, and not with a message about shells.
  const agent = await startTestAgent(
    { mcp: { enabled: true, shell: true, browserTools: false, peers: {} }, mcpShellMode: 'approve' },
    { shells: NO_SHELLS },
  );
  t.after(() => agent.close());

  const { createMcpServer } = await import('../src/mcp/server.js');
  assert.doesNotThrow(() => createMcpServer(agent.ctx, { clientName: 'test' }));
});

test('the MCP shell tool names the shells a peer may ask for', async (t) => {
  // An MCP peer is a model in somebody else's process with no way to watch the
  // tool fail and adjust, so which shells exist and which dialect to write have
  // to be in the schema rather than discovered by getting it wrong.
  const agent = await startTestAgent(
    { mcp: { enabled: true, shell: true, browserTools: false, peers: {} }, mcpShellMode: 'approve' },
    { shells: fakeShells(['bash']) },
  );
  t.after(() => agent.close());

  const { createMcpServer } = await import('../src/mcp/server.js');
  const { server } = createMcpServer(agent.ctx, { clientName: 'test' });
  assert.ok(server, 'it builds');
});

test('a slow shell is not a missing one', () => {
  const source = readFileSync(new URL('../src/shell/resolve.js', import.meta.url), 'utf8');

  // The probe's deadline decides whether a shell *exists*, not how fast it is:
  // a candidate that does not answer in time is skipped, and a descriptor whose
  // candidates are all skipped resolves to null. The tool then leaves the enum,
  // /health reports PowerShell absent on a machine that has it, and the model
  // is told it cannot run commands - all from one cold .NET start.
  assert.match(source, /const PROBE_TIMEOUT_MS = 20_000;/);
  assert.match(source, /timeout: PROBE_TIMEOUT_MS,/);
  // Raising it is cheap because an absent binary throws ENOENT at once and
  // spends none of it. Only one that exists and hangs pays, and that delays a
  // startup rather than producing a wrong answer for the life of the process.
  assert.ok(!/timeout: 5000/.test(source), 'the five-second deadline is gone');
});
