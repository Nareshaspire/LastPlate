import { Router } from 'express';
import { z } from 'zod';

const draftBodySchema = z.object({
  shop: z.string().trim().min(1, 'Add the surplus items and shop name first.').max(100),
  items: z.string().trim().min(1, 'Add the surplus items and shop name first.').max(2000),
  category: z.string().trim().min(1).max(60).optional().default('Bakery'),
  originalValue: z.coerce.number().min(0).max(500).optional().default(12),
  notes: z.string().trim().max(1000).optional().default(''),
  ingredients: z.string().trim().max(1000).optional().default('')
});

const recommendBodySchema = z.object({
  query: z.string().trim().min(1, 'Tell LastPlate what you are looking for.').max(500)
});

export function createAiRoutes({ aiService, config, aiLimiter, authMiddleware }) {
  const router = Router();

  router.get('/config', (_req, res) => {
    res.json({ configured: config.aiConfigured });
  });

  router.post('/draft', authMiddleware.requirePermission('listings:write'), aiLimiter, async (req, res, next) => {
    try {
      const payload = draftBodySchema.parse(req.body || {});
      const draft = await aiService.draftBundle(payload);
      res.json(draft);
    } catch (error) {
      next(error);
    }
  });

  router.post('/recommend', aiLimiter, async (req, res, next) => {
    try {
      const { query } = recommendBodySchema.parse(req.body || {});
      const result = await aiService.recommendBundles(query);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
