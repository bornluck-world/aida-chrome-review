import { readSub, saveSub } from './store.js';
import { codexUserAgent, claudeUserAgent, extensionInstalls } from './extension-version.js';
import { userAgent as antigravityUserAgent } from './antigravity/constants.js';
import { cliUserAgent as antigravityCliUserAgent, resetCliUserAgentCache } from './antigravity/cli.js';

/**
 * The header a subscription presents itself with, and where it comes from.
 *
 * Every one of these backends refuses a request whose `User-Agent` it does not
 * recognise, and refuses it in words about permission rather than about the
 * header — a 403 that reads like a dead credential ([D183](../../../SUMMARIZE.md#d183)).
 * The value was derived on every call from whatever client happened to be
 * installed, which meant the thing most likely to break a subscription was the
 * one thing nobody could see or set.
 *
 * It is a stored field now. The record is what goes on the wire:
 *
 * | order | source | who moves it |
 * | --- | --- | --- |
 * | 1 | `.aida/subs/<id>.json` | signing in, Refresh, or you, in an editor |
 * | 2 | `config.subs.<id>` | you, and only read when 1 has nothing |
 * | 3 | the installed client | itself — read at sign-in and Refresh only |
 * | 4 | the compiled floor | a release |
 *
 * **The config value is a fallback and not a pin**, which is what keeps the two
 * halves of this from cancelling out. If a stated default outranked the
 * installed client, then Refresh — whose whole job is to go and look again —
 * would write back the value it already had, and the setting meant to help you
 * would be the setting that froze you. So sign-in and Refresh write 3 into 1,
 * and 2 is what answers when 1 has been emptied: delete the line from the
 * record and the stated default takes over on the next request.
 *
 * The upshot at the two ends: a VS Code update no longer silently changes what
 * AIDA claims to be mid-session, and a 403 can be answered by editing one line
 * of JSON rather than by shipping a release.
 *
 * The trade, stated because it is real: a stored string names *this* machine's
 * OS and CPU, so a record copied to another machine claims the wrong platform —
 * which is the bug D183 was. Refresh re-derives it, and that is the repair.
 */

/** Claude speaks as two different clients; the other two speak as one. */
const FIELDS = { userAgent: 'api', authUserAgent: 'auth' };

const DERIVERS = {
  antigravity: {
    // The IDE's captured `hub` header with this machine's platform (D406).
    // `userAgent` has been stripped out of the sub config by the caller; see
    // `deriveSubUserAgents` for why that key cannot be honoured here.
    api: (subConfig) => antigravityUserAgent(subConfig),
  },
  // The installed `agy`'s version, and the build it was captured with (D345).
  'antigravity-cli': {
    api: (subConfig) => antigravityCliUserAgent(subConfig),
  },
  codex: {
    // Only with a client to read (D316). With none installed this used to
    // derive the compiled floor, and Refresh wrote it over a good stored value
    // — a record copied from a machine with Codex, say — so the models list was
    // asked for as an old client, and came back old or not at all. Nothing
    // derived means nothing written; the floor still answers, below, when
    // nothing is stored or stated either.
    api: () => (extensionInstalls('codex').length ? codexUserAgent() : null),
  },
  claude: {
    api: (_, config) => claudeUserAgent({ config }),
    auth: (_, config) => claudeUserAgent({ auth: true, config }),
  },
};

/**
 * Whether a stored or stated value can be put in a header at all.
 *
 * This value now comes out of a file a person edits, and goes straight into an
 * outbound request. A newline in it is a second header of the editor's
 * choosing; a control character is a `TypeError` thrown from inside `fetch`,
 * which surfaces as a broken subscription rather than as a bad setting. A
 * `User-Agent` is printable ASCII by specification, so anything else is
 * ignored in favour of the next source down — a wrong setting should cost you
 * the setting, not the subscription.
 */
function usable(value) {
  return typeof value === 'string' && /^[\x20-\x7E]+$/.test(value.trim()) ? value.trim() : null;
}

/** Which fields this subscription has anything to say for. */
function fieldsFor(id) {
  const derivers = DERIVERS[id];
  if (!derivers) return [];
  return Object.entries(FIELDS).filter(([, kind]) => derivers[kind]).map(([field]) => field);
}

/**
 * What the installed client says it is — which is what signing in and Refresh
 * write down.
 *
 * For Claude without an installed extension, use the configured full headers.
 * Otherwise deliberately blind to the stated default: this is step 3 of the table above,
 * and folding step 2 in here is exactly the mistake that would make Refresh
 * unable to pick up an update. Antigravity's own `userAgent` key is stripped
 * for the same reason — that key predates this and meant "use this instead of
 * looking", and it is a fallback now like every other subscription's.
 */
export function deriveSubUserAgents(id, config = {}) {
  const subConfig = { ...(config.subs?.[id] ?? {}), userAgent: undefined };
  const out = {};
  for (const field of fieldsFor(id)) {
    const value = usable(DERIVERS[id][FIELDS[field]](subConfig, config));
    if (value) out[field] = value;
  }
  return out;
}

/**
 * The header to send for one subscription, on one leg of its traffic.
 *
 * `kind` is `'api'` for the backend and `'auth'` for the sign-in and profile
 * calls, which Claude makes as a different client. A subscription with nothing
 * to say for a leg — every one but Claude, for `'auth'` — falls back to its
 * `'api'` value rather than to nothing, because a request with no `User-Agent`
 * is the case these backends refuse hardest.
 */
export function subUserAgent(id, opts = {}) {
  return subUserAgentSource(id, opts)?.value ?? null;
}

/**
 * The same header with where it came from (D535), for a card to say: `from`
 * is `record`, `config`, `client` or `floor`, the four rows of the table
 * above. `field` is the key in the record and under `config.subs.<id>`.
 * `shadowed` is a usable config value the record's own outranks, so a card
 * can say why the config line is not what goes out. Null when nothing answers.
 */
export function subUserAgentSource(id, { kind = 'api', config = {}, home = config.home, account = id } = {}) {
  const field = kind === 'auth' && DERIVERS[id]?.auth ? 'authUserAgent' : 'userAgent';
  let stored = null;
  try {
    // The account's own record (D344); what is derived is by type.
    stored = usable(readSub(account, home ? { home } : {})?.[field]);
  } catch { /* Nothing signed in, or a record that will not parse: fall through. */ }
  const stated = usable(config.subs?.[id]?.[field]);
  if (stored) return { value: stored, from: 'record', field, ...(stated && stated !== stored ? { shadowed: stated } : {}) };
  if (stated) return { value: stated, from: 'config', field };
  const derived = deriveSubUserAgents(id, config)[field];
  if (derived) return { value: derived, from: 'client', field };
  const floor = FLOORS[id]?.() ?? null;
  return floor ? { value: floor, from: 'floor', field } : null;
}

/**
 * The compiled floor, for a subscription whose deriver can come back empty:
 * step 4 of the table above, answered on the wire but never written down.
 */
const FLOORS = {
  codex: () => codexUserAgent(),
};

/**
 * Re-read the installed client and write what it says into the record.
 *
 * The two moments this happens are signing in and Refresh, which is the whole
 * of the contract: nothing else moves the value, so what the file says is what
 * has been sent since the last time somebody asked for it to change.
 *
 * The CLI memoises its header for the life of the process — the lookup runs
 * `agy --version` — so Refresh would otherwise re-record the value it already
 * had, which is the one case Refresh exists for. Forgetting it first is what
 * makes a CLI update reachable.
 *
 * Returns what was written, or `null` when there is no record to write onto: a
 * subscription nobody has signed into has no place to keep this, and creating
 * one would invent a connection.
 */
export function recordSubUserAgents(id, { config = {}, home = config.home, account = id } = {}) {
  if (!DERIVERS[id]) return null;
  if (id === 'antigravity-cli') resetCliUserAgentCache();
  const stored = readSub(account, home ? { home } : {});
  if (!stored) return null;
  const derived = deriveSubUserAgents(id, config);
  if (!Object.keys(derived).length) return null;
  saveSub(account, { ...stored, ...derived }, home ? { home } : {});
  return derived;
}
