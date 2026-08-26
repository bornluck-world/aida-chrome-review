import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const launcher = readFileSync(new URL('../../cdp/start-aida.sh', import.meta.url), 'utf8');

/**
 * The pairing code, which the bash launcher could not show.
 *
 * The agent generates it in memory with a ten-minute window and never writes it
 * to a file of its own, so its startup banner is the only place it appears —
 * and this launcher detaches the agent into a log rather than giving it a
 * console ([D161](../../SUMMARIZE.md#d161)). Windows shows the code because the
 * agent gets a window there; here the one thing you need at that moment was the
 * one thing you could not see.
 *
 * Unlike the PowerShell launcher, this one can be **run** from a test: the two
 * functions are lifted out and executed against fixture logs, which is the
 * `page-submit.test.js` shape rather than a source-string assertion
 * ([D139](../../SUMMARIZE.md#d139)).
 */
function lift(names) {
  return [].concat(names).map((name) => {
    const from = launcher.indexOf(`${name}() {`);
    assert.ok(from > 0, `${name} is not in start-aida.sh under that name`);
    return launcher.slice(from, launcher.indexOf('\n}\n', from) + 2);
  }).join('\n');
}

/** Run the lifted functions against a log, the way step 1 does. */
function run(script, { log, port = 8787 }) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-pair-'));
  const file = join(dir, 'agent.log');
  writeFileSync(file, log, 'utf8');
  try {
    return execFileSync('bash', ['-c', `
      set -uo pipefail
      AGENT_LOG=${JSON.stringify(file)}
      AGENT_PORT=${port}
      ${lift(['read_pair_code'])}
      ${script}
    `], { encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The banner as `index.js` prints it, which is the only format there is. */
const banner = (port, code) => `
  AIDA agent 0.0.1
  http://127.0.0.1:${port}   state: /home/x/.aida
  shell: auto

  Not paired yet. Open the AIDA extension options and enter:

      ${code}

  Code expires in 10 minutes. Restart the agent for a new one.

{"ts":"2026-08-22T08:00:00.000Z","level":"info","msg":"listening","host":"127.0.0.1","port":${port}}
`;

const noBash = (t) => {
  try {
    execFileSync('bash', ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    // Named rather than returned from: a tick that asserted nothing is the
    // shape this repository spends its effort removing.
    t.skip('no bash on this machine');
    return true;
  }
};

test('the code is read out of the banner the agent just printed', (t) => {
  if (noBash(t)) return;
  assert.equal(run('read_pair_code 0', { log: banner(8787, '2Z6S59CY') }), '2Z6S59CY');
});

test('an already-paired agent reports the code from its own line', (t) => {
  if (noBash(t)) return;
  const log = `
  AIDA agent 0.0.1
  http://127.0.0.1:8787   state: /home/x/.aida

  paired with 2 front-end(s)
  Pairing code (if you need to re-pair): QWERTY78
`;
  assert.equal(run('read_pair_code 0', { log }), 'QWERTY78');
});

test('an eight-letter word in the log is not a pairing code', (t) => {
  if (noBash(t)) return;
  // The first version matched "one field of eight uppercase characters", and
  // printed `REQUIRED` out of a log as a pairing code. So the bare code is only
  // taken after the banner has said `and enter:`, and the alphabet is checked —
  // the generator omits I, L, O and U, which is also why no English word can be
  // a code.
  const log = [
    '{"ts":"2026-08-22T08:00:00.000Z","level":"info","msg":"listening"}',
    '  compute: CPU only   also available: false',
    '  REQUIRED',
    '  ABSOLUTE',
    '',
  ].join('\n');
  assert.equal(run('read_pair_code 0', { log }), '');
});

test('a code from an earlier run is not reported as this one', (t) => {
  if (noBash(t)) return;
  // The log is appended across runs and the supervisor restarts on a crash, so
  // "the last code in the file" is not this agent's. Step 1 records the size
  // the log had before it started and reads only what came after.
  const old = banner(8787, 'AAAA1111');
  const log = old + banner(8787, 'BBBB2222');
  assert.equal(run('read_pair_code 0', { log }), 'BBBB2222', 'the newest, reading the whole file');
  assert.equal(
    run(`read_pair_code ${old.length}`, { log }),
    'BBBB2222',
    'and the same one when reading only this run',
  );
  assert.equal(
    run(`read_pair_code ${(old + banner(8787, 'BBBB2222')).length}`, { log }),
    '',
    'nothing at all once this run has printed no banner yet',
  );
});

test('a banner for another port is not this agent\'s', (t) => {
  if (noBash(t)) return;
  // Found live: an agent up on 8787 with an expired window, and the newest
  // banner in its log announcing 8788 — a test agent long dead. Reading "the
  // last code in the file" would have printed it as a confident wrong answer,
  // and it is the newer of the two, so an offset alone does not save you.
  const log = banner(8787, 'AAAA1111') + banner(8788, 'BBBB2222');
  assert.equal(run('read_pair_code 0', { log, port: 8787 }), 'AAAA1111');
  assert.equal(run('read_pair_code 0', { log, port: 8788 }), 'BBBB2222');

  // And nothing at all when this port has never been announced here, which is
  // what an agent started outside this script looks like. The launcher says so
  // rather than leaving a blank where a code should be.
  assert.equal(run('read_pair_code 0', { log: banner(9999, 'CCCC3333'), port: 8787 }), '');
});

test('step 1 prints the code, and says what to do when it cannot', (t) => {
  if (noBash(t)) return;
  // The lifted functions are the mechanism; this is that the launcher actually
  // uses them at the moment the user is waiting.
  const step = launcher.slice(launcher.indexOf('step 1 '), launcher.indexOf('step 2 '));
  assert.match(step, /PAIR_CODE=\$\(read_pair_code "\$log_from"\)/, 'the fresh-start path');
  assert.match(step, /Pairing code: /);
  assert.match(step, /log_from=\$\(wc -c <"\$AGENT_LOG"/, 'bounded to this run');
  // The already-running path is the second run of this script - the one where
  // nothing starts and nothing used to print.
  assert.match(step, /Already listening on \$AGENT_PORT/);
  assert.match(step, /PAIR_CODE=\$\(read_pair_code 0\)/);
  assert.match(step, /the pairing window is '\$status'/);
  // Never a blank where a code should be.
  assert.match(step, /could not read the pairing code from the log/);
});
