import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { restrictToOwner } from '../src/private-files.js';

/**
 * The state directory, readable by its owner and nobody else.
 *
 * Every sensitive write in the agent passes `mode: 0o600` and every directory
 * `0o700`, and NTFS ignores all of it — measured on a real install, `.aida/token`
 * and both subscription credential files sat at `644`
 * ([D191](../../SUMMARIZE.md#d191)). So the mode was documentation, and these
 * assert the mechanism that actually holds on each platform.
 */

const windows = process.platform === 'win32';

/** A store shaped like the real one: a token, and a credential under `subs/`. */
function store() {
  const home = mkdtempSync(join(tmpdir(), 'aida-acl-'));
  mkdirSync(join(home, 'subs'), { recursive: true });
  writeFileSync(join(home, 'token'), 'a-token\n', { mode: 0o600 });
  writeFileSync(join(home, 'subs', 'claude.json'), '{"refreshToken":"r"}\n', { mode: 0o600 });
  return home;
}

/**
 * Which accounts `icacls` says may touch a path.
 *
 * The account name only, not the qualified principal. `whoami` answers `Xdeck`
 * on this machine while `icacls` reports `MSI\Xdeck`, and on a domain-joined
 * one both carry a prefix — so comparing the whole string is a test that
 * passes or fails according to how the machine is named.
 */
const SEP = /[\\/]/;
function accounts(path) {
  return execFileSync('icacls', [path], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.replace(path, '').trim())
    .filter((line) => line && !line.startsWith('Successfully') && !line.startsWith('processed'))
    .map((line) => line.split(':')[0].trim())
    .filter(Boolean)
    .map((who) => who.split(SEP).pop().toUpperCase());
}

test('the store is locked to its owner, and the agent can still read it', (t) => {
  const home = store();
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const res = restrictToOwner(home);
  assert.equal(res.ok, true, `restrictToOwner failed: ${res.why}`);

  /*
   * **The regression this exists for.** The obvious single call —
   * `/inheritance:r /grant:r "user:(OI)(CI)F" /T` — strips the entries children
   * inherited while granting a file nothing, because `(OI)(CI)` on a file is
   * inherit-only. The files end up with an empty DACL: unopenable by anyone,
   * the owner included. It was measured in a temp store, and the read below is
   * what caught it — `EPERM` on the agent's own token.
   */
  assert.equal(readFileSync(join(home, 'token'), 'utf8'), 'a-token\n');
  assert.equal(readFileSync(join(home, 'subs', 'claude.json'), 'utf8'), '{"refreshToken":"r"}\n');

  // And it is still writable, or a credential refresh would fail after this.
  writeFileSync(join(home, 'subs', 'codex.json'), '{"refreshToken":"r2"}\n', { mode: 0o600 });
  assert.equal(readFileSync(join(home, 'subs', 'codex.json'), 'utf8'), '{"refreshToken":"r2"}\n');

  if (!windows) {
    // The mode was never the broken half here.
    assert.equal(statSync(home).mode & 0o777, 0o700);
    return;
  }

  const me = userInfo().username.toUpperCase();
  const allowed = new Set([me, 'SYSTEM']);

  // Owner and SYSTEM, which is exactly what `0600` means and no more. Another
  // *user* is locked out; another process of the same user is not, the same
  // guarantee POSIX gives. SYSTEM stays because removing it takes the machine's
  // own services with it.
  //
  // The store *and* the directory under it: `subs/` holds the credentials, and
  // a locked parent with an open child is the shape that reads as done.
  for (const path of [home, join(home, 'subs')]) {
    assert.deepEqual([...new Set(accounts(path))].sort(), [...allowed].sort(), `${path} is open to more than its owner`);
  }

  // A file that was already there when this ran — the token written before any
  // of this existed is the one actually sitting on disk world-readable, so the
  // repair is the point rather than a nicety.
  //
  // On this machine the entries removed were real: `%TEMP%` granted Modify to a
  // sandbox group and to a second SID besides, and the credential file inherited
  // both.
  for (const path of [join(home, 'token'), join(home, 'subs', 'claude.json')]) {
    for (const who of accounts(path)) {
      assert.ok(allowed.has(who), `${path} still grants ${who}`);
    }
  }

  // And one created afterwards, which is what inheritance is for: this is not
  // re-run on every write, so a credential refreshed tomorrow has to land
  // locked without anyone asking.
  for (const who of accounts(join(home, 'subs', 'codex.json'))) {
    assert.ok(allowed.has(who), `a file created after the grant still grants ${who}`);
  }
});

test('a store that cannot be locked down does not stop the agent starting', () => {
  // Best effort, deliberately. This runs on the path that starts the agent, and
  // an agent that refuses to start because a permission could not be tightened
  // has turned a hardening step into an outage.
  const gone = join(tmpdir(), 'aida-acl-does-not-exist-9e2f1a');
  const res = restrictToOwner(gone);
  assert.equal(res.ok, false);
  assert.equal(typeof res.why, 'string');
  assert.doesNotThrow(() => restrictToOwner(null));
  assert.equal(restrictToOwner('').ok, false);
});

test('the second call on the same path spawns nothing', (t) => {
  const home = store();
  t.after(() => rmSync(home, { recursive: true, force: true }));

  assert.equal(restrictToOwner(home).ok, true);
  // Start-up touches the home more than once; a process spawn per touch would
  // be paid on every read of the config.
  assert.equal(restrictToOwner(home).why, 'already applied in this process');
  // And `force` is how a caller says "again anyway".
  assert.equal(restrictToOwner(home, { force: true }).ok, true);
});
