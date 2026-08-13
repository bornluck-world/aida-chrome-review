import { Router } from 'express';
import { acceleratorsNow } from '../providers/accelerators.js';

/**
 * Unauthenticated by design (§5) — it's the "is the agent up" probe the
 * extension calls before it has a token. It must therefore report nothing
 * sensitive: no token, no key material, no provider config beyond a count.
 */
export function healthRoutes(ctx) {
  const router = Router();

  router.get('/health', (req, res) => {
    res.json({
      ok: true,
      name: 'aida-agent',
      version: ctx.version,
      powershell: ctx.powershell ? { bin: ctx.powershell.bin, major: ctx.powershell.major } : null,
      providers: ctx.providers.size,
      defaultProvider: ctx.providers.default?.name ?? null,
      shellMode: ctx.config.shellMode,
      relayEnabled: Boolean(ctx.config.relay?.enabled),
      pairing: ctx.pairing.status(),
      // Paired *origins*, which is not the same as browsers currently attached
      // — it counted 1 for a whole session while no extension was connected at
      // all. `browsers` is the live one.
      frontends: ctx.pairedOrigins().length,
      browsers: ctx.bridge.instances(),
      // The same browsers with their mode. A separate field so `browsers` keeps
      // the plain-array shape the panel and the launchers already read.
      browserDetails: ctx.bridge.instanceDetails(),
      // What a local model would run on. Whatever the background probe has
      // learned so far — `null` for the first second after startup rather than
      // making an unauthenticated caller wait on a device enumeration. Says
      // nothing sensitive: device names, not configuration.
      accelerators: acceleratorsNow(),
    });
  });

  return router;
}
