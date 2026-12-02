import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { deleteSub, readSub, saveSignedInElsewhere } from '../subs/store.js';
import { log } from '../logger.js';
import { findAgy } from './find.js';
import { fetchAgyModels } from './models.js';

/**
 * Whether `agy` is signed in, and as whom (D512).
 *
 * `agy` keeps its sign-in in the system's keyring and has no command that
 * says whether there is one. So the answer is a cheap call that needs one:
 * `agy models`, which lists the account's models signed in and says
 * "authentication required" signed out. The address is the one `agy`'s
 * sign-in wrote to `~/.gemini/google_accounts.json` (`active`).
 *
 * AIDA keeps what it learns in `.aida/subs/agy.json` — `signedInBy: "agy"`,
 * the address, and the card's ticks and limits; never a token, since it holds
 * none — so the Subs card, the pickers and the meter read it like any
 * subscription's record. Written when a check finds a sign-in, removed when
 * one finds none.
 */

export const AGY_ID = 'agy';

/** The address `agy` is signed in as, from `google_accounts.json`, or null. */
export function agyAccount({ userHome = homedir() } = {}) {
  try {
    const raw = JSON.parse(readFileSync(join(userHome, '.gemini', 'google_accounts.json'), 'utf8'));
    return typeof raw?.active === 'string' && raw.active.includes('@') ? raw.active : null;
  } catch {
    return null;
  }
}

/**
 * Look, and make the record agree: `{ connected, email, models }`, with the
 * listed models when signed in. A failure that is not "signed out" (no `agy`,
 * a timeout) leaves the record as it was and is thrown.
 */
export async function checkAgy({ config = {}, home, fetchModels = fetchAgyModels } = {}) {
  const opts = home ? { home } : {};
  try {
    const listed = await fetchModels({ config, home });
    const email = agyAccount();
    saveSignedInElsewhere(AGY_ID, { signedInBy: 'agy', email }, opts);
    return { connected: true, email, ...listed };
  } catch (err) {
    if (err?.code !== 'not_connected') throw err;
    if (readSub(AGY_ID, opts)) {
      // Kept as a sign-out with no mark: `agy` signing in again is noticed at
      // the next check, with nothing to clear first.
      deleteSub(AGY_ID, { ...opts, mark: false });
      log.info('agy_signed_out', {});
    }
    return { connected: false, email: null, models: [] };
  }
}

/**
 * Open `agy` in a terminal window on this PC, where it signs in itself.
 *
 * `agy` has no sign-in the agent can finish for it: `agy acp --login`, the
 * only headless one, prints Google's link and then waits for the code to be
 * pasted back into it (measured 2026-12-02), and the panel has nowhere to
 * paste one. Its own window does the whole of it: `cmd /c start` on Windows,
 * Terminal on macOS (D519). Elsewhere the card's message says what to run.
 */
export function openSignInWindow({ config = {}, platform = process.platform, launch = spawn } = {}) {
  const found = findAgy({ config });
  if (!found || /\.m?js$/i.test(found.path)) return false;
  let command;
  if (platform === 'win32') {
    // `start` takes its first quoted argument as the window's title, so the
    // title is given first and the path, quoted, after it; verbatim, so Node
    // does not escape those quotes into `\"`.
    command = ['cmd.exe', ['/c', 'start', '"Sign in to agy"', `"${found.path}"`], { windowsHide: false, windowsVerbatimArguments: true }];
  } else if (platform === 'darwin') {
    // Terminal runs an executable it is handed, in a window of its own.
    command = ['open', ['-a', 'Terminal', found.path], {}];
  } else {
    return false;
  }
  const [file, args, extra] = command;
  try {
    const child = launch(file, args, { detached: true, stdio: 'ignore', ...extra });
    child.on?.('error', (err) => log.warn('agy_signin_window_failed', { message: err.message }));
    child.unref?.();
    return true;
  } catch (err) {
    log.warn('agy_signin_window_failed', { message: err.message });
    return false;
  }
}
