import { Router } from 'express';

export function createAdminRoutes({ db, analyticsService, auditService, authMiddleware }) {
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
      const organizations = db.prepare(`
        SELECT o.id, o.name, o.slug, o.plan, o.currency, o.created_at,
               (SELECT COUNT(*) FROM stores s WHERE s.organization_id = o.id) AS store_count,
               (SELECT COUNT(*) FROM organization_members m WHERE m.organization_id = o.id AND m.status = 'active') AS member_count,
               (SELECT COUNT(*) FROM listings l WHERE l.organization_id = o.id AND l.status = 'active') AS active_listings
        FROM organizations o
        ORDER BY o.id ASC
      `).all();
      res.json({ organizations });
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
