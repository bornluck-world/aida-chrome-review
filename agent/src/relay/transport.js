import { createCdpTransport } from './cdp-transport.js';
import { log } from '../logger.js';

/**
 * Per-site transport routing.
 *
 *   9222 ── extension ──▶ AIDA (agent) ── CDP ──▶ 9223
 *
 * Each peer declares *how* AIDA reaches it, because that is a property of
 * where the peer lives, not a global setting:
 *
 *   `extension` — through the paired extension, so only the one browser the
 *                 extension runs in. That browser is the user's interactive
 *                 one: it has the side panel, page context, and the approval
 *                 UI. Requires a granted host permission for the site.
 *   `cdp`       — any Chrome with a debug port, addressed by port. No
 *                 extension, no permission, and reaches browsers the
 *                 extension structurally cannot see.
 *
 * Mixing them is the point: the home browser keeps its extension, and remote
 * peers are reachable without installing anything in them.
 */

const VIA = { EXTENSION: 'extension', CDP: 'cdp' };

export function createRelayTransport(config, { bridge }) {
  const relay = config.relay ?? {};
  const siteConfig = relay.sites ?? {};
  const cdp = createCdpTransport(config);

  // A site with an explicit port is reachable by CDP; otherwise assume it
  // lives in the extension's own browser. `via` overrides either way.
  function viaFor(siteId) {
    const entry = siteConfig[siteId] ?? {};
    if (entry.via === VIA.EXTENSION || entry.via === VIA.CDP) return entry.via;
    if (relay.transport === VIA.CDP) return VIA.CDP;
    if (relay.transport === VIA.EXTENSION) return VIA.EXTENSION;
    return entry.port ? VIA.CDP : VIA.EXTENSION;
  }

  function backendFor(siteId) {
    return viaFor(siteId) === VIA.CDP ? cdp : bridge;
  }

  return {
    kind: 'routed',
    viaFor,
    get connected() {
      return bridge.connected || true;
    },

    async call(method, params = {}, options) {
      // Fan-out call: ask each backend only about the sites it owns, so one
      // dead browser cannot blank out the sites the other one serves.
      if (method === 'webchat.sites') {
        const owners = new Map();
        for (const [id, backend] of siteIdsFrom(cdp, bridge, viaFor)) owners.set(id, backend);

        const results = new Map();
        for (const backend of new Set(owners.values())) {
          try {
            for (const site of await backend.call('webchat.sites', {}, options)) {
              if (owners.get(site.id) === backend) {
                results.set(site.id, { ...site, via: viaFor(site.id) });
              }
            }
          } catch (err) {
            log.warn('webchat_sites_partial', { backend: backend.kind ?? 'extension', code: err.code });
          }
        }
        // A backend that failed leaves its sites unreported. Say so explicitly
        // rather than reporting granted:false — "the backend never answered"
        // and "the permission is denied" are different problems, and
        // conflating them sends you debugging the wrong one.
        for (const id of owners.keys()) {
          if (!results.has(id)) {
            results.set(id, {
              id,
              label: id,
              via: viaFor(id),
              granted: false,
              tabOpen: false,
              backendUnavailable: true,
            });
          }
        }
        return [...results.values()];
      }

      const siteId = params.site;
      if (!siteId) throw Object.assign(new Error('site is required'), { code: 'invalid_request' });
      return backendFor(siteId).call(method, params, options);
    },
  };
}

/** Every known site id, paired with the backend that owns it. */
function siteIdsFrom(cdp, bridge, viaFor) {
  // cdp knows the full adapter list from the shared site definitions.
  const ids = cdp.siteIds();
  return ids.map((id) => [id, viaFor(id) === VIA.CDP ? cdp : bridge]);
}

export { VIA };
