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
   *
   * Named for the CDP port its launcher owns, so the default matches the
   * primary browser (`start-aida-19222.ps1`) and config.json's routing without
   * anyone having to set it. The old default, `default`, matched nothing in
   * the routing table, so a fresh profile silently addressed a browser the
   * agent had no site mapped to. The second browser still has to be renamed to
   * `19223c` by hand — two browsers both answering to one name is exactly the
   * collision this field exists to prevent.
   */
  instance: '19222c',
};

/**
 * Names carried by profiles created before browsers were named after their CDP
 * port. Applied on read, so an existing profile follows the rename without
 * anyone re-typing it on the options page — the name is what routes a relay
 * turn, and a browser answering to a name `config.json` no longer maps to is
 * simply unreachable.
 */
const RENAMED_INSTANCES = {
  default: '19222c',
  main: '19222c',
  claude: '19223c',
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const settings = { ...DEFAULTS, ...stored };
  settings.instance = RENAMED_INSTANCES[settings.instance] ?? settings.instance ?? DEFAULTS.instance;
  return settings;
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
