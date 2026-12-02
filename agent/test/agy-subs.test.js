import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { candidates, compareVersions, findAgy } from '../src/agy/find.js';
import { parseModels, storedLimits } from '../src/agy/models.js';
import { agyAccount, checkAgy, openSignInWindow } from '../src/agy/status.js';
import { readSub, saveSub, subSelection, setSubModels, setSubEffort, subEffort } from '../src/subs/store.js';

/**
 * D512: Google Antigravity CLI (`agy`) as a subscription — found on the
 * machine, its sign-in read through `agy models`, a record with no token, and
 * a Subs card whose Connect either finds the sign-in or says where to make it.
 *
 * The user's home is an empty folder for this file, and `agy` is the fake in
 * fixtures/, so nothing here reads a real sign-in or reaches Google.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-user-'));
const stateFile = join(userHome, 'fake-agy-state.json');
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, FAKE_AGY_STATE: process.env.FAKE_AGY_STATE };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
process.env.FAKE_AGY_STATE = stateFile;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});

const setState = (s) => writeFileSync(stateFile, JSON.stringify(s));
const config = { agy: { path: FAKE } };

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-agy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function signInAs(email) {
  mkdirSync(join(userHome, '.gemini'), { recursive: true });
  writeFileSync(join(userHome, '.gemini', 'google_accounts.json'), JSON.stringify({ active: email, old: [] }));
}

test('agy is found where it installs itself, and the newest copy wins', (t) => {
  const root = tempHome(t);
  const user = join(root, 'user');
  const local = join(root, 'local');
  const onPath = join(root, 'onpath');
  const place = (dir, version, mtime) => {
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'agy.exe');
    writeFileSync(bin, 'x');
    if (version) writeFileSync(join(dir, 'agy.version.json'), JSON.stringify({ schemaVersion: 1, version }));
    if (mtime) utimesSync(bin, mtime, mtime);
    return bin;
  };
  const env = { LOCALAPPDATA: local, PATH: [onPath, join(root, 'empty')].join(delimiter) };
  const opts = { env, platform: 'win32', userHome: user };

  assert.deepEqual(candidates(opts).map((c) => c.source), ['gemini', 'localappdata', 'path', 'path']);
  assert.equal(findAgy(opts), null, 'none installed');

  const old = place(join(local, 'agy', 'bin'), null, new Date('2026-11-26'));
  assert.deepEqual(findAgy(opts), { path: old, source: 'localappdata', version: null });

  const updated = place(join(user, '.gemini', 'bin'), '1.5.21', new Date('2026-11-01'));
  assert.equal(findAgy(opts).path, updated, 'a stated version beats a newer file with none');
  assert.equal(findAgy(opts).version, '1.5.21');

  const newer = place(onPath, '1.10.0');
  assert.equal(findAgy(opts).path, newer, '1.10.0 is newer than 1.5.21');

  const chosen = join(root, 'mine', 'agy.exe');
  mkdirSync(join(root, 'mine'));
  writeFileSync(chosen, 'x');
  assert.equal(findAgy({ ...opts, config: { agy: { path: chosen } } }).path, chosen, 'a path set in config is used as it is');
  assert.equal(findAgy({ ...opts, config: { agy: { path: join(root, 'gone.exe') } } }).path, newer, 'one that is not there is passed over');

  assert.ok(compareVersions('1.5.21', '1.4.7') > 0);
  assert.ok(compareVersions('1.5.3', '1.5.21') < 0);
  assert.ok(compareVersions(null, '0.1') < 0);
  assert.equal(candidates({ env: {}, platform: 'linux', userHome: user })[0].path, join(user, '.gemini', 'bin', 'agy'));
});

test('agy models is read line by line, and each model takes its window from the stored Antigravity limits', (t) => {
  const text = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\r\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\nnot a model line\ngemini-4-neon-high\tGemini 4 Neon (High)\n';
  assert.deepEqual(parseModels(text), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
  ]);

  const home = tempHome(t);
  saveSub('antigravity', { refreshToken: 'r', limits: { 'gemini-4-neon-high': { contextTokens: 1048576, maxOutputTokens: 262144, supportsThinking: true } } }, { home });
  saveSub('antigravity-cli', { refreshToken: 'r', limits: { 'gemini-4-neon-high': { contextTokens: 1 }, 'claude-opus-5-5-low': { contextTokens: 1000000, maxOutputTokens: 128000 } } }, { home });
  assert.deepEqual(storedLimits(['gemini-4-neon-high', 'claude-opus-5-5-low', 'new-model'], { home }), {
    'gemini-4-neon-high': { contextTokens: 1048576, maxOutputTokens: 262144 },
    'claude-opus-5-5-low': { contextTokens: 1000000, maxOutputTokens: 128000 },
  }, "the IDE's first, the CLI's where it has none, nothing invented for a model neither names");
});

test("checkAgy keeps .aida/subs/agy.json in step with agy's sign-in, and it holds no token", async (t) => {
  const home = tempHome(t);
  signInAs('someone@example.com');
  setState({});
  const on = await checkAgy({ config, home });
  assert.equal(on.connected, true);
  assert.equal(on.email, 'someone@example.com');
  assert.deepEqual(on.models.slice(0, 2), ['gemini-4-neon-high', 'gemini-4-hydrogen-low']);
  const raw = JSON.parse(readFileSync(join(home, 'subs', 'agy.json'), 'utf8'));
  assert.equal(raw.signedInBy, 'agy');
  assert.equal(raw.email, 'someone@example.com');
  for (const key of ['refreshToken', 'accessToken', 'apiKey']) assert.ok(!(key in raw), `no ${key}`);
  assert.equal(readSub('agy', { home }).signedInBy, 'agy', 'read back as a sign-in');

  setState({ signedOut: true });
  const off = await checkAgy({ config, home });
  assert.equal(off.connected, false);
  assert.equal(readSub('agy', { home }), null);
  assert.ok(!existsSync(join(home, 'subs', 'agy.disconnected')), 'no mark: signing in again is noticed at the next check');

  await assert.rejects(checkAgy({ config: { agy: { path: join(home, 'none.exe') } }, home: tempHome(t), fetchModels: async () => { const e = new Error('x'); e.code = 'agy_timeout'; throw e; } }), { code: 'agy_timeout' });
});

test("the Subs card: agy is one sign-in, Connect finds it or says where to make it, and its models come from agy", async (t) => {
  const home = tempHome(t);
  signInAs('someone@example.com');
  setState({ signedOut: true });
  const agent = await startTestAgent({ home, ...config });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  const card = async () => (await (await agent.fetch('/subs', { headers: auth })).json()).subs.find((s) => s.id === 'agy');
  const first = await card();
  assert.equal(first.label, 'Google Antigravity (agy)');
  assert.equal(first.built, true);
  assert.equal(first.connected, false);
  assert.equal(first.singleAccount, true);
  assert.equal(first.next, null, 'never a #m2');
  assert.equal(first.cliFile, null, 'no Refetch');
  assert.ok(!('appealUrl' in first) && !first.locked);

  const refused = await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  assert.equal(refused.status, 409);
  const said = await refused.json();
  assert.equal(said.error, 'sign_in_in_agy');
  assert.match(said.detail, /run agy in a terminal on the PC, sign in with Google, then press Connect again/);

  const add = await agent.fetch('/subs/agy/accounts', { method: 'POST', headers: auth });
  assert.equal(add.status, 409);
  assert.equal((await add.json()).error, 'single_account');

  setState({});
  const ok = await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { connected: true });
  const now = await card();
  assert.equal(now.connected, true);
  assert.equal(now.email, 'someone@example.com');
  assert.deepEqual(subSelection('agy', { home }), ['gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high'], "the descriptor's defaults agy serves, ticked on a first sign-in (D533)");

  saveSub('antigravity', { refreshToken: 'r', limits: { 'gemini-4-neon-high': { contextTokens: 1048576, maxOutputTokens: 262144 } } }, { home });
  const models = await (await agent.fetch('/subs/agy/models', { headers: auth })).json();
  assert.deepEqual(models.models, ['gemini-4-neon-high', 'gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'claude-opus-5-5-low', 'gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high']);
  assert.deepEqual(models.selected, ['gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high']);
  assert.deepEqual(models.limits['gemini-4-neon-high'], { contextTokens: 1048576, maxOutputTokens: 262144 });
  assert.equal(models.source, 'backend');

  setState({ signedOut: true });
  const gone = await agent.fetch('/subs/agy/models', { headers: auth });
  assert.equal(gone.status, 409, 'signed out in agy: the card says so');
  assert.equal((await card()).connected, false);

  setState({});
  await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  const out = await agent.fetch('/subs/agy/logout', { method: 'POST', headers: auth });
  assert.equal(out.status, 200);
  assert.equal(readSub('agy', { home }), null, 'Sign out: AIDA forgets agy');
});

test("the address is agy's own, from its log, before Gemini CLI's file (D553)", (t) => {
  const user = tempHome(t);
  const cli = join(user, '.gemini', 'antigravity-cli');
  const line = (email) => `I1203 03:31:51.102827       1 server_oauth.go:221] applyAuthResult: email=${email}, authMethod=consumer, quotaProject=
`;
  assert.equal(agyAccount({ userHome: user }), null, 'neither: no address');

  mkdirSync(join(user, '.gemini'), { recursive: true });
  writeFileSync(join(user, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'gemini@example.com', old: [] }));
  assert.equal(agyAccount({ userHome: user }), 'gemini@example.com', "no agy log: Gemini CLI's");

  mkdirSync(join(cli, 'log'), { recursive: true });
  writeFileSync(join(cli, 'log', 'cli-20261127_063433.log'), `start
${line('older@gmail.com')}`);
  assert.equal(agyAccount({ userHome: user }), 'older@gmail.com', 'an older run of agy names it');

  writeFileSync(join(cli, 'cli.log'), `start
${line('first@gmail.com')}more
${line('agy@gmail.com')}end
`);
  assert.equal(agyAccount({ userHome: user }), 'agy@gmail.com', 'the newest run, its last sign-in');

  writeFileSync(join(cli, 'cli.log'), 'a run that logged no sign-in\n');
  assert.equal(agyAccount({ userHome: user }), 'older@gmail.com', 'cli.log naming no one: the older runs');

  writeFileSync(join(cli, 'cli.log'), 'I1202 10:00:00 OAuth: authenticated successfully as mac@gmail.com\n');
  assert.equal(agyAccount({ userHome: user }), 'mac@gmail.com', "the Mac's wording too");
});

test('your own ticks come back when the same address signs in again; another address gets the defaults (D551)', async (t) => {
  const home = tempHome(t);
  signInAs('someone@example.com');
  setState({});
  const agent = await startTestAgent({ home, ...config });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const login = () => agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  const DEFAULTS = ['gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high'];
  const MINE = ['gemini-4-neon-high', 'claude-opus-5-5-low'];

  await login();
  assert.deepEqual(subSelection('agy', { home }), DEFAULTS, 'a first sign-in: the defaults');
  setSubModels('agy', MINE, { home });
  setSubEffort('agy', 'high', { home });

  // Sign out on the card, then in again: yours.
  await agent.fetch('/subs/agy/logout', { method: 'POST', headers: auth });
  assert.equal(readSub('agy', { home }), null);
  await login();
  assert.deepEqual(subSelection('agy', { home }), MINE, 'Sign out and in: your ticks');
  assert.equal(subEffort('agy', { home }), 'high', 'and your effort');
  const kept = JSON.parse(readFileSync(join(home, 'subs-remembered.json'), 'utf8'));
  for (const key of ['refreshToken', 'accessToken', 'apiKey']) assert.ok(!JSON.stringify(kept).includes(key), `no ${key}`);

  // agy signed out by itself, found at a check, then in again: yours.
  setState({ signedOut: true });
  assert.equal((await agent.fetch('/subs/agy/models', { headers: auth })).status, 409);
  assert.equal(readSub('agy', { home }), null);
  setState({});
  await login();
  assert.deepEqual(subSelection('agy', { home }), MINE, 'signed out in agy and back: your ticks');

  // Another address: the defaults, and the first one's ticks are not its.
  signInAs('other@example.com');
  await login();
  assert.equal(readSub('agy', { home }).email, 'other@example.com');
  assert.deepEqual(subSelection('agy', { home }), DEFAULTS, 'another account starts from the defaults');

  // The first address again, without a sign-out in between: its own ticks.
  signInAs('someone@example.com');
  await login();
  assert.deepEqual(subSelection('agy', { home }), MINE);
});

test('Connect opens agy in its own terminal window on Windows and macOS, and nowhere else', () => {
  const calls = [];
  const launch = (file, args, opts) => { calls.push({ file, args, opts }); return { on() {}, unref() {} }; };
  const exe = join(userHome, 'agy-bin', 'agy.exe');
  mkdirSync(join(userHome, 'agy-bin'), { recursive: true });
  writeFileSync(exe, 'x');
  assert.equal(openSignInWindow({ config: { agy: { path: exe } }, platform: 'win32', launch }), true);
  assert.deepEqual(calls[0].file, 'cmd.exe');
  assert.deepEqual(calls[0].args, ['/c', 'start', '"Sign in to agy"', `"${exe}"`]);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.windowsVerbatimArguments, true);
  // macOS (D519): Terminal runs the binary in a window of its own.
  assert.equal(openSignInWindow({ config: { agy: { path: exe } }, platform: 'darwin', launch }), true);
  assert.equal(calls[1].file, 'open');
  assert.deepEqual(calls[1].args, ['-a', 'Terminal', exe]);
  assert.equal(calls[1].opts.detached, true);
  assert.equal(openSignInWindow({ config: { agy: { path: exe } }, platform: 'linux', launch }), false);
  assert.equal(openSignInWindow({ config: { agy: { path: FAKE } }, platform: 'win32', launch }), false, 'not for a script');
  assert.equal(openSignInWindow({ config: { agy: { path: FAKE } }, platform: 'darwin', launch }), false, 'not for a script');
  assert.equal(calls.length, 2);
});
