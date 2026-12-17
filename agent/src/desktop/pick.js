import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { killTree } from '../shell/runner.js';
import { log } from '../logger.js';

/**
 * The machine's own file dialog, opened for the panel.
 *
 * A browser cannot do this. `<input type="file">` gives a `File` with a name
 * and no directory, and the File System Access API withholds the path just as
 * firmly — both by design, because a web page learning where things live on
 * your disk is the thing they are preventing. But Attach sends a *path*: the
 * contents are never uploaded, the model reads what it needs with the shell
 * ([`routes/files.js`](../routes/files.js)), and a name with no directory is
 * not something anything can read. So the dialog is opened here, by the half
 * of AIDA that is already on the machine and already trusted with it.
 *
 * **Windows and macOS, and it says which.** There is no Linux arm yet;
 * `picker_unsupported` is a first-class answer with a reason attached, and the
 * panel keeps its typed path box for exactly this case. Adding an arm is
 * adding an entry to `PLATFORMS` and a script beside `pick.ps1`, which is how
 * `capture.js` is built and for the same reason — `pick.sh` was added that way.
 *
 * What differs between the two arms is genuinely platform rather than style,
 * and each script says so in its own head: Windows builds the dialog out of
 * WinForms on a single-threaded apartment behind an invisible owner window,
 * macOS says `choose file` and is done. Everything below this comment is
 * written once, because both answer with the same line of JSON.
 *
 * **Nothing here is a tool.** No model can open a dialog on somebody's screen
 * and read back where they keep their files. It happens because a person
 * pressed Browse.
 */
const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Which script, which shell, and how it is invoked.
 *
 * Keyed by platform rather than by shell, exactly as `capture.js` is: this is
 * one of the few places where the shell is not a choice. `pick.ps1` is
 * PowerShell and can be nothing else, and `pick.sh` needs what macOS ships. A
 * machine with both shells still gets the script written for its own
 * operating system.
 *
 * `missing` is the code for "this platform has a dialog and the shell it needs
 * is not installed", which is a different thing from having no arm at all —
 * they send you somewhere different, so they stay apart.
 */
const PLATFORMS = {
  win32: {
    shell: 'powershell',
    missing: 'no_powershell',
    missingDetail: 'No PowerShell on this machine, so the file dialog cannot be opened.',
    script: join(HERE, 'pick.ps1'),
    args: (script, opts) => [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      // Before `-File`, where it is read as a host switch rather than as an
      // argument to the script. A WinForms dialog on a multi-threaded
      // apartment hangs; `powershell.exe` is STA already and `pwsh` takes this.
      '-STA',
      '-File', script,
      ...(opts.startIn ? ['-StartIn', opts.startIn] : []),
      '-Title', opts.title,
    ],
  },
  darwin: {
    shell: 'bash',
    missing: 'no_bash',
    missingDetail: 'No bash on this machine, so the file dialog cannot be opened.',
    script: join(HERE, 'pick.sh'),
    args: (script, opts) => [
      '--noprofile', '--norc', script,
      ...(opts.startIn ? ['--start-in', opts.startIn] : []),
      '--title', opts.title,
    ],
  },
};

/**
 * How long a dialog may stand open.
 *
 * Long, because the deadline is not a guess at how fast somebody picks a file
 * — it is there so a dialog nobody ever answers cannot hold a process open
 * until the agent restarts. Five minutes is well past browsing to a folder and
 * well short of forever.
 *
 * **Closing it is a tree kill, not a `kill`.** On Windows the dialog *is* the
 * PowerShell process, so signalling the child was the whole cleanup. Off
 * Windows it is a grandchild — bash spawns `osascript` and waits on it — and
 * signalling bash left both of them running, reparented to init, with whatever
 * they were holding still on screen. Measured after every timeout, which is
 * why this no longer uses `execFile`'s own `timeout`: that one signals the
 * child and nothing below it.
 *
 * A seam rather than a constant reached for directly, the same way `platform`
 * is: a test that had to wait five real minutes to watch the cleanup would not
 * be written, and the one thing worth asserting about the number itself — that
 * it is still five minutes — is asserted separately.
 *
 * **`spawn`, not `execFile`, and that is the whole reason.** `execFile` builds
 * its own options for `spawn` out of a fixed list — cwd, env, uid, gid, shell,
 * windowsHide — and **`detached` is not on it**. Passing it there is accepted
 * in silence and dropped, the child stays in the agent's own process group,
 * and `killTree`'s negative pid then names a group this process is *in*: the
 * kill fails `ESRCH` and the grandchild runs on. Measured — `pgid` was the
 * agent's, not the child's.
 */
const PICK_TIMEOUT_MS = 5 * 60_000;

/**
 * How long `pick.sh` gets to close its dialog before the tree kill.
 *
 * On macOS the dialog is an app `open` launched (pick.sh says why), so it is
 * no descendant of the script and the tree kill cannot reach it. TERM first:
 * the script traps it and closes the app by the pid the app wrote down. Then
 * the kill, for whatever did not listen. Windows has no TERM to send and no
 * such app: `taskkill /T` is the whole cleanup there.
 */
const TERM_GRACE_MS = 1_000;

/**
 * What the script said, as the shape the route wants.
 *
 * Its own function because the interesting part of it is a trap that only
 * shows up on the commonest case: `ConvertTo-Json` unwraps a one-element array
 * into a scalar, so picking *one* file — which is most picks — comes back as a
 * bare string where four come back as a list. Driving a dialog to test that
 * would need a person; this does not.
 */
export function parseAnswer(out) {
  let answer;
  try {
    answer = JSON.parse(out);
  } catch {
    throw Object.assign(
      new Error(`the file dialog answered with ${out.slice(0, 200) || 'nothing'}`),
      { code: 'picker_unreadable' },
    );
  }

  if (!answer.ok) {
    throw Object.assign(
      new Error(answer.detail ?? 'the file dialog failed'),
      { code: answer.error ?? 'picker_failed' },
    );
  }
  if (answer.cancelled) return { paths: [], cancelled: answer.cancelled };

  const list = answer.paths ?? [];
  const paths = (Array.isArray(list) ? list : [list]).filter((p) => typeof p === 'string' && p);
  return { paths };
}

export function createFilePicker({ shells, platform = process.platform, timeoutMs = PICK_TIMEOUT_MS }) {
  const target = PLATFORMS[platform] ?? null;
  /**
   * One dialog at a time.
   *
   * Browse pressed twice puts two modal windows on the screen — on Windows two
   * dialogs behind two different invisible owners, on macOS two `choose file`
   * prompts — and the one you answer is not necessarily the one whose request
   * is still waiting. Refusing the second is both simpler and what the screen
   * already implies.
   */
  let open = false;

  const bin = () => {
    // `absent` on both, so the route can answer 503 for "this machine cannot"
    // without keeping a list of codes that means the same thing. A list is the
    // trap: the next platform arm adds a code, nobody updates the list, and a
    // missing capability starts reporting as a failure to retry.
    if (!target) {
      throw Object.assign(
        new Error(`There is no file dialog for ${platform} yet — type the path instead.`),
        { code: 'picker_unsupported', absent: true },
      );
    }
    const found = shells?.found?.[target.shell];
    if (!found?.bin) {
      throw Object.assign(
        new Error(target.missingDetail),
        { code: target.missing, absent: true },
      );
    }
    return found.bin;
  };

  return {
    /** Whether asking is worth offering at all — the panel hides Browse when not. */
    available() {
      try {
        bin();
        return true;
      } catch {
        return false;
      }
    },

    /**
     * Put the dialog up and wait. Resolves `{ cancelled }` when it is dismissed.
     *
     * @param {{ startIn?: string, title?: string }} opts
     * @returns {Promise<{ paths: string[], cancelled?: string }>}
     */
    async pick({ startIn = null, title = 'Attach files' } = {}) {
      const command = bin();
      if (open) {
        throw Object.assign(
          new Error('A file dialog is already open — answer that one first.'),
          { code: 'picker_busy' },
        );
      }
      open = true;

      let out;
      try {
        out = await new Promise((resolve, reject) => {
          let timer = null;
          let timedOut = false;
          let closed = false;
          const child = spawn(
            command,
            target.args(target.script, { startIn, title }),
            {
              // `windowsHide` is about the *console*, not about the dialog: it
              // stops a PowerShell window flashing up behind it. The dialog is a
              // window this process creates itself and is unaffected.
              windowsHide: true,
              // So the child leads a process group of its own and the tree kill
              // has something to signal. `killTree` says why the negative pid
              // only means the group when this is set.
              detached: process.platform !== 'win32',
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          );

          // One line of JSON is the whole contract, so a script that decides to
          // print a megabyte is a script that has gone wrong. Capped rather
          // than trusted, the way `execFile`'s `maxBuffer` was.
          let stdout = '';
          let stderr = '';
          const cap = 1024 * 1024;
          // Decoded as a stream: a path's Chinese letter split between two
          // chunks would otherwise come out as two broken halves (D651).
          child.stdout.setEncoding('utf8');
          child.stderr.setEncoding('utf8');
          child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d; });
          child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d; });

          child.on('error', (err) => {
            if (timer) clearTimeout(timer);
            reject(Object.assign(
              new Error(err.message || 'the file dialog failed'),
              { code: 'picker_failed' },
            ));
          });

          child.on('close', (code) => {
            closed = true;
            if (timer) clearTimeout(timer);
            if (timedOut) {
              return reject(Object.assign(
                new Error('The file dialog was left open too long and has been closed.'),
                { code: 'picker_timeout' },
              ));
            }
            // A script that answered is believed even when it exited badly:
            // both scripts report their own failures as JSON and exit 0, so a
            // non-zero code with output is a host complaining on the way past.
            if (code !== 0 && !stdout) {
              return reject(Object.assign(
                new Error(stderr.trim() || `the file dialog failed (exit ${code})`),
                { code: 'picker_failed' },
              ));
            }
            resolve(String(stdout).trim());
          });

          timer = setTimeout(() => {
            timedOut = true;
            if (process.platform === 'win32') return killTree(child.pid);
            try {
              process.kill(-child.pid, 'SIGTERM');
            } catch {
              /* already gone */
            }
            // Only while it is still there: a group id is reused once its
            // processes are gone, and the next owner is somebody else's.
            setTimeout(() => { if (!closed) killTree(child.pid); }, TERM_GRACE_MS).unref();
          }, timeoutMs);
        });
      } finally {
        open = false;
      }

      const answer = parseAnswer(out);
      if (answer.cancelled) {
        log.info('file_pick_cancelled', { why: answer.cancelled });
        return answer;
      }
      // The count, never the paths: where somebody keeps their files is theirs,
      // and the log is read by whoever can read the log.
      log.info('file_picked', { count: answer.paths.length });
      return answer;
    },
  };
}
