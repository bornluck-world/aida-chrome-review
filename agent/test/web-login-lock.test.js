import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import {
  passwordStatus, setPassword as writePassword, recordFailure, clearFailures, isPasswordLocked,
  FAILURES_BEFORE_LOCK,
} from '../src/web/password.js';

/**
 * The web login locks for good (D248).
 *
 * Five wrong passwords in a row and the login is shut. There is no timer, and
 * a restart is not a way out, because the count lives in the password record
 * itself — the way back is to set a password again from the paired extension,
 * which replaces the record the failures were counted against.
 *
 * What is deliberately *not* here: a lock does not sign anyone out. Five
 * guesses from a stranger must not be a way to throw the owner off their own
 * panel, and the owner may well be reading it on their phone while they go and
 * unlock the thing.
 */

const json = { 'content-type': 'application/json' };
const PASSWORD = 'correct horse battery';

const bearer = (agent) => ({ authorization: `Bearer ${agent.token}` });
const homeOf = (agent) => agent.ctx.config.home;
const recordOf = (agent) => JSON.parse(readFileSync(join(homeOf(agent), 'web-password'), 'utf8'));

async function setPassword(agent, password = PASSWORD) {
  return agent.fetch('/web/password', {
    method: 'POST',
    headers: { ...json, ...bearer(agent) },
    body: JSON.stringify({ password }),
  });
}

async function login(agent, password = PASSWORD) {
  const res = await agent.fetch('/web/login', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ password }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? null;
  return { status: res.status, cookie, body: await res.json().catch(() => null) };
}

/** Four wrong passwords: one short of the lock, every time. */
async function nearlyLock(agent) {
  for (let i = 0; i < FAILURES_BEFORE_LOCK - 1; i++) {
    assert.equal((await login(agent, `wrong ${i}`)).status, 401);
  }
}

/* ---------- counting ---------- */

test('the fourth wrong password still leaves the login open', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  await nearlyLock(agent);
  assert.equal(passwordStatus(homeOf(agent)).remaining, 1);
  assert.equal((await login(agent)).status, 200, 'four is not five');
});

test('a correct password forgets the failures behind it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  await nearlyLock(agent);
  assert.equal((await login(agent)).status, 200);
  assert.equal(passwordStatus(homeOf(agent)).failures, 0, 'the count is reset, not merely ignored');

  // Eight wrong passwords in total, and the login is still open: they were
  // never five *in a row*. This is the whole difference between a lockout that
  // catches an attacker and one that catches the owner in a bad week.
  await nearlyLock(agent);
  assert.equal((await login(agent)).status, 200);
});

test('each wrong password says how many tries are left', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  assert.equal((await login(agent, 'no')).body.remaining, 4);
  assert.equal((await login(agent, 'no')).body.remaining, 3);
});

/* ---------- the lock ---------- */

test('the fifth wrong password locks the login and the right one no longer works', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  await nearlyLock(agent);
  const fifth = await login(agent, 'wrong last');
  assert.equal(fifth.status, 403);
  assert.equal(fifth.body.error, 'login_locked');

  const right = await login(agent);
  assert.equal(right.status, 403, 'the right password is refused too — that is what locked means');
  assert.equal(right.cookie, null);
  assert.equal(right.body.retryAfterMs, undefined, 'no timer, so nothing to count down');
});

test('a locked login stops checking passwords at all', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(agent, `wrong ${i}`);
  const locked = recordOf(agent);
  assert.equal(locked.failures, FAILURES_BEFORE_LOCK);

  for (let i = 0; i < 3; i++) assert.equal((await login(agent, `more ${i}`)).status, 403);
  const after = recordOf(agent);
  // The count did not move, so `recordFailure` was never reached, so neither
  // was the scrypt above it: a locked port costs the guesser nothing and the
  // machine nothing.
  assert.equal(after.failures, FAILURES_BEFORE_LOCK);
  assert.equal(after.lockedAt, locked.lockedAt, 'and the lock is not re-stamped either');
});

test('the lock is written down, so restarting the agent does not lift it', async (t) => {
  // A home of our own, because `startTestAgent` deletes the one it made — this
  // has to be the same directory read by two processes in turn, which is what a
  // restart is. The lock used to live in a closure, and that is the whole point
  // of this test: a second process must find it.
  const home = mkdtempSync(join(tmpdir(), 'aida-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const first = await startTestAgent({ home });
  await setPassword(first);
  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(first, `wrong ${i}`);
  await first.close();

  const second = await startTestAgent({ home });
  t.after(() => second.close());
  const right = await login(second, PASSWORD);
  assert.equal(right.status, 403, 'a fresh process reads the same locked record');
  assert.equal(right.body.error, 'login_locked');
});

test('the lock does not sign out a session that was already in', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const { cookie } = await login(agent);
  assert.equal((await agent.fetch('/whoami', { headers: { cookie } })).status, 200);

  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(agent, `wrong ${i}`);
  assert.equal(isPasswordLocked(homeOf(agent)), true);
  assert.equal(
    (await agent.fetch('/whoami', { headers: { cookie } })).status, 200,
    'a stranger guessing five times must not be able to throw the owner out',
  );
});

/* ---------- the way out ---------- */

test('setting a password again unlocks the login', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(agent, `wrong ${i}`);

  const status = await (await setPassword(agent, 'a whole new one')).json();
  assert.equal(status.locked, false);
  assert.equal(status.failures, 0);
  assert.equal((await login(agent, 'a whole new one')).status, 200);
  assert.equal((await login(agent, PASSWORD)).status, 401, 'and the old password is just wrong now');
});

test('removing the password takes the lock with it', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(agent, `wrong ${i}`);

  await agent.fetch('/web/password', { method: 'DELETE', headers: bearer(agent) });
  assert.equal(existsSync(join(homeOf(agent), 'web-password')), false, 'lock and password are one file');
  assert.equal((await login(agent, PASSWORD)).status, 503, 'no password, so no login to lock');

  await setPassword(agent, PASSWORD);
  assert.equal((await login(agent)).status, 200);
});

test('the extension is told the login is locked', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);

  const read = async () => (await agent.fetch('/web/password', { headers: bearer(agent) })).json();
  assert.equal((await read()).locked, false);
  for (let i = 0; i < FAILURES_BEFORE_LOCK; i++) await login(agent, `wrong ${i}`);

  const status = await read();
  assert.equal(status.locked, true);
  assert.equal(status.failures, FAILURES_BEFORE_LOCK);
  assert.ok(status.lockedAt, 'when it happened, for the Options page to say');
  assert.equal(status.hash, undefined, 'counts, never the hash');
  assert.equal(status.salt, undefined);
});

/* ---------- the record itself ---------- */

test('counting failures leaves the password itself untouched, at 0600', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await setPassword(agent);
  const before = recordOf(agent);

  await login(agent, 'wrong');
  const after = recordOf(agent);
  assert.equal(after.salt, before.salt);
  assert.equal(after.hash, before.hash);
  assert.equal(after.setAt, before.setAt);
  assert.equal(after.failures, 1);
  // NTFS ignores the mode bits; on Windows the directory is locked by restrictToOwner instead (D191).
  if (process.platform !== 'win32') assert.equal(statSync(join(homeOf(agent), 'web-password')).mode & 0o777, 0o600);
});

test('a home with no password is not given one by a failed login', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = homeOf(agent);

  assert.deepEqual(recordFailure(home), passwordStatus(home));
  assert.equal(existsSync(join(home, 'web-password')), false);
  assert.equal(isPasswordLocked(home), false);
});

test('a record written before there were failure fields reads as open', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = homeOf(agent);
  writePassword(home, PASSWORD);

  // What D210 wrote: no `failures`, no `lockedAt`. An old record must not read
  // as locked, and must not read as anything but zero failures either.
  const { failures, lockedAt, ...old } = recordOf(agent);
  writeFileSync(join(home, 'web-password'), JSON.stringify(old), { mode: 0o600 });
  assert.deepEqual(
    { ...passwordStatus(home), setAt: null },
    { set: true, setAt: null, locked: false, lockedAt: null, failures: 0, remaining: FAILURES_BEFORE_LOCK },
  );
  assert.equal(recordFailure(home).failures, 1, 'and counting starts from there');
  assert.equal(clearFailures(home).failures, 0);
});

test('the sign-in page tells the person the one way back', async (t) => {
  const page = readFileSync(new URL('../src/web/public/login.html', import.meta.url), 'utf8');
  assert.match(page, /login_locked/);
  // Not a timer: the page must not promise a wait that will never end.
  assert.doesNotMatch(page, /retryAfterMs/);
  assert.match(page, /remove the password and set a new one/i);
});
