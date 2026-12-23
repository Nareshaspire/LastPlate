import { Router } from 'express';
import { parsePagination } from '../lib/validators.mjs';

export function createAdminRoutes({ analyticsService, auditService, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware.requirePlatformAdmin);

  router.get('/overview', (_req, res, next) => {
    try {
      res.json({ overview: analyticsService.getPlatformOverview() });
    } catch (error) {
      next(error);
    }
  });

  router.get('/organizations', (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      res.json({ organizations: analyticsService.listOrganizationsOverview({ limit, offset }) });
    } catch (error) {
      next(error);
    }
  });

  router.get('/audit-logs', (req, res, next) => {
    try {
      res.json({ logs: auditService.listGlobal({ limit: req.query.limit }) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
