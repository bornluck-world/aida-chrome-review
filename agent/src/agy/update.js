import { spawn } from 'node:child_process';

import { agyError, runAgy } from './cli.js';
import { log } from '../logger.js';
import { findAgy } from './find.js';
import { runsInFlight } from './run.js';

/**
 * Keeping `agy` current, and installing it where it is not (D519).
 *
 * **Update** runs `agy update`, Google's own updater (no flags, measured
 * 2026-12-02), and reads the version beside the binary before and after. Not
 * while an `agy` turn runs: Windows will not replace a program in use, and a
 * turn cut off by its program changing under it is a turn lost.
 *
 * **Install** is never run by AIDA. Where there is no `agy`, the card shows
 * Google's one-line installer for this system to copy, and the person runs it.
 */

/** Long enough for a download of the ~240 MB binary on a slow line. */
export const UPDATE_TIMEOUT_MS = 5 * 60_000;

/** The installer line for this system, as Google publishes it. */
export function installCommand(platform = process.platform) {
  return platform === 'win32'
    ? { shell: 'PowerShell', command: 'irm https://antigravity.google/cli/install.ps1 | iex' }
    : { shell: 'Terminal', command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' };
}

/**
 * **Run** beside Copy (D552): Google's installer line in a window of its own
 * on this PC, in normal mode — never as administrator, because the installer
 * puts `agy` in the user's own folder and an elevated run by another admin
 * account would put it in that account's. The window stays open, so what
 * the installer said can be read. PowerShell on Windows, Terminal on macOS;
 * false elsewhere (the card's line is still there to copy).
 */
export function openInstallWindow({ platform = process.platform, launch = spawn } = {}) {
  const { command } = installCommand(platform);
  let run;
  if (platform === 'win32') {
    // `start` opens a new console window; its first quoted argument is the
    // window's title. Verbatim, so Node does not escape the quotes.
    run = ['cmd.exe', ['/c', 'start', '"Install agy"', 'powershell.exe', '-NoExit', '-NoProfile', '-Command', `"${command}"`],
      { windowsHide: false, windowsVerbatimArguments: true }];
  } else if (platform === 'darwin') {
    // Terminal runs the line in a new window and is brought to the front.
    const script = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    run = ['osascript', ['-e', `tell application "Terminal" to do script "${script}"`, '-e', 'tell application "Terminal" to activate'], {}];
  } else {
    return false;
  }
  const [file, args, extra] = run;
  try {
    const child = launch(file, args, { detached: true, stdio: 'ignore', ...extra });
    child.on?.('error', (err) => log.warn('agy_install_window_failed', { message: err.message }));
    child.unref?.();
    return true;
  } catch (err) {
    log.warn('agy_install_window_failed', { message: err.message });
    return false;
  }
}

/** The last lines of what `agy update` said, for the card. */
function lastLines(text, n = 6) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n).join('\n');
}

/**
 * `agy update`: `{ before, after, updated, said }`. Throws `agy_busy` while a
 * turn runs, `agy_not_found` with no `agy`, `agy_timeout` past the wait, and
 * `agy_update_failed` with `agy`'s own words on a non-zero exit.
 */
export async function updateAgy({ config = {}, busy = runsInFlight, run = runAgy, find = findAgy, timeoutMs = UPDATE_TIMEOUT_MS } = {}) {
  if (busy() > 0) {
    throw agyError('agy_busy', 'agy is answering in a chat: update it when the turn has finished.');
  }
  const was = find({ config });
  if (!was) throw agyError('agy_not_found', 'Google Antigravity CLI (agy) is not installed on this machine.');
  const out = await run(['update'], { config, timeoutMs, find });
  const said = lastLines(`${out.stdout}\n${out.stderr}`);
  if (out.code !== 0) {
    throw agyError('agy_update_failed', `agy update failed${said ? `: ${said}` : ` (exit ${out.code}).`}`);
  }
  const now = find({ config });
  const before = was.version ?? null;
  const after = now?.version ?? null;
  return { before, after, updated: Boolean(after && after !== before), said };
}
