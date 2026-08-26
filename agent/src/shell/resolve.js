import { spawnSync } from 'node:child_process';
import { SHELLS, preferredShellOrder, shellById } from './shells.js';

/**
 * Find the shells this machine actually has, once, at startup.
 *
 * Two reasons it happens here rather than at the first command. `/health` can
 * report what is available, so "why is there no shell tool?" has an answer
 * before anyone runs anything; and a missing shell surfaces as a named state
 * rather than as an ENOENT the first time a model reaches for it.
 *
 * **Measured, never inherited from the platform.** It would be shorter to say
 * "win32 means PowerShell" and skip the probing, and it would be wrong in both
 * directions: a Windows machine can have git-bash or WSL on PATH, and a Mac can
 * have `pwsh` from Homebrew. The platform decides the *preference order*
 * ([`preferredShellOrder`](./shells.js)); what is installed decides the answer.
 * This is the same rule the model catalogue follows for `tools` and `images` —
 * a capability is something you check for, not something you read off a card.
 */

/**
 * How long a candidate has to say what version it is.
 *
 * A timeout here does not report a slow shell - it reports **no shell**,
 * because a candidate that does not answer is skipped and a descriptor whose
 * candidates are all skipped resolves to `null`. The tool then disappears
 * from the enum, `/health` says PowerShell is absent on a machine that has
 * it, and the model is told it cannot run commands. That is a large
 * consequence for a small deadline, and the deadline was five seconds.
 *
 * Five is not much for what is being measured. `pwsh -NoProfile -Command
 * $PSVersionTable.PSVersion.Major` is a cold .NET start, and on Windows it
 * happens with an antivirus watching the image load and, on a first run after
 * boot, with nothing in the file cache.
 *
 * **The cost of raising it is bounded and rarely paid.** An absent binary
 * throws ENOENT at once and spends none of this; only one that exists and
 * hangs does. So the worst case is a machine where a shell is installed and
 * broken, which delays startup once rather than producing a wrong answer for
 * the life of the process.
 */
const PROBE_TIMEOUT_MS = 20_000;

/**
 * Probe one shell.
 *
 * A candidate that is absent throws ENOENT, and one that is present but broken
 * exits non-zero; both mean "try the next name". The version is worth having
 * beyond the display: PowerShell's colour handling differs before 7.2, and
 * bash 3.2 — still what macOS ships — has no associative arrays, which is the
 * first thing a generated script trips over.
 */
function probe(descriptor) {
  for (const bin of descriptor.candidates) {
    try {
      const result = spawnSync(bin, descriptor.probeArgs, {
        encoding: 'utf8',
        timeout: PROBE_TIMEOUT_MS,
        windowsHide: true,
      });
      if (result.status === 0) {
        return { id: descriptor.id, label: descriptor.label, bin, major: descriptor.parseVersion(result.stdout) };
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * @typedef {Object} ResolvedShells
 * @property {Record<string, {id,label,bin,major}>} found  by id, only what is installed
 * @property {string|null} defaultId  which one a job gets when nobody says
 * @property {string[]} ids           installed ids, in preference order
 */

/**
 * @param {{ platform?: string, preferred?: string|null, candidates?: Record<string,string[]> }} options
 *   `preferred` is `config.defaultShell` — a request, not an override. Naming a
 *   shell that is not installed must not leave the machine with no shell at
 *   all, so it falls back to the platform order and the caller can see that it
 *   did by comparing `defaultId` against what it asked for.
 */
export function resolveShells({ platform = process.platform, preferred = null, probeShells = true } = {}) {
  const found = {};
  // `probeShells: false` is the "execution is off everywhere" path. Probing
  // costs one process spawn per shell, which is nothing once and measurable
  // across a test suite that builds an app per case — and a machine with no
  // execution enabled has no use for the answer.
  if (probeShells) {
    for (const id of Object.keys(SHELLS)) {
      const hit = probe(SHELLS[id]);
      if (hit) found[id] = hit;
    }
  }

  const order = preferredShellOrder(platform).filter((id) => found[id]);
  const defaultId = (preferred && found[preferred] ? preferred : order[0]) ?? null;

  return {
    found,
    ids: order,
    defaultId,
    /**
     * The descriptor plus the binary, or null. This is what a job needs.
     *
     * **A named shell that is not installed resolves to nothing**, rather than
     * to the default. Falling back would be the friendlier-looking behaviour
     * and the wrong one: a PowerShell command handed to bash fails with
     * `Get-ChildItem: command not found`, which reads as a broken command
     * rather than as a wrong shell, and the model then rewrites something that
     * was never wrong — [D53](../../../SUMMARIZE.md#d53)'s treadmill. Only an
     * absent request takes the default, because absent means "you choose".
     */
    get(id) {
      if (id != null && id !== '' && !found[id]) return null;
      const wanted = id || defaultId;
      if (!wanted) return null;
      const descriptor = shellById(wanted);
      return descriptor ? { ...descriptor, bin: found[wanted].bin, major: found[wanted].major } : null;
    },
    /** What `/health` and the tool enum are built from. */
    list() {
      return order.map((id) => ({ ...found[id] }));
    },
  };
}

/**
 * The old single-shell entry point, kept because two callers still want exactly
 * PowerShell and nothing else: `desktop/capture.js` on Windows, whose script is
 * `.ps1` and cannot be anything else, and `runner.test.js`, which skips itself
 * when there is none.
 *
 * Everything that means "a shell" rather than "PowerShell specifically" should
 * be going through `resolveShells`.
 */
export function resolvePowerShell({ candidates = SHELLS.powershell.candidates } = {}) {
  return probe({ ...SHELLS.powershell, candidates });
}
