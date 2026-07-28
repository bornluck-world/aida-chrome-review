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
    requested: ({ id, command, origin, decision, mode, reason }) =>
      write({ event: 'requested', id, origin, decision, mode, reason, command }),
    decided: ({ id, origin, approved, by }) =>
      write({ event: 'decided', id, origin, approved, by }),
    finished: ({ id, origin, exitCode, signal, ms, truncated, killed }) =>
      write({ event: 'finished', id, origin, exitCode, signal, ms, truncated, killed }),
  };
}
