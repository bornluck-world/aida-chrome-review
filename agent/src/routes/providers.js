import { Router } from 'express';
import { downloadModel, modelStatus } from '../providers/model-store.js';
import { log } from '../logger.js';

/**
 * The download in flight, if any, agent-wide.
 *
 * Module state rather than a per-request stream, and that is the design rather
 * than a shortcut. The file is ~182MB: tying it to the request that started it
 * means closing the side panel cancels it, which is exactly when someone would
 * wander off. This way the transfer belongs to the agent, the panel polls
 * `/providers` to watch it, and closing the panel costs nothing.
 *
 * One at a time, because two writers would race the same `.part` file.
 */
let active = null; // { name, received, total, startedAt }
let lastFailure = null; // { name, code, message } — cleared when a new one starts

export function providerRoutes(ctx) {
  const router = Router();

  /**
   * Names, types, models, and why a broken one is broken. Never key material.
   *
   * A local provider also reports its weights. "Configured" and "usable" are
   * different states for it in a way they are not for an API provider, and
   * collapsing them would show a model as ready that cannot answer a thing.
   */
  router.get('/providers', async (req, res) => {
    const providers = await Promise.all(
      ctx.providers.list().map(async (entry) => {
        if (entry.type !== 'local') return entry;
        const status = await modelStatus(entry.modelFile, entry.expectedBytes);
        const downloading = active?.name === entry.name ? active : null;
        return {
          ...entry,
          weights: {
            present: status.present,
            complete: status.complete,
            bytes: status.bytes,
            expectedBytes: entry.expectedBytes ?? null,
            downloading: Boolean(downloading),
            received: downloading?.received ?? 0,
            total: downloading?.total ?? entry.expectedBytes ?? 0,
            error: lastFailure?.name === entry.name ? lastFailure : null,
          },
        };
      }),
    );
    res.json({ providers });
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

  /**
   * Start fetching a local provider's weights.
   *
   * Returns as soon as the transfer has started, not when it finishes — a
   * silent multi-minute POST is indistinguishable from a hung one, and the
   * client would have to hold the connection open to learn anything. Progress
   * is read from `GET /providers`.
   */
  router.post('/providers/:name/download', async (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.params.name);
    } catch (err) {
      return res.status(404).json({ error: err.code, detail: err.message });
    }
    if (provider.type !== 'local') {
      return res.status(400).json({
        error: 'not_a_local_provider',
        detail: `${provider.name} has no weights to download.`,
      });
    }
    if (active) {
      return res.status(409).json({ error: 'download_in_progress', name: active.name });
    }

    const existing = await modelStatus(provider.modelFile, provider.expectedBytes);
    if (existing.complete) {
      return res.json({ started: false, alreadyPresent: true, bytes: existing.bytes });
    }

    active = {
      name: provider.name,
      received: 0,
      total: provider.expectedBytes ?? 0,
      startedAt: Date.now(),
    };
    lastFailure = null;

    // Deliberately not awaited: the response goes out now and the transfer
    // continues in the background. Every failure path clears `active`, or the
    // UI would show a download that is no longer running forever.
    downloadModel({
      file: provider.modelFile,
      url: provider.modelUrl ?? undefined,
      expectedBytes: provider.expectedBytes,
      onProgress: ({ received, total }) => {
        if (!active) return;
        active.received = received;
        if (total) active.total = total;
      },
    })
      .then((result) => {
        log.info('model_downloaded', {
          provider: provider.name,
          bytes: result.bytes,
          seconds: Math.round((Date.now() - active.startedAt) / 1000),
        });
      })
      .catch((err) => {
        log.warn('model_download_failed', { provider: provider.name, message: err?.message });
        lastFailure = {
          name: provider.name,
          code: err?.code ?? 'download_failed',
          message: err?.message ?? String(err),
        };
      })
      .finally(() => {
        active = null;
      });

    res.status(202).json({ started: true, total: provider.expectedBytes ?? null });
  });

  return router;
}
