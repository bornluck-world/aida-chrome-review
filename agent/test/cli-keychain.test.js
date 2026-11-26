import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { saveSub, readSub, importCliCredentials, cliCredentials, cliCredentialLabel, cliCredentialFound, setKeychain, keychainAllowed } from '../src/subs/store.js';
import { forgetAccess as forgetClaude } from '../src/subs/claude/auth.js';

/**
 * Refetch on a Mac (D492): Claude Code keeps its sign-in in the login
 * Keychain, not in `~/.claude/.credentials.json`, so Refetch reads it there,
 * and the address from `~/.claude.json`.
 *
 * The Keychain is always the stand-in below: under `node --test` the real one
 * is never asked anything. A throwaway user home for the whole file, so no
 * real CLI file or `~/.claude.json` is read either.
 */
const userHome = mkdtempSync(join(tmpdir(), 'aida-keychain-user-'));
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
after(() => {
  setKeychain(null);
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});

const LABEL = 'Claude Code’s Keychain entry';
const SERVICE = 'Claude Code-credentials';

/** Built from pieces, so no token-shaped literal sits in the file. */
const secret = (tag) => ['kc', tag, 'x'.repeat(8)].join('-');

/**
 * A Keychain with `entry` in it (a string as `security -w` prints it, or
 * `null` for none). `fail` throws as `security` does instead. Every call is
 * kept, and the clock is the test's.
 */
function fakeKeychain(t, { entry = null, fail = null, usable = true } = {}) {
  const state = { entry, fail, calls: [], clock: 1_000_000 };
  setKeychain({
    usable: () => usable,
    now: () => state.clock,
    run: (args) => {
      state.calls.push(args);
      if (state.fail && args.includes('-w')) throw state.fail;
      if (state.entry === null) throw Object.assign(new Error('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'), { status: 44 });
      return args.includes('-w') ? `${state.entry}\n` : 'keychain: "/Users/x/Library/Keychains/login.keychain-db"\n';
    },
  });
  t.after(() => setKeychain(null));
  return state;
}

const oauthJson = (oauth) => JSON.stringify({ claudeAiOauth: oauth });

function writeProfile(email) {
  writeFileSync(join(userHome, '.claude.json'), JSON.stringify({ numStartups: 3, oauthAccount: { emailAddress: email, organizationName: 'x' } }));
  return () => rmSync(join(userHome, '.claude.json'), { force: true });
}

function writeClaudeFile(oauth) {
  mkdirSync(join(userHome, '.claude'), { recursive: true });
  writeFileSync(join(userHome, '.claude', '.credentials.json'), oauthJson(oauth));
  return () => rmSync(join(userHome, '.claude'), { recursive: true, force: true });
}

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-keychain-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('on a Mac, Claude’s Refetch reads the Keychain entry: named so, and found without reading it', (t) => {
  const kc = fakeKeychain(t, { entry: oauthJson({ accessToken: 'a', refreshToken: 'r' }) });
  assert.equal(cliCredentialLabel('claude'), LABEL);
  assert.equal(cliCredentialFound('claude'), true);
  assert.ok(kc.calls.length >= 1);
  for (const args of kc.calls) {
    assert.deepEqual(args, ['find-generic-password', '-s', SERVICE], 'asked whether it is there, never for its secret');
  }

  // Believed for ten seconds: the Subs list asks on every read.
  const asked = kc.calls.length;
  kc.entry = null;
  assert.equal(cliCredentialFound('claude'), true);
  assert.equal(kc.calls.length, asked);
  kc.clock += 9_999;
  assert.equal(cliCredentialFound('claude'), true);
  kc.clock += 1;
  assert.equal(cliCredentialFound('claude'), false, 'signed out of Claude Code since');
  assert.equal(kc.calls.length, asked + 1);

  // Codex keeps its file on a Mac, and an account past the first copies from nothing.
  assert.equal(cliCredentialLabel('codex'), '~/.codex/auth.json');
  assert.equal(cliCredentialLabel('claude-2'), null);
  assert.equal(cliCredentialFound('claude-2'), false);
  assert.equal(cliCredentialLabel('antigravity'), null);
});

test('with no Keychain entry, a Claude credentials file is read instead; with neither, the Keychain is named', (t) => {
  fakeKeychain(t, { entry: null });
  assert.equal(cliCredentialLabel('claude'), LABEL, 'nothing anywhere: where a Mac keeps it');
  assert.equal(cliCredentialFound('claude'), false);

  const drop = writeClaudeFile({ accessToken: secret('fa'), refreshToken: secret('fr') });
  t.after(drop);
  assert.equal(cliCredentialLabel('claude'), '~/.claude/.credentials.json');
  assert.equal(cliCredentialFound('claude'), true);
  assert.equal(cliCredentials('claude').accessToken, secret('fa'));
});

test('off a Mac, nothing asks the Keychain', (t) => {
  const kc = fakeKeychain(t, { entry: oauthJson({ accessToken: 'a', refreshToken: 'r' }), usable: false });
  assert.equal(cliCredentialLabel('claude'), '~/.claude/.credentials.json');
  assert.equal(cliCredentialFound('claude'), false);
  assert.throws(() => cliCredentials('claude'), (err) => err.code === 'no_cli_credentials');
  assert.deepEqual(kc.calls, []);
});

test('the real Keychain is asked only on a Mac, for its own user, outside tests, unless turned off', () => {
  const mac = { platform: 'darwin', env: {}, home: '/Users/me', userHome: '/Users/me' };
  assert.equal(keychainAllowed(mac), true);
  assert.equal(keychainAllowed({ ...mac, platform: 'linux' }), false);
  assert.equal(keychainAllowed({ ...mac, platform: 'win32' }), false);
  assert.equal(keychainAllowed({ ...mac, env: { NODE_TEST_CONTEXT: 'child-v8' } }), false, 'under node --test');
  assert.equal(keychainAllowed({ ...mac, env: { AIDA_KEYCHAIN: 'off' } }), false);
  assert.equal(keychainAllowed({ ...mac, env: { AIDA_KEYCHAIN: 'on' } }), true);
  assert.equal(keychainAllowed({ ...mac, home: '/var/folders/x/aida-test-user' }), false, 'a HOME that is not the account’s own: every test’s');
  assert.equal(keychainAllowed({ ...mac, home: '', userHome: '' }), false);
  assert.equal(keychainAllowed({ ...mac, userHome: null }), false);
  assert.equal(keychainAllowed({ ...mac, home: process.cwd(), userHome: null }), false, 'an unknown own home is not this folder');
  assert.equal(keychainAllowed({ ...mac, home: '/Users/me/' }), true, 'the same folder, written with a trailing slash');
});

test('under node --test the real Keychain is never used', () => {
  setKeychain(null);
  assert.ok(process.env.NODE_TEST_CONTEXT, 'the runner says it is running this file');
  assert.equal(cliCredentialLabel('claude'), '~/.claude/.credentials.json', 'the default stands aside');
  assert.equal(cliCredentialFound('claude'), false);
});

test('Refetch copies the Keychain’s tokens, reading its secret with -w only then', (t) => {
  const home = tempHome(t);
  const kc = fakeKeychain(t, { entry: oauthJson({ accessToken: secret('a2'), refreshToken: secret('r2'), expiresAt: 5, subscriptionType: 'max' }) });
  saveSub('claude', { refreshToken: secret('r1'), accessToken: secret('a1'), expiresAt: 1, models: ['m'] }, { home });

  const result = importCliCredentials('claude', { home });
  assert.deepEqual(result, { from: LABEL, created: false, changed: ['accessToken', 'refreshToken', 'expiresAt', 'subscriptionType'] });
  const stored = readSub('claude', { home });
  assert.equal(stored.accessToken, secret('a2'));
  assert.equal(stored.refreshToken, secret('r2'));
  assert.deepEqual(stored.models, ['m']);
  assert.deepEqual(kc.calls.filter((a) => a.includes('-w')), [['find-generic-password', '-s', SERVICE, '-w']]);
});

test('a secret the Keychain prints as hex is read too', (t) => {
  const entry = Buffer.from(oauthJson({ accessToken: secret('hx'), refreshToken: secret('hr') })).toString('hex');
  fakeKeychain(t, { entry });
  assert.equal(cliCredentials('claude').accessToken, secret('hx'));
});

test('a first record from the Keychain takes the address from ~/.claude.json', (t) => {
  const home = tempHome(t);
  fakeKeychain(t, { entry: oauthJson({ accessToken: secret('na'), refreshToken: secret('nr'), expiresAt: Date.now() - 1 }) });
  t.after(writeProfile('me@example.com'));
  const result = importCliCredentials('claude', { home, email: cliCredentials('claude').email });
  assert.equal(result.created, true);
  assert.equal(result.from, LABEL);
  assert.equal(readSub('claude', { home }).email, 'me@example.com');
  assert.equal(readSub('claude', { home }).refreshToken, secret('nr'));
});

test('~/.claude.json’s address is only that field, and a missing or broken one is no address', (t) => {
  fakeKeychain(t, { entry: oauthJson({ accessToken: 'a', refreshToken: 'r' }) });
  assert.equal(cliCredentials('claude').email, null, 'no ~/.claude.json');
  writeFileSync(join(userHome, '.claude.json'), '{ not json');
  assert.equal(cliCredentials('claude').email, null);
  writeFileSync(join(userHome, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'not an address' }, email: 'top@example.com' }));
  assert.equal(cliCredentials('claude').email, null);
  t.after(writeProfile('me@example.com'));
  assert.equal(cliCredentials('claude').email, 'me@example.com');

  // Claude Code's address is Claude's alone: a Codex file naming none stays unnamed.
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  writeFileSync(join(userHome, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'not-a-jwt', refresh_token: 'r' } }));
  t.after(() => rmSync(join(userHome, '.codex'), { recursive: true, force: true }));
  assert.equal(cliCredentials('codex').email, null);
});

/** Each way `security -w` can fail, and what Refetch answers for it. */
const failures = [
  [{ status: 44 }, 'no_cli_credentials', /^No Claude Code’s Keychain entry to copy from: sign in to Claude Code on this Mac first\.$/],
  [{ status: 128 }, 'keychain_denied', /^macOS did not allow reading Claude Code’s Keychain entry\. Press Refetch again and choose Always Allow\.$/],
  [{ status: 36, stderr: 'security: SecKeychainItemCopyContent: User interaction is not allowed.' }, 'keychain_denied', /did not allow/],
  [{ status: 51, stderr: 'security: The user canceled the operation.' }, 'keychain_denied', /did not allow/],
  [{ code: 'ETIMEDOUT', signal: 'SIGTERM', status: null }, 'keychain_failed', /took too long: macOS may be waiting for you to allow it\.$/],
  [{ signal: 'SIGKILL', status: null }, 'keychain_failed', /took too long/],
  [{ status: 51 }, 'keychain_failed', /^Claude Code’s Keychain entry could not be read \(security exited 51\)\.$/],
  [{}, 'keychain_failed', /security exited abnormally/],
];

test('each way the Keychain refuses is said, and none of them carries the secret', (t) => {
  const kc = fakeKeychain(t, { entry: oauthJson({ accessToken: secret('ok'), refreshToken: secret('ok') }) });
  for (const [shape, code, said] of failures) {
    kc.fail = Object.assign(new Error(`security failed ${secret('leak')}`), shape);
    assert.throws(() => cliCredentials('claude'), (err) => {
      assert.equal(err.code, code, JSON.stringify(shape));
      assert.match(err.message, said, JSON.stringify(shape));
      assert.ok(!err.message.includes(secret('leak')));
      return true;
    });
  }
  kc.fail = null;
  kc.entry = `{"claudeAiOauth": ${secret('torn')}`;
  assert.throws(() => cliCredentials('claude'), (err) => err.code === 'keychain_failed'
    && err.message === 'Claude Code’s Keychain entry is not a sign-in AIDA can read.' && !err.message.includes(secret('torn')));
  kc.entry = oauthJson({ subscriptionType: 'max' });
  assert.throws(() => cliCredentials('claude'), (err) => err.code === 'no_cli_credentials' && err.message === 'Claude Code’s Keychain entry holds no sign-in.');
  kc.entry = 'abcd';
  assert.throws(() => cliCredentials('claude'), (err) => err.code === 'keychain_failed', 'hex that is not JSON');
  kc.entry = '1234';
  assert.throws(() => cliCredentials('claude'), (err) => err.code === 'no_cli_credentials', 'hex-looking, but JSON as it is: read as it is');
});

test('the refetch route on a Mac: the address from ~/.claude.json, no call to Anthropic, and the Keychain’s errors', async (t) => {
  const agent = await startTestAgent();
  t.after(() => { agent.close(); forgetClaude(); });
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const post = async (path) => {
    const res = await agent.fetch(path, { method: 'POST', headers: auth });
    return { status: res.status, body: await res.json() };
  };
  const real = globalThis.fetch;
  const outside = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1')) return real(target, init);
    outside.push(url);
    return new Response('{}', { status: 500 });
  });

  const kc = fakeKeychain(t, { entry: oauthJson({ accessToken: secret('ra'), refreshToken: secret('rr'), expiresAt: Date.now() + 3_600_000 }) });
  t.after(writeProfile('other@example.com'));
  saveSub('claude', { refreshToken: secret('own'), accessToken: secret('own-a'), email: 'me@example.com' }, { home });

  const listed = await (await agent.fetch('/subs', { headers: auth })).json();
  const card = listed.subs.find((s) => s.id === 'claude');
  assert.equal(card.cliFile, LABEL);
  assert.equal(card.cliFileFound, true);

  const refused = await post('/subs/claude/refetch');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'account_mismatch');
  assert.match(refused.body.detail, /^Claude Code’s Keychain entry is signed in as other@example\.com, not me@example\.com\./);
  assert.deepEqual(outside, [], 'the address was known without asking Anthropic');

  writeProfile('me@example.com');
  const copied = await post('/subs/claude/refetch');
  assert.equal(copied.status, 200);
  assert.equal(copied.body.from, LABEL);
  assert.deepEqual(copied.body.changed, ['accessToken', 'refreshToken', 'expiresAt']);
  assert.ok(!JSON.stringify(copied.body).includes(secret('ra')) && !JSON.stringify(copied.body).includes(secret('rr')), 'names, never values');
  assert.equal(readSub('claude', { home }).refreshToken, secret('rr'));
  assert.deepEqual(outside, []);

  kc.fail = Object.assign(new Error('denied'), { status: 128 });
  const denied = await post('/subs/claude/refetch');
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'keychain_denied');
  kc.fail = Object.assign(new Error('slow'), { code: 'ETIMEDOUT', signal: 'SIGTERM', status: null });
  const slow = await post('/subs/claude/refetch');
  assert.equal(slow.status, 500);
  assert.equal(slow.body.error, 'keychain_failed');
  kc.fail = Object.assign(new Error('gone'), { status: 44 });
  const gone = await post('/subs/claude/refetch');
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error, 'no_cli_credentials');
  assert.equal(readSub('claude', { home }).refreshToken, secret('rr'), 'nothing copied by a refusal');
});
