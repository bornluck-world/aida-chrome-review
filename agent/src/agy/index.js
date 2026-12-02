import { deleteSub, readSub } from '../subs/store.js';
import { agyError } from './cli.js';
import { fetchAgyModels } from './models.js';
import { fetchAgyUsage } from './usage.js';
import { AGY_ID, checkAgy, openSignInWindow } from './status.js';
import { openInstallWindow, updateAgy } from './update.js';
import { findAgy } from './find.js';

/**
 * Google Antigravity CLI (`agy`) as a subscription (D512): the `auth` and
 * `api` a descriptor in `subs/index.js` carries, so the Subs card, its
 * Connect, Refresh and model ticks work as they do for any subscription.
 *
 * Unlike the others, AIDA holds no token: `agy` signs in itself and makes its
 * own calls. So `accessToken` answers a marker while the record says `agy` is
 * signed in, and every call goes through `agy`, never to Google from here.
 */

/** What stands for a token: `agy` holds the real one. */
export const AGY_TOKEN = 'agy';

export const auth = {
  /** The marker while signed in; `not_connected` otherwise, which the routes answer 409. */
  async accessToken({ home, account = AGY_ID } = {}) {
    if (!readSub(account, home ? { home } : {})) throw agyError('not_connected', 'agy is not signed in.');
    return AGY_TOKEN;
  },

  /** Nothing is held in memory to forget. */
  forgetAccess() {},

  /**
   * Connect (D512). Signed in already: the record is written and the card
   * reloads (`{ connected: true }`). Not: `agy` opens in a terminal window to
   * sign in itself, and the answer says so — the card shows it as Connect's
   * message, and Connect again (or Refresh) finds the sign-in.
   */
  async signIn({ config = {}, home, check = checkAgy, open = openSignInWindow } = {}) {
    const state = await check({ config, home });
    if (state.connected) return { connected: true, email: state.email, models: state.models, limits: state.limits };
    const opened = open({ config });
    throw agyError('sign_in_in_agy', opened
      ? 'agy has opened in a terminal window on this PC: sign in there with Google, close it, then press Connect again.'
      : 'agy signs in itself: run agy in a terminal on the PC, sign in with Google, then press Connect again.');
  },

  /**
   * Install (D552): Google's installer line in a window on this PC, in
   * normal mode. Refused where `agy` is already installed.
   */
  install({ config = {}, find = findAgy, open = openInstallWindow } = {}) {
    if (find({ config })) throw agyError('agy_installed', 'agy is already installed on this PC: use Update to bring it up to date.');
    if (!open()) throw agyError('install_not_here', 'AIDA can open the installer on Windows and macOS only: copy the line and run it in a terminal.');
    return { opened: true };
  },

  /** Update (D519): `agy update`, Google's own updater, signed in or not. */
  async update({ config = {}, run = updateAgy } = {}) {
    return run({ config });
  },
};

export const api = {
  /**
   * The model list for the card (`loadCatalog`): `agy models`, with each
   * model's window from AIDA's stored Antigravity limits. Signed out, the
   * record goes and the card says so.
   */
  async fetchModels(_token, { config = {}, home } = {}) {
    const state = await checkAgy({ config, home, fetchModels: fetchAgyModels });
    if (!state.connected) throw agyError('not_connected', 'agy is not signed in.');
    return { models: state.models, limits: state.limits };
  },

  /**
   * The card's quota bars (D513): `agy -p /usage`, which spends nothing.
   * Signed out, the record goes as for the models, and the card says so.
   */
  async fetchQuota(_token, { config = {}, home } = {}) {
    try {
      return await fetchAgyUsage({ config });
    } catch (err) {
      if (err?.code === 'not_connected') deleteSub(AGY_ID, { ...(home ? { home } : {}), mark: false });
      throw err;
    }
  },
};
