import { subStatus, subEffort, subEnabled, subDisconnected, cliCredentialLabel, cliCredentialFound } from './store.js';
import { findAgy } from '../agy/find.js';
import { installCommand } from '../agy/update.js';
import { subsExpanded } from '../panel-state.js';
import { subUserAgentSource } from './user-agent.js';
import { accountType, accountHandle, extraAccounts, isExtraAccount, nextAccount } from './accounts.js';
import { aidaHome } from '../config.js';
import { isKeyId, readKey, keyEnabled } from '../providers/api-keys.js';
import * as antigravityAuth from './antigravity/auth.js';
import * as antigravityApi from './antigravity/api.js';
import { auth as antigravityCliAuth, api as antigravityCliApi } from './antigravity/cli.js';
import * as codexAuth from './codex/auth.js';
import * as codexApi from './codex/api.js';
import * as claudeAuth from './claude/auth.js';
import { auth as agyAuth, api as agyApi } from '../agy/index.js';
import * as claudeApi from './claude/api.js';
import { DEFAULT_EFFORT as ANTIGRAVITY_EFFORT, EFFORTS as ANTIGRAVITY_EFFORTS } from './antigravity/constants.js';
import { DEFAULT_EFFORT as CODEX_EFFORT, EFFORTS as CODEX_EFFORTS } from './codex/constants.js';
import { DEFAULT_EFFORT as CLAUDE_EFFORT, EFFORTS as CLAUDE_EFFORTS } from './claude/constants.js';

/**
 * The subscription registry.
 *
 * A subscription is a model source you sign into rather than configure.
 * Google Antigravity IDE and CLI, OpenAI Codex, and Anthropic Claude are
 * first-class built subscriptions.
 */

/** The appeal form for a suspended Antigravity account (D510), opened by Appeal (D511). */
const ANTIGRAVITY_APPEAL_URL = 'https://forms.gle/hGzM9MEUv2azZsrb9';

const DESCRIPTORS = [
  // The order Models → Subs draws the cards in (D530): agy, Codex, Claude,
  // then the two Antigravity subscriptions switched off in AIDA (D511).
  {
    // Google's own `agy` binary, run by the agent (D512, docs/agy.md): it
    // signs in itself and makes its own calls, so AIDA holds no token. Not
    // the locked `antigravity-cli` above, which called Google with AIDA's.
    id: 'agy',
    label: 'Google Antigravity (agy)',
    built: true,
    // One sign-in per user of this PC: no Add account, no `#m2`.
    singleAccount: true,
    auth: agyAuth,
    api: agyApi,
    defaultModels: ['gemini-4-hydrogen-xhigh', 'gemini-4-neon-xhigh', 'gemini-4-carbon-high'],
    // The effort is in the model's id (`-low`, `-high`), as on Antigravity.
    defaultEffort: ANTIGRAVITY_EFFORT,
    efforts: ANTIGRAVITY_EFFORTS,
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    built: true,
    auth: codexAuth,
    api: codexApi,
    // Ticked at a first sign-in (D533), each one the account serves.
    defaultModels: ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-luna'],
    defaultEffort: CODEX_EFFORT,
    efforts: CODEX_EFFORTS,
  },
  {
    id: 'claude',
    label: 'Anthropic Claude',
    built: true,
    auth: claudeAuth,
    api: claudeApi,
    defaultModels: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    defaultEffort: CLAUDE_EFFORT,
    efforts: CLAUDE_EFFORTS,
  },
  {
    id: 'antigravity',
    // The maker, like Codex and Claude above it. On its own "Antigravity" names a
    // product a lot of people have not heard of; beside "OpenAI Codex" and
    // "Anthropic Claude" it also read as the odd one out, as though it were a
    // different kind of thing. The id stays `antigravity` — it is a path
    // segment, a filename in `.aida/subs/`, and a provider key.
    label: 'Google Antigravity IDE',
    built: true,
    // Switched off in AIDA (D511): every account reads disabled whatever its
    // record says, and cannot be ticked back on. Its models are not offered;
    // a Google key is a different provider and is not touched.
    locked: true,
    // Where a suspended account is appealed, linked beside Sign out (D510).
    appealUrl: ANTIGRAVITY_APPEAL_URL,
    auth: antigravityAuth,
    api: antigravityApi,
    defaultModels: ['gemini-3.8-flash-high'],
    defaultEffort: ANTIGRAVITY_EFFORT,
    efforts: ANTIGRAVITY_EFFORTS,
  },
  {
    // The CLI (`agy`) on the IDE's backend, under its own header (D345): its
    // own accounts, ticks and quota.
    id: 'antigravity-cli',
    label: 'Google Antigravity CLI',
    built: true,
    locked: true,
    appealUrl: ANTIGRAVITY_APPEAL_URL,
    auth: antigravityCliAuth,
    api: antigravityCliApi,
    defaultModels: ['gemini-3.8-flash-high'],
    defaultEffort: ANTIGRAVITY_EFFORT,
    efforts: ANTIGRAVITY_EFFORTS,
  },
];

const byId = new Map(DESCRIPTORS.map((d) => [d.id, d]));

/**
 * Which provider types are subscriptions. One list, read by the surfaces that
 * have to tell a signed-into model source from a metered one.
 */
export const SUB_IDS = new Set(DESCRIPTORS.map((d) => d.id));

/**
 * Whether an account's subscription is switched off in AIDA (D511), so it is
 * never offered and cannot be enabled: `antigravity-cli-2` answers with its
 * type's.
 */
export function subLocked(id) {
  return byId.get(accountType(id))?.locked === true;
}

/** Whether an account is offered in the pickers: never when locked (D511), else its own flag (D496). */
export function accountEnabled(id, opts = {}) {
  return !subLocked(id) && subEnabled(id, opts);
}

/**
 * Whether a provider is a subscription account switched off on its card
 * (D496), or locked off (D511), or a key from Model → Keys switched off on
 * its card (D589): it answers nothing, a turn or a summary (D549, D550).
 * Anything else (an endpoint, a local model, agy) is never.
 */
export function accountSwitchedOff(name, opts = {}) {
  if (SUB_IDS.has(accountType(name))) return !accountEnabled(name, opts);
  if (isKeyId(name)) {
    const record = readKey(name, { home: opts.home ?? aidaHome() });
    return Boolean(record) && !keyEnabled(record);
  }
  return false;
}

/** What a turn or a summary refused for it says. */
export const SWITCHED_OFF = 'The account of its model is switched off on its card. Choose another model, or tick Enabled on the card.';

/** The same for a key (D589), whose card is on Model → Keys. */
export const KEY_SWITCHED_OFF = 'The key of its model is switched off on its card in Model → Keys. Choose another model, or tick the box on the card.';

/** What a refusal for provider `name` says: an account's words or a key's. */
export function switchedOffText(name) {
  return isKeyId(name) ? KEY_SWITCHED_OFF : SWITCHED_OFF;
}

export function createSubs(config = {}) {
  return {
    /**
     * Descriptor lookup for the route layer. Null for an unknown id. An
     * account past the first (`claude-2`) answers with its type's (D344).
     */
    get(id) {
      return byId.get(id) ?? (isExtraAccount(id) ? byId.get(accountType(id)) ?? null : null);
    },

    /**
     * What the panel draws: every subscription, whether it is built, and — for
     * the ones that are — whether it is connected and as whom. Never a token.
     *
     * One entry per account (D344): a type's first, then each signed-in
     * account past it, each with its `type`, its `handle` (`#m2`) and how many
     * accounts the type has.
     */
    list() {
      const opts = config.home ? { home: config.home } : {};
      // Read once for the whole list rather than per card: it is one file, and
      // the answer has to be the same for every row drawn from this paint.
      const folded = subsExpanded(opts);
      return DESCRIPTORS.flatMap((d) => {
        if (!d.built) {
          const expanded = typeof folded[d.id] === 'boolean' ? folded[d.id] : null;
          return [{ id: d.id, type: d.id, label: d.label, built: false, connected: false, expanded }];
        }
        const ids = [d.id, ...extraAccounts(d.id, opts)];
        return ids.map((id) => account(d, id, ids.length));
      });

      function agyFacts(connected) {
        const found = findAgy({ config });
        return {
          ...(found?.version ? { version: `agy ${found.version}` } : found ? { version: 'agy' } : {}),
          ...(!connected && subDisconnected('agy', opts)
            ? { note: 'agy itself is still signed in on this PC; Connect brings it back' }
            : {}),
          ...(!found ? { note: 'agy is not installed on this PC', install: installCommand() } : {}),
          // Update (D519): Google's own updater, wherever there is an `agy`.
          ...(found ? { updatable: true } : {}),
        };
      }

      /**
       * The header a Codex or Claude account sends, and where it came from
       * (D535): Claude's sign-in leg too, which speaks as another client.
       */
      function userAgentFacts(type, id) {
        const at = { config, account: id, ...(config.home ? { home: config.home } : {}) };
        const api = subUserAgentSource(type, at);
        const auth = type === 'claude' ? subUserAgentSource(type, { ...at, kind: 'auth' }) : null;
        if (!api && !auth) return {};
        return { userAgent: { ...(api ? { api } : {}), ...(auth ? { auth } : {}) } };
      }

      function nextOf(type) {
        const id = nextAccount(type, opts);
        return id ? { id, handle: accountHandle(id) } : null;
      }

      function account(d, id, accounts) {
        // `null`, not `false`. Absent means nobody has folded this card either
        // way, and the panel's own rule — a connected card opens — is what
        // should apply then. `false` would say "left shut", which is a
        // different thing and would fold every connected card on first sight.
        const expanded = typeof folded[id] === 'boolean' ? folded[id] : null;
        const status = subStatus(id, opts);
        const effort = subEffort(id, { ...opts, fallback: d.defaultEffort, efforts: d.efforts });
        return {
          id,
          type: d.id,
          handle: accountHandle(id),
          accounts,
          label: d.label,
          built: true,
          connected: status.connected,
          email: status.email,
          // Refetch copied this login from the app's own file (D539).
          ...(status.sharedWith ? { sharedWith: status.sharedWith } : {}),
          // Offered in the model pickers (D496); an account without a record
          // has nothing to switch off, and reads enabled.
          // Never for a locked subscription (D511), which also says so, so the
          // card can grey the box rather than offer a tick that is refused.
          enabled: accountEnabled(id, opts),
          ...(d.locked ? { locked: true } : {}),
          // On the first account only: the one Add account would sign in next,
          // from the same `nextAccount` the route uses, so the menu and the
          // sign-in agree on the number (D496). Null when all nine are taken.
          // A one-sign-in subscription (D512) has none, and says so, so the
          // menu can leave it out.
          ...(id === d.id ? { next: d.singleAccount ? null : nextOf(d.id) } : {}),
          ...(d.singleAccount ? { singleAccount: true } : {}),
          // The program's own version, for a subscription a program on this
          // PC signs in (D518): `agy 1.5.21`. And, signed out on the card,
          // that the program itself still is.
          ...(d.id === 'agy' ? agyFacts(status.connected) : {}),
          // Codex and Claude, signed in: which User-Agent goes out (D535).
          ...((d.id === 'codex' || d.id === 'claude') && status.connected ? userAgentFacts(d.id, id) : {}),
          // Every account of a subscription that has an appeal form (D510).
          ...(d.appealUrl ? { appealUrl: d.appealUrl } : {}),
          effort,
          expanded,
          // The rungs this subscription actually has, so a surface draws the
          // choice rather than assuming every sub offers the same six.
          efforts: d.efforts ?? null,
          // The CLI file a Refetch copies tokens from, as `~/…`; `null` for a
          // subscription with none (Antigravity), and for an account past the
          // first, which gets no such button.
          cliFile: cliCredentialLabel(id),
          // Whether that file is on this machine now. Without it, Refetch can
          // only fail, so the card greys it out and says why.
          cliFileFound: cliCredentialFound(id),
        };
      }
    },

    /** The merged config passed through to a descriptor's auth/api calls. */
    config,
  };
}
