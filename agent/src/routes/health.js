import { Router } from 'express';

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
      // Phase 2 fills this in; declared now so clients can branch on it early.
      powershell: ctx.powershell ?? null,
      providers: ctx.providers.size,
      defaultProvider: ctx.providers.default?.name ?? null,
      shellMode: ctx.config.shellMode,
      pairing: ctx.pairing.status(),
      frontends: ctx.allowedOrigins().length,
    });
  });

  return router;
}
