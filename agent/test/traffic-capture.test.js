import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  parseDuration,
  resolveMitmdump,
  mitmArgs,
  caInstallCommand,
  caRemoveCommand,
  caCertPath,
  parseSystemProxy,
  systemProxyCommands,
  captureDir,
  writeState,
  readState,
  findCapture,
  isExpired,
  waitForListener,
  redactLine,
  caPemPath,
  PASSTHROUGH_ADDON,
  trustBundle,
  trustEnv,
  envLines,
  coveredByCapture,
  shellLine,
  passedThrough,
  CA_SUBJECT,
  PROXY_KEY,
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
  // A capture with no duration would undo itself before anything was recorded,
  // which reads as the tool being broken rather than the argument.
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
  assert.ok(inVenv.bin.startsWith(venv), 'the fallback is the repo venv, not somewhere else');

  // Nothing found is reported rather than installed here: creating the venv is
  // the one step that reaches the network, so it never happens in a resolver.
  assert.equal(resolveMitmdump({ onPath: () => null, venv, exists: () => false }).source, 'missing');
});

test('capture is local redirect: every process by default, named ones on request', () => {
  /*
   * This is what makes the tool general. An earlier design could only capture
   * AIDA's own browsers, by restarting one with `--proxy-server` — a launch
   * flag, so a running program could never be captured as it stood. Local mode
   * takes traffic out of the socket layer instead: nothing is restarted and no
   * setting is written.
   */
  const everything = mitmArgs({ dir: 'd' });
  assert.equal(everything[0], '--mode');
  assert.equal(everything[1], 'local', 'no process filter is every process');

  const named = mitmArgs({ dir: 'd', apps: ['Code.exe', 'chrome.exe'] });
  assert.equal(named[1], 'local:Code.exe,chrome.exe', 'repeatable, and passed as one list');

  // Local redirection listens nowhere — that is why nothing has to be
  // reconfigured to be captured — so there are no listener arguments at all
  // unless a listening proxy is asked for.
  const line = everything.join(' ');
  assert.ok(!line.includes('--listen-port'), 'no listener without --system');
  assert.ok(!line.includes('regular@'));
});

test('--system adds a listening proxy, because a redirector has no port to point at', () => {
  // The Windows proxy setting names an address, so with `--system` there has to
  // be one: a regular proxy beside the redirector, for the programs that obey
  // that setting and are not reached by name.
  const args = mitmArgs({ dir: 'd', system: true, listen: 18_889 });
  const modes = args.filter((a, i) => args[i - 1] === '--mode');
  assert.deepEqual(modes, ['local', 'regular@18889']);
});

test('every capture uses one certificate authority, not one of its own', () => {
  /*
   * Found by running it. A per-capture CA is wrong in a way only the second
   * capture shows: the trust store is keyed by subject and every mitmproxy CA
   * is called `mitmproxy`, so the second one installed a different certificate
   * under the same name, TLS failed with an SSL error, and a stale CA from a
   * capture nobody stopped sat in the store beside it. One CA makes trusting
   * and untrusting idempotent.
   */
  const one = mitmArgs({ dir: 'capture-a' }).join(' ');
  const two = mitmArgs({ dir: 'capture-b' }).join(' ');
  const confdir = (line) => /confdir=(\S+)/.exec(line)[1];
  assert.equal(confdir(one), confdir(two), 'the same authority for both');
  assert.ok(!confdir(one).includes('capture-a'), 'and not inside either capture');
  assert.equal(caCertPath(), join(confdir(one), 'mitmproxy-ca-cert.cer'));
});

test('a host filter narrows a capture of everything, and is off unless asked for', () => {
  assert.ok(!mitmArgs({ dir: 'd' }).includes('--allow-hosts'), 'no filter by default');
  const narrowed = mitmArgs({ dir: 'd', hosts: 'anthropic\\.com' });
  const at = narrowed.indexOf('--allow-hosts');
  assert.ok(at > -1);
  assert.equal(narrowed[at + 1], 'anthropic\\.com');
});

test('a host whose client refuses the certificate is passed through, unless asked not to', () => {
  /*
   * A program with its own trust store, or a pinned certificate, refuses the
   * interception certificate — and without the addon, every call it makes fails
   * until the capture stops. Measured: the first fetch from an untrusting Node
   * failed and the next two answered 200.
   */
  const args = mitmArgs({ dir: 'cap' });
  const script = args.indexOf('-s');
  assert.ok(script > -1, 'on by default');
  assert.equal(args[script + 1], PASSTHROUGH_ADDON);
  assert.ok(args.includes(`aida_passthrough=${join('cap', 'passthrough.txt')}`), 'the hosts are listed inside the capture');

  // The option the addon registers and the one set here are one contract,
  // spelled in two languages.
  const addon = readFileSync(PASSTHROUGH_ADDON, 'utf8');
  assert.match(addon, /"aida_passthrough"/);
  assert.match(addon, /def tls_failed_client/);
  assert.match(addon, /ignore_connection = True/);

  const strict = mitmArgs({ dir: 'cap', passthrough: false }).join(' ');
  assert.ok(!strict.includes('passthrough'), '--no-passthrough loads no addon');
});

test('hosts can be skipped from the first connection, but not while others are named', () => {
  const args = mitmArgs({ dir: 'd', skip: 'bank\\.example' });
  assert.equal(args[args.indexOf('--ignore-hosts') + 1], 'bank\\.example');
  assert.ok(!mitmArgs({ dir: 'd' }).includes('--ignore-hosts'), 'nothing skipped by default');
  // mitmproxy refuses the pair, and says so only in a log nobody reads.
  assert.throws(() => mitmArgs({ dir: 'd', hosts: 'a', skip: 'b' }), /cannot be combined/);
});

test('passed-through hosts are read back once each, and a capture with none has none', () => {
  withDir((dir) => {
    assert.deepEqual(passedThrough(dir), []);
    writeFileSync(join(dir, 'passthrough.txt'), 'example.com\r\napi.example\nexample.com\n');
    assert.deepEqual(passedThrough(dir), ['example.com', 'api.example']);
  });
});

test('a relaunched program trusts the capture and every public root besides', () => {
  /*
   * SSL_CERT_FILE and friends replace a trust store rather than adding to it.
   * Pointed at the authority alone, the program would trust nothing else, so a
   * passed-through host — and everything after stop — would fail in the very
   * program this is for.
   */
  const ca = '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n';
  const roots = ['-----BEGIN CERTIFICATE-----\nR1\n-----END CERTIFICATE-----', '-----BEGIN CERTIFICATE-----\nR2\n-----END CERTIFICATE-----'];
  const bundle = trustBundle(ca, roots);
  assert.equal(bundle.match(/BEGIN CERTIFICATE/g).length, 3);
  assert.ok(bundle.includes('R1') && bundle.includes('R2') && bundle.includes('CA'));
  assert.ok(trustBundle(ca).match(/BEGIN CERTIFICATE/g).length > 100, "Node's own roots by default");

  const env = trustEnv({ caPem: 'ca.pem', bundle: 'bundle.pem' });
  assert.equal(env.NODE_EXTRA_CA_CERTS, 'ca.pem', 'Node adds, so it takes the authority alone');
  for (const name of ['SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'GIT_SSL_CAINFO']) {
    assert.equal(env[name], 'bundle.pem', `${name} replaces, so it takes the bundle`);
  }
  // mitmproxy-ca.pem beside it holds the private key.
  assert.match(caPemPath(), /mitmproxy-ca-cert\.pem$/);
});

test('the variables are written so each shell reads the path back unchanged', () => {
  const lines = envLines({ SSL_CERT_FILE: "C:\\it's here\\b.pem" });
  assert.deepEqual(lines.powershell, ["$env:SSL_CERT_FILE = 'C:\\it''s here\\b.pem'"]);
  assert.deepEqual(lines.cmd, ['set "SSL_CERT_FILE=C:\\it\'s here\\b.pem"']);
  assert.deepEqual(lines.bash, ["export SSL_CERT_FILE='C:\\it'\\''s here\\b.pem'"]);
});

test('a program outside a narrowed capture is said to be, not silently undecrypted', () => {
  assert.equal(coveredByCapture('node', []), true, 'a capture of everything covers anything');
  assert.equal(coveredByCapture('C:\\tools\\node.exe', ['node.exe']), true);
  assert.equal(coveredByCapture('code', ['Code.exe']), true, 'with or without the extension, either case');
  assert.equal(coveredByCapture('python', ['node.exe']), false);
});

test('a relaunch line survives cmd.exe', () => {
  // A shell, because code and npm are .cmd files; one string, because Node
  // deprecates an argument list alongside one.
  assert.equal(shellLine('node', ['app.js']), 'node app.js');
  assert.equal(shellLine('C:\\Program Files\\x.exe', ['a b', 'q"t']), '"C:\\Program Files\\x.exe" "a b" "q\\"t"');
  assert.equal(shellLine('echo', ['a&b']), 'echo "a&b"');
});

test('everything is recorded unless redaction is asked for, and then no raw file is written', () => {
  assert.ok(mitmArgs({ dir: 'd' }).includes('-w'), 'the complete record is the point');
  assert.ok(mitmArgs({ dir: 'd' }).join(' ').includes('flow_detail=3'), 'and a readable one beside it');
  // A raw flow file cannot be redacted without an addon running inside
  // mitmproxy, and a half-redacted file is worse than an honest one: it invites
  // being shared.
  assert.ok(!mitmArgs({ dir: 'd', redact: true }).includes('-w'));
});

test('the proxy is trusted for this user only, and by a command that can undo itself', () => {
  /*
   * The most invasive thing this tool does. `-user` needs no administrator
   * rights and touches nothing outside this account — but until it is removed,
   * anything that CA signs is trusted by every program reading the Windows
   * store. So the removal is a first-class command, not a cleanup detail.
   */
  const add = caInstallCommand('C:/caps/mitm-conf/mitmproxy-ca-cert.cer', { platform: 'win32' });
  assert.equal(add.command, 'certutil');
  assert.ok(add.args.includes('-user'), 'never the machine store');
  assert.deepEqual(add.args.slice(0, 3), ['-user', '-addstore', 'Root']);

  const remove = caRemoveCommand(CA_SUBJECT, { platform: 'win32' });
  assert.deepEqual(remove.args, ['-user', '-delstore', 'Root', CA_SUBJECT]);
  assert.equal(add.args.indexOf('-addstore') , remove.args.indexOf('-delstore'),
    'the pair is symmetric, so one cannot drift from the other');

  assert.match(caCertPath('C:/caps'), /mitmproxy-ca-cert\.cer$/);
});

test('on macOS the proxy is trusted in the login keychain, and removed by its own fingerprint', () => {
  // User trust domain only: `-d` would be the admin domain, for every account.
  const add = caInstallCommand('/caps/mitmproxy-ca-cert.cer', { platform: 'darwin', keychain: '/k/login.keychain-db' });
  assert.equal(add.command, 'security');
  assert.deepEqual(add.args, ['add-trusted-cert', '-r', 'trustRoot', '-k', '/k/login.keychain-db', '/caps/mitmproxy-ca-cert.cer']);
  assert.ok(!add.args.includes('-d'), 'never the admin trust domain');

  // By SHA-1, so another certificate that happens to be called mitmproxy is left alone.
  const remove = caRemoveCommand(CA_SUBJECT, { platform: 'darwin', keychain: '/k/login.keychain-db', fingerprint: 'ABCDEF' });
  assert.deepEqual(remove.args, ['delete-certificate', '-Z', 'ABCDEF', '-t', '/k/login.keychain-db']);
  // With no readable PEM it still removes something rather than nothing.
  const byName = caRemoveCommand(CA_SUBJECT, { platform: 'darwin', keychain: '/k/login.keychain-db', fingerprint: null });
  assert.deepEqual(byName.args, ['delete-certificate', '-c', CA_SUBJECT, '-t', '/k/login.keychain-db']);
});

test('the system proxy is read before it is written, and put back as a pair', () => {
  // A machine left pointing at a proxy that has gone has no working network at
  // all — the worst outcome available here — so `stop` must restore a value it
  // did not invent.
  assert.deepEqual(
    parseSystemProxy({
      serverOut: '    ProxyServer    REG_SZ    10.0.0.1:8080',
      enableOut: '    ProxyEnable    REG_DWORD    0x1',
    }),
    { server: '10.0.0.1:8080', enable: 1 },
  );
  // A machine with no proxy set reads as off, not as undefined.
  assert.deepEqual(parseSystemProxy({}), { server: '', enable: 0 });

  const restore = systemProxyCommands({ server: '', enable: 0 });
  assert.equal(restore.length, 2, 'both values, always: the flag and the address');
  assert.ok(restore.every((c) => c.args[1] === PROXY_KEY));
  // Written as an empty value rather than deleted, so the key keeps its shape.
  assert.equal(restore[1].args.at(-2), '');
  assert.equal(systemProxyCommands({ server: '127.0.0.1:18889', enable: 1 })[0].args.at(-2), '1');
});

test('a capture writes under the directory it was given and nowhere else', () => {
  withDir((dir) => {
    const made = captureDir({ out: dir, at: new Date('2026-09-17T08:30:00Z') });
    assert.ok(made.startsWith(dir), 'inside the conversation workdir');
    assert.match(made, /capture-20260917-083000$/, 'named for when it started');
  });
});

test('the running capture is found by looking, so stop works from another conversation', () => {
  withDir((dir) => {
    // There is one trust store. Leaving a CA in it because `stop` was typed in
    // a different conversation is exactly the failure this avoids.
    const make = (name, state) => {
      const at = join(dir, name);
      mkdirSync(at, { recursive: true });
      writeState(at, state);
      return at;
    };
    make('capture-a', { startedAt: 1, stoppedAt: 2 });
    const live = make('capture-b', { startedAt: 10, stoppedAt: null, caInstalled: true });
    assert.equal(findCapture({ out: dir }).dir, live, 'the live one, not the stopped one');
    assert.equal(findCapture({ out: join(dir, 'nothing-here') }), null, 'a missing directory is not an error');
  });
});

test('what was changed is written down before it is changed', () => {
  withDir((dir) => {
    // The agent can die holding a capture. What is on disk has to say what was
    // done to the machine, or nothing can put it back.
    const state = writeState(dir, {
      listen: 18889,
      startedAt: Date.now(),
      stoppedAt: null,
      caInstalled: true,
      systemProxyWas: { server: '10.0.0.1:8080', enable: 1 },
    });
    assert.deepEqual(readState(dir), state);

    // A half-written file costs the reading, not the run.
    writeFileSync(join(dir, 'state.json'), '{ not json');
    assert.equal(readState(dir), null);
  });
});

test('a capture past its deadline is expired; one without a deadline is not', () => {
  const now = 1_000_000;
  assert.equal(isExpired({ deadline: now - 1, stoppedAt: null }, now), true);
  assert.equal(isExpired({ deadline: now + 1, stoppedAt: null }, now), false);
  assert.equal(isExpired({ deadline: now - 1, stoppedAt: now - 5 }, now), false, 'already stopped');
  // An older state file must not rewrite a trust store out from under someone
  // because it happens to lack the field.
  assert.equal(isExpired({ stoppedAt: null }, now), false);
  assert.equal(isExpired(null, now), false);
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

test('readiness is a connection opening, not a request being answered', async () => {
  /*
   * Found by running it. The first live start probed the proxy port with
   * `GET /json/version` — and mitmproxy answered "Request destination unknown",
   * because a proxy is not a web server and that is not a URL it can forward.
   * The check never passed, the start failed, and the proxy it had already
   * spawned was left holding the port.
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
  assert.equal(await waitForListener(port, { timeoutMs: 300 }), false, 'and it gives up rather than hanging');
});

test('stopping restores the machine before it ends the proxy, and each step stands alone', () => {
  const source = readFileSync(new URL('../../proxy/capture.mjs', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('async function stop('));
  const body = fn.slice(0, fn.indexOf('\nfunction status('));

  // The setting goes back before the proxy dies: a machine pointed at a port
  // that has closed has no working network at all.
  assert.ok(body.indexOf('systemProxyCommands(state.systemProxyWas)') < body.indexOf('process.kill(state.pid)'));
  // And the CA is removed whatever happened to the rest.
  assert.ok(body.includes('caRemoveCommand()'));
  assert.ok(body.indexOf('caRemoveCommand()') < body.indexOf('process.kill(state.pid)'));
  // A removal that fails says how to finish it by hand rather than passing in
  // silence — this is the one leftover that matters.
  assert.match(body, /could NOT remove the CA/);
});

test('the launcher pass-through went with the browser mode it was added for', () => {
  // Local mode makes `--app chrome.exe` a capture of the browser with no
  // restart, so the `--proxy-server` path and the `-ChromeArgs` hole it needed
  // in the launcher are both gone. A pass-through nothing uses is a way in
  // that nothing tests.
  const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  for (const script of ['cdp/start-chrome-cdp.ps1', 'cdp/start-aida.ps1', 'start-aida-19222.ps1']) {
    assert.doesNotMatch(read(script), /ChromeArgs/, `${script} has no leftover pass-through`);
  }
  assert.doesNotMatch(read('cdp/start-aida.sh'), /chrome-args/);
  // The functions, not the prose: the module comment still explains what was
  // removed and why, which is the point of keeping the record.
  const helper = read('proxy/capture.mjs');
  for (const gone of ['chromeFlagsFor', 'launchCommand', 'closeBrowser', 'relaunch']) {
    assert.ok(!helper.includes(`function ${gone}`), `${gone} is gone`);
  }
  assert.doesNotMatch(helper, /cdp\/cdp\.mjs'/, 'and it no longer drives a browser at all');
});

test('the capture skill is off unless a config names it', async () => {
  /*
   * Every other shipped skill may switch itself on through `auto` when a model
   * is capable enough. This one must not: using it adds a certificate authority
   * to the user's trust store for the length of a run, and a capability that
   * changes what the machine trusts is not one a model should acquire by being
   * large. It is opt-in, through `config.skills.chat`.
   */
  const { loadSkills, skillsFor } = await import('../src/skills/index.js');
  const { skills } = loadSkills();
  const skill = skills.get('traffic-capture');
  assert.ok(skill, 'the skill loads');
  assert.equal(skill.auto, null, 'no auto block, so nothing enables it on its own');
  // It still states what it needs, which binds however it is switched on.
  assert.equal(skill.requires.requiresTools, true);

  const capability = { supportsTools: true, contextTokens: 1_000_000 };
  const chosen = (config) => skillsFor({
    skills, config, surface: 'chat', provider: 'codex', capability, shells: ['powershell'],
  }).map((s) => s.id);

  assert.ok(!chosen({ skills: { chat: [] } }).includes('traffic-capture'),
    'the largest model does not get it for free');
  assert.ok(chosen({ skills: { chat: ['traffic-capture'] } }).includes('traffic-capture'),
    'and naming it is enough');
  // `disabled` still wins, as it does for every other route in.
  assert.ok(!chosen({ skills: { chat: ['traffic-capture'], disabled: ['traffic-capture'] } })
    .includes('traffic-capture'));
});
