import { createCdpTransport } from './cdp-transport.js';
import { log } from '../logger.js';

/**
 * Per-site transport routing.
 *
 *   19222 ── extension ──▶ AIDA (agent) ── CDP ──▶ 19223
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

  /**
   * Which browser serves this site, for extension-routed peers.
   *
   * This is what makes `19222 -> aida -> 19223` work with the extension on both
   * ends: two extensions are connected, and each peer names the one it lives
   * in. Without it the bridge can only broadcast, and both browsers would send
   * every prompt.
   */
  function instanceFor(siteId) {
    return siteConfig[siteId]?.instance ?? relay.instance;
  }

  return {
    kind: 'routed',
    viaFor,
    instanceFor,
    get connected() {
      return bridge.connected || true;
    },

    async call(method, params = {}, options) {
      // Fan-out call: ask each *owner* only about the sites it owns, so one
      // dead browser cannot blank out the sites another one serves.
      //
      // An owner is a (backend, instance) pair, not just a backend — two peers
      // can both be extension-routed while living in different browsers, which
      // is the whole point of extension mode on 19222 and 19223.
      if (method === 'webchat.sites') {
        const owners = new Map(); // siteId → {backend, instance, key}
        for (const id of cdp.siteIds()) {
          const via = viaFor(id);
          const backend = via === VIA.CDP ? cdp : bridge;
          const instance = via === VIA.CDP ? null : instanceFor(id);
          owners.set(id, { backend, instance, key: `${via}|${instance ?? ''}` });
        }

        const groups = new Map(); // key → {backend, instance}
        for (const o of owners.values()) if (!groups.has(o.key)) groups.set(o.key, o);

        const results = new Map();
        for (const [key, { backend, instance }] of groups) {
          try {
            const sites = await backend.call('webchat.sites', {}, { ...options, instance });
            for (const site of sites) {
              if (owners.get(site.id)?.key !== key) continue;
              results.set(site.id, { ...site, via: viaFor(site.id), instance: instance ?? undefined });
            }
          } catch (err) {
            log.warn('webchat_sites_partial', { backend: backend.kind ?? 'extension', instance, code: err.code });
          }
        }

        // An owner that failed leaves its sites unreported. Say so explicitly
        // rather than reporting granted:false — "the backend never answered"
        // and "the permission is denied" are different problems, and
        // conflating them sends you debugging the wrong one.
        for (const [id, { instance }] of owners) {
          if (!results.has(id)) {
            results.set(id, {
              id,
              label: id,
              via: viaFor(id),
              instance: instance ?? undefined,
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
      return backendFor(siteId).call(method, params, { ...options, instance: instanceFor(siteId) });
    },
  };
}

export { VIA };
