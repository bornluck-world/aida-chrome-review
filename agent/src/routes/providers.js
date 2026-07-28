import { Router } from 'express';

export function providerRoutes(ctx) {
  const router = Router();

  // Names, types, models, and why a broken one is broken. Never key material.
  router.get('/providers', (req, res) => {
    res.json({ providers: ctx.providers.list() });
  });

  router.post('/providers/:name/test', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ ok: false, error: err.code, detail: err.message });
    }
    const result = await provider.test();
    res.status(result.ok ? 200 : 502).json({ name: provider.name, model: provider.model, ...result });
  });

  return router;
}
