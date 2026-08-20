import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { log } from '../logger.js';

/**
 * Photographs of the screen, rather than of a page.
 *
 * The browser can be captured through CDP ([D133](../../../SUMMARIZE.md#d133)),
 * and everything else cannot: an editor, a terminal, a PDF viewer, the desktop
 * itself. Those come from the operating system — through PowerShell and GDI on
 * Windows, through bash and `screencapture` on macOS.
 *
 * **One contract, two scripts.** Both answer with a single line of JSON and
 * both report a cancelled interactive capture as `ok:true, cancelled:<why>`
 * rather than as a failure, so everything below this comment is written once.
 * What differs is genuinely platform, not style: macOS has no "whole virtual
 * desktop" capture and no non-interactive "the window in front", and both of
 * those are stated by the script rather than smoothed over here.
 *
 * **This is a panel action, never a tool.** It is not in `toolsFor` and no
 * model can call it — a desktop capture takes in whatever happens to be
 * visible, including windows that have nothing to do with the conversation. It
 * adds nothing to a model's reach either: anything with `run_shell` could
 * already photograph the screen, behind the approval card, which is where a
 * model-initiated capture belongs.
 *
 * **The bytes go through a file, not through stdout.** A full-screen PNG is a
 * megabyte or two, and the shell runner caps output on purpose. So the script
 * writes the image and prints only its size and where it went; Node reads it
 * and deletes it. Nothing has to reason about how much of a picture fits down
 * a pipe.
 */
const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Which script, which shell, and how it is invoked.
 *
 * Keyed by platform rather than by shell, because this is the one place in the
 * agent where the shell is not a choice: `capture.ps1` is PowerShell and can be
 * nothing else, and `capture.sh` needs the tools macOS ships. A machine with
 * both shells still gets the script written for its own operating system.
 */
const PLATFORMS = {
  win32: {
    shell: 'powershell',
    script: join(HERE, 'capture.ps1'),
    args: (script, opts) => [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-Mode', opts.mode,
      ...(opts.out ? ['-Out', opts.out] : []),
      '-Monitor', String(opts.monitor ?? 0),
      ...(opts.timeoutSeconds ? ['-OverlayTimeoutSeconds', String(opts.timeoutSeconds)] : []),
    ],
  },
  darwin: {
    shell: 'bash',
    script: join(HERE, 'capture.sh'),
    args: (script, opts) => [
      '--noprofile', '--norc', script,
      '--mode', opts.mode,
      ...(opts.out ? ['--out', opts.out] : []),
      '--monitor', String(opts.monitor ?? 0),
      ...(opts.timeoutSeconds ? ['--timeout', String(opts.timeoutSeconds)] : []),
    ],
  },
};

/** A capture is quick; a drag waits on a person and gets the same 45s the browser's does. */
const QUICK_TIMEOUT_MS = 30_000;
const REGION_TIMEOUT_SECONDS = 45;

export const MODES = ['desktop', 'monitor', 'window', 'region'];

/**
 * Antivirus refused to let the script run at all.
 *
 * A screenshot script is, by construction, the thing malware signatures for
 * screenshot tools describe, so this is a live possibility on any machine and
 * not a one-off. Defender blocks it at *parse* time, which arrives as a
 * PowerShell `ParserError` — telling the user their syntax is wrong, about a
 * file they did not write and cannot fix.
 *
 * Recognised so the panel can say what actually happened. No suggestion to add
 * an exclusion: that is a permanent hole in somebody's defences, and if it is
 * to be opened it should be their idea, not a screenshot button's.
 */
const BLOCKED = /malicious content|has been blocked by your antivirus|AMSI/i;

function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const noise = String(stderr || err?.message || '');
        if (BLOCKED.test(noise) || BLOCKED.test(String(stdout))) {
          return reject(Object.assign(
            new Error('Antivirus blocked the screen-capture script before it could run. '
              + 'It reads the screen and writes one PNG, which is the same shape as the screenshot '
              + 'tools those rules are written for.'),
            { code: 'capture_blocked' },
          ));
        }
        if (err && !stdout) return reject(new Error(noise.trim() || 'capture failed'));
        resolve(String(stdout).trim());
      },
    );
  });
}

function parse(out) {
  try {
    return JSON.parse(out);
  } catch {
    // A shell writes its own errors to stdout in some hosts, so an
    // unparseable answer is quoted rather than replaced with a shrug.
    throw Object.assign(new Error(`the capture script answered with ${out.slice(0, 200) || 'nothing'}`), {
      code: 'capture_unreadable',
    });
  }
}

export function createDesktopCapture({ shells, platform = process.platform }) {
  const target = PLATFORMS[platform] ?? null;

  /**
   * The binary that runs the script, or a refusal that says which of the two
   * things is missing.
   *
   * Two distinct failures, kept distinct because they send you somewhere
   * different: this operating system has no capture script written for it, or
   * it has one and the shell that runs it is not installed. Collapsing them
   * into "capture failed" is the shape [D12](../../../SUMMARIZE.md#d12) argues
   * against — a message that sends someone debugging the wrong problem.
   */
  const bin = () => {
    if (!target) {
      throw Object.assign(
        new Error(`Screen capture is not implemented for ${platform}. `
          + 'AIDA captures screens through PowerShell on Windows and screencapture on macOS; '
          + 'the browser can still be captured through the debug port.'),
        { code: 'capture_unsupported' },
      );
    }
    const found = shells?.found?.[target.shell];
    if (!found?.bin) {
      throw Object.assign(
        new Error(`No ${target.shell} on this machine, so the screen cannot be captured.`),
        // Kept as `no_powershell` on Windows because the panel already maps that
        // code to a sentence, and a screenshot button is a poor place to
        // discover that an error string was renamed underneath it.
        { code: target.shell === 'powershell' ? 'no_powershell' : 'no_capture_shell' },
      );
    }
    return found.bin;
  };

  const invoke = (opts, timeoutMs) => run(bin(), target.args(target.script, opts), timeoutMs);

  return {
    /** What there is to choose from. One display means the panel offers no choice. */
    async monitors() {
      const answer = parse(await invoke({ mode: 'monitors' }, QUICK_TIMEOUT_MS));
      if (!answer.ok) throw Object.assign(new Error(answer.detail ?? 'could not list displays'), { code: answer.error });
      // A single monitor comes back from PowerShell as an object rather than a
      // one-element array, which is the classic way this breaks on exactly the
      // machines most people have.
      const list = answer.monitors ?? [];
      return { monitors: Array.isArray(list) ? list : [list] };
    },

    /**
     * Take one. Resolves with `{ cancelled }` when the user drags nothing.
     *
     * @param {{ mode?: string, monitor?: number }} opts
     */
    async shot({ mode = 'desktop', monitor = 0 } = {}) {
      if (!MODES.includes(mode)) {
        throw Object.assign(new Error(`mode must be one of ${MODES.join(', ')}`), { code: 'invalid_request' });
      }
      const out = join(tmpdir(), `aida-shot-${randomUUID()}.png`);
      // Both interactive modes wait on a person. On Windows only `region` does
      // — its `window` mode takes the foreground window without asking — while
      // macOS has no non-interactive window capture at all, so `window` there
      // puts up the system picker and waits exactly as a drag does.
      const waits = mode === 'region' || (platform === 'darwin' && mode === 'window');

      const answer = parse(await invoke(
        { mode, out, monitor, timeoutSeconds: waits ? REGION_TIMEOUT_SECONDS : null },
        // A capture that waits on a person needs a process deadline past the
        // script's own — otherwise the transport gives up first and the overlay
        // is left on somebody's screen with nobody reading its answer.
        waits ? (REGION_TIMEOUT_SECONDS + 15) * 1000 : QUICK_TIMEOUT_MS,
      ));

      if (!answer.ok) {
        throw Object.assign(new Error(answer.detail ?? 'the capture failed'), { code: answer.error ?? 'capture_failed' });
      }
      if (answer.cancelled) {
        log.info('desktop_shot_cancelled', { mode, why: answer.cancelled });
        return { mode, cancelled: answer.cancelled };
      }

      // Named here rather than in the script. The script knows nothing this
      // side does not already know, and every string it does not carry is one
      // that cannot push it back over an antivirus similarity threshold — see
      // the note at the top of `capture.ps1`. The window title is the one
      // exception, because only the script can see it.
      //
      // `scope` is the one thing the script may correct: macOS cannot capture
      // every display as one image, so a multi-display `desktop` is the main
      // display and says so rather than being labelled with what was asked for.
      const named = answer.scope || ({
        desktop: 'desktop',
        monitor: `display ${monitor + 1}`,
        region: 'region',
        window: answer.title || 'window',
      }[mode] ?? mode);

      try {
        const bytes = await readFile(answer.path);
        log.info('desktop_captured', { mode, width: answer.width, height: answer.height, bytes: bytes.length });
        return {
          mode,
          label: named,
          width: answer.width,
          height: answer.height,
          mediaType: 'image/png',
          data: bytes.toString('base64'),
        };
      } finally {
        // Deleted whatever happened. A picture of somebody's screen must not
        // be left in the temp directory because a read threw.
        await unlink(answer.path).catch(() => {});
      }
    },
  };
}
