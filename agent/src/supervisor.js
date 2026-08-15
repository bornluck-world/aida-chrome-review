import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Keep the agent up across a native crash.
 *
 * A JavaScript error is already handled where it happens: a failed generation
 * disposes the model and the turn returns an error ([D?](../../SUMMARIZE.md)).
 * This exists for the other kind — llama.cpp aborting the whole process. When
 * that happens there is no exception to catch, no `uncaughtException`, no
 * `finally`: the process is simply gone, and anything running in it goes with
 * it. Twice in one session, both times with a local model resident on Vulkan,
 * both times silent.
 *
 * The only fix that keeps a service available through that is a second
 * process. So `npm start` runs this, and this runs the agent.
 *
 * **What the user sees:** the agent is back within a second, holding no model
 * — Load in the Models tab brings it back. That is the honest description; the
 * process does die, and this makes the outage short instead of permanent.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, 'index.js');

/** Restarts allowed inside `WINDOW_MS` before this gives up. */
const MAX_RESTARTS = 5;
const WINDOW_MS = 60_000;
const BACKOFF_MS = 500;

/**
 * Whether an exit deserves another go.
 *
 * Separated from the spawning so it can be tested without processes. Three
 * rules, and each one exists to avoid a specific bad outcome:
 *
 *   - A clean exit is the user stopping the agent. Restarting it would make
 *     Ctrl+C look broken.
 *   - `SIGINT` and `SIGTERM` are the same thing arriving as a signal.
 *   - A crash loop means the agent cannot start at all — a bad config, a port
 *     already taken. Restarting forever would bury the reason under a
 *     scrolling wall and peg a core.
 */
export function shouldRestart({ code, signal, recentRestarts }) {
  if (signal === 'SIGINT' || signal === 'SIGTERM') return { restart: false, why: 'stopped' };
  if (code === 0) return { restart: false, why: 'exited cleanly' };
  if (recentRestarts >= MAX_RESTARTS) {
    return { restart: false, why: `crashed ${recentRestarts} times in ${WINDOW_MS / 1000}s — not restarting again` };
  }
  return {
    restart: true,
    why: signal ? `killed by ${signal}` : `exited with code ${code}`,
  };
}

export function supervise({ entry = ENTRY, spawnFn = spawn, now = Date.now } = {}) {
  let child = null;
  let stopping = false;
  let restarts = [];

  const start = () => {
    child = spawnFn(process.execPath, [entry], { stdio: 'inherit' });

    child.on('exit', (code, signal) => {
      if (stopping) return;

      // Only crashes inside the window count, so an agent that runs for hours
      // and then dies once is not treated as a loop.
      const cutoff = now() - WINDOW_MS;
      restarts = restarts.filter((t) => t > cutoff);

      const verdict = shouldRestart({ code, signal, recentRestarts: restarts.length });
      if (!verdict.restart) {
        if (code !== 0 && signal !== 'SIGINT' && signal !== 'SIGTERM') {
          console.error(`\n[aida] agent ${verdict.why}. Start it again once the cause is fixed.`);
          process.exitCode = code ?? 1;
        }
        return;
      }

      restarts.push(now());
      console.error(
        `\n[aida] agent ${verdict.why} — restarting (${restarts.length}/${MAX_RESTARTS} within a minute).`
        + '\n[aida] A local model is no longer loaded; press Load in Models to bring it back.',
      );
      // **Not** unref'd, and that is the whole point of the line. Once the
      // child has exited there is nothing else holding the event loop open —
      // signal handlers do not count — so an unref'd timer lets Node exit
      // before it ever fires. Measured: the supervisor printed "restarting"
      // and then died, leaving the agent down with a log that claimed
      // otherwise.
      setTimeout(start, BACKOFF_MS);
    });
  };

  // Pass the signal on rather than dying and orphaning the child, which would
  // leave the port bound by a process nothing is watching.
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      stopping = true;
      child?.kill(sig);
    });
  }

  start();
  return { stop: () => { stopping = true; child?.kill('SIGTERM'); } };
}

// Only supervise when run directly, so importing this for a test starts nothing.
if (process.argv[1] && process.argv[1].endsWith('supervisor.js')) supervise();
