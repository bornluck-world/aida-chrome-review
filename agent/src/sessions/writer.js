import { writeFile, rename, unlink } from 'node:fs/promises';

import { log } from '../logger.js';

/**
 * Serialized, coalesced, atomic file writes.
 *
 * Three separate problems, and the reason they are solved in one place is that
 * the obvious fix for the first one causes the other two.
 *
 * **It was `writeFileSync`.** A conversation is one JSON file rewritten whole
 * on every save, and the write blocked the event loop for as long as it took —
 * which on a long transcript stalls *every* open stream on the agent, because
 * there is one loop and the streams are on it. That is the reason to go async.
 *
 * **But async writes race, where sync ones could not.** Two saves of the same
 * conversation arriving together were previously serialized by the fact that
 * nothing could interleave; `await writeFile` twice, and the two are in flight
 * at once against one path, and which one lands last is the scheduler's
 * opinion. So the queue is not an optimisation — it is what buys back the
 * guarantee that being synchronous used to give for free.
 *
 * **And a whole-file rewrite is not atomic.** `writeFile` truncates and then
 * fills; a crash, a power cut or a killed process in between leaves a
 * half-written transcript, and the old one is already gone. Writing to a
 * temporary beside it and renaming makes the swap a single directory
 * operation, so a reader sees the old file or the new one and never a
 * truncated one.
 *
 * **Coalescing, and why it is safe.** A run of saves for one conversation
 * collapses to one pending write, because the in-memory session is the source
 * of truth and every save writes *all* of it — so the newest state supersedes
 * the ones queued behind it rather than being appended to them. `produce` is
 * called at write time, not at enqueue time, which is what makes that true:
 * the write that eventually runs serialises the state as it is *then*. Ten
 * keystrokes of a title become one write, and the file still ends up holding
 * the tenth.
 *
 * What this deliberately does **not** do is make the in-memory update async.
 * The revision check that keeps two devices from overwriting each other
 * ([D216](../../../SUMMARIZE.md#d216)) is a read-modify-write across
 * `routes/sessions.js` and `store.js` that is atomic only because nothing
 * awaits inside it. The disk write moves off that path; the mutation stays on
 * it.
 */

/**
 * A temporary name that no other writer will pick.
 *
 * The pid matters because two agents can run against one `.aida` — the start
 * scripts offer 19222 and 19223 — and a fixed `.tmp` would have them renaming
 * each other's half-written files. The counter matters because one process
 * writes the same path repeatedly.
 *
 * It ends in `.tmp` rather than `.json` on purpose: the store's loader skips
 * anything that does not end in `.json`, so a temporary left behind by a
 * killed process is invisible to it rather than being read as a conversation.
 */
let ticket = 0;
const tempName = (path) => `${path}.${process.pid}.${(ticket = (ticket + 1) % 1e6)}.tmp`;

export function createWriter() {
  /**
   * The one write waiting behind the one running, per path.
   *
   * `produce` is the newest caller's, `waiters` is everyone who asked while it
   * sat here — all of them are answered by the single write that results,
   * which is the whole point of coalescing. Losing a waiter here would hang a
   * `flush()` forever, so they accumulate rather than replace.
   */
  const queued = new Map();
  /**
   * The drain in progress per path, which is both the lock and the thing
   * `flush` waits on. Holding the promise rather than a boolean is what lets
   * `flush` ride the write that is already happening instead of scheduling
   * another one to find out when it ended.
   */
  const draining = new Map();
  /**
   * The last write error per path, held for `flush` to raise.
   *
   * A queued write is usually nobody's promise: `create`, `update` and `hide`
   * all fire and forget, because the map is the source of truth and the disk
   * is a consequence. So a rejecting write promise would be an *unhandled*
   * rejection — which Node turns into a process exit — and one transient
   * `ENOSPC` on a session file would take the agent down with it.
   *
   * So `write` never rejects, and the error is kept here instead. `flush`
   * raises it, which puts it back exactly where it used to be: the route that
   * waits for the save is the one that learns the save failed, and answers
   * 500 as it did when the write was synchronous.
   */
  const failures = new Map();

  async function writeOnce(path, produce, mode) {
    const temp = tempName(path);
    try {
      // The temporary carries the mode, and the rename keeps it, so the file
      // is never readable more widely for a moment in between.
      await writeFile(temp, produce(), mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
      await rename(temp, path);
    } catch (err) {
      // Best effort: a failed rename leaves the temporary behind, and leaving
      // litter is better than throwing a second error over the first.
      await unlink(temp).catch(() => {});
      throw err;
    }
  }

  /** Write everything queued for one path, including whatever arrives meanwhile. */
  async function drain(path) {
    while (queued.has(path)) {
      const { produce, waiters, mode } = queued.get(path);
      queued.delete(path);
      let failure = null;
      try {
        await writeOnce(path, produce, mode);
      } catch (err) {
        failure = err;
        failures.set(path, err);
        log.error('session_write_failed', { path, message: err?.message });
      }
      // Resolved either way — see `failures` for why a rejection here would be
      // the agent's last act rather than a reported error.
      for (const waiter of waiters) waiter.resolve(failure ?? null);
    }
  }

  /**
   * Make sure something is draining `path`, exactly once.
   *
   * The bookkeeping looks heavier than "delete it in a `finally`" because that
   * version deadlocks, and it does so on the path a caller is most likely to
   * take: `await write(...)` rejects, and the handler writes again. The
   * rejection runs as a microtask *before* the drain's own `finally`, so the
   * new write finds `draining` still occupied, declines to start a drain, and
   * is then orphaned a moment later when the entry is cleared with the queue
   * no longer being looked at.
   *
   * So clearing the entry, answering `flush`, and re-checking the queue all
   * happen in one synchronous callback — nothing can slip between them.
   */
  function kick(path) {
    if (draining.has(path)) return;
    let settle;
    draining.set(path, new Promise((resolve) => { settle = resolve; }));
    drain(path).finally(() => {
      draining.delete(path);
      settle();
      if (queued.has(path)) kick(path);
    });
  }

  return {
    /**
     * Write `produce()` to `path`, eventually and exactly once per burst.
     *
     * Returns a promise that resolves — never rejects — when the write that
     * answers *this* call has been attempted, with the error if there was one.
     * Callers that do not care need not await it, which is most of them;
     * `flush` is where a failure is raised.
     *
     * `mode` is the file's permission bits, for a file that must not be read
     * by other accounts (`0o600`). Left out, the process default applies, as
     * it always has for a session file.
     */
    write(path, produce, { mode } = {}) {
      const entry = queued.get(path) ?? { produce, waiters: [] };
      // The newest state wins; the waiters behind it are all answered by it.
      entry.produce = produce;
      entry.mode = mode;
      const settled = new Promise((resolve) => entry.waiters.push({ resolve }));
      queued.set(path, entry);
      kick(path);
      return settled;
    },

    /**
     * Whether a write of `path` is queued or under way: while one is, what
     * is in memory is newer than what is on disk, and reading the file back
     * would put the older state over it.
     */
    pending(path) {
      return queued.has(path) || draining.has(path);
    },

    /**
     * Resolves when nothing is queued or in flight for `path`.
     *
     * The loop turns again because a write can arrive while the drain it is
     * waiting on is finishing, and a flush that returned then would be
     * answering about the wrong write.
     */
    async flush(path) {
      while (draining.has(path)) await draining.get(path).catch(() => {});
      const failure = failures.get(path);
      if (failure) {
        // Raised once. A route that retries the save deserves to be told about
        // its own attempt, not about the one before it.
        failures.delete(path);
        throw failure;
      }
    },

    /**
     * Everything, for shutdown and for tests.
     *
     * Every path is waited on before anything is raised, so one failing
     * conversation does not leave the rest of them unwritten on the way out.
     */
    async flushAll() {
      let first = null;
      while (draining.size) {
        for (const path of [...draining.keys()]) {
          try {
            await this.flush(path);
          } catch (err) {
            first ??= err;
          }
        }
      }
      if (first) throw first;
    },

    /** Whether anything is outstanding — asserted by tests, not used in anger. */
    get idle() {
      return queued.size === 0 && draining.size === 0;
    },
  };
}
