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
 * itself. Those come from Windows, through PowerShell and GDI.
 *
 * **This is a panel action, never a tool.** It is not in `toolsFor` and no
 * model can call it — a desktop capture takes in whatever happens to be
 * visible, including windows that have nothing to do with the conversation. It
 * adds nothing to a model's reach either: anything with `run_powershell` could
 * already photograph the screen, behind the approval card, which is where a
 * model-initiated capture belongs.
 *
 * **The bytes go through a file, not through stdout.** A full-screen PNG is a
 * megabyte or two, and the shell runner caps output on purpose. So the script
 * writes the image and prints only its size and where it went; Node reads it
 * and deletes it. Nothing has to reason about how much of a picture fits down
 * a pipe.
 */
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'capture.ps1');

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
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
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
    // PowerShell writes its own errors to stdout in some hosts, so an
    // unparseable answer is quoted rather than replaced with a shrug.
    throw Object.assign(new Error(`the capture script answered with ${out.slice(0, 200) || 'nothing'}`), {
      code: 'capture_unreadable',
    });
  }
}

export function createDesktopCapture({ powershell }) {
  const bin = () => {
    if (!powershell?.bin) {
      throw Object.assign(new Error('No PowerShell on this machine, so the screen cannot be captured.'), {
        code: 'no_powershell',
      });
    }
    return powershell.bin;
  };

  return {
    /** What there is to choose from. One display means the panel offers no choice. */
    async monitors() {
      const answer = parse(await run(bin(), ['-Mode', 'monitors'], QUICK_TIMEOUT_MS));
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
      const args = ['-Mode', mode, '-Out', out, '-Monitor', String(monitor)];
      if (mode === 'region') args.push('-OverlayTimeoutSeconds', String(REGION_TIMEOUT_SECONDS));

      const answer = parse(await run(
        bin(),
        args,
        // The drag waits on a person, so the process deadline has to be past
        // the overlay's own — otherwise the transport gives up first and the
        // overlay is left on somebody's screen with nobody reading its answer.
        mode === 'region' ? (REGION_TIMEOUT_SECONDS + 15) * 1000 : QUICK_TIMEOUT_MS,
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
      const named = {
        desktop: 'desktop',
        monitor: `display ${monitor + 1}`,
        region: 'region',
        window: answer.title || 'window',
      }[mode] ?? mode;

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
