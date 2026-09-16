import { Router } from 'express';

import { modelsTab, setModelsTab, MODELS_TABS } from '../panel-state.js';

/**
 * What the panel has been left looking like — the parts that are not about one
 * subscription.
 *
 * A subscription's fold is served from `/subs` because it is a fact about that
 * subscription. Which Models tab was last open is a fact about the view, and
 * it belongs to the agent for the same reason the folds do: one agent is looked
 * at through several windows and more than one browser profile, and a tab that
 * springs back to Web in the second window is not remembered at all.
 */
export function panelRoutes(ctx) {
  const router = Router();

  router.get('/panel', (req, res) => {
    res.json({ modelsTab: modelsTab({ home: ctx.config.home }) });
  });

  router.put('/panel/models-tab', (req, res) => {
    const { tab } = req.body ?? {};
    if (typeof tab !== 'string' || !MODELS_TABS.includes(tab)) {
      return res.status(400).json({
        error: 'invalid_request',
        detail: `tab must be one of: ${MODELS_TABS.join(', ')}`,
      });
    }
    res.json({ modelsTab: setModelsTab(tab, { home: ctx.config.home }) });
  });

  return router;
}
