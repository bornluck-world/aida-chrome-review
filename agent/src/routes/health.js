import { Router } from 'express';
import { acceleratorsNow } from '../providers/accelerators.js';
import { agentLimits } from '../chat/delegate.js';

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
      // Kept as it was, because the launchers and the Setup page read it, and
      // because "is PowerShell here" is still a distinct question from "is
      // there a shell" — desktop capture on Windows can only answer to the
      // first one.
      powershell: ctx.powershell ? { bin: ctx.powershell.bin, major: ctx.powershell.major } : null,
      // Every shell that resolved, and which one a command gets when nobody
      // says. This is the field that answers "why is there no shell tool?"
      // before anyone runs anything — an empty list is the whole explanation,
      // and it used to be reported as `powershell: null` on a machine that had
      // a perfectly good bash.
      shells: ctx.shells.list(),
      defaultShell: ctx.shells.defaultId,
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
      // How many agents a conversation may attach — `agents.maxAttached` in
      // config.json — so the panel's Add agent stops where the agent does.
      agents: { maxAttached: agentLimits(ctx.config).maxAttached },
    });
  });

  return router;
}
