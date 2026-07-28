/**
 * Thin wrapper over chrome.storage.local.
 *
 * The extension holds the pairing token and nothing else — no provider keys,
 * ever (PLAN.md §11). Anything needing a credential goes behind an agent route.
 */

const DEFAULTS = {
  port: 8787,
  token: null,
  selectedProvider: null,
  /**
   * Which browser this copy of the extension is running in.
   *
   * The agent can have several extensions connected at once — one per Chrome
   * instance — and a relay peer lives in a specific one. Without a name the
   * agent can only broadcast, so every browser would act on every request and
   * the same prompt would be sent twice. Set per browser on the options page.
   */
  instance: 'default',
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export async function setSettings(patch) {
  await chrome.storage.local.set(patch);
  return getSettings();
}

export async function clearToken() {
  await chrome.storage.local.remove('token');
}

export function agentBase({ port }) {
  return `http://127.0.0.1:${port}`;
}
