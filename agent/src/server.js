import express from 'express';
import { healthRoutes } from './routes/health.js';
import { pairRoutes } from './routes/pair.js';
import { chatRoutes } from './routes/chat.js';
import { providerRoutes } from './routes/providers.js';
import { requireAuth } from './middleware/auth.js';
import { originGuard } from './middleware/origin.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { readPairedOrigins, ensureToken, PairingWindow } from './token.js';
import { createRegistry } from './providers/index.js';

export const VERSION = '0.0.1';

/**
 * Build the request context. Kept separate from listening so tests can drive
 * the app in-process without binding a port.
 */
export function createContext(config, { pairing } = {}) {
  let origins = readPairedOrigins(config.home);

  const ctx = {
    version: VERSION,
    config,
    token: ensureToken(config.home),
    pairing: pairing ?? new PairingWindow({ windowMinutes: config.pairingWindowMinutes }),
    providers: createRegistry(config),
    powershell: null, // Phase 2
    allowedOrigins: () => origins,
    refreshOrigins: () => {
      origins = readPairedOrigins(config.home);
      return origins;
    },
  };

  return ctx;
}

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Public: no token yet by definition.
  app.use(healthRoutes(ctx));
  app.use(pairRoutes(ctx));

  // Everything below requires a paired origin *and* a valid token. Order
  // matters — reject an unknown origin before doing any token work.
  app.use(originGuard(ctx));
  app.use(requireAuth(ctx));

  app.get('/whoami', (req, res) => {
    res.json({ ok: true, origin: req.aidaOrigin, shellMode: ctx.config.shellMode });
  });
  app.use(providerRoutes(ctx));
  app.use(chatRoutes(ctx));

  app.use(notFound);
  app.use(errorHandler());

  return app;
}
