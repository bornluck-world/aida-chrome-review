import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  parseDuration,
  resolveMitmdump,
  chromeFlagsFor,
  launchCommand,
  captureDir,
  mitmArgs,
  redactLine,
  writeState,
  readState,
  findCapture,
  isExpired,
  waitForListener,
  REDACTED_HEADERS,
} from '../../proxy/capture.mjs';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-capture-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a duration is read the way a person writes one, and zero is refused', () => {
  assert.equal(parseDuration('10m'), 600_000);
  assert.equal(parseDuration('90s'), 90_000);
  assert.equal(parseDuration('2h'), 7_200_000);
  assert.equal(parseDuration('45'), 45_000, 'a bare number is seconds');
  // A capture with no duration restores the browser before anything is
  // recorded, which reads as the tool being broken rather than the argument.
  assert.throws(() => parseDuration('0'), /no duration/);
  assert.throws(() => parseDuration('soon'), /bad duration/);
});

test('an installed mitmproxy is used before one is installed', () => {
  // A machine that has mitmproxy has a version its owner chose; installing a
  // second copy beside it is helpfulness nobody asked for.
  assert.deepEqual(
    resolveMitmdump({ onPath: () => 'C:/tools/mitmdump.exe', exists: () => false }),
    { bin: 'C:/tools/mitmdump.exe', source: 'path' },
  );

  const venv = join(tmpdir(), 'venv');
  const inVenv = resolveMitmdump({ onPath: () => null, venv, exists: () => true });
  assert.equal(inVenv.source, 'venv');
  assert.match(inVenv.bin, /mitmdump(\.exe)?$/);
  assert.ok(inVenv.bin.startsWith(venv), 'the fallback is the repo venv, not somewhere else');

  // Nothing found is reported rather than installed here: creating the venv is
  // the one step that reaches the network, so it never happens in a resolver.
  assert.equal(resolveMitmdump({ onPath: () => null, venv, exists: () => false }).source, 'missing');
});

test('a captured browser is told to use the proxy, and a restored one is not', () => {
  const flags = chromeFlagsFor({ listen: 18_889 });
  assert.deepEqual(flags, ['--proxy-server=127.0.0.1:18889', '--ignore-certificate-errors']);

  const capturing = launchCommand({ port: 19_223, chromeArgs: flags });
  const joined = capturing.args.join(' ');
  assert.match(joined, /start-aida-19223/, 'through the repository launcher, not a hand-rolled Chrome');
  assert.match(joined, /--proxy-server=127\.0\.0\.1:18889/);
  assert.match(joined, /--ignore-certificate-errors/);

  // The restore is the same command without the flags. If it ever carried them,
  // `stop` would hand back a browser that is still proxied and still trusting
  // any certificate — the failure this whole file is careful about.
  const restoring = launchCommand({ port: 19_223 });
  const back = restoring.args.join(' ');
  assert.doesNotMatch(back, /--proxy-server/);
  assert.doesNotMatch(back, /--ignore-certificate-errors/);
  assert.doesNotMatch(back, /ChromeArgs|chrome-args/, 'and no empty pass-through either');
  assert.match(back, /start-aida-19223/);
});

test('everything is recorded unless redaction is asked for, and then no raw file is written', () => {
  const full = mitmArgs({ dir: join('caps', 'one'), listen: 18_889 });
  const line = full.join(' ');
  assert.ok(full.includes('-w'), 'the complete record is the point');
  assert.ok(line.includes('flow_detail=3'), 'and a readable one beside it');
  assert.ok(line.includes('confdir='), 'the CA is per-capture, so it dies with the capture');
  assert.ok(line.includes('--listen-host 127.0.0.1'), 'loopback only');

  // A raw flow file cannot be redacted without an addon running inside
  // mitmproxy, and a half-redacted file is worse than an honest one: it invites
  // being shared.
  assert.ok(!mitmArgs({ dir: 'caps', redact: true }).includes('-w'));
});

test('redaction masks the four ways a credential travels, and nothing else', () => {
  for (const header of REDACTED_HEADERS) {
    assert.equal(redactLine(`    ${header}: sk-ant-oat01-secret`), `    ${header}: <redacted>`);
    assert.equal(redactLine(`${header.toUpperCase()}: Bearer x`), `${header.toUpperCase()}: <redacted>`);
  }
  // The point of a capture is the part nobody predicted, so a line that is not
  // one of the four arrives exactly as it was sent.
  const ua = '    user-agent: claude-cli/2.1.267 (external, sdk-cli)';
  assert.equal(redactLine(ua), ua);
  assert.equal(redactLine('  x-authorization-scheme: none'), '  x-authorization-scheme: none');
});

test('a capture writes under the directory it was given and nowhere else', () => {
  withDir((dir) => {
    const made = captureDir({ out: dir, at: new Date('2026-09-16T08:30:00Z') });
    assert.ok(made.startsWith(dir), 'inside the conversation workdir');
    assert.match(made, /capture-20260916-083000$/, 'named for when it started');
  });
});

test('the running capture is found by looking, so stop works from another conversation', () => {
  withDir((dir) => {
    // Three captures: one already stopped, the live one, and one for the other
    // browser. Leaving a browser proxied because `stop` was typed in a
    // different conversation is exactly the failure this avoids.
    const make = (name, state) => {
      const at = join(dir, name);
      mkdirSync(at, { recursive: true });
      writeState(at, state);
      return at;
    };
    make('capture-a', { port: 19222, startedAt: 1, stoppedAt: 2, listen: 18889 });
    const live = make('capture-b', { port: 19222, startedAt: 10, stoppedAt: null, listen: 18889 });
    make('capture-c', { port: 19223, startedAt: 11, stoppedAt: null, listen: 18890 });

    assert.equal(findCapture({ out: dir, port: 19222 }).dir, live, 'the live one, not the stopped one');
    assert.equal(findCapture({ out: dir, port: 19223 }).state.listen, 18890);
    assert.equal(findCapture({ out: dir }).state.startedAt, 11, 'with no port named, the newest live one');
    assert.equal(findCapture({ out: dir, port: 19999 }), null, 'a browser with no capture is not invented');
    assert.equal(findCapture({ out: join(dir, 'nothing-here') }), null, 'a missing directory is not an error');
  });
});

test('the restore command is written down, so a person can finish it by hand', () => {
  withDir((dir) => {
    // The agent can die holding a capture. What is on disk has to be enough to
    // put the browser back without it, so the command is recorded rather than
    // reconstructed from whatever is still running.
    const state = writeState(dir, {
      port: 19222,
      listen: 18889,
      startedAt: Date.now(),
      stoppedAt: null,
      restore: launchCommand({ port: 19222 }).args.join(' '),
    });
    const read = readState(dir);
    assert.deepEqual(read, state);
    assert.match(read.restore, /start-aida-19222/);
    assert.doesNotMatch(read.restore, /--proxy-server/);

    // A half-written file costs the reading, not the run: `stop` falls back to
    // finding the capture rather than throwing on a parse error.
    writeFileSync(join(dir, 'state.json'), '{ not json');
    assert.equal(readState(dir), null);
  });
});

test('the launchers accept the flags a capture has to add', () => {
  // The helper builds `-ChromeArgs` / `--chrome-args` and hands it to the
  // repository launcher. If a launcher stops accepting it, Chrome starts with
  // no proxy and the capture records nothing — while the browser looks fine and
  // the log stays empty, which reads as mitmproxy being broken.
  const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');

  for (const script of ['cdp/start-chrome-cdp.ps1', 'cdp/start-aida.ps1', 'start-aida-19222.ps1', 'start-aida-19223.ps1']) {
    assert.match(read(script), /\$ChromeArgs/, `${script} takes the pass-through`);
  }
  // Appended to Chrome's own argument list, not merely accepted and dropped.
  assert.match(read('cdp/start-chrome-cdp.ps1'), /\$ArgList \+= \(\$ChromeArgs -split/);
  assert.match(read('cdp/start-aida.ps1'), /\$launch \+= @\('-ChromeArgs', \$ChromeArgs\)/);

  const sh = read('cdp/start-aida.sh');
  assert.match(sh, /--chrome-args\) CHROME_EXTRA_ARGS=/, 'the shell launcher takes it too');
  assert.match(sh, /ARGS\+=\("\$\{extra_args\[@\]\}"\)/, 'and appends it');
});

test('readiness is a connection opening, not a request being answered', async () => {
  /*
   * Found by running it. The first live start probed the proxy port with
   * `GET /json/version`, the way the CDP port is probed — and mitmproxy
   * answered "Request destination unknown", because a proxy is not a web server
   * and that is not a URL it can forward. The check never passed, the start
   * failed, and the proxy it had already spawned was left holding the port.
   */
  const { createServer } = await import('node:net');
  const server = createServer(() => {});
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address();
  try {
    assert.equal(await waitForListener(port, { timeoutMs: 2_000 }), true);
  } finally {
    await new Promise((done) => server.close(done));
  }
  // And a port with nothing on it gives up rather than hanging.
  assert.equal(await waitForListener(port, { timeoutMs: 300 }), false);
});

test('a capture past its deadline is expired; one without a deadline is not', () => {
  const now = 1_000_000;
  assert.equal(isExpired({ deadline: now - 1, stoppedAt: null }, now), true);
  assert.equal(isExpired({ deadline: now + 1, stoppedAt: null }, now), false);
  assert.equal(isExpired({ deadline: now - 1, stoppedAt: now - 5 }, now), false, 'already stopped');
  // An older state file must not restart a browser out from under someone
  // because it happens to lack the field.
  assert.equal(isExpired({ stoppedAt: null }, now), false);
  assert.equal(isExpired(null, now), false);
});

test('the launcher is waited for, not detached from', () => {
  // Detaching looked right and did nothing: a shell that runs its children in a
  // job object took the launcher down with the process that spawned it, and the
  // browser never started while the log stayed empty. What survives is what the
  // launcher itself starts.
  const source = readFileSync(new URL('../../proxy/capture.mjs', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('async function relaunch('));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.doesNotMatch(body, /detached: true/, 'the launcher is not detached');
  assert.match(body, /await new Promise/, 'and it is waited for');
  assert.match(body, /launcher\.log/, 'with its output kept beside the capture');
});
