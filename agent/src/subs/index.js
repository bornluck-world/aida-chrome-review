import { subStatus, subEffort } from './store.js';
import * as antigravityAuth from './antigravity/auth.js';
import * as antigravityApi from './antigravity/api.js';
import * as codexAuth from './codex/auth.js';
import * as codexApi from './codex/api.js';
import * as claudeAuth from './claude/auth.js';
import * as claudeApi from './claude/api.js';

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
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    built: true,
    auth: codexAuth,
    api: codexApi,
    defaultModels: ['gpt-5.6-turbo'],
  },
  {
    id: 'claude',
    label: 'Anthropic Claude',
    built: true,
    auth: claudeAuth,
    api: claudeApi,
    defaultModels: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6'],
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
        const effort = subEffort(d.id, config.home ? { home: config.home } : {});
        return {
          id: d.id,
          label: d.label,
          built: true,
          connected: status.connected,
          email: status.email,
          effort,
        };
      });
    },

    /** The merged config passed through to a descriptor's auth/api calls. */
    config,
  };
}
