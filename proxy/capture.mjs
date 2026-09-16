import { spawn, spawnSync } from 'node:child_process';
import { connect as netConnect } from 'node:net';
import { createInterface } from 'node:readline';
import {
  createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync,
} from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Record what anything on this machine sends, through mitmproxy.
 *
 * The question this exists for — *what does this client really put on the
 * wire?* — was answered once by hand, and the answer is pinned in
 * `agent/test/captured-user-agents.test.js`. Getting it took a throwaway venv,
 * eighty lines of mitmproxy Python written twice, a patched `settings.json` and
 * a manual restore path. None of it was repeatable, and the restore was the
 * part that had to be right.
 *
 * So the machinery lives in the repository and a skill points at it — the same
 * division `browser-control` and `cdp/cdp.mjs` already use. A skill never ships
 * executable code (`agent/src/skills/index.js`).
 *
 *   node proxy/capture.mjs start [--app NAME] [--hosts RE] [--system] [--for 10m] [--redact]
 *   node proxy/capture.mjs status
 *   node proxy/capture.mjs stop
 *   node proxy/capture.mjs show [--lines 40] [--grep S]
 *
 * **Local redirect mode is what makes this general.** `--mode local` takes
 * traffic out of the socket layer itself, so an application that is already
 * running is captured as it stands: nothing is restarted, no proxy setting is
 * written, no environment variable is set. Measured here without administrator
 * rights, against a named process. `--app` narrows it; with no `--app` it is
 * every process on the machine.
 *
 * An earlier draft of this could only capture AIDA's own browsers, by
 * restarting one with `--proxy-server`. Local mode makes that a special case of
 * `--app chrome.exe` with none of the cost, so the browser path is gone.
 *
 * **Two things a capture changes about the machine, and `stop` undoes both:**
 * mitmproxy's CA is added to the current user's trust store, so intercepted TLS
 * is accepted at all; and with `--system`, the Windows proxy setting is pointed
 * here. Whatever that CA signs is trusted by this account until it is removed,
 * which is why there is a deadline and why every command enforces it.
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const REPO_ROOT = resolvePath(HERE, '..');

/** Where a capture writes when nobody says otherwise: the conversation's own workdir. */
export const defaultOut = () => process.env.AIDA_CAPTURE_DIR || process.cwd();

/** The venv this creates only when the machine has no `mitmdump` of its own. */
export const venvDir = () => join(REPO_ROOT, '.aida', 'proxy-venv');

/**
 * One authority, reused by every capture.
 *
 * It was per-capture at first, and that is wrong in a way only running it
 * shows: the store is keyed by subject, every mitmproxy CA is called
 * `mitmproxy`, so a second capture installed a *different* certificate under
 * the same name and TLS failed with an SSL error — while a stale CA from a
 * capture nobody stopped sat in the store beside it. One CA makes trusting and
 * untrusting idempotent, and makes `-delstore mitmproxy` mean exactly one
 * thing. It lives in `.aida`, which is locked to this user ([D191]).
 */
export const caDir = () => join(REPO_ROOT, '.aida', 'proxy-ca');

export const DEFAULT_LISTEN = 18_889;
export const DEFAULT_FOR = '10m';

/** mitmproxy names its generated authority this, in whatever store it lands in. */
export const CA_SUBJECT = 'mitmproxy';

/**
 * Headers masked by `--redact`.
 *
 * Deliberately short. A long list reads as safety and is not: the point of a
 * capture is the part nobody predicted, so filtering beyond the four ways a
 * credential is actually carried would be discarding evidence on a guess.
 */
export const REDACTED_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

/* ---------- pure pieces, so the risky ones can be tested without a machine ---------- */

/** `10m`, `90s`, `2h`, or a plain number of seconds. Returns milliseconds. */
export function parseDuration(text) {
  const match = /^(\d+)\s*(ms|s|m|h)?$/i.exec(String(text ?? '').trim());
  if (!match) throw new Error(`bad duration: ${text} (try 30s, 10m, 2h)`);
  const scale = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[(match[2] ?? 's').toLowerCase()];
  const ms = Number(match[1]) * scale;
  if (ms <= 0) throw new Error('a capture with no duration would undo itself immediately');
  return ms;
}

/**
 * Which `mitmdump` to use, and where it came from.
 *
 * PATH first: a machine that already has mitmproxy has a version its owner
 * chose, and installing a second copy beside it is helpfulness nobody asked
 * for. The venv is the fallback, and creating it is the only step in this file
 * that touches the network — so it is never silent.
 */
export function resolveMitmdump({ onPath = whichMitmdump, venv = venvDir(), exists = existsSync } = {}) {
  const found = onPath();
  if (found) return { bin: found, source: 'path' };
  const binary = process.platform === 'win32'
    ? join(venv, 'Scripts', 'mitmdump.exe')
    : join(venv, 'bin', 'mitmdump');
  return exists(binary) ? { bin: binary, source: 'venv' } : { bin: binary, source: 'missing' };
}

function whichMitmdump() {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['mitmdump'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const first = String(probe.stdout ?? '').split(/\r?\n/).find(Boolean);
  return first ? first.trim() : null;
}

/**
 * The mitmdump argument list for a capture.
 *
 * `local` with no process list is every process on the machine, which is the
 * default by decision — the widest net, narrowed by `--app` when you know what
 * you are looking for and by `--hosts` when you know where it is going.
 */
export function mitmArgs({
  dir, listen = DEFAULT_LISTEN, apps = [], hosts = null, redact = false, system = false, confdir = caDir(),
}) {
  const args = [
    '--mode', apps.length ? `local:${apps.join(',')}` : 'local',
    '--set', `confdir=${confdir}`,
    '--set', 'flow_detail=3',
    '--set', 'termlog_verbosity=info',
  ];
  /*
   * A second mode, only for `--system`.
   *
   * Local redirection does not listen anywhere — it takes traffic out of the
   * socket layer, which is why nothing has to be reconfigured to be captured.
   * So pointing the Windows proxy setting at a port means there has to *be* a
   * port: a regular proxy alongside the redirector, for the programs that obey
   * that setting and are not reached by name.
   */
  if (system) args.push('--mode', `regular@${listen}`);

  // Matched against the host a connection is going *to*, so a capture of
  // everything can still be narrowed to the vendor being diagnosed.
  if (hosts) args.push('--allow-hosts', hosts);
  // Everything, bodies included, by decision — the complete record is the
  // point. `--redact` is the opt-out, and it takes the raw file with it.
  if (!redact) args.push('-w', join(dir, 'flows.mitm'));
  return args;
}

/**
 * Trusting the proxy, and untrusting it again.
 *
 * `-user`, so no administrator rights are needed and nothing outside this
 * account is touched. It is still the most invasive thing here: until `stop`
 * removes it, anything this CA signs is trusted by every program that reads the
 * Windows store — which is exactly the point, and exactly why it does not
 * outlive the capture.
 */
export function caInstallCommand(certPath) {
  return { command: 'certutil', args: ['-user', '-addstore', 'Root', certPath] };
}

export function caRemoveCommand(subject = CA_SUBJECT) {
  return { command: 'certutil', args: ['-user', '-delstore', 'Root', subject] };
}

/** mitmproxy writes its authority here, once it has started at least once. */
export const caCertPath = (confdir = caDir()) => join(confdir, 'mitmproxy-ca-cert.cer');

/**
 * The Windows proxy setting, read and written where WinINET keeps it.
 *
 * Only with `--system`, and always as a pair: what it was is written into
 * `state.json` before anything changes, so `stop` puts back a value it did not
 * invent. A machine left pointing at a proxy that has gone has no working
 * network at all, which is the worst outcome available in this file.
 */
export const PROXY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

export function parseSystemProxy({ serverOut = '', enableOut = '' } = {}) {
  const server = /ProxyServer\s+REG_SZ\s+(.*)/.exec(serverOut)?.[1]?.trim() ?? '';
  const enabled = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(enableOut)?.[1];
  return { server, enable: enabled === undefined ? 0 : Number.parseInt(enabled, 16) };
}

export function readSystemProxy(run = runSync) {
  return parseSystemProxy({
    serverOut: run('reg', ['query', PROXY_KEY, '/v', 'ProxyServer']).stdout ?? '',
    enableOut: run('reg', ['query', PROXY_KEY, '/v', 'ProxyEnable']).stdout ?? '',
  });
}

export function systemProxyCommands({ server = '', enable = 0 } = {}) {
  return [
    { command: 'reg', args: ['add', PROXY_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', String(enable), '/f'] },
    // An empty server is how "there was none" is put back — written as an empty
    // value rather than deleted, so the key keeps the shape it had.
    { command: 'reg', args: ['add', PROXY_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', server ?? '', '/f'] },
  ];
}

/** One capture's directory, named for when it started. */
export function captureDir({ out = defaultOut(), at = new Date() } = {}) {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  return join(out, `capture-${stamp}`);
}

export const statePath = (dir) => join(dir, 'state.json');

export function writeState(dir, state) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(statePath(dir), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return state;
}

export function readState(dir) {
  try {
    return JSON.parse(readFileSync(statePath(dir), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The capture that is running, found by looking rather than by being told.
 *
 * A `stop` typed in a different conversation from the `start` still has to
 * work: there is one trust store, and leaving a CA in it because the caller was
 * in another directory is exactly the failure this file is about.
 */
export function findCapture({ out = defaultOut() } = {}) {
  let best = null;
  let names = [];
  try {
    names = readdirSync(out).filter((name) => name.startsWith('capture-'));
  } catch {
    return null;
  }
  for (const name of names) {
    const dir = join(out, name);
    const state = readState(dir);
    if (!state || state.stoppedAt) continue;
    if (!best || (state.startedAt ?? 0) > (best.state.startedAt ?? 0)) best = { dir, state };
  }
  return best;
}

/**
 * Whether a capture has outlived its deadline.
 *
 * Its own function because two different things ask: the watchdog, and every
 * later command. A capture with no deadline recorded is not expired — an older
 * state file must not rewrite a trust store out from under someone.
 */
export function isExpired(state, now = Date.now()) {
  if (!state || state.stoppedAt) return false;
  return Number.isFinite(state.deadline) && now > state.deadline;
}

/**
 * Mask the four ways a credential travels, in the readable log.
 *
 * `--redact` also suppresses `flows.mitm` entirely: a raw flow file cannot be
 * redacted without an addon running inside mitmproxy, and a file that is
 * half-redacted is worse than one that is honestly not — it invites being
 * shared.
 */
export function redactLine(line) {
  for (const header of REDACTED_HEADERS) {
    const pattern = new RegExp(`^(\\s*${header}\\s*:\\s*).*$`, 'i');
    if (pattern.test(line)) return line.replace(pattern, '$1<redacted>');
  }
  return line;
}

/* ---------- running things ---------- */

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function runSync(command, args) {
  return spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
}

/**
 * Wait for something to accept a TCP connection on a port.
 *
 * A proxy is not a web server, and asking it for a URL is not a health check:
 * probing the listener with `GET /json/version` made mitmproxy answer *"Request
 * destination unknown"*, so readiness never passed and the proxy it had already
 * spawned was left holding the port. Found by running it.
 */
export async function waitForListener(port, { timeoutMs = 15_000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const open = await new Promise((done) => {
      const socket = netConnect({ host: '127.0.0.1', port });
      const finish = (answer) => { socket.destroy(); done(answer); };
      socket.setTimeout(1_000);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    });
    if (open) return true;
    if (Date.now() > until) return false;
    await sleep(250);
  }
}

/** Wait for mitmproxy to write the authority it generates on its first start. */
async function waitForCert(confdir, { timeoutMs = 15_000 } = {}) {
  const until = Date.now() + timeoutMs;
  const path = caCertPath(confdir);
  while (Date.now() < until) {
    if (existsSync(path)) return path;
    await sleep(200);
  }
  return null;
}

/**
 * A file descriptor for a child to write into.
 *
 * `openSync`, not a write stream: a stream's `fd` is undefined until it opens,
 * and the child is spawned in the same tick — so the stream's descriptor would
 * be `undefined` exactly when it is handed over.
 */
function openLog(path) {
  return openSync(path, 'a');
}

function pipeRedacted(stream, logPath) {
  const out = createWriteStream(logPath, { flags: 'a' });
  createInterface({ input: stream }).on('line', (line) => out.write(`${redactLine(line)}\n`));
}

function installMitmdump() {
  console.error('mitmdump is not on PATH and the fallback venv does not exist.');
  console.error('Creating one and installing mitmproxy — this downloads packages.');
  const venv = venvDir();
  const python = process.platform === 'win32' ? 'python' : 'python3';
  if (spawnSync(python, ['-m', 'venv', venv], { stdio: 'inherit' }).status !== 0) {
    throw new Error(`could not create a venv at ${venv} — is ${python} installed?`);
  }
  const inside = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
  if (spawnSync(inside, ['-m', 'pip', 'install', '--disable-pip-version-check', 'mitmproxy'], { stdio: 'inherit' }).status !== 0) {
    throw new Error('pip could not install mitmproxy');
  }
  const again = resolveMitmdump();
  if (again.source === 'missing') throw new Error('mitmproxy installed but mitmdump is still not there');
  return again.bin;
}

/* ---------- the commands ---------- */

async function start({ listen, forMs, redact, out, apps, hosts, system }) {
  const already = findCapture({ out });
  if (already) throw new Error(`a capture is already running in ${already.dir} — stop it first`);

  const tool = resolveMitmdump();
  const bin = tool.source === 'missing' ? installMitmdump() : tool.bin;

  const dir = captureDir({ out });
  mkdirSync(dir, { recursive: true });

  const logPath = join(dir, 'capture.log');
  /*
   * Detached, and this one really must be.
   *
   * Measured both ways: spawned plainly, mitmdump is killed the moment this
   * process exits — a shell that runs its children in a job object takes the
   * tree with it — so the capture reported success and then recorded nothing at
   * all, with empty logs because the buffers went with it. Detached, it
   * survives. (The opposite of the launcher this file used to run, which had to
   * be awaited because detaching *it* did nothing: the rule is not "always
   * detach", it is "detach what must outlive the command, wait for what must
   * report".)
   */
  const proxy = spawn(bin, mitmArgs({ dir, listen, apps, hosts, redact, system }), {
    cwd: dir,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', redact ? 'pipe' : openLog(logPath), openLog(join(dir, 'mitmdump.err'))],
  });
  if (redact) pipeRedacted(proxy.stdout, logPath);
  proxy.unref();

  /*
   * Started, measured two different ways, because the modes differ.
   *
   * A local redirector has **no listener** — that is the whole point of it — so
   * probing a port here reported failure while mitmproxy was running perfectly.
   * What every mode does on startup is write its certificate authority, and
   * this needs that file anyway. `--system` adds a regular proxy, and that one
   * does listen, so it is checked too.
   *
   * Its log cannot be used as the signal: writing to a file, mitmdump block
   * buffers, so "Local redirector started." does not reach disk for seconds.
   */
  const cert = await waitForCert(caDir());
  const listening = system ? await waitForListener(listen) : true;
  if (!cert || !listening) {
    // Killed before the throw: a proxy left running with no state.json beside
    // it is one `stop` cannot find, and one the next `start` collides with. The
    // failure path must not leave more mess than the success path.
    try { process.kill(proxy.pid); } catch { /* it never got going */ }
    throw new Error(`mitmdump did not start — see ${join(dir, 'mitmdump.err')}`);
  }

  // Written before the machine is touched, so `stop` has something to work from
  // even when the two steps after this are what fail.
  const state = writeState(dir, {
    listen,
    apps,
    hosts,
    redact,
    system,
    pid: proxy.pid,
    startedAt: Date.now(),
    deadline: Date.now() + forMs,
    stoppedAt: null,
    caInstalled: false,
    systemProxyWas: null,
  });

  const { command, args } = caInstallCommand(cert);
  const added = runSync(command, args);
  state.caInstalled = added.status === 0;
  if (!state.caInstalled) {
    console.error(`could not trust the proxy CA: ${(added.stderr || added.stdout || '').trim()}`);
    console.error('TLS will be refused by everything this intercepts until it is trusted.');
  }

  if (system) {
    state.systemProxyWas = readSystemProxy();
    for (const { command, args } of systemProxyCommands({ server: `127.0.0.1:${listen}`, enable: 1 })) {
      runSync(command, args);
    }
  }
  writeState(dir, state);
  watchdog(dir, forMs);

  console.log(`Capturing ${apps.length ? apps.join(', ') : 'every process on this machine'} through 127.0.0.1:${listen}`);
  if (hosts) console.log(`  hosts     only ${hosts}`);
  console.log(`  files     ${dir}`);
  console.log(`  until     ${new Date(state.deadline).toLocaleTimeString()} (then it undoes itself)`);
  console.log(redact
    ? '  redacted: authorization, cookie, set-cookie and x-api-key are masked; no flows.mitm'
    : '  ⚠ full bodies and headers are being written, credentials included');
  if (state.caInstalled) console.log('  ⚠ mitmproxy\'s CA is trusted by your user account until this stops');
  if (system) console.log('  ⚠ the Windows proxy setting now points here');
  console.log('  stop with: node proxy/capture.mjs stop');
}

/**
 * The deadline, kept by a process of its own — and by every later command.
 *
 * Not a timer inside `start`, which has to return because the shell that ran it
 * is waiting. And not the watchdog alone either: it is a detached process, and
 * a shell that runs its children in a job object kills it along with the start
 * that spawned it. A trusted CA left in the store is not something to leave to
 * a process that may already be dead.
 */
function watchdog(dir, forMs) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'watchdog', '--dir', dir, '--ms', String(forMs)], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
}

async function stop({ out, dir = null }) {
  const found = dir ? { dir, state: readState(dir) } : findCapture({ out });
  if (!found?.state) {
    console.log('No capture is running here.');
    return;
  }
  const state = found.state;

  /*
   * The machine is put back first, and each step stands alone.
   *
   * Order matters once: the proxy setting is restored before the proxy is
   * killed, because a machine pointed at a port that has closed has no working
   * network at all — the worst outcome available here. And none of the three is
   * conditional on the one before it, so a failure to untrust still restores
   * the setting, and a failure at either still kills the proxy.
   */
  if (state.system && state.systemProxyWas) {
    for (const { command, args } of systemProxyCommands(state.systemProxyWas)) runSync(command, args);
    console.log(`Windows proxy setting restored (${state.systemProxyWas.server || 'none'}).`);
  }
  if (state.caInstalled) {
    const { command, args } = caRemoveCommand();
    const removed = runSync(command, args);
    console.log(removed.status === 0
      ? 'mitmproxy CA removed from your user trust store.'
      : `could NOT remove the CA. Remove it with: ${command} ${args.join(' ')}`);
  }
  if (state.pid) {
    try { process.kill(state.pid); } catch { /* already gone */ }
  }

  writeState(found.dir, { ...state, stoppedAt: Date.now() });
  console.log(`Capture kept at ${found.dir}`);
}

function status({ out }) {
  const found = findCapture({ out });
  if (!found) {
    console.log('No capture is running here.');
    return;
  }
  const { dir, state } = found;
  const size = (name) => {
    try { return `${statSync(join(dir, name)).size} bytes`; } catch { return 'not written'; }
  };
  console.log(`Capturing ${state.apps?.length ? state.apps.join(', ') : 'every process'} through 127.0.0.1:${state.listen}`);
  console.log(`  files        ${dir}`);
  console.log(`  capture.log  ${size('capture.log')}`);
  console.log(`  flows.mitm   ${state.redact ? 'suppressed by --redact' : size('flows.mitm')}`);
  console.log(`  deadline     ${new Date(state.deadline).toLocaleTimeString()}`);
  console.log(`  CA trusted   ${state.caInstalled ? 'yes — removed on stop' : 'no'}`);
  console.log(`  system proxy ${state.system ? 'pointed here' : 'untouched'}`);
}

function show({ out, lines, grep }) {
  const found = findCapture({ out }) ?? lastCapture(out);
  if (!found) {
    console.log('No capture here.');
    return;
  }
  let text = '';
  try {
    text = readFileSync(join(found.dir, 'capture.log'), 'utf8');
  } catch {
    console.log('Nothing has been recorded yet.');
    return;
  }
  const all = text.split(/\r?\n/).filter((line) => (grep ? line.toLowerCase().includes(grep.toLowerCase()) : true));
  console.log(all.slice(-lines).join('\n'));
}

function lastCapture(out) {
  let names = [];
  try { names = readdirSync(out).filter((n) => n.startsWith('capture-')).sort(); } catch { return null; }
  const name = names.at(-1);
  return name ? { dir: join(out, name), state: readState(join(out, name)) } : null;
}

/* ---------- cli ---------- */

function flag(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  if (i === -1) return fallback;
  const value = rest[i + 1];
  rest.splice(i, 2);
  return value;
}

/** Every occurrence of a repeatable flag, so `--app a --app b` is two apps. */
function flags(rest, name) {
  const all = [];
  for (;;) {
    const value = flag(rest, name);
    if (value === null) return all;
    all.push(value);
  }
}

function has(rest, name) {
  const i = rest.indexOf(name);
  if (i === -1) return false;
  rest.splice(i, 1);
  return true;
}

async function enforceDeadlines(out) {
  const running = findCapture({ out });
  if (isExpired(running?.state)) {
    console.log('A capture is past its deadline. Undoing it first.');
    await stop({ out, dir: running.dir });
  }
}

export async function main(argv = process.argv.slice(2)) {
  const rest = [...argv];
  const command = rest.shift();
  const out = flag(rest, '--out') ?? defaultOut();
  const listen = Number(flag(rest, '--listen', String(DEFAULT_LISTEN)));

  if (command !== 'watchdog') await enforceDeadlines(out);

  if (command === 'start') {
    const apps = flags(rest, '--app');
    const hosts = flag(rest, '--hosts');
    const system = has(rest, '--system');
    const redact = has(rest, '--redact');
    const forMs = parseDuration(flag(rest, '--for', DEFAULT_FOR));
    await start({ listen, forMs, redact, out, apps, hosts, system });
  } else if (command === 'stop') {
    await stop({ out });
  } else if (command === 'status') {
    status({ out });
  } else if (command === 'show') {
    show({ out, lines: Number(flag(rest, '--lines', '40')), grep: flag(rest, '--grep') });
  } else if (command === 'watchdog') {
    const dir = flag(rest, '--dir');
    const ms = Number(flag(rest, '--ms', '0'));
    await sleep(ms);
    if (!readState(dir)?.stoppedAt) await stop({ out, dir });
  } else {
    console.log([
      'usage:',
      '  capture.mjs start    record what this machine sends, through mitmproxy',
      '      --app NAME   only this process (repeatable); default is every process',
      '      --hosts RE   only connections to hosts matching this',
      '      --system     also point the Windows proxy setting here, and put it back after',
      '      --for 10m    how long before it undoes itself (default 10m)',
      '      --redact     mask credential headers, and write no raw flow file',
      '      --listen N   proxy port (default 18889)',
      '  capture.mjs status   what is running, where it writes, when it ends',
      '  capture.mjs stop     untrust the CA, restore the proxy setting, end the proxy',
      '  capture.mjs show     the tail of the readable log (--lines N, --grep S)',
      '',
      '⚠ while it runs, mitmproxy\'s CA is trusted by your user account, and the',
      '  files hold credentials in full.',
    ].join('\n'));
  }
}

const invoked = process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
