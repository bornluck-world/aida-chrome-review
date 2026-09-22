/**
 * Thin wrapper over chrome.storage.local.
 *
 * The extension holds the pairing token and nothing else — no provider keys,
 * ever (PLAN.md §11). Anything needing a credential goes behind an agent route.
 */

const DEFAULTS = {
  port: 8787,
  /**
   * This browser's own CDP port, written by the launcher through
   * `cdp/set-instance.mjs`.
   *
   * Page, Tabs, Selector and Screenshot all reach the machine through CDP, and
   * a request with no port lands on the agent's default — so every panel read
   * browser 19222, including the panel running *inside* 19223. "The page" meant
   * someone else's page.
   *
   * Nothing in a browser can discover the port it is debugged on, so this comes
   * from outside. Null means the launcher has not written it — an older profile,
   * or a Chrome started by hand — and the agent's default still applies, which
   * is the behaviour that was there before.
   */
  debugPort: null,
  token: null,
  /**
   * Which wire chat runs on: `ws` or `sse`.
   *
   * `ws` is the default: one duplex connection, so Stop and approvals go back
   * up the socket the turn is already on, and another device's change arrives
   * when it happens rather than within three seconds.
   *
   * `sse` is the older wire and is kept whole — every route still serves it,
   * and it is what a fallback falls back *to*. That fallback is not a
   * formality now that this is the default: an upgrade that fails uses SSE
   * for that attempt and is not retried for a minute (`live.js`), so an agent
   * too old to serve `/ws/chat`, or a network that eats upgrades, costs one
   * handshake rather than one per turn. A transport preference must never be
   * the reason chat stops working.
   */
  chatTransport: 'ws',
  selectedProvider: null,
  /**
   * The last model choice applied, as `{ provider, model, effort }`.
   *
   * Not what answers a turn — a conversation carries its own choice, in its own
   * session record. This is only the seed for the *next* new conversation, so
   * pressing New lands you on what you were last using rather than on nothing.
   *
   * Null means nothing has ever been chosen on this browser, and a fresh
   * conversation then starts genuinely unbound: the picker is empty and the
   * composer says so rather than answering on a guess.
   */
  lastModelChoice: null,
  /**
   * The system prompt the Chat tab sends, editable in the panel.
   *
   * `null` rather than the text itself: the panel owns the default wording, and
   * an empty string here is a deliberate "send no instructions" that must not
   * be mistaken for "unset".
   */
  instructions: null,
  /**
   * The conversation the Chat tab was last showing.
   *
   * Only the *id* — the session itself lives in the agent. This is here so
   * reopening the panel lands back where you were, and it is the one piece of
   * session state the extension is allowed to hold, because it is a preference
   * about this browser rather than part of the conversation.
   */
  sessionId: null,
  /**
   * A composer height the user dragged to, in pixels.
   *
   * Null means "follow the text", which is the default: grow to four lines and
   * then scroll. A number means someone said what they wanted the box to be,
   * and that survives closing the panel — a preference that resets every time
   * is not one.
   */
  composerHeight: null,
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
  /**
   * Whether this browser is running without a window.
   *
   * Reported to the agent when the bridge connects, so the side panel in a
   * visible browser can label an instance nobody can look at. Written by the
   * launcher through `cdp/set-instance.mjs` on every start, headed or headless,
   * because a profile is reused: one headless launch would otherwise leave the
   * flag set for every later headed run.
   *
   * Not sniffed from `navigator.userAgent`. Headless needs a `--user-agent`
   * override to get past Cloudflare at all, and that override reaches the
   * extension worker too — the UA reads as ordinary Chrome in precisely the
   * case this flag exists to describe.
   */
  headless: false,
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
