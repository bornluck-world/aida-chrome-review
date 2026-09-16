import { spawn, spawnSync } from 'node:child_process';
import { connect as netConnect } from 'node:net';
import { createInterface } from 'node:readline';
import {
  createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync,
} from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { setPort, browserSocketUrl, CdpSession } from '../cdp/cdp.mjs';

/**
 * Record what one of AIDA's browsers actually sends, through mitmproxy.
 *
 * The question this exists for — *what does this client really put on the
 * wire?* — was answered once by hand, and the answer is pinned in
 * `agent/test/captured-user-agents.test.js`. Getting it took a throwaway venv,
 * eighty lines of Python written twice, a patched `settings.json` and a manual
 * restore path. None of that was repeatable, and the restore was the part that
 * had to be right.
 *
 * So the machinery lives in the repository and a skill points at it — the same
 * division `browser-control` and `cdp/cdp.mjs` already use. A skill never ships
 * executable code (`agent/src/skills/index.js`), and the steps that must not be
 * got wrong should be reviewed once rather than re-improvised per conversation.
 *
 *   node proxy/capture.mjs start [--port 19222] [--listen 18889] [--for 10m] [--redact]
 *   node proxy/capture.mjs status
 *   node proxy/capture.mjs stop [--port 19222]
 *   node proxy/capture.mjs show [--lines 40] [--grep S]
 *
 * **Only AIDA's own debug browsers can be captured.** Routing means
 * `--proxy-server`, which is a launch flag: a running browser cannot be moved
 * onto a proxy. So `start` closes the named instance and starts it again on the
 * *same profile* — its logins survive, its open tabs do not.
 *
 * **While a capture runs, that browser accepts any certificate.** That is what
 * `--ignore-certificate-errors` means, and it is on a profile holding real
 * cookies. It is why `stop` exists, why `--for` has a default, and why the
 * deadline is kept by a process of its own rather than by anyone remembering.
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const REPO_ROOT = resolvePath(HERE, '..');

/** Where a capture writes when nobody says otherwise: the conversation's own workdir. */
export const defaultOut = () => process.env.AIDA_CAPTURE_DIR || process.cwd();

/** The venv this creates only when the machine has no `mitmdump` of its own. */
export const venvDir = () => join(REPO_ROOT, '.aida', 'proxy-venv');

export const DEFAULT_LISTEN = 18_889;
export const DEFAULT_FOR = '10m';

/**
 * Headers masked by `--redact`.
 *
 * Deliberately short. A long list reads as safety and is not: the point of a
 * capture is the part nobody predicted, so filtering beyond the four ways a
 * credential is actually carried would be discarding evidence on a guess.
 */
export const REDACTED_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

/* ---------- pure pieces, so the risky ones can be tested without a browser ---------- */

/** `10m`, `90s`, `2h`, or a plain number of seconds. Returns milliseconds. */
export function parseDuration(text) {
  const match = /^(\d+)\s*(ms|s|m|h)?$/i.exec(String(text ?? '').trim());
  if (!match) throw new Error(`bad duration: ${text} (try 30s, 10m, 2h)`);
  const scale = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[(match[2] ?? 's').toLowerCase()];
  const ms = Number(match[1]) * scale;
  if (ms <= 0) throw new Error('a capture with no duration would restore the browser immediately');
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
 * The two flags a captured browser needs, and no others.
 *
 * `--ignore-certificate-errors` rather than a pinned fingerprint, by decision.
 * It is the blunt one: for as long as that browser runs it accepts a forged
 * certificate from anyone, not only from this proxy. The narrow alternative is
 * `--ignore-certificate-errors-spki-list` with the generated CA's fingerprint;
 * if this ever needs tightening, this function is the whole of the change.
 */
export function chromeFlagsFor({ listen = DEFAULT_LISTEN } = {}) {
  return [`--proxy-server=127.0.0.1:${listen}`, '--ignore-certificate-errors'];
}

/**
 * How to start an instance, with the capture flags or without them.
 *
 * Through the repository's own launcher, never by spawning Chrome here. The
 * launcher syncs the profile, loads the extension and carries the headless
 * user-agent workaround; a second copy of that is a second thing to keep in
 * step, and it drifts on the first change to either.
 */
export function launchCommand({ port = 19_222, chromeArgs = [] } = {}) {
  const script = join(REPO_ROOT, `start-aida-${port}`);
  const joined = chromeArgs.join(' ');
  if (process.platform === 'win32') {
    return {
      command: 'powershell',
      args: [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${script}.ps1`,
        ...(joined ? ['-ChromeArgs', joined] : []),
      ],
    };
  }
  return {
    command: 'bash',
    args: [`${script}.sh`, ...(joined ? ['--chrome-args', joined] : [])],
  };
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
 * work: the browser is one browser, and leaving it proxied because the caller
 * was in another directory is exactly the failure this file exists to prevent.
 */
export function findCapture({ out = defaultOut(), port = null } = {}) {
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
    if (port !== null && Number(state.port) !== Number(port)) continue;
    if (!best || (state.startedAt ?? 0) > (best.state.startedAt ?? 0)) best = { dir, state };
  }
  return best;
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

/**
 * Whether a capture has outlived its deadline.
 *
 * Its own function because two different things ask: the watchdog, and every
 * later command. A capture with no deadline recorded is not expired — an older
 * state file must not cause a browser to be restarted out from under someone.
 */
export function isExpired(state, now = Date.now()) {
  if (!state || state.stoppedAt) return false;
  return Number.isFinite(state.deadline) && now > state.deadline;
}

/** The mitmdump argument list for a capture. */
export function mitmArgs({ dir, listen = DEFAULT_LISTEN, redact = false }) {
  const args = [
    '--listen-host', '127.0.0.1',
    '--listen-port', String(listen),
    '--set', `confdir=${join(dir, 'mitm-conf')}`,
    '--set', 'flow_detail=3',
    '--set', 'termlog_verbosity=error',
  ];
  // Everything, bodies included, by decision — the complete record is the
  // point. `--redact` is the opt-out, and it takes the raw file with it.
  if (!redact) args.push('-w', join(dir, 'flows.mitm'));
  return args;
}

/* ---------- the browser ---------- */

/**
 * Close a browser the way a person would, not by killing it.
 *
 * `Browser.close` lets Chrome flush the profile it is holding open. A profile
 * killed mid-write is how a session directory ends up corrupt, and this one
 * carries the user's logins.
 */
export async function closeBrowser(port) {
  setPort(port);
  let session;
  try {
    session = await CdpSession.connect(await browserSocketUrl());
  } catch {
    return false; // not running is the outcome asked for
  }
  try {
    await session.send('Browser.close');
  } catch {
    /* it went away as we asked; that is the same outcome */
  }
  try {
    session.close?.();
  } catch { /* already gone */ }
  return true;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Wait for a debug port to stop answering, or to start. */
export async function waitForPort(port, { open, timeoutMs = 20_000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    let answering = false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_000) });
      answering = res.ok;
    } catch { answering = false; }
    if (answering === open) return true;
    if (Date.now() > until) return false;
    await sleep(300);
  }
}

/**
 * Wait for something to accept a TCP connection on a port.
 *
 * A proxy is not a web server, and asking it for a URL is not a health check:
 * probing 18889 with `GET /json/version` made mitmproxy answer *"Request
 * destination unknown"*, which is a 502 — so the readiness check never passed,
 * the start failed, and the proxy it had already spawned was left holding the
 * port. Found by running it. A connection opening is the whole question here.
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

/**
 * Run the launcher and wait for it, rather than detaching from it.
 *
 * Detaching looked right — the launcher outlives this process — and it does not
 * work here: measured, a detached launcher started nothing at all and left an
 * empty log, because a shell that runs its children in a job object takes the
 * whole tree down when this process exits. What survives is what the *launcher*
 * starts: Chrome is still there once it returns.
 *
 * Waiting is also what makes a failure legible. The launcher prints why it
 * could not start a browser, and its output is kept beside the capture instead
 * of going to nowhere.
 */
async function relaunch({ port, chromeArgs, dir = null }) {
  const { command, args } = launchCommand({ port, chromeArgs });
  const log = dir ? openLog(join(dir, 'launcher.log')) : 'ignore';
  const child = spawn(command, args, {
    cwd: REPO_ROOT, windowsHide: true, stdio: ['ignore', log, log],
  });
  const code = await new Promise((done) => {
    child.once('error', () => done(-1));
    child.once('close', (status) => done(status));
  });
  return { command, args, code };
}

/* ---------- the commands ---------- */

async function start({ port, listen, forMs, redact, out }) {
  const already = findCapture({ out, port });
  if (already) {
    throw new Error(`a capture is already running for ${port} in ${already.dir} — stop it first`);
  }

  const tool = resolveMitmdump();
  const bin = tool.source === 'missing' ? installMitmdump() : tool.bin;

  const dir = captureDir({ out });
  mkdirSync(dir, { recursive: true });

  // stdout is the readable record; mitmdump writes `flow_detail=3` into it.
  const logPath = join(dir, 'capture.log');
  const proxy = spawn(bin, mitmArgs({ dir, listen, redact }), {
    cwd: dir,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', redact ? 'pipe' : openLog(logPath), openLog(join(dir, 'mitmdump.err'))],
  });
  if (redact) pipeRedacted(proxy.stdout, logPath);
  proxy.unref();

  if (!await waitForListener(listen)) {
    // Killed before the throw: a proxy left holding the port with no state.json
    // beside it is one `stop` cannot find and one the next `start` collides
    // with — the failure path must not leave more mess than the success path.
    try { process.kill(proxy.pid); } catch { /* it never got going */ }
    throw new Error(`mitmdump did not start listening on ${listen} — see ${join(dir, 'mitmdump.err')}`);
  }

  const chromeArgs = chromeFlagsFor({ listen });
  const restore = launchCommand({ port });
  const state = writeState(dir, {
    port,
    listen,
    redact,
    pid: proxy.pid,
    startedAt: Date.now(),
    deadline: Date.now() + forMs,
    stoppedAt: null,
    chromeArgs,
    // Written down so a person can finish this by hand if the agent dies
    // holding it. The browser is proxied until someone runs this.
    restore: `${restore.command} ${restore.args.join(' ')}`,
  });

  console.log(`Restarting Chrome on ${port}. Its open tabs will close; its logins are on the profile and survive.`);
  await closeBrowser(port);
  await waitForPort(port, { open: false, timeoutMs: 20_000 });
  await relaunch({ port, chromeArgs, dir });
  if (!await waitForPort(port, { open: true, timeoutMs: 15_000 })) {
    console.error(`Chrome did not come back on ${port} — see ${join(dir, 'launcher.log')}`);
    console.error(`Restore it with: ${state.restore}`);
  }

  watchdog(dir, forMs);

  console.log(`Capturing ${port} through 127.0.0.1:${listen}`);
  console.log(`  files    ${dir}`);
  console.log(`  until    ${new Date(state.deadline).toLocaleTimeString()} (then it stops itself)`);
  console.log(redact
    ? '  redacted: authorization, cookie, set-cookie and x-api-key are masked; no flows.mitm is written'
    : '  ⚠ full bodies and headers are being written, credentials included');
  console.log(`  ⚠ this browser accepts any certificate until: node proxy/capture.mjs stop --port ${port}`);
}

/**
 * A file descriptor for a detached child to write into.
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

/**
 * The deadline, kept by a process of its own.
 *
 * Not a timer inside this one: `start` has to return, because the shell that
 * ran it is waiting. A browser left with certificate checking off is the thing
 * this whole file is careful about, and "someone will remember" is not a
 * mitigation.
 */
function watchdog(dir, forMs) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'watchdog', '--dir', dir, '--ms', String(forMs)], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
}

async function stop({ port, out, dir = null }) {
  const found = dir ? { dir, state: readState(dir) } : findCapture({ out, port });
  if (!found?.state) {
    console.log('No capture is running here.');
    return;
  }
  const state = found.state;

  // The proxy first, so nothing is recorded during the restart that follows.
  if (state.pid) {
    try { process.kill(state.pid); } catch { /* already gone */ }
  }

  // Deliberately not conditional on the kill above: the restore must not depend
  // on the thing that may have failed. A browser is proxied until it restarts,
  // whatever happened to mitmdump.
  console.log(`Restoring Chrome on ${state.port}.`);
  await closeBrowser(state.port);
  await waitForPort(state.port, { open: false, timeoutMs: 20_000 });
  await relaunch({ port: state.port, chromeArgs: [], dir: found.dir });
  const back = await waitForPort(state.port, { open: true, timeoutMs: 15_000 });

  writeState(found.dir, { ...state, stoppedAt: Date.now() });
  console.log(back ? `Chrome is back on ${state.port} with no proxy flags.` : `Chrome did not come back. Run: ${state.restore}`);
  console.log(`Capture kept at ${found.dir}`);
}

function status({ out, port }) {
  const found = findCapture({ out, port });
  if (!found) {
    console.log('No capture is running here.');
    return;
  }
  const { dir, state } = found;
  const size = (name) => {
    try { return `${statSync(join(dir, name)).size} bytes`; } catch { return 'not written'; }
  };
  console.log(`Capturing ${state.port} through 127.0.0.1:${state.listen}`);
  console.log(`  files       ${dir}`);
  console.log(`  capture.log ${size('capture.log')}`);
  console.log(`  flows.mitm  ${state.redact ? 'suppressed by --redact' : size('flows.mitm')}`);
  console.log(`  deadline    ${new Date(state.deadline).toLocaleTimeString()}`);
  console.log(`  restore     ${state.restore}`);
}

function show({ out, port, lines, grep }) {
  const found = findCapture({ out, port }) ?? lastCapture(out);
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
  const all = text.split(/\r?\n/).filter((line) => (grep ? line.includes(grep) : true));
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

function has(rest, name) {
  const i = rest.indexOf(name);
  if (i === -1) return false;
  rest.splice(i, 1);
  return true;
}

/**
 * Stop any capture whose deadline has passed.
 *
 * Run before every command, because the watchdog cannot be relied on: it is a
 * detached process, and a shell that runs its children in a job object kills it
 * along with the `start` that spawned it. A browser left trusting any
 * certificate is the thing this file is careful about, so the deadline is
 * checked by whatever runs next as well as by the watchdog.
 */
async function enforceDeadlines(out) {
  const running = findCapture({ out });
  if (isExpired(running?.state)) {
    console.log('A capture is past its deadline. Restoring the browser first.');
    await stop({ port: running.state.port, out, dir: running.dir });
  }
}

export async function main(argv = process.argv.slice(2)) {
  const rest = [...argv];
  const command = rest.shift();
  const out = flag(rest, '--out') ?? defaultOut();
  const port = Number(flag(rest, '--port', '19222'));
  const listen = Number(flag(rest, '--listen', String(DEFAULT_LISTEN)));

  if (command !== 'watchdog') await enforceDeadlines(out);

  if (command === 'start') {
    const redact = has(rest, '--redact');
    const forMs = parseDuration(flag(rest, '--for', DEFAULT_FOR));
    await start({ port, listen, forMs, redact, out });
  } else if (command === 'stop') {
    await stop({ port, out });
  } else if (command === 'status') {
    status({ out, port: has(rest, '--any') ? null : port });
  } else if (command === 'show') {
    show({ out, port, lines: Number(flag(rest, '--lines', '40')), grep: flag(rest, '--grep') });
  } else if (command === 'watchdog') {
    const dir = flag(rest, '--dir');
    const ms = Number(flag(rest, '--ms', '0'));
    await sleep(ms);
    const state = readState(dir);
    if (state && !state.stoppedAt) await stop({ port: state.port, out, dir });
  } else {
    console.log([
      'usage:',
      '  capture.mjs start    route an AIDA browser through mitmproxy and record it',
      '      --port N     which browser (default 19222) — it is restarted, losing its tabs',
      '      --listen N   proxy port (default 18889)',
      '      --for 10m    how long before it stops itself (default 10m)',
      '      --redact     mask credential headers, and write no raw flow file',
      '  capture.mjs status   what is running, where it writes, when it ends',
      '  capture.mjs stop     end the capture and restore the browser',
      '  capture.mjs show     the tail of the readable log (--lines N, --grep S)',
      '',
      '⚠ a captured browser accepts ANY certificate, and the files hold credentials.',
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
