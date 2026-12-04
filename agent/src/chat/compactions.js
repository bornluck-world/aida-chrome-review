/**
 * Which conversations are being compacted, and by whom (D236).
 *
 * A compaction replaces the live part of a transcript with a summary. A turn
 * started while one is running answers the conversation that is about to stop
 * existing: the reply lands against lines the summary has just swallowed, and
 * the two saves race to decide which version of the conversation survives. On
 * one device that was never possible — the button that starts a compaction is
 * the same button that would have to be free to send — but the point of this
 * agent is that there is more than one device.
 *
 * So the lock lives here, with the agent, and every device is told. It is a
 * registry rather than a flag on the session: a compaction is a running thing
 * like a turn or a job, it can be stopped by name, and it must not survive the
 * thing it belongs to.
 *
 * **It clears itself.** The route removes its entry in a `finally`, so an
 * answer, a refusal, a stop and a thrown error all release it. The expiry
 * below is the backstop for the case the `finally` cannot cover — the process
 * being killed mid-compaction — and for that one a restart clears it anyway,
 * since nothing here is written to disk. A conversation nobody can send to,
 * because of a compaction nobody is running, is the one outcome worth this
 * much care.
 */

/** Longer than any compaction anyone has measured; short enough to unstick a day. */
export const COMPACT_LOCK_MS = 10 * 60_000;

export function createCompactions() {
  /** id → { control, sessionId, startedAt, progress } */
  const running = new Map();

  /** Anything older than the expiry is not a lock, whatever the map says. */
  function sweep(now = Date.now()) {
    for (const [id, entry] of running) {
      if (now - entry.startedAt > COMPACT_LOCK_MS) running.delete(id);
    }
  }

  return {
    /**
     * Note a compaction that has started.
     *
     * An unnamed one still runs and still locks: the name is only how a stop
     * finds it, and a conversation being compacted by a caller that cannot
     * stop it is no less being compacted.
     */
    start(id, { sessionId = null, control = null } = {}) {
      sweep();
      const key = id ?? `anon-${Math.random().toString(36).slice(2)}`;
      running.set(key, { control, sessionId, startedAt: Date.now() });
      return key;
    },

    done(key) {
      return running.delete(key);
    },

    /** What it is doing now (D563), for a device that arrives while it runs. */
    progress(key, snapshot) {
      const entry = running.get(key);
      if (entry) entry.progress = snapshot ?? null;
    },

    /** The newest snapshot of the compaction running against this conversation, or null. */
    progressFor(sessionId) {
      if (!sessionId) return null;
      sweep();
      for (const entry of running.values()) if (entry.sessionId === sessionId && entry.progress) return entry.progress;
      return null;
    },

    /** The controller to abort, for a stop that names one. */
    control: (id) => running.get(id)?.control ?? null,

    /**
     * The compaction running against this conversation, whoever started it.
     *
     * A stop used to need the compaction's own name, which only the device
     * that started it has — so the one control over a run going nowhere was
     * on the one screen that might have been closed. Every device knows which
     * conversation it is looking at, and that is enough to stop what is
     * holding it (D237).
     */
    forSession(sessionId) {
      if (!sessionId) return null;
      sweep();
      for (const [id, entry] of running) {
        if (entry.sessionId === sessionId) return { id, control: entry.control };
      }
      return null;
    },

    /** Whether this conversation is being compacted right now. */
    busy(sessionId) {
      if (!sessionId) return false;
      sweep();
      for (const entry of running.values()) if (entry.sessionId === sessionId) return true;
      return false;
    },

    /** For the sweep's own test, and for a status route to count. */
    size: () => running.size,
  };
}
