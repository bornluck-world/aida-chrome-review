import { execFile } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
 * well short of forever. Killing the process closes the window with it, which
 * is the whole cleanup.
 */
const PICK_TIMEOUT_MS = 5 * 60_000;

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

export function createFilePicker({ shells, platform = process.platform }) {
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
          execFile(
            command,
            target.args(target.script, { startIn, title }),
            // `windowsHide` is about the *console*, not about the dialog: it
            // stops a PowerShell window flashing up behind it. The dialog is a
            // window this process creates itself and is unaffected.
            { timeout: PICK_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
            (err, stdout, stderr) => {
              if (err?.killed) {
                return reject(Object.assign(
                  new Error('The file dialog was left open too long and has been closed.'),
                  { code: 'picker_timeout' },
                ));
              }
              if (err && !stdout) {
                return reject(Object.assign(
                  new Error(String(stderr || err.message || '').trim() || 'the file dialog failed'),
                  { code: 'picker_failed' },
                ));
              }
              resolve(String(stdout).trim());
            },
          );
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
