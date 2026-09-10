import { chmodSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';

import { log } from './logger.js';

/**
 * Make a path readable by its owner and nobody else — on Windows too.
 *
 * Every sensitive write in this agent already passes `mode: 0o600`, and every
 * directory `mode: 0o700`: the token, the paired origins, the panel state, the
 * API keys, every subscription credential. **NTFS ignores all of it.** Measured
 * on this machine before this file existed:
 *
 * ```
 * .aida/token              mode 644
 * .aida/subs/claude.json   mode 644   ← holds a refresh token
 * .aida/subs/codex.json    mode 644   ← holds a refresh token
 * ```
 *
 * So the mode argument was documentation. `chmodSync` on Windows only toggles
 * the read-only attribute, which is why nothing ever reported it and why the
 * two mode assertions in the suite read as platform quirks rather than as the
 * finding they are ([D191](../../SUMMARIZE.md#d191)).
 *
 * **The directory, not each file.** One grant on `.aida` with inheritable
 * entries covers `token`, `panel.json`, `keys/`, `subs/` and `sessions/`, and a
 * second pass over the children makes the files already there inherit it.
 * Doing it per write would mean spawning a process on every credential refresh.
 *
 * **`/T` on the grant is the trap, and it is not a subtle one.** The obvious
 * single call — `/inheritance:r /grant:r "user:(OI)(CI)F" /T` — applies
 * `/inheritance:r` to every child as well, stripping the entries they inherited,
 * while `(OI)(CI)` on a *file* is inherit-only and grants that file nothing. The
 * files end up with an **empty DACL**: not world-readable, not owner-readable,
 * unopenable. Measured in a temp store before this went near a real one — the
 * next read was `EPERM` on the agent's own token.
 *
 * So the grant is set on the directory alone and each child is `/reset`
 * separately, which restores inheritance and hands it the entries just set.
 * **Named explicitly, never as `<dir>\*`**: that second shape looks like the
 * obvious way to say "the children" and is not — `icacls` resolved the pattern
 * against sibling directories in `%TEMP%` and applied `/reset` to the store
 * itself, undoing the grant one line above it. Measured the same way.
 *
 * **Owner and SYSTEM, which is what `0600` means.** `/inheritance:r` drops
 * what was inherited from the parent — the entry that made these files
 * world-readable — and the two grants put back the owner and `S-1-5-18`.
 * Another *user* is locked out; another process of the same user is not, which
 * is exactly the guarantee POSIX `0600` gives and no more. SYSTEM stays because
 * removing it takes the machine's own services with it, and a credential store
 * the platform cannot service is a different problem, not a smaller one.
 *
 * **Best effort, always.** A failure here is logged and returned, never thrown:
 * this runs on the path that starts the agent, and an agent that refuses to
 * start because a permission could not be tightened has turned a hardening step
 * into an outage.
 */

/** `domain\user` when Windows will say, else the bare account name. */
let principal = null;
function owner() {
  if (principal) return principal;
  try {
    // `whoami` gives the qualified name, which is what `icacls` wants on a
    // domain-joined machine — a bare username is ambiguous there.
    principal = execFileSync('whoami', { encoding: 'utf8', windowsHide: true }).trim();
  } catch {
    principal = null;
  }
  if (!principal) {
    try { principal = userInfo().username; } catch { principal = null; }
  }
  return principal;
}

/** Paths already done in this process, so start-up spawns one `icacls` at most. */
const done = new Set();

export function restrictToOwner(path, { force = false } = {}) {
  if (!path) return { ok: false, why: 'no path' };
  if (!force && done.has(path)) return { ok: true, why: 'already applied in this process' };

  if (process.platform !== 'win32') {
    // The mode was never the broken half here.
    try {
      const dir = statSync(path).isDirectory();
      chmodSync(path, dir ? 0o700 : 0o600);
      done.add(path);
      return { ok: true, why: 'chmod' };
    } catch (err) {
      return { ok: false, why: err?.message ?? 'chmod failed' };
    }
  }

  const who = owner();
  if (!who) return { ok: false, why: 'could not name the current user' };

  try {
    const run = (args) => execFileSync('icacls', args, {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });

    // The directory itself, and **no `/T`** — see the note above.
    run([
      path,
      // Drop what was inherited. This is the entry that made a refresh token
      // readable by every account on the machine.
      '/inheritance:r',
      // `(OI)(CI)` so files and directories created later inherit it, which is
      // what makes one grant cover the whole store.
      '/grant:r', `${who}:(OI)(CI)F`,
      // The locale-independent SID, deliberately: `SYSTEM` is a localised name
      // and this has to work on a machine that does not run in English.
      '/grant:r', '*S-1-5-18:(OI)(CI)F',
    ]);

    // What is already in there. `/reset` restores inheritance on each child, so
    // it takes the entries just set above instead of the ones it was created
    // with — which is the whole repair: a token written before this existed is
    // the one actually sitting on disk world-readable. `/T` covers each child's
    // own subtree, so `subs/` and `sessions/` are one call each.
    let children = [];
    try { children = readdirSync(path); } catch { children = []; }
    for (const name of children) {
      // Best effort per child. One that cannot be reset is worth carrying on
      // past — the alternative is a half-locked store and no agent.
      try { run([join(path, name), '/reset', '/T', '/C', '/Q']); } catch { /* keep going */ }
    }

    done.add(path);
    return { ok: true, why: 'icacls' };
  } catch (err) {
    // Named once rather than silently: a store that could not be locked down is
    // worth knowing about, and it is not worth failing to start over.
    log.warn('acl_not_applied', { path, detail: err?.message ?? String(err) });
    return { ok: false, why: err?.message ?? 'icacls failed' };
  }
}
