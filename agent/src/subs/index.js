import { subStatus } from './store.js';
import * as antigravityAuth from './antigravity/auth.js';
import * as antigravityApi from './antigravity/api.js';

/**
 * The subscription registry.
 *
 * A subscription is a model source you sign into rather than configure. The one
 * real entry is Antigravity; the rest are **placeholders** — named so the panel
 * can say what is coming, but with no `auth`/`api` behind them, so they render
 * disabled and cannot be connected. Adding a working subscription later is a new
 * `built: true` descriptor with its own `auth.js`/`api.js`, not a change here.
 */

const DESCRIPTORS = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    built: true,
    auth: antigravityAuth,
    api: antigravityApi,
    // What a fresh sign-in ticks. Antigravity exposes ~28 models, and a
    // dropdown that opens with all of them is a list to search rather than a
    // choice to make — so the default is the one model this subscription is
    // actually here for, and the other 27 are a tick away. Named rather than
    // positional: the backend's order is discovery order and would hand a
    // different default on a day it changed its mind.
    defaultModels: ['gemini-3.8-flash-high'],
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
        const status = subStatus(d.id);
        return {
          id: d.id,
          label: d.label,
          built: true,
          connected: status.connected,
          email: status.email,
        };
      });
    },

    /** The merged config passed through to a descriptor's auth/api calls. */
    config,
  };
}
