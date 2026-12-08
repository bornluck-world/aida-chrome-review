/**
 * Keep the machine awake while a run needs it.
 *
 * `chrome.power` rather than a native call, because the browser is the thing
 * that has to stay awake and Chrome already owns an API for it — the Windows
 * alternative is `SetThreadExecutionState`, which Node cannot reach without a
 * native addon or a PowerShell process held alive for the whole run.
 *
 * **`system` for a Flow run, `display` while the panel is open or when the Setup
 * page's "Always keep the display on" is ticked (D302).** The machine
 * staying up is what an unattended run needs; keeping the screen lit all night
 * is a separate and far more intrusive thing to do to someone's hardware. A
 * panel that is open is different: someone is reading it, so the screen stays
 * on for as long as it is open, and drops back to the run's hold (or none) the
 * moment it closes.
 *
 * A chat turn or a scheduled task is the agent's to hold, machine and screen
 * both (`agent/src/desktop/awake.js`), since those run without Chrome. The
 * worker used to add a `system` hold here on each chat heartbeat as well; it
 * only duplicated the agent's, and is gone (D601).
 *
 * Chrome keeps one request per extension, so the two are never sent apart:
 * every change goes through `settle`, which asks for the strongest live one.
 *
 * The hold is stored rather than kept in module scope. MV3 kills this worker
 * constantly, and a hold that quietly lapsed on the next termination would be a
 * run that sleeps at 3am for no visible reason.
 */

const KEY = 'keepAwake';
const PANEL_KEY = 'panelAwake';
/**
 * The Setup page's "Always keep the display on" (D302). A setting: no expiry.
 * On unless it was unticked (D304): absent reads as on, and unticking stores
 * `false` so the choice is kept.
 */
const DISPLAY_KEY = 'keepDisplayOn';
const displayWanted = async () => (await stored(DISPLAY_KEY)) !== false;

/**
 * How long a hold survives without being refreshed.
 *
 * This is the safety valve, and it is the reason the agent refreshes at all. A
 * keep-awake that outlives the thing needing it is worse than never having held
 * one: the agent can be killed outright — a closed window, a reboot of nothing
 * else — and without an expiry the extension would go on asserting the hold
 * forever, keeping a machine awake for a run that ended days ago.
 */
const HOLD_TTL_MS = 5 * 60_000;

/**
 * How long an open panel's hold lasts unrefreshed. The panel refreshes it
 * every 30 seconds; this covers a worker killed with the panel open, which
 * never hears the panel close — the keepalive alarm then drops it.
 */
export const PANEL_TTL_MS = 90_000;
export const PANEL_REFRESH_MS = 30_000;

const power = () => globalThis.chrome?.power ?? null;

async function stored(key) {
  return (await chrome.storage.local.get(key))?.[key] ?? null;
}

/**
 * Ask Chrome for the strongest live hold — `display` for the setting or an
 * open panel, else
 * the run's level — or release when there is none. Records nobody refreshed
 * are dropped on the way.
 */
async function settle(api) {
  const now = Date.now();
  let run = await stored(KEY);
  let panel = await stored(PANEL_KEY);
  if (run && (!run.level || !run.until || now > run.until)) {
    await chrome.storage.local.remove(KEY);
    console.info('[aida] keepAwake expired — nothing refreshed it');
    run = null;
  }
  if (panel && (!panel.until || now > panel.until)) {
    await chrome.storage.local.remove(PANEL_KEY);
    panel = null;
  }
  const always = await displayWanted();
  const level = always || panel ? 'display' : run?.level ?? null;
  if (level) api.requestKeepAwake(level);
  else api.releaseKeepAwake();
  return level;
}

/**
 * Take or drop the hold. `level: null` releases.
 *
 * Idempotent on purpose: `requestKeepAwake` replaces any previous request from
 * this extension, so the agent's refresh is just this call again.
 */
export async function keepAwake({ level = null } = {}) {
  const api = power();
  if (!api) {
    // The permission is declared, so this means an old build or a stripped
    // profile. Say so rather than reporting a hold that does not exist.
    throw Object.assign(new Error('chrome.power is unavailable in this build.'), {
      code: 'power_unavailable',
    });
  }

  if (level) {
    await chrome.storage.local.set({ [KEY]: { level, until: Date.now() + HOLD_TTL_MS } });
    await settle(api);
    return { level, expiresInMs: HOLD_TTL_MS };
  }

  // Releasing the run's hold leaves an open panel's `display` in place.
  await chrome.storage.local.remove(KEY);
  await settle(api);
  return { level: null };
}

/**
 * The side panel's hold: `display` while it is open. `open: true` takes or
 * refreshes it, `open: false` drops it and falls back to the run's hold.
 */
export async function panelAwake({ open }) {
  const api = power();
  if (!api) return null;
  if (open) await chrome.storage.local.set({ [PANEL_KEY]: { until: Date.now() + PANEL_TTL_MS } });
  else await chrome.storage.local.remove(PANEL_KEY);
  return settle(api);
}

/** Whether the Setup page's "Always keep the display on" is ticked. */
export async function keepDisplayOn() {
  return displayWanted();
}

/**
 * Tick or untick "Always keep the display on" (D302), and apply it at once.
 * Stored without an expiry — it is a setting, not a hold something has to
 * refresh — and re-asserted by every worker start and keepalive alarm.
 */
export async function setKeepDisplayOn(on) {
  const api = power();
  if (!api) {
    throw Object.assign(new Error('chrome.power is unavailable in this build.'), { code: 'power_unavailable' });
  }
  await chrome.storage.local.set({ [DISPLAY_KEY]: Boolean(on) });
  return settle(api);
}

/**
 * Re-assert a live hold, or drop one nobody has refreshed — the run's or the
 * panel's.
 *
 * Called on every worker start and on the keepalive alarm, which is the same
 * pair that revives the bridge — for the same reason. A worker that came back
 * from the dead has no request outstanding, and the only record that one was
 * wanted is in storage.
 */
export async function restoreKeepAwake() {
  const api = power();
  if (!api) return null;

  // Nothing was ever wanted: say nothing to Chrome rather than invent a release.
  if (!(await stored(KEY)) && !(await stored(PANEL_KEY)) && !(await displayWanted())) return null;
  return settle(api);
}
