import { subStatus, subEffort } from './store.js';
import * as antigravityAuth from './antigravity/auth.js';
import * as antigravityApi from './antigravity/api.js';
import * as codexAuth from './codex/auth.js';
import * as codexApi from './codex/api.js';
import * as claudeAuth from './claude/auth.js';
import * as claudeApi from './claude/api.js';
import { DEFAULT_EFFORT as ANTIGRAVITY_EFFORT, EFFORTS as ANTIGRAVITY_EFFORTS } from './antigravity/constants.js';
import { DEFAULT_EFFORT as CODEX_EFFORT, EFFORTS as CODEX_EFFORTS } from './codex/constants.js';
import { DEFAULT_EFFORT as CLAUDE_EFFORT, EFFORTS as CLAUDE_EFFORTS } from './claude/constants.js';

/**
 * The subscription registry.
 *
 * A subscription is a model source you sign into rather than configure.
 * Antigravity, OpenAI Codex, and Anthropic Claude are first-class built subscriptions.
 */

const DESCRIPTORS = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    built: true,
    auth: antigravityAuth,
    api: antigravityApi,
    defaultModels: ['gemini-3.8-flash-high'],
    defaultEffort: ANTIGRAVITY_EFFORT,
    efforts: ANTIGRAVITY_EFFORTS,
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    built: true,
    auth: codexAuth,
    api: codexApi,
    defaultModels: ['gpt-5.6-luna'],
    defaultEffort: CODEX_EFFORT,
    efforts: CODEX_EFFORTS,
  },
  {
    id: 'claude',
    label: 'Anthropic Claude',
    built: true,
    auth: claudeAuth,
    api: claudeApi,
    defaultModels: ['claude-opus-5'],
    defaultEffort: CLAUDE_EFFORT,
    efforts: CLAUDE_EFFORTS,
  },
  { id: 'copilot', label: 'GitHub Copilot', built: false },
  { id: 'cursor', label: 'Cursor', built: false },
];

const byId = new Map(DESCRIPTORS.map((d) => [d.id, d]));

export function createSubs(config = {}) {
  return {
    /** Descriptor lookup for the route layer. Null for an unknown id. */
    get(id) {
      return byId.get(id) ?? null;
    },

    /**
     * What the panel draws: every subscription, whether it is built, and — for
     * the ones that are — whether it is connected and as whom. Never a token.
     */
    list() {
      return DESCRIPTORS.map((d) => {
        if (!d.built) return { id: d.id, label: d.label, built: false, connected: false };
        const status = subStatus(d.id, config.home ? { home: config.home } : {});
        const effort = subEffort(d.id, {
          ...(config.home ? { home: config.home } : {}),
          fallback: d.defaultEffort,
        });
        return {
          id: d.id,
          label: d.label,
          built: true,
          connected: status.connected,
          email: status.email,
          effort,
          // The rungs this subscription actually has, so a surface draws the
          // choice rather than assuming every sub offers the same six.
          efforts: d.efforts ?? null,
        };
      });
    },

    /** The merged config passed through to a descriptor's auth/api calls. */
    config,
  };
}
