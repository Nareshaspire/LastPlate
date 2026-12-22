import { Router } from 'express';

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

  router.get('/organizations', (_req, res, next) => {
    try {
      res.json({ organizations: analyticsService.listOrganizationsOverview() });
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
