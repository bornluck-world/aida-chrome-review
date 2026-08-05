/**
 * Keep the machine awake while a run needs it.
 *
 * `chrome.power` rather than a native call, because the browser is the thing
 * that has to stay awake and Chrome already owns an API for it — the Windows
 * alternative is `SetThreadExecutionState`, which Node cannot reach without a
 * native addon or a PowerShell process held alive for the whole run.
 *
 * **`system`, not `display`.** The machine staying up is what an unattended run
 * needs; keeping the screen lit all night is a separate and far more intrusive
 * thing to do to someone's hardware. Whether Chrome throttles a tab hard enough
 * to matter once the monitor sleeps is not yet measured — until it is, offering
 * `display` would be guessing with the user's laptop.
 *
 * The hold is stored rather than kept in module scope. MV3 kills this worker
 * constantly, and a hold that quietly lapsed on the next termination would be a
 * run that sleeps at 3am for no visible reason.
 */

const KEY = 'keepAwake';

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

const power = () => globalThis.chrome?.power ?? null;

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
    api.requestKeepAwake(level);
    await chrome.storage.local.set({ [KEY]: { level, until: Date.now() + HOLD_TTL_MS } });
    return { level, expiresInMs: HOLD_TTL_MS };
  }

  api.releaseKeepAwake();
  await chrome.storage.local.remove(KEY);
  return { level: null };
}

/**
 * Re-assert a live hold, or drop one nobody has refreshed.
 *
 * Called on every worker start and on the keepalive alarm, which is the same
 * pair that revives the bridge — for the same reason. A worker that came back
 * from the dead has no request outstanding, and the only record that one was
 * wanted is in storage.
 */
export async function restoreKeepAwake() {
  const api = power();
  if (!api) return null;

  const stored = (await chrome.storage.local.get(KEY))?.[KEY] ?? null;
  if (!stored?.level) return null;

  if (!stored.until || Date.now() > stored.until) {
    api.releaseKeepAwake();
    await chrome.storage.local.remove(KEY);
    console.info('[aida] keepAwake expired — nothing refreshed it');
    return null;
  }

  api.requestKeepAwake(stored.level);
  return stored.level;
}
