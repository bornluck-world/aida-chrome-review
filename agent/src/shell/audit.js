import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../logger.js';

/**
 * Append-only execution audit (§6.8).
 *
 * `origin` is recorded from the start even though only `local` exists today —
 * backfilling it across three call paths later is the kind of change nobody
 * gets around to, and after an incident it's the field that answers the
 * question that matters: who asked for this?
 *
 * `shell` is the second half of that question and arrived later, for the same
 * reason it now appears on the approval card: with one shell the command text
 * said which interpreter ran it, and with two it does not. `rm -rf .` and
 * `Remove-Item -Recurse .` are the same instruction to different machines, and
 * a log that records only the text cannot tell an incident reviewer which one
 * this was.
 */
export function createAudit(home) {
  const path = join(home, 'audit.log');

  function write(entry) {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
    try {
      appendFileSync(path, `${line}\n`, { mode: 0o600 });
    } catch (err) {
      // Never let an audit failure take down the request — but say so loudly.
      log.error('audit_write_failed', { message: err.message });
    }
  }

  return {
    path,
    requested: ({ id, command, origin, shell = null, decision, mode, reason }) =>
      write({ event: 'requested', id, origin, shell, decision, mode, reason, command }),
    decided: ({ id, origin, approved, by }) =>
      write({ event: 'decided', id, origin, approved, by }),
    // On `finished` as well as `requested`, and not only for symmetry: the two
    // lines are read independently. An incident review that starts from a
    // non-zero exit code and works backwards should not have to join to another
    // line to learn which interpreter produced it.
    finished: ({ id, origin, shell = null, exitCode, signal, ms, truncated, killed, error = null }) =>
      write({ event: 'finished', id, origin, shell, exitCode, signal, ms, truncated, killed, error }),
  };
}
