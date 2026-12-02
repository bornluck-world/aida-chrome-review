import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * D521: the start scripts give the agent at least a 4 GB heap. Node sizes its
 * own limit from the machine's memory (about 4 GB with 16 GB of RAM, 2 GB
 * with 8), so a smaller default is raised, a larger one kept, and a limit the
 * person set in NODE_OPTIONS left alone. Through NODE_OPTIONS, which the
 * supervisor's own child inherits.
 */
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const sh = read('../../cdp/start-aida.sh');
const ps1 = read('../../cdp/start-aida.ps1');

/** The POSIX script's decision, run in bash exactly as the script has it. */
function decide(heap, current) {
  const from = sh.indexOf('MIN_HEAP_MB=4096');
  const fn = sh.indexOf('agent_node_options() {');
  const end = sh.indexOf('\n}\n', fn) + 2;
  assert.ok(from >= 0 && fn > from, 'the limit and the function are in start-aida.sh');
  const body = `${sh.slice(from, end)}\nagent_node_options "$1" "$2"`;
  const out = execFileSync('bash', ['-c', body, 'heap', String(heap), current], { encoding: 'utf8' });
  const [options, said] = out.split('\n');
  return { options, said };
}

test('start-aida.sh raises a default under 4 GB, keeps a larger one, and never overrides NODE_OPTIONS', () => {
  assert.deepEqual(decide(2048, ''), { options: '--max-old-space-size=4096', said: 'heap limit raised to 4096 MB (default was 2048 MB)' });
  assert.deepEqual(decide(4095, '--enable-source-maps'), { options: '--enable-source-maps --max-old-space-size=4096', said: 'heap limit raised to 4096 MB (default was 4095 MB)' });
  assert.deepEqual(decide(4096, ''), { options: '', said: 'heap limit 4096 MB (default kept)' });
  assert.deepEqual(decide(8192, '--enable-source-maps'), { options: '--enable-source-maps', said: 'heap limit 8192 MB (default kept)' });
  assert.deepEqual(decide(2048, '--max-old-space-size=3000'), { options: '--max-old-space-size=3000', said: 'heap limit: NODE_OPTIONS sets it - kept' });
  assert.deepEqual(decide(2048, '--max_old_space_size=6000'), { options: '--max_old_space_size=6000', said: 'heap limit: NODE_OPTIONS sets it - kept' });
  // Node not answering reads as no default, so the floor applies.
  assert.equal(decide('', '').options, '--max-old-space-size=4096');
  assert.equal(decide('oops', '').options, '--max-old-space-size=4096');
});

test('start-aida.sh starts the agent with that NODE_OPTIONS, in the foreground and in the background', () => {
  const asked = sh.indexOf('heap_decided=$(agent_node_options "$heap_default" "${NODE_OPTIONS:-}")');
  assert.ok(asked > 0, 'the default is read and decided on');
  const starts = [...sh.matchAll(/exec env AIDA_PORT="\$AGENT_PORT" AIDA_RELAY_ENABLED="\$relay_flag" NODE_OPTIONS="\$AGENT_NODE_OPTIONS" \\\n\s+(?:nohup )?node agent\/src\/supervisor\.js/g)];
  assert.equal(starts.length, 2, 'both ways the agent starts carry it');
  for (const s of starts) assert.ok(s.index > asked, 'decided before the agent starts');
});

test('start-aida.ps1 makes the same decision, and sets it in the agent window before the supervisor', () => {
  const fn = ps1.slice(ps1.indexOf('function Get-AgentNodeOptions('), ps1.indexOf('\n}\n', ps1.indexOf('function Get-AgentNodeOptions(')) + 2);
  assert.match(ps1, /^\$MinHeapMb = 4096$/m);
  assert.match(fn, /if \(\$current -match '--max\[-_\]old\[-_\]space\[-_\]size'\) \{\n\s+return \[pscustomobject\]@\{ Options = \$null;/, 'a limit already set is kept');
  assert.match(fn, /if \(\$heapMb -lt \$MinHeapMb\) \{\n\s+\$options = \("\$current --max-old-space-size=\$MinHeapMb"\)\.Trim\(\)/, 'a smaller default is raised');
  assert.match(fn, /Said = "heap limit \$heapMb MB \(default kept\)"/);

  // Read from the agent's own node, then written into the window's command.
  const read = ps1.indexOf("$heapRead = Invoke-Node '-e' @(\"process.stdout.write(String(Math.round(require('v8').getHeapStatistics().heap_size_limit/1048576)))\")");
  const template = ps1.indexOf("$agentTemplate = @'");
  assert.ok(read > 0 && read < template, 'the default is read before the window is built');
  assert.match(ps1, /\$heapEnv = if \(\$heap\.Options\) \{ '\$env:NODE_OPTIONS = ''' \+ \$heap\.Options\.Replace\("'", "''"\) \+ ''';' \} else \{ '' \}/);
  const body = ps1.slice(template, ps1.indexOf("'@", template));
  assert.ok(body.indexOf('{3}') > 0 && body.indexOf('{3}') < body.indexOf('node agent/src/supervisor.js'), 'set before the supervisor starts');
  assert.match(ps1, /\$agentCmd = \$agentTemplate -f \$AgentPort, \$Root, \$relayEnv, \$heapEnv\n/);
});
