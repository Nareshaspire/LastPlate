import { Router } from 'express';

export function createAiRoutes({ aiService, config, aiLimiter }) {
  const router = Router();

  router.get('/config', (_req, res) => {
    res.json({ configured: config.aiConfigured });
  });

  router.post('/draft', aiLimiter, async (req, res, next) => {
    try {
      const draft = await aiService.draftBundle(req.body || {});
      res.json(draft);
    } catch (error) {
      next(error);
    }
  });

  router.post('/recommend', aiLimiter, async (req, res, next) => {
    try {
      const result = await aiService.recommendBundles(req.body?.query);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
